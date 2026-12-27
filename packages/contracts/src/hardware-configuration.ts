import { z } from 'zod';
import { nvramCapabilitySchema } from './browser-nvram.js';
import {
  firmwareAssetId,
  firmwareMetadata,
  firmwareSha256,
  firmwareStoredFormat,
} from './firmware-library.js';
import {
  canonicalPcx86Json,
  PCX86_CONSTRUCTION_SCHEMA,
  pcx86GeneratedCapabilitySchema,
  pcx86ConstructionSchema,
  PCX86_DEFINITION_MAX_BYTES,
  pcx86FloppyDriveCapacity,
  pcx86GeneratedComponentSchema,
  pcx86KeyboardModels,
  pcx86NormalizedFirmwareUse,
  pcx86Sha256,
} from './pcx86-construction.js';
import { validatePcx86Graph } from './pcx86-construction-validation.js';
import { vmNameSchema } from './vm-name.js';
import { browserVmIdentitySchema, vmDescriptionSchema, vmDisplayNameSchema } from './catalog.js';

export const hardwareRecipeId = z.string().regex(/^[a-z][a-z0-9-]{0,47}$/);
export const hardwareSlotId = z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,47}$/);
export const hardwareRevision = z.number().int().min(1).max(0x7fff_ffff);
export const hardwareQualification = z.enum([
  'validated',
  'experimental-untested',
  'tested-locally',
  'inventory-only',
  'unsupported',
]);
export const firmwareSelection = z.strictObject({
  assetId: firmwareAssetId,
  originalSha256: firmwareSha256,
  format: firmwareStoredFormat.exclude(['archival']),
});
const firmwareChoice = firmwareSelection.extend({ use: hardwareSlotId });
export const hardwareDisplay = z.enum(['mda', 'cga', 'ega', 'vga', 'vdu', 'cga-mda', 'm24-ogc']);
const cpuModel = z.union([
  z.literal(8088),
  z.literal(8086),
  z.literal(80188),
  z.literal(80286),
  z.literal(80386),
]);
const floppyDrive = pcx86FloppyDriveCapacity;
const port = z.union([z.literal(1), z.literal(2)]);
const parallel = z.union([z.literal(1), z.literal(2), z.literal(3)]);
export const hardwareRecipeReference = z.strictObject({
  id: hardwareRecipeId,
  revision: hardwareRevision,
});
const recipe = hardwareRecipeReference;
export const generatedPresetOrigin = z.discriminatedUnion('kind', [
  recipe.extend({ kind: z.literal('system') }),
  recipe.extend({ kind: z.literal('custom'), id: z.uuid() }),
]);

export const hardwareIntent = z.strictObject({
  recipe,
  cpu: z.strictObject({ model: cpuModel, hz: z.number().int().min(1).max(100_000_000) }).optional(),
  conventionalKiB: z.number().int().min(4).max(640).multipleOf(4).optional(),
  extendedKiB: z
    .number()
    .int()
    .min(0)
    .max(32 * 1024)
    .multipleOf(4)
    .optional(),
  display: hardwareDisplay.optional(),
  keyboard: z.enum(pcx86KeyboardModels).optional(),
  floppyDrives: floppyDrive.array().min(1).max(4).optional(),
  hardDisk: z
    .strictObject({ driveType: z.number().int().min(0).max(47) })
    .nullable()
    .optional(),
  serial: port.array().max(2).optional(),
  parallel: parallel.array().max(3).optional(),
  mouse: port.nullable().optional(),
  speaker: z.boolean().optional(),
  soundBlaster: z.boolean().optional(),
  cdRom: z.boolean().optional(),
  firmware: firmwareChoice.array().max(14).optional(),
});
export const generatedConstruction = z.strictObject({
  schema: z.literal(PCX86_CONSTRUCTION_SCHEMA),
  version: z.literal(2),
  engine: pcx86ConstructionSchema.shape.engine,
  generation: z.strictObject({ kind: z.literal('board-recipe'), recipe }),
  components: pcx86GeneratedComponentSchema.array().min(1).max(48),
  firmware: pcx86NormalizedFirmwareUse.array().min(1).max(14),
  capabilities: pcx86GeneratedCapabilitySchema.array().min(1).max(48),
  digest: pcx86Sha256,
});
export type GeneratedConstruction = z.infer<typeof generatedConstruction>;
export type HardwareIntent = z.infer<typeof hardwareIntent>;
export type FirmwareSelection = z.infer<typeof firmwareSelection>;
export function canonicalGeneratedConstruction(definition: GeneratedConstruction) {
  const body: Omit<GeneratedConstruction, 'digest'> & { digest?: string } = { ...definition };
  delete body.digest;
  return canonicalPcx86Json(body);
}
export async function verifyGeneratedConstruction(candidate: unknown) {
  const parsed = generatedConstruction.safeParse(candidate);
  if (!parsed.success) return { ok: false as const, reason: 'definition_invalid' };
  const definition = parsed.data;
  const canonical = canonicalGeneratedConstruction(definition);
  if (
    canonicalPcx86Json(definition).length > PCX86_DEFINITION_MAX_BYTES ||
    validatePcx86Graph(definition).length
  )
    return { ok: false as const, reason: 'definition_invalid' };
  const hash = new Uint8Array(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical)),
  );
  const digest = [...hash].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  return digest === definition.digest
    ? { ok: true as const, definition }
    : { ok: false as const, reason: 'digest_mismatch' };
}

