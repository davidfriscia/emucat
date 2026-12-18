CREATE TABLE browser_generated_hardware_revisions (
  vm_id UUID NOT NULL,
  revision INT UNSIGNED NOT NULL,
  definition_digest CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  title VARCHAR(255) NOT NULL,
  intent JSON NOT NULL,
  disk_attached BOOLEAN NOT NULL,
  restored_from INT UNSIGNED NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (vm_id, revision),
  CONSTRAINT fk_generated_revision_vm FOREIGN KEY (vm_id) REFERENCES browser_vms (storage_id) ON DELETE CASCADE,
  CONSTRAINT fk_generated_revision_definition FOREIGN KEY (definition_digest)
    REFERENCES browser_generated_definitions (definition_digest),
  CONSTRAINT ck_generated_revision CHECK (revision >= 2 AND OCTET_LENGTH(intent) <= 16384)
) ENGINE=InnoDB;

CREATE TABLE browser_generated_revision_firmware (
  vm_id UUID NOT NULL,
  revision INT UNSIGNED NOT NULL,
  use_id VARCHAR(48) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  asset_id CHAR(67) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  original_sha256 CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  format VARCHAR(20) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  PRIMARY KEY (vm_id, revision, use_id),
  CONSTRAINT fk_generated_revision_firmware FOREIGN KEY (vm_id, revision)
    REFERENCES browser_generated_hardware_revisions (vm_id, revision) ON DELETE CASCADE,
  CONSTRAINT fk_generated_revision_representation FOREIGN KEY (asset_id, original_sha256, format)
    REFERENCES firmware_library_representations (asset_id, original_sha256, format)
) ENGINE=InnoDB;

CREATE TABLE browser_generated_workbench_leases (
  vm_id UUID NOT NULL PRIMARY KEY,
  token UUID NOT NULL,
  epoch INT UNSIGNED NOT NULL,
  expires_at DATETIME(3) NOT NULL,
  CONSTRAINT fk_generated_lease_vm FOREIGN KEY (vm_id) REFERENCES browser_vms (storage_id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE browser_generated_disk_writes (
  vm_id UUID NOT NULL,
  token UUID NOT NULL,
  expires_at DATETIME(3) NOT NULL,
  PRIMARY KEY (vm_id, token),
  CONSTRAINT fk_generated_disk_write_vm FOREIGN KEY (vm_id) REFERENCES browser_vms (storage_id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TRIGGER trg_generated_revision_immutable BEFORE UPDATE ON browser_generated_hardware_revisions FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Generated hardware revisions are immutable';
CREATE TRIGGER trg_generated_revision_firmware_immutable BEFORE UPDATE ON browser_generated_revision_firmware FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Generated hardware revision firmware is immutable';
