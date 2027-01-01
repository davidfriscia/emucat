ALTER TABLE vm_versions
  ADD COLUMN published_86box_release VARCHAR(63) CHARACTER SET ascii COLLATE ascii_bin NULL;

CREATE TABLE archived_86box_cfg (
  version_id UUID NOT NULL PRIMARY KEY,
  cfg_bytes MEDIUMBLOB NOT NULL,
  cfg_sha256 CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  manifest_sha256 CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  registered_manifest BOOLEAN NOT NULL,
  acquired_at DATETIME(3) NOT NULL,
  CONSTRAINT fk_archived_86box_cfg_version FOREIGN KEY (version_id) REFERENCES vm_versions(id) ON DELETE CASCADE,
  CONSTRAINT ck_archived_86box_cfg_size CHECK (OCTET_LENGTH(cfg_bytes) <= 1048576)
) ENGINE=InnoDB;

CREATE TRIGGER trg_archived_86box_cfg_deleted AFTER UPDATE ON vm_version_deletions FOR EACH ROW
DELETE FROM archived_86box_cfg
WHERE version_id = NEW.version_id AND NEW.state = 'deleted' AND OLD.state <> 'deleted';
