import type { ExtractSource } from '../../archives/extract.js';
import { DiskError } from '../errors.js';
import { adaptiveSpacing, type DeflateIndexPolicy } from '../policy.js';
import { EngineError, ownBuffer, type EngineFailure, type EngineWorkers } from './workers.js';

/**
 * A checkpoint index of one deflated ZIP entry (decision 0063), built here, in memory, and never accepted from
 * anywhere else: one wrong offset in an index would silently return wrong data (assessment finding I-1).
 *
 * Checkpoint `i` is a block boundary: its bit position in the compressed data (`bits[i]`), its offset in the
 * uncompressed data (`outs[i]`) and the 32 KiB of output before it (its window: `windows[offsets[i]..offsets[i+1])`,
 * deflated when `deflated[i]`, `rawLengths[i]` bytes once inflated). Checkpoint 0 is the stream's start. Offsets are
 * JavaScript numbers, exact up to 2^53: entries are far smaller, and every value is checked to be a safe integer.
 */
export interface DeflateIndex {
  readonly compressedSize: number;
  readonly uncompressedSize: number;
  readonly crc32: number;
  readonly spacing: number;
  readonly count: number;
  readonly bits: Float64Array;
  readonly outs: Float64Array;
  readonly offsets: Float64Array;
  readonly rawLengths: Uint32Array;
  readonly deflated: Uint8Array;
  readonly windows: Buffer;
  /** What the index is counted as in memory: its windows and 64 bytes a checkpoint. */
  readonly bytes: number;
  readonly stats: IndexStats;
}

export interface IndexStats {
  buildMs: number;
  compressedRead: number;
  reads: number;
  boundaries: number;
  maxBoundaryGap: number;
  maxCheckpointGap: number;
  rawWindowBytes: number;
  wasmMemoryBytes: number;
}

const WINDOW = 32 * 1024;
export const CHECKPOINT_BYTES = 64;

/** A map of an engine failure to the code the API reports, never the engine's own words. */
export function engineProblem(code: EngineFailure): DiskError {
  switch (code) {
    case 'crc_mismatch':
    case 'size_mismatch':
    case 'truncated':
      return new DiskError('disk_entry_integrity', code);
    case 'deflate_invalid':
      return new DiskError('disk_deflate_invalid', code);
    case 'index_too_large':
      return new DiskError('disk_index_too_large', code);
    case 'gap_exceeded':
      return new DiskError('disk_index_gap_exceeded', code);
    case 'memory':
      return new DiskError('disk_resource_limit', code);
    default:
      return new DiskError('disk_worker_failed', code);
  }
}

/** Checks the invariants every read relies on. A failure is a defect here, never something a request can cause. */
export function checkIndex(index: DeflateIndex, maxGapBytes: number): void {
  const fail = (what: string) => {
    throw new DiskError('disk_worker_failed', `Malformed index: ${what}`);
  };
  const { count, bits, outs, offsets, rawLengths, deflated } = index;
  if (
    count < 1 ||
    bits.length !== count ||
    outs.length !== count ||
    offsets.length !== count + 1 ||
    rawLengths.length !== count ||
    deflated.length !== count
  ) {
    fail('lengths');
  }
  if (bits[0] !== 0 || outs[0] !== 0 || rawLengths[0] !== 0) fail('first checkpoint');
  if (offsets[count] !== index.windows.length) fail('windows');
  for (let i = 0; i < count; i += 1) {
    const bit = bits[i] as number;
    const out = outs[i] as number;
    if (!Number.isSafeInteger(bit) || !Number.isSafeInteger(out)) fail('not an integer');
    if (i > 0 && (bit <= (bits[i - 1] as number) || out <= (outs[i - 1] as number))) fail('order');
    // Checkpoint 0 is the start of every stream, even an empty one; any other lies inside the entry.
    if (i > 0 && (bit >= index.compressedSize * 8 || out >= index.uncompressedSize))
      fail('beyond the entry');
    const next = i + 1 < count ? (outs[i + 1] as number) : index.uncompressedSize;
    if (next - out > maxGapBytes) fail('gap');
    if ((rawLengths[i] as number) > WINDOW || (rawLengths[i] as number) > out) fail('window');
    if ((offsets[i + 1] as number) < (offsets[i] as number)) fail('window offsets');
  }
}

/** The last checkpoint at or before `offset`. */
export function checkpointAt(index: DeflateIndex, offset: number): number {
  let low = 0;
  let high = index.count - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if ((index.outs[middle] as number) <= offset) low = middle;
    else high = middle - 1;
  }
  return low;
}

export interface BuildOptions {
  /** The archive, read in order from the entry's data. */
  archive: ExtractSource;
  dataOffset: number;
  compressedSize: number;
  uncompressedSize: number;
  crc32: number;
  policy: DeflateIndexPolicy;
  workers: EngineWorkers;
  signal: AbortSignal;
  /** Compressed bytes the engine has used, after each chunk. */
  onProgress?: (compressedDone: number) => void;
}

/**
 * One sequential pass over the compressed entry, in a worker. The archive is read in chunks of `readChunkBytes`, at
 * most `readAhead` in flight, and at most two chunks wait in the worker, so a build holds a few megabytes at a time
 * whatever the entry's size. The index is returned only once the worker has checked the whole stream (sizes, end,
 * CRC-32); nothing partial is ever returned. Every read still in flight when the build stops is settled (assessment
 * finding F-1: a prefetched read that rejected with nobody awaiting it ended the process).
 */
