/**
 * Disk Image Explorer (decision 0062) end to end: a real SSH/SFTP server holds real archives with synthetic disk
 * images in them (made by independent tools, see `fixtures/disk`), and administrators browse their partitions and
 * guest files through the API. The SFTP server counts every byte it serves, so these tests also show that only a
 * small part of an image is ever read, and that connections and handles are always released.
 */
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import { deflateRawSync, gunzipSync } from 'node:zlib';
import {
  ARCHIVE_PREVIEW_HEADERS as H,
  diskSummarySchema,
  guestEntryDetailsSchema,
  guestListingResponseSchema,
  type DiskSummary,
  type GuestListingResponse,
} from '@emucat/contracts';
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_DISK_POLICY, type DiskPolicy } from '../src/disk/policy.js';
import { ADMIN_PASSWORD, insertVm, TestClient } from './browser-app.js';
import { closeServers, serverWorld, type ServerWorld } from './server-world.js';
import { closeWorlds } from './version-world.js';
import { redirectTemporaryDirectory } from './platform.js';
import { buildTar, buildZip, manifestFor, sha256 } from './zip-builder.js';
import { vmdkFixture } from './vmdk-fixture.js';

afterEach(async () => {
  await closeWorlds();
  await closeServers();
});

const FIXTURES = new URL('./fixtures/disk/', import.meta.url);
const image = (name: string) => gunzipSync(readFileSync(new URL(`${name}.gz`, FIXTURES)));
const README = 'EmuCat disk fixture.\r\nThis file is plain text.\r\n';

function diskPolicy(sessions: Partial<DiskPolicy['sessions']> = {}): DiskPolicy {
  return { ...DEFAULT_DISK_POLICY, sessions: { ...DEFAULT_DISK_POLICY.sessions, ...sessions } };
}

/** A version of an 86Box VM whose archive holds these files; the disk images are stored unless `deflated`. */
async function diskVersion(
  w: ServerWorld,
  files: Record<string, Buffer>,
  options: { deflated?: string[]; vmName?: string } = {},
) {
  const vmName = options.vmName ?? 'DOS622';
  await insertVm(w.context.pool, { emulatorType: '86box', vmName });
  const { bytes, entries } = manifestFor('86box', vmName, files);
  for (const entry of entries) {
    if (entry.name.startsWith('disks/') && !options.deflated?.includes(entry.name))
      entry.stored = true;
  }
  const zip = buildZip(entries);
  const { id, key } = await w.insertVersion(zip, { vm: { emulatorType: '86box', vmName } });
  await w.context.pool.execute(
    `INSERT INTO registration_operations
       (id, agent_id, repository_id, emulator_type, vm_name, mode, state, version_id, archive_key,
        archive_size_bytes, archive_sha256, manifest_version, manifest_sha256, committed_at, finished_at, local_copy)
     VALUES (?, ?, ?, '86box', ?, 'copy', 'succeeded', ?, ?, ?, ?, 1, ?, UTC_TIMESTAMP(3),
       UTC_TIMESTAMP(3), 'preserved')`,
    [
      randomUUID(),
      w.paired.agentId,
      w.repository.id,
      vmName,
      id,
      key,
      zip.length,
      sha256(zip),
      sha256(bytes),
    ],
  );
  return { id, zip, base: `/admin/vms/86box/${vmName}/versions/${id}/archive/disk` };
}

const q = (path: string, extra: Record<string, string> = {}, view = 'logical') =>
  new URLSearchParams({ view, path, ...extra }).toString();
const g = (
  path: string,
  partition: string,
  guestPath: string[],
  extra: Record<string, string> = {},
) => q(path, { partition, guestPath: JSON.stringify(guestPath), ...extra });
const errorCode = (response: { json(): unknown }) =>
  (response.json() as { error: { code: string } }).error.code;

async function summary(
  w: ServerWorld,
  base: string,
  path: string,
  view = 'logical',
): Promise<DiskSummary> {
  const response = await w.admin.get(`${base}?${q(path, {}, view)}`);
  expect(response.statusCode, response.body).toBe(200);
  return diskSummarySchema.parse(response.json());
}

