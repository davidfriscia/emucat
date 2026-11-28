/**
 * Disk Image Explorer through the whole server path with the seven real disk images of the M1 acceptance set
 * (decision 0062): each image is the stored entry of a ZIP64 VM archive that the test SFTP server serves virtually,
 * reading the image where it lies, read-only, never copied. What the API answers is compared with the same
 * independent references as `disk-fixtures.test.ts`, and the bytes read from the repository are counted.
 *
 * Runs only with `EMUCAT_DISK_FIXTURES=1`. With `EMUCAT_DISK_METRICS=<file>`, writes what it measured there as JSON.
 */
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, openSync, readSync, statSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { crc32 } from 'node:zlib';
import { diskSummarySchema, guestListingResponseSchema, type GuestEntry } from '@emucat/contracts';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { insertVm } from './browser-app.js';
import { vmZip64, type VirtualZip } from './archive-sources.js';
import { fixturePath, REFERENCE } from './disk-references.js';
import { closeServers, serverWorld, type ServerWorld } from './server-world.js';
import { closeWorlds } from './version-world.js';

const enabled = process.env.EMUCAT_DISK_FIXTURES === '1';
const CHUNK = 8 * 1024 * 1024;

afterEach(async () => {
  await closeWorlds();
  await closeServers();
});

const descriptors: number[] = [];
afterAll(() => {
  for (const fd of descriptors.splice(0)) closeSync(fd);
});

/** CRC-32 and SHA-256 of a local file, streamed. */
function digestFile(fd: number, size: number) {
  const hash = createHash('sha256');
  let crc = 0;
  const buffer = Buffer.alloc(CHUNK);
  for (let offset = 0; offset < size;) {
    const read = readSync(fd, buffer, 0, Math.min(CHUNK, size - offset), offset);
    const piece = buffer.subarray(0, read);
    crc = crc32(piece, crc);
    hash.update(piece);
    offset += read;
  }
  return { crc32: crc >>> 0, sha256: hash.digest('hex') };
}

async function digestZip(zip: VirtualZip): Promise<string> {
  const hash = createHash('sha256');
  for (let offset = 0; offset < zip.sizeBytes; offset += CHUNK) {
    hash.update(await zip.read(offset, Math.min(CHUNK, zip.sizeBytes - offset)));
  }
  return hash.digest('hex');
}

/** One VM version whose archive holds fixture `n` at its root, stored, served without copying. */
async function fixtureVersion(w: ServerWorld, n: number) {
  const path = fixturePath(n);
  const fd = openSync(path, 'r');
  descriptors.push(fd);
  const { size, mtimeMs } = statSync(path);
  const digest = digestFile(fd, size);
  const vmName = `Fixture${n}`;
  const name = basename(path);
  const { zip, manifestSha256 } = vmZip64('86box', vmName, [
    { name, stored: true, file: { fd, size, crc32: digest.crc32, sha256: digest.sha256 } },
  ]);
  zip.bytesRead = 0;
  const archiveSha256 = await digestZip(zip);
  await insertVm(w.context.pool, { emulatorType: '86box', vmName });
  const { id, key } = await w.insertVirtualVersion(
    { sizeBytes: zip.sizeBytes, mtimeMs, read: (offset, length) => zip.read(offset, length) },
    archiveSha256,
    { vm: { emulatorType: '86box', vmName } },
  );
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
      zip.sizeBytes,
      archiveSha256,
      manifestSha256,
    ],
  );
  return {
    base: `/admin/vms/86box/${vmName}/versions/${id}/archive/disk`,
    name,
    size,
    sha256: digest.sha256,
  };
}

const q = (path: string, extra: Record<string, string> = {}) =>
  new URLSearchParams({ view: 'logical', path, ...extra }).toString();
const g = (
  path: string,
  partition: string,
  guestPath: string[],
  extra: Record<string, string> = {},
) => q(path, { partition, guestPath: JSON.stringify(guestPath), ...extra });

interface Measure {
  status: number;
  ms: number;
  bytesRead: number;
  reads: number;
}

async function measure(
  w: ServerWorld,
  url: string,
): Promise<Measure & { body: Buffer; json: () => unknown }> {
  w.sftp.resetStats();
  const started = performance.now();
  const response = await w.admin.get(url);
  return {
    status: response.statusCode,
    ms: Math.round(performance.now() - started),
    bytesRead: w.sftp.stats.bytesRead,
    reads: w.sftp.stats.reads.length,
    body: response.rawPayload,
    json: () => response.json(),
  };
}

