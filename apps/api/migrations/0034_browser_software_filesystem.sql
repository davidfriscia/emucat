-- One-time catalog reset. The pre-update checkpoint covers the legacy bytes.
-- Do not delete browser_reference_bindings or personal floppy provenance:
-- B2 install bytes and cloned personal images remain owned by those subsystems.
START TRANSACTION;
DELETE FROM browser_software_set_items;
DELETE FROM browser_software_records WHERE kind IN ('image', 'set');
DELETE FROM browser_software_records WHERE kind = 'distribution';
DELETE FROM browser_software_records WHERE kind = 'release';
DELETE FROM browser_software_records WHERE kind = 'title';
DELETE FROM browser_software_assets;
COMMIT;

ALTER TABLE browser_software_assets
  DROP CONSTRAINT ck_browser_software_asset,
  MODIFY size_bytes BIGINT UNSIGNED NOT NULL,
  ADD CONSTRAINT ck_browser_software_asset CHECK (
    sha256 REGEXP '^[0-9a-f]{64}$' AND size_bytes <= 8589934592
  );

ALTER TABLE browser_software_records DROP INDEX uq_browser_software_name;
ALTER TABLE browser_software_set_items ADD UNIQUE KEY uq_browser_software_image_item (image_id);

CREATE TABLE browser_software_locations (
  record_id VARCHAR(48) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  relative_path VARCHAR(805) COLLATE utf8mb4_bin NOT NULL,
  path_sha256 BINARY(32) AS (UNHEX(SHA2(relative_path, 256))) PERSISTENT,
  -- Directory records have no fingerprint or availability state.
  fingerprint JSON NULL,
  availability ENUM('available', 'orphaned', 'modified') NULL,
  diagnostic VARCHAR(24) CHARACTER SET ascii COLLATE ascii_bin NULL,
  first_seen DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  last_seen DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (record_id),
  UNIQUE KEY uq_browser_software_location_path (path_sha256),
  CONSTRAINT fk_browser_software_location_record FOREIGN KEY (record_id)
    REFERENCES browser_software_records (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_uca1400_ai_ci;

CREATE TABLE browser_software_scans (
  id UUID NOT NULL,
  trigger_source ENUM('manual', 'scheduled') NOT NULL,
  scheduled_day DATE NULL,
  started_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  ended_at DATETIME(3) NULL,
  status ENUM('running', 'completed', 'partial', 'failed') NOT NULL,
  report JSON NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_browser_software_scheduled_day (scheduled_day),
  KEY ix_browser_software_scan_start (started_at, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_uca1400_ai_ci;

CREATE TABLE browser_software_scan_settings (
  id TINYINT UNSIGNED NOT NULL PRIMARY KEY CHECK (id = 1),
  enabled BOOLEAN NOT NULL,
  local_time CHAR(5) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  time_zone VARCHAR(80) CHARACTER SET ascii COLLATE ascii_bin NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_uca1400_ai_ci;

INSERT INTO browser_software_scan_settings (id, enabled, local_time, time_zone)
VALUES (1, TRUE, '04:00', 'Europe/Rome');
