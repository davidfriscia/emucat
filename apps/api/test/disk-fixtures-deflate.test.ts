/**
 * Large deflated disk images (decision 0063) with real disk images of the M1 acceptance set: each image is Deflated
 * here, in memory, as the agent stores a file without a known extension (zlib level 6, like miniz's default), into a
 * VM archive that the test SFTP server serves virtually. The archive is prepared through the API (one verified pass)
 * and browsed by random access; what it answers is compared with the independent references of
 * `disk-fixtures.test.ts`. Fixture 4 is `104mb-dos622ita`, the extensionless image M1 could not open.
 *
 * The images are only read: their size, modification time and SHA-256 are checked before and after. Nothing is
 * written next to them, and nothing of them is committed.
 *
 * Runs only with `EMUCAT_DISK_FIXTURES=1`. With `EMUCAT_DEFLATE_METRICS=<file>`, writes what it measured as JSON.
 */
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import {
  diskAccessSchema,
  diskPreparationSchema,
  diskSummarySchema,
  guestListingResponseSchema,
  type GuestEntry,
} from '@emucat/contracts';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { insertVm } from './browser-app.js';
import { vmZip64 } from './archive-sources.js';
import { fixturePath, REFERENCE } from './disk-references.js';
import { closeServers, serverWorld, type ServerWorld } from './server-world.js';
import { closeWorlds } from './version-world.js';

const enabled = process.env.EMUCAT_DISK_FIXTURES === '1';
/** The extensionless 86Box image, the 86Box ISO, and the fixed VHD of Windows 98. */
const FIXTURES = (process.env.EMUCAT_DEFLATE_FIXTURES ?? '4,3,5').split(',').map(Number);

afterEach(async () => {
  await closeWorlds();
  await closeServers();
});

interface Integrity {
  size: number;
  mtimeMs: number;
  sha256: string;
}

const integrityOf = (path: string, data?: Buffer): Integrity => {
  const { size, mtimeMs } = statSync(path);
  const bytes = data ?? readFileSync(path);
  return { size, mtimeMs, sha256: createHash('sha256').update(bytes).digest('hex') };
};

const metrics: Record<string, unknown> = {};
afterAll(() => {
  const file = process.env.EMUCAT_DEFLATE_METRICS;
  if (enabled && file) writeFileSync(file, `${JSON.stringify(metrics, null, 2)}\n`);
});

const q = (path: string, extra: Record<string, string> = {}) =>
  new URLSearchParams({ view: 'logical', path, ...extra }).toString();
const g = (
  path: string,
  partition: string,
  guestPath: string[],
  extra: Record<string, string> = {},
) => q(path, { partition, guestPath: JSON.stringify(guestPath), ...extra });

async function deflatedVersion(w: ServerWorld, n: number, data: Buffer) {
  const name = basename(fixturePath(n));
  const vmName = `Deflated${n}`;
  const started = performance.now();
  const { zip, manifestSha256 } = vmZip64('86box', vmName, [{ name, data }]);
  const hash = createHash('sha256');
  for (let offset = 0; offset < zip.sizeBytes; offset += 8 * 1024 * 1024) {
    hash.update(await zip.read(offset, Math.min(8 * 1024 * 1024, zip.sizeBytes - offset)));
  }
  const archiveSha256 = hash.digest('hex');
  const zipMs = Math.round(performance.now() - started);
  const archive = { length: zip.sizeBytes };
  await insertVm(w.context.pool, { emulatorType: '86box', vmName });
  const { id, key } = await w.insertVirtualVersion(
    {
      sizeBytes: zip.sizeBytes,
      mtimeMs: Date.now(),
      read: (offset, length) => zip.read(offset, length),
    },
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
      archive.length,
      archiveSha256,
      manifestSha256,
    ],
  );
  return {
    base: `/admin/vms/86box/${vmName}/versions/${id}/archive/disk`,
    name,
    archiveBytes: archive.length,
    zipMs,
  };
}

async function timed(w: ServerWorld, url: string) {
  w.sftp.resetStats();
  const started = performance.now();
  const response = await w.admin.get(url);
  return {
    response,
    measure: {
      status: response.statusCode,
      ms: Math.round(performance.now() - started),
      bytesRead: w.sftp.stats.bytesRead,
      reads: w.sftp.stats.reads.length,
    },
  };
}

