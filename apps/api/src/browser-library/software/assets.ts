import { createHash } from 'node:crypto';
import type { BrowserSoftwareGeometry } from '@emucat/contracts';

export function digest(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

export function legacyFloppyCapacity(geometry: BrowserSoftwareGeometry | null): 360 | 1200 | null {
  if (!geometry || geometry.heads !== 2 || geometry.bytesPerSector !== 512) return null;
  if (geometry.cylinders === 40 && geometry.sectorsPerTrack === 9) return 360;
  if (geometry.cylinders === 80 && geometry.sectorsPerTrack === 15) return 1200;
  return null;
}

export function validGeometry(geometry: BrowserSoftwareGeometry | null, size: number): boolean {
  return (
    geometry !== null &&
    geometry.cylinders * geometry.heads * geometry.sectorsPerTrack * geometry.bytesPerSector ===
      size
  );
}
