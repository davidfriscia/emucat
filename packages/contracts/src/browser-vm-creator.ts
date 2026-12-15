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
  'firmware_verification_busy',
  'disk_template_unavailable',
  'construction_definition_invalid',
  'construction_definition_unavailable',
  'construction_runtime_unavailable',
  'construction_retired',
  'crosswalk_unresolved',
  'missing_capability',
  'unsupported_parameter_combination',
  'unsupported_media_geometry',
  'resource_budget_exceeded',
  'qualification_pending',
]);
export type BrowserHardwareReason = z.infer<typeof browserHardwareReasonSchema>;

export const browserCreatorConfigurationSchema = hardwareSelectionSchema.extend({
  family: z.string(),
  familyTitle: z.string().optional(),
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
      id: z.enum(['A', 'B', 'C', 'D']),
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
  bridgeProtocol: z.literal(3).optional(),
  construction: z
    .strictObject({
      definitionDigest: z.string().regex(/^[0-9a-f]{64}$/),
      busAddressBits: z.union([z.literal(20), z.literal(24), z.literal(32)]),
      chipset: z.string().min(1).max(16),
      keyboard: z.string().min(1).max(16),
      diskController: z.enum(['XT', 'AT']).nullable(),
      diskTable: z.enum(['XT', 'AT', 'COMPAQ']).nullable(),
      peripherals: z.array(z.enum(['serial', 'parallel', 'mouse'])).max(48),
      firmwareUses: z.array(z.string().min(1).max(24)).max(16),
      deskProStorageGroup: z
        .string()
        .regex(/^[0-9a-f]{64}$/)
        .optional(),
      biosRevision: z.string().min(1).max(24).optional(),
      memoryBytes: positiveInteger.optional(),
    })
    .optional(),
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