const metrics: Record<string, unknown> = {};
afterAll(() => {
  const file = process.env.EMUCAT_DISK_METRICS;
  if (enabled && file) writeFileSync(file, `${JSON.stringify(metrics, null, 2)}\n`);
});

describe.skipIf(!enabled)('Disk Image Explorer real fixtures through the API', () => {
  for (const n of [1, 2, 3, 4, 5, 6, 7]) {
    it(
      `${n}: browses the image inside a VM archive as the references say`,
      { timeout: 600_000 },
      async () => {
        const w = await serverWorld();
        const fixture = await fixtureVersion(w, n);
        const strip = (result: Awaited<ReturnType<typeof measure>>): Measure => ({
          status: result.status,
          ms: result.ms,
          bytesRead: result.bytesRead,
          reads: result.reads,
        });
        const record: Record<string, unknown> = { imageBytes: fixture.size };

        const summary = await measure(w, `${fixture.base}?${q(fixture.name)}`);
        expect(summary.status, summary.body.toString()).toBe(200);
        const info = diskSummarySchema.parse(summary.json());
        record.summary = strip(summary);
        record.layout = [
          info.disk.format,
          info.scheme,
          info.partitions.map((p) => [p.id, p.filesystem.type]),
        ];
        // Again, from the open disk.
        record.summaryAgain = strip(await measure(w, `${fixture.base}?${q(fixture.name)}`));

        const listings: Record<string, unknown> = {};
        const files: Record<string, unknown> = {};
        for (const [m, partition, segments, expected] of REFERENCE) {
          if (m !== n) continue;
          const label = `${partition}:/${segments.join('/')}`;
          if (typeof expected === 'number') {
            const names: string[] = [];
            let offset = 0;
            let first: Measure | null = null;
            for (;;) {
              const page = await measure(
                w,
                `${fixture.base}/entries?${g(fixture.name, partition, segments, { offset: String(offset), limit: '1000' })}`,
              );
              expect(page.status, page.body.toString()).toBe(200);
              first ??= strip(page);
              const listing = guestListingResponseSchema.parse(page.json());
              names.push(...listing.entries.map((e: GuestEntry) => e.name));
              if (listing.nextOffset === null) break;
              offset = listing.nextOffset;
            }
            expect(names.length, label).toBe(expected);
            listings[label] = first;
          } else {
            const download = await measure(
              w,
              `${fixture.base}/entry/download?${g(fixture.name, partition, segments)}`,
            );
            expect(download.status, download.body.toString()).toBe(200);
            if (expected.size !== null) expect(download.body.length, label).toBe(expected.size);
            expect(createHash('sha256').update(download.body).digest('hex'), label).toBe(
              expected.sha256,
            );
            files[label] = { ...strip(download), sizeBytes: download.body.length };
          }
        }
        record.listings = listings;
        record.files = files;

        // The largest directories of the Windows images, as far as the resource limits allow, with typed answers.
        const large: Record<string, unknown> = {};
        const windows =
          n === 6 ? (['p1', 'WINDOWS'] as const) : n === 7 ? (['p2', 'Windows'] as const) : null;
        if (windows) {
          const [partition, folder] = windows;
          const parent = guestListingResponseSchema.parse(
            (
              await w.admin.get(
                `${fixture.base}/entries?${g(fixture.name, partition, [folder], { limit: '1000' })}`,
              )
            ).json(),
          );
          const targets = parent.entries
            .filter((e) => /^(system32|winsxs)$/iu.test(e.name))
            .map((e) => e.name);
          expect(targets.length).toBe(2);
          for (const target of targets) {
            const page = await measure(
              w,
              `${fixture.base}/entries?${g(fixture.name, partition, [folder, target], { limit: '1000' })}`,
            );
            const payload = page.json() as { total?: number; error?: { code: string } };
            expect(
              page.status === 200 ||
                ['guest_directory_too_large', 'disk_read_budget_exceeded'].includes(
                  payload.error?.code ?? '',
                ),
              page.body.toString(),
            ).toBe(true);
            large[`${partition}:/${folder}/${target}`] = {
              ...strip(page),
              total: payload.total ?? null,
              error: payload.error?.code ?? null,
            };
          }
        }
        record.large = large;
        metrics[String(n)] = record;
        expect(statSync(fixturePath(n)).size).toBe(fixture.size);
      },
    );
  }
});
