import { promisify } from 'node:util';
import { inflateRaw } from 'node:zlib';
import { DiskError } from '../errors.js';
import {
  checkRange,
  u64,
  zeros,
  type ByteSource,
  type ReadContext,
  type Reservation,
} from '../io.js';
import { Held, formatSize, readByBlocks, type OpenContext, type VirtualDisk } from './types.js';

/**
 * QEMU's QCOW2, versions 2 and 3 (docs/interop/qcow2.txt), the subset a standalone image uses: zlib-compressed and
 * all-zero clusters, any cluster size from 512 bytes to 2 MiB, internal snapshots present but not browsed (the active
 * L1 table is the current disk). Refused: a backing file (it needs its parent), encryption, an external data file,
 * extended L2 entries, compression other than zlib, and an image marked corrupt. Unallocated clusters read as zeros,
 * since there is no backing file to read them from.
 */

const inflate = promisify(inflateRaw);
const MAGIC = 0x514649fb;
const OFFSET_MASK = 0x00fffffffffffe00n;
const COMPRESSED = 1n << 62n;
const ZERO = 1n;
const KNOWN_INCOMPATIBLE = 0x1fn;

export function isQcow2(head: Buffer): boolean {
  return head.length >= 4 && head.readUInt32BE(0) === MAGIC;
}

class Lru<V> {
  private readonly items = new Map<number, V>();

  constructor(private readonly max: number) {}

  get(key: number): V | undefined {
    const value = this.items.get(key);
    if (value !== undefined) {
      this.items.delete(key);
      this.items.set(key, value);
    }
    return value;
  }

  /** Returns what was evicted. */
  set(key: number, value: V): V[] {
    this.items.set(key, value);
    const evicted: V[] = [];
    while (this.items.size > this.max) {
      const oldest = this.items.entries().next().value!;
      this.items.delete(oldest[0]);
      evicted.push(oldest[1]);
    }
    return evicted;
  }

  values(): IterableIterator<V> {
    return this.items.values();
  }

  clear(): void {
    this.items.clear();
  }
}

