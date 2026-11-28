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
 * Microsoft VHD (Virtual Hard Disk Image Format Specification 1.0): fixed and dynamic disks. Differencing disks need
 * their parent and are refused. The 512-byte footer at the end of the file names the type; a dynamic disk has a
 * header that points at its block allocation table, whose entries are the sector of each block's sector bitmap, the
 * block's data following it. Unallocated blocks, and sectors whose bitmap bit is clear, read as zeros.
 */

const FOOTER = 512;
const UNALLOCATED = 0xffffffff;

export function isVhdFooter(footer: Buffer): boolean {
  return footer.length >= FOOTER && footer.toString('latin1', 0, 8) === 'conectix';
}

function checksum(bytes: Buffer, field: number): number {
  let sum = 0;
  for (let index = 0; index < bytes.length; index += 1) {
    if (index >= field && index < field + 4) continue;
    sum = (sum + bytes[index]!) >>> 0;
  }
  return ~sum >>> 0;
}

const DISK_TYPES: Record<number, string> = { 2: 'fixed', 3: 'dynamic', 4: 'differencing' };

export async function openVhd(file: ByteSource, context: OpenContext): Promise<VirtualDisk> {
  const { policy } = context;
  if (file.sizeBytes < FOOTER) throw new DiskError('disk_malformed', 'Shorter than a VHD footer');
  const footer = await file.read(file.sizeBytes - FOOTER, FOOTER, context);
  if (!isVhdFooter(footer)) throw new DiskError('disk_malformed', 'No VHD footer');
  const warnings: string[] = [];
  if (checksum(footer, 64) !== footer.readUInt32BE(64)) {
    warnings.push('The VHD footer’s checksum does not match.');
  }
  const version = footer.readUInt32BE(12);
  if (version >>> 16 !== 1)
    throw new DiskError('disk_format_unsupported', 'An unknown VHD version');
  const virtualSize = u64(footer, 48, false, 'disk_malformed');
  const type = footer.readUInt32BE(60);
  if (virtualSize > policy.maxCapacityBytes) {
    throw new DiskError('disk_resource_limit', 'A disk larger than the capacity limit');
  }
  if (virtualSize % 512 !== 0)
    throw new DiskError('disk_malformed', 'A size that is not whole sectors');
  const creator = footer
    .toString('latin1', 28, 32)
    .replace(/[^\x20-\x7e]/gu, '')
    .trim();
  const facts = [
    { label: 'Format', value: `VHD ${version >>> 16}.${version & 0xffff}` },
    { label: 'Disk type', value: DISK_TYPES[type] ?? `unknown (${type})` },
    { label: 'Virtual size', value: formatSize(virtualSize) },
    ...(creator ? [{ label: 'Creator application', value: creator }] : []),
  ];

  if (type === 4) {
    throw new DiskError('disk_feature_unsupported', 'A differencing VHD needs its parent');
  }
  if (type === 2) {
    if (virtualSize > file.sizeBytes - FOOTER) {
      throw new DiskError('disk_malformed', 'A fixed VHD shorter than its size');
    }
    return {
      format: 'vhd',
      label: 'VHD, fixed',
      facts,
      warnings,
      sizeBytes: virtualSize,
      read(offset, length, readContext) {
        checkRange(virtualSize, offset, length, 'disk_malformed');
        return file.read(offset, length, readContext);
      },
      close: () => undefined,
    };
  }
  if (type !== 3) throw new DiskError('disk_malformed', 'An unknown VHD disk type');

  const headerOffset = u64(footer, 16, false, 'disk_malformed');
  checkRange(file.sizeBytes, headerOffset, 1024, 'disk_malformed');
  const header = await file.read(headerOffset, 1024, context);
  if (header.toString('latin1', 0, 8) !== 'cxsparse') {
    throw new DiskError('disk_malformed', 'No dynamic disk header');
  }
  if (checksum(header, 36) !== header.readUInt32BE(36)) {
    warnings.push('The VHD dynamic header’s checksum does not match.');
  }
  const tableOffset = u64(header, 16, false, 'disk_malformed');
  const entries = header.readUInt32BE(28);
  const blockBytes = header.readUInt32BE(32);
  if (!isPowerOfTwo(blockBytes) || blockBytes < 4096 || blockBytes > 256 * 1024 * 1024) {
    throw new DiskError('disk_malformed', 'An invalid block size');
  }
  const needed = Math.ceil(virtualSize / blockBytes);
  if (entries < needed) throw new DiskError('disk_malformed', 'A table shorter than the disk');
  if (needed > policy.maxTableEntries) {
    throw new DiskError('disk_resource_limit', 'An allocation table beyond the limit');
  }
  checkRange(file.sizeBytes, tableOffset, needed * 4, 'disk_malformed');
  const held = new Held();
  held.add(context.metadata.reserve(needed * 4));
  let table: Uint32Array;
  try {
    table = await readTable32(file, tableOffset, needed, false, context);
  } catch (error) {
    held.release();
    throw error;
  }
  const sectorsPerBlock = blockBytes / 512;
  const bitmapBytes = Math.ceil(sectorsPerBlock / 8 / 512) * 512;
  const dataEnd = file.sizeBytes - FOOTER;
  let allocated = 0;
  for (const entry of table) if (entry !== UNALLOCATED) allocated += 1;
  facts.push(
    { label: 'Block size', value: formatSize(blockBytes) },
    { label: 'Blocks allocated', value: `${allocated} of ${needed}` },
  );

  async function block(index: number, within: number, length: number, readContext: ReadContext) {
    const entry = table[index]!;
    if (entry === UNALLOCATED) return zeros(length);
    const bitmapStart = entry * 512;
    const dataStart = bitmapStart + bitmapBytes;
    if (bitmapStart + bitmapBytes > dataEnd) {
      throw new DiskError('disk_malformed', 'A block outside the image');
    }
    const firstSector = Math.floor(within / 512);
    const lastSector = Math.floor((within + length - 1) / 512);
    const bitmap = await file.read(
      bitmapStart + Math.floor(firstSector / 8),
      Math.floor(lastSector / 8) - Math.floor(firstSector / 8) + 1,
      readContext,
    );
    const base = Math.floor(firstSector / 8) * 8;
    const present = (sector: number) =>
      (bitmap[(sector - base) >> 3]! & (0x80 >> ((sector - base) & 7))) !== 0;
    const out: Buffer[] = [];
    let position = within;
    const end = within + length;
    while (position < end) {
      const sector = Math.floor(position / 512);
      const state = present(sector);
      let runEnd = Math.min(end, (sector + 1) * 512);
      while (runEnd < end && present(Math.floor(runEnd / 512)) === state) {
        runEnd = Math.min(end, runEnd + 512);
      }
      const take = runEnd - position;
      if (state) {
        checkRange(dataEnd, dataStart + position, take, 'disk_malformed');
        out.push(await file.read(dataStart + position, take, readContext));
      } else {
        out.push(zeros(take));
      }
      position = runEnd;
    }
    return out.length === 1 ? out[0]! : Buffer.concat(out, length);
  }

  return {
    format: 'vhd',
    label: 'VHD, dynamic',
    facts,
    warnings,
    sizeBytes: virtualSize,
    read(offset, length, readContext) {
      checkRange(virtualSize, offset, length, 'disk_malformed');
      return readByBlocks(offset, length, blockBytes, (index, within, take) =>
        block(index, within, take, readContext),
      );
    },
    close: () => held.release(),
  };
}