async function listing(
  w: ServerWorld,
  base: string,
  path: string,
  partition: string,
  guestPath: string[],
  extra: Record<string, string> = {},
): Promise<GuestListingResponse> {
  const response = await w.admin.get(`${base}/entries?${g(path, partition, guestPath, extra)}`);
  expect(response.statusCode, response.body).toBe(200);
  return guestListingResponseSchema.parse(response.json());
}

async function released(w: ServerWorld) {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (w.sftp.openConnections() === 0 && w.sftp.openHandles() === 0) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  expect({ connections: w.sftp.openConnections(), handles: w.sftp.openHandles() }).toEqual({
    connections: 0,
    handles: 0,
  });
}

describe('Disk Image Explorer: browsing', () => {
  it('keeps three managed VMDK disks separate over Stored and small Deflated ZIP', async () => {
    const w = await serverWorld({ overrides: { disks: diskPolicy({ idleMs: 200 }) } });
    const raw = image('fat16-mbr.img');
    const { base } = await diskVersion(
      w,
      {
        'disks/footer.vmdk': vmdkFixture(raw, 'footer.vmdk', 'footer'),
        'disks/front.vmdk': vmdkFixture(raw, 'front.vmdk', 'front'),
        'disks/sparse.vmdk': vmdkFixture(raw, 'sparse.vmdk', 'sparse'),
        'disks/external.vmdk': Buffer.from('# Disk DescriptorFile\nversion=1\n'),
        'disks/malformed.vmdk': Buffer.from('KDMV'),
      },
      { deflated: ['disks/front.vmdk'] },
    );
    for (const [name, expectedSource, variant] of [
      ['footer', 'zip-stored', 'Stream Optimized'],
      ['front', 'zip-deflated-memory', 'Stream Optimized'],
      ['sparse', 'zip-stored', 'Monolithic Sparse'],
    ] as const) {
      const path = `disks/${name}.vmdk`;
      const disk = await summary(w, base, path);
      expect(disk.disk.format).toBe('vmdk');
      expect(disk.entry.source).toBe(expectedSource);
      expect(disk.disk.facts).toContainEqual({ label: 'Variant', value: variant });
      expect((await listing(w, base, path, 'p1', [])).entries.map((x) => x.name)).toContain(
        'README.TXT',
      );
      const result = await w.admin.get(
        `${base}/entry/preview?${g(path, 'p1', ['README.TXT'], { kind: 'text' })}`,
      );
      expect(result.statusCode, result.body).toBe(200);
      expect(result.rawPayload.toString('latin1')).toBe(README);
    }
    for (const [name, code] of [
      ['external', 'disk_format_unsupported'],
      ['malformed', 'disk_malformed'],
    ]) {
      const result = await w.admin.get(`${base}?${q(`disks/${name}.vmdk`)}`);
      expect(result.statusCode).toBe(422);
      expect(errorCode(result)).toBe(code);
    }
    await released(w);
  });

  it('summarizes a partitioned disk, lists its folders in pages, and reads its files', async () => {
    const w = await serverWorld({ overrides: { disks: diskPolicy({ idleMs: 200 }) } });
    const disk = image('fat16-mbr.img');
    const { base } = await diskVersion(w, {
      'disks/hdd0.img': disk,
      'vm.cfg': Buffer.from('[General]\n'),
    });
    w.sftp.resetStats();
    const info = await summary(w, base, 'disks/hdd0.img');
    expect(info).toMatchObject({
      entry: {
        view: 'logical',
        path: 'disks/hdd0.img',
        sizeBytes: disk.length,
        source: 'zip-stored',
      },
      disk: { format: 'raw', virtualSizeBytes: disk.length },
      scheme: 'mbr',
      integrity: 'selective',
    });
    expect(info.partitions.map((p) => [p.id, p.startBytes, p.filesystem.type])).toEqual([
      ['p1', 2048 * 512, 'fat16'],
    ]);

    const root = await listing(w, base, 'disks/hdd0.img', 'p1', []);
    expect(root.volume.type).toBe('fat16');
    const names = root.entries.map((e) => e.name);
    // Directories first.
    expect(names.slice(0, 2).sort()).toEqual(['DOCS', 'Program Files']);
    expect(names).toEqual(
      expect.arrayContaining(['README.TXT', 'A long file name.txt', 'BIG.TXT', 'PIXEL.PNG']),
    );
    expect(root.nextOffset).toBeNull();

    const first = await listing(w, base, 'disks/hdd0.img', 'p1', [], { limit: '3' });
    expect([first.entries.length, first.total, first.nextOffset]).toEqual([3, root.total, 3]);
    const second = await listing(w, base, 'disks/hdd0.img', 'p1', [], { offset: '3', limit: '3' });
    expect(second.entries.map((e) => e.name)).toEqual(names.slice(3, 6));

    const unicode = await listing(w, base, 'disks/hdd0.img', 'p1', ['Program Files']);
    expect(unicode.entries.map((e) => e.name)).toEqual(['Caffè.txt']);

    const details = await w.admin.get(`${base}/entry?${g('disks/hdd0.img', 'p1', ['README.TXT'])}`);
    expect(details.statusCode, details.body).toBe(200);
    expect(guestEntryDetailsSchema.parse(details.json())).toMatchObject({
      guest: {
        partition: 'p1',
        path: ['README.TXT'],
        filesystem: 'fat16',
        entry: { sizeBytes: README.length },
      },
    });

    const text = await w.admin.get(
      `${base}/entry/preview?${g('disks/hdd0.img', 'p1', ['README.TXT'], { kind: 'text' })}`,
    );
    expect(text.statusCode, text.body).toBe(200);
    expect(text.rawPayload.toString('latin1')).toBe(README);
    expect(text.headers[H.integrity]).toBe('complete');
    expect(text.headers['content-security-policy']).toBeDefined();

    const hex = await w.admin.get(
      `${base}/entry/preview?${g('disks/hdd0.img', 'p1', ['BIG.TXT'], { kind: 'hex', offset: '9' })}`,
    );
    expect(hex.statusCode).toBe(200);
    expect(hex.rawPayload.subarray(0, 9).toString()).toBe('00000002\n');
    expect(hex.headers[H.integrity]).toBe('partial');

    const png = await w.admin.get(
      `${base}/entry/preview?${g('disks/hdd0.img', 'p1', ['PIXEL.PNG'], { kind: 'image' })}`,
    );
    expect(png.statusCode, png.body).toBe(200);
    expect([png.headers[H.width], png.headers[H.height]]).toEqual(['1', '1']);

    const download = await w.admin.get(
      `${base}/entry/download?${g('disks/hdd0.img', 'p1', ['BIG.TXT'])}`,
    );
    expect(download.statusCode).toBe(200);
    const lines = download.rawPayload.toString().split('\n');
    expect([download.rawPayload.length, lines[0], lines[39_999]]).toEqual([
      360_000,
      '00000001',
      '00040000',
    ]);
    expect(download.headers['content-disposition']).toContain('BIG.TXT');

    // Everything above read a small part of the image.
    expect(w.sftp.stats.bytesRead).toBeLessThan(disk.length / 4);
    // The open disk is kept between requests, then closed when idle.
    await released(w);
  });

  it(
    'browses floppies, CDs, VHD, QCOW2, VDI and NTFS disks the same way',
    { timeout: 60_000 },
    async () => {
      const w = await serverWorld({ overrides: { disks: diskPolicy({ idleMs: 100 }) } });
      const files = {
        'disks/floppy.img': image('floppy.img'),
        'disks/cd.iso': image('cd-rr-joliet.iso'),
        'disks/hdd.vhd': image('fat16-dynamic.vhd'),
        'disks/hdd.qcow2': image('fat16-compressed.qcow2'),
        'disks/hdd.vdi': image('fat16-dynamic.vdi'),
        'disks/ntfs.qcow2': image('ntfs.qcow2'),
      };
      const { base } = await diskVersion(w, files);
      const expected: Record<string, [string, string, string]> = {
        'disks/floppy.img': ['raw', 'whole', 'fat12'],
        'disks/cd.iso': ['raw', 'whole', 'iso9660'],
        'disks/hdd.vhd': ['vhd', 'p1', 'fat16'],
        'disks/hdd.qcow2': ['qcow2', 'p1', 'fat16'],
        'disks/hdd.vdi': ['vdi', 'p1', 'fat16'],
        'disks/ntfs.qcow2': ['qcow2', 'p1', 'ntfs'],
      };
      for (const [path, [format, partition, filesystem]] of Object.entries(expected)) {
        const info = await summary(w, base, path);
        expect(
          [info.disk.format, info.partitions[0]?.id, info.partitions[0]?.filesystem.type],
          path,
        ).toEqual([format, partition, filesystem]);
        const root = await listing(w, base, path, partition, []);
        const readme = root.entries.find((e) => e.name.toUpperCase() === 'README.TXT');
        expect(readme, path).toBeDefined();
        const text = await w.admin.get(
          `${base}/entry/preview?${g(path, partition, [readme!.name], { kind: 'text' })}`,
        );
        expect(text.statusCode, `${path}: ${text.body}`).toBe(200);
        expect(text.rawPayload.toString('latin1'), path).toBe(README);
      }
      await released(w);
    },
  );

  it('opens a disk image inside an OVA through the physical view', async () => {
    const w = await serverWorld({ overrides: { disks: diskPolicy({ idleMs: 100 }) } });
    await insertVm(w.context.pool, { emulatorType: 'virtualbox', vmName: 'XP' });
    const ova = buildTar([
      ['xp.ovf', Buffer.from('<?xml version="1.0"?>\n<Envelope/>\n')],
      ['xp-disk001.vdi', image('fat16-fixed.vdi')],
    ]);
    const { id } = await w.insertVersion(ova, { vm: { emulatorType: 'virtualbox', vmName: 'XP' } });
    const base = `/admin/vms/virtualbox/XP/versions/${id}/archive/disk`;
    const info = await summary(w, base, 'xp-disk001.vdi', 'physical');
    expect([info.entry.source, info.disk.format, info.scheme]).toEqual([
      'tar-member',
      'vdi',
      'mbr',
    ]);
    const root = await w.admin.get(
      `${base}/entries?${q('xp-disk001.vdi', { partition: 'p1', guestPath: '[]' }, 'physical')}`,
    );
    expect(root.statusCode, root.body).toBe(200);
    await released(w);
  });

  it('reads a small deflated image in memory, checks its CRC, and asks for a large one to be prepared', async () => {
    const w = await serverWorld({ overrides: { disks: diskPolicy({ idleMs: 100 }) } });
    const { base } = await diskVersion(
      w,
      { 'disks/floppy.img': image('floppy.img'), 'disks/big.img': Buffer.alloc(17 * 1024 * 1024) },
      { deflated: ['disks/floppy.img', 'disks/big.img'] },
    );
    const info = await summary(w, base, 'disks/floppy.img');
    expect([info.entry.source, info.integrity]).toEqual(['zip-deflated-memory', 'entry-crc']);
    expect((await listing(w, base, 'disks/floppy.img', 'whole', [])).total).toBeGreaterThan(3);
    const big = await w.admin.get(`${base}?${q('disks/big.img')}`);
    // Decision 0063: a large deflated image is read through an index, prepared first.
    expect([big.statusCode, errorCode(big)]).toEqual([409, 'disk_preparation_required']);
    await released(w);
  });
});

