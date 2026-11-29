import { crc32 } from 'node:zlib';

/**
 * The Embedded Seek Index, ESI v1 (decision 0065): the record an M4 agent writes in a seekable Deflate entry's central
 * directory extra field (ID 0x4345), which says where the entry's single raw Deflate stream can be decoded from
 * without a dictionary. The agent's `seek_index.rs` writes and validates the same format; the two are tested against
 * each other's bytes.
 *
 * | Offset | Size | Field |
 * |---|---|---|
 * | 0 | 4 | `"ESI"` and the version byte 0x01 |
 * | 4 | 1 | flags: bit 0 = restart points need no dictionary (must be set); no other bit is defined in v1 |
 * | 5 | 1 | `interval_log2`, 16 to 30 |
 * | 6 | 4 | `count` = max(0, ceil(usize / 2^interval_log2) − 1): restart point k (1…count) is at uncompressed k·2^n |
 * | 10 | 8 | the entry's compressed size |
 * | 18 | 4 | the entry's CRC-32 |
 * | 22 | … | `count` unsigned LEB128 deltas (minimal, at most 7 bytes, each ≥ 1): offset k = sum of the first k |
 * | end−4 | 4 | CRC-32 of the payload before it |
 *
 * The index is advisory metadata. It never decides an entry's size, method, CRC or identity: it must agree with the
 * central record, which stays authoritative. Its checksum shows only that the record is intact, not that the stream is
 * what it says; every segment read through it is checked on its own (`seekable-source.ts`). A record this reader
 * does not support, or rejects, means "read the entry as any other Deflate entry", never "the entry is unreadable".
 */

export const ESI_EXTRA_ID = 0x4345;
export const ESI_VERSION = 1;
const FLAG_DICTIONARY_FREE = 0x01;
const MIN_INTERVAL_LOG2 = 16;
const MAX_INTERVAL_LOG2 = 30;
const FIXED_BYTES = 26;
const MAX_VARINT_BYTES = 7;

/** Why an index is not used: another version or a feature this reader does not know, or a record that is wrong. */
export type SeekIndexProblem =
  { status: 'unsupported'; reason: string } | { status: 'invalid'; reason: string };

/** The ESI record found in a central extra field, before it is checked against anything. */
export interface SeekIndexRecord {
  /** The payload, copied out of the central directory; `null` when the field could not be used at all. */
  payload: Buffer | null;
  /** Set when the extra field itself rules the index out: two records, or a truncated field. */
  problem: string | null;
}

export interface SeekIndex {
  version: 1;
  intervalLog2: number;
  intervalBytes: number;
  /** Compressed offsets of segment starts: 0, then restart points 1…count. */
  starts: Float64Array;
  /** The record's payload size, as stored. */
  payloadBytes: number;
}

/**
 * The most compressed bytes one segment of `interval` uncompressed bytes may take. Incompressible input in stored blocks
 * costs 5 bytes per 65,535, and a flush or block switch a few more; this bound (0.1 % and 64 KiB) is generous enough
 * for any conforming encoder, and is what bounds the work of decoding one segment. The agent uses the same bound to
 * size an index before it writes one.
 */
export function maxCompressedSegmentBytes(interval: number): number {
  return interval + Math.floor(interval / 1024) + 65_536;
}

/** The ESI record of a central extra field (without ZIP64 records), or `null` when it has none. */
export function findSeekIndex(extra: Buffer): SeekIndexRecord | null {
  let found: Buffer | null = null;
  let count = 0;
  let at = 0;
  while (at + 4 <= extra.length) {
    const id = extra.readUInt16LE(at);
    const length = extra.readUInt16LE(at + 2);
    if (at + 4 + length > extra.length) {
      return count > 0 || id === ESI_EXTRA_ID
        ? { payload: null, problem: 'extra_truncated' }
        : null;
    }
    if (id === ESI_EXTRA_ID) {
      count += 1;
      found = Buffer.from(extra.subarray(at + 4, at + 4 + length));
    }
    at += 4 + length;
  }
  if (count === 0) return null;
  // Two records: which one is meant cannot be decided, so neither is used.
  if (count > 1) return { payload: null, problem: 'duplicate' };
  return { payload: found, problem: null };
}

export interface EntryFacts {
  compressedSize: number;
  uncompressedSize: number;
  crc32: number;
}

/**
 * Checks an ESI payload against the entry its central record describes, and returns where its segments start.
 * `maxIntervalBytes` is this server's own limit on one segment (a larger interval is valid v1, and unsupported here).
 */
