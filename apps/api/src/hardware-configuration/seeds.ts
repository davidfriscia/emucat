import { z } from 'zod';
import {
  hardwareSystemPreset,
  firmwareSelection,
  pcx86NormalizedFirmwareUse,
  pcx86GeneratedComponentSchema,
  pcx86Sha256,
} from '@emucat/contracts';

export const seedFirmwareSchema = firmwareSelection.extend({
  use: pcx86NormalizedFirmwareUse,
  sourcePath: z.string(),
  label: z.string().optional(),
});

export const seedSchema = hardwareSystemPreset.omit({ intent: true }).extend({
  family: z.string(),
  components: pcx86GeneratedComponentSchema.array(),
  firmware: seedFirmwareSchema.array(),
  sourceHardware: z.literal(true).optional(),
});
export const seedsSchema = z.strictObject({
  revision: z.literal(1),
  sourceRevision: z.string().regex(/^[a-f0-9]{40}$/),
  profileSha256: pcx86Sha256,
  seeds: seedSchema.array().min(1).max(64),
});
export type HardwareSeed = z.infer<typeof seedSchema>;

export const expansionSchema = seedsSchema.extend({
  aliases: seedSchema
    .omit({ components: true, firmware: true })
    .extend({ baseRecipe: z.string(), biosSourcePath: z.string() })
    .array(),
  firmwareAlternatives: z.record(
    z.string(),
    seedFirmwareSchema.extend({ videoMemoryBytes: z.literal(256 * 1024).optional() }).array(),
  ),
});
