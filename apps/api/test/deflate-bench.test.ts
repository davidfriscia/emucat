/**
 * Measurements of the Deflate checkpoint engine (decision 0063), for the M2 report: build throughput, the main
 * thread's event-loop delay while building, random-read latency from a checkpoint (cold) and from a kept segment
 * (warm), concurrent builds, and memory. Synthetic disk-like data, and the real `104mb-dos622ita` when it is there.
 *
 * Runs only with `EMUCAT_DEFLATE_BENCH=1`; writes its results to `EMUCAT_DEFLATE_BENCH_OUT` when set. Numbers depend
 * on the machine; the report says which one.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { cpus, totalmem } from 'node:os';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { crc32, deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import type { ExtractSource } from '../src/archives/extract.js';
import { buildIndex, type DeflateIndex } from '../src/disk/deflate/index.js';
import { IndexedDeflateSource } from '../src/disk/deflate/source.js';
import { EngineWorkers } from '../src/disk/deflate/workers.js';
import { MemoryBudget } from '../src/disk/io.js';
import { DEFAULT_DISK_POLICY } from '../src/disk/policy.js';
import { fixturePath } from './disk-references.js';

const enabled = process.env.EMUCAT_DEFLATE_BENCH === '1';
const MiB = 1024 * 1024;
const results: Record<string, unknown> = {
  machine: {
    cpus: cpus()[0]?.model,
    cores: cpus().length,
    memoryBytes: totalmem(),
    node: process.version,
  },
};

class Memory implements ExtractSource {
  constructor(readonly data: Buffer) {}
  get sizeBytes() {
    return this.data.length;
  }
  async read(offset: number, length: number) {
    return this.data.subarray(offset, offset + length);
  }
}

function diskLike(size: number): Buffer {
  const out = Buffer.alloc(size);
  let x = 99;
  const next = () => {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    return x >>> 0;
  };
  for (let at = 0; at < size;) {
    const length = Math.min(size - at, 512 + (next() % (64 * 1024)));
    const kind = next() % 4;
    if (kind === 0) for (let i = 0; i + 4 <= length; i += 4) out.writeUInt32LE(next(), at + i);
    else if (kind === 1) out.fill('C:\\DOS\\COMMAND.COM AUTOEXEC.BAT ', at, at + length, 'latin1');
    at += length;
  }
  return out;
}

const percentile = (values: number[], p: number) => {
  const sorted = [...values].sort((a, b) => a - b);
  return Number(
    (sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))] ?? 0).toFixed(2),
  );
};

async function measureBuild(plain: Buffer, compressed: Buffer, workers: EngineWorkers) {
  const policy = DEFAULT_DISK_POLICY.index;
  const delay = monitorEventLoopDelay({ resolution: 5 });
  delay.enable();
  const rss = process.memoryUsage().rss;
  let peak = rss;
  const sampler = setInterval(() => (peak = Math.max(peak, process.memoryUsage().rss)), 20);
  const started = performance.now();
  const index = await buildIndex({
    archive: new Memory(compressed),
    dataOffset: 0,
    compressedSize: compressed.length,
    uncompressedSize: plain.length,
    crc32: crc32(plain) >>> 0,
    policy,
    workers,
    signal: new AbortController().signal,
  });
  const ms = performance.now() - started;
  clearInterval(sampler);
  delay.disable();
  return {
    index,
    stats: {
      uncompressedBytes: plain.length,
      compressedBytes: compressed.length,
      buildMs: Math.round(ms),
      uncompressedMiBPerSecond: Number((plain.length / MiB / (ms / 1000)).toFixed(1)),
      checkpoints: index.count,
      indexBytes: index.bytes,
      maxCheckpointGap: index.stats.maxCheckpointGap,
      eventLoopDelayMs: {
        p99: Number((delay.percentile(99) / 1e6).toFixed(2)),
        max: Number((delay.max / 1e6).toFixed(2)),
      },
      mainRssGrowthBytes: peak - rss,
    },
  };
}

async function measureReads(
  plain: Buffer,
  compressed: Buffer,
  index: DeflateIndex,
  workers: EngineWorkers,
) {
  const policy = DEFAULT_DISK_POLICY.index;
  const cold: number[] = [];
  const warm: number[] = [];
  let x = 5;
  const rand = (n: number) => ((x = (x * 1103515245 + 12345) >>> 0), x % n);
  for (let i = 0; i < 40; i += 1) {
    // A fresh source each time: nothing kept, so the read decodes from its checkpoint.
    const source = new IndexedDeflateSource(
      new Memory(compressed),
      0,
      index,
      () => undefined,
      workers,
      policy,
      new MemoryBudget(policy.segmentCacheBytes),
    );
    const offset = rand(plain.length - 4096);
    let started = performance.now();
    const first = await source.read(offset, 4096);
    cold.push(performance.now() - started);
    started = performance.now();
    const again = await source.read(offset + 512, 4096);
    warm.push(performance.now() - started);
    expect(first.equals(plain.subarray(offset, offset + 4096))).toBe(true);
    expect(again.length).toBeGreaterThan(0);
    source.close();
  }
  return {
    coldMs: { p50: percentile(cold, 50), p95: percentile(cold, 95), max: percentile(cold, 100) },
    warmMs: { p50: percentile(warm, 50), p95: percentile(warm, 95), max: percentile(warm, 100) },
  };
}

describe.skipIf(!enabled)('Deflate engine measurements', () => {
  it(
    'synthetic 512 MiB disk-like image: build, event loop, random reads, concurrent builds',
    { timeout: 900_000 },
    async () => {
      const policy = DEFAULT_DISK_POLICY.index;
      const workers = new EngineWorkers(
        policy,
        new MemoryBudget(policy.workers * policy.workerReservationBytes),
      );
      const plain = diskLike(512 * MiB);
      const compressed = deflateRawSync(plain, { level: 6 });
      const { index, stats } = await measureBuild(plain, compressed, workers);
      results.synthetic512 = {
        ...stats,
        reads: await measureReads(plain, compressed, index, workers),
      };

      // Two builds at once (the default maxBuilds), each in its own worker.
      const started = performance.now();
      const both = await Promise.all([
        measureBuild(plain, compressed, workers),
        measureBuild(plain, compressed, workers),
      ]);
      results.concurrent2 = {
        wallMs: Math.round(performance.now() - started),
        eachMs: both.map((b) => b.stats.buildMs),
        eventLoopDelayMs: both.map((b) => b.stats.eventLoopDelayMs),
      };
      workers.close();
    },
  );

  it('the real 104mb-dos622ita', { timeout: 300_000 }, async () => {
    const path = fixturePath(4);
    if (!existsSync(path)) return;
    const policy = DEFAULT_DISK_POLICY.index;
    const workers = new EngineWorkers(
      policy,
      new MemoryBudget(policy.workers * policy.workerReservationBytes),
    );
    const plain = readFileSync(path);
    const compressed = deflateRawSync(plain, { level: 6 });
    const { index, stats } = await measureBuild(plain, compressed, workers);
    results.dos622 = { ...stats, reads: await measureReads(plain, compressed, index, workers) };
    workers.close();
    const out = process.env.EMUCAT_DEFLATE_BENCH_OUT;
    if (out) writeFileSync(out, `${JSON.stringify(results, null, 2)}\n`);
  });
});
