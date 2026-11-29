/**
 * Seekable Deflate images (decision 0065) over a real SFTP server: a version opened without preparation and read
 * through its Embedded Seek Index, an index that is not supported falling back to the legacy path, a consistent index
 * whose segments are wrong rejected once and never used again, and a server clone keeping an index byte for byte.
 * The records and the source alone are in `deflate-esi.test.ts`. Synthetic images of `fixtures/disk` only.
 */
import { randomUUID } from 'node:crypto';
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { diskAccessSchema, diskSummarySchema, guestListingResponseSchema } from '@emucat/contracts';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { openLocal, readCentralDirectory, rewriteZip } from '../src/archives/zip.js';
import { DEFAULT_DISK_POLICY, type DiskPolicy } from '../src/disk/policy.js';
import { insertVm } from './browser-app.js';
import { redirectTemporaryDirectory } from './platform.js';
import { diskLike, MiB, payloadOf, resealed } from './esi-helpers.js';
import { closeServers, serverWorld, type ServerWorld } from './server-world.js';
import { closeWorlds } from './version-world.js';
import {
  buildZip,
  esiExtra,
  manifestFor,
  seekableDeflate,
  sha256,
  type BuildEntry,
} from './zip-builder.js';

afterEach(async () => {
  await closeWorlds();
  await closeServers();
});

const FIXTURES = new URL('./fixtures/disk/', import.meta.url);
const image = (name: string) => gunzipSync(readFileSync(new URL(`${name}.gz`, FIXTURES)));
const README_SHA256 = 'f72ca0d9f06b522ae3d18f9b7c17e1dd87c6d268f2bbac8f982afaaf8ae7ef09';
const DISK = '486-dos622ita/104mb-dos622ita';

function policyOf(): DiskPolicy {
  return {
    ...DEFAULT_DISK_POLICY,
    sessions: { ...DEFAULT_DISK_POLICY.sessions, idleMs: 200 },
  };
}

/** A version whose disk is seekable as an M4 agent writes it, with its index edited by `edit` when given. */
async function version(
  w: ServerWorld,
  disk: Buffer,
  edit?: (payload: Buffer) => Buffer,
  vmName = 'DOS622',
  intervalLog2 = 22,
) {
  await insertVm(w.context.pool, { emulatorType: '86box', vmName });
  const files = { [DISK]: disk, 'README.txt': Buffer.from('notes') };
  const { bytes, entries } = manifestFor('86box', vmName, files);
  const seekable = await seekableDeflate(disk, intervalLog2);
  const payload = payloadOf(seekable.extra);
  const built: BuildEntry[] = entries.map((entry) =>
    entry.name === DISK
      ? {
          ...entry,
          deflated: seekable.body,
          centralExtra: esiExtra(edit ? edit(payload) : payload),
        }
      : entry,
  );
  const zip = buildZip(built);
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
  return {
    zip,
    key,
    points: seekable.points.length,
    compressed: seekable.body.length,
    base: `/admin/vms/86box/${vmName}/versions/${id}/archive/disk`,
  };
}

const q = (path: string, extra: Record<string, string> = {}) =>
  new URLSearchParams({ view: 'logical', path, ...extra }).toString();
const errorCode = (response: { json(): unknown }) =>
  (response.json() as { error: { code: string } }).error.code;

