import type { PoolConnection } from 'mysql2/promise';

// The inventory's manufacturer field can be derived from its path. Require a
// matching source notice outside the system BIOS paths reviewed in 0038.
export async function reconcileFirmwareVendors(db: PoolConnection, assetIds: readonly string[]) {
  if (!assetIds.length) return;
  await db.execute(
    `UPDATE firmware_library_assets a
     JOIN (
       SELECT s.asset_id, MIN(v.vendor) AS vendor
       FROM firmware_library_sources s
       JOIN browser_firmware_assets f
         ON f.original_sha256 = s.original_sha256
         AND f.source_path = JSON_VALUE(s.provenance, '$.label')
       JOIN (
         SELECT f.id, TRIM(JSON_VALUE(f.evidence, '$.manufacturer')) AS vendor
         FROM browser_firmware_assets f
         WHERE f.source_path REGEXP '^machines/pcx86/[^/]+/[^/]+/rom/(bios/|BIOS-|[12][0-9]{3}-)'
            OR EXISTS (
              SELECT 1 FROM JSON_TABLE(
                f.evidence, '$.copyright_notices[*]' COLUMNS (notice VARCHAR(1024) PATH '$')
              ) n
              WHERE LOCATE(
                CONCAT(' ', TRIM(REGEXP_REPLACE(LOWER(JSON_VALUE(f.evidence, '$.manufacturer')), '[^[:alnum:]]+', ' ')), ' '),
                CONCAT(' ', TRIM(REGEXP_REPLACE(LOWER(n.notice), '[^[:alnum:]]+', ' ')), ' ')
              ) > 0
            )
         UNION ALL
         SELECT l.firmware_id, TRIM(JSON_VALUE(t.evidence, '$.manufacturer')) AS vendor
         FROM browser_hardware_tuple_firmware l
         JOIN browser_hardware_tuples t ON t.id = l.tuple_id
         JOIN browser_firmware_assets f ON f.id = l.firmware_id
         WHERE f.source_path REGEXP '^machines/pcx86/[^/]+/[^/]+/rom/(bios/|BIOS-|[12][0-9]{3}-)'
           AND LEFT(f.source_path, CHAR_LENGTH(CONCAT('machines/pcx86/', JSON_VALUE(t.evidence, '$.family'), '/')))
             = CONCAT('machines/pcx86/', JSON_VALUE(t.evidence, '$.family'), '/')
       ) v ON v.id = f.id
       WHERE s.asset_id IN (${assetIds.map(() => '?').join(', ')})
         AND JSON_VALUE(s.provenance, '$.kind') = 'repository'
         AND JSON_VALUE(s.provenance, '$.repository') = 'davidfriscia/pcjs'
         AND CHAR_LENGTH(v.vendor) BETWEEN 1 AND 120 AND v.vendor NOT REGEXP '[[:cntrl:]]'
       GROUP BY s.asset_id HAVING COUNT(DISTINCT BINARY LOWER(v.vendor)) = 1
     ) source ON source.asset_id = a.id
     SET a.metadata = JSON_SET(a.metadata, '$.vendor', source.vendor), a.revision = a.revision + 1
     WHERE a.revision = 1 AND JSON_VALUE(a.metadata, '$.vendor') IS NULL
       AND NOT EXISTS (
         SELECT 1 FROM firmware_library_sources user_source
         WHERE user_source.asset_id = a.id AND JSON_VALUE(user_source.provenance, '$.kind') IN ('upload', 'filesystem')
       )`,
    [...assetIds],
  );
}
