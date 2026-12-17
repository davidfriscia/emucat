import type { BrowserSoftwareGeometry, BrowserSoftwareRecord } from '@emucat/contracts';

type ImageMetadata = Extract<BrowserSoftwareRecord, { kind: 'image' }>['metadata'];

export interface SoftwareDetection {
  format: ImageMetadata['format'];
  mediaKind: ImageMetadata['mediaKind'];
  geometry: BrowserSoftwareGeometry | null;
  diagnostic:
    | 'conventional'
    | 'bpb'
    | 'iso9660'
    | 'ambiguous'
    | 'inconsistent'
    | 'unsupported'
    | 'unrecognized';
}

// Keep persisted diagnostics readable by the pre-optical application on rollback.
export function storedDetectionDiagnostic(
  diagnostic: SoftwareDetection['diagnostic'],
): Exclude<SoftwareDetection['diagnostic'], 'iso9660'> {
  return diagnostic === 'iso9660' ? 'conventional' : diagnostic;
}

const opticalSectorBytes = 2048;
const firstVolumeDescriptor = 16;
const maxVolumeDescriptors = 64;
export const SOFTWARE_PROBE_BYTES =
  (firstVolumeDescriptor + maxVolumeDescriptors) * opticalSectorBytes;
const conventional = new Map<number, [number, number, number]>([
  [160, [40, 1, 8]],
  [180, [40, 1, 9]],
  [320, [40, 2, 8]],
  [360, [40, 2, 9]],
  [720, [80, 2, 9]],
  [1200, [80, 2, 15]],
  [1440, [80, 2, 18]],
  [1680, [80, 2, 21]],
  [2880, [80, 2, 36]],
]);

function bpb(bytes: Buffer, size: number): SoftwareDetection | null {
  if (bytes.length < 36 || !(bytes[0] === 0xe9 || (bytes[0] === 0xeb && bytes[2] === 0x90))) {
    return null;
  }
  const bytesPerSector = bytes.readUInt16LE(11);
  const heads = bytes.readUInt16LE(26);
  const sectorsPerTrack = bytes.readUInt16LE(24);
  const shortTotal = bytes.readUInt16LE(19);
  const longTotal = bytes.readUInt32LE(32);
  const total = shortTotal || longTotal;
  // A boot jump alone is not evidence of a BPB, especially on early DOS boot disks.
  if (!(bytesPerSector || heads || sectorsPerTrack || shortTotal)) return null;
  const uncertain = {
    format: 'raw',
    mediaKind: 'floppy',
    geometry: null,
    diagnostic: 'inconsistent',
  } as const;
  if (
    !(
      bytesPerSector === 128 ||
      bytesPerSector === 256 ||
      bytesPerSector === 512 ||
      bytesPerSector === 1024 ||
      bytesPerSector === 2048 ||
      bytesPerSector === 4096
    ) ||
    !heads ||
    heads > 256 ||
    !sectorsPerTrack ||
    sectorsPerTrack > 256 ||
    bytes.readUInt16LE(14) === 0 ||
    bytes[21]! < 0xf0 ||
    !total
  ) {
    // Arbitrary boot code may occupy these offsets. Only treat a partial BPB as evidence
    // if it carries one of the supported sector sizes.
    return [128, 256, 512, 1024, 2048, 4096].includes(bytesPerSector) ? uncertain : null;
  }
  const cylinders = total / (heads * sectorsPerTrack);
  if (total * bytesPerSector !== size || !Number.isInteger(cylinders) || cylinders > 4096)
    return uncertain;
  return {
    ...uncertain,
    geometry: { cylinders, heads, sectorsPerTrack, bytesPerSector },
    diagnostic: 'bpb',
  };
}

function iso9660(bytes: Buffer, size: number): SoftwareDetection | null {
  const first = firstVolumeDescriptor * opticalSectorBytes;
  const signature = (offset: number) =>
    bytes.toString('latin1', offset + 1, offset + 6) === 'CD001';
  if (!signature(first)) return null;

  const image = { format: 'iso', mediaKind: 'optical', geometry: null } as const;
  const invalid = { ...image, diagnostic: 'inconsistent' } as const;
  if (!Number.isSafeInteger(size) || size % opticalSectorBytes !== 0) return invalid;

  let volumeBlocks = 0;
  const end = Math.min(bytes.length, size, SOFTWARE_PROBE_BYTES);
  for (let offset = first; offset + opticalSectorBytes <= end; offset += opticalSectorBytes) {
    if (!signature(offset) || bytes[offset + 6] !== 1) return invalid;
    const type = bytes[offset];
    if (type === 255) {
      return volumeBlocks && offset < volumeBlocks * opticalSectorBytes
        ? { ...image, diagnostic: 'iso9660' }
        : invalid;
    }
    if (type !== 0 && type !== 1 && type !== 2 && type !== 3) return invalid;
    if (type !== 1) continue;

    const blocks = bytes.readUInt32LE(offset + 80);
    const root = offset + 156;
    const rootBlock = bytes.readUInt32LE(root + 2);
    const rootLength = bytes.readUInt32LE(root + 10);
    if (
      volumeBlocks ||
      blocks !== bytes.readUInt32BE(offset + 84) ||
      blocks * opticalSectorBytes > size ||
      bytes.readUInt16LE(offset + 128) !== opticalSectorBytes ||
      bytes.readUInt16BE(offset + 130) !== opticalSectorBytes ||
      bytes[root] !== 34 ||
      bytes[root + 1] !== 0 ||
      bytes[root + 32] !== 1 ||
      bytes[root + 33] !== 0 ||
      !(bytes[root + 25]! & 2) ||
      rootBlock !== bytes.readUInt32BE(root + 6) ||
      rootLength !== bytes.readUInt32BE(root + 14) ||
      rootBlock <= offset / opticalSectorBytes ||
      rootLength === 0 ||
      rootBlock + Math.ceil(rootLength / opticalSectorBytes) > blocks
    )
      return invalid;
    volumeBlocks = blocks;
  }
  return { ...image, diagnostic: 'unsupported' };
}

/** Identifies bytes without granting permission to mount them or claiming filesystem validity. */
export function detectSoftware(filename: string, bytes: Buffer, size: number): SoftwareDetection {
  const unmountable = { geometry: null, diagnostic: 'unsupported' } as const;
  if (bytes.subarray(0, 4).toString('ascii') === 'IMD ')
    return { ...unmountable, format: 'imd', mediaKind: 'floppy' };
  if (bytes.length >= 12 && /^(TD|td)$/.test(bytes.subarray(0, 2).toString('ascii')))
    return { ...unmountable, format: 'td0', mediaKind: 'floppy' };
  const optical = iso9660(bytes, size);
  if (optical) return optical;
  if (/\.iso$/i.test(filename))
    return { ...unmountable, format: 'other', mediaKind: 'optical', diagnostic: 'unrecognized' };
  const rawName = /\.(?:img|ima|dsk|flp|raw|bin)$/i.test(filename);
  if (size <= 4 * 1024 * 1024) {
    const geometry = bpb(bytes, size);
    if (geometry && (rawName || geometry.diagnostic === 'bpb')) return geometry;
  }
  if (rawName) {
    const shape = conventional.get(size / 1024);
    return {
      format: 'raw',
      mediaKind: 'floppy',
      geometry: shape
        ? { cylinders: shape[0], heads: shape[1], sectorsPerTrack: shape[2], bytesPerSector: 512 }
        : null,
      diagnostic: shape ? 'conventional' : 'ambiguous',
    };
  }
  return { ...unmountable, format: 'other', mediaKind: 'other', diagnostic: 'unrecognized' };
}
