/**
 * Beyond 4 GiB with a real ZIP64 archive (M3): `big9g-legacy.zip` of the Seekable Deflate assessment, written by the
 * agent's own packaging code (zip 7.3, legacy layout): `big.img`, 9 GiB of a deterministic synthetic disk Deflated to
 * about 4.9 GB, then `z-after.img`, 32 MiB, whose local header lies past 4.9 GB. Every byte of both is known from the
 * generator (ported below from the assessment's `synth_block`), so any range can be checked without a reference file.
 *
 * - The engine, directly: one index build over the whole 9 GiB stream (64-bit totals, checkpoint offsets and bit
 *   positions past 2^32 and 2^35), then random reads past 4 GiB, 8 GiB and at the very end, checked byte for byte.
 * - The API, over SFTP: the ZIP64 central directory listed in both views, the details and hex preview of the entry
 *   past 4.9 GB, and a preparation of `big.img` refused from its head (it starts with 1 MiB of zeros: not a disk),
 *   without reading the 4.9 GB.
 *
 * Runs only with `EMUCAT_BIG_ZIP64=<path to big9g-legacy.zip>` (minutes; nothing is copied, the file is only read).
 * `EMUCAT_BIG_ZIP64_OUT=<file>` writes the measurements as JSON.
 */
import { statSync, writeFileSync } from 'node:fs';
import { open } from 'node:fs/promises';
import {
  archiveEntryDetailsSchema,
  archiveListingResponseSchema,
  diskPreparationSchema,
} from '@emucat/contracts';
import { afterAll, describe, expect, it } from 'vitest';
import { zipDataOffset, type ExtractSource } from '../src/archives/extract.js';
import { readCentralDirectory } from '../src/archives/zip.js';
import { buildIndex } from '../src/disk/deflate/index.js';
import { IndexedDeflateSource } from '../src/disk/deflate/source.js';
import { EngineWorkers } from '../src/disk/deflate/workers.js';
import { MemoryBudget } from '../src/disk/io.js';
import { DEFAULT_DISK_POLICY } from '../src/disk/policy.js';
import { insertVm } from './browser-app.js';
import { closeServers, serverWorld } from './server-world.js';
import { closeWorlds } from './version-world.js';

const PATH = process.env.EMUCAT_BIG_ZIP64 ?? null;
const GiB = 1024 ** 3;
const MiB = 1024 ** 2;
const measured: Record<string, unknown> = {};

afterAll(async () => {
  await closeWorlds();
  await closeServers();
  const out = process.env.EMUCAT_BIG_ZIP64_OUT;
  if (PATH && out) writeFileSync(out, `${JSON.stringify(measured, null, 2)}\n`);
});

// --- The assessment's generator (poc/pack-harness/src/main.rs `synth_block`), in BigInt ------------------------------
const M64 = (1n << 64n) - 1n;
function splitmix(value: bigint): bigint {
  let z = (value + 0x9e3779b97f4a7c15n) & M64;
  z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & M64;
  z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & M64;
  return z ^ (z >> 31n);
}
function synthBlock(block: number): Buffer {
  const out = Buffer.alloc(4096);
  const group = Math.floor(block / 256) % 4;
  if (group === 0) return out;
  if (group === 3) {
    const line = Buffer.from(
      `block ${block.toString(16).padStart(16, '0')} lorem ipsum dolor sit amet EmuCat seekable deflate\n`,
    );
    for (let i = 0; i < 4096; i += 1) out[i] = line[i % line.length] as number;
    return out;
  }
  let s = BigInt(block);
  for (let i = 0; i < 4096; i += 8) {
    s = splitmix(s);
    out.writeBigUInt64LE(s, i);
  }
  return out;
}
function synth(offset: number, length: number): Buffer {
  const parts: Buffer[] = [];
  for (let at = offset; at < offset + length;) {
    const block = Math.floor(at / 4096);
    const inner = at % 4096;
    const take = Math.min(4096 - inner, offset + length - at);
    parts.push(synthBlock(block).subarray(inner, inner + take));
    at += take;
  }
  return Buffer.concat(parts);
}

