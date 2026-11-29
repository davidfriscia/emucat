/**
 * Real VM archives, byte for byte as the agent built them (M3): not a disk image Deflated again by this test, but the
 * archive file the agent's own `build_archive` wrote, served read-only by the test SFTP server where it lies. Each
 * archive is walked through the exact request sequence the web app makes when a person explores a disk in it: the
 * file's details (what decides whether "Explore as disk image" is offered), the summary (409 when an index is
 * needed), the access, the preparation and its polling, the summary again, the partitions and guest files. Both views,
 * VM files and Stored entries, are covered, and the second view reuses the first's index.
 *
 * - `EMUCAT_REAL_ARCHIVE_DOS622`: an agent archive of the project owner's `486-dos622ita` VM, whose
 *   `104mb-dos622ita` (RAW, MBR, FAT16, no extension) is the image reported as not explorable on MARS. By default the
 *   first one found in the local agent's archive cache. `EMUCAT_REAL_ARCHIVE_DOS622_VM` names the VM its manifest
 *   describes, for an archive of a clone (default `486-dos622ita`).
 * - `EMUCAT_REAL_ARCHIVE_NT40`: an agent archive of the Windows NT 4.0 VM with two `.qcow2.img` disks (the agent
 *   Deflates `.img`, so both are read through an index), as on the project owner's screenshot. Optional.
 *
 * - `EMUCAT_REAL_ARCHIVES_SEEKABLE=1`: the archives were written by an M4 agent (decision 0065), so their large
 *   deflated disks carry an Embedded Seek Index: each opens at once through it, with no preparation, its segments
 *   checked as they are read. Without it, they are expected to need preparing, as archives of earlier agents do.
 *
 * Runs only with `EMUCAT_REAL_ARCHIVES=1`. The archives and the original images are only read: size, modification
 * time and SHA-256 are compared before and after. Nothing of them is committed. `EMUCAT_REAL_METRICS=<file>` writes
 * what was measured as JSON.
 */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import {
  archiveEntryDetailsSchema,
  archiveListingResponseSchema,
  DISK_EXPLORE_MIN_BYTES,
  diskAccessSchema,
  diskPreparationSchema,
  diskSummarySchema,
  guestListingResponseSchema,
  isDiskImageCandidate,
  type ArchiveView,
  type DiskSummary,
} from '@emucat/contracts';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { insertVm } from './browser-app.js';
import { REFERENCE } from './disk-references.js';
import { closeServers, serverWorld, type ServerWorld } from './server-world.js';
import { closeWorlds } from './version-world.js';

const enabled = process.env.EMUCAT_REAL_ARCHIVES === '1';
const AGENT_CACHE = process.env.EMUCAT_AGENT_CACHE ?? 'C:/Users/david/emulation/emucat-test/cache';

function firstCached(): string | null {
  if (!existsSync(AGENT_CACHE)) return null;
  const zip = readdirSync(AGENT_CACHE)
    .filter((name) => name.endsWith('.zip'))
    .sort()[0];
  return zip ? join(AGENT_CACHE, zip) : null;
}

const DOS622 = process.env.EMUCAT_REAL_ARCHIVE_DOS622 ?? firstCached();
const DOS622_VM = process.env.EMUCAT_REAL_ARCHIVE_DOS622_VM ?? '486-dos622ita';
const NT40 = process.env.EMUCAT_REAL_ARCHIVE_NT40 ?? null;
const SEEKABLE = process.env.EMUCAT_REAL_ARCHIVES_SEEKABLE === '1';
const LARGE_SOURCE = SEEKABLE ? 'zip-deflated-seekable' : 'zip-deflated-index';
const LARGE_INTEGRITY = SEEKABLE ? 'segments' : 'entry-crc';

afterEach(async () => {
  await closeWorlds();
  await closeServers();
});

const metrics: Record<string, unknown> = {};
afterAll(() => {
  const file = process.env.EMUCAT_REAL_METRICS;
  if (enabled && file) writeFileSync(file, `${JSON.stringify(metrics, null, 2)}\n`);
});

interface Integrity {
  size: number;
  mtimeMs: number;
  sha256: string;
}

