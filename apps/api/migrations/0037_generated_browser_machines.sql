CREATE TABLE browser_generated_definitions (
  definition_digest CHAR(64) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
  definition JSON NOT NULL,
  CONSTRAINT ck_generated_definition_size CHECK (OCTET_LENGTH(definition) BETWEEN 1 AND 131072)
) ENGINE=InnoDB;

CREATE TABLE browser_generated_vm_bindings (
  emulator_type VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  vm_name VARCHAR(64) CHARACTER SET ascii COLLATE ascii_general_ci NOT NULL,
  definition_digest CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  title VARCHAR(255) NOT NULL,
  preset_origin JSON NULL,
  blank_disk BOOLEAN NOT NULL,
  creation_sha256 CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  PRIMARY KEY (emulator_type, vm_name),
  CONSTRAINT fk_generated_vm FOREIGN KEY (emulator_type, vm_name)
    REFERENCES browser_vms (emulator_type, vm_name) ON DELETE CASCADE,
  CONSTRAINT fk_generated_definition FOREIGN KEY (definition_digest)
    REFERENCES browser_generated_definitions (definition_digest)
) ENGINE=InnoDB;

CREATE TABLE browser_generated_vm_firmware (
  emulator_type VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  vm_name VARCHAR(64) CHARACTER SET ascii COLLATE ascii_general_ci NOT NULL,
  use_id VARCHAR(48) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  asset_id CHAR(67) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  original_sha256 CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  format VARCHAR(20) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  PRIMARY KEY (emulator_type, vm_name, use_id),
  CONSTRAINT fk_generated_vm_firmware FOREIGN KEY (emulator_type, vm_name)
    REFERENCES browser_generated_vm_bindings (emulator_type, vm_name) ON DELETE CASCADE,
  CONSTRAINT fk_generated_vm_representation FOREIGN KEY (asset_id, original_sha256, format)
    REFERENCES firmware_library_representations (asset_id, original_sha256, format)
) ENGINE=InnoDB;

CREATE TRIGGER trg_generated_definition_immutable BEFORE UPDATE ON browser_generated_definitions FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Generated definitions are immutable';
CREATE TRIGGER trg_generated_binding_immutable BEFORE UPDATE ON browser_generated_vm_bindings FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Generated VM bindings are immutable';
CREATE TRIGGER trg_generated_firmware_immutable BEFORE UPDATE ON browser_generated_vm_firmware FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Generated VM firmware uses are immutable';
