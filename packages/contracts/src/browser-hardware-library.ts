import { z } from 'zod';
import { sha256HexSchema } from './version.js';

export const hardwareRevisionStateSchema = z.enum(['draft', 'published', 'retired']);
export const hardwareQualificationSchema = z.enum([
  'inventoried',
  'experimental',
  'validated',
  'unsupported',
]);
export const browserHardwareQualificationReviewSchema = z.strictObject({
  qualification: hardwareQualificationSchema,
  evidenceKind: z.enum(['automated', 'owner_reported']),
  evidence: z.string().trim().min(1).max(2000),
});
export type BrowserHardwareQualificationReview = z.infer<
  typeof browserHardwareQualificationReviewSchema
>;
const integer = z.number().int().nonnegative();
const key = z.string().min(1).max(80);
const evidence = z.record(z.string(), z.unknown());
const hardwareProfile = z.object({
  id: key,
  title: z.string(),
  family: z.string(),
  latestRevision: integer,
  state: hardwareRevisionStateSchema,
  classification: z.string(),
  validated: z.boolean(),
});
const hardwareRevision = z.object({
  revision: integer,
  title: z.string(),
  state: hardwareRevisionStateSchema,
  defaultTupleId: key,
  tupleIds: key.array(),
});
const hardwareTuple = z.object({
  id: key,
  title: z.string(),
  qualification: hardwareQualificationSchema,
  runtimeSha256: sha256HexSchema.nullable(),
  sourcePath: z.string(),
  cpu: integer.nullable(),
  cpuHz: integer.nullable(),
  conventionalBytes: integer.nullable(),
  extendedBytes: integer.nullable(),
  runtimeVersions: z.string().array(),
  availability: z.object({ available: z.boolean(), reason: z.string().nullable().optional() }),
  qualificationReview: browserHardwareQualificationReviewSchema.nullable().optional(),
  evidenceSha256: sha256HexSchema.optional(),
  constructions: z
    .array(
      z.strictObject({
        revision: integer,
        digest: sha256HexSchema,
        schemaVersion: integer,
        engineRevision: z.string(),
        compilerVersion: z.string(),
        sourceRepository: z.string(),
        sourceRevision: z.string(),
        sourceRoot: z.string(),
        capabilities: z.array(z.string()),
        firmware: z.array(z.strictObject({ use: key, assetId: key })),
        availability: z.enum([
          'runtime_unavailable',
          'configuration_retired',
          'revision_not_published',
          'unsupported',
          'qualification_pending',
          'eligibility_requires_asset_checks',
        ]),
        revisionState: z.enum(['draft', 'published', 'retired']).optional(),
        qualificationScope: z
          .strictObject({
            archiveSha256: sha256HexSchema,
            profileSha256: sha256HexSchema,
          })
          .nullable()
          .optional(),
        qualificationReview: browserHardwareQualificationReviewSchema.nullable().optional(),
      }),
    )
    .optional(),
  firmware: z.object({ firmwareId: key, ordinal: integer }).array(),
  disks: z.object({ templateId: key, controllerIndex: integer, driveIndex: integer }).array(),
  evidence,
});
const firmware = z.object({
  id: key,
  sourcePath: z.string(),
  originalSha256: sha256HexSchema.nullable(),
  originalBytes: integer.nullable(),
  decodedSha256: sha256HexSchema.nullable(),
  decodedBytes: integer.nullable(),
  format: z.string(),
  role: z.string(),
  description: z.string().nullable(),
  status: z.string(),
  retired: z.boolean(),
  referenceRole: z.enum(['bios', 'cga']).nullable(),
  provenance: evidence.optional(),
});
const disk = z.object({
  id: key,
  controller: z.enum(['XT', 'AT', 'COMPAQ']),
  driveType: integer,
  chs: z.tuple([integer, integer, integer, integer]),
  logicalBytes: integer,
  retired: z.boolean(),
  status: z.string(),
  provenance: evidence.optional(),
});
const page = <T extends z.ZodType>(entry: T) =>
  z.object({ items: entry.array(), nextOffset: integer.nullable() });

export const browserHardwareProfilesSchema = page(hardwareProfile);
export const browserHardwareProfileDetailSchema = hardwareProfile.extend({
  revisions: hardwareRevision.array(),
  tuples: hardwareTuple.array(),
  evidence,
});
export const browserFirmwareAssetsSchema = page(firmware);
export const browserFirmwareAssetDetailSchema = firmware.extend({ evidence });
export const browserDiskTemplatesSchema = page(disk);
export const browserDiskTemplateDetailSchema = disk.extend({ evidence });
export const browserHardwareDraftAcceptedSchema = z.object({ revision: integer });
const configurationText = z
  .string()
  .trim()
  .min(1)
  .max(160)
  .regex(/^[^\p{Cc}]+$/u);
export const browserHardwareConfigurationSchema = z.strictObject({
  title: configurationText,
  cpu: integer.positive().max(999_999),
  cpuHz: integer.positive().max(10_000_000_000),
  conventionalBytes: integer.positive().max(1_048_576),
  extendedBytes: integer.max(0xffffffff),
  video: configurationText,
  floppyKiB: z.array(z.literal([160, 180, 320, 360, 720, 1200, 1440, 2880])).max(4),
  firmwareIds: z.array(z.string().regex(/^firmware-[0-9a-f]{32}$/)).max(16),
  diskTemplateIds: z.array(z.string().regex(/^(xt|at|compaq)-type-[0-9]{1,2}$/)).max(2),
  source: configurationText,
});
export type BrowserHardwareConfiguration = z.infer<typeof browserHardwareConfigurationSchema>;
export type BrowserHardwareProfileDetail = z.infer<typeof browserHardwareProfileDetailSchema>;
export type BrowserFirmwareAsset = z.infer<typeof firmware>;
export type BrowserDiskTemplate = z.infer<typeof disk>;
export type BrowserHardwareDraft = {
  title: string;
  defaultTupleId: string;
  tupleIds: string[];
};
