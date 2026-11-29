/**
 * Large deflated disk images (decision 0063) end to end, over a real SFTP server: an extensionless raw disk stored
 * Deflated, as the agent stores 86Box images, is explored by preparing its index (one verified pass), then browsed by
 * random access. Also: who may see a preparation, cancelling one, a file that is not a disk, and an archive replaced
 * while it is being read. Synthetic images only (see `fixtures/disk`).
 */
import { randomUUID } from 'node:crypto';
import { readFileSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import {
  diskAccessSchema,
  diskPreparationSchema,
  diskSummarySchema,
  guestListingResponseSchema,
  type DiskPreparation,
} from '@emucat/contracts';
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_DISK_POLICY, type DiskPolicy } from '../src/disk/policy.js';
import { ADMIN_PASSWORD, insertVm, TestClient } from './browser-app.js';
import { closeServers, serverWorld, type ServerWorld } from './server-world.js';
import { closeWorlds } from './version-world.js';
import { buildZip, manifestFor, sha256 } from './zip-builder.js';

afterEach(async () => {
  await closeWorlds();
  await closeServers();
});

const FIXTURES = new URL('./fixtures/disk/', import.meta.url);
const image = (name: string) => gunzipSync(readFileSync(new URL(`${name}.gz`, FIXTURES)));
const README_SHA256 = 'f72ca0d9f06b522ae3d18f9b7c17e1dd87c6d268f2bbac8f982afaaf8ae7ef09';
/** As the project owner's VM names it: a directory, and a disk image without an extension. */
const EXTENSIONLESS = '486-dos622ita/104mb-dos622ita';

const MiB = 1024 * 1024;

function policy(index: Partial<DiskPolicy['index']> = {}): DiskPolicy {
  return {
    ...DEFAULT_DISK_POLICY,
    sessions: { ...DEFAULT_DISK_POLICY.sessions, idleMs: 200 },
    index: { ...DEFAULT_DISK_POLICY.index, spacingBytes: MiB, ...index },
  };
}

/** A version whose archive holds these files, every one of them Deflated (the agent's default). */
async function version(w: ServerWorld, files: Record<string, Buffer>, vmName = 'DOS622') {
  await insertVm(w.context.pool, { emulatorType: '86box', vmName });
  const { bytes, entries } = manifestFor('86box', vmName, files);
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
  return { id, key, zip, base: `/admin/vms/86box/${vmName}/versions/${id}/archive/disk` };
}

const q = (path: string, extra: Record<string, string> = {}) =>
  new URLSearchParams({ view: 'logical', path, ...extra }).toString();
const errorCode = (response: { json(): unknown }) =>
  (response.json() as { error: { code: string } }).error.code;

