import { canonicalPcx86Json, pcx86Revision, pcx86Sha256 } from '@emucat/contracts';
import type { Pool, RowDataPacket } from 'mysql2/promise';
import { z } from 'zod';
import {
  diskIdSchema,
  profileIdSchema,
  romFormat,
  tupleIdSchema,
} from '../browser-library/hardware/package.js';
import { pcx86CrosswalkMembershipSchema } from './crosswalk.js';
import { sha256, SourceFailure } from './source.js';

const MAX_ROWS = 16_384;
const PAGE_SIZE = 256;
export const MAX_INVENTORY_SNAPSHOT = 16 * 1024 * 1024;
const positive = z.number().int().positive();
const sourcePath = z.string().min(1).max(512);
const retired = z.union([z.literal(0), z.literal(1)]);
const bodySchema = z.strictObject({
  format: z.literal('emucat.pcx86.catalog-snapshot'),
  version: z.literal(1),
  imports: z
    .array(z.strictObject({ packageSha256: pcx86Sha256, sourceRevision: pcx86Revision }))
    .max(MAX_ROWS),
  tuples: z
    .array(
      z.strictObject({
        tupleId: tupleIdSchema,
        profileId: profileIdSchema,
        evidenceSha256: pcx86Sha256,
        sourceRevision: pcx86Revision,
        sourceRoot: sourcePath.nullable(),
        qualification: z.enum(['inventoried', 'experimental', 'validated', 'unsupported']),
      }),
    )
    .max(MAX_ROWS),
  memberships: z
    .array(
      pcx86CrosswalkMembershipSchema.extend({
        state: z.enum(['draft', 'published', 'retired']),
        attachedDigest: pcx86Sha256.nullable(),
      }),
    )
    .max(MAX_ROWS),
  firmware: z
    .array(
      z.strictObject({
        tupleId: tupleIdSchema,
        assetId: z.string().regex(/^firmware-[0-9a-f]{32}$/),
        ordinal: z.number().int().nonnegative(),
        sourcePath,
        sourceRevision: pcx86Revision,
        format: romFormat.nullable(),
        originalSha256: pcx86Sha256.nullable(),
        originalBytes: positive.nullable(),
        decodedSha256: pcx86Sha256.nullable(),
        decodedBytes: positive.nullable(),
        retired,
      }),
    )
    .max(MAX_ROWS),
  disks: z
    .array(
      z.strictObject({
        tupleId: tupleIdSchema,
        controllerIndex: z.number().int().nonnegative(),
        slot: z.number().int().nonnegative(),
        templateId: diskIdSchema,
        table: z.enum(['XT', 'AT', 'COMPAQ']),
        type: z.number().int().nonnegative(),
        chs: z.tuple([positive, positive, positive, positive]),
        retired,
      }),
    )
    .max(MAX_ROWS),
});
const snapshotSchema = bodySchema.extend({ snapshotSha256: pcx86Sha256 });
export type InventorySnapshot = z.infer<typeof snapshotSchema>;

export function verifyInventorySnapshot(raw: unknown): InventorySnapshot {
  const parsed = snapshotSchema.safeParse(raw);
  if (!parsed.success)
    throw new SourceFailure('invalid_snapshot', 'Invalid catalog snapshot shape.');
  const { snapshotSha256, ...body } = parsed.data;
  if (sha256(canonicalPcx86Json(body)) !== snapshotSha256)
    throw new SourceFailure('invalid_snapshot', 'Catalog snapshot digest mismatch.');
  return parsed.data;
}

