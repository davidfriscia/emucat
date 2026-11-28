import { DiskError, type MalformedCode } from './errors.js';

/**
 * Random access as the disk decoders see it (decision 0062). Every layer (the image file inside the archive, the
 * virtual disk a format describes, a partition, a filesystem's file) is a `ByteSource` whose reads are exact: they
 * return exactly what was asked for or throw. A read outside a source is never shortened, clamped or wrapped; it is the
 * layer's own malformed error, since only a damaged or hostile structure asks for one.
 *
 * Every read carries its operation's context: the signal that ends it (the browser went away, the deadline passed,
 * the disk was closed) and the budget it draws on, so that no structure, however it is crafted, can make one request
 * read without end.
 */

export interface ReadContext {
  readonly signal: AbortSignal;
  readonly budget: ReadBudget;
}

export interface ByteSource {
  readonly sizeBytes: number;
  read(offset: number, length: number, context: ReadContext): Promise<Buffer>;
}

/** Throws unless `[offset, offset + length)` lies inside `size`, with the layer's own code. */
export function checkRange(
  size: number,
  offset: number,
  length: number,
  code: MalformedCode,
): void {
  if (
    !Number.isSafeInteger(offset) ||
    !Number.isSafeInteger(length) ||
    offset < 0 ||
    length < 0 ||
    offset + length > size
  ) {
    throw new DiskError(code, 'A read outside its source');
  }
}

export function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw signal.reason ?? new Error('Cancelled');
}

/** Waits for `promise`, or stops waiting (not the work itself) as soon as `signal` aborts. */
export function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason ?? new Error('Cancelled'));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason ?? new Error('Cancelled'));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

/**
 * What one operation may read of an image: bytes and reads, where a read is one cache block or one direct read of at
 * most a block. Cache hits count as well as misses, so that the limit does not depend on what happened to be cached.
 */
export class ReadBudget {
  private bytes = 0;
  private reads = 0;

  constructor(
    readonly maxBytes: number,
    readonly maxReads: number,
    private readonly blockBytes: number,
  ) {}

  get usedBytes(): number {
    return this.bytes;
  }

  get usedReads(): number {
    return this.reads;
  }

  charge(length: number): void {
    this.bytes += length;
    this.reads += Math.max(1, Math.ceil(length / this.blockBytes));
    if (this.bytes > this.maxBytes || this.reads > this.maxReads) {
      throw new DiskError('disk_read_budget_exceeded', 'The operation read more than it may');
    }
  }
}

/**
 * A process-wide budget of bytes held in memory by Disk Image Explorer: cache blocks, inflated small images, NTFS
 * workers. A reservation that does not fit is refused, never waited for and never allowed to overrun.
 */
export class MemoryBudget {
  private used = 0;

  constructor(readonly limitBytes: number) {}

  get usedBytes(): number {
    return this.used;
  }

  tryReserve(bytes: number): Reservation | null {
    if (!Number.isSafeInteger(bytes) || bytes < 0 || this.used + bytes > this.limitBytes)
      return null;
    this.used += bytes;
    let released = false;
    return {
      bytes,
      release: () => {
        if (released) return;
        released = true;
        this.used -= bytes;
      },
    };
  }

  reserve(bytes: number): Reservation {
    const reservation = this.tryReserve(bytes);
    if (!reservation) {
      throw new DiskError('disk_resource_limit', 'A memory reservation did not fit its budget');
    }
    return reservation;
  }
}

export interface Reservation {
  readonly bytes: number;
  /** Idempotent. */
  release(): void;
}

/** A read of the image file's own bytes: shorter only at its end, like the repository's reader. */
export interface RawReader {
  readonly sizeBytes: number;
  read(offset: number, length: number, signal?: AbortSignal): Promise<Buffer>;
}

/** Part of another source, such as a partition of a disk. */
export class SliceSource implements ByteSource {
  constructor(
    private readonly parent: ByteSource,
    private readonly start: number,
    readonly sizeBytes: number,
    private readonly code: MalformedCode,
  ) {
    checkRange(parent.sizeBytes, start, sizeBytes, code);
  }

  read(offset: number, length: number, context: ReadContext): Promise<Buffer> {
    checkRange(this.sizeBytes, offset, length, this.code);
    return this.parent.read(this.start + offset, length, context);
  }
}

/** Reads of at least this many blocks go straight to the image, so that file data does not push metadata out. */
const DIRECT_BLOCKS = 4;

export interface CacheStats {
  blocks: number;
  bytes: number;
  hits: number;
  misses: number;
}

/**
 * The image file, read through a bounded cache of aligned blocks. Requests for a block that is already being read
 * wait for that read rather than starting another. Each block is counted against the session's own limit and the
 * process-wide memory budget; when either is full the least recently used blocks of this cache go first, and when
 * nothing of its own is left to evict a block is used for its request and not kept.
 */
