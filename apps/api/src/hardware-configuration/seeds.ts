import { z } from 'zod';
import {
  hardwareSystemPreset,
  firmwareSelection,
  pcx86NormalizedFirmwareUse,
  pcx86GeneratedComponentSchema,
  pcx86Sha256,
} from '@emucat/contracts';

export const seedSchema = hardwareSystemPreset.omit({ intent: true }).extend({
  family: z.string(),
  components: pcx86GeneratedComponentSchema.array(),
  firmware: firmwareSelection
    .extend({
      use: pcx86NormalizedFirmwareUse,
      sourcePath: z.string(),
    })
    .array(),
});
export const seedsSchema = z.strictObject({
  revision: z.literal(1),
  sourceRevision: z.string().regex(/^[a-f0-9]{40}$/),
  profileSha256: pcx86Sha256,
  seeds: seedSchema.array().min(1).max(64),
});
export type HardwareSeed = z.infer<typeof seedSchema>;