export const hardwarePreviewIssue = z.strictObject({
  code: z.string(),
  message: z.string(),
  components: z.string().array(),
});
const runtimeResult = z.strictObject({
  archiveSha256: pcx86Sha256,
  profileSha256: pcx86Sha256,
  graphAdmitted: z.boolean(),
  executionEnabled: z.boolean(),
});
export const hardwarePreview = z.strictObject({
  status: hardwareQualification,
  runtime: runtimeResult.nullable(),
  issues: hardwarePreviewIssue.array(),
  definition: generatedConstruction.nullable(),
  nvramCapability: nvramCapabilitySchema.optional(),
  firmware: firmwareChoice.array(),
  creationToken: pcx86Sha256.nullable().optional(),
  blankDisk: z
    .strictObject({
      driveType: z.number().int().nonnegative(),
      chs: z.tuple([z.number(), z.number(), z.number(), z.number()]),
      bytes: z.number().int().positive(),
    })
    .nullable()
    .optional(),
  firmwareRoutes: z
    .array(
      z.strictObject({
        use: hardwareSlotId,
        route: pcx86Sha256,
        bytes: z.number().int().positive(),
        role: pcx86NormalizedFirmwareUse.shape.role,
        component: pcx86GeneratedComponentSchema,
      }),
    )
    .optional(),
  effective: z.strictObject({
    name: z.string(),
    displays: hardwareDisplay.array(),
    components: pcx86GeneratedComponentSchema.array(),
    expansions: z.enum(['Sound Blaster 2.0', 'ATAPI CD-ROM']).array(),
    ramKiB: z.number().int().nonnegative(),
  }),
});
export const createGeneratedBrowserVmSchema = z.strictObject({
  vmName: vmNameSchema,
  displayName: vmDisplayNameSchema.nullable(),
  description: vmDescriptionSchema.nullable(),
  intent: hardwareIntent,
  expectedPreviewToken: pcx86Sha256,
  preset: generatedPresetOrigin.optional(),
  blankDisk: z.boolean(),
});
export type CreateGeneratedBrowserVm = z.infer<typeof createGeneratedBrowserVmSchema>;
export const generatedVmCreated = z.strictObject({ vm: browserVmIdentitySchema });
export const firmwareRouteKey = pcx86Sha256;
export const hardwareFirmwareApproval = firmwareSelection.extend({
  recipe,
  route: firmwareRouteKey,
});
export const hardwareCatalogResponse = z.strictObject({
  recipes: z.array(
    z.strictObject({
      recipe,
      family: z.string(),
      label: z.string(),
      board: z.string(),
      options: z.strictObject({
        cpu: hardwareIntent.shape.cpu.unwrap().array(),
        display: hardwareDisplay.array(),
        keyboard: z.enum(pcx86KeyboardModels).array(),
        floppy: floppyDrive.array(),
        hardDisk: z
          .object({ driveType: z.number().int(), chs: z.number().int().array().length(4) })
          .array(),
        extendedMemory: z.boolean(),
        conventionalMemory: z.boolean(),
        soundBlaster: z.boolean(),
        cdRom: z.boolean(),
      }),
      // The particular display or existing controller determines visible firmware routes.
      firmwareRoutes: z.array(
        z.strictObject({
          route: firmwareRouteKey,
          bytes: z.number().int().positive(),
          role: pcx86NormalizedFirmwareUse.shape.role,
          component: pcx86GeneratedComponentSchema,
        }),
      ),
      defaultIntent: hardwareIntent,
    }),
  ),
});

