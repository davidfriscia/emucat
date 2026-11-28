import { crc32 } from 'node:zlib';
import type { DiskFact, PartitionScheme } from '@emucat/contracts';
import { DiskError } from './errors.js';
import { u64, type ByteSource, type ReadContext } from './io.js';
import { looksLikeBootSector } from './fs/probe.js';
import type { DiskPolicy } from './policy.js';

/**
 * How a disk is divided (decision 0062): an optical volume (ISO 9660 or High Sierra at sector 16), a superfloppy
 * (a filesystem from sector 0, as on a floppy), an MBR with its chain of extended boot records, or a GPT, whose
 * header and entry array must match their CRC-32 (the backup at the disk's end is used when the primary does not).
 *
 * Partitions are only ever read inside the disk: one that starts outside it is left out, one that runs past its end is
 * cut at the end, each with a warning. An EBR chain is followed for at most `maxEbrSteps` records and never twice
 * through the same one.
 */

export const SECTOR = 512;

export interface PartitionInfo {
  id: string;
  number: number;
  kind: 'whole' | 'primary' | 'logical' | 'gpt';
  typeLabel: string;
  name: string | null;
  bootable: boolean | null;
  startSector: number;
  sectorCount: number;
  startBytes: number;
  sizeBytes: number;
  warnings: string[];
}

export interface PartitionLayout {
  scheme: PartitionScheme;
  facts: DiskFact[];
  partitions: PartitionInfo[];
  warnings: string[];
}

const MBR_TYPES: Record<number, string> = {
  0x01: 'FAT12',
  0x04: 'FAT16 (< 32 MiB)',
  0x05: 'Extended',
  0x06: 'FAT16',
  0x07: 'NTFS / exFAT / HPFS',
  0x0b: 'FAT32 (CHS)',
  0x0c: 'FAT32 (LBA)',
  0x0e: 'FAT16 (LBA)',
  0x0f: 'Extended (LBA)',
  0x11: 'Hidden FAT12',
  0x14: 'Hidden FAT16 (< 32 MiB)',
  0x16: 'Hidden FAT16',
  0x17: 'Hidden NTFS / exFAT',
  0x1b: 'Hidden FAT32',
  0x1c: 'Hidden FAT32 (LBA)',
  0x1e: 'Hidden FAT16 (LBA)',
  0x27: 'Windows recovery',
  0x82: 'Linux swap',
  0x83: 'Linux',
  0x85: 'Linux extended',
  0x8e: 'Linux LVM',
  0xa5: 'FreeBSD',
  0xa6: 'OpenBSD',
  0xa9: 'NetBSD',
  0xee: 'GPT protective',
  0xef: 'EFI system',
  0xfd: 'Linux RAID',
};

const GPT_TYPES: Record<string, string> = {
  'C12A7328-F81F-11D2-BA4B-00A0C93EC93B': 'EFI system',
  'E3C9E316-0B5C-4DB8-817D-F92DF00215AE': 'Microsoft reserved',
  'EBD0A0A2-B9E5-4433-87C0-68B6B72699C7': 'Microsoft basic data',
  'DE94BBA4-06D1-4D40-A16A-BFD50179D6AC': 'Windows recovery',
  '5808C8AA-7E8F-42E0-85D2-E1E90434CFB3': 'Microsoft LDM metadata',
  '0FC63DAF-8483-4772-8E79-3D69D8477DE4': 'Linux filesystem',
  '0657FD6D-A4AB-43C4-84E5-0933C84B4F4F': 'Linux swap',
  'E6D6D379-F507-44C2-A23C-238F2A3DF928': 'Linux LVM',
  '21686148-6449-6E6F-744E-656564454649': 'BIOS boot',
  '48465300-0000-11AA-AA11-00306543ECAC': 'Apple HFS+',
};

const isExtended = (type: number) => type === 0x05 || type === 0x0f || type === 0x85;
const hex2 = (value: number) => value.toString(16).padStart(2, '0').toUpperCase();
const mbrLabel = (type: number) => `0x${hex2(type)} ${MBR_TYPES[type] ?? 'Unknown'}`;

