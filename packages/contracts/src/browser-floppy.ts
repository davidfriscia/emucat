import { z } from 'zod';
import type { pcx86GeometrySchema } from './pcx86-construction.js';

export const browserFloppyCapacities = [160, 180, 320, 360, 720, 1200, 1440] as const;
export const browserFloppyCapacitySchema = z.literal(browserFloppyCapacities);
export type BrowserFloppyCapacity = z.infer<typeof browserFloppyCapacitySchema>;

export const browserFloppyShapes = {
  160: [40, 1, 8, 512],
  180: [40, 1, 9, 512],
  320: [40, 2, 8, 512],
  360: [40, 2, 9, 512],
  720: [80, 2, 9, 512],
  1200: [80, 2, 15, 512],
  1440: [80, 2, 18, 512],
} satisfies Record<BrowserFloppyCapacity, z.infer<typeof pcx86GeometrySchema>>;

export function browserFloppyCapacity(chs: readonly number[]) {
  return browserFloppyCapacities.find(
    (capacity) =>
      chs.length === 4 && browserFloppyShapes[capacity].every((value, axis) => value === chs[axis]),
  );
}
