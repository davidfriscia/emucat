CREATE TABLE browser_hardware_imports (
  package_sha256 CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  source_commit CHAR(40) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  preview JSON NOT NULL,
  imported_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (package_sha256),
  UNIQUE KEY uq_hardware_import_commit (source_commit)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_uca1400_ai_ci;

CREATE TABLE browser_hardware_inventory (
  package_sha256 CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  document VARCHAR(48) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  evidence JSON NOT NULL,
  PRIMARY KEY (package_sha256, document),
  CONSTRAINT fk_hardware_inventory_import FOREIGN KEY (package_sha256)
    REFERENCES browser_hardware_imports (package_sha256)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_uca1400_ai_ci;

CREATE TABLE browser_hardware_profiles (
  id VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  package_sha256 CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  family VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  evidence JSON NOT NULL,
  PRIMARY KEY (id),
  CONSTRAINT fk_hardware_profiles_import FOREIGN KEY (package_sha256)
    REFERENCES browser_hardware_imports (package_sha256)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_uca1400_ai_ci;

CREATE TABLE browser_hardware_tuples (
  id VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  profile_id VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  qualification ENUM('inventoried', 'experimental', 'validated', 'unsupported') NOT NULL,
  runtime_sha256 CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
  launch_config JSON NULL,
  evidence JSON NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_hardware_tuple_profile (profile_id, id),
  CONSTRAINT fk_hardware_tuple_profile FOREIGN KEY (profile_id) REFERENCES browser_hardware_profiles (id),
  CONSTRAINT ck_hardware_tuple_qualification CHECK (
    (qualification = 'validated' AND id = 'config-f8611ecfdd546471bc08'
      AND runtime_sha256 IS NOT NULL AND launch_config IS NOT NULL)
    OR (qualification <> 'validated' AND runtime_sha256 IS NULL AND launch_config IS NULL)
  )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_uca1400_ai_ci;

CREATE TABLE browser_hardware_revisions (
  profile_id VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  revision INT UNSIGNED NOT NULL,
  title VARCHAR(160) NOT NULL,
  state ENUM('draft', 'published', 'retired') NOT NULL DEFAULT 'draft',
  default_tuple_id VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (profile_id, revision),
  CONSTRAINT fk_hardware_revision_profile FOREIGN KEY (profile_id) REFERENCES browser_hardware_profiles (id),
  CONSTRAINT fk_hardware_default_tuple FOREIGN KEY (profile_id, default_tuple_id)
    REFERENCES browser_hardware_tuples (profile_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_uca1400_ai_ci;

CREATE TABLE browser_hardware_revision_tuples (
  profile_id VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  revision INT UNSIGNED NOT NULL,
  tuple_id VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  PRIMARY KEY (profile_id, revision, tuple_id),
  CONSTRAINT fk_hardware_selected_revision FOREIGN KEY (profile_id, revision)
    REFERENCES browser_hardware_revisions (profile_id, revision),
  CONSTRAINT fk_hardware_selected_tuple FOREIGN KEY (profile_id, tuple_id)
    REFERENCES browser_hardware_tuples (profile_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_uca1400_ai_ci;

CREATE TRIGGER trg_hardware_revision_immutable BEFORE UPDATE ON browser_hardware_revisions FOR EACH ROW
BEGIN
  IF NOT (OLD.profile_id <=> NEW.profile_id AND OLD.revision <=> NEW.revision
      AND OLD.created_at <=> NEW.created_at) OR
      ((OLD.state <> 'draft' OR NEW.state <> 'draft') AND
        NOT (BINARY OLD.title <=> BINARY NEW.title AND OLD.default_tuple_id <=> NEW.default_tuple_id)) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Hardware revision content is immutable';
  END IF;
  IF OLD.state <> NEW.state AND NOT (
      (OLD.state = 'draft' AND NEW.state = 'published') OR
      (OLD.state = 'published' AND NEW.state = 'retired')) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Invalid hardware revision transition';
  END IF;
  IF NEW.state = 'published' AND NOT EXISTS(
      SELECT 1 FROM browser_hardware_revision_tuples
      WHERE profile_id = OLD.profile_id AND revision = OLD.revision AND tuple_id = NEW.default_tuple_id) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Hardware revision must contain its default tuple';
  END IF;
END;

CREATE TRIGGER trg_hardware_revision_kept BEFORE DELETE ON browser_hardware_revisions FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Hardware revisions cannot be deleted';

CREATE TRIGGER trg_hardware_tuple_added_in_draft BEFORE INSERT ON browser_hardware_revision_tuples FOR EACH ROW
BEGIN
  IF NOT EXISTS(
      SELECT 1 FROM browser_hardware_revisions
      WHERE profile_id = NEW.profile_id AND revision = NEW.revision AND state = 'draft') THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Only a draft hardware revision accepts tuple associations';
  END IF;
END;

CREATE TRIGGER trg_hardware_tuple_selection_immutable BEFORE UPDATE ON browser_hardware_revision_tuples FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Hardware revision tuple selections are immutable';

CREATE TRIGGER trg_hardware_tuple_selection_kept BEFORE DELETE ON browser_hardware_revision_tuples FOR EACH ROW
BEGIN
  IF NOT EXISTS(
      SELECT 1 FROM browser_hardware_revisions
      WHERE profile_id = OLD.profile_id AND revision = OLD.revision AND state = 'draft') THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Only a draft hardware revision may remove tuple associations';
  END IF;
END;

CREATE TABLE browser_firmware_assets (
  id VARCHAR(41) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  package_sha256 CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  source_path VARCHAR(512) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  original_sha256 CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
  original_bytes INT UNSIGNED NULL,
  decoded_sha256 CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
  decoded_bytes INT UNSIGNED NULL,
  retired BOOLEAN NOT NULL DEFAULT FALSE,
  evidence JSON NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_firmware_asset_source (package_sha256, source_path),
  CONSTRAINT fk_firmware_asset_import FOREIGN KEY (package_sha256) REFERENCES browser_hardware_imports (package_sha256),
  CONSTRAINT ck_firmware_asset_sizes CHECK (
    ((original_sha256 IS NULL AND original_bytes IS NULL) OR
      (original_sha256 IS NOT NULL AND original_bytes IS NOT NULL AND original_bytes BETWEEN 1 AND 524288))
    AND ((decoded_sha256 IS NULL AND decoded_bytes IS NULL) OR
      (decoded_sha256 IS NOT NULL AND decoded_bytes IS NOT NULL AND decoded_bytes BETWEEN 1 AND 524288))
  )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_uca1400_ai_ci;

CREATE TABLE browser_hardware_tuple_firmware (
  tuple_id VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  firmware_id VARCHAR(41) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  ordinal SMALLINT UNSIGNED NOT NULL,
  PRIMARY KEY (tuple_id, ordinal),
  UNIQUE KEY uq_tuple_firmware_asset (tuple_id, firmware_id),
  CONSTRAINT fk_hardware_firmware_tuple FOREIGN KEY (tuple_id) REFERENCES browser_hardware_tuples (id),
  CONSTRAINT fk_hardware_firmware_asset FOREIGN KEY (firmware_id) REFERENCES browser_firmware_assets (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_uca1400_ai_ci;

CREATE TABLE browser_disk_templates (
  id VARCHAR(24) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  package_sha256 CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  controller ENUM('AT', 'XT', 'COMPAQ') NOT NULL,
  drive_type TINYINT UNSIGNED NOT NULL,
  cylinders SMALLINT UNSIGNED NOT NULL,
  heads TINYINT UNSIGNED NOT NULL,
  sectors_per_track TINYINT UNSIGNED NOT NULL,
  bytes_per_sector SMALLINT UNSIGNED NOT NULL,
  logical_bytes INT UNSIGNED NOT NULL,
  retired BOOLEAN NOT NULL DEFAULT FALSE,
  evidence JSON NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_disk_controller_type (controller, drive_type),
  CONSTRAINT fk_disk_template_import FOREIGN KEY (package_sha256) REFERENCES browser_hardware_imports (package_sha256),
  CONSTRAINT ck_disk_geometry_exact CHECK (
    logical_bytes BETWEEN 1 AND 536870912 AND bytes_per_sector BETWEEN 1 AND 4096
    AND logical_bytes = cylinders * heads * sectors_per_track * bytes_per_sector
  )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_uca1400_ai_ci;

CREATE TABLE browser_hardware_tuple_disks (
  tuple_id VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  controller_index SMALLINT UNSIGNED NOT NULL,
  drive_index SMALLINT UNSIGNED NOT NULL,
  disk_id VARCHAR(24) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  PRIMARY KEY (tuple_id, controller_index, drive_index),
  CONSTRAINT fk_hardware_disk_tuple FOREIGN KEY (tuple_id) REFERENCES browser_hardware_tuples (id),
  CONSTRAINT fk_hardware_disk_template FOREIGN KEY (disk_id) REFERENCES browser_disk_templates (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_uca1400_ai_ci;

CREATE TABLE browser_firmware_reference_assets (
  firmware_id VARCHAR(41) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  reference_role ENUM('bios', 'cga') NOT NULL,
  decoded_sha256 CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  PRIMARY KEY (firmware_id),
  UNIQUE KEY uq_browser_firmware_reference_role (reference_role),
  CONSTRAINT fk_browser_firmware_reference_asset FOREIGN KEY (firmware_id) REFERENCES browser_firmware_assets (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_uca1400_ai_ci;
