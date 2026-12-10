import { canonicalPcx86Json, pcx86Compare, pcx86Sha256 } from '@emucat/contracts';
import type { PoolConnection, RowDataPacket } from 'mysql2/promise';
import { z } from 'zod';
import {
  diskIdSchema,
  profileIdSchema,
  tupleIdSchema,
} from '../browser-library/hardware/package.js';
import { sha256 } from '../browser-construction/source.js';
import { ApiError } from '../errors.js';
import { recordConstructionQualification } from './construction-resolution.js';
import type { ConstructionRuntime } from './construction-runtime.js';

const asset = z.strictObject({
  use: z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,47}$/),
  assetId: z.string().regex(/^firmware-[0-9a-f]{32}$/),
  originalSha256: pcx86Sha256,
  decodedSha256: pcx86Sha256,
});
const entry = z.strictObject({
  profileId: profileIdSchema,
  revision: z.number().int().min(1).max(0xffffffff),
  tupleId: tupleIdSchema,
  definitionDigest: pcx86Sha256,
  firmware: z.array(asset).min(1).max(16),
  level: z.enum(['L2', 'L3']),
  result: z.literal('passed'),
  evidenceSha256: pcx86Sha256,
  evidenceReference: z
    .string()
    .min(1)
    .max(500)
    .regex(/^[\x20-\x7e]+$/),
  expectedReview: z
    .string()
    .regex(/^[1-9][0-9]{0,19}$/)
    .nullable(),
  diskTemplateId: diskIdSchema.nullable(),
});
export const constructionQualificationBatchSchema = z.strictObject({
  format: z.literal('emucat.pcx86.qualification-review'),
  version: z.literal(1),
  archiveSha256: pcx86Sha256,
  profileSha256: pcx86Sha256,
  entries: z.array(entry).min(1).max(130),
});
type Batch = z.infer<typeof constructionQualificationBatchSchema>;
type Entry = z.infer<typeof entry>;
export const publishConstructionQualificationBatchSchema = z.strictObject({
  evidence: constructionQualificationBatchSchema,
  approveSha256: pcx86Sha256,
});

const scope = ({ profileId, revision, tupleId }: Entry) => `${profileId}/${revision}/${tupleId}`;
const stale = (message: string) => new ApiError(409, 'construction_evidence_stale', message);