export const hardwareSystemPreset = z.strictObject({
  id: hardwareRecipeId,
  kind: z.enum(['historical', 'extended', 'experimental']),
  name: z.string(),
  intent: hardwareIntent,
  evidence: z.strictObject({
    revision: z.string(),
    root: z.string(),
    definitionDigest: pcx86Sha256,
  }),
});
export const hardwareSystemPresets = hardwareSystemPreset.array();
const presetName = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .regex(/^[^\p{Cc}]+$/u);
export const hardwarePresetInput = z.strictObject({ name: presetName, intent: hardwareIntent });
export const hardwarePresetRevisionInput = hardwarePresetInput.extend({
  expectedRevision: hardwareRevision,
});
export const hardwareUserPreset = hardwarePresetInput.extend({
  id: z.uuid(),
  revision: hardwareRevision,
  kind: z.literal('custom'),
  constructionDigest: pcx86Sha256,
});
export const hardwarePresetList = z.strictObject({
  items: hardwareUserPreset.array(),
  next: z.uuid().nullable(),
});
export const hardwarePresetRevisions = z.strictObject({
  items: hardwareUserPreset.array(),
  nextBefore: hardwareRevision.nullable(),
});
export const hardwarePresetDetail = hardwareUserPreset.extend({
  definition: generatedConstruction,
});
export const hardwareFirmwareChoices = z.strictObject({
  builtIn: firmwareSelection.array(),
  approved: firmwareSelection.array(),
  labels: firmwareMetadata
    .pick({ name: true, vendor: true, version: true })
    .extend({
      assetId: firmwareAssetId,
    })
    .array()
    .optional(),
});

export const hardwareRevisionEntry = z.strictObject({
  revision: hardwareRevision,
  digest: pcx86Sha256,
  title: z.string().min(1).max(255),
  createdAt: z.iso.datetime().nullable(),
  restoredFrom: hardwareRevision.nullable(),
  diskAttached: z.boolean(),
});
export const vmHardwareRevision = hardwareRevisionEntry.extend({
  currentRevision: hardwareRevision,
  intent: hardwareIntent,
  definition: generatedConstruction,
  leaseActive: z.boolean(),
  originalDisk: z.boolean(),
  serverDiskRevision: z.uuid().nullable(),
});
export const vmHardwareHistory = z.strictObject({
  currentRevision: hardwareRevision,
  items: hardwareRevisionEntry.array().max(50),
  nextBefore: hardwareRevision.nullable(),
});
export const commitVmHardware = z.strictObject({
  expectedRevision: hardwareRevision,
  expectedPreviewToken: pcx86Sha256,
  restoreFrom: hardwareRevision.optional(),
  intent: hardwareIntent,
  expectedServerDiskRevision: z.uuid().nullable(),
  diskDisposition: z.enum(['keep', 'detach']),
});
export const workbenchLeaseInput = z.strictObject({
  revision: hardwareRevision.nullable(),
  token: z.uuid(),
  epoch: hardwareRevision.default(1),
});
export const hardwareRevisionCommitted = z.strictObject({ revision: hardwareRevision });
export type CommitVmHardware = z.infer<typeof commitVmHardware>;
