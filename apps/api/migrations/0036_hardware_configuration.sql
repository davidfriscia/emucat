CREATE TABLE hardware_firmware_associations (
  emulator VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  route_digest CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  asset_id CHAR(67) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  original_sha256 CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  format VARCHAR(20) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  approved_by UUID NOT NULL,
  approved_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (emulator, route_digest, asset_id, original_sha256, format),
  CONSTRAINT fk_hardware_firmware_representation FOREIGN KEY (asset_id, original_sha256, format)
    REFERENCES firmware_library_representations (asset_id, original_sha256, format),
  CONSTRAINT fk_hardware_firmware_owner FOREIGN KEY (approved_by) REFERENCES users (id)
) ENGINE=InnoDB;

CREATE TABLE hardware_user_presets (
  id UUID PRIMARY KEY,
  owner_id UUID NOT NULL,
  active_revision INT UNSIGNED NOT NULL,
  KEY ix_hardware_user_preset_owner (owner_id, id),
  CONSTRAINT fk_hardware_user_preset_owner FOREIGN KEY (owner_id) REFERENCES users (id)
) ENGINE=InnoDB;

CREATE TABLE hardware_user_preset_revisions (
  preset_id UUID NOT NULL,
  revision INT UNSIGNED NOT NULL,
  name VARCHAR(120) NOT NULL,
  intent JSON NOT NULL,
  definition JSON NOT NULL,
  construction_digest CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (preset_id, revision),
  CONSTRAINT fk_hardware_preset_revision FOREIGN KEY (preset_id) REFERENCES hardware_user_presets (id)
) ENGINE=InnoDB;