async function integrityOf(path: string): Promise<Integrity> {
  const { size, mtimeMs } = statSync(path);
  const hash = createHash('sha256');
  const file = await open(path, 'r');
  try {
    const buffer = Buffer.alloc(8 * 1024 * 1024);
    for (let offset = 0; offset < size;) {
      const { bytesRead } = await file.read(buffer, 0, buffer.length, offset);
      if (bytesRead === 0) break;
      hash.update(buffer.subarray(0, bytesRead));
      offset += bytesRead;
    }
  } finally {
    await file.close();
  }
  return { size, mtimeMs, sha256: hash.digest('hex') };
}

/** Registers a version whose archive is the file at `path`, served where it lies: opened read-only, never copied. */
async function realVersion(
  w: ServerWorld,
  path: string,
  emulatorType: '86box' | 'qemu',
  vmName: string,
) {
  const before = await integrityOf(path);
  const file = await open(path, 'r');
  await insertVm(w.context.pool, { emulatorType, vmName });
  const { id } = await w.insertVirtualVersion(
    {
      sizeBytes: before.size,
      mtimeMs: before.mtimeMs,
      read: async (offset, length) => {
        const buffer = Buffer.alloc(length);
        const { bytesRead } = await file.read(buffer, 0, length, offset);
        return buffer.subarray(0, bytesRead);
      },
    },
    before.sha256,
    { vm: { emulatorType, vmName } },
  );
  return {
    before,
    close: () => file.close(),
    versionBase: `/admin/vms/${emulatorType}/${encodeURIComponent(vmName)}/versions/${id}/archive`,
  };
}

const errorCode = (response: { statusCode: number; json: <T>() => T }) =>
  response.statusCode < 400
    ? null
    : (response.json<{ error?: { code?: string } }>().error?.code ?? null);

const q = (view: ArchiveView, path: string, extra: Record<string, string> = {}) =>
  new URLSearchParams({ view, path, ...extra }).toString();

/** What the web app's File panel decides from a file's listing and details (FilePanel.tsx). */
function offersExploreAsDisk(
  details: ReturnType<typeof archiveEntryDetailsSchema.parse>,
  name: string,
): 'by-name' | 'explore-action' | 'none' {
  if (isDiskImageCandidate(name)) return 'by-name';
  return details.detected.kind === 'binary' &&
    (details.entry.sizeBytes ?? 0) >= DISK_EXPLORE_MIN_BYTES
    ? 'explore-action'
    : 'none';
}

/**
 * Explores one disk image of a version as the web app's tree does (Tree.tsx `loadDisk`): summary; on 409
 * `disk_preparation_required`, access, then a preparation polled until it ends; then the summary again.
 */
async function explore(w: ServerWorld, base: string, view: ArchiveView, path: string) {
  const disk = `${base}/disk`;
  const record: Record<string, unknown> = {};
  w.sftp.resetStats();
  const started = performance.now();
  const first = await w.admin.get(`${disk}?${q(view, path)}`);
  record.firstSummary = { status: first.statusCode, code: errorCode(first) };
  if (first.statusCode === 200) {
    record.ms = Math.round(performance.now() - started);
    record.openBytesRead = w.sftp.stats.bytesRead;
    record.openReads = w.sftp.stats.reads.length;
    return { summary: diskSummarySchema.parse(first.json()), record };
  }
  expect([first.statusCode, errorCode(first)], first.body).toEqual([
    409,
    'disk_preparation_required',
  ]);
  const accessResponse = await w.admin.get(`${disk}/access?${q(view, path)}`);
  expect(accessResponse.statusCode, accessResponse.body).toBe(200);
  const access = diskAccessSchema.parse(accessResponse.json());
  record.access = {
    access: access.access,
    compressedBytes: access.entry.compressedSizeBytes,
    sizeBytes: access.entry.sizeBytes,
    autoPrepare: access.autoPrepare,
  };
  const post = await w.admin.request({
    method: 'POST',
    url: `${disk}/preparations`,
    payload: { view, path },
  });
  expect([200, 202], post.body).toContain(post.statusCode);
  let preparation = diskPreparationSchema.parse(post.json());
  const states = [preparation.state];
  while (!['ready', 'failed', 'cancelled'].includes(preparation.state)) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    const polled = await w.admin.get(`${disk}/preparations/${preparation.id}`);
    expect(polled.statusCode, polled.body).toBe(200);
    preparation = diskPreparationSchema.parse(polled.json());
    if (states.at(-1) !== preparation.state) states.push(preparation.state);
  }
  record.preparation = {
    state: preparation.state,
    error: preparation.error,
    states,
    serverMs: preparation.elapsedMs,
    checkpoints: preparation.index?.checkpoints ?? null,
    indexBytes: preparation.index?.bytes ?? null,
    bytesRead: w.sftp.stats.bytesRead,
    reads: w.sftp.stats.reads.length,
  };
  expect([preparation.state, preparation.error]).toEqual(['ready', null]);
  const again = await w.admin.get(`${disk}?${q(view, path)}`);
  expect(again.statusCode, again.body).toBe(200);
  record.ms = Math.round(performance.now() - started);
  return { summary: diskSummarySchema.parse(again.json()), record };
}

