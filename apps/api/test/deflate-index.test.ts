import { constants, createDeflateRaw, crc32, deflateRawSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import type { ExtractSource } from '../src/archives/extract.js';
import { buildIndex, type DeflateIndex } from '../src/disk/deflate/index.js';
import { IndexedDeflateSource } from '../src/disk/deflate/source.js';
import { EngineError, EngineWorkers } from '../src/disk/deflate/workers.js';
import { DiskError } from '../src/disk/errors.js';
import { MemoryBudget } from '../src/disk/io.js';
import { DEFAULT_DISK_POLICY, type DeflateIndexPolicy } from '../src/disk/policy.js';

/**
 * The Deflate checkpoint engine (decision 0063) against node:zlib as the reference: every kind of block, checkpoints
 * at unaligned bits, reads across checkpoints and segments, and every way a stream can be wrong. Synthetic data only.
 */

const KiB = 1024;
const MiB = 1024 * KiB;

const policyOf = (overrides: Partial<DeflateIndexPolicy> = {}): DeflateIndexPolicy => ({
  ...DEFAULT_DISK_POLICY.index,
  spacingBytes: 64 * KiB,
  segmentBytes: 256 * KiB,
  readChunkBytes: 256 * KiB,
  ...overrides,
});

/** An archive in memory: the compressed entry at `dataOffset`, with reads counted and failures injectable. */
class MemoryArchive implements ExtractSource {
  reads = 0;
  bytesRead = 0;
  failAfter = Infinity;
  delayMs = 0;
  constructor(readonly data: Buffer) {}
  get sizeBytes() {
    return this.data.length;
  }
  async read(offset: number, length: number, signal?: AbortSignal): Promise<Buffer> {
    signal?.throwIfAborted();
    this.reads += 1;
    if (this.reads > this.failAfter)
      throw Object.assign(new Error('gone'), { code: 'repository_error' });
    if (this.delayMs) await new Promise((resolve) => setTimeout(resolve, this.delayMs));
    this.bytesRead += length;
    return Buffer.from(this.data.subarray(offset, Math.min(this.data.length, offset + length)));
  }
}

/** Deterministic data that compresses like a disk: text, runs of zeros, and incompressible noise. */
function diskLike(size: number, seed = 1): Buffer {
  const out = Buffer.alloc(size);
  let x = seed >>> 0;
  const next = () => {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    return x >>> 0;
  };
  const words = ['FAT16   ', 'COMMAND COM', 'AUTOEXEC.BAT', 'IO.SYS', '\r\n', 'C:\\DOS', 'MSDOS'];
  let at = 0;
  while (at < size) {
    const kind = next() % 4;
    const length = Math.min(size - at, 512 + (next() % (48 * KiB)));
    if (kind === 0) {
      for (let i = 0; i + 4 <= length; i += 4) out.writeUInt32LE(next(), at + i);
    } else if (kind === 1) {
      let i = 0;
      while (i < length) {
        const word = words[next() % words.length] as string;
        i += out.write(word, at + i, Math.min(word.length, length - i), 'latin1');
      }
    }
    // kind 2 and 3: zeros, as unused sectors are.
    at += length;
  }
  return out;
}

const workersList: EngineWorkers[] = [];
const workersFor = (policy: DeflateIndexPolicy) => {
  const workers = new EngineWorkers(
    policy,
    new MemoryBudget(policy.workers * policy.workerReservationBytes),
  );
  workersList.push(workers);
  return workers;
};

afterEach(() => {
  for (const workers of workersList.splice(0)) workers.close();
});

const HEADER = 30;

/** A compressed entry placed after a fake local header, as in a ZIP. */
function archiveOf(compressed: Buffer, trailing = 64): MemoryArchive {
  return new MemoryArchive(
    Buffer.concat([Buffer.alloc(HEADER, 0x50), compressed, Buffer.alloc(trailing, 0x4b)]),
  );
}

async function indexOf(
  plain: Buffer,
  compressed: Buffer,
  policy: DeflateIndexPolicy,
  overrides: {
    crc32?: number;
    uncompressedSize?: number;
    compressedSize?: number;
    archive?: MemoryArchive;
  } = {},
  signal: AbortSignal = new AbortController().signal,
) {
  const archive = overrides.archive ?? archiveOf(compressed);
  const workers = workersFor(policy);
  const progress: number[] = [];
  const index = await buildIndex({
    archive,
    dataOffset: HEADER,
    compressedSize: overrides.compressedSize ?? compressed.length,
    uncompressedSize: overrides.uncompressedSize ?? plain.length,
    crc32: overrides.crc32 ?? crc32(plain),
    policy,
    workers,
    signal,
    onProgress: (done) => progress.push(done),
  });
  return { index, archive, workers, progress };
}

const sourceOf = (
  archive: MemoryArchive,
  index: DeflateIndex,
  workers: EngineWorkers,
  policy: DeflateIndexPolicy,
  memory = new MemoryBudget(policy.segmentCacheBytes),
) => {
  let released = 0;
  const source = new IndexedDeflateSource(
    archive,
    HEADER,
    index,
    () => (released += 1),
    workers,
    policy,
    memory,
  );
  return { source, memory, released: () => released };
};

/** Random reads, reads across every checkpoint, and the edges, against the plain data. */
async function expectReadsMatch(source: IndexedDeflateSource, plain: Buffer, index: DeflateIndex) {
  let x = 7;
  const rand = (n: number) => {
    x = (x * 1103515245 + 12345) >>> 0;
    return x % n;
  };
  const ranges: [number, number][] = [
    [0, 1],
    [0, 4096],
    [plain.length - 1, 1],
    [plain.length - 4096, 4096],
    [plain.length - 10, 100],
  ];
  for (let i = 1; i < index.count; i += 1) {
    const out = index.outs[i] as number;
    ranges.push([out - 1, 2], [Math.max(0, out - 3000), 6000]);
  }
  for (let i = 0; i < 60; i += 1) ranges.push([rand(plain.length), 1 + rand(200 * KiB)]);
  for (const [offset, length] of ranges) {
    const got = await source.read(offset, length);
    const want = plain.subarray(offset, Math.min(plain.length, offset + length));
    expect(got.length).toBe(want.length);
    if (!got.equals(want)) throw new Error(`Mismatch reading ${length} bytes at ${offset}`);
  }
  expect((await source.read(plain.length, 10)).length).toBe(0);
}

/** A raw Deflate stream whose blocks change kind as it goes: dynamic, stored, fixed, Huffman only. */
async function mixedStream(plain: Buffer): Promise<Buffer> {
  const deflate = createDeflateRaw({ level: 6 });
  const chunks: Buffer[] = [];
  deflate.on('data', (chunk: Buffer) => chunks.push(chunk));
  const done = new Promise((resolve) => deflate.on('end', resolve));
  const settings: [number, number][] = [
    [6, constants.Z_DEFAULT_STRATEGY],
    [0, constants.Z_DEFAULT_STRATEGY],
    [1, constants.Z_FIXED],
    [9, constants.Z_HUFFMAN_ONLY],
    [3, constants.Z_RLE],
  ];
  const part = Math.ceil(plain.length / 10);
  for (let i = 0; i * part < plain.length; i += 1) {
    const [level, strategy] = settings[i % settings.length] as [number, number];
    await new Promise<void>((resolve) => deflate.params(level, strategy, () => resolve()));
    await new Promise<void>((resolve) =>
      deflate.write(plain.subarray(i * part, (i + 1) * part), () => resolve()),
    );
  }
  deflate.end();
  await done;
  return Buffer.concat(chunks);
}

describe('Deflate checkpoint index: correctness', () => {
  const plain = diskLike(6 * MiB);

  for (const [name, compress] of [
    ['dynamic Huffman (level 6)', () => deflateRawSync(plain, { level: 6 })],
    ['stored blocks (level 0)', () => deflateRawSync(plain, { level: 0 })],
    ['fixed Huffman', () => deflateRawSync(plain, { level: 1, strategy: constants.Z_FIXED })],
    ['Huffman only', () => deflateRawSync(plain, { level: 9, strategy: constants.Z_HUFFMAN_ONLY })],
    ['best compression (level 9)', () => deflateRawSync(plain, { level: 9 })],
  ] as const) {
    it(`reads ${name} at random`, async () => {
      const policy = policyOf();
      const compressed = compress();
      const { index, archive, workers, progress } = await indexOf(plain, compressed, policy);
      expect(index.count).toBeGreaterThan(10);
      expect(index.uncompressedSize).toBe(plain.length);
      expect(index.compressedSize).toBe(compressed.length);
      expect(progress.at(-1)).toBe(compressed.length);
      // Every checkpoint is within the largest gap, and the index is what it says.
      expect(index.stats.maxCheckpointGap).toBeLessThanOrEqual(policy.maxGapBytes);
      expect(index.bytes).toBeLessThanOrEqual(index.count * (32 * KiB + 64));
      const { source, released } = sourceOf(archive, index, workers, policy);
      await expectReadsMatch(source, plain, index);
      source.close();
      expect(released()).toBe(1);
    });
  }

  it('reads a stream whose blocks change kind, with checkpoints at unaligned bits', async () => {
    const policy = policyOf();
    const compressed = await mixedStream(plain);
    expect(Buffer.compare(Buffer.from(deflateRawSync(plain)), compressed)).not.toBe(0);
    const { index, archive, workers } = await indexOf(plain, compressed, policy);
    const unaligned = [...index.bits].filter((bit) => bit % 8 !== 0).length;
    expect(unaligned).toBeGreaterThan(0);
    const { source } = sourceOf(archive, index, workers, policy);
    await expectReadsMatch(source, plain, index);
    source.close();
  });

  it('reads an empty entry and a tiny one', async () => {
    const policy = policyOf();
    for (const data of [Buffer.alloc(0), Buffer.from('x'), diskLike(40 * KiB, 3)]) {
      const compressed = deflateRawSync(data);
      const { index, archive, workers } = await indexOf(data, compressed, policy);
      expect(index.count).toBe(1);
      const { source } = sourceOf(archive, index, workers, policy);
      expect((await source.read(0, data.length + 10)).equals(data)).toBe(true);
      source.close();
    }
  });

  it('spaces checkpoints wider for larger entries, never past half the largest gap', async () => {
    const { adaptiveSpacing } = await import('../src/disk/policy.js');
    const policy = DEFAULT_DISK_POLICY.index;
    expect(adaptiveSpacing(policy, 100 * MiB)).toBe(4 * MiB);
    expect(adaptiveSpacing(policy, 16 * 1024 * MiB)).toBe(16 * MiB);
    expect(adaptiveSpacing(policy, 1024 * 1024 * MiB)).toBe(32 * MiB);
  });

  it('keeps decoded segments within their budget and coalesces concurrent reads', async () => {
    const policy = policyOf({ segmentsPerSource: 2 });
    const compressed = deflateRawSync(plain);
    const { index, archive, workers } = await indexOf(plain, compressed, policy);
    const memory = new MemoryBudget(policy.segmentBytes * 2);
    const { source } = sourceOf(archive, index, workers, policy, memory);
    const reads = await Promise.all(Array.from({ length: 8 }, () => source.read(100_000, 1000)));
    expect(reads.every((read) => read.equals(plain.subarray(100_000, 101_000)))).toBe(true);
    expect(source.stats.decodes).toBe(1);
    await source.read(3 * MiB, 10);
    await source.read(5 * MiB, 10);
    expect(memory.usedBytes).toBeLessThanOrEqual(policy.segmentBytes * 2);
    expect(source.keptBytes).toBe(memory.usedBytes);
    source.close();
    expect(memory.usedBytes).toBe(0);
    await expect(source.read(0, 1)).rejects.toMatchObject({ code: 'disk_session_expired' });
  });
});

describe('Deflate checkpoint index: refusals', () => {
  const plain = diskLike(2 * MiB, 5);
  const compressed = deflateRawSync(plain);

  const failure = async (promise: Promise<unknown>): Promise<string> => {
    try {
      await promise;
    } catch (error) {
      // A build reports the API's code, with the engine's own word as its message.
      if (error instanceof EngineError) return error.code;
      if (error instanceof DiskError) return `${error.code}/${error.message}`;
      return (error as { code?: string }).code ?? String(error);
    }
    return 'no failure';
  };

  it('refuses a wrong CRC-32, wrong sizes, a truncated stream and trailing data', async () => {
    const policy = policyOf();
    expect(
      await failure(indexOf(plain, compressed, policy, { crc32: (crc32(plain) ^ 1) >>> 0 })),
    ).toBe('disk_entry_integrity/crc_mismatch');
    expect(
      await failure(indexOf(plain, compressed, policy, { uncompressedSize: plain.length - 1 })),
    ).toBe('disk_entry_integrity/size_mismatch');
    expect(
      await failure(indexOf(plain, compressed, policy, { uncompressedSize: plain.length + 1 })),
    ).toBe('disk_entry_integrity/size_mismatch');
    expect(
      await failure(
        indexOf(plain, compressed, policy, { compressedSize: compressed.length - 100 }),
      ),
    ).toMatch(/^disk_(entry_integrity\/truncated|deflate_invalid\/deflate_invalid)$/);
    // The entry's compressed size counts bytes beyond the end of the stream.
    const padded = Buffer.concat([compressed, Buffer.from([0, 1, 2, 3])]);
    expect(
      await failure(
        indexOf(plain, padded, policy, {
          archive: archiveOf(padded),
          compressedSize: padded.length,
        }),
      ),
    ).toBe('disk_deflate_invalid/deflate_invalid');
  });

  it('refuses corrupted data, wherever the corruption is', async () => {
    const policy = policyOf();
    const codes = new Set<string>();
    for (const at of [3, 1000, Math.floor(compressed.length / 2), compressed.length - 3]) {
      const bad = Buffer.from(compressed);
      bad[at] = (bad[at] as number) ^ 0x5a;
      codes.add(await failure(indexOf(plain, bad, policy, { archive: archiveOf(bad) })));
    }
    for (const code of codes) expect(code).toMatch(/^disk_(deflate_invalid|entry_integrity)\//);
  });

  it('refuses an index larger than allowed, and checkpoints too far apart', async () => {
    expect(await failure(indexOf(plain, compressed, policyOf({ maxIndexBytes: 4 * KiB })))).toBe(
      'disk_index_too_large/index_too_large',
    );
    // Zeros compress into blocks of megabytes each: one block is farther than 512 KiB from the next boundary.
    const zeros = Buffer.alloc(16 * MiB);
    const packed = deflateRawSync(zeros, { level: 9 });
    expect(
      await failure(
        indexOf(zeros, packed, policyOf({ maxGapBytes: 512 * KiB, spacingBytes: 64 * KiB }), {
          archive: archiveOf(packed),
        }),
      ),
    ).toBe('disk_index_gap_exceeded/gap_exceeded');
  });

  it('stops when cancelled, and settles every read in flight (F-1)', async () => {
    const policy = policyOf({ readChunkBytes: 32 * KiB, readAhead: 4 });
    const archive = archiveOf(compressed);
    archive.delayMs = 5;
    const controller = new AbortController();
    const pending = indexOf(plain, compressed, policy, { archive }, controller.signal);
    setTimeout(() => controller.abort(new Error('cancelled by test')), 30);
    await expect(pending).rejects.toThrow('cancelled by test');
    // A repository read failing in the middle of a pipelined pass ends the build, not the process.
    const failing = archiveOf(compressed);
    failing.failAfter = 3;
    expect(await failure(indexOf(plain, compressed, policy, { archive: failing }))).toBe(
      'repository_error',
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
});

describe('Deflate checkpoint index: beyond 4 GiB', () => {
  // 4.5 GiB of output, mostly zeros: a few seconds to compress and inflate.
  it('indexes and reads an entry larger than 4 GiB', async () => {
    const chunk = Buffer.alloc(MiB);
    const marker = Buffer.from('EMUCAT-BEYOND-4GIB-MARKER');
    const markerChunk = 4400;
    const chunks = 4608; // 4.5 GiB
    const deflate = createDeflateRaw({ level: 1 });
    const parts: Buffer[] = [];
    deflate.on('data', (data: Buffer) => parts.push(data));
    const ended = new Promise((resolve) => deflate.on('end', resolve));
    let crc = 0;
    for (let i = 0; i < chunks; i += 1) {
      const data =
        i === markerChunk ? Buffer.concat([marker, Buffer.alloc(MiB - marker.length)]) : chunk;
      crc = crc32(data, crc);
      if (!deflate.write(data)) await new Promise((resolve) => deflate.once('drain', resolve));
    }
    deflate.end();
    await ended;
    const compressed = Buffer.concat(parts);
    const size = chunks * MiB;
    const policy = { ...DEFAULT_DISK_POLICY.index, readChunkBytes: MiB };
    const archive = archiveOf(compressed);
    const workers = workersFor(policy);
    const index = await buildIndex({
      archive,
      dataOffset: HEADER,
      compressedSize: compressed.length,
      uncompressedSize: size,
      crc32: crc >>> 0,
      policy,
      workers,
      signal: new AbortController().signal,
    });
    expect(index.uncompressedSize).toBe(size);
    expect(index.outs.at(-1) as number).toBeGreaterThan(2 ** 32);
    const { source } = sourceOf(archive, index, workers, policy);
    const at = markerChunk * MiB;
    expect((await source.read(at, marker.length)).equals(marker)).toBe(true);
    expect((await source.read(at - 5, 5)).equals(Buffer.alloc(5))).toBe(true);
    expect((await source.read(size - 512, 512)).equals(Buffer.alloc(512))).toBe(true);
    source.close();
  }, 600_000);
});

describe('Deflate checkpoint index: bounded mutation fuzzing', () => {
  // Seeded, so a failure is reproducible: EMUCAT_FUZZ_SEED and EMUCAT_FUZZ_CASES change it.
  const seed = Number(process.env.EMUCAT_FUZZ_SEED ?? 20261129);
  const cases = Number(process.env.EMUCAT_FUZZ_CASES ?? 150);

  it(`builds ${cases} mutated streams: each one is refused with a typed code, or is exactly right`, async () => {
    const plain = diskLike(512 * KiB, 11);
    const compressed = deflateRawSync(plain, { level: 6 });
    const policy = policyOf({ spacingBytes: 32 * KiB, readChunkBytes: 16 * KiB });
    let x = seed >>> 0;
    const rand = (n: number) => {
      x ^= x << 13;
      x ^= x >>> 17;
      x ^= x << 5;
      return (x >>> 0) % n;
    };
    const outcomes = new Map<string, number>();
    const allowed =
      /^(disk_(deflate_invalid|entry_integrity|index_gap_exceeded|index_too_large)\/|ok$)/;
    for (let i = 0; i < cases; i += 1) {
      let bad = Buffer.from(compressed);
      switch (rand(4)) {
        case 0:
          for (let flips = 1 + rand(4); flips > 0; flips -= 1) {
            const at = rand(bad.length);
            bad[at] = (bad[at] as number) ^ (1 << rand(8));
          }
          break;
        case 1:
          bad = bad.subarray(0, rand(bad.length));
          break;
        case 2: {
          const at = rand(bad.length);
          bad = Buffer.concat([bad.subarray(0, at), Buffer.from([rand(256)]), bad.subarray(at)]);
          break;
        }
        default: {
          const at = rand(bad.length);
          bad = Buffer.concat([bad.subarray(0, at), bad.subarray(at + 1 + rand(64))]);
        }
      }
      let outcome: string;
      try {
        const { index, archive, workers } = await indexOf(plain, bad, policy, {
          archive: archiveOf(bad),
        });
        // Accepted only when the stream still inflates to exactly the data: then every read must be right.
        const { source } = sourceOf(archive, index, workers, policy);
        expect((await source.read(0, plain.length)).equals(plain)).toBe(true);
        source.close();
        outcome = 'ok';
      } catch (error) {
        outcome =
          error instanceof DiskError
            ? `${error.code}/${error.message}`
            : `unexpected ${String(error)}`;
      }
      expect(outcome, `case ${i}`).toMatch(allowed);
      outcomes.set(outcome, (outcomes.get(outcome) ?? 0) + 1);
    }
    expect([...outcomes.keys()].some((key) => key !== 'ok')).toBe(true);
  }, 120_000);
});

describe('Deflate engine workers: failure and recovery (M3)', () => {
  it('fails the job of a worker that dies, releases its memory, and serves the next read with a new one', async () => {
    const policy = policyOf();
    const plain = diskLike(3 * MiB, 21);
    const compressed = deflateRawSync(plain, { level: 6 });
    const { index, archive, workers } = await indexOf(plain, compressed, policy);
    const { source } = sourceOf(archive, index, workers, policy);
    expect((await source.read(MiB, 4096)).equals(plain.subarray(MiB, MiB + 4096))).toBe(true);

    // A worker dies in the middle of a job, as a trap, an out-of-memory end or a kill would end it.
    const worker = await workers.acquire(new AbortController().signal);
    const failed = new Promise<unknown>((resolve) => worker.run(() => undefined, resolve));
    worker.terminate();
    expect(await failed).toMatchObject({ code: 'disk_worker_failed' });
    workers.release(worker, false);
    for (let attempt = 0; attempt < 200 && workers.count > 0; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(workers.count).toBe(0);
    expect(workers.memory.usedBytes).toBe(0);

    // The next reads start new workers and return exactly the data.
    const at = 2 * MiB + 12_345;
    expect((await source.read(at, 70_000)).equals(plain.subarray(at, at + 70_000))).toBe(true);
    source.close();
  });

  it('gives a waiting job a new worker when a busy one dies, never more than the limit', async () => {
    const policy = policyOf({ workers: 2 });
    const workers = workersFor(policy);
    const signal = new AbortController().signal;
    const first = await workers.acquire(signal);
    const second = await workers.acquire(signal);
    expect(workers.count).toBe(2);
    let third: Awaited<ReturnType<typeof workers.acquire>> | null = null;
    const waiting = workers.acquire(signal).then((worker) => (third = worker));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(third).toBeNull();
    expect(workers.queued).toBe(1);
    first.run(
      () => undefined,
      () => undefined,
    );
    first.terminate();
    await waiting;
    expect(third).not.toBe(first);
    expect(workers.count).toBeLessThanOrEqual(2);
    expect(workers.memory.usedBytes).toBeLessThanOrEqual(2 * policy.workerReservationBytes);
    workers.release(second, true);
    workers.release(third as unknown as typeof second, true);
  });

  it('refuses a job, rather than waiting forever, when no memory is left for any worker', async () => {
    const policy = policyOf();
    const workers = new EngineWorkers(policy, new MemoryBudget(policy.workerReservationBytes - 1));
    workersList.push(workers);
    await expect(workers.acquire(new AbortController().signal)).rejects.toMatchObject({
      code: 'disk_resource_limit',
    });
  });
});
