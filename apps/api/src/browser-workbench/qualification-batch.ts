import {
  canonicalPcx86Json,
  pcx86Compare,
  type ConstructionQualificationBatch as Batch,
  type ConstructionQualificationReport,
  type ConstructionQualificationReportEntry,
} from '@emucat/contracts';
import type { PoolConnection, RowDataPacket } from 'mysql2/promise';
import { transitionHardwareRevision } from '../browser-library/hardware/store.js';
import { sha256 } from '../browser-construction/source.js';
import { ApiError } from '../errors.js';
import { recordConstructionQualification } from './construction-resolution.js';
import type { ConstructionRuntime } from './construction-runtime.js';

type Entry = Batch['entries'][number];
type Approval = { sha256: string; reviewer: string };

const scope = ({ profileId, revision, tupleId }: Entry) => `${profileId}/${revision}/${tupleId}`;
const stale = (message: string) => new ApiError(409, 'construction_evidence_stale', message);

export async function reviewConstructionQualificationBatch(
  db: PoolConnection,
  evidence: Batch,
  runtime: ConstructionRuntime | undefined,
  approval?: Approval,
  options?: { collectConflicts: boolean; lock: boolean },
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
  const results: ConstructionQualificationReportEntry[] = [];
  const conflicts: ConstructionQualificationReport['conflicts'] = [];
  const lock = approval || options?.lock ? ' FOR UPDATE' : '';
  for (const item of entries) {
    try {
      const key = [
        item.profileId,
        item.revision,
        item.tupleId,
        Buffer.from(item.definitionDigest, 'hex'),
      ];
      const [membership] = await db.execute<
        (RowDataPacket & {
          state: 'draft' | 'published' | 'retired';
          qualification: string;
          family: string;
          profileTitle: string;
          title: string;
          retiredDefinition: Date | null;
        })[]
      >(
        `SELECT r.state, t.qualification, p.family, r.title AS profileTitle,
              JSON_VALUE(t.evidence, '$.display_name') AS title, l.retired_at AS retiredDefinition
       FROM browser_hardware_membership_construction c
       JOIN browser_hardware_revisions r ON r.profile_id = c.profile_id AND r.revision = c.revision
       JOIN browser_hardware_profiles p ON p.id = c.profile_id
       JOIN browser_hardware_tuples t ON t.id = c.tuple_id
       LEFT JOIN browser_machine_construction_lifecycle l ON l.definition_digest = c.definition_digest
       WHERE c.profile_id = ? AND c.revision = ? AND c.tuple_id = ? AND c.definition_digest = ?${lock}`,
        key,
      );
      const current = membership[0];
      if (
        !current ||
        current.state === 'retired' ||
        current.qualification === 'unsupported' ||
        current.retiredDefinition
      )
        throw stale(`The reviewed membership is missing, retired, or unsupported: ${scope(item)}`);

      const [assets] = await db.execute<
        (RowDataPacket & Entry['firmware'][number] & { valid: number })[]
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
        profileId: item.profileId,
        revision: item.revision,
        tupleId: item.tupleId,
        family: current.family,
        profileTitle: current.profileTitle,
        title: current.title,
        definitionDigest: item.definitionDigest,
        revisionState: current.state,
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
    } catch (error) {
      if (
        !options?.collectConflicts ||
        !(error instanceof ApiError) ||
        error.code !== 'construction_evidence_stale'
      )
        throw error;
      conflicts.push({ scope: scope(item), message: error.message });
    }
  }
  return { packageSha256, entries: results, conflicts };
}

export async function publishConstructionQualificationRelease(
  db: PoolConnection,
  evidence: Batch,
  runtime: ConstructionRuntime | undefined,
  approval?: Approval & { revisionImpactSha256: string },
): Promise<ConstructionQualificationReport> {
  if (approval && approval.sha256 !== sha256(canonicalPcx86Json(evidence)))
    throw new ApiError(
      422,
      'construction_evidence_digest_mismatch',
      'Approval digest does not match the submitted evidence.',
    );

  const { packageSha256, entries, conflicts } = await reviewConstructionQualificationBatch(
    db,
    evidence,
    runtime,
    undefined,
    { collectConflicts: true, lock: Boolean(approval) },
  );
  const grouped = new Map<string, ConstructionQualificationReportEntry[]>();
  for (const entry of entries) {
    const key = `${entry.profileId}/${entry.revision}`;
    const group = grouped.get(key);
    if (group) group.push(entry);
    else grouped.set(key, [entry]);
  }
  const revisions: ConstructionQualificationReport['revisions'] = [];
  const impact = [];
  for (const reviewed of grouped.values()) {
    const { profileId, revision, profileTitle: title, family, revisionState: state } = reviewed[0]!;
    const [members] = await db.execute<(RowDataPacket & { id: string })[]>(
      `SELECT tuple_id AS id FROM browser_hardware_revision_tuples
       WHERE profile_id = ? AND revision = ? ORDER BY tuple_id${approval ? ' FOR UPDATE' : ''}`,
      [profileId, revision],
    );
    impact.push({ profileId, revision, members: members.map(({ id }) => id) });
    revisions.push({
      profileId,
      revision,
      title,
      family,
      state,
      action: state === 'draft' ? 'publish' : 'unchanged',
      approvedConfigurations: reviewed.length,
      otherConfigurations: members.length - reviewed.length,
    });
  }
  // Publication itself must not invalidate an identical approval after a lost response.
  const revisionImpactSha256 = sha256(canonicalPcx86Json(impact));
  const blocked =
    conflicts.length > 0 ||
    entries.some(({ action }) => action === 'review-changed' || action === 'would-downgrade');
  const verified =
    !blocked &&
    entries.every(
      ({ action, revisionState }) => action === 'unchanged' && revisionState === 'published',
    );
  if (!approval)
    return {
      packageSha256,
      revisionImpactSha256,
      entries,
      revisions,
      conflicts,
      canPublish: !blocked && !verified,
      verified,
    };

  if (blocked) throw stale('The qualification plan has conflicts. Run a dry run to inspect them.');
  if (revisionImpactSha256 !== approval.revisionImpactSha256)
    throw new ApiError(
      409,
      'construction_revision_impact_changed',
      'Hardware revision membership has changed. Review a new dry run.',
    );
  if (verified)
    return {
      packageSha256,
      revisionImpactSha256,
      entries,
      revisions,
      conflicts,
      canPublish: false,
      verified,
    };

  const applied = await reviewConstructionQualificationBatch(db, evidence, runtime, approval);
  for (const revision of revisions) {
    if (revision.action === 'publish') {
      await transitionHardwareRevision(db, revision.profileId, revision.revision, 'publish');
      revision.action = 'published';
      revision.state = 'published';
    }
  }
  const final = await reviewConstructionQualificationBatch(db, evidence, runtime);
  if (
    final.entries.some(
      ({ action, revisionState }) => action !== 'unchanged' || revisionState !== 'published',
    )
  )
    throw stale('Final verification did not confirm the requested qualification and publication.');
  return {
    packageSha256,
    revisionImpactSha256,
    revisions,
    conflicts,
    canPublish: false,
    verified: true,
    entries: applied.entries.map((entry) => ({ ...entry, revisionState: 'published' })),
  };
}
