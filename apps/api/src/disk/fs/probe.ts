import type { FilesystemSummary } from '@emucat/contracts';
import type { ByteSource, ReadContext } from '../io.js';

/**
 * Which filesystem a partition holds, from its own bytes: an NTFS or exFAT boot sector, a FAT BIOS parameter block,
 * an ISO 9660 / High Sierra / UDF volume descriptor, an ext superblock. Only the first sectors are read; the
 * filesystem itself is opened, and checked in full, when it is first browsed.
 */

const isPowerOfTwo = (value: number) => value > 0 && (value & (value - 1)) === 0;

export interface FatGeometry {
  bytesPerSector: number;
  sectorsPerCluster: number;
  reservedSectors: number;
  fats: number;
  rootEntries: number;
  totalSectors: number;
  sectorsPerFat: number;
  /** Where the data region starts, in sectors. */
  firstDataSector: number;
  clusters: number;
  type: 'fat12' | 'fat16' | 'fat32';
  rootCluster: number;
  /** FAT32: which FAT is in use when mirroring is off, else 0. */
  activeFat: number;
  media: number;
}

/** The BPB of a FAT boot sector, when it is one; `null` for anything else. Microsoft's FAT specification, §3. */
export function fatGeometry(boot: Buffer): FatGeometry | null {
  if (boot.length < 512) return null;
  // A jump to the boot code comes first. DOS 1.x floppies have no BPB; they are not recognized.
  if (boot[0] !== 0xeb && boot[0] !== 0xe9) return null;
  const bytesPerSector = boot.readUInt16LE(11);
  const sectorsPerCluster = boot[13]!;
  const reservedSectors = boot.readUInt16LE(14);
  const fats = boot[16]!;
  const rootEntries = boot.readUInt16LE(17);
  const total16 = boot.readUInt16LE(19);
  const media = boot[21]!;
  const fat16 = boot.readUInt16LE(22);
  const total32 = boot.readUInt32LE(32);
  if (![512, 1024, 2048, 4096].includes(bytesPerSector)) return null;
  if (!isPowerOfTwo(sectorsPerCluster) || sectorsPerCluster > 128) return null;
  if (reservedSectors < 1 || fats < 1 || fats > 4) return null;
  if (media !== 0xf0 && media < 0xf8) return null;
  const sectorsPerFat = fat16 !== 0 ? fat16 : boot.readUInt32LE(36);
  const totalSectors = total16 !== 0 ? total16 : total32;
  if (sectorsPerFat === 0 || totalSectors === 0) return null;
  const rootSectors = Math.ceil((rootEntries * 32) / bytesPerSector);
  const firstDataSector = reservedSectors + fats * sectorsPerFat + rootSectors;
  if (firstDataSector >= totalSectors) return null;
  const clusters = Math.floor((totalSectors - firstDataSector) / sectorsPerCluster);
  const type = clusters < 4085 ? 'fat12' : clusters < 65525 ? 'fat16' : 'fat32';
  if (type === 'fat32' && (fat16 !== 0 || rootEntries !== 0)) return null;
  if (type !== 'fat32' && rootEntries === 0) return null;
  const extFlags = type === 'fat32' ? boot.readUInt16LE(40) : 0;
  return {
    bytesPerSector,
    sectorsPerCluster,
    reservedSectors,
    fats,
    rootEntries,
    totalSectors,
    sectorsPerFat,
    firstDataSector,
    clusters,
    type,
    rootCluster: type === 'fat32' ? boot.readUInt32LE(44) : 0,
    activeFat: (extFlags & 0x80) !== 0 ? extFlags & 0x0f : 0,
    media,
  };
}

/** Whether a first sector is a filesystem's boot sector, as on a superfloppy, rather than a partition table. */
export function looksLikeBootSector(sector: Buffer): boolean {
  const oem = sector.toString('latin1', 3, 11);
  if (oem === 'NTFS    ' || oem === 'EXFAT   ') return true;
  return fatGeometry(sector) !== null;
}

const summary = (
  type: FilesystemSummary['type'],
  status: FilesystemSummary['status'],
  reason: string | null = null,
): FilesystemSummary => ({ type, status, reason, label: null, facts: [] });

export async function probeFilesystem(
  volume: ByteSource,
  context: ReadContext,
): Promise<FilesystemSummary> {
  if (volume.sizeBytes < 512) return summary('unknown', 'unknown', 'filesystem_unsupported');
  const head = await volume.read(0, Math.min(volume.sizeBytes, 2048), context);
  const oem = head.toString('latin1', 3, 11);
  if (oem === 'NTFS    ') return summary('ntfs', 'supported');
  if (oem === 'EXFAT   ') return summary('exfat', 'unsupported', 'filesystem_unsupported');
  const fat = fatGeometry(head);
  if (fat) return summary(fat.type, 'supported');
  if (volume.sizeBytes >= 16 * 2048 + 2048) {
    const descriptor = await volume.read(16 * 2048, 2048, context);
    if (descriptor.toString('latin1', 1, 6) === 'CD001') return summary('iso9660', 'supported');
    if (descriptor.toString('latin1', 9, 14) === 'CDROM')
      return summary('high-sierra', 'supported');
    if (descriptor.toString('latin1', 1, 6) === 'BEA01') {
      return summary('udf', 'unsupported', 'filesystem_unsupported');
    }
  }
  if (head.length >= 1084 + 2 && head.readUInt16LE(1080) === 0xef53) {
    return summary('ext', 'unsupported', 'filesystem_unsupported');
  }
  return summary('unknown', 'unknown', 'filesystem_unsupported');
}
