CREATE TABLE browser_software_assets (
  sha256 VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  size_bytes INT UNSIGNED NOT NULL,
  PRIMARY KEY (sha256),
  CONSTRAINT ck_browser_software_asset CHECK (
    sha256 REGEXP '^[0-9a-f]{64}$' AND size_bytes BETWEEN 1 AND 2097152
  )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_uca1400_ai_ci;

CREATE TABLE browser_software_records (
  id VARCHAR(48) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  kind VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  parent_id VARCHAR(48) CHARACTER SET ascii COLLATE ascii_bin NULL,
  parent_kind VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NULL,
  parent_scope VARCHAR(48) CHARACTER SET ascii COLLATE ascii_bin
    AS (COALESCE(parent_id, '')) PERSISTENT,
  name VARCHAR(160) NOT NULL,
  status ENUM('draft', 'published', 'retired') NOT NULL,
  revision INT UNSIGNED NOT NULL DEFAULT 1,
  metadata JSON NOT NULL,
  asset_sha256 VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
  name_asset_scope VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin
    AS (COALESCE(asset_sha256, '')) PERSISTENT,
  is_reference TINYINT UNSIGNED AS (LEFT(id, 3) = 'b2-') PERSISTENT,
  format VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin
    AS (JSON_UNQUOTE(JSON_EXTRACT(metadata, '$.format'))) PERSISTENT,
  language VARCHAR(120) AS (JSON_UNQUOTE(JSON_EXTRACT(metadata, '$.language'))) PERSISTENT,
  PRIMARY KEY (id),
  UNIQUE KEY uq_browser_software_record_kind (id, kind),
  UNIQUE KEY uq_browser_software_name (kind, parent_scope, name, name_asset_scope, is_reference),
  KEY ix_browser_software_parent (parent_id, parent_kind),
  KEY ix_browser_software_status (status, name, id),
  KEY ix_browser_software_format (format, name, id),
  KEY ix_browser_software_language (language, name, id),
  CONSTRAINT fk_browser_software_parent FOREIGN KEY (parent_id, parent_kind)
    REFERENCES browser_software_records (id, kind),
  CONSTRAINT fk_browser_software_asset FOREIGN KEY (asset_sha256)
    REFERENCES browser_software_assets (sha256),
  CONSTRAINT ck_browser_software_parent CHECK (
    (kind IN ('title', 'image') AND parent_id IS NULL AND parent_kind IS NULL)
    OR (parent_id IS NOT NULL AND parent_kind IS NOT NULL AND
      ((kind = 'release' AND parent_kind = 'title')
       OR (kind = 'distribution' AND parent_kind = 'release')
       OR (kind = 'set' AND parent_kind = 'distribution')))
  ),
  CONSTRAINT ck_browser_software_record_asset CHECK (
    (kind = 'image' AND asset_sha256 IS NOT NULL) OR (kind <> 'image' AND asset_sha256 IS NULL)
  )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_uca1400_ai_ci;

CREATE TABLE browser_software_set_items (
  id VARCHAR(48) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  set_id VARCHAR(48) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  set_kind VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'set',
  image_id VARCHAR(48) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  image_kind VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'image',
  ordinal SMALLINT UNSIGNED NOT NULL,
  label VARCHAR(160) NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_browser_software_ordinal (set_id, ordinal),
  UNIQUE KEY uq_browser_software_set_image (set_id, image_id),
  KEY ix_browser_software_image (image_id, image_kind),
  CONSTRAINT fk_browser_software_set FOREIGN KEY (set_id, set_kind)
    REFERENCES browser_software_records (id, kind),
  CONSTRAINT fk_browser_software_image FOREIGN KEY (image_id, image_kind)
    REFERENCES browser_software_records (id, kind),
  CONSTRAINT ck_browser_software_item CHECK (
    set_kind = 'set' AND image_kind = 'image' AND ordinal BETWEEN 1 AND 100
  )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_uca1400_ai_ci;
