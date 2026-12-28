CREATE TABLE agent_archive_cache_cleanup (
  id UUID NOT NULL PRIMARY KEY DEFAULT (UUID()),
  agent_id UUID NOT NULL REFERENCES agents(id),
  version_id UUID NOT NULL,
  archive_sha256 CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  reservation_id UUID NULL REFERENCES vm_deletion_reservations(id),
  confirmed_at DATETIME(3) NULL,
  retired_at DATETIME(3) NULL,
  retired_by_user_id UUID NULL REFERENCES users(id),
  retirement_reason VARCHAR(255) NULL,
  next_attempt_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  last_error VARCHAR(32) NULL,
  UNIQUE KEY uq_agent_archive_cache_identity (agent_id, version_id, archive_sha256),
  KEY ix_agent_archive_cache_due (agent_id, confirmed_at, retired_at, next_attempt_at),
  KEY ix_agent_archive_cache_reservation (reservation_id, confirmed_at, retired_at)
) ENGINE=InnoDB;

-- Record invalidation in the version transaction, but expand it outside that transaction:
-- restores lock agents before versions, and the expansion acquires shared agent locks.
CREATE TABLE archive_cache_invalidation (
  version_id UUID NOT NULL,
  archive_sha256 CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  PRIMARY KEY (version_id, archive_sha256)
) ENGINE=InnoDB;

CREATE TRIGGER trg_cache_archive_tombstoned AFTER INSERT ON vm_version_deletions FOR EACH ROW
  INSERT INTO archive_cache_invalidation (version_id, archive_sha256)
  SELECT NEW.version_id, NEW.archive_sha256 FROM DUAL
  WHERE NEW.vm_deletion_id IS NULL AND NEW.emulator_type IN ('86box', 'qemu')
  ON DUPLICATE KEY UPDATE version_id = archive_cache_invalidation.version_id;

CREATE TRIGGER trg_cache_archive_retired AFTER UPDATE ON vm_versions FOR EACH ROW
  INSERT INTO archive_cache_invalidation (version_id, archive_sha256)
  SELECT NEW.id, NEW.archive_sha256 FROM DUAL
  WHERE OLD.retired_at IS NULL AND NEW.retired_at IS NOT NULL
    AND NEW.emulator_type IN ('86box', 'qemu')
  ON DUPLICATE KEY UPDATE version_id = archive_cache_invalidation.version_id;

-- A previously associated Agent can still have a ZIP after reassignment or a temporary restore.
-- Pairing is the durable coverage boundary; the command never grants access to archive bytes.
INSERT INTO agent_archive_cache_cleanup (agent_id, version_id, archive_sha256)
SELECT a.id, v.id, v.archive_sha256 FROM agents a CROSS JOIN vm_versions v
WHERE a.paired_at IS NOT NULL AND v.emulator_type IN ('86box', 'qemu') AND v.retired_at IS NOT NULL;

INSERT INTO agent_archive_cache_cleanup (agent_id, version_id, archive_sha256, reservation_id)
SELECT a.id, d.version_id, d.archive_sha256,
  IF(r.completed_at IS NULL, r.id, NULL)
FROM agents a CROSS JOIN vm_version_deletions d
LEFT JOIN vm_deletion_reservations r ON r.id = d.vm_deletion_id
WHERE a.paired_at IS NOT NULL AND d.emulator_type IN ('86box', 'qemu')
ON DUPLICATE KEY UPDATE reservation_id = COALESCE(VALUES(reservation_id), reservation_id);

-- Reservations that survived the upgrade may not have staged their repository deletions yet.
INSERT INTO agent_archive_cache_cleanup (agent_id, version_id, archive_sha256, reservation_id)
SELECT a.id, v.id, v.archive_sha256, r.id
FROM vm_deletion_reservations r JOIN vm_versions v USING (emulator_type, vm_name)
CROSS JOIN agents a
WHERE a.paired_at IS NOT NULL AND r.completed_at IS NULL AND r.emulator_type IN ('86box', 'qemu')
ON DUPLICATE KEY UPDATE reservation_id = COALESCE(VALUES(reservation_id), reservation_id);
