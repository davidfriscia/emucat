import { crc32 } from 'node:zlib';
import type { ExtractSource } from '../src/archives/extract.js';
import { findSeekIndex, type EntryFacts } from '../src/disk/deflate/esi.js';

/** Helpers of the seekable Deflate tests (decision 0065): synthetic data and records only. */

export const KiB = 1024;
export const MiB = 1024 * KiB;

/** Deterministic data that compresses like a disk: noise, text and zeros. */
export function diskLike(size: number, seed = 1): Buffer {
  const out = Buffer.alloc(size);
  let x = seed >>> 0 || 1;
  const next = () => {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    return x >>> 0;
  };
  let at = 0;
  while (at < size) {
    const kind = next() % 3;
    const length = Math.min(size - at, 256 + (next() % (32 * KiB)));
    if (kind === 0) for (let i = 0; i + 4 <= length; i += 4) out.writeUInt32LE(next(), at + i);
    else if (kind === 1) out.fill(`SECTOR ${at} `, at, at + length, 'latin1');
    at += length;
  }
  return out;
}

export class MemoryArchive implements ExtractSource {
  reads = 0;
  bytesRead = 0;
  constructor(readonly data: Buffer) {}
  get sizeBytes() {
    return this.data.length;
  }
  async read(offset: number, length: number, signal?: AbortSignal): Promise<Buffer> {
    signal?.throwIfAborted();
    this.reads += 1;
    this.bytesRead += length;
    return Buffer.from(this.data.subarray(offset, Math.min(this.data.length, offset + length)));
  }
}

export const factsOf = (data: Buffer, body: Buffer): EntryFacts => ({
  compressedSize: body.length,
  uncompressedSize: data.length,
  crc32: crc32(data),
});

/** The payload inside a central extra field built by `seekableDeflate`. */
export const payloadOf = (extra: Buffer) => findSeekIndex(extra)?.payload as Buffer;

/** Rewrites a payload's body and fixes its checksum, as a damaged-but-consistent record would be. */
export function resealed(payload: Buffer, edit: (body: Buffer) => Buffer): Buffer {
  const body = edit(Buffer.from(payload.subarray(0, payload.length - 4)));
  const check = Buffer.alloc(4);
  check.writeUInt32LE(crc32(body) >>> 0, 0);
  return Buffer.concat([body, check]);
}
