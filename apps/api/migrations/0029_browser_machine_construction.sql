CREATE TABLE browser_machine_construction_imports (
  package_digest BINARY(32) NOT NULL,
  source_revision CHAR(40) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  compiler_version VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  imported_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (package_digest)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_uca1400_ai_ci;

CREATE TABLE browser_machine_construction_definitions (
  definition_digest BINARY(32) NOT NULL,
  schema_version SMALLINT UNSIGNED NOT NULL,
  engine_revision CHAR(40) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  compiler_version VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  source_provenance JSON NOT NULL,
  required_capabilities JSON NOT NULL,
  canonical_content MEDIUMBLOB NOT NULL,
  PRIMARY KEY (definition_digest),
  CONSTRAINT ck_construction_content CHECK (OCTET_LENGTH(canonical_content) BETWEEN 1 AND 131072)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_uca1400_ai_ci;

CREATE TABLE browser_machine_construction_import_definitions (
  package_digest BINARY(32) NOT NULL,
  definition_digest BINARY(32) NOT NULL,
  PRIMARY KEY (package_digest, definition_digest),
  CONSTRAINT fk_construction_receipt FOREIGN KEY (package_digest)
    REFERENCES browser_machine_construction_imports (package_digest),
  CONSTRAINT fk_construction_import_definition FOREIGN KEY (definition_digest)
    REFERENCES browser_machine_construction_definitions (definition_digest)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_uca1400_ai_ci;

CREATE TABLE browser_machine_construction_lifecycle (
  definition_digest BINARY(32) NOT NULL,
  retired_at DATETIME(3) NULL,
  PRIMARY KEY (definition_digest),
  CONSTRAINT fk_construction_lifecycle FOREIGN KEY (definition_digest)
    REFERENCES browser_machine_construction_definitions (definition_digest)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_uca1400_ai_ci;

CREATE TABLE browser_hardware_membership_construction (
  profile_id VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  revision INT UNSIGNED NOT NULL,
  tuple_id VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  definition_digest BINARY(32) NOT NULL,
  package_digest BINARY(32) NOT NULL,
  PRIMARY KEY (profile_id, revision, tuple_id),
  UNIQUE KEY uq_construction_membership_definition (profile_id, revision, tuple_id, definition_digest),
  CONSTRAINT fk_construction_tuple_membership FOREIGN KEY (profile_id, revision, tuple_id)
    REFERENCES browser_hardware_revision_tuples (profile_id, revision, tuple_id),
  CONSTRAINT fk_construction_membership_receipt FOREIGN KEY (package_digest, definition_digest)
    REFERENCES browser_machine_construction_import_definitions (package_digest, definition_digest)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_uca1400_ai_ci;

CREATE TABLE browser_hardware_construction_asset_uses (
  profile_id VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  revision INT UNSIGNED NOT NULL,
  tuple_id VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  definition_digest BINARY(32) NOT NULL,
  use_id VARCHAR(48) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  firmware_id VARCHAR(41) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  original_sha256 BINARY(32) NOT NULL,
  decoded_sha256 BINARY(32) NOT NULL,
  decoded_bytes INT UNSIGNED NOT NULL,
  PRIMARY KEY (profile_id, revision, tuple_id, definition_digest, use_id),
  CONSTRAINT fk_construction_asset_membership FOREIGN KEY (profile_id, revision, tuple_id, definition_digest)
    REFERENCES browser_hardware_membership_construction (profile_id, revision, tuple_id, definition_digest),
  CONSTRAINT fk_construction_asset_tuple_firmware FOREIGN KEY (tuple_id, firmware_id)
    REFERENCES browser_hardware_tuple_firmware (tuple_id, firmware_id),
  CONSTRAINT ck_construction_asset_length CHECK (decoded_bytes BETWEEN 1 AND 524288)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_uca1400_ai_ci;

ALTER TABLE browser_vm_hardware
  ADD UNIQUE KEY uq_browser_vm_hardware_membership (emulator_type, vm_name, profile_id, revision, tuple_id);

CREATE TABLE browser_vm_construction_binding (
  emulator_type VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  vm_name VARCHAR(64) CHARACTER SET ascii COLLATE ascii_general_ci NOT NULL,
  profile_id VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  revision INT UNSIGNED NOT NULL,
  tuple_id VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  definition_digest BINARY(32) NOT NULL,
  PRIMARY KEY (emulator_type, vm_name),
  CONSTRAINT fk_construction_vm_hardware FOREIGN KEY (emulator_type, vm_name, profile_id, revision, tuple_id)
    REFERENCES browser_vm_hardware (emulator_type, vm_name, profile_id, revision, tuple_id) ON DELETE CASCADE,
  CONSTRAINT fk_construction_vm_membership FOREIGN KEY (profile_id, revision, tuple_id, definition_digest)
    REFERENCES browser_hardware_membership_construction (profile_id, revision, tuple_id, definition_digest)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_uca1400_ai_ci;

CREATE TRIGGER trg_construction_definition_immutable BEFORE UPDATE ON browser_machine_construction_definitions FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Machine construction definitions are immutable';
CREATE TRIGGER trg_construction_definition_kept BEFORE DELETE ON browser_machine_construction_definitions FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Machine construction definitions cannot be deleted';
CREATE TRIGGER trg_construction_membership_immutable BEFORE UPDATE ON browser_hardware_membership_construction FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Machine construction memberships are immutable';
CREATE TRIGGER trg_construction_membership_kept BEFORE DELETE ON browser_hardware_membership_construction FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Machine construction memberships cannot be deleted';
CREATE TRIGGER trg_construction_asset_use_immutable BEFORE UPDATE ON browser_hardware_construction_asset_uses FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Machine construction firmware uses are immutable';
CREATE TRIGGER trg_construction_asset_use_kept BEFORE DELETE ON browser_hardware_construction_asset_uses FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Machine construction firmware uses cannot be deleted';
CREATE TRIGGER trg_construction_vm_immutable BEFORE UPDATE ON browser_vm_construction_binding FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Browser VM construction bindings are immutable';
CREATE TRIGGER trg_construction_vm_kept BEFORE DELETE ON browser_vm_construction_binding FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Delete the browser VM hardware binding instead';
