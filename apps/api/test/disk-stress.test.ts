/**
 * Combined load at the production limits (M3): everything Archive Explorer and Disk Image Explorer hold in memory, at
 * once, in one API process with the default policies, against a real SSH/SFTP repository. Each round runs together:
 *
 * - index builds of two large Deflated disk-like images (the limit is 2 at a time) and of a third, queued;
 * - random guest reads through those indexes, filling the segment cache;
 * - four sessions on stored images (FAT16 MBR, FAT32 GPT and two NTFS, so both NTFS workers run);
 * - Deflated images small enough to be inflated whole into memory;
 * - two large seekable images (decision 0065), read through their Embedded Seek Index, with no preparation;
 * - image previews at the pixel limit (two conversions at once), text and hex previews.
 *
 * It measures the process's resident memory (sampled every 20 ms) against its baseline after setup, across several
 * rounds so that growth that does not come back shows, and counts every response by status. Refusals for being busy
 * are the limits working and are counted, not failed; any 5xx fails. Runs only with `EMUCAT_STRESS=1` (minutes);
 * `EMUCAT_STRESS_ROUNDS` (default 3) and `EMUCAT_STRESS_OUT=<file>` for the measurements as JSON.
 */
import { writeFileSync } from 'node:fs';
import { readFileSync } from 'node:fs';
import { deflateRawSync, gunzipSync } from 'node:zlib';
import sharp from 'sharp';
import {
  diskPreparationSchema,
  diskSummarySchema,
  guestListingResponseSchema,
  type ArchiveView,
} from '@emucat/contracts';
import { afterAll, describe, expect, it } from 'vitest';
import { insertVm } from './browser-app.js';
import { closeServers, serverWorld, type ServerWorld } from './server-world.js';
import { closeWorlds } from './version-world.js';
import { buildZip, manifestFor, seekableDeflate } from './zip-builder.js';

const enabled = process.env.EMUCAT_STRESS === '1';
const ROUNDS = Number(process.env.EMUCAT_STRESS_ROUNDS ?? 3);
const MiB = 1024 * 1024;
const image = (name: string) =>
  gunzipSync(readFileSync(new URL(`./fixtures/disk/${name}.gz`, import.meta.url)));

afterAll(async () => {
  await closeWorlds();
  await closeServers();
});

/** A disk-like image: a real MBR/FAT16 disk followed by low-entropy data, so that it compresses about 4:1. */
function largeDisk(totalBytes: number, seed: number): Buffer {
  const head = image('fat16-mbr.img');
  const data = Buffer.alloc(totalBytes);
  head.copy(data, 0);
  let x = seed;
  for (let i = head.length; i < totalBytes; i += 1) {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    data[i] = x & 3;
  }
  return data;
}

async function bigPng(): Promise<Buffer> {
  const side = 4096; // 16,777,216 pixels: the preview limit
  const raw = Buffer.alloc(side * side * 3);
  for (let y = 0; y < side; y += 1) {
    for (let x = 0; x < side; x += 1) {
      const at = (y * side + x) * 3;
      raw[at] = x & 255;
      raw[at + 1] = y & 255;
      raw[at + 2] = (x ^ y) & 255;
    }
  }
  return sharp(raw, { raw: { width: side, height: side, channels: 3 } })
    .png()
    .toBuffer();
}

const q = (view: ArchiveView, path: string, extra: Record<string, string> = {}) =>
  new URLSearchParams({ view, path, ...extra }).toString();