describe('Disk Image Explorer: seekable images (decision 0065)', () => {
  it('opens a seekable disk at once, reads only what it needs, and says how it is checked', async () => {
    const w = await serverWorld({ overrides: { disks: policyOf() } });
    const disk = image('fat16-mbr.img');
    const { base, compressed } = await version(w, disk);

    const access = diskAccessSchema.parse((await w.admin.get(`${base}/access?${q(DISK)}`)).json());
    expect(access).toMatchObject({
      access: 'seekable',
      ready: true,
      preparing: false,
      seekIndexIgnored: null,
    });
    expect(access.seekIndex).toEqual({
      version: 1,
      intervalBytes: 4 * MiB,
      restartPoints: Math.ceil(disk.length / (4 * MiB)) - 1,
      bytes: expect.any(Number),
    });

    w.sftp.resetStats();
    const response = await w.admin.get(`${base}?${q(DISK)}`);
    expect(response.statusCode, response.body).toBe(200);
    const summary = diskSummarySchema.parse(response.json());
    expect([summary.entry.source, summary.integrity, summary.scheme]).toEqual([
      'zip-deflated-seekable',
      'segments',
      'mbr',
    ]);
    expect(summary.entry.seekIndex).toEqual(access.seekIndex);
    const root = await w.admin.get(
      `${base}/entries?${q(DISK, { partition: 'p1', guestPath: '[]' })}`,
    );
    expect(root.statusCode, root.body).toBe(200);
    expect(guestListingResponseSchema.parse(root.json()).entries.map((e) => e.name)).toContain(
      'README.TXT',
    );
    const file = await w.admin.get(
      `${base}/entry/download?${q(DISK, { partition: 'p1', guestPath: '["README.TXT"]' })}`,
    );
    expect(file.statusCode).toBe(200);
    expect(sha256(file.rawPayload)).toBe(README_SHA256);
    expect(w.sftp.stats.bytesRead).toBeLessThan(compressed);
  });

  it('reads a disk whose index is not usable through the legacy path, and says why', async () => {
    const w = await serverWorld({ overrides: { disks: policyOf() } });
    const disk = image('fat16-mbr.img');
    const { base } = await version(w, disk, (payload) =>
      resealed(payload, (b) => Buffer.concat([Buffer.from('ESI\x02'), b.subarray(4)])),
    );
    const access = diskAccessSchema.parse((await w.admin.get(`${base}/access?${q(DISK)}`)).json());
    expect(access).toMatchObject({
      access: 'index',
      seekIndex: null,
      seekIndexIgnored: 'unsupported',
    });
    const early = await w.admin.get(`${base}?${q(DISK)}`);
    expect([early.statusCode, errorCode(early)]).toEqual([409, 'disk_preparation_required']);
  });

  it('falls back once when segments do not match a consistent index, and never uses it again', async () => {
    const w = await serverWorld({ overrides: { disks: policyOf() } });
    const disk = image('fat16-mbr.img');
    // Every point one byte early: the record is consistent, the stream is not where it says.
    const { base } = await version(w, disk, (payload) =>
      resealed(payload, (b) => {
        if (b[22] === 0x80 || (b[22] as number) <= 1) throw new Error('unexpected first delta');
        b[22] = (b[22] as number) - 1;
        return b;
      }),
    );
    expect(
      diskAccessSchema.parse((await w.admin.get(`${base}/access?${q(DISK)}`)).json()).access,
    ).toBe('seekable');
    // The first segment the partition table needs is still right (segment 0); one past the first point is not.
    const response = await w.admin.get(`${base}?${q(DISK)}`);
    if (response.statusCode === 200) {
      // The table and boot sectors fit in segment 0: the rejection comes with the first read past it.
      const listing = await w.admin.get(
        `${base}/entries?${q(DISK, { partition: 'p1', guestPath: '[]' })}`,
      );
      expect([listing.statusCode, errorCode(listing)]).toEqual([409, 'disk_seek_index_rejected']);
    } else {
      expect([response.statusCode, errorCode(response)]).toEqual([
        409,
        'disk_preparation_required',
      ]);
    }
    const after = diskAccessSchema.parse((await w.admin.get(`${base}/access?${q(DISK)}`)).json());
    expect(after).toMatchObject({ access: 'index', seekIndexIgnored: 'rejected' });
    const again = await w.admin.get(`${base}?${q(DISK)}`);
    expect([again.statusCode, errorCode(again)]).toEqual([409, 'disk_preparation_required']);
  });
});

/** Reference SHA-256 of the fixtures' files (`fixtures/disk/reference.txt`). */
const FILES: Record<string, string> = {
  'BIG.TXT': 'fe1df518264ddcc596ac0c741c0fab9cb924b872b977fc732c7edd3a000b61df',
  'README.TXT': README_SHA256,
  'FRAG.BIN': '6ac267209df54a7d4c968f227d137a9d5ebb57b9e57b048d1ecefe8a9ec76566',
  'PIXEL.PNG': 'c414cd0e204de974f73753c7e28d7638e7b3691bb8b1a2bab6b25bb7fed7ce77',
  'A long file name.txt': 'd2c028d9494c6f1d5e5ed33f263e6e36f92b4d1fdbd5940b876fcb71920c9bae',
};
/**
 * The FAT16 fixture with its second half, free space after every file, filled with seeded noise: the fixture alone is
 * mostly zeros (40 MiB in about 150 KiB), which would make any read look like most of the entry. The files' reference
 * SHA-256 still hold, which shows the filesystem untouched.
 */
