import { inflateRaw, type ZlibOptions } from 'node:zlib';
import type { ExtractSource } from '../../archives/extract.js';
import type { EntrySource } from '../entry-source.js';
import { DiskError } from '../errors.js';
import { raceAbort, type MemoryBudget, type Reservation } from '../io.js';
import type { EntryFacts, SeekIndex } from './esi.js';

/**
 * A seekable deflated ZIP entry as random access (decision 0065): an entry an M4 agent wrote with a full flush every
 * `intervalBytes` of input, and whose Embedded Seek Index lists where each segment starts. Nothing is prepared: a read
 * decodes only the segments it covers, each from its own start, with Node's zlib on its thread pool (no WebAssembly,
 * no scan, no dictionary), and reads only their compressed bytes.
 *
 * **Every segment is checked on its own**, so that what it yields is what a sequential decoder yields there:
 * - a non-final segment followed by an empty final block (`03 00`) must be one complete raw Deflate stream: its blocks
 *   end on a byte boundary, none of them is final, and nothing in it refers to bytes before it;
 * - the final segment must be one complete raw Deflate stream on its own, ending exactly at the entry's end;
 * - every byte of a segment's input must be consumed, and it must produce exactly its length: `intervalBytes`, or what
 *   is left of the entry for the last one. Output beyond that is refused as soon as it is produced.
 *
 * A segment that fails is not served: the source reports the index rejected (`onRejected`), and the read fails with
 * `disk_seek_index_rejected`. The index's own checks (`parseSeekIndex`) bound every segment's compressed size, so
 * neither memory nor decoding work depends on what the stream claims.
 *
 * What it does not check: the entry's CRC-32, which covers the whole image, is not verified, since the whole image is
 * not read. A segment that decodes correctly but holds other bytes than the agent wrote (data damaged in a way Deflate
 * cannot see) is not detected here; restore and verification, which read everything, still are.
 *
 * Decoded segments are kept like the indexed source's, the most recently used first, up to `segmentsPerSource` per open
 * disk within the global segment budget shared with it. Concurrent reads of one segment share one decode.
 */

export interface SeekableSourcePolicy {
  segmentsPerSource: number;
  decodeTimeoutMs: number;
}

/** Bounds how many segment decodes run at once across the server, beside the other users of zlib's thread pool. */
export class DecodeSlots {
  private running = 0;
  private readonly waiting: Array<() => void> = [];

  constructor(
    readonly max: number,
    readonly maxQueued: number,
  ) {}

  get active(): number {
    return this.running;
  }

  get queued(): number {
    return this.waiting.length;
  }

  async acquire(signal: AbortSignal): Promise<() => void> {
    signal.throwIfAborted();
    if (this.running >= this.max) {
      if (this.waiting.length >= this.maxQueued) {
        throw new DiskError('disk_busy', 'Too many segment decodes waiting');
      }
      await new Promise<void>((resolve, reject) => {
        const start = () => {
          signal.removeEventListener('abort', onAbort);
          resolve();
        };
        const onAbort = () => {
          const at = this.waiting.indexOf(start);
          if (at >= 0) this.waiting.splice(at, 1);
          reject(signal.reason ?? new Error('Cancelled'));
        };
        signal.addEventListener('abort', onAbort, { once: true });
        this.waiting.push(start);
      });
    } else {
      this.running += 1;
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = this.waiting.shift();
      if (next) next();
      else this.running -= 1;
    };
  }
}

export interface SeekableSourceStats {
  decodes: number;
  decodedBytes: number;
  compressedRead: number;
  hits: number;
}

interface Kept {
  data: Buffer;
  reservation: Reservation;
}

const FINAL_EMPTY_BLOCK = Buffer.from([0x03, 0x00]);

interface InflateResult {
  buffer: Buffer;
  engine: { bytesWritten: number };
}

/** Inflates `input` as one raw stream, producing at most `maxOutputLength`, on zlib's thread pool. */
function inflateOnce(input: Buffer, maxOutputLength: number): Promise<InflateResult> {
  return new Promise((resolve, reject) => {
    const options: ZlibOptions & { info: true } = { info: true, maxOutputLength };
    inflateRaw(input, options, (error, result) => {
      if (error) reject(error);
      else resolve(result as unknown as InflateResult);
    });
  });
}

/** Decodes one segment and checks it (see the module's documentation); `null` when it is not what the index says. */
export async function decodeSegment(
  input: Buffer,
  final: boolean,
  expectedLength: number,
): Promise<Buffer | null> {
  const fed = final ? input : Buffer.concat([input, FINAL_EMPTY_BLOCK]);
  let result: InflateResult;
  try {
    // One more byte than expected is allowed out, so that a segment that would produce more is seen to.
    result = await inflateOnce(fed, Math.max(1, expectedLength + 1));
  } catch {
    return null;
  }
  if (result.buffer.length !== expectedLength) return null;
  if (result.engine.bytesWritten !== fed.length) return null;
  return result.buffer;
}