export function guid(bytes: Buffer, offset: number): string {
  const b = bytes.subarray(offset, offset + 16);
  const h = (from: number, to: number) => b.subarray(from, to).toString('hex');
  const le = (from: number, to: number) =>
    Buffer.from(b.subarray(from, to)).reverse().toString('hex');
  return `${le(0, 4)}-${le(4, 6)}-${le(6, 8)}-${h(8, 10)}-${h(10, 16)}`.toUpperCase();
}

/** A partition inside the disk, cut at its end; `null` when it starts outside it. */
function placed(
  diskSectors: number,
  start: number,
  count: number,
  base: Omit<
    PartitionInfo,
    'startSector' | 'sectorCount' | 'startBytes' | 'sizeBytes' | 'warnings'
  >,
  warnings: string[],
): PartitionInfo | null {
  if (count === 0) return null;
  if (start >= diskSectors) {
    warnings.push(`Partition ${base.number} starts past the end of the disk and is left out.`);
    return null;
  }
  const own: string[] = [];
  let sectors = count;
  if (start + count > diskSectors) {
    sectors = diskSectors - start;
    own.push('The partition runs past the end of the disk; only what is inside the disk is read.');
  }
  return {
    ...base,
    startSector: start,
    sectorCount: sectors,
    startBytes: start * SECTOR,
    sizeBytes: sectors * SECTOR,
    warnings: own,
  };
}

async function readSector(disk: ByteSource, sector: number, context: ReadContext): Promise<Buffer> {
  return disk.read(sector * SECTOR, SECTOR, context);
}

export function isOpticalDescriptor(sector16: Buffer): boolean {
  return (
    sector16.toString('latin1', 1, 6) === 'CD001' ||
    sector16.toString('latin1', 9, 14) === 'CDROM' ||
    sector16.toString('latin1', 1, 6) === 'BEA01'
  );
}

export async function readPartitions(
  disk: ByteSource,
  context: ReadContext,
  policy: DiskPolicy,
): Promise<PartitionLayout> {
  const diskSectors = Math.floor(disk.sizeBytes / SECTOR);
  const whole = (
    scheme: PartitionScheme,
    typeLabel: string,
    facts: DiskFact[],
  ): PartitionLayout => ({
    scheme,
    facts,
    partitions: [
      {
        id: 'whole',
        number: 0,
        kind: 'whole',
        typeLabel,
        name: null,
        bootable: null,
        startSector: 0,
        sectorCount: diskSectors,
        startBytes: 0,
        sizeBytes: disk.sizeBytes,
        warnings: [],
      },
    ],
    warnings: [],
  });

  if (disk.sizeBytes >= 16 * 2048 + 2048) {
    const descriptor = await disk.read(16 * 2048, 2048, context);
    if (isOpticalDescriptor(descriptor)) {
      return whole('optical', 'Optical volume', [{ label: 'Layout', value: 'Optical disc image' }]);
    }
  }
  if (diskSectors === 0) throw new DiskError('disk_not_recognized', 'An empty disk');
  const mbr = await readSector(disk, 0, context);
  if (looksLikeBootSector(mbr)) {
    return whole('superfloppy', 'Whole disk', [
      { label: 'Layout', value: 'No partition table (a filesystem from the first sector)' },
    ]);
  }
  if (mbr[510] !== 0x55 || mbr[511] !== 0xaa) {
    return { scheme: 'none', facts: [], partitions: [], warnings: [] };
  }
  const entries = [0, 1, 2, 3].map((index) => {
    const at = 446 + index * 16;
    return {
      index,
      status: mbr[at]!,
      type: mbr[at + 4]!,
      start: mbr.readUInt32LE(at + 8),
      count: mbr.readUInt32LE(at + 12),
    };
  });
  if (entries.some((entry) => entry.status !== 0 && entry.status !== 0x80)) {
    // Not a partition table: a boot record whose bytes happen to end with the signature.
    return { scheme: 'none', facts: [], partitions: [], warnings: [] };
  }
  if (entries.some((entry) => entry.type === 0xee)) {
    return readGpt(disk, diskSectors, context, policy);
  }

  const warnings: string[] = [];
  const partitions: PartitionInfo[] = [];
  const signature = mbr.readUInt32LE(440);
  for (const entry of entries) {
    if (entry.type === 0 || isExtended(entry.type)) continue;
    const partition = placed(
      diskSectors,
      entry.start,
      entry.count,
      {
        id: `p${entry.index + 1}`,
        number: entry.index + 1,
        kind: 'primary',
        typeLabel: mbrLabel(entry.type),
        name: null,
        bootable: entry.status === 0x80,
      },
      warnings,
    );
    if (partition) partitions.push(partition);
  }
  const extended = entries.filter((entry) => isExtended(entry.type) && entry.count > 0);
  if (extended.length > 1)
    warnings.push('The MBR has more than one extended partition; only the first is read.');
  const first = extended[0];
  if (first) {
    await readEbrChain(
      disk,
      diskSectors,
      first.start,
      first.count,
      context,
      policy,
      partitions,
      warnings,
    );
  }
  partitions.sort((a, b) => a.number - b.number);
  if (partitions.length > policy.maxPartitions) {
    throw new DiskError('disk_resource_limit', 'More partitions than the limit');
  }
  return {
    scheme: 'mbr',
    facts: [
      { label: 'Partition table', value: 'MBR' },
      ...(signature
        ? [{ label: 'Disk signature', value: signature.toString(16).padStart(8, '0') }]
        : []),
    ],
    partitions,
    warnings,
  };
}