export function parseSeekIndex(
  payload: Buffer,
  entry: EntryFacts,
  maxIntervalBytes: number,
): { index: SeekIndex } | { problem: SeekIndexProblem } {
  const invalid = (reason: string) => ({ problem: { status: 'invalid' as const, reason } });
  const unsupported = (reason: string) => ({ problem: { status: 'unsupported' as const, reason } });
  if (payload.length < 4 || payload.toString('latin1', 0, 3) !== 'ESI') return invalid('magic');
  if (payload[3] !== ESI_VERSION) return unsupported('version');
  if (payload.length < FIXED_BYTES) return invalid('truncated');
  const body = payload.subarray(0, payload.length - 4);
  if (crc32(body) >>> 0 !== payload.readUInt32LE(payload.length - 4)) return invalid('checksum');
  const flags = payload[4] as number;
  if ((flags & FLAG_DICTIONARY_FREE) === 0) return unsupported('dictionary');
  if ((flags & ~FLAG_DICTIONARY_FREE) !== 0) return unsupported('flags');
  const intervalLog2 = payload[5] as number;
  if (intervalLog2 < MIN_INTERVAL_LOG2 || intervalLog2 > MAX_INTERVAL_LOG2)
    return invalid('interval');
  const interval = 2 ** intervalLog2;
  if (interval > maxIntervalBytes) return unsupported('interval');
  const count = payload.readUInt32LE(6);
  const recordedSize = payload.readBigUInt64LE(10);
  const recordedCrc = payload.readUInt32LE(18);
  if (
    !Number.isSafeInteger(entry.compressedSize) ||
    !Number.isSafeInteger(entry.uncompressedSize) ||
    recordedSize !== BigInt(entry.compressedSize) ||
    recordedCrc !== entry.crc32 >>> 0
  ) {
    return invalid('entry');
  }
  const expected = Math.max(0, Math.ceil(entry.uncompressedSize / interval) - 1);
  if (count !== expected) return invalid('count');
  // A delta takes one byte at least: a count the payload cannot hold is refused before anything is allocated.
  if (count > body.length - 22) return invalid('truncated');
  const maxSegment = maxCompressedSegmentBytes(interval);
  const starts = new Float64Array(count + 1);
  let at = 22;
  let previous = 0;
  for (let k = 1; k <= count; k += 1) {
    let delta = 0;
    let scale = 1;
    let length = 0;
    for (;;) {
      if (at >= body.length) return invalid('truncated');
      const byte = body[at] as number;
      at += 1;
      length += 1;
      if (length > MAX_VARINT_BYTES) return invalid('varint');
      delta += (byte & 0x7f) * scale;
      scale *= 128;
      if ((byte & 0x80) === 0) {
        if (byte === 0 && length > 1) return invalid('varint');
        break;
      }
    }
    if (delta === 0) return invalid('order');
    if (delta > maxSegment) return invalid('segment');
    const offset = previous + delta;
    if (!Number.isSafeInteger(offset)) return invalid('overflow');
    if (offset >= entry.compressedSize) return invalid('bounds');
    starts[k] = offset;
    previous = offset;
  }
  if (at !== body.length) return invalid('trailing');
  if (entry.compressedSize - previous > maxSegment) return invalid('segment');
  if (count === 0 && entry.compressedSize > maxSegment) return invalid('segment');
  return {
    index: {
      version: 1,
      intervalLog2,
      intervalBytes: interval,
      starts,
      payloadBytes: payload.length,
    },
  };
}

/** Writes an ESI v1 payload: for tests, and for the fixtures a test builds. */
export function encodeSeekIndex(
  intervalLog2: number,
  compressedSize: number,
  crc: number,
  points: number[],
): Buffer {
  const bytes: number[] = [];
  let previous = 0;
  for (const point of points) {
    let delta = point - previous;
    previous = point;
    for (;;) {
      const byte = delta % 128;
      delta = Math.floor(delta / 128);
      if (delta === 0) {
        bytes.push(byte);
        break;
      }
      bytes.push(byte | 0x80);
    }
  }
  const head = Buffer.alloc(22);
  head.write('ESI', 0, 'latin1');
  head[3] = ESI_VERSION;
  head[4] = FLAG_DICTIONARY_FREE;
  head[5] = intervalLog2;
  head.writeUInt32LE(points.length, 6);
  head.writeBigUInt64LE(BigInt(compressedSize), 10);
  head.writeUInt32LE(crc >>> 0, 18);
  const body = Buffer.concat([head, Buffer.from(bytes)]);
  const check = Buffer.alloc(4);
  check.writeUInt32LE(crc32(body) >>> 0, 0);
  return Buffer.concat([body, check]);
}