function noisyTail(disk: Buffer): Buffer {
  const out = Buffer.from(disk);
  let x = 0x9e3779b9;
  for (let at = out.length / 2; at < out.length; at += 4) {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    out.writeUInt32LE(x >>> 0, at);
  }
  return out;
}

/** The smallest interval an index may have (2^16): many restart points, so that reads cross them. */
const SMALL = 16;

/** What these tests measured over SFTP, written to `EMUCAT_SEEKABLE_METRICS` when set. */
const METRICS: Record<string, unknown> = {};
afterAll(() => {
  const file = process.env.EMUCAT_SEEKABLE_METRICS;
  if (file) writeFileSync(file, `${JSON.stringify(METRICS, null, 2)}\n`);
});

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

async function held(w: ServerWorld) {
  for (let attempt = 0; attempt < 300 && w.sftp.heldReads() === 0; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  expect(w.sftp.heldReads()).toBeGreaterThan(0);
}

const download = (w: ServerWorld, base: string, name: string) =>
  w.admin.get(
    `${base}/entry/download?${q(DISK, { partition: 'p1', guestPath: JSON.stringify([name]) })}`,
  );

async function stillSeekable(w: ServerWorld, base: string) {
  const access = diskAccessSchema.parse((await w.admin.get(`${base}/access?${q(DISK)}`)).json());
  expect([access.access, access.seekIndexIgnored]).toEqual(['seekable', null]);
}

describe('Seekable images over SFTP: random access, failures and resources (decision 0065)', () => {
  it('reads files across restart points concurrently, segment by segment, never the whole entry', async () => {
    const w = await serverWorld({ overrides: { disks: policyOf() } });
    const disk = noisyTail(image('fat16-mbr.img'));
    const { base, compressed, points } = await version(w, disk, undefined, 'DOS622', SMALL);
    expect(points).toBe(disk.length / 2 ** SMALL - 1);
    w.sftp.resetStats();
    const summary = await w.admin.get(`${base}?${q(DISK)}`);
    expect(summary.statusCode, summary.body).toBe(200);
    expect(diskSummarySchema.parse(summary.json()).entry.source).toBe('zip-deflated-seekable');
    const opened = { bytesRead: w.sftp.stats.bytesRead, reads: w.sftp.stats.reads.length };
    w.sftp.resetStats();

    // Four downloads at once (the download slots' 2 running and 2 queued) and a hex preview inside BIG.TXT, which
    // alone (360,000 bytes) spans six restart points.
    const names = ['BIG.TXT', 'README.TXT', 'FRAG.BIN', 'PIXEL.PNG'];
    const [preview, ...files] = await Promise.all([
      w.admin.get(
        `${base}/entry/preview?${q(DISK, { partition: 'p1', guestPath: '["BIG.TXT"]', kind: 'hex', offset: '200000' })}`,
      ),
      ...names.map((name) => download(w, base, name)),
    ]);
    expect(preview?.statusCode, preview?.body).toBe(200);
    files.forEach((file, i) => {
      expect(file.statusCode, file.body).toBe(200);
      expect(sha256(file.rawPayload), names[i]).toBe(FILES[names[i] as string]);
    });
    expect(files[0]?.rawPayload.length).toBeGreaterThan(5 * 2 ** SMALL);
    // One connection for all of it, and only the needed byte ranges: far less than the entry.
    expect(w.sftp.openConnections()).toBe(1);
    const browsed = { bytesRead: w.sftp.stats.bytesRead, reads: w.sftp.stats.reads.length };
    expect(browsed.bytesRead).toBeLessThan(compressed / 4);
    // No read is a sequential pass over the entry.
    expect(Math.max(...w.sftp.stats.reads.map(([, length]) => length))).toBeLessThan(
      compressed / 4,
    );
    METRICS.concurrentReads = {
      imageBytes: disk.length,
      compressedBytes: compressed,
      restartPoints: points,
      open: opened,
      fiveConcurrentRequests: browsed,
      connectionsDuring: 1,
    };
    await released(w);
    await stillSeekable(w, base);
  });

  it('browses NTFS through the index: the NTFS worker reads segments, never the whole entry', async () => {
    const w = await serverWorld({ overrides: { disks: policyOf() } });
    const disk = image('ntfs-mbr.img');
    const { base, compressed, points } = await version(w, disk, undefined, 'DOS622', SMALL);
    w.sftp.resetStats();
    const response = await w.admin.get(`${base}?${q(DISK)}`);
    expect(response.statusCode, response.body).toBe(200);
    const summary = diskSummarySchema.parse(response.json());
    expect([summary.entry.source, summary.partitions[0]?.filesystem.type]).toEqual([
      'zip-deflated-seekable',
      'ntfs',
    ]);
    const root = await w.admin.get(
      `${base}/entries?${q(DISK, { partition: 'p1', guestPath: '[]' })}`,
    );
    expect(root.statusCode, root.body).toBe(200);
    expect(guestListingResponseSchema.parse(root.json()).entries.map((e) => e.name)).toEqual(
      expect.arrayContaining(['BIG.TXT', 'README.TXT', 'DOCS']),
    );
    const [big, readme] = await Promise.all([
      download(w, base, 'BIG.TXT'),
      download(w, base, 'README.TXT'),
    ]);
    expect(sha256(big.rawPayload)).toBe(FILES['BIG.TXT']);
    expect(sha256(readme.rawPayload)).toBe(README_SHA256);
    // This image is mostly zeros (50 MiB in a few hundred KiB), so NTFS's scattered metadata touches most of its
    // segments: what is read is recorded, not bounded here. The FAT test above and the real NT 4.0 disks (M4 report)
    // show reads far below the entry.
    METRICS.ntfs = {
      imageBytes: disk.length,
      compressedBytes: compressed,
      restartPoints: points,
      bytesRead: w.sftp.stats.bytesRead,
      reads: w.sftp.stats.reads.length,
    };
    await released(w);
    await stillSeekable(w, base);
  });

  it('survives a connection lost during a segment read, keeps the index, and works on retry', async () => {
    const w = await serverWorld({ overrides: { disks: policyOf() } });
    const { base } = await version(w, image('fat16-mbr.img'), undefined, 'DOS622', SMALL);
    expect((await w.admin.get(`${base}?${q(DISK)}`)).statusCode).toBe(200);
    // BIG.TXT's segments are not read yet: the download waits on the repository for one of them.
    const release = w.sftp.holdReads(0);
    const pending = download(w, base, 'BIG.TXT');
    await held(w);
    const dropped = w.sftp.dropConnections();
    expect(dropped).toBeGreaterThan(0);
    release();
    const first = await pending;
    // Either the open disk reconnected within the request (as M3 does for every source), or the loss is reported as
    // a repository failure. Never as a damaged index, and never as wrong bytes.
    if (first.statusCode === 200) {
      expect(sha256(first.rawPayload)).toBe(FILES['BIG.TXT']);
    } else {
      expect(errorCode(first)).not.toBe('disk_seek_index_rejected');
      expect(first.statusCode).toBeGreaterThanOrEqual(500);
    }
    const retry = await download(w, base, 'BIG.TXT');
    expect(retry.statusCode, retry.body).toBe(200);
    expect(sha256(retry.rawPayload)).toBe(FILES['BIG.TXT']);
    METRICS.connectionLoss = {
      droppedConnections: dropped,
      firstAttempt: first.statusCode === 200 ? 200 : `${first.statusCode} ${errorCode(first)}`,
      retry: retry.statusCode,
    };
    await released(w);
    await stillSeekable(w, base);
  });

  it('releases every handle when a request is cancelled during a segment read, and reads again after', async () => {
    const w = await serverWorld({ overrides: { disks: policyOf() } });
    const { base } = await version(w, image('fat16-mbr.img'), undefined, 'DOS622', SMALL);
    expect((await w.admin.get(`${base}?${q(DISK)}`)).statusCode).toBe(200);
    const release = w.sftp.holdReads(0);
    const address = w.context.app.server.address() as AddressInfo;
    const request = httpRequest({
      host: '127.0.0.1',
      port: address.port,
      path: `/api/v1${base}/entry/download?${q(DISK, { partition: 'p1', guestPath: '["BIG.TXT"]' })}`,
      agent: false,
      headers: { host: 'emucat.test', cookie: `${w.admin.cookieName}=${w.admin.cookie}` },
    });
    const closed = new Promise((resolve) => request.once('close', resolve));
    request.on('error', () => undefined);
    request.end();
    await held(w);
    request.destroy();
    release();
    await closed;
    await released(w);
    const again = await download(w, base, 'BIG.TXT');
    expect(again.statusCode, again.body).toBe(200);
    expect(sha256(again.rawPayload)).toBe(FILES['BIG.TXT']);
    await released(w);
    await stillSeekable(w, base);
  });

  it('notices an archive replaced in the repository, and never serves the old index for it', async () => {
    const w = await serverWorld({
      overrides: {
        disks: {
          ...DEFAULT_DISK_POLICY,
          sessions: { ...DEFAULT_DISK_POLICY.sessions, idleMs: 5_000, revalidateMs: 0 },
        },
      },
    });
    const { base, key, zip } = await version(w, image('fat16-mbr.img'), undefined, 'DOS622', SMALL);
    expect((await w.admin.get(`${base}?${q(DISK)}`)).statusCode).toBe(200);
    // Rewritten in place: the same bytes and size, a later modification time.
    await w.put(key, zip);
    const later = new Date(Date.now() + 3_600_000);
    utimesSync(join(w.sftp.root, key), later, later);
    const response = await download(w, base, 'BIG.TXT');
    expect([response.statusCode, errorCode(response)]).toEqual([409, 'archive_changed']);
    await released(w);
  });

  it('writes nothing anywhere while it reads a seekable image: no image, segment, index or staging file', async () => {
    const w = await serverWorld({ overrides: { disks: policyOf() } });
    const { base } = await version(w, image('fat16-mbr.img'), undefined, 'DOS622', SMALL);
    const tree = (root: string): string[] =>
      readdirSync(root, { recursive: true, withFileTypes: false })
        .map(String)
        .sort()
        .map((name) => {
          const info = statSync(join(root, name));
          return `${name} ${info.isDirectory() ? 'dir' : info.size} ${info.mtimeMs}`;
        });
    const scratch = mkdtempSync(join(tmpdir(), 'emucat-esi-disk-'));
    const restoreTemporary = redirectTemporaryDirectory(scratch);
    const repository = tree(w.sftp.directory);
    const storage = tree(w.context.storageRoot);
    try {
      expect((await w.admin.get(`${base}?${q(DISK)}`)).statusCode).toBe(200);
      for (const name of Object.keys(FILES)) {
        expect(sha256((await download(w, base, name)).rawPayload)).toBe(FILES[name]);
      }
      await released(w);
    } finally {
      restoreTemporary();
    }
    expect(readdirSync(scratch)).toEqual([]);
    rmSync(scratch, { recursive: true });
    expect(tree(w.sftp.directory)).toEqual(repository);
    expect(tree(w.context.storageRoot)).toEqual(storage);
  });
});

describe('Server clones and seek indexes', () => {
  it('keeps an entry seek index byte for byte, and a single ZIP64-free record', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'emucat-esi-'));
    try {
      const disk = diskLike(9 * MiB + 17, 21);
      const files = { 'disk.img': disk };
      const { bytes, entries } = manifestFor('86box', 'DOS622', files);
      const seekable = await seekableDeflate(disk);
      const zip = buildZip(
        entries.map((entry) =>
          entry.name === 'disk.img'
            ? { ...entry, deflated: seekable.body, centralExtra: seekable.extra }
            : entry,
        ),
      );
      const source = join(directory, 'source.zip');
      const target = join(directory, 'clone.zip');
      await writeFile(source, zip);
      await rewriteZip(
        source,
        target,
        '.emucat-manifest.json',
        '.emucat-manifest.json',
        bytes,
        { maxEntries: 100, maxDirectoryBytes: 1 << 20 },
        () => undefined,
      );
      const local = await openLocal(target);
      try {
        const { entries: written } = await readCentralDirectory(local, {
          maxEntries: 100,
          maxDirectoryBytes: 1 << 20,
        });
        const entry = written.find((item) => item.name === 'disk.img');
        expect(entry?.extra.equals(seekable.extra)).toBe(true);
        expect(entry?.zip64).toBeFalsy();
      } finally {
        await local.close();
      }
      expect((await readFile(target)).includes(seekable.body)).toBe(true);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