async function readEbrChain(
  disk: ByteSource,
  diskSectors: number,
  extendedStart: number,
  extendedCount: number,
  context: ReadContext,
  policy: DiskPolicy,
  partitions: PartitionInfo[],
  warnings: string[],
): Promise<void> {
  const seen = new Set<number>();
  let current = extendedStart;
  let number = 5;
  for (let step = 0; ; step += 1) {
    if (step >= policy.maxEbrSteps) {
      warnings.push(
        'The chain of logical partitions is longer than the server follows; the rest is left out.',
      );
      return;
    }
    if (seen.has(current)) {
      warnings.push('The chain of logical partitions loops; it is followed only once.');
      return;
    }
    seen.add(current);
    if (current >= diskSectors) {
      warnings.push('A logical partition’s boot record is outside the disk; the rest is left out.');
      return;
    }
    const ebr = await readSector(disk, current, context);
    if (ebr[510] !== 0x55 || ebr[511] !== 0xaa) {
      warnings.push('A logical partition’s boot record is damaged; the rest is left out.');
      return;
    }
    const type = ebr[446 + 4]!;
    const relative = ebr.readUInt32LE(446 + 8);
    const count = ebr.readUInt32LE(446 + 12);
    if (type !== 0 && count > 0) {
      const start = current + relative;
      if (start + count > extendedStart + extendedCount) {
        warnings.push(`Logical partition ${number} runs outside its extended partition.`);
      }
      const partition = placed(
        diskSectors,
        start,
        count,
        {
          id: `p${number}`,
          number,
          kind: 'logical',
          typeLabel: mbrLabel(type),
          name: null,
          bootable: ebr[446] === 0x80,
        },
        warnings,
      );
      if (partition) partitions.push(partition);
      number += 1;
      if (partitions.length > policy.maxPartitions) {
        throw new DiskError('disk_resource_limit', 'More partitions than the limit');
      }
    }
    const nextType = ebr[462 + 4]!;
    const nextRelative = ebr.readUInt32LE(462 + 8);
    if (!isExtended(nextType) || nextRelative === 0) return;
    current = extendedStart + nextRelative;
  }
}

interface GptHeader {
  entriesLba: number;
  count: number;
  entrySize: number;
  entriesCrc: number;
  diskGuid: string;
  firstUsable: number;
  lastUsable: number;
}