async function listGuest(
  w: ServerWorld,
  base: string,
  view: ArchiveView,
  path: string,
  partition: string,
  guestPath: string[],
) {
  const response = await w.admin.get(
    `${base}/disk/entries?${q(view, path, { partition, guestPath: JSON.stringify(guestPath), limit: '1000' })}`,
  );
  expect(response.statusCode, response.body).toBe(200);
  return guestListingResponseSchema.parse(response.json());
}

async function guestSha256(
  w: ServerWorld,
  base: string,
  view: ArchiveView,
  path: string,
  partition: string,
  guestPath: string[],
) {
  const response = await w.admin.get(
    `${base}/disk/entry/download?${q(view, path, { partition, guestPath: JSON.stringify(guestPath) })}`,
  );
  expect(response.statusCode, response.body).toBe(200);
  return {
    size: response.rawPayload.length,
    sha256: createHash('sha256').update(response.rawPayload).digest('hex'),
  };
}

const layoutOf = (summary: DiskSummary) => ({
  source: summary.entry.source,
  format: summary.disk.format,
  label: summary.disk.label,
  virtualSizeBytes: summary.disk.virtualSizeBytes,
  scheme: summary.scheme,
  partitions: summary.partitions.map((p) => ({
    id: p.id,
    type: p.filesystem.type,
    status: p.filesystem.status,
    label: p.filesystem.label,
    sizeBytes: p.sizeBytes,
  })),
});