export class SeekableDeflateSource implements EntrySource {
  readonly kind = 'zip-deflated-seekable' as const;
  readonly verified = false;
  readonly inMemory = false;
  readonly sizeBytes: number;
  private readonly kept = new Map<number, Kept>();
  private readonly decoding = new Map<number, Promise<Buffer>>();
  private readonly lifetime = new AbortController();
  private closed = false;
  private rejected = false;
  readonly stats: SeekableSourceStats = { decodes: 0, decodedBytes: 0, compressedRead: 0, hits: 0 };

  constructor(
    private readonly archive: ExtractSource,
    private readonly dataOffset: number,
    private readonly entry: EntryFacts,
    readonly index: SeekIndex,
    private readonly slots: DecodeSlots,
    private readonly memory: MemoryBudget,
    private readonly policy: SeekableSourcePolicy,
    private readonly onRejected: (reason: string) => void,
  ) {
    this.sizeBytes = entry.uncompressedSize;
  }

  get segmentCount(): number {
    return this.index.starts.length;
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
    if (this.rejected) throw new DiskError('disk_seek_index_rejected');
    const end = Math.min(this.sizeBytes, offset + length);
    if (end === offset) return Buffer.alloc(0);
    const interval = this.index.intervalBytes;
    const out = Buffer.allocUnsafe(end - offset);
    let position = offset;
    while (position < end) {
      signal?.throwIfAborted();
      const k = Math.floor(position / interval);
      const start = k * interval;
      const data = await this.segment(k, signal);
      const take = Math.min(end, start + data.length) - position;
      data.copy(out, position - offset, position - start, position - start + take);
      position += take;
    }
    return out;
  }

  private segment(k: number, signal?: AbortSignal): Promise<Buffer> {
    const kept = this.kept.get(k);
    if (kept) {
      this.stats.hits += 1;
      this.kept.delete(k);
      this.kept.set(k, kept);
      return Promise.resolve(kept.data);
    }
    let pending = this.decoding.get(k);
    if (!pending) {
      pending = this.decode(k).then((data) => {
        this.keep(k, data);
        return data;
      });
      const settled = pending.finally(() => this.decoding.delete(k));
      settled.catch(() => undefined);
      this.decoding.set(k, pending);
    }
    return signal ? raceAbort(pending, signal) : pending;
  }

  private async decode(k: number): Promise<Buffer> {
    const { starts, intervalBytes } = this.index;
    const count = starts.length;
    const from = starts[k] as number;
    const final = k === count - 1;
    const to = final ? this.entry.compressedSize : (starts[k + 1] as number);
    const expected = final ? this.sizeBytes - k * intervalBytes : intervalBytes;
    const signal = this.lifetime.signal;
    const release = await this.slots.acquire(signal);
    try {
      const input = await this.archive.read(this.dataOffset + from, to - from, signal);
      if (input.length !== to - from) {
        throw new DiskError('disk_entry_integrity', 'The archive ended inside the entry');
      }
      this.stats.compressedRead += input.length;
      signal.throwIfAborted();
      const timeout = AbortSignal.timeout(this.policy.decodeTimeoutMs);
      const data = await raceAbort(
        decodeSegment(input, final, expected),
        AbortSignal.any([signal, timeout]),
      ).catch((error: unknown) => {
        if (timeout.aborted && !signal.aborted) throw new DiskError('disk_timeout');
        throw error;
      });
      if (!data) {
        this.reject(final ? 'final segment' : 'segment');
        throw new DiskError('disk_seek_index_rejected');
      }
      this.stats.decodes += 1;
      this.stats.decodedBytes += data.length;
      return data;
    } finally {
      release();
    }
  }

  private reject(reason: string): void {
    if (this.rejected) return;
    this.rejected = true;
    while (this.evictOne());
    this.onRejected(reason);
  }

  private keep(k: number, data: Buffer): void {
    if (this.closed || this.rejected || this.kept.has(k)) return;
    while (this.kept.size >= this.policy.segmentsPerSource && this.evictOne());
    let reservation = this.memory.tryReserve(data.length);
    while (!reservation && this.evictOne()) reservation = this.memory.tryReserve(data.length);
    if (!reservation) return;
    this.kept.set(k, { data, reservation });
  }

  private evictOne(): boolean {
    const oldest = this.kept.entries().next();
    if (oldest.done) return false;
    const [k, segment] = oldest.value;
    this.kept.delete(k);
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
  }
}