describe('Disk Image Explorer: refusals', () => {
  it('answers each problem with its own error', async () => {
    const w = await serverWorld({ overrides: { disks: diskPolicy({ idleMs: 100 }) } });
    const { base } = await diskVersion(w, {
      'disks/hdd0.img': image('fat16-mbr.img'),
      'disks/new.vhdx': image('unsupported.vhdx'),
      'vm.cfg': Buffer.from('[General]\n'),
    });
    const expectError = async (url: string, status: number, code: string) => {
      const response = await w.admin.get(url);
      expect([response.statusCode, errorCode(response)], url).toEqual([status, code]);
    };
    await expectError(`${base}?${q('disks/new.vhdx')}`, 422, 'disk_format_unsupported');
    await expectError(`${base}?${q('vm.cfg')}`, 422, 'disk_not_recognized');
    await expectError(`${base}?${q('disks/missing.img')}`, 404, 'entry_not_found');
    await expectError(
      `${base}/entries?${g('disks/hdd0.img', 'p9', [])}`,
      404,
      'partition_not_found',
    );
    await expectError(
      `${base}/entries?${g('disks/hdd0.img', 'p1', ['NOPE'])}`,
      404,
      'guest_entry_not_found',
    );
    await expectError(
      `${base}/entries?${g('disks/hdd0.img', 'p1', ['README.TXT'])}`,
      409,
      'guest_entry_not_directory',
    );
    await expectError(
      `${base}/entry/download?${g('disks/hdd0.img', 'p1', ['DOCS'])}`,
      409,
      'guest_entry_not_file',
    );
    for (const bad of [
      '["a/b"]',
      '[".."]',
      '[""]',
      '{"a":1}',
      'not json',
      JSON.stringify(Array(65).fill('A')),
    ]) {
      const response = await w.admin.get(
        `${base}/entries?${q('disks/hdd0.img', { partition: 'p1', guestPath: bad })}`,
      );
      expect(response.statusCode, bad).toBe(400);
    }
    for (const partition of ['0', 'p0', '../p1', 'P1', 'p1 ']) {
      const response = await w.admin.get(`${base}/entries?${g('disks/hdd0.img', partition, [])}`);
      expect(response.statusCode, partition).toBe(400);
    }
    await released(w);
  });

  it('is for administrators only, from the same site', async () => {
    const w = await serverWorld({ overrides: { disks: diskPolicy({ idleMs: 100 }) } });
    const { base } = await diskVersion(w, { 'disks/hdd0.img': image('fat16-mbr.img') });
    const urls = [
      `${base}?${q('disks/hdd0.img')}`,
      `${base}/entries?${g('disks/hdd0.img', 'p1', [])}`,
      `${base}/entry?${g('disks/hdd0.img', 'p1', ['README.TXT'])}`,
      `${base}/entry/preview?${g('disks/hdd0.img', 'p1', ['README.TXT'], { kind: 'text' })}`,
      `${base}/entry/download?${g('disks/hdd0.img', 'p1', ['README.TXT'])}`,
    ];
    await w.context.pool.execute(
      `INSERT INTO users (id, username, display_name, password_hash, role) VALUES (UUID(), 'viewer', 'V', ?, 'user')`,
      [await w.context.dependencies.passwords.hash(ADMIN_PASSWORD)],
    );
    const user = new TestClient(w.context.app);
    expect((await user.login('viewer', ADMIN_PASSWORD)).statusCode).toBe(200);
    const anonymous = new TestClient(w.context.app);
    for (const url of urls) {
      expect((await w.admin.get(url)).statusCode, url).toBe(200);
      expect((await anonymous.get(url)).statusCode).toBe(401);
      expect((await user.get(url)).statusCode).toBe(403);
      const other = url.replace('/86box/DOS622/', '/86box/Other/');
      expect((await w.admin.get(other)).statusCode).toBe(404);
    }
    for (const url of urls.slice(2)) {
      const crossSite = await w.admin.request({ url, headers: { 'sec-fetch-site': 'cross-site' } });
      expect(crossSite.statusCode, url).toBe(403);
    }
    await released(w);
  });

  it('notices, on an open disk, when the archive changed in the repository', async () => {
    const w = await serverWorld({
      overrides: { disks: diskPolicy({ idleMs: 5_000, revalidateMs: 0 }) },
    });
    const { base, id, zip } = await diskVersion(w, { 'disks/hdd0.img': image('fat16-mbr.img') });
    await summary(w, base, 'disks/hdd0.img');
    const [rows] = await w.context.pool.execute<import('mysql2').RowDataPacket[]>(
      'SELECT archive_key FROM vm_versions WHERE id = ?',
      [id],
    );
    // Rewritten in place: the same size, a later modification time.
    const key = rows[0]!.archive_key as string;
    await w.put(key, zip);
    const later = new Date(Date.now() + 3_600_000);
    utimesSync(join(w.sftp.root, key), later, later);
    const response = await w.admin.get(`${base}/entries?${g('disks/hdd0.img', 'p1', [])}`);
    expect([response.statusCode, errorCode(response)]).toEqual([409, 'archive_changed']);
    await released(w);
  });
});

