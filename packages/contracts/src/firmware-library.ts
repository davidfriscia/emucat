import { z } from 'zod';

export const MAX_FIRMWARE_FILE_BYTES = 512 * 1024;
export const firmwareSha256 = z.string().regex(/^[a-f0-9]{64}$/);
export const firmwareFormat = z.enum(['bin', 'rom', 'pcjs-json', 'pcjs-json5', 'intel-hex']);
export const firmwareStoredFormat = z.enum([
  ...firmwareFormat.options,
  'hex-bytes',
  'hex-dump',
  'pcjs-text',
  'archival',
]);
export const firmwareKind = z.enum([
  'system-bios',
  'video-bios',
  'character-rom',
  'controller-rom',
  'option-rom',
  'basic',
  'other',
]);
const text = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .regex(/^[^\p{Cc}]+$/u);
export const firmwareMetadata = z.strictObject({
  name: text(160),
  kind: firmwareKind.default('other'),
  vendor: text(120).nullable().default(null),
  version: text(120).nullable().default(null),
  family: text(120).nullable().default(null),
  notes: text(512).nullable().default(null),
});
export const firmwareAssetId = z.string().regex(/^fw-[a-f0-9]{64}$/);
export const firmwareFileName = text(160).regex(/^[^\\/:*?"<>|]+$/);
export const firmwareUploadSchema = z.strictObject({
  filename: firmwareFileName,
  format: firmwareFormat,
  data: z
    .base64()
    .min(4)
    .max(4 * Math.ceil(MAX_FIRMWARE_FILE_BYTES / 3)),
});
export const firmwareCommitSchema = firmwareUploadSchema.extend({
  expectedOriginalSha256: firmwareSha256,
  expectedDecodedSha256: firmwareSha256,
  metadata: firmwareMetadata,
});
export const firmwareMetadataUpdate = z.strictObject({
  revision: z.number().int().positive(),
  metadata: firmwareMetadata,
});
export const firmwareListQuery = z.strictObject({
  after: firmwareAssetId.optional(),
  search: text(120).optional(),
  kind: firmwareKind.optional(),
  state: z.enum(['available', 'archival', 'missing']).optional(),
  vendor: text(120).optional(),
  family: text(120).optional(),
});
export const firmwareAvailability = z.enum(['available', 'archival', 'missing']);
export const firmwareRuntimeEvidence = z.enum([
  'unverified',
  'statically-admitted',
  'equivalent-only',
  'not-supported',
]);
export const firmwareDigest = z.strictObject({
  sha256: firmwareSha256,
  bytes: z.number().int().min(1).max(MAX_FIRMWARE_FILE_BYTES),
});
export const firmwareRecord = z.strictObject({
  id: firmwareAssetId,
  state: firmwareAvailability,
  normalized: firmwareDigest.nullable(),
  metadata: firmwareMetadata,
  revision: z.number().int().positive(),
});
export const firmwareSource = z.strictObject({
  kind: z.enum(['upload', 'filesystem', 'repository']),
  label: text(300),
  repository: text(160).nullable(),
  revision: text(64).nullable(),
  runtimeEvidence: firmwareRuntimeEvidence,
});
export const firmwareSourceRecord = firmwareSource.extend({
  recordedMetadata: firmwareMetadata.optional(),
});
export const firmwareRepresentation = z.strictObject({
  format: firmwareStoredFormat,
  original: firmwareDigest,
  sources: firmwareSourceRecord.array(),
});
export const firmwareDetail = firmwareRecord.extend({
  representations: firmwareRepresentation.array(),
  unresolvedSources: firmwareSourceRecord.array(),
  legacyAssetIds: z.string().array(),
});
export const firmwareInspection = z.strictObject({
  original: firmwareDigest,
  normalized: firmwareDigest,
  assetId: firmwareAssetId,
  duplicate: z.enum(['none', 'same-original', 'equivalent']),
});
export const firmwareListResult = z.strictObject({
  items: firmwareRecord.array(),
  next: firmwareAssetId.nullable(),
});
export const firmwareScanRequest = z.discriminatedUnion('mode', [
  z.strictObject({ mode: z.literal('inspect') }),
  z.strictObject({ mode: z.literal('commit'), expectedScanSha256: firmwareSha256 }),
]);
export const firmwareScanResult = z.strictObject({
  sha256: firmwareSha256,
  items: z
    .discriminatedUnion('status', [
      z.strictObject({
        filename: firmwareFileName,
        status: z.literal('valid'),
        inspection: firmwareInspection,
      }),
      z.strictObject({
        filename: firmwareFileName,
        status: z.literal('invalid'),
        reason: text(300),
      }),
    ])
    .array(),
});

export type FirmwareMetadata = z.infer<typeof firmwareMetadata>;
export type FirmwareRecord = z.infer<typeof firmwareRecord>;
export type FirmwareSource = z.infer<typeof firmwareSource>;
export type FirmwareStoredFormat = z.infer<typeof firmwareStoredFormat>;
