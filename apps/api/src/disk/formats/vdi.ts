import { DiskError } from '../errors.js';
import { checkRange, u64, zeros, type ByteSource, type ReadContext } from '../io.js';
import {
  Held,
  formatSize,
  isPowerOfTwo,
  readByBlocks,
  readTable32,
  type OpenContext,
  type VirtualDisk,
} from './types.js';

/**
 * VirtualBox VDI, header version 1.1: normal (dynamic) and fixed images. Undo and differencing images need their
 * parent and are refused. The block map gives, for each block of the disk, its index among the blocks stored in the
 * file, or that it is unallocated or all zeros (both read as zeros).
 */

const SIGNATURE = 0xbeda107f;
const FREE = 0xffffffff;
const ZERO = 0xfffffffe;
const TYPES: Record<number, string> = { 1: 'dynamic', 2: 'fixed', 3: 'undo', 4: 'differencing' };

export function isVdi(head: Buffer): boolean {
  return head.length >= 0x48 && head.readUInt32LE(0x40) === SIGNATURE;
}

const isZeroUuid = (bytes: Buffer) => bytes.every((byte) => byte === 0);

export async function openVdi(file: ByteSource, context: OpenContext): Promise<VirtualDisk> {
  const { policy } = context;
  if (file.sizeBytes < 0x200) throw new DiskError('disk_malformed', 'Shorter than a VDI header');
  const header = await file.read(0, 0x200, context);
  if (!isVdi(header)) throw new DiskError('disk_malformed', 'No VDI signature');
  const minor = header.readUInt16LE(0x44);
  const major = header.readUInt16LE(0x46);
  if (major !== 1 || minor !== 1) {
    throw new DiskError('disk_format_unsupported', 'A VDI header version other than 1.1');
  }
  const type = header.readUInt32LE(0x4c);
  if (type === 3 || type === 4) {
    throw new DiskError('disk_feature_unsupported', 'A VDI image that needs its parent');
  }
  if (type !== 1 && type !== 2) throw new DiskError('disk_malformed', 'An unknown VDI image type');
  if (!isZeroUuid(header.subarray(0x1a8, 0x1b8))) {
    throw new DiskError('disk_feature_unsupported', 'A VDI image linked to a parent');
  }
  const mapOffset = header.readUInt32LE(0x154);
  const dataOffset = header.readUInt32LE(0x158);
  const virtualSize = u64(header, 0x170, true, 'disk_malformed');
  const blockBytes = header.readUInt32LE(0x178);
  const blockExtra = header.readUInt32LE(0x17c);
  const blocks = header.readUInt32LE(0x180);
  const allocatedBlocks = header.readUInt32LE(0x184);
  if (virtualSize > policy.maxCapacityBytes) {
    throw new DiskError('disk_resource_limit', 'A disk larger than the capacity limit');
  }
  if (!isPowerOfTwo(blockBytes) || blockBytes < 4096 || blockBytes > 256 * 1024 * 1024) {
    throw new DiskError('disk_malformed', 'An invalid block size');
  }
  if (blockExtra > 1024 * 1024) throw new DiskError('disk_malformed', 'Invalid block extra data');
  if (blocks * blockBytes < virtualSize) {
    throw new DiskError('disk_malformed', 'A block map shorter than the disk');
  }
  if (blocks > policy.maxTableEntries) {
    throw new DiskError('disk_resource_limit', 'A block map beyond the limit');
  }
  checkRange(file.sizeBytes, mapOffset, blocks * 4, 'disk_malformed');
  const held = new Held();
  held.add(context.metadata.reserve(blocks * 4));
  let map: Uint32Array;
  try {
    map = await readTable32(file, mapOffset, blocks, true, context);
  } catch (error) {
    held.release();
    throw error;
  }
  const stride = blockBytes + blockExtra;
  const description = header
    .toString('latin1', 0, 64)
    .replace(/\0.*$/su, '')
    .replace(/[^\x20-\x7e]/gu, '')
    .trim();

  function piece(index: number, within: number, length: number, readContext: ReadContext) {
    const entry = map[index]!;
    if (entry === FREE || entry === ZERO) return Promise.resolve(zeros(length));
    const start = dataOffset + entry * stride + blockExtra + within;
    checkRange(file.sizeBytes, start, length, 'disk_malformed');
    return file.read(start, length, readContext);
  }

  return {
    format: 'vdi',
    label: `VDI 1.1, ${TYPES[type]}`,
    facts: [
      { label: 'Format', value: 'VirtualBox VDI 1.1' },
      { label: 'Image type', value: TYPES[type]! },
      { label: 'Virtual size', value: formatSize(virtualSize) },
      { label: 'Block size', value: formatSize(blockBytes) },
      { label: 'Blocks allocated', value: `${allocatedBlocks} of ${blocks}` },
      ...(description ? [{ label: 'Header text', value: description }] : []),
    ],
    warnings: [],
    sizeBytes: virtualSize,
    read(offset, length, readContext) {
      checkRange(virtualSize, offset, length, 'disk_malformed');
      return readByBlocks(offset, length, blockBytes, (index, within, take) =>
        piece(index, within, take, readContext),
      );
    },
    close: () => held.release(),
  };
}