export async function buildIndex(options: BuildOptions): Promise<DeflateIndex> {
  const { archive, dataOffset, compressedSize, uncompressedSize, policy, signal } = options;
  if (
    !Number.isSafeInteger(dataOffset) ||
    !Number.isSafeInteger(compressedSize) ||
    !Number.isSafeInteger(uncompressedSize) ||
    compressedSize <= 0 ||
    dataOffset + compressedSize > archive.sizeBytes
  ) {
    throw new DiskError('disk_malformed', 'An entry outside its archive');
  }
  const started = performance.now();
  const spacing = adaptiveSpacing(policy, uncompressedSize);
  const worker = await options.workers.acquire(signal);
  let healthy = false;
  const pending: Promise<Buffer>[] = [];
  let reads = 0;
  try {
    let settle!: { resolve: (index: DeflateIndex) => void; reject: (error: unknown) => void };
    const result = new Promise<DeflateIndex>((resolve, reject) => {
      settle = { resolve, reject };
    });
    let acked = 0;
    let wake: (() => void) | null = null;
    let finished = false;
    const stop = (error: unknown) => {
      if (finished) return;
      finished = true;
      settle.reject(error);
      wake?.();
    };
    const onAbort = () => stop(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    const id = worker.run(
      (message) => {
        if (message.type === 'build-progress') {
          acked += 1;
          options.onProgress?.(message.compressedDone as number);
          wake?.();
        } else if (message.type === 'build-done') {
          healthy = true;
          if (finished) return;
          finished = true;
          try {
            settle.resolve(toIndex(message, options, spacing, started, reads));
          } catch (error) {
            settle.reject(error);
          }
          wake?.();
        } else if (message.type === 'build-failed') {
          healthy = true;
          stop(engineProblem(message.code as EngineFailure));
        }
      },
      (error) => stop(error),
    );
    result.catch(() => undefined);
    try {
      worker.post({
        type: 'build-begin',
        id,
        span: spacing,
        compressedSize,
        uncompressedSize,
        crc32: options.crc32 >>> 0,
        maxIndexBytes: policy.maxIndexBytes,
        maxGapBytes: policy.maxGapBytes,
      });
      let next = 0;
      let sent = 0;
      let chunks = 0;
      const issue = () => {
        while (pending.length < policy.readAhead && next < compressedSize) {
          const length = Math.min(policy.readChunkBytes, compressedSize - next);
          const read = archive.read(dataOffset + next, length, signal);
          read.catch(() => undefined);
          pending.push(read);
          next += length;
          reads += 1;
        }
      };
      issue();
      while (pending.length > 0 && !finished) {
        const chunk = await (pending.shift() as Promise<Buffer>);
        if (finished) break;
        const expected = Math.min(policy.readChunkBytes, compressedSize - sent);
        if (chunk.length !== expected) {
          throw new DiskError('disk_malformed', 'The archive ended inside the entry');
        }
        sent += chunk.length;
        issue();
        while (chunks - acked >= 2 && !finished) {
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
          wake = null;
        }
        if (finished) break;
        const data = ownBuffer(chunk);
        chunks += 1;
        worker.post({ type: 'build-chunk', id, data, last: sent === compressedSize }, [data]);
      }
    } catch (error) {
      stop(error);
    } finally {
      signal.removeEventListener('abort', onAbort);
    }
    return await result;
  } finally {
    for (const read of pending.splice(0)) read.catch(() => undefined);
    options.workers.release(worker, healthy);
  }
}

function toIndex(
  message: Record<string, unknown>,
  options: BuildOptions,
  spacing: number,
  started: number,
  reads: number,
): DeflateIndex {
  const bits = new Float64Array(message.bits as ArrayBuffer);
  const outs = new Float64Array(message.outs as ArrayBuffer);
  const offsets = new Float64Array(message.offsets as ArrayBuffer);
  const rawLengths = new Uint32Array(message.rawLengths as ArrayBuffer);
  const deflated = new Uint8Array(message.deflated as ArrayBuffer);
  const windows = Buffer.from(message.windows as ArrayBuffer);
  const stats = message.stats as Record<string, number>;
  const count = bits.length;
  let maxCheckpointGap = 0;
  for (let i = 0; i < count; i += 1) {
    const next = i + 1 < count ? (outs[i + 1] as number) : options.uncompressedSize;
    maxCheckpointGap = Math.max(maxCheckpointGap, next - (outs[i] as number));
  }
  const index: DeflateIndex = {
    compressedSize: options.compressedSize,
    uncompressedSize: options.uncompressedSize,
    crc32: options.crc32 >>> 0,
    spacing,
    count,
    bits,
    outs,
    offsets,
    rawLengths,
    deflated,
    windows,
    bytes: windows.length + count * CHECKPOINT_BYTES,
    stats: {
      buildMs: performance.now() - started,
      compressedRead: options.compressedSize,
      reads,
      boundaries: stats.boundaries ?? 0,
      maxBoundaryGap: stats.maxBoundaryGap ?? 0,
      maxCheckpointGap,
      rawWindowBytes: stats.rawWindowBytes ?? 0,
      wasmMemoryBytes: stats.wasmMemoryBytes ?? 0,
    },
  };
  checkIndex(index, options.policy.maxGapBytes);
  if (index.bytes > options.policy.maxIndexBytes) {
    throw new DiskError('disk_index_too_large', 'The index is larger than its budget');
  }
  return index;
}

export { EngineError };