export async function reviewConstructionQualificationBatch(
  db: PoolConnection,
  evidence: Batch,
  runtime: ConstructionRuntime | undefined,
  approval?: { sha256: string; reviewer: string },
) {
  const packageSha256 = sha256(canonicalPcx86Json(evidence));
  if (approval && approval.sha256 !== packageSha256)
    throw new ApiError(
      422,
      'construction_evidence_digest_mismatch',
      'Approval digest does not match the submitted evidence.',
    );
  if (
    !runtime ||
    runtime.identity.archiveSha256 !== evidence.archiveSha256 ||
    runtime.identity.profile.sha256 !== evidence.profileSha256
  )
    throw stale('Evidence does not match the enabled runtime and capability profile.');

  const entries = [...evidence.entries].sort((a, b) => pcx86Compare(scope(a), scope(b)));
  if (new Set(entries.map(scope)).size !== entries.length)
    throw new ApiError(
      422,
      'construction_evidence_duplicate_scope',
      'The batch lists the same membership more than once.',
    );
  const results = [];
  const lock = approval ? ' FOR UPDATE' : '';
  for (const item of entries) {
    const key = [
      item.profileId,
      item.revision,
      item.tupleId,
      Buffer.from(item.definitionDigest, 'hex'),
    ];
    const [membership] = await db.execute<
      (RowDataPacket & { state: string; qualification: string })[]
    >(
      `SELECT r.state, t.qualification FROM browser_hardware_membership_construction c
       JOIN browser_hardware_revisions r ON r.profile_id = c.profile_id AND r.revision = c.revision
       JOIN browser_hardware_tuples t ON t.id = c.tuple_id
       WHERE c.profile_id = ? AND c.revision = ? AND c.tuple_id = ? AND c.definition_digest = ?${lock}`,
      key,
    );
    if (
      !membership[0] ||
      membership[0].state === 'retired' ||
      membership[0].qualification === 'unsupported'
    )
      throw stale(`The reviewed membership is missing, retired, or unsupported: ${scope(item)}`);

    const [assets] = await db.execute<
      (RowDataPacket & z.infer<typeof asset> & { valid: number })[]
    >(
      `SELECT u.use_id AS \`use\`, u.firmware_id AS assetId, f.original_sha256 AS originalSha256,
              f.decoded_sha256 AS decodedSha256,
              (f.retired = 0 AND u.original_sha256 = UNHEX(f.original_sha256)
               AND u.decoded_sha256 = UNHEX(f.decoded_sha256) AND u.decoded_bytes = f.decoded_bytes) AS valid
       FROM browser_hardware_construction_asset_uses u JOIN browser_firmware_assets f ON f.id = u.firmware_id
       WHERE u.profile_id = ? AND u.revision = ? AND u.tuple_id = ? AND u.definition_digest = ?
       ORDER BY u.use_id LIMIT 17${lock}`,
      key,
    );
    const currentAssets = assets.map(({ use, assetId, originalSha256, decodedSha256 }) => ({
      use,
      assetId,
      originalSha256,
      decodedSha256,
    }));
    if (
      assets.some(({ valid }) => valid !== 1) ||
      canonicalPcx86Json(currentAssets) !==
        canonicalPcx86Json([...item.firmware].sort((a, b) => pcx86Compare(a.use, b.use)))
    )
      throw stale(`Firmware does not match the exact membership: ${scope(item)}`);
    if (item.diskTemplateId) {
      const [disks] = await db.execute<RowDataPacket[]>(
        `SELECT 1 FROM browser_hardware_tuple_disks td JOIN browser_disk_templates d ON d.id = td.disk_id
         WHERE td.tuple_id = ? AND td.controller_index = 0 AND td.drive_index = 0 AND d.id = ? AND d.retired = 0${lock}`,
        [item.tupleId, item.diskTemplateId],
      );
      if (!disks.length) throw stale(`Primary disk no longer matches: ${scope(item)}`);
    }
    const [previous] = await db.execute<
      (RowDataPacket & { id: string; evidence: string; qualification: string })[]
    >(
      `SELECT CAST(id AS CHAR) AS id, evidence, qualification FROM browser_construction_qualification_reviews
       WHERE profile_id = ? AND revision = ? AND tuple_id = ? AND definition_digest = ?
         AND archive_digest = UNHEX(?) AND capability_digest = UNHEX(?) ORDER BY id DESC LIMIT 1${lock}`,
      [...key, evidence.archiveSha256, evidence.profileSha256],
    );
    const qualification = item.level === 'L2' ? 'experimental' : 'validated';
    const audit = `Batch ${packageSha256}; ${item.level}; evidence SHA-256 ${item.evidenceSha256}; ${item.evidenceReference}`;
    const alreadyPublished =
      previous[0]?.evidence === audit && previous[0].qualification === qualification;
    const reviewChanged = !alreadyPublished && (previous[0]?.id ?? null) !== item.expectedReview;
    const downgrade =
      previous[0]?.qualification === 'validated' && qualification === 'experimental';
    if (approval && (reviewChanged || downgrade))
      throw stale(`Qualification review changed or would be downgraded: ${scope(item)}`);
    if (approval && !alreadyPublished) {
      const recorded = await recordConstructionQualification(
        db,
        item,
        {
          definitionDigest: item.definitionDigest,
          archiveSha256: evidence.archiveSha256,
          profileSha256: evidence.profileSha256,
          qualification,
          evidenceKind: 'automated',
          evidence: audit,
        },
        approval.reviewer,
      );
      if (!recorded) throw stale(`Membership changed: ${scope(item)}`);
    }
    results.push({
      scope: scope(item),
      definitionDigest: item.definitionDigest,
      revisionState: membership[0].state,
      previousReview: previous[0]?.id ?? null,
      qualification,
      evidenceSha256: item.evidenceSha256,
      action: alreadyPublished
        ? 'unchanged'
        : downgrade
          ? 'would-downgrade'
          : reviewChanged
            ? 'review-changed'
            : approval
              ? 'published-review'
              : 'ready-for-approval',
    });
  }
  return { packageSha256, entries: results };
}
