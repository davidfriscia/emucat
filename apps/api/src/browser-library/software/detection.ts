import type { BrowserSoftwareGeometry, BrowserSoftwareRecord } from '@emucat/contracts';

type ImageMetadata = Extract<BrowserSoftwareRecord, { kind: 'image' }>['metadata'];

export interface SoftwareDetection {
  format: ImageMetadata['format'];
  mediaKind: ImageMetadata['mediaKind'];
  geometry: BrowserSoftwareGeometry | null;
  diagnostic:
    'conventional' | 'bpb' | 'ambiguous' | 'inconsistent' | 'unsupported' | 'unrecognized';
}

export const SOFTWARE_PROBE_BYTES = 34 * 1024;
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

/** Identifies bytes without granting permission to mount them or claiming filesystem validity. */
export function detectSoftware(filename: string, bytes: Buffer, size: number): SoftwareDetection {
  const unmountable = { geometry: null, diagnostic: 'unsupported' } as const;
  if (bytes.subarray(0, 4).toString('ascii') === 'IMD ')
    return { ...unmountable, format: 'imd', mediaKind: 'floppy' };
  if (bytes.length >= 12 && /^(TD|td)$/.test(bytes.subarray(0, 2).toString('ascii')))
    return { ...unmountable, format: 'td0', mediaKind: 'floppy' };
  if (bytes.subarray(32_769, 32_774).toString('ascii') === 'CD001') {
    return {
      ...unmountable,
      format: 'iso',
      mediaKind: 'optical',
      diagnostic: size % 2048 === 0 ? 'unsupported' : 'inconsistent',
    };
  }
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
