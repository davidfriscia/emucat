-- Backfill only unedited records with unambiguous exact-source evidence. A machine's
-- manufacturer is not evidence for a third-party option ROM, font, or controller ROM.
UPDATE firmware_library_assets a
JOIN (
  SELECT s.asset_id, MIN(v.vendor) AS vendor
  FROM firmware_library_sources s
  JOIN browser_firmware_assets f
    ON f.original_sha256 = s.original_sha256
    AND f.source_path = JSON_VALUE(s.provenance, '$.label')
  JOIN (
    SELECT f.id, TRIM(JSON_VALUE(f.evidence, '$.manufacturer')) AS vendor
    FROM browser_firmware_assets f
    UNION ALL
    SELECT l.firmware_id, TRIM(JSON_VALUE(t.evidence, '$.manufacturer')) AS vendor
    FROM browser_hardware_tuple_firmware l
    JOIN browser_hardware_tuples t ON t.id = l.tuple_id
    JOIN browser_firmware_assets f ON f.id = l.firmware_id
    WHERE f.source_path REGEXP '^machines/pcx86/[^/]+/[^/]+/rom/(bios/|BIOS-|[12][0-9]{3}-)'
      AND LEFT(f.source_path, CHAR_LENGTH(CONCAT('machines/pcx86/', JSON_VALUE(t.evidence, '$.family'), '/')))
        = CONCAT('machines/pcx86/', JSON_VALUE(t.evidence, '$.family'), '/')
  ) v ON v.id = f.id
  WHERE JSON_VALUE(s.provenance, '$.kind') = 'repository'
    AND JSON_VALUE(s.provenance, '$.repository') = 'davidfriscia/pcjs'
    AND CHAR_LENGTH(v.vendor) BETWEEN 1 AND 120 AND v.vendor NOT REGEXP '[[:cntrl:]]'
  GROUP BY s.asset_id HAVING COUNT(DISTINCT BINARY LOWER(v.vendor)) = 1
) source ON source.asset_id = a.id
SET a.metadata = JSON_SET(a.metadata, '$.vendor', source.vendor), a.revision = a.revision + 1
WHERE a.revision = 1 AND JSON_VALUE(a.metadata, '$.vendor') IS NULL
  AND NOT EXISTS (
    SELECT 1 FROM firmware_library_sources user_source
    WHERE user_source.asset_id = a.id AND JSON_VALUE(user_source.provenance, '$.kind') IN ('upload', 'filesystem')
  );