async function released(w: ServerWorld) {
  for (let attempt = 0; attempt < 300; attempt += 1) {
    if (w.sftp.openConnections() === 0 && w.sftp.openHandles() === 0) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  expect({ connections: w.sftp.openConnections(), handles: w.sftp.openHandles() }).toEqual({
    connections: 0,
    handles: 0,
  });
}

/** Until the build is waiting on a held repository read. */
async function held(w: ServerWorld) {
  for (let attempt = 0; attempt < 300 && w.sftp.heldReads() === 0; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  expect(w.sftp.heldReads()).toBeGreaterThan(0);
}

async function start(w: ServerWorld, base: string, path: string, client = w.admin) {
  const response = await client.request({
    method: 'POST',
    url: `${base}/preparations`,
    payload: { view: 'logical', path },
  });
  expect([200, 202], response.body).toContain(response.statusCode);
  return diskPreparationSchema.parse(response.json());
}

async function settle(w: ServerWorld, base: string, id: string): Promise<DiskPreparation> {
  const seen = new Set<string>();
  for (let attempt = 0; attempt < 600; attempt += 1) {
    const response = await w.admin.get(`${base}/preparations/${id}`);
    expect(response.statusCode, response.body).toBe(200);
    const preparation = diskPreparationSchema.parse(response.json());
    seen.add(preparation.state);
    expect(preparation.compressedDone).toBeLessThanOrEqual(preparation.compressedTotal);
    if (['ready', 'failed', 'cancelled'].includes(preparation.state)) return preparation;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Preparation did not finish: ${[...seen].join(', ')}`);
}

async function otherAdmin(w: ServerWorld): Promise<TestClient> {
  await w.context.pool.execute(
    `INSERT INTO users (id, username, display_name, password_hash, role) VALUES (UUID(), 'second', 'S', ?, 'admin')`,
    [await w.context.dependencies.passwords.hash(ADMIN_PASSWORD)],
  );
  const client = new TestClient(w.context.app);
  expect((await client.login('second', ADMIN_PASSWORD)).statusCode).toBe(200);
  return client;
}

describe('Disk Image Explorer: large deflated images', () => {
  it('explores an extensionless deflated raw disk: prepare once, then browse it at random', async () => {
    const w = await serverWorld({ overrides: { disks: policy() } });
    const disk = image('fat16-mbr.img');
    const { base } = await version(w, {
      [EXTENSIONLESS]: disk,
      'README.txt': Buffer.from('notes'),
    });

    const access = diskAccessSchema.parse(
      (await w.admin.get(`${base}/access?${q(EXTENSIONLESS)}`)).json(),
    );
    expect(access).toMatchObject({
      access: 'index',
      ready: false,
      preparing: false,
      autoPrepare: true,
    });
    expect(access.entry.sizeBytes).toBe(disk.length);

    // Without an index, the disk is not opened: it says what it needs.
    const early = await w.admin.get(`${base}?${q(EXTENSIONLESS)}`);
    expect([early.statusCode, errorCode(early)]).toEqual([409, 'disk_preparation_required']);

    const started = await start(w, base, EXTENSIONLESS);
    expect(started.id).toMatch(/^[A-Za-z0-9_-]{22}$/);
    const done = await settle(w, base, started.id);
    expect(done).toMatchObject({ state: 'ready', error: null, sizeBytes: disk.length });
    expect(done.compressedDone).toBe(done.compressedTotal);
    expect(done.index?.checkpoints).toBeGreaterThan(5);
    await released(w);

    const again = diskAccessSchema.parse(
      (await w.admin.get(`${base}/access?${q(EXTENSIONLESS)}`)).json(),
    );
    expect(again.ready).toBe(true);

    w.sftp.resetStats();
    const summaryResponse = await w.admin.get(`${base}?${q(EXTENSIONLESS)}`);
    expect(summaryResponse.statusCode, summaryResponse.body).toBe(200);
    const summary = diskSummarySchema.parse(summaryResponse.json());
    expect([summary.entry.source, summary.integrity, summary.disk.format, summary.scheme]).toEqual([
      'zip-deflated-index',
      'entry-crc',
      'raw',
      'mbr',
    ]);
    expect(summary.partitions[0]?.filesystem.type).toBe('fat16');
    const root = await w.admin.get(
      `${base}/entries?${q(EXTENSIONLESS, { partition: 'p1', guestPath: '[]' })}`,
    );
    expect(root.statusCode, root.body).toBe(200);
    const names = guestListingResponseSchema.parse(root.json()).entries.map((entry) => entry.name);
    expect(names).toContain('README.TXT');
    const file = await w.admin.get(
      `${base}/entry/download?${q(EXTENSIONLESS, { partition: 'p1', guestPath: '["README.TXT"]' })}`,
    );
    expect(file.statusCode).toBe(200);
    expect(sha256(file.rawPayload)).toBe(README_SHA256);
    // Random access: far less than the compressed entry was read to open, list and read a file.
    expect(w.sftp.stats.bytesRead).toBeLessThan(done.compressedTotal);
    await released(w);
  });

  it('keeps preparations to the person and version they were made for', async () => {
    const w = await serverWorld({ overrides: { disks: policy() } });
    const { base } = await version(w, { [EXTENSIONLESS]: image('fat16-mbr.img') });
    const { base: elsewhere } = await version(w, { 'disk/hd.img': image('floppy.img') }, 'Other');
    const mine = await start(w, base, EXTENSIONLESS);
    const second = await otherAdmin(w);
    for (const method of ['GET', 'DELETE'] as const) {
      const theirs = await second.request({ method, url: `${base}/preparations/${mine.id}` });
      expect([theirs.statusCode, errorCode(theirs)]).toEqual([404, 'disk_preparation_not_found']);
      const wrongVersion = await w.admin.request({
        method,
        url: `${elsewhere}/preparations/${mine.id}`,
      });
      expect([wrongVersion.statusCode, errorCode(wrongVersion)]).toEqual([
        404,
        'disk_preparation_not_found',
      ]);
    }
    const malformed = await w.admin.get(`${base}/preparations/not-an-id`);
    expect(malformed.statusCode).toBe(400);
    const anonymous = new TestClient(w.context.app);
    expect((await anonymous.get(`${base}/preparations/${mine.id}`)).statusCode).toBe(401);
    // A POST without the CSRF token is refused before anything starts.
    const forged = await w.admin.request({
      method: 'POST',
      url: `${base}/preparations`,
      payload: { view: 'logical', path: EXTENSIONLESS },
      csrf: false,
    });
    expect(forged.statusCode).toBe(403);
    // The second administrator asking for the same image joins the same build, with an id of their own.
    const theirs = await start(w, base, EXTENSIONLESS, second);
    expect(theirs.id).not.toBe(mine.id);
    expect((await settle(w, base, mine.id)).state).toBe('ready');
    await released(w);
  });

  it('browses NTFS through an index: the NTFS worker reads through the Deflate workers', async () => {
    const w = await serverWorld({ overrides: { disks: policy({ segmentsPerSource: 1 }) } });
    const { base } = await version(w, { 'hdd/w2k': image('ntfs-mbr.img') });
    const done = await settle(w, base, (await start(w, base, 'hdd/w2k')).id);
    expect(done.state).toBe('ready');
    const summary = diskSummarySchema.parse((await w.admin.get(`${base}?${q('hdd/w2k')}`)).json());
    expect([summary.entry.source, summary.partitions[0]?.filesystem.type]).toEqual([
      'zip-deflated-index',
      'ntfs',
    ]);
    const root = await w.admin.get(
      `${base}/entries?${q('hdd/w2k', { partition: 'p1', guestPath: '[]' })}`,
    );
    expect(root.statusCode, root.body).toBe(200);
    expect(
      guestListingResponseSchema.parse(root.json()).entries.map((entry) => entry.name),
    ).toContain('README.TXT');
    // Two files at once, each read through a decode in a Deflate worker while the NTFS worker waits for its bytes.
    const [readme, long] = await Promise.all([
      w.admin.get(
        `${base}/entry/download?${q('hdd/w2k', { partition: 'p1', guestPath: '["README.TXT"]' })}`,
      ),
      w.admin.get(
        `${base}/entry/download?${q('hdd/w2k', { partition: 'p1', guestPath: '["A long file name.txt"]' })}`,
      ),
    ]);
    expect(sha256(readme!.rawPayload)).toBe(README_SHA256);
    expect(sha256(long!.rawPayload)).toBe(
      'd2c028d9494c6f1d5e5ed33f263e6e36f92b4d1fdbd5940b876fcb71920c9bae',
    );
    await released(w);
  });

  it('cancels a preparation, and stops the build once nobody waits for it', async () => {
    const w = await serverWorld({ overrides: { disks: policy({ readChunkBytes: 64 * 1024 }) } });
    const { base } = await version(w, { [EXTENSIONLESS]: image('ntfs-mbr.img') });
    await w.admin.get(`${base}/access?${q(EXTENSIONLESS)}`);
    const release = w.sftp.holdReads(4);
    const started = await start(w, base, EXTENSIONLESS);
    await held(w);
    const cancelled = await w.admin.request({
      method: 'DELETE',
      url: `${base}/preparations/${started.id}`,
    });
    expect(cancelled.statusCode, cancelled.body).toBe(200);
    expect(diskPreparationSchema.parse(cancelled.json()).state).toBe('cancelled');
    release();
    const gone = await w.admin.get(`${base}/preparations/${started.id}`);
    expect(gone.statusCode).toBe(404);
    await released(w);
    const access = diskAccessSchema.parse(
      (await w.admin.get(`${base}/access?${q(EXTENSIONLESS)}`)).json(),
    );
    expect([access.ready, access.preparing]).toEqual([false, false]);
  });

  it('refuses a large file that is not a disk from its first bytes, without reading the rest', async () => {
    const w = await serverWorld({ overrides: { disks: policy() } });
    // Text that compresses well, ending its first sector with the boot signature.
    const text = Buffer.alloc(24 * MiB, 'EmuCat is not a disk image. ');
    text[510] = 0x55;
    text[511] = 0xaa;
    const { base } = await version(w, { 'notes/LOG': text });
    w.sftp.resetStats();
    const started = await start(w, base, 'notes/LOG');
    const done = await settle(w, base, started.id);
    expect([done.state, done.error]).toEqual(['failed', 'disk_not_recognized']);
    expect(w.sftp.stats.bytesRead).toBeLessThan(done.compressedTotal + 256 * 1024);
    await released(w);
  });

  it('fails a preparation whose archive was replaced, and keeps nothing of it', async () => {
    const w = await serverWorld({ overrides: { disks: policy() } });
    const { base, key, zip } = await version(w, { [EXTENSIONLESS]: image('fat16-mbr.img') });
    await w.admin.get(`${base}/access?${q(EXTENSIONLESS)}`);
    const release = w.sftp.holdReads(2);
    const started = await start(w, base, EXTENSIONLESS);
    await held(w);
    await w.put(key, zip);
    const later = new Date(Date.now() + 3_600_000);
    utimesSync(join(w.sftp.root, key), later, later);
    release();
    const done = await settle(w, base, started.id);
    expect([done.state, done.error]).toEqual(['failed', 'archive_changed']);
    const access = diskAccessSchema.parse(
      (await w.admin.get(`${base}/access?${q(EXTENSIONLESS)}`)).json(),
    );
    expect(access.ready).toBe(false);
    await released(w);
  });
});

describe('Disk Image Explorer: repository connection loss (M3)', () => {
  it('fails a build whose repository connection is lost, with its own error, and a new one succeeds', async () => {
    const w = await serverWorld({ overrides: { disks: policy({ readChunkBytes: 64 * 1024 }) } });
    const { base } = await version(w, { [EXTENSIONLESS]: image('fat16-mbr.img') });
    await w.admin.get(`${base}/access?${q(EXTENSIONLESS)}`);
    const release = w.sftp.holdReads(4);
    const started = await start(w, base, EXTENSIONLESS);
    await held(w);
    // The NAS restarts, or the network drops: every SSH connection ends while the build waits on a read.
    expect(w.sftp.dropConnections()).toBeGreaterThan(0);
    release();
    const done = await settle(w, base, started.id);
    expect(done.state).toBe('failed');
    // Said as what it is, a lost connection (its text: interrupted, try again), not as an engine failure.
    expect(['upload_interrupted', 'repository_unreachable']).toContain(done.error);
    expect(done.index).toBeNull();
    await released(w);
    // Nothing of the lost build was kept, and asking again works on a new connection.
    const again = await settle(w, base, (await start(w, base, EXTENSIONLESS)).id);
    expect([again.state, again.error]).toEqual(['ready', null]);
    const summary = await w.admin.get(`${base}?${q(EXTENSIONLESS)}`);
    expect(summary.statusCode, summary.body).toBe(200);
    expect(diskSummarySchema.parse(summary.json()).entry.source).toBe('zip-deflated-index');
  });

  it('keeps browsing an open disk after its repository connection is lost', async () => {
    const w = await serverWorld({ overrides: { disks: policy() } });
    const disk = image('fat16-mbr.img');
    const { base } = await version(w, { [EXTENSIONLESS]: disk });
    const done = await settle(w, base, (await start(w, base, EXTENSIONLESS)).id);
    expect(done.state).toBe('ready');
    const list = (guestPath: string[]) =>
      w.admin.get(
        `${base}/entries?${q(EXTENSIONLESS, { partition: 'p1', guestPath: JSON.stringify(guestPath) })}`,
      );
    expect((await list([])).statusCode).toBe(200);
    w.sftp.dropConnections();
    // The open disk finds its connection gone and is opened again, once, within the same request (M3: before, every
    // request failed with "The SSH connection closed" for as long as the disk was in use).
    const response = await list(['DOCS']);
    expect(response.statusCode, response.body).toBe(200);
    expect(guestListingResponseSchema.parse(response.json()).entries.length).toBeGreaterThan(0);
    await released(w);
  });
});