export async function openQcow2(file: ByteSource, context: OpenContext): Promise<VirtualDisk> {
  const { policy } = context;
  if (file.sizeBytes < 72) throw new DiskError('disk_malformed', 'Shorter than a QCOW2 header');
  const head = await file.read(0, Math.min(file.sizeBytes, 112), context);
  if (!isQcow2(head)) throw new DiskError('disk_malformed', 'No QCOW2 magic');
  const version = head.readUInt32BE(4);
  if (version !== 2 && version !== 3) {
    throw new DiskError('disk_format_unsupported', 'An unknown QCOW2 version');
  }
  const backingOffset = u64(head, 8, false, 'disk_malformed');
  const clusterBits = head.readUInt32BE(20);
  const virtualSize = u64(head, 24, false, 'disk_malformed');
  const cryptMethod = head.readUInt32BE(32);
  const l1Size = head.readUInt32BE(36);
  const l1Offset = u64(head, 40, false, 'disk_malformed');
  const snapshots = head.readUInt32BE(60);
  const warnings: string[] = [];
  let compressionType = 0;
  if (version === 3) {
    if (head.length < 104) throw new DiskError('disk_malformed', 'A short QCOW2 v3 header');
    const incompatible = head.readBigUInt64BE(72);
    const headerLength = head.readUInt32BE(100);
    if (headerLength < 104) throw new DiskError('disk_malformed', 'A short QCOW2 v3 header');
    if (headerLength > 104) compressionType = head[104] ?? 0;
    if ((incompatible & ~KNOWN_INCOMPATIBLE) !== 0n) {
      throw new DiskError('disk_feature_unsupported', 'An unknown incompatible QCOW2 feature');
    }
    if ((incompatible & 2n) !== 0n) {
      throw new DiskError('disk_feature_unsupported', 'The image is marked corrupt');
    }
    if ((incompatible & 4n) !== 0n) {
      throw new DiskError('disk_feature_unsupported', 'An external data file');
    }
    if ((incompatible & 8n) !== 0n && compressionType !== 0) {
      throw new DiskError('disk_feature_unsupported', 'A compression other than zlib');
    }
    if ((incompatible & 16n) !== 0n) {
      throw new DiskError('disk_feature_unsupported', 'Extended L2 entries');
    }
    if ((incompatible & 1n) !== 0n) {
      warnings.push('The image is marked dirty: it was not closed cleanly. It is read as it is.');
    }
  }
  if (backingOffset !== 0) throw new DiskError('disk_feature_unsupported', 'A backing file');
  if (cryptMethod !== 0) throw new DiskError('disk_feature_unsupported', 'Encryption');
  if (clusterBits < 9 || clusterBits > 21) {
    throw new DiskError('disk_malformed', 'An invalid cluster size');
  }
  if (virtualSize > policy.maxCapacityBytes) {
    throw new DiskError('disk_resource_limit', 'A disk larger than the capacity limit');
  }
  const clusterBytes = 2 ** clusterBits;
  const l2Entries = clusterBytes / 8;
  const l2Span = clusterBytes * l2Entries;
  const needed = Math.ceil(virtualSize / l2Span);
  if (l1Size < needed) throw new DiskError('disk_malformed', 'An L1 table shorter than the disk');
  if (needed > policy.maxTableEntries) {
    throw new DiskError('disk_resource_limit', 'An L1 table beyond the limit');
  }
  if (l1Offset % clusterBytes !== 0) throw new DiskError('disk_malformed', 'A misaligned L1 table');
  checkRange(file.sizeBytes, l1Offset, needed * 8, 'disk_malformed');

  const held = new Held();
  held.add(context.metadata.reserve(needed * 8));
  const l1 = new BigUint64Array(needed);
  try {
    for (let done = 0; done < needed * 8; done += 1024 * 1024) {
      const length = Math.min(1024 * 1024, needed * 8 - done);
      const bytes = await file.read(l1Offset + done, length, context);
      for (let index = 0; index < length; index += 8) {
        l1[(done + index) / 8] = bytes.readBigUInt64BE(index);
      }
    }
  } catch (error) {
    held.release();
    throw error;
  }

  // Each cached table is counted against the open disk's metadata budget while it is kept.
  const l2Cache = new Lru<{ table: Buffer; reservation: Reservation }>(
    Math.max(1, Math.floor(policy.qcow2L2CacheBytes / clusterBytes)),
  );
  // Inflated clusters, few and small: a large cluster is inflated again when read again.
  const clusters = new Lru<Buffer>(clusterBytes <= 64 * 1024 ? 4 : 0);
  const compressedSectorBits = clusterBits - 8;
  const compressedShift = 62n - BigInt(compressedSectorBits);
  const compressedOffsetMask = (1n << compressedShift) - 1n;
  const compressedSectorMask = (1n << BigInt(compressedSectorBits)) - 1n;
  let closed = false;

  const asOffset = (value: bigint) => {
    if (value > BigInt(Number.MAX_SAFE_INTEGER))
      throw new DiskError('disk_malformed', 'An offset too large');
    return Number(value);
  };

  async function l2Table(index: number, readContext: ReadContext): Promise<Buffer | null> {
    const entry = l1[index]!;
    const offset = asOffset(entry & OFFSET_MASK);
    if (offset === 0) return null;
    if (offset % clusterBytes !== 0) throw new DiskError('disk_malformed', 'A misaligned L2 table');
    const cached = l2Cache.get(offset);
    if (cached) return cached.table;
    checkRange(file.sizeBytes, offset, clusterBytes, 'disk_malformed');
    const table = await file.read(offset, clusterBytes, readContext);
    if (!closed) {
      const reservation = context.metadata.tryReserve(clusterBytes);
      if (reservation) {
        for (const evicted of l2Cache.set(offset, { table, reservation }))
          evicted.reservation.release();
      }
    }
    return table;
  }

  async function compressedCluster(entry: bigint, readContext: ReadContext): Promise<Buffer> {
    const offset = asOffset(entry & compressedOffsetMask);
    const cached = clusters.get(offset);
    if (cached) return cached;
    const sectors = Number((entry >> compressedShift) & compressedSectorMask) + 1;
    const length = Math.min(sectors * 512 - (offset % 512), file.sizeBytes - offset);
    if (length <= 0)
      throw new DiskError('disk_malformed', 'A compressed cluster outside the image');
    checkRange(file.sizeBytes, offset, length, 'disk_malformed');
    const input = await file.read(offset, length, readContext);
    let output: Buffer;
    try {
      output = await inflate(input, {
        maxOutputLength: clusterBytes,
        finishFlush: 2 /* Z_SYNC_FLUSH */,
      });
    } catch {
      throw new DiskError('disk_malformed', 'A compressed cluster that does not inflate');
    }
    if (output.length !== clusterBytes) {
      throw new DiskError('disk_malformed', 'A compressed cluster of the wrong size');
    }
    clusters.set(offset, output);
    return output;
  }

  async function cluster(
    index: number,
    within: number,
    length: number,
    readContext: ReadContext,
  ): Promise<Buffer> {
    const table = await l2Table(Math.floor(index / l2Entries), readContext);
    if (!table) return zeros(length);
    const entry = table.readBigUInt64BE((index % l2Entries) * 8);
    if ((entry & COMPRESSED) !== 0n) {
      const data = await compressedCluster(entry, readContext);
      return Buffer.from(data.subarray(within, within + length));
    }
    if (version === 3 && (entry & ZERO) !== 0n) return zeros(length);
    const offset = asOffset(entry & OFFSET_MASK);
    if (offset === 0) return zeros(length);
    if (offset % clusterBytes !== 0) throw new DiskError('disk_malformed', 'A misaligned cluster');
    checkRange(file.sizeBytes, offset + within, length, 'disk_malformed');
    return file.read(offset + within, length, readContext);
  }

  return {
    format: 'qcow2',
    label: `QCOW2 v${version}`,
    facts: [
      { label: 'Format', value: `QCOW2 version ${version}` },
      { label: 'Virtual size', value: formatSize(virtualSize) },
      { label: 'Cluster size', value: formatSize(clusterBytes) },
      { label: 'Internal snapshots', value: String(snapshots) },
    ],
    warnings,
    sizeBytes: virtualSize,
    read(offset, length, readContext) {
      checkRange(virtualSize, offset, length, 'disk_malformed');
      return readByBlocks(offset, length, clusterBytes, (index, within, take) =>
        cluster(index, within, take, readContext),
      );
    },
    close() {
      closed = true;
      for (const { reservation } of l2Cache.values()) reservation.release();
      l2Cache.clear();
      clusters.clear();
      held.release();
    },
  };
}
