CREATE TABLE firmware_library_assets (
  id CHAR(67) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
  state ENUM('available', 'archival', 'missing') NOT NULL,
  decoded_sha256 CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL UNIQUE,
  decoded_bytes INT UNSIGNED NULL,
  metadata JSON NOT NULL,
  revision INT UNSIGNED NOT NULL DEFAULT 1,
  CONSTRAINT chk_firmware_library_normalized CHECK (
    (state = 'available' AND decoded_sha256 IS NOT NULL AND decoded_bytes IS NOT NULL AND decoded_bytes BETWEEN 1 AND 524288)
    OR (state <> 'available' AND decoded_sha256 IS NULL AND decoded_bytes IS NULL)
  )
) ENGINE=InnoDB;

CREATE TABLE firmware_library_representations (
  asset_id CHAR(67) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  original_sha256 CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  format VARCHAR(20) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  original_bytes INT UNSIGNED NOT NULL,
  PRIMARY KEY (asset_id, original_sha256, format),
  KEY ix_firmware_library_original (original_sha256),
  CONSTRAINT fk_firmware_repr_asset FOREIGN KEY (asset_id) REFERENCES firmware_library_assets (id),
  CONSTRAINT chk_firmware_library_original CHECK (original_bytes BETWEEN 1 AND 524288)
) ENGINE=InnoDB;

CREATE TABLE firmware_library_sources (
  id CHAR(64) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
  asset_id CHAR(67) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  original_sha256 CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
  format VARCHAR(20) CHARACTER SET ascii COLLATE ascii_bin NULL,
  provenance JSON NOT NULL,
  KEY ix_firmware_library_source_asset (asset_id, original_sha256, format),
  CONSTRAINT fk_firmware_source_asset FOREIGN KEY (asset_id) REFERENCES firmware_library_assets (id),
  CONSTRAINT fk_firmware_source_representation FOREIGN KEY (asset_id, original_sha256, format)
    REFERENCES firmware_library_representations (asset_id, original_sha256, format),
  CONSTRAINT chk_firmware_library_source CHECK (
    (original_sha256 IS NULL AND format IS NULL) OR (original_sha256 IS NOT NULL AND format IS NOT NULL)
  )
) ENGINE=InnoDB;