function parseGptHeader(sector: Buffer, expectedLba: number): GptHeader | null {
  if (sector.toString('latin1', 0, 8) !== 'EFI PART') return null;
  const size = sector.readUInt32LE(12);
  if (size < 92 || size > SECTOR) return null;
  const copy = Buffer.from(sector.subarray(0, size));
  copy.writeUInt32LE(0, 16);
  if (crc32(copy) >>> 0 !== sector.readUInt32LE(16)) return null;
  try {
    if (u64(sector, 24, true, 'partition_table_malformed') !== expectedLba) return null;
    return {
      firstUsable: u64(sector, 40, true, 'partition_table_malformed'),
      lastUsable: u64(sector, 48, true, 'partition_table_malformed'),
      diskGuid: guid(sector, 56),
      entriesLba: u64(sector, 72, true, 'partition_table_malformed'),
      count: sector.readUInt32LE(80),
      entrySize: sector.readUInt32LE(84),
      entriesCrc: sector.readUInt32LE(88),
    };
  } catch {
    return null;
  }
}

async function gptEntries(
  disk: ByteSource,
  diskSectors: number,
  header: GptHeader,
  context: ReadContext,
): Promise<Buffer | null> {
  const { count, entrySize } = header;
  if (entrySize < 128 || entrySize > 4096 || entrySize % 8 !== 0) return null;
  const bytes = count * entrySize;
  if (count === 0 || bytes > 1024 * 1024) return null;
  if (header.entriesLba + Math.ceil(bytes / SECTOR) > diskSectors) return null;
  const array = await disk.read(header.entriesLba * SECTOR, bytes, context);
  return crc32(array) >>> 0 === header.entriesCrc ? array : null;
}

async function readGpt(
  disk: ByteSource,
  diskSectors: number,
  context: ReadContext,
  policy: DiskPolicy,
): Promise<PartitionLayout> {
  const warnings: string[] = [];
  let header = parseGptHeader(await readSector(disk, 1, context), 1);
  let array = header ? await gptEntries(disk, diskSectors, header, context) : null;
  if (!array) {
    const backupLba = diskSectors - 1;
    header = parseGptHeader(await readSector(disk, backupLba, context), backupLba);
    array = header ? await gptEntries(disk, diskSectors, header, context) : null;
    if (!array || !header) {
      throw new DiskError('partition_table_malformed', 'Neither GPT header is valid');
    }
    warnings.push('The primary GPT is damaged; the backup at the end of the disk is used.');
  }
  const partitions: PartitionInfo[] = [];
  for (let index = 0; index < header!.count; index += 1) {
    const at = index * header!.entrySize;
    const entry = array.subarray(at, at + header!.entrySize);
    if (entry.subarray(0, 16).every((byte) => byte === 0)) continue;
    const typeGuid = guid(entry, 0);
    const first = u64(entry, 32, true, 'partition_table_malformed');
    const last = u64(entry, 40, true, 'partition_table_malformed');
    if (last < first) {
      warnings.push(`GPT entry ${index + 1} ends before it starts and is left out.`);
      continue;
    }
    const name = entry.subarray(56, 128).toString('utf16le').replace(/\0.*$/su, '');
    const partition = placed(
      diskSectors,
      first,
      last - first + 1,
      {
        id: `p${index + 1}`,
        number: index + 1,
        kind: 'gpt',
        typeLabel: GPT_TYPES[typeGuid] ?? typeGuid,
        name: name || null,
        bootable: null,
      },
      warnings,
    );
    if (partition) partitions.push(partition);
    if (partitions.length > policy.maxPartitions) {
      throw new DiskError('disk_resource_limit', 'More partitions than the limit');
    }
  }
  return {
    scheme: 'gpt',
    facts: [
      { label: 'Partition table', value: 'GPT' },
      { label: 'Disk GUID', value: header!.diskGuid },
      { label: 'Entries', value: `${partitions.length} used of ${header!.count}` },
    ],
    partitions,
    warnings,
  };
}
