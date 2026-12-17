import { Buffer } from 'node:buffer';
import type { Pcx86ConstructionDefinition } from '@emucat/contracts';
import type { PoolConnection, RowDataPacket } from 'mysql2/promise';
import { readDecodedFirmware } from '../browser-library/hardware/store.js';
import type { ConstructionReview } from './import-package.js';
import { SourceFailure } from './source.js';

interface MemberRow extends RowDataPacket {
  evidenceSha256: string;
  sourceRevision: string;
  sourceRoot: string | null;
  state: 'draft' | 'published' | 'retired';
  definitionDigest: string | null;
}

interface AssetRow extends RowDataPacket {
  id: string;
  sourcePath: string;
  sourceRevision: string;
  format: string;
  originalSha256: string | null;
  originalBytes: number | null;
  decodedSha256: string | null;
  decodedBytes: number | null;
  retired: number;
}

interface DiskRow extends RowDataPacket {
  id: string;
  slot: number;
  controllerIndex: number;
  diskTable: string;
  driveType: number;
  cylinders: number;
  heads: number;
  sectors: number;
  sectorBytes: number;
  retired: number;
}

interface FirmwareUse {
  use: string;
  assetId: string;
  originalSha256: string;
  decodedSha256: string;
  decodedBytes: number;
}

