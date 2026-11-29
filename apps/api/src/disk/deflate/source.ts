import type { ExtractSource } from '../../archives/extract.js';
import type { EntrySource } from '../entry-source.js';
import { DiskError } from '../errors.js';
import { raceAbort, type MemoryBudget, type Reservation } from '../io.js';
import type { DeflateIndexPolicy } from '../policy.js';
import { checkpointAt, engineProblem, type DeflateIndex } from './index.js';
import { EngineError, extract, type EngineWorkers } from './workers.js';

/**
 * A large deflated ZIP entry as random access (decision 0063): the `EntrySource` M1 left a seam for. A read is served
 * from decoded **segments**: the output between two checkpoints, or a part of it of at most `segmentBytes` when the
 * checkpoints are farther apart. A segment not in memory is decoded in a worker from the checkpoint at or before it:
 * the compressed bytes from that checkpoint to the next are read through the open archive (one read, with the
 * reader's own pipelining), and the output before the segment is decoded and dropped. That work is bounded by the
 * index itself, whose checkpoints are never farther apart than `maxGapBytes`: no read can make the server inflate more.
 *
 * Decoded segments are kept, the most recently used first, up to `segmentsPerSource` per open disk and
 * `segmentCacheBytes` for all of them, each taking a reservation; one that does not fit serves its read and is not
 * kept. Reads of a segment being decoded wait for that decode instead of starting another. A decode is not tied to
 * the request that started it (others may come to wait for it): a request that gives up only stops waiting, and the
 * decode ends at the latest at `extractTimeoutMs`, or when the disk is closed.
 *
 * Integrity: the index was built in one pass that checked the whole entry against its CRC-32 and sizes. Later reads
 * decode the same object again (the open disk checks with the repository that it is still that object) and are not
 * re-verified; a decode that fails or does not produce exactly what the index says is an integrity failure.
 */

interface Segment {
  checkpoint: number;
  start: number;
  end: number;
}

interface Kept {
  data: Buffer;
  reservation: Reservation;
}

export interface IndexedSourceStats {
  decodes: number;
  decodedBytes: number;
  discardedBytes: number;
  compressedRead: number;
  hits: number;
}

export class IndexedDeflateSource implements EntrySource {
  readonly kind = 'zip-deflated-index' as const;
  readonly verified = true;
  readonly inMemory = false;
  readonly sizeBytes: number;
  private readonly kept = new Map<number, Kept>();
  private readonly decoding = new Map<number, Promise<Buffer>>();
  private readonly lifetime = new AbortController();
  private closed = false;
  readonly stats: IndexedSourceStats = {
    decodes: 0,
    decodedBytes: 0,
    discardedBytes: 0,
    compressedRead: 0,
    hits: 0,
  };

  constructor(
    private readonly archive: ExtractSource,
    private readonly dataOffset: number,
    readonly index: DeflateIndex,
    private readonly releaseIndex: () => void,
    private readonly workers: EngineWorkers,
    private readonly policy: DeflateIndexPolicy,
    private readonly memory: MemoryBudget,
  ) {
    this.sizeBytes = index.uncompressedSize;
  }

  private segmentOf(offset: number): Segment {
    const { index } = this;
    const checkpoint = checkpointAt(index, offset);
    const from = index.outs[checkpoint] as number;
    const to =
      checkpoint + 1 < index.count
        ? (index.outs[checkpoint + 1] as number)
        : index.uncompressedSize;
    if (to - from <= this.policy.segmentBytes) return { checkpoint, start: from, end: to };
    const part = Math.floor((offset - from) / this.policy.segmentBytes);
    const start = from + part * this.policy.segmentBytes;
    return { checkpoint, start, end: Math.min(to, start + this.policy.segmentBytes) };
  }

  /** Reads `[offset, offset + length)`, shorter only at the end of the entry. */
  async read(offset: number, length: number, signal?: AbortSignal): Promise<Buffer> {
    if (
      !Number.isSafeInteger(offset) ||
      !Number.isSafeInteger(length) ||
      offset < 0 ||
      length < 0 ||
      offset > this.sizeBytes
    ) {
      throw new DiskError('disk_malformed', 'A read outside the image');
    }
    if (this.closed) throw new DiskError('disk_session_expired', 'The image was closed');
    const end = Math.min(this.sizeBytes, offset + length);
    if (end === offset) return Buffer.alloc(0);
    const out = Buffer.allocUnsafe(end - offset);
    let position = offset;
    while (position < end) {
      signal?.throwIfAborted();
      const segment = this.segmentOf(position);
      const data = await this.segment(segment, signal);
      const take = Math.min(end, segment.end) - position;
      data.copy(out, position - offset, position - segment.start, position - segment.start + take);
      position += take;
    }
    return out;
  }

