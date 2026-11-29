/**
 * Seekable Deflate images (decision 0065) over a real SFTP server: a version opened without preparation and read
 * through its Embedded Seek Index, an index that is not supported falling back to the legacy path, a consistent index
 * whose segments are wrong rejected once and never used again, and a server clone keeping an index byte for byte.
 * The records and the source alone are in `deflate-esi.test.ts`. Synthetic images of `fixtures/disk` only.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { diskAccessSchema, diskSummarySchema, guestListingResponseSchema } from '@emucat/contracts';
import { afterEach, describe, expect, it } from 'vitest';
import { openLocal, readCentralDirectory, rewriteZip } from '../src/archives/zip.js';
import { DEFAULT_DISK_POLICY, type DiskPolicy } from '../src/disk/policy.js';
import { insertVm } from './browser-app.js';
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
) {
  await insertVm(w.context.pool, { emulatorType: '86box', vmName });
  const files = { [DISK]: disk, 'README.txt': Buffer.from('notes') };
  const { bytes, entries } = manifestFor('86box', vmName, files);
  const seekable = await seekableDeflate(disk);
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