async function fileSource(path: string) {
  const handle = await open(path, 'r');
  let bytesRead = 0;
  const source: ExtractSource & { bytesRead: () => number } = {
    sizeBytes: statSync(path).size,
    async read(offset: number, length: number) {
      const buffer = Buffer.alloc(length);
      const { bytesRead: got } = await handle.read(buffer, 0, length, offset);
      bytesRead += got;
      return buffer.subarray(0, got);
    },
    bytesRead: () => bytesRead,
  };
  return { source, close: () => handle.close() };
}

describe.skipIf(!PATH)('beyond 4 GiB: a real ZIP64 archive of the agent', () => {
  it('generator check: the port follows the documented layout', () => {
    // Zeros, two random groups, text. The byte-for-byte proof is the reads below, against the archive's real data.
    expect(synth(0, 16).equals(Buffer.alloc(16))).toBe(true);
    expect(synth(256 * 4096, 4096).equals(Buffer.alloc(4096))).toBe(false);
    expect(synth(3 * 256 * 4096, 6).toString()).toBe('block ');
  });

  it(
    'indexes the 9 GiB entry in one pass and reads it at random past 4 and 8 GiB',
    { timeout: 3_600_000 },
    async () => {
      const { source, close } = await fileSource(PATH as string);
      try {
        const directory = await readCentralDirectory(source, {
          maxEntries: 1000,
          maxDirectoryBytes: 64 * MiB,
        });
        const big = directory.entries.find((e) => e.name === 'big.img');
        const after = directory.entries.find((e) => e.name === 'z-after.img');
        expect(big?.uncompressedSize).toBe(9_663_676_416);
        expect(big?.compressedSize).toBeGreaterThan(4 * GiB);
        expect(after?.localHeaderOffset).toBeGreaterThan(4 * GiB);
        const locator = (e: NonNullable<typeof big>) => ({
          format: 'zip' as const,
          name: e.name,
          localHeaderOffset: e.localHeaderOffset,
          compressedSize: e.compressedSize,
          uncompressedSize: e.uncompressedSize,
          method: e.method,
          crc32: e.crc32,
          flags: e.flags,
          limit: directory.directoryOffset,
        });
        const entry = big as NonNullable<typeof big>;
        const dataOffset = await zipDataOffset(source, locator(entry));
        const policy = DEFAULT_DISK_POLICY.index;
        const workers = new EngineWorkers(
          policy,
          new MemoryBudget(policy.workers * policy.workerReservationBytes),
        );
        const rssBefore = process.memoryUsage().rss;
        let peak = rssBefore;
        const sampler = setInterval(() => (peak = Math.max(peak, process.memoryUsage().rss)), 50);
        const started = performance.now();
        const index = await buildIndex({
          archive: source,
          dataOffset,
          compressedSize: entry.compressedSize,
          uncompressedSize: entry.uncompressedSize,
          crc32: entry.crc32,
          policy,
          workers,
          signal: new AbortController().signal,
          onProgress: () => undefined,
        });
        const buildMs = performance.now() - started;
        clearInterval(sampler);
        expect(index.uncompressedSize).toBe(entry.uncompressedSize);
        expect(index.compressedSize).toBe(entry.compressedSize);
        expect(index.outs[index.count - 1]).toBeGreaterThan(8 * GiB);
        expect(index.bits[index.count - 1]).toBeGreaterThan(2 ** 35);
        const sourceIndexed = new IndexedDeflateSource(
          source,
          dataOffset,
          index,
          () => undefined,
          workers,
          policy,
          new MemoryBudget(policy.segmentCacheBytes),
        );
        const reads: Array<{ offset: number; ms: number }> = [];
        for (const offset of [
          4 * GiB - 2048,
          4 * GiB + 123_457,
          6 * GiB + 3 * 256 * 4096,
          8 * GiB + 256 * 4096 + 17,
          entry.uncompressedSize - 70_000,
          12_345,
        ]) {
          const at = performance.now();
          const got = await sourceIndexed.read(offset, 65_536);
          reads.push({ offset, ms: Math.round(performance.now() - at) });
          const expected = synth(offset, Math.min(65_536, entry.uncompressedSize - offset));
          expect(got.equals(expected), `bytes at ${offset}`).toBe(true);
        }
        sourceIndexed.close();
        workers.close();
        measured.engine = {
          compressedBytes: entry.compressedSize,
          uncompressedBytes: entry.uncompressedSize,
          checkpoints: index.count,
          indexBytes: index.bytes,
          maxCheckpointGap: index.stats.maxCheckpointGap,
          buildSeconds: Math.round(buildMs / 100) / 10,
          compressedMBps: Math.round(entry.compressedSize / 1e6 / (buildMs / 1000)),
          mainRssGrowthMiB: Math.round((peak - rssBefore) / MiB),
          reads,
        };
      } finally {
        await close();
      }
    },
  );

  it(
    'lists it, previews the entry past 4.9 GB and refuses big.img from its head, through the API and SFTP',
    { timeout: 600_000 },
    async () => {
      const path = PATH as string;
      const { size, mtimeMs } = statSync(path);
      const handle = await open(path, 'r');
      try {
        const w = await serverWorld();
        await insertVm(w.context.pool, { emulatorType: '86box', vmName: 'assess-big' });
        const { id } = await w.insertVirtualVersion(
          {
            sizeBytes: size,
            mtimeMs,
            read: async (offset, length) => {
              const buffer = Buffer.alloc(length);
              const { bytesRead } = await handle.read(buffer, 0, length, offset);
              return buffer.subarray(0, bytesRead);
            },
          },
          'b'.repeat(64),
          { vm: { emulatorType: '86box', vmName: 'assess-big' } },
        );
        const base = `/admin/vms/86box/assess-big/versions/${id}/archive`;
        const listings: Record<string, unknown> = {};
        for (const view of ['logical', 'physical'] as const) {
          const response = await w.admin.get(`${base}/entries?view=${view}`);
          expect(response.statusCode, response.body).toBe(200);
          const listing = archiveListingResponseSchema.parse(response.json());
          const big = listing.entries.find((e) => e.name === 'big.img');
          expect(big?.sizeBytes).toBe(9_663_676_416);
          if (view === 'physical') expect(big?.compressedSizeBytes).toBeGreaterThan(4 * GiB);
          listings[view] = listing.entries.map((e) => [e.name, e.sizeBytes, e.compressedSizeBytes]);
        }
        const details = archiveEntryDetailsSchema.parse(
          (await w.admin.get(`${base}/entry?view=physical&path=z-after.img`)).json(),
        );
        expect(details.compression).toBe('deflated');
        w.sftp.resetStats();
        const offset = MiB + 4096 + 3;
        const hex = await w.admin.get(
          `${base}/entry/preview?view=physical&path=z-after.img&kind=hex&offset=${offset}`,
        );
        expect(hex.statusCode, hex.body).toBe(200);
        expect(hex.rawPayload.equals(synth(offset, hex.rawPayload.length))).toBe(true);
        const hexBytesRead = w.sftp.stats.bytesRead;

        w.sftp.resetStats();
        const post = await w.admin.request({
          method: 'POST',
          url: `${base}/disk/preparations`,
          payload: { view: 'physical', path: 'big.img' },
        });
        expect([200, 202], post.body).toContain(post.statusCode);
        let p = diskPreparationSchema.parse(post.json());
        while (!['ready', 'failed', 'cancelled'].includes(p.state)) {
          await new Promise((resolve) => setTimeout(resolve, 100));
          p = diskPreparationSchema.parse(
            (await w.admin.get(`${base}/disk/preparations/${p.id}`)).json(),
          );
        }
        expect([p.state, p.error]).toEqual(['failed', 'disk_not_recognized']);
        expect(w.sftp.stats.bytesRead).toBeLessThan(8 * MiB);
        measured.api = {
          listings,
          zAfterHex: { offset, bytes: hex.rawPayload.length, sftpBytesRead: hexBytesRead },
          bigImgPreparation: {
            state: p.state,
            error: p.error,
            sftpBytesRead: w.sftp.stats.bytesRead,
            serverMs: p.elapsedMs,
          },
        };
        expect(statSync(path).size).toBe(size);
        expect(statSync(path).mtimeMs).toBe(mtimeMs);
      } finally {
        await handle.close();
      }
    },
  );
});
