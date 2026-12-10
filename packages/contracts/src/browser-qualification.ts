import { z } from 'zod';
import { browserCreatorDiskSchema, hardwareSelectionSchema } from './browser-vm-creator.js';
import { pcx86Sha256 } from './pcx86-construction.js';

export const MAX_QUALIFICATION_PACKAGE_BYTES = 1024 * 1024;

const asset = z.strictObject({
  use: z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,47}$/),
  assetId: z.string().regex(/^firmware-[0-9a-f]{32}$/),
  originalSha256: pcx86Sha256,
  decodedSha256: pcx86Sha256,
});
const reviewId = z
  .string()
  .regex(/^[1-9][0-9]{0,19}$/)
  .nullable();
const entry = hardwareSelectionSchema.extend({
  definitionDigest: pcx86Sha256,
  firmware: asset.array().min(1).max(16),
  level: z.enum(['L2', 'L3']),
  result: z.literal('passed'),
  evidenceSha256: pcx86Sha256,
  evidenceReference: z
    .string()
    .min(1)
    .max(500)
    .regex(/^[\x20-\x7e]+$/),
  expectedReview: reviewId,
  diskTemplateId: browserCreatorDiskSchema.shape.id.nullable(),
});
export const constructionQualificationBatchSchema = z.strictObject({
  format: z.literal('emucat.pcx86.qualification-review'),
  version: z.literal(1),
  archiveSha256: pcx86Sha256,
  profileSha256: pcx86Sha256,
  entries: entry.array().min(1).max(130),
});
export type ConstructionQualificationBatch = z.infer<typeof constructionQualificationBatchSchema>;
export const publishConstructionQualificationBatchSchema = z.strictObject({
  evidence: constructionQualificationBatchSchema,
  approveSha256: pcx86Sha256,
});
export const publishConstructionQualificationReleaseSchema =
  publishConstructionQualificationBatchSchema.extend({ revisionImpactSha256: pcx86Sha256 });

const revisionState = z.enum(['draft', 'published']);
const reportEntry = hardwareSelectionSchema.extend({
  scope: z.string(),
  family: z.string(),
  profileTitle: z.string(),
  title: z.string(),
  definitionDigest: pcx86Sha256,
  revisionState,
  previousReview: reviewId,
  qualification: z.enum(['experimental', 'validated']),
  evidenceSha256: pcx86Sha256,
  action: z.enum([
    'unchanged',
    'would-downgrade',
    'review-changed',
    'published-review',
    'ready-for-approval',
  ]),
});
export type ConstructionQualificationReportEntry = z.infer<typeof reportEntry>;
export const constructionQualificationReportSchema = z.strictObject({
  packageSha256: pcx86Sha256,
  revisionImpactSha256: pcx86Sha256,
  entries: reportEntry.array(),
  conflicts: z.array(z.strictObject({ scope: z.string(), message: z.string() })),
  revisions: z.array(
    z.strictObject({
      profileId: z.string(),
      revision: z.number().int(),
      title: z.string(),
      family: z.string(),
      state: revisionState,
      action: z.enum(['publish', 'published', 'unchanged']),
      approvedConfigurations: z.number().int().positive(),
      otherConfigurations: z.number().int().nonnegative(),
    }),
  ),
  canPublish: z.boolean(),
  verified: z.boolean(),
});
export type ConstructionQualificationReport = z.infer<typeof constructionQualificationReportSchema>;