describe.skipIf(!enabled)('Large deflated real disk images through the API', () => {
  for (const n of FIXTURES) {
    it(
      `${n}: prepares the deflated image once and browses it as the references say`,
      { timeout: 1_800_000 },
      async () => {
        const path = fixturePath(n);
        const data = readFileSync(path);
        const before = integrityOf(path, data);
        const w = await serverWorld();
        const fixture = await deflatedVersion(w, n, data);
        const record: Record<string, unknown> = {
          imageBytes: data.length,
          archiveBytes: fixture.archiveBytes,
          zipMs: fixture.zipMs,
        };

        const access = diskAccessSchema.parse(
          (await w.admin.get(`${fixture.base}/access?${q(fixture.name)}`)).json(),
        );
        expect(access.access).toBe('index');
        record.access = {
          compressedBytes: access.entry.compressedSizeBytes,
          autoPrepare: access.autoPrepare,
        };

        w.sftp.resetStats();
        const rssBefore = process.memoryUsage().rss;
        const started = performance.now();
        const post = await w.admin.request({
          method: 'POST',
          url: `${fixture.base}/preparations`,
          payload: { view: 'logical', path: fixture.name },
        });
        expect(post.statusCode, post.body).toBe(202);
        let preparation = diskPreparationSchema.parse(post.json());
        const states = new Set<string>([preparation.state]);
        let peakRss = rssBefore;
        while (!['ready', 'failed', 'cancelled'].includes(preparation.state)) {
          await new Promise((resolve) => setTimeout(resolve, 100));
          peakRss = Math.max(peakRss, process.memoryUsage().rss);
          const status = await w.admin.get(`${fixture.base}/preparations/${preparation.id}`);
          expect(status.statusCode, status.body).toBe(200);
          preparation = diskPreparationSchema.parse(status.json());
          states.add(preparation.state);
        }
        expect([preparation.state, preparation.error]).toEqual(['ready', null]);
        record.preparation = {
          ms: Math.round(performance.now() - started),
          serverMs: preparation.elapsedMs,
          bytesRead: w.sftp.stats.bytesRead,
          reads: w.sftp.stats.reads.length,
          checkpoints: preparation.index?.checkpoints,
          indexBytes: preparation.index?.bytes,
          states: [...states],
          rssGrowthBytes: peakRss - rssBefore,
        };
        // One pass: the entry is read once (and its first megabytes once more for the head probe).
        expect(w.sftp.stats.bytesRead).toBeLessThan(
          access.entry.compressedSizeBytes * 2 + 8 * 1024 * 1024,
        );

        const summary = await timed(w, `${fixture.base}?${q(fixture.name)}`);
        expect(summary.measure.status, summary.response.body).toBe(200);
        const info = diskSummarySchema.parse(summary.response.json());
        expect(info.entry.source).toBe('zip-deflated-index');
        record.summary = summary.measure;
        record.layout = [
          info.disk.format,
          info.scheme,
          info.partitions.map((p) => [p.id, p.filesystem.type]),
        ];

        const listings: Record<string, unknown> = {};
        const files: Record<string, unknown> = {};
        for (const [m, partition, segments, expected] of REFERENCE) {
          if (m !== n) continue;
          const label = `${partition}:/${segments.join('/')}`;
          if (typeof expected === 'number') {
            const names: string[] = [];
            let offset = 0;
            let first: unknown = null;
            for (;;) {
              const page = await timed(
                w,
                `${fixture.base}/entries?${g(fixture.name, partition, segments, { offset: String(offset), limit: '1000' })}`,
              );
              expect(page.measure.status, page.response.body).toBe(200);
              first ??= page.measure;
              const listing = guestListingResponseSchema.parse(page.response.json());
              names.push(...listing.entries.map((e: GuestEntry) => e.name));
              if (listing.nextOffset === null) break;
              offset = listing.nextOffset;
            }
            expect(names.length, label).toBe(expected);
            listings[label] = first;
          } else {
            const download = await timed(
              w,
              `${fixture.base}/entry/download?${g(fixture.name, partition, segments)}`,
            );
            expect(download.measure.status, download.response.body).toBe(200);
            const body = download.response.rawPayload;
            if (expected.size !== null) expect(body.length, label).toBe(expected.size);
            expect(createHash('sha256').update(body).digest('hex'), label).toBe(expected.sha256);
            files[label] = download.measure;
          }
        }
        record.listings = listings;
        record.files = files;
        metrics[String(n)] = record;

        const after = integrityOf(path);
        expect(after).toEqual(before);
      },
    );
  }
});