export async function attachReviewedDefinition(
  db: PoolConnection,
  definition: Pcx86ConstructionDefinition,
  review: ConstructionReview,
  receipt: Buffer,
  mediaRoot: string,
) {
  const fail = (code: string, message: string): never => {
    throw new SourceFailure(code, message, definition.source.root);
  };
  const attach = review.attach;
  if (!attach) return false;
  const key = [attach.profileId, attach.revision, attach.tupleId];
  const digest = Buffer.from(definition.digest, 'hex');
  const [sameRoot] = await db.execute<(RowDataPacket & typeof attach)[]>(
    `SELECT rt.profile_id AS profileId, rt.revision, rt.tuple_id AS tupleId
     FROM browser_hardware_revision_tuples rt
     JOIN browser_hardware_tuples t ON t.id = rt.tuple_id
     JOIN browser_hardware_profiles p ON p.id = rt.profile_id
     JOIN browser_hardware_imports i ON i.package_sha256 = p.package_sha256
     WHERE BINARY JSON_VALUE(t.evidence, '$.source') = BINARY ?
       AND BINARY COALESCE(JSON_VALUE(t.evidence, '$.sourceCommit'), i.source_commit) = BINARY ?
     LIMIT 513 FOR UPDATE`,
    [definition.source.root, definition.source.revision],
  );
  const membershipKey = (row: typeof attach) => `${row.profileId}:${row.revision}:${row.tupleId}`;
  const reviewed = new Set(review.inventory.map(({ membership }) => membershipKey(membership)));
  if (sameRoot.length > 512 || sameRoot.some((row) => !reviewed.has(membershipKey(row))))
    return fail(
      'crosswalk_stale',
      'The catalog contains same-source memberships not included in the review.',
    );
  let current: MemberRow | undefined;
  for (const {
    membership,
    tupleEvidenceSha256,
    attachedDigest,
    definition: historical,
  } of review.inventory) {
    const [rows] = await db.execute<MemberRow[]>(
      `SELECT SHA2(CAST(t.evidence AS BINARY), 256) AS evidenceSha256,
         COALESCE(JSON_VALUE(t.evidence, '$.sourceCommit'), i.source_commit) AS sourceRevision,
         JSON_VALUE(t.evidence, '$.source') AS sourceRoot,
         r.state, LOWER(HEX(c.definition_digest)) AS definitionDigest
       FROM browser_hardware_revision_tuples rt
       JOIN browser_hardware_revisions r ON r.profile_id = rt.profile_id AND r.revision = rt.revision
       JOIN browser_hardware_profiles p ON p.id = rt.profile_id
       JOIN browser_hardware_imports i ON i.package_sha256 = p.package_sha256
       JOIN browser_hardware_tuples t ON t.id = rt.tuple_id
       LEFT JOIN browser_hardware_membership_construction c
         ON c.profile_id = rt.profile_id AND c.revision = rt.revision AND c.tuple_id = rt.tuple_id
       WHERE rt.profile_id = ? AND rt.revision = ? AND rt.tuple_id = ? FOR UPDATE`,
      [membership.profileId, membership.revision, membership.tupleId],
    );
    const row = rows[0];
    const isTarget =
      membership.profileId === attach.profileId &&
      membership.revision === attach.revision &&
      membership.tupleId === attach.tupleId;
    if (
      !row ||
      row.evidenceSha256 !== tupleEvidenceSha256 ||
      row.sourceRevision !== historical.source.revision ||
      row.sourceRoot !== historical.source.root ||
      (row.definitionDigest !== attachedDigest && (!isTarget || attachedDigest !== null))
    )
      fail('crosswalk_stale', 'Reviewed crosswalk evidence no longer matches the stored catalog.');
    if (isTarget) current = row;
  }
  if (!current || current.sourceRevision !== definition.source.revision)
    return fail('crosswalk_stale', 'The target membership has different source provenance.');
  if (current.definitionDigest && current.definitionDigest !== definition.digest)
    return fail(
      'attachment_conflict',
      'The target membership already has a different immutable definition.',
    );
  if (!current.definitionDigest && current.state === 'retired')
    return fail('attachment_conflict', 'New definitions cannot be attached to a retired revision.');
  if (!current.definitionDigest) {
    const [lifecycle] = await db.execute<RowDataPacket[]>(
      `SELECT retired_at FROM browser_machine_construction_lifecycle
       WHERE definition_digest = ? FOR UPDATE`,
      [digest],
    );
    if (!lifecycle[0] || lifecycle[0].retired_at !== null)
      return fail(
        'attachment_conflict',
        'The construction definition is retired or lacks lifecycle metadata.',
      );
  }

  const [assets] = await db.execute<AssetRow[]>(
    `SELECT f.id, f.source_path AS sourcePath, i.source_commit AS sourceRevision,
       JSON_VALUE(f.evidence, '$.format') AS format, f.retired,
       f.original_sha256 AS originalSha256, f.original_bytes AS originalBytes,
       f.decoded_sha256 AS decodedSha256, f.decoded_bytes AS decodedBytes
     FROM browser_hardware_tuple_firmware tf
     JOIN browser_firmware_assets f ON f.id = tf.firmware_id
     JOIN browser_hardware_imports i ON i.package_sha256 = f.package_sha256
     WHERE tf.tuple_id = ? ORDER BY tf.ordinal LIMIT 17 FOR UPDATE`,
    [attach.tupleId],
  );
  const [disks] = await db.execute<DiskRow[]>(
    `SELECT d.id, td.drive_index AS slot, td.controller_index AS controllerIndex,
       d.controller AS diskTable, d.drive_type AS driveType, d.cylinders, d.heads,
       d.sectors_per_track AS sectors, d.bytes_per_sector AS sectorBytes, d.retired
     FROM browser_hardware_tuple_disks td JOIN browser_disk_templates d ON d.id = td.disk_id
     WHERE td.tuple_id = ? ORDER BY td.controller_index, td.drive_index LIMIT 3 FOR UPDATE`,
    [attach.tupleId],
  );
  if (assets.length !== new Set(review.assets.map(({ assetId }) => assetId)).size)
    return fail('firmware_mismatch', 'Stored firmware does not match the reviewed asset set.');
  if (
    disks.length !== review.disks.length ||
    !review.disks.every((disk) =>
      disks.some(
        (stored) =>
          stored.controllerIndex === 0 &&
          stored.slot === disk.slot &&
          stored.id === disk.templateId &&
          stored.diskTable === disk.table &&
          stored.driveType === disk.type &&
          [stored.cylinders, stored.heads, stored.sectors, stored.sectorBytes].every(
            (value, i) => value === disk.chs[i],
          ) &&
          (!stored.retired || !!current.definitionDigest),
      ),
    )
  )
    return fail(
      'storage_mismatch',
      'Stored disk associations do not match the exact reviewed table, slot, type and CHS.',
    );

  const uses: FirmwareUse[] = [];
  const verifiedAssets = new Set<string>();
  for (const descriptor of review.assets) {
    const stored = assets.find((asset) => asset.id === descriptor.assetId);
    const use = definition.firmware.find(({ id }) => id === descriptor.binding);
    if (
      !stored ||
      !use ||
      stored.sourceRevision !== descriptor.revision ||
      stored.sourcePath !== descriptor.sourcePath ||
      stored.format !== use.format ||
      stored.originalSha256 !== descriptor.originalSha256 ||
      stored.decodedSha256 !== descriptor.decoded.sha256 ||
      stored.decodedBytes !== descriptor.decoded.bytes
    )
      return fail(
        'firmware_mismatch',
        'An exact firmware use does not match the reviewed asset metadata.',
      );
    const { originalBytes, originalSha256, decodedBytes, decodedSha256 } = stored;
    if (
      !originalBytes ||
      !originalSha256 ||
      !decodedBytes ||
      !decodedSha256 ||
      (stored.retired && !current.definitionDigest)
    )
      return fail('firmware_unavailable', 'An exact firmware use is unavailable.');
    if (!current.definitionDigest && !verifiedAssets.has(stored.id)) {
      try {
        await readDecodedFirmware(
          mediaRoot,
          { size: originalBytes, sha256: originalSha256 },
          { size: decodedBytes, sha256: decodedSha256 },
          use.format,
        );
      } catch {
        return fail(
          'firmware_integrity',
          'An exact firmware use failed stored asset verification.',
        );
      }
      verifiedAssets.add(stored.id);
    }
    uses.push({
      use: use.id,
      assetId: stored.id,
      originalSha256,
      decodedSha256,
      decodedBytes,
    });
  }
  if (current.definitionDigest) {
    const [previous] = await db.execute<(RowDataPacket & FirmwareUse)[]>(
      `SELECT use_id AS \`use\`, firmware_id AS assetId, LOWER(HEX(original_sha256)) AS originalSha256,
         LOWER(HEX(decoded_sha256)) AS decodedSha256, decoded_bytes AS decodedBytes
       FROM browser_hardware_construction_asset_uses
       WHERE profile_id = ? AND revision = ? AND tuple_id = ? FOR UPDATE`,
      key,
    );
    if (
      previous.length !== uses.length ||
      !uses.every((use) =>
        previous.some(
          (asset) =>
            asset.use === use.use &&
            asset.assetId === use.assetId &&
            asset.originalSha256 === use.originalSha256 &&
            asset.decodedSha256 === use.decodedSha256 &&
            asset.decodedBytes === use.decodedBytes,
        ),
      )
    )
      return fail(
        'attachment_conflict',
        'Previously attached firmware uses do not match the review.',
      );
    return false;
  }
  await db.execute('INSERT INTO browser_hardware_membership_construction VALUES (?, ?, ?, ?, ?)', [
    ...key,
    digest,
    receipt,
  ]);
  for (const use of uses) {
    await db.execute(
      `INSERT INTO browser_hardware_construction_asset_uses
       (profile_id, revision, tuple_id, definition_digest, use_id, firmware_id,
        original_sha256, decoded_sha256, decoded_bytes) VALUES (?, ?, ?, ?, ?, ?, UNHEX(?), UNHEX(?), ?)`,
      [
        ...key,
        digest,
        use.use,
        use.assetId,
        use.originalSha256,
        use.decodedSha256,
        use.decodedBytes,
      ],
    );
  }
  return true;
}