  private segment(segment: Segment, signal?: AbortSignal): Promise<Buffer> {
    const kept = this.kept.get(segment.start);
    if (kept) {
      this.stats.hits += 1;
      this.kept.delete(segment.start);
      this.kept.set(segment.start, kept);
      return Promise.resolve(kept.data);
    }
    let pending = this.decoding.get(segment.start);
    if (!pending) {
      pending = this.decode(segment).then((data) => {
        this.keep(segment.start, data);
        return data;
      });
      const settled = pending.finally(() => this.decoding.delete(segment.start));
      settled.catch(() => undefined);
      this.decoding.set(segment.start, pending);
    }
    return signal ? raceAbort(pending, signal) : pending;
  }

  private async decode(segment: Segment): Promise<Buffer> {
    const { index, policy } = this;
    const i = segment.checkpoint;
    const bit = index.bits[i] as number;
    const from = Math.floor(bit / 8);
    // The next checkpoint's byte ends this checkpoint's blocks; a few bytes more cost nothing and spare the decoder
    // from running out of input exactly at a boundary.
    const to =
      i + 1 < index.count
        ? Math.min(index.compressedSize, Math.ceil((index.bits[i + 1] as number) / 8) + 8)
        : index.compressedSize;
    if (to - from > policy.maxGapBytes + 1024 * 1024) {
      throw new DiskError(
        'disk_index_gap_exceeded',
        'Compressed data between checkpoints too large',
      );
    }
    const signal = this.lifetime.signal;
    const input = await this.archive.read(this.dataOffset + from, to - from, signal);
    if (input.length !== to - from) {
      throw new DiskError('disk_entry_integrity', 'The archive ended inside the entry');
    }
    this.stats.compressedRead += input.length;
    const skip = segment.start - (index.outs[i] as number);
    const length = segment.end - segment.start;
    const windowStart = index.offsets[i] as number;
    const windowEnd = index.offsets[i + 1] as number;
    try {
      const data = await extract(
        this.workers,
        {
          bitOffset: bit % 8,
          window: index.windows.subarray(windowStart, windowEnd),
          windowLength: index.rawLengths[i] as number,
          windowDeflated: index.deflated[i] === 1,
          input,
          skip,
          length,
        },
        policy.extractTimeoutMs,
        signal,
      );
      if (data.length !== length) {
        throw new DiskError('disk_entry_integrity', 'A segment decoded to another length');
      }
      this.stats.decodes += 1;
      this.stats.decodedBytes += skip + length;
      this.stats.discardedBytes += skip;
      return data;
    } catch (error) {
      if (error instanceof EngineError) {
        // The index was verified: data that no longer decodes as it did is not what was indexed.
        const mapped = engineProblem(error.code);
        throw mapped.code === 'disk_deflate_invalid'
          ? new DiskError('disk_entry_integrity', error.code)
          : mapped;
      }
      throw error;
    }
  }

  private keep(start: number, data: Buffer): void {
    if (this.closed || this.kept.has(start)) return;
    while (this.kept.size >= this.policy.segmentsPerSource && this.evictOne());
    let reservation = this.memory.tryReserve(data.length);
    while (!reservation && this.evictOne()) reservation = this.memory.tryReserve(data.length);
    if (!reservation) return;
    this.kept.set(start, { data, reservation });
  }

  private evictOne(): boolean {
    const oldest = this.kept.entries().next();
    if (oldest.done) return false;
    const [start, segment] = oldest.value;
    this.kept.delete(start);
    segment.reservation.release();
    return true;
  }

  get keptBytes(): number {
    let total = 0;
    for (const segment of this.kept.values()) total += segment.data.length;
    return total;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.lifetime.abort(new DiskError('disk_session_expired', 'The image was closed'));
    while (this.evictOne());
    this.releaseIndex();
  }
}