export async function exportInventorySnapshot(pool: Pool): Promise<InventorySnapshot> {
  const db = await pool.getConnection();
  let reusable = false;
  try {
    await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
    await db.query('START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY');
    async function scan<T extends RowDataPacket>(sql: string) {
      const rows: T[] = [];
      for (;;) {
        const [page] = await db.execute<T[]>(`${sql} LIMIT ? OFFSET ?`, [PAGE_SIZE, rows.length]);
        if (rows.length + page.length > MAX_ROWS)
          throw new SourceFailure('snapshot_limit', 'Catalog snapshot exceeds its row limit.');
        rows.push(...page);
        if (page.length < PAGE_SIZE) return rows;
      }
    }
    const imports =
      await scan(`SELECT package_sha256 AS packageSha256, source_commit AS sourceRevision
      FROM browser_hardware_imports ORDER BY package_sha256`);
    const tuples = await scan(`SELECT t.id AS tupleId, t.profile_id AS profileId, t.qualification,
      SHA2(CAST(t.evidence AS BINARY), 256) AS evidenceSha256,
      COALESCE(JSON_VALUE(t.evidence, '$.sourceCommit'), i.source_commit) AS sourceRevision,
      JSON_VALUE(t.evidence, '$.source') AS sourceRoot
      FROM browser_hardware_tuples t
      JOIN browser_hardware_profiles p ON p.id = t.profile_id
      JOIN browser_hardware_imports i ON i.package_sha256 = p.package_sha256 ORDER BY t.id`);
    const memberships =
      await scan(`SELECT rt.profile_id AS profileId, rt.revision, rt.tuple_id AS tupleId,
      r.state, LOWER(HEX(c.definition_digest)) AS attachedDigest
      FROM browser_hardware_revision_tuples rt
      JOIN browser_hardware_revisions r ON r.profile_id = rt.profile_id AND r.revision = rt.revision
      LEFT JOIN browser_hardware_membership_construction c
        ON c.profile_id = rt.profile_id AND c.revision = rt.revision AND c.tuple_id = rt.tuple_id
      ORDER BY rt.profile_id, rt.revision, rt.tuple_id`);
    const firmware = await scan(`SELECT tf.tuple_id AS tupleId, tf.ordinal, f.id AS assetId,
      f.source_path AS sourcePath, i.source_commit AS sourceRevision, f.retired,
      JSON_VALUE(f.evidence, '$.format') AS format, f.original_sha256 AS originalSha256,
      f.original_bytes AS originalBytes, f.decoded_sha256 AS decodedSha256, f.decoded_bytes AS decodedBytes
      FROM browser_hardware_tuple_firmware tf
      JOIN browser_firmware_assets f ON f.id = tf.firmware_id
      JOIN browser_hardware_imports i ON i.package_sha256 = f.package_sha256
      ORDER BY tf.tuple_id, tf.ordinal`);
    const diskRows = await scan<
      RowDataPacket &
        Omit<InventorySnapshot['disks'][number], 'chs'> & {
          cylinders: number;
          heads: number;
          sectors: number;
          sectorBytes: number;
        }
    >(`SELECT td.tuple_id AS tupleId, td.controller_index AS controllerIndex,
      td.drive_index AS slot, d.id AS templateId, d.controller AS \`table\`, d.drive_type AS \`type\`,
      d.cylinders, d.heads, d.sectors_per_track AS sectors, d.bytes_per_sector AS sectorBytes,
      d.retired FROM browser_hardware_tuple_disks td
      JOIN browser_disk_templates d ON d.id = td.disk_id
      ORDER BY td.tuple_id, td.controller_index, td.drive_index`);
    const disks = diskRows.map(({ cylinders, heads, sectors, sectorBytes, ...disk }) => ({
      ...disk,
      chs: [cylinders, heads, sectors, sectorBytes],
    }));
    const body = bodySchema.parse({
      format: 'emucat.pcx86.catalog-snapshot',
      version: 1,
      imports,
      tuples,
      memberships,
      firmware,
      disks,
    });
    const snapshot = { ...body, snapshotSha256: sha256(canonicalPcx86Json(body)) };
    if (Buffer.byteLength(JSON.stringify(snapshot)) > MAX_INVENTORY_SNAPSHOT)
      throw new SourceFailure('snapshot_limit', 'Catalog snapshot exceeds its byte limit.');
    await db.rollback();
    reusable = true;
    return snapshot;
  } finally {
    if (reusable) db.release();
    else db.destroy();
  }
}