export class CachedSource implements ByteSource {
  private readonly blocks = new Map<number, { data: Buffer; reservation: Reservation }>();
  private readonly inflight = new Map<number, Promise<Buffer>>();
  private held = 0;
  private hitCount = 0;
  private missCount = 0;
  private closed = false;

  constructor(
    private readonly raw: RawReader,
    private readonly memory: MemoryBudget,
    private readonly blockBytes: number,
    private readonly maxBytes: number,
  ) {}

  get sizeBytes(): number {
    return this.raw.sizeBytes;
  }

  stats(): CacheStats {
    return {
      blocks: this.blocks.size,
      bytes: this.held,
      hits: this.hitCount,
      misses: this.missCount,
    };
  }

  async read(offset: number, length: number, context: ReadContext): Promise<Buffer> {
    checkRange(this.sizeBytes, offset, length, 'disk_malformed');
    throwIfAborted(context.signal);
    context.budget.charge(length);
    if (length === 0) return Buffer.alloc(0);
    if (length >= DIRECT_BLOCKS * this.blockBytes || this.maxBytes === 0) {
      const data = await this.raw.read(offset, length, context.signal);
      throwIfAborted(context.signal);
      if (data.length !== length) throw new DiskError('disk_malformed', 'The image ended early');
      return data;
    }
    const first = Math.floor(offset / this.blockBytes);
    const last = Math.floor((offset + length - 1) / this.blockBytes);
    if (first === last) {
      const block = await this.block(first, context.signal);
      const from = offset - first * this.blockBytes;
      return Buffer.from(block.subarray(from, from + length));
    }
    const out = Buffer.allocUnsafe(length);
    for (let index = first; index <= last; index += 1) {
      const block = await this.block(index, context.signal);
      const blockStart = index * this.blockBytes;
      const from = Math.max(offset, blockStart);
      const to = Math.min(offset + length, blockStart + block.length);
      block.copy(out, from - offset, from - blockStart, to - blockStart);
    }
    return out;
  }

  private async block(index: number, signal: AbortSignal): Promise<Buffer> {
    const cached = this.blocks.get(index);
    if (cached) {
      this.hitCount += 1;
      this.blocks.delete(index);
      this.blocks.set(index, cached);
      return cached.data;
    }
    let pending = this.inflight.get(index);
    if (!pending) {
      this.missCount += 1;
      const start = index * this.blockBytes;
      const length = Math.min(this.blockBytes, this.sizeBytes - start);
      // The read itself is not tied to one request, since others may come to wait for it; a request that gives up
      // only stops waiting. Closing the disk closes its connection, which ends any read still running.
      pending = this.raw.read(start, length).then((data) => {
        if (data.length !== length) throw new DiskError('disk_malformed', 'The image ended early');
        this.keep(index, data);
        return data;
      });
      const settled = pending.finally(() => this.inflight.delete(index));
      settled.catch(() => undefined);
      this.inflight.set(index, pending);
    }
    return raceAbort(pending, signal);
  }

  private keep(index: number, data: Buffer): void {
    if (this.closed || this.blocks.has(index)) return;
    while (this.held + data.length > this.maxBytes && this.evictOne());
    let reservation = this.memory.tryReserve(data.length);
    while (!reservation && this.evictOne()) reservation = this.memory.tryReserve(data.length);
    if (!reservation || this.held + data.length > this.maxBytes) {
      reservation?.release();
      return;
    }
    this.blocks.set(index, { data, reservation });
    this.held += data.length;
  }

  private evictOne(): boolean {
    const oldest = this.blocks.entries().next();
    if (oldest.done) return false;
    const [index, block] = oldest.value;
    this.blocks.delete(index);
    block.reservation.release();
    this.held -= block.data.length;
    return true;
  }

  /** Releases every block. Reads still running finish without keeping anything. */
  close(): void {
    this.closed = true;
    while (this.evictOne());
  }
}

/** Reads a big-endian or little-endian 64-bit integer that must be a safe integer, else the layer's malformed error. */
export function u64(
  buffer: Buffer,
  offset: number,
  littleEndian: boolean,
  code: MalformedCode,
): number {
  const value = littleEndian ? buffer.readBigUInt64LE(offset) : buffer.readBigUInt64BE(offset);
  if (value > BigInt(Number.MAX_SAFE_INTEGER))
    throw new DiskError(code, 'A 64-bit value too large');
  return Number(value);
}

/** Zero-filled bytes of a sparse region, never larger than one read may be. */
export function zeros(length: number): Buffer {
  return Buffer.alloc(length);
}
