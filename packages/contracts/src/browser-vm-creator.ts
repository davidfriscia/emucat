import { z } from 'zod';
import { hardwareQualificationSchema } from './browser-hardware-library.js';

export const pcx86MachineSchema = z.enum([
  'ibm-pc-5150-cga',
  'ibm-xt-5160-cga',
  'ibm-at-5170-rev3-cga',
]);
export type Pcx86Machine = z.infer<typeof pcx86MachineSchema>;
export const pcx86FirmwareRoleSchema = z.enum(['bios', 'font', 'basic', 'hdc']);
export type Pcx86FirmwareRole = z.infer<typeof pcx86FirmwareRoleSchema>;

export const hardwareSelectionSchema = z.strictObject({
  profileId: z.string().regex(/^profile-[0-9a-f]{20}$/),
  revision: z.number().int().min(1).max(0xffffffff),
  tupleId: z.string().regex(/^config-[0-9a-f]{20}$/),
});
export type HardwareSelection = z.infer<typeof hardwareSelectionSchema>;

const positiveInteger = z.number().int().positive();
export const browserCreatorDiskSchema = z.strictObject({
  id: z.string().regex(/^(xt|at|compaq)-type-[0-9]{1,2}$/),
  controller: z.enum(['XT', 'AT', 'COMPAQ']),
  driveType: z.number().int().nonnegative(),
  chs: z.tuple([positiveInteger, positiveInteger, positiveInteger, positiveInteger]),
  logicalBytes: positiveInteger,
});
export type BrowserCreatorDisk = z.infer<typeof browserCreatorDiskSchema>;

export const browserHardwareReasonSchema = z.enum([
  'revision_not_published',
  'inventoried',
  'unsupported',
  'machine_not_representable',
  'runtime_not_compatible',
  'firmware_binding_mismatch',
  'firmware_unavailable',
  'firmware_integrity_failed',
  'disk_template_unavailable',
]);
export type BrowserHardwareReason = z.infer<typeof browserHardwareReasonSchema>;

export const browserCreatorConfigurationSchema = hardwareSelectionSchema.extend({
  family: z.string(),
  profileTitle: z.string(),
  title: z.string(),
  cpu: positiveInteger.nullable(),
  cpuHz: positiveInteger.nullable(),
  conventionalBytes: z.number().int().nonnegative().nullable(),
  extendedBytes: z.number().int().nonnegative().nullable(),
  video: z.string().nullable(),
  qualification: hardwareQualificationSchema,
  reasons: browserHardwareReasonSchema.array(),
  floppyBays: z.array(
    z.strictObject({
      id: z.enum(['A', 'B']),
      capacityKiB: positiveInteger,
      mediaKiB: positiveInteger.array(),
    }),
  ),
  diskSlots: z.array(
    z.strictObject({
      id: z.literal('C'),
      controller: z.enum(['XT', 'AT', 'COMPAQ']),
      templates: browserCreatorDiskSchema.array(),
    }),
  ),
  firmware: z.array(z.strictObject({ role: pcx86FirmwareRoleSchema, label: z.string() })),
});
export type BrowserCreatorConfiguration = z.infer<typeof browserCreatorConfigurationSchema>;

export const browserCreatorConfigurationsSchema = z.strictObject({
  items: browserCreatorConfigurationSchema.array(),
  nextOffset: z.number().int().nonnegative().nullable(),
});

export const browserVmHardwareSchema = z.strictObject({
  configuration: browserCreatorConfigurationSchema,
  disk: browserCreatorDiskSchema.nullable(),
});