describe('Disk Image Explorer: sessions and resources', () => {
  it('keeps an open disk between requests, reads it once, and closes it when idle', async () => {
    const w = await serverWorld({ overrides: { disks: diskPolicy({ idleMs: 400 }) } });
    const { base } = await diskVersion(w, { 'disks/hdd0.img': image('fat16-mbr.img') });
    await summary(w, base, 'disks/hdd0.img');
    await listing(w, base, 'disks/hdd0.img', 'p1', []);
    expect(w.sftp.openConnections()).toBe(1);
    w.sftp.resetStats();
    // The same listing again comes from the open disk, without reading the repository.
    await listing(w, base, 'disks/hdd0.img', 'p1', []);
    expect(w.sftp.stats.bytesRead).toBe(0);
    expect(w.sftp.openConnections()).toBe(1);
    await released(w);
    // Opened again after it closed.
    expect((await listing(w, base, 'disks/hdd0.img', 'p1', [])).total).toBeGreaterThan(3);
    await released(w);
  });

  it('releases everything when a request is cancelled while it waits on the repository', async () => {
    const w = await serverWorld({ overrides: { disks: diskPolicy({ idleMs: 100 }) } });
    const { base } = await diskVersion(w, { 'disks/hdd0.img': image('fat16-mbr.img') });
    const release = w.sftp.holdReads(2);
    const address = w.context.app.server.address() as AddressInfo;
    const request = httpRequest({
      host: '127.0.0.1',
      port: address.port,
      path: `/api/v1${base}?${q('disks/hdd0.img')}`,
      agent: false,
      headers: { host: 'emucat.test', cookie: `${w.admin.cookieName}=${w.admin.cookie}` },
    });
    const pending = new Promise((resolve) => request.once('close', resolve));
    request.on('error', () => undefined);
    request.end();
    for (let i = 0; i < 250 && w.sftp.heldReads() === 0; i += 1)
      await new Promise((r) => setTimeout(r, 20));
    expect(w.sftp.heldReads()).toBeGreaterThan(0);
    request.destroy();
    release();
    await pending;
    await released(w);
    // And works again afterwards.
    expect((await summary(w, base, 'disks/hdd0.img')).scheme).toBe('mbr');
    await released(w);
  });

  it('opens a disk for a second request even when the first one waiting for it is cancelled', async () => {
    // M5 acceptance: a disk being opened was opened under the first request's signal, so that request's
    // cancellation failed every other request waiting for the same disk (408 request_cancelled, or 502
    // repository_unreachable when it ended the SSH connection).
    const w = await serverWorld({ overrides: { disks: diskPolicy({ idleMs: 100 }) } });
    const { base } = await diskVersion(w, {
      'disks/hdd0.img': image('fat16-mbr.img'),
      'disks/floppy.img': image('floppy.img'),
    });
    // The archive's index is read first, so that both requests below meet only at the disk's opening.
    expect((await summary(w, base, 'disks/floppy.img')).scheme).toBe('superfloppy');
    const release = w.sftp.holdReads();
    const address = w.context.app.server.address() as AddressInfo;
    const first = httpRequest({
      host: '127.0.0.1',
      port: address.port,
      path: `/api/v1${base}?${q('disks/hdd0.img')}`,
      agent: false,
      headers: { host: 'emucat.test', cookie: `${w.admin.cookieName}=${w.admin.cookie}` },
    });
    const firstClosed = new Promise((resolve) => first.once('close', resolve));
    first.on('error', () => undefined);
    first.end();
    for (let i = 0; i < 250 && w.sftp.heldReads() === 0; i += 1)
      await new Promise((r) => setTimeout(r, 20));
    expect(w.sftp.heldReads()).toBeGreaterThan(0);
    // The same person asks for the same disk again, and waits for the same opening.
    const second = w.admin.get(`${base}?${q('disks/hdd0.img')}`);
    await new Promise((r) => setTimeout(r, 300));
    first.destroy();
    await firstClosed;
    await new Promise((r) => setTimeout(r, 100));
    release();
    const response = await second;
    expect(response.statusCode, response.body).toBe(200);
    expect(diskSummarySchema.parse(response.json()).scheme).toBe('mbr');
    await released(w);
  });

  it('writes nothing anywhere: no temporary image, no extracted guest file, no staging', async () => {
    const w = await serverWorld({ overrides: { disks: diskPolicy({ idleMs: 100 }) } });
    const { base } = await diskVersion(
      w,
      {
        'disks/hdd0.img': image('fat16-mbr.img'),
        'disks/ntfs.qcow2': image('ntfs.qcow2'),
        'disks/floppy.img': image('floppy.img'),
      },
      { deflated: ['disks/floppy.img'] },
    );
    /** Every file and directory under a root, with its size and modification time. */
    const tree = (root: string): string[] =>
      readdirSync(root, { recursive: true, withFileTypes: false })
        .map(String)
        .sort()
        .map((name) => {
          const info = statSync(join(root, name));
          return `${name} ${info.isDirectory() ? 'dir' : info.size} ${info.mtimeMs}`;
        });
    // This worker's temporary directory, empty, for the duration: whatever the server wrote would land in it.
    const scratch = mkdtempSync(join(tmpdir(), 'emucat-disk-'));
    const restoreTemporary = redirectTemporaryDirectory(scratch);
    const repository = tree(w.sftp.directory);
    const storage = tree(w.context.storageRoot);
    expect(repository.some((line) => line.includes('.zip '))).toBe(true);
    try {
      // Detection, listings (FAT, NTFS in its worker, a deflated floppy inflated in memory), previews, a download.
      const fat = await summary(w, base, 'disks/hdd0.img');
      await listing(w, base, 'disks/hdd0.img', fat.partitions[0]!.id, ['DOCS']);
      const text = await w.admin.get(
        `${base}/entry/preview?${g('disks/hdd0.img', 'p1', ['README.TXT'], { kind: 'text' })}`,
      );
      expect(text.statusCode, text.body).toBe(200);
      const hex = await w.admin.get(
        `${base}/entry/preview?${g('disks/hdd0.img', 'p1', ['BIG.TXT'], { kind: 'hex' })}`,
      );
      expect(hex.statusCode, hex.body).toBe(200);
      const download = await w.admin.get(
        `${base}/entry/download?${g('disks/hdd0.img', 'p1', ['README.TXT'])}`,
      );
      expect(download.rawPayload.toString('latin1')).toBe(README);
      await listing(w, base, 'disks/ntfs.qcow2', 'p1', []);
      const ntfsFile = await w.admin.get(
        `${base}/entry/download?${g('disks/ntfs.qcow2', 'p1', ['README.TXT'])}`,
      );
      expect(ntfsFile.statusCode, ntfsFile.body).toBe(200);
      const floppy = await summary(w, base, 'disks/floppy.img');
      expect([floppy.entry.source, floppy.integrity]).toEqual(['zip-deflated-memory', 'entry-crc']);
      await listing(w, base, 'disks/floppy.img', 'whole', []);

      // Cancellation of an NTFS listing while its worker waits on the repository: the worker is ended.
      await released(w);
      const release = w.sftp.holdReads(1);
      const address = w.context.app.server.address() as AddressInfo;
      const request = httpRequest({
        host: '127.0.0.1',
        port: address.port,
        path: `/api/v1${base}/entries?${g('disks/ntfs.qcow2', 'p1', ['DOCS'])}`,
        agent: false,
        headers: { host: 'emucat.test', cookie: `${w.admin.cookieName}=${w.admin.cookie}` },
      });
      const pending = new Promise((resolve) => request.once('close', resolve));
      request.on('error', () => undefined);
      request.end();
      for (let i = 0; i < 250 && w.sftp.heldReads() === 0; i += 1)
        await new Promise((r) => setTimeout(r, 20));
      expect(w.sftp.heldReads()).toBeGreaterThan(0);
      request.destroy();
      release();
      await pending;
      await listing(w, base, 'disks/ntfs.qcow2', 'p1', []);
      await released(w);
    } finally {
      restoreTemporary();
    }
    expect(readdirSync(scratch)).toEqual([]);
    rmSync(scratch, { recursive: true });
    expect(tree(w.sftp.directory)).toEqual(repository);
    expect(tree(w.context.storageRoot)).toEqual(storage);
  });

  it('deflated data inside a ZIP is not read whole when a stored image is', async () => {
    const w = await serverWorld({ overrides: { disks: diskPolicy({ idleMs: 100 }) } });
    const disk = image('fat32-gpt.img');
    const { base } = await diskVersion(w, {
      'disks/gpt.img': disk,
      'disks/z.bin': deflateRawSync(disk),
    });
    w.sftp.resetStats();
    const info = await summary(w, base, 'disks/gpt.img');
    expect(info.scheme).toBe('gpt');
    await listing(w, base, 'disks/gpt.img', info.partitions[0]!.id, []);
    expect(w.sftp.stats.bytesRead).toBeLessThan(disk.length / 8);
    await released(w);
  });
});