describe.skipIf(!enabled)('combined load at the production limits', () => {
  it(
    'stays within its memory budget, answers or refuses every request, and gives memory back',
    { timeout: 1_800_000 },
    async () => {
      const w: ServerWorld = await serverWorld();
      await insertVm(w.context.pool, { emulatorType: '86box', vmName: 'Stress' });
      const png = await bigPng();
      const files: Record<string, Buffer> = {
        'big-a': largeDisk(160 * MiB, 0x1234567),
        'big-b': largeDisk(160 * MiB, 0x7654321),
        'big-c': largeDisk(96 * MiB, 0x2468ace),
        'seek-a': largeDisk(160 * MiB, 0x1357913),
        'seek-b': largeDisk(160 * MiB, 0x3579135),
        'hdd-stored.img': image('fat16-mbr.img'),
        'gpt-stored.img': image('fat32-gpt.img'),
        'ntfs-stored.img': image('ntfs-mbr.img'),
        'ntfs-stored.qcow2': image('ntfs.qcow2'),
        'floppy.img': image('floppy.img'),
        'small.qcow2': image('fat16-v3-4k.qcow2'),
        'one.png': png,
        'two.png': png,
        'notes.txt': Buffer.from('x'.repeat(200_000)),
      };
      const { entries } = manifestFor('86box', 'Stress', files);
      for (const entry of entries) if (entry.name.includes('-stored')) entry.stored = true;
      for (const entry of entries) {
        if (!entry.name.startsWith('seek-')) continue;
        const seekable = await seekableDeflate(entry.data as Buffer, 22, 1);
        entry.deflated = seekable.body;
        entry.centralExtra = seekable.extra;
      }
      const zip = buildZip(entries);
      const { id } = await w.insertVersion(zip, {
        vm: { emulatorType: '86box', vmName: 'Stress' },
      });
      const base = `/admin/vms/86box/Stress/versions/${id}/archive`;
      const compressed = Object.fromEntries(
        ['big-a', 'big-b', 'big-c'].map((name) => [
          name,
          deflateRawSync(files[name] as Buffer, { level: 1 }).length,
        ]),
      );
      for (const name of Object.keys(files)) delete files[name];

      const statuses: Record<string, number> = {};
      const count = (what: string, status: number) => {
        const key = `${what} ${status}`;
        statuses[key] = (statuses[key] ?? 0) + 1;
        expect(status, key).toBeLessThan(500);
        return status;
      };
      const get = async (what: string, url: string) => {
        const response = await w.admin.get(url);
        if (response.statusCode >= 400) {
          const code =
            response.json<{ error?: { code?: string } }>().error?.code ??
            `http ${response.statusCode}`;
          statuses[`${what} ${response.statusCode} ${code}`] =
            (statuses[`${what} ${response.statusCode} ${code}`] ?? 0) + 1;
          // A refusal for being busy is a limit working (decision 0056/0062): counted, not failed.
          if (response.statusCode >= 500) expect(code, `${what}: ${response.body}`).toMatch(/busy/);
          return response;
        }
        count(what, response.statusCode);
        return response;
      };

      async function prepare(path: string) {
        const first = await get('summary', `${base}/disk?${q('logical', path)}`);
        if (first.statusCode === 200) return true;
        const post = await w.admin.request({
          method: 'POST',
          url: `${base}/disk/preparations`,
          payload: { view: 'logical', path },
        });
        count('prepare', post.statusCode);
        if (post.statusCode >= 400) return false;
        let p = diskPreparationSchema.parse(post.json());
        while (!['ready', 'failed', 'cancelled'].includes(p.state)) {
          await new Promise((resolve) => setTimeout(resolve, 200));
          const polled = await get('poll', `${base}/disk/preparations/${p.id}`);
          p = diskPreparationSchema.parse(polled.json());
        }
        count(`prepared ${p.state}`, 200);
        return p.state === 'ready';
      }

      /** The sources the seekable images opened through (under load a summary may also be refused `disk_busy`). */
      const seekOpened: string[] = [];
      async function browse(path: string, reads: number) {
        const summary = await get('summary', `${base}/disk?${q('logical', path)}`);
        if (summary.statusCode !== 200) return;
        const disk = diskSummarySchema.parse(summary.json());
        count(`opened ${disk.entry.source}`, 200);
        if (path.startsWith('seek-')) seekOpened.push(disk.entry.source);
        for (const partition of disk.partitions.filter(
          (p) => p.filesystem.status === 'supported',
        )) {
          const listing = await get(
            'list',
            `${base}/disk/entries?${q('logical', path, { partition: partition.id, guestPath: '[]' })}`,
          );
          if (listing.statusCode !== 200) continue;
          const files = guestListingResponseSchema
            .parse(listing.json())
            .entries.filter((e) => e.type === 'file' && e.readable);
          await Promise.all(
            // Half as the viewer reads them (hex previews, the preview slots), half as downloads (the download slots).
            files.slice(0, reads).map((file, index) =>
              get(
                index % 2 ? 'guest download' : 'guest preview',
                `${base}/disk/entry/${index % 2 ? 'download' : 'preview'}?${q('logical', path, {
                  partition: partition.id,
                  guestPath: JSON.stringify([file.name]),
                  ...(index % 2 ? {} : { kind: 'hex' }),
                })}`,
              ),
            ),
          );
        }
      }

      const gc = () => (globalThis as { gc?: () => void }).gc?.();
      gc();
      await new Promise((resolve) => setTimeout(resolve, 500));
      const baseline = process.memoryUsage();
      let peak = baseline.rss;
      let peakExternal = baseline.external + baseline.arrayBuffers;
      const sampler = setInterval(() => {
        const now = process.memoryUsage();
        peak = Math.max(peak, now.rss);
        peakExternal = Math.max(peakExternal, now.external + now.arrayBuffers);
      }, 20);
      const rounds: Array<{
        round: number;
        ms: number;
        rssAfterMiB: number;
        heapAfterMiB: number;
        peakRssGrowthMiB: number;
      }> = [];
      try {
        for (let round = 0; round < ROUNDS; round += 1) {
          const started = performance.now();
          await Promise.all([
            (async () => {
              const ready = await Promise.all(['big-a', 'big-b', 'big-c'].map(prepare));
              await Promise.all(
                ['big-a', 'big-b', 'big-c']
                  .filter((_, i) => ready[i])
                  .map((path) => browse(path, 8)),
              );
            })(),
            ...['hdd-stored.img', 'gpt-stored.img', 'ntfs-stored.img', 'ntfs-stored.qcow2'].map(
              (p) => browse(p, 12),
            ),
            ...['floppy.img', 'small.qcow2'].map((p) => browse(p, 6)),
            ...['seek-a', 'seek-b'].map((p) => browse(p, 8)),
            get('image', `${base}/entry/preview?${q('logical', 'one.png', { kind: 'image' })}`),
            get('image', `${base}/entry/preview?${q('logical', 'two.png', { kind: 'image' })}`),
            get('text', `${base}/entry/preview?${q('logical', 'notes.txt', { kind: 'text' })}`),
            get(
              'hex',
              `${base}/entry/preview?${q('logical', 'big-a', { kind: 'hex', offset: String(12 * MiB) })}`,
            ),
          ]);
          gc();
          await new Promise((resolve) => setTimeout(resolve, 1_000));
          gc();
          const after = process.memoryUsage();
          rounds.push({
            round,
            ms: Math.round(performance.now() - started),
            rssAfterMiB: Math.round((after.rss - baseline.rss) / MiB),
            heapAfterMiB: Math.round((after.heapUsed - baseline.heapUsed) / MiB),
            peakRssGrowthMiB: Math.round((peak - baseline.rss) / MiB),
          });
        }
      } finally {
        clearInterval(sampler);
      }
      const result = {
        rounds,
        baselineRssMiB: Math.round(baseline.rss / MiB),
        peakRssMiB: Math.round(peak / MiB),
        peakRssGrowthMiB: Math.round((peak - baseline.rss) / MiB),
        peakExternalGrowthMiB: Math.round(
          (peakExternal - baseline.external - baseline.arrayBuffers) / MiB,
        ),
        compressedMiB: Object.fromEntries(
          Object.entries(compressed).map(([k, v]) => [k, Math.round(v / MiB)]),
        ),
        statuses,
        gcExposed: typeof (globalThis as { gc?: unknown }).gc === 'function',
      };
      const out = process.env.EMUCAT_STRESS_OUT;
      if (out) writeFileSync(out, `${JSON.stringify(result, null, 2)}\n`);
      console.log(JSON.stringify(result, null, 2));
      // The disk side's budgets add up to 656 MiB of reservations at most (see the M3 report's memory budget); the
      // process also holds the test's own archive and SFTP server. Growth beyond that would mean an unbounded holder.
      expect(result.peakRssGrowthMiB).toBeLessThan(700);
      // Memory comes back: after the last round, little more is held than after the first.
      const last = rounds.at(-1) as (typeof rounds)[number];
      const first = rounds[0] as (typeof rounds)[number];
      expect(last.rssAfterMiB - first.rssAfterMiB).toBeLessThan(96);
      expect(Object.keys(statuses).some((key) => key.startsWith('prepared ready'))).toBe(true);
      // Mostly served: busy refusals are the limits working, but a run that mostly refused would prove nothing.
      const total = (match: (key: string) => boolean) =>
        Object.entries(statuses)
          .filter(([key]) => match(key))
          .reduce((n, [, count]) => n + count, 0);
      const served = total((key) => / 2\d\d$/.test(key));
      const refused = total((key) => /^.* 503 \w+_busy$/.test(key));
      expect(served).toBeGreaterThan(4 * refused);
      // And nothing else went wrong: the only other answer is the preparation a large legacy image needs.
      expect(
        Object.keys(statuses).filter(
          (key) =>
            / [45]\d\d/.test(key) &&
            !/ 503 \w+_busy$/.test(key) &&
            key !== 'summary 409 disk_preparation_required',
        ),
      ).toEqual([]);
      // Every time a seekable image opened under load, it opened through its index: never a fallback.
      expect(seekOpened.length).toBeGreaterThan(0);
      expect(new Set(seekOpened)).toEqual(new Set(['zip-deflated-seekable']));
      // And once the load is over, each one opens through it.
      for (const path of ['seek-a', 'seek-b']) {
        const summary = await get('summary after load', `${base}/disk?${q('logical', path)}`);
        expect(summary.statusCode).toBe(200);
        expect(diskSummarySchema.parse(summary.json()).entry.source).toBe('zip-deflated-seekable');
      }
    },
  );
});