describe.skipIf(!enabled)('Real agent-built VM archives through the API', () => {
  it.skipIf(!DOS622)(
    '486-dos622ita: the extensionless 104mb-dos622ita is offered, prepared, recognized and browsed, in both views',
    { timeout: 600_000 },
    async () => {
      const w = await serverWorld();
      const archive = await realVersion(w, DOS622 as string, '86box', DOS622_VM);
      const record: Record<string, unknown> = { archiveBytes: archive.before.size };
      try {
        const base = archive.versionBase;
        const summary = await w.admin.get(base);
        expect(summary.statusCode, summary.body).toBe(200);

        for (const view of ['logical', 'physical'] as const) {
          const root = archiveListingResponseSchema.parse(
            (
              await w.admin.get(`${base}/entries?${new URLSearchParams({ view, path: '' })}`)
            ).json(),
          );
          const listed = root.entries.find((entry) => entry.name === '104mb-dos622ita');
          expect(listed, `${view}: listed at the root`).toMatchObject({
            path: '104mb-dos622ita',
            type: 'file',
            sizeBytes: 109_051_904,
          });
          // The physical view knows how it is stored; the manifest's view does not (decision 0056).
          if (view === 'physical' && SEEKABLE) {
            // Restart points cost a little: within 0.1 % of what an earlier agent wrote.
            expect(Math.abs((listed?.compressedSizeBytes ?? 0) - 4_515_525)).toBeLessThan(4_516);
          } else {
            expect(listed?.compressedSizeBytes ?? null).toBe(
              view === 'physical' ? 4_515_525 : null,
            );
          }
          const detailsResponse = await w.admin.get(`${base}/entry?${q(view, '104mb-dos622ita')}`);
          expect(detailsResponse.statusCode, detailsResponse.body).toBe(200);
          const details = archiveEntryDetailsSchema.parse(detailsResponse.json());
          expect([details.compression, details.detected.kind]).toEqual(['deflated', 'binary']);
          expect(offersExploreAsDisk(details, '104mb-dos622ita'), view).toBe('explore-action');
          // M3: its first bytes, read anyway to tell its type, say it is a disk, so the File Viewer offers it as one
          // instead of loading its bytes.
          expect(details.diskCandidate, view).toEqual({
            verdict: 'disk',
            structure: 'an MBR partition table',
          });
        }

        const first = await explore(w, base, 'logical', '104mb-dos622ita');
        record.logical = first.record;
        if (SEEKABLE) expect(first.record.firstSummary).toEqual({ status: 200, code: null });
        expect(layoutOf(first.summary)).toMatchObject({
          source: LARGE_SOURCE,
          format: 'raw',
          scheme: 'mbr',
          partitions: [{ id: 'p1', type: 'fat16', status: 'supported' }],
        });
        expect(first.summary.integrity).toBe(LARGE_INTEGRITY);
        if (SEEKABLE) expect(first.summary.entry.seekIndex?.intervalBytes).toBe(4 * 1024 * 1024);
        record.layout = layoutOf(first.summary);

        // The other view of the same file is the same archive entry: its index is reused, nothing is read again.
        const second = await explore(w, base, 'physical', '104mb-dos622ita');
        record.physical = second.record;
        expect(second.record.firstSummary).toEqual({ status: 200, code: null });
        expect(layoutOf(second.summary)).toEqual(layoutOf(first.summary));

        for (const view of ['logical', 'physical'] as const) {
          for (const [n, partition, guestPath, expected] of REFERENCE) {
            if (n !== 4) continue;
            if (typeof expected === 'number') {
              const listing = await listGuest(
                w,
                base,
                view,
                '104mb-dos622ita',
                partition,
                guestPath,
              );
              expect(listing.total, guestPath.join('/')).toBe(expected);
            } else {
              const file = await guestSha256(
                w,
                base,
                view,
                '104mb-dos622ita',
                partition,
                guestPath,
              );
              expect(file.sha256, guestPath.join('/')).toBe(expected.sha256);
              if (expected.size !== null) expect(file.size).toBe(expected.size);
            }
          }
        }

        // A file that is not a disk, explored anyway, is refused with a typed reason, not a crash.
        const nvram = await w.admin.get(`${base}/disk?${q('logical', 'nvr/486sp3c.bin')}`);
        expect(nvram.statusCode, nvram.body).toBe(422);
        expect(errorCode(nvram)).toBe('disk_not_recognized');
      } finally {
        await archive.close();
        metrics.dos622 = record;
      }
      expect(await integrityOf(DOS622 as string)).toEqual(archive.before);
    },
  );

  it.skipIf(!NT40)(
    'NT 4.0: both Deflated .qcow2.img disks are recognized as QCOW2 and browsed',
    { timeout: 1_200_000 },
    async () => {
      const w = await serverWorld();
      const archive = await realVersion(w, NT40 as string, 'qemu', 'nt40-3dsmaxr2-maya1');
      const record: Record<string, unknown> = { archiveBytes: archive.before.size };
      try {
        const base = archive.versionBase;
        for (const name of ['nt40.qcow2.img', 'nt40_disk2.qcow2.img']) {
          const explored = await explore(w, base, 'logical', name);
          record[name] = { ...explored.record, layout: layoutOf(explored.summary) };
          expect(explored.summary.disk.format).toBe('qcow2');
          expect(explored.summary.entry.source).toBe(LARGE_SOURCE);
          expect(explored.summary.integrity).toBe(LARGE_INTEGRITY);
          if (SEEKABLE) expect(explored.record.firstSummary).toEqual({ status: 200, code: null });
          const browsable = explored.summary.partitions.filter(
            (p) => p.filesystem.status === 'supported',
          );
          expect(browsable.length, name).toBeGreaterThan(0);
          const root = await listGuest(w, base, 'logical', name, browsable[0]!.id, []);
          expect(root.total, name).toBeGreaterThan(0);
          (record[name] as Record<string, unknown>).rootEntries = root.total;
        }
      } finally {
        await archive.close();
        metrics.nt40 = record;
      }
      expect(await integrityOf(NT40 as string)).toEqual(archive.before);
    },
  );
});
