-- Durable deletion identities outlive the catalog record; they have no FK to the VM.
CREATE TABLE vm_deletion_reservations (
  id UUID NOT NULL PRIMARY KEY,
  request_id UUID NOT NULL UNIQUE,
  emulator_type VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  vm_name VARCHAR(64) CHARACTER SET ascii COLLATE ascii_general_ci NOT NULL,
  requested_by_user_id UUID NULL,
  manifest JSON NOT NULL,
  state VARCHAR(24) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'reserved',
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  next_retry_at DATETIME(3) NULL,
  last_error_code VARCHAR(64) NULL,
  server_media_cleaned_at DATETIME(3) NULL,
  completed_at DATETIME(3) NULL,
  name_fenced TINYINT AS (CASE WHEN state <> 'completed'
    AND NOT (emulator_type = 'pcjs' AND state = 'completed_unconfirmed') THEN 1 END) STORED,
  UNIQUE KEY uq_vm_deletion_reservation_vm (emulator_type, vm_name, name_fenced),
  KEY ix_vm_deletion_retry (state, next_retry_at),
  CONSTRAINT fk_vm_deletion_reservation_user FOREIGN KEY (requested_by_user_id)
    REFERENCES users (id) ON DELETE SET NULL,
  CONSTRAINT ck_vm_deletion_reservation_state CHECK (state IN ('reserved', 'deleting', 'pending_agent_cleanup', 'failed', 'completed', 'completed_unconfirmed')),
  CONSTRAINT ck_vm_deletion_reservation_completion CHECK ((state IN ('completed', 'completed_unconfirmed')) = (completed_at IS NOT NULL))
) ENGINE=InnoDB;

ALTER TABLE vm_media
  ADD KEY ix_vm_media_original_key (original_key),
  ADD KEY ix_vm_media_jpeg_key (jpeg_key),
  ADD KEY ix_vm_media_thumbnail_key (thumbnail_key);

ALTER TABLE vm_workspaces
  ADD COLUMN deletion_reservation_id UUID NULL,
  ADD CONSTRAINT fk_workspace_vm_deletion FOREIGN KEY (deletion_reservation_id)
    REFERENCES vm_deletion_reservations (id),
  ADD CONSTRAINT ck_workspace_vm_deletion CHECK (
    deletion_reservation_id IS NULL OR
      (purpose = 'manual' AND state IN ('discarding', 'discarded', 'lost'))
  );

CREATE TABLE vm_deletion_local_tasks (
  id UUID NOT NULL PRIMARY KEY,
  reservation_id UUID NOT NULL,
  agent_id UUID NOT NULL,
  expected_version_id UUID NULL,
  media_only BOOLEAN NOT NULL DEFAULT FALSE,
  capture_ids JSON NOT NULL DEFAULT '[]',
  removal_id UUID NULL,
  retired_at DATETIME(3) NULL,
  retired_by_user_id UUID NULL,
  retirement_reason VARCHAR(255) NULL,
  removal_confirmed_at DATETIME(3) NULL,
  UNIQUE KEY uq_vm_deletion_local_agent (reservation_id, agent_id),
  UNIQUE KEY uq_vm_deletion_local_removal (removal_id),
  KEY ix_vm_deletion_local_agent (agent_id),
  CONSTRAINT fk_vm_deletion_local_reservation FOREIGN KEY (reservation_id) REFERENCES vm_deletion_reservations (id),
  CONSTRAINT fk_vm_deletion_local_agent FOREIGN KEY (agent_id) REFERENCES agents (id),
  CONSTRAINT fk_vm_deletion_local_retired_by FOREIGN KEY (retired_by_user_id) REFERENCES users (id)
    ON DELETE SET NULL,
  CONSTRAINT ck_vm_deletion_local_retirement CHECK (
    (retired_at IS NULL) = (retirement_reason IS NULL)
    AND (retired_at IS NULL OR removal_confirmed_at IS NULL)
  ),
  CONSTRAINT ck_vm_deletion_local_kind CHECK (NOT media_only OR expected_version_id IS NULL),
  CONSTRAINT ck_vm_deletion_local_captures CHECK (
    JSON_TYPE(capture_ids) = 'ARRAY' AND JSON_LENGTH(capture_ids) <= 256
  )
) ENGINE=InnoDB;

CREATE TABLE browser_vm_deletion_tasks (
  reservation_id UUID NOT NULL PRIMARY KEY,
  storage_id UUID NOT NULL UNIQUE,
  namespace_id UUID NOT NULL,
  owner_id UUID NOT NULL,
  disk_file_id UUID NULL,
  disk_sha256 CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
  disk_size_bytes INT UNSIGNED NULL,
  disk_removed_at DATETIME(3) NULL,
  CONSTRAINT fk_browser_vm_deletion_reservation FOREIGN KEY (reservation_id)
    REFERENCES vm_deletion_reservations (id),
  CONSTRAINT ck_browser_vm_deletion_disk CHECK (
    (disk_file_id IS NULL AND disk_sha256 IS NULL AND disk_size_bytes IS NULL)
    OR (disk_file_id IS NOT NULL AND disk_sha256 REGEXP '^[0-9a-f]{64}$'
        AND disk_size_bytes BETWEEN 1 AND 49090560)
  )
) ENGINE=InnoDB;

CREATE TABLE vm_deletion_virtualbox_tasks (
  id UUID NOT NULL PRIMARY KEY,
  reservation_id UUID NOT NULL,
  agent_id UUID NOT NULL,
  machine_uuid UUID NOT NULL,
  machine_name VARCHAR(128) NOT NULL,
  removal_confirmed_at DATETIME(3) NULL,
  retired_at DATETIME(3) NULL,
  retired_by_user_id UUID NULL,
  retirement_reason VARCHAR(255) NULL,
  UNIQUE KEY uq_vbox_deletion_machine (agent_id, machine_uuid),
  CONSTRAINT fk_vbox_deletion_reservation FOREIGN KEY (reservation_id) REFERENCES vm_deletion_reservations (id),
  CONSTRAINT fk_vbox_deletion_agent FOREIGN KEY (agent_id) REFERENCES agents (id),
  CONSTRAINT fk_vbox_deletion_retired_by FOREIGN KEY (retired_by_user_id) REFERENCES users (id) ON DELETE SET NULL,
  CONSTRAINT ck_vbox_deletion_retirement CHECK (
    (retired_at IS NULL) = (retirement_reason IS NULL)
    AND (retired_at IS NULL OR removal_confirmed_at IS NULL)
  )
) ENGINE=InnoDB;

ALTER TABLE virtualbox_operations
  ADD COLUMN deletion_task_id UUID NULL,
  ADD KEY ix_vbox_operation_cleanup (deletion_task_id, created_at),
  ADD CONSTRAINT fk_vbox_removal_deletion_task FOREIGN KEY (deletion_task_id)
    REFERENCES vm_deletion_virtualbox_tasks (id),
  ADD CONSTRAINT ck_vbox_whole_vm_delete CHECK (deletion_task_id IS NULL OR kind = 'delete');

ALTER TABLE local_copy_removals
  ADD COLUMN deletion_task_id UUID NULL,
  ADD COLUMN media_only BOOLEAN NOT NULL DEFAULT FALSE,
  ADD CONSTRAINT fk_removal_deletion_task FOREIGN KEY (deletion_task_id)
    REFERENCES vm_deletion_local_tasks (id),
  ADD CONSTRAINT ck_removal_deletion_identity CHECK (
    (deletion_task_id IS NULL AND NOT media_only)
    OR (deletion_task_id IS NOT NULL AND media_only = (expected_version_id IS NULL))
  );

ALTER TABLE vm_version_deletions
  DROP FOREIGN KEY fk_vm_version_deletions_version,
  DROP FOREIGN KEY fk_vm_version_deletions_remaster,
  ADD COLUMN vm_deletion_id UUID NULL,
  ADD KEY ix_version_deletions_whole_vm (vm_deletion_id, state),
  ADD CONSTRAINT fk_version_deletions_whole_vm FOREIGN KEY (vm_deletion_id)
    REFERENCES vm_deletion_reservations (id),
  ADD CONSTRAINT ck_version_deletion_owner CHECK (
    vm_deletion_id IS NULL OR remaster_operation_id IS NULL
  );

CREATE TRIGGER trg_vm_deletion_reservation_immutable BEFORE UPDATE ON vm_deletion_reservations FOR EACH ROW
  IF NEW.id <> OLD.id OR NEW.request_id <> OLD.request_id
     OR NEW.emulator_type <> OLD.emulator_type OR BINARY NEW.vm_name <> BINARY OLD.vm_name
     OR BINARY NEW.manifest <> BINARY OLD.manifest
     OR NEW.created_at <> OLD.created_at
     OR (OLD.completed_at IS NOT NULL AND (NEW.state <> OLD.state OR NOT (NEW.completed_at <=> OLD.completed_at))) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'A VM deletion reservation cannot be undone or redirected';
  END IF;

CREATE TRIGGER trg_vm_deletion_reservation_kept BEFORE DELETE ON vm_deletion_reservations FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'A VM deletion reservation must be retained';

CREATE TRIGGER trg_browser_deletion_storage_identity BEFORE UPDATE ON browser_vm_deletion_tasks FOR EACH ROW
  IF NEW.reservation_id <> OLD.reservation_id OR NEW.namespace_id <> OLD.namespace_id
     OR NEW.storage_id <> OLD.storage_id OR NEW.owner_id <> OLD.owner_id
     OR NOT (NEW.disk_file_id <=> OLD.disk_file_id)
     OR NOT (NEW.disk_sha256 <=> OLD.disk_sha256)
     OR NOT (NEW.disk_size_bytes <=> OLD.disk_size_bytes)
     OR (OLD.disk_removed_at IS NOT NULL AND NOT (NEW.disk_removed_at <=> OLD.disk_removed_at)) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'A Browser deletion cannot be redirected';
  END IF;

CREATE TRIGGER trg_vm_deletion_copy_identity BEFORE UPDATE ON vm_deletion_local_tasks FOR EACH ROW
  IF NEW.id <> OLD.id OR NEW.reservation_id <> OLD.reservation_id OR NEW.agent_id <> OLD.agent_id
     OR NOT (NEW.expected_version_id <=> OLD.expected_version_id)
     OR NEW.media_only <> OLD.media_only
     OR BINARY NEW.capture_ids <> BINARY OLD.capture_ids
     OR (OLD.retired_at IS NOT NULL AND (
       NOT (NEW.retired_at <=> OLD.retired_at) OR NOT (NEW.retirement_reason <=> OLD.retirement_reason)
     ))
     OR (OLD.removal_confirmed_at IS NOT NULL AND NOT (NEW.removal_confirmed_at <=> OLD.removal_confirmed_at)) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'A VM copy cleanup receipt cannot be redirected';
  END IF;

-- A reservation is recorded holding the VM row exclusively. Other writers consult it using a
-- current read after taking a shared VM-row lock, not the caller's possibly stale snapshot.
CREATE PROCEDURE assert_vm_not_deleting(
  IN kind VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin,
  IN name VARCHAR(64) CHARACTER SET ascii COLLATE ascii_general_ci,
  IN lock_vm BOOLEAN
)
SQL SECURITY INVOKER READS SQL DATA
BEGIN
  DECLARE present_vm VARCHAR(64);
  DECLARE reserved UUID DEFAULT NULL;
  DECLARE ignored BOOLEAN DEFAULT FALSE;
  DECLARE CONTINUE HANDLER FOR NOT FOUND SET ignored = TRUE;
  IF lock_vm THEN
    SELECT vm_name INTO present_vm FROM virtual_machines
      WHERE emulator_type = kind AND vm_name = name LOCK IN SHARE MODE;
  END IF;
  SELECT id INTO reserved FROM vm_deletion_reservations
    WHERE emulator_type = kind AND vm_name = name AND name_fenced = 1 LOCK IN SHARE MODE;
  IF reserved IS NOT NULL THEN
    SIGNAL SQLSTATE '45000' SET MYSQL_ERRNO = 30053, MESSAGE_TEXT = 'The VM is reserved for permanent deletion';
  END IF;
END;

CREATE PROCEDURE assert_browser_vm_available(IN machine_storage_id UUID)
SQL SECURITY INVOKER READS SQL DATA
BEGIN
  DECLARE name VARCHAR(64) CHARACTER SET ascii COLLATE ascii_general_ci DEFAULT NULL;
  DECLARE CONTINUE HANDLER FOR NOT FOUND SET name = NULL;
  SELECT vm_name INTO name FROM browser_vms WHERE storage_id = machine_storage_id LOCK IN SHARE MODE;
  IF name IS NOT NULL THEN
    CALL assert_vm_not_deleting('pcjs', name, FALSE);
  END IF;
END;

CREATE TRIGGER trg_vm_deletion_no_browser_metadata BEFORE UPDATE ON browser_vms FOR EACH ROW
  CALL assert_vm_not_deleting(OLD.emulator_type, OLD.vm_name, FALSE);
CREATE TRIGGER trg_vm_deletion_no_browser_lease BEFORE INSERT ON browser_generated_workbench_leases FOR EACH ROW
  CALL assert_browser_vm_available(NEW.vm_id);
CREATE TRIGGER trg_vm_deletion_no_browser_lease_renewal BEFORE UPDATE ON browser_generated_workbench_leases FOR EACH ROW
  CALL assert_browser_vm_available(NEW.vm_id);
CREATE TRIGGER trg_vm_deletion_no_browser_write BEFORE INSERT ON browser_generated_disk_writes FOR EACH ROW
  CALL assert_browser_vm_available(NEW.vm_id);
CREATE TRIGGER trg_vm_deletion_no_browser_disk BEFORE INSERT ON browser_server_media FOR EACH ROW
  IF NEW.kind = 'hard-disk' THEN CALL assert_browser_vm_available(NEW.vm_id); END IF;
CREATE TRIGGER trg_vm_deletion_no_browser_disk_update BEFORE UPDATE ON browser_server_media FOR EACH ROW
  IF OLD.kind = 'hard-disk' THEN CALL assert_browser_vm_available(OLD.vm_id); END IF;
CREATE TRIGGER trg_vm_deletion_no_browser_nvram BEFORE INSERT ON browser_nvram FOR EACH ROW
  CALL assert_browser_vm_available(NEW.vm_id);
CREATE TRIGGER trg_vm_deletion_no_browser_nvram_update BEFORE UPDATE ON browser_nvram FOR EACH ROW
  CALL assert_browser_vm_available(OLD.vm_id);
CREATE TRIGGER trg_vm_deletion_no_browser_config BEFORE UPDATE ON browser_generated_vm_bindings FOR EACH ROW
  CALL assert_vm_not_deleting(OLD.emulator_type, OLD.vm_name, TRUE);
CREATE TRIGGER trg_vm_deletion_no_browser_hardware BEFORE UPDATE ON browser_vm_hardware FOR EACH ROW
  CALL assert_vm_not_deleting(OLD.emulator_type, OLD.vm_name, TRUE);

CREATE TRIGGER trg_vm_deletion_no_recreate BEFORE INSERT ON virtual_machines FOR EACH ROW
  CALL assert_vm_not_deleting(NEW.emulator_type, NEW.vm_name, FALSE);
CREATE TRIGGER trg_vm_deletion_no_vm_update BEFORE UPDATE ON virtual_machines FOR EACH ROW
  CALL assert_vm_not_deleting(OLD.emulator_type, OLD.vm_name, FALSE);

CREATE TRIGGER trg_vm_deletion_no_session BEFORE INSERT ON vm_sessions FOR EACH ROW
  CALL assert_vm_not_deleting(NEW.emulator_type, NEW.vm_name, TRUE);
CREATE TRIGGER trg_vm_deletion_no_session_reopen BEFORE UPDATE ON vm_sessions FOR EACH ROW
  IF NEW.ended_at IS NULL AND OLD.ended_at IS NOT NULL THEN
    CALL assert_vm_not_deleting(NEW.emulator_type, NEW.vm_name, TRUE);
  END IF;

CREATE TRIGGER trg_vm_deletion_no_restore BEFORE INSERT ON restore_operations FOR EACH ROW
  CALL assert_vm_not_deleting(NEW.emulator_type, NEW.vm_name, TRUE);
CREATE TRIGGER trg_vm_deletion_no_workspace BEFORE INSERT ON vm_workspaces FOR EACH ROW
  CALL assert_vm_not_deleting(NEW.emulator_type, NEW.vm_name, TRUE);
-- Migration 0050 made the tested workspace ID informational after the clone is finished.
CREATE TRIGGER trg_tested_clone_active_workspace BEFORE DELETE ON vm_workspaces FOR EACH ROW
  IF EXISTS (SELECT 1 FROM registration_operations WHERE clone_workspace_id = OLD.id AND active_marker = 1) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'A tested clone is still using this workspace';
  END IF;
CREATE TRIGGER trg_vm_deletion_no_workspace_reopen BEFORE UPDATE ON vm_workspaces FOR EACH ROW
  IF NEW.state IN ('preparing', 'ready', 'running', 'held', 'publishing', 'publish_failed')
     AND NEW.state <> OLD.state THEN
    CALL assert_vm_not_deleting(NEW.emulator_type, NEW.vm_name, TRUE);
  END IF;
CREATE TRIGGER trg_vm_deletion_workspace_identity BEFORE UPDATE ON vm_workspaces FOR EACH ROW
  IF OLD.deletion_reservation_id IS NOT NULL
     AND (NOT (NEW.deletion_reservation_id <=> OLD.deletion_reservation_id)
          OR NEW.source_version_id <> OLD.source_version_id) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'A reserved workspace identity cannot change';
  ELSEIF OLD.deletion_reservation_id IS NULL AND NEW.deletion_reservation_id IS NOT NULL
     AND NOT EXISTS (
       SELECT 1 FROM vm_deletion_reservations d WHERE d.id = NEW.deletion_reservation_id
         AND d.emulator_type = OLD.emulator_type AND d.vm_name = OLD.vm_name AND d.state = 'reserved'
     ) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'The workspace is not bound to this deletion reservation';
  END IF;
CREATE TRIGGER trg_vm_deletion_no_verification BEFORE INSERT ON vm_verifications FOR EACH ROW
  CALL assert_vm_not_deleting(NEW.emulator_type, NEW.vm_name, TRUE);
CREATE TRIGGER trg_vm_deletion_no_capture BEFORE INSERT ON qemu_captures FOR EACH ROW
  CALL assert_vm_not_deleting(NEW.emulator_type, NEW.vm_name, TRUE);
CREATE TRIGGER trg_vm_deletion_no_local_copy BEFORE INSERT ON agent_vm_state FOR EACH ROW
  CALL assert_vm_not_deleting(NEW.emulator_type, NEW.vm_name, TRUE);
CREATE TRIGGER trg_vm_deletion_no_local_rebinding BEFORE UPDATE ON agent_vm_state FOR EACH ROW
  IF NOT (NEW.local_source_version_id <=> OLD.local_source_version_id)
     OR NEW.local_restore_generation <> OLD.local_restore_generation THEN
    CALL assert_vm_not_deleting(OLD.emulator_type, OLD.vm_name, TRUE);
  END IF;
CREATE TRIGGER trg_vm_deletion_no_registration BEFORE INSERT ON registration_operations FOR EACH ROW
BEGIN
  CALL assert_vm_not_deleting(NEW.emulator_type, NEW.vm_name, TRUE);
  IF NEW.clone_source_vm_name IS NOT NULL THEN
    CALL assert_vm_not_deleting(NEW.emulator_type, NEW.clone_source_vm_name, TRUE);
  END IF;
  IF NEW.clone_workspace_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM vm_workspaces w WHERE w.id = NEW.clone_workspace_id
      AND w.agent_id = NEW.agent_id AND w.emulator_type = NEW.emulator_type
      AND w.vm_name = NEW.clone_source_vm_name AND w.purpose = 'dry_run'
  ) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Tested clone source identity is inconsistent';
  END IF;
END;
CREATE TRIGGER trg_tested_clone_workspace_kept BEFORE UPDATE ON registration_operations FOR EACH ROW
  IF NOT (NEW.clone_workspace_id <=> OLD.clone_workspace_id) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Tested clone source identity is immutable';
  END IF;
CREATE TRIGGER trg_vm_deletion_no_version BEFORE INSERT ON vm_versions FOR EACH ROW
  CALL assert_vm_not_deleting(NEW.emulator_type, NEW.vm_name, TRUE);
CREATE TRIGGER trg_vm_deletion_no_version_update BEFORE UPDATE ON vm_versions FOR EACH ROW
  CALL assert_vm_not_deleting(OLD.emulator_type, OLD.vm_name, TRUE);
CREATE TRIGGER trg_vm_deletion_keep_version_until_purge BEFORE DELETE ON vm_versions FOR EACH ROW
  IF EXISTS (SELECT 1 FROM vm_version_deletions WHERE version_id = OLD.id)
     AND NOT EXISTS (
       SELECT 1 FROM vm_deletion_reservations r JOIN vm_version_deletions d ON d.version_id = OLD.id
       WHERE r.emulator_type = OLD.emulator_type AND r.vm_name = OLD.vm_name
         AND r.state = 'deleting' AND r.server_media_cleaned_at IS NOT NULL AND d.state = 'deleted'
     ) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'A version deletion receipt still retains this version';
  END IF;
CREATE TRIGGER trg_vm_deletion_no_remaster BEFORE INSERT ON vm_remaster_operations FOR EACH ROW
  CALL assert_vm_not_deleting(NEW.emulator_type, NEW.vm_name, TRUE);
CREATE TRIGGER trg_vm_deletion_no_vbox_operation BEFORE INSERT ON virtualbox_operations FOR EACH ROW
BEGIN
  IF NEW.deletion_task_id IS NULL THEN
    CALL assert_vm_not_deleting(NEW.emulator_type, NEW.vm_name, TRUE);
  ELSEIF NOT EXISTS (
    SELECT 1 FROM vm_deletion_virtualbox_tasks t
    JOIN vm_deletion_reservations d ON d.id = t.reservation_id
    WHERE t.id = NEW.deletion_task_id AND t.agent_id = NEW.agent_id
      AND t.machine_uuid = NEW.machine_uuid AND BINARY t.machine_name = BINARY NEW.machine_name
      AND d.vm_name = NEW.vm_name AND d.emulator_type = NEW.emulator_type
      AND d.completed_at IS NULL AND t.removal_confirmed_at IS NULL
      AND t.retired_at IS NULL
  ) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'The VirtualBox operation is not bound to this deletion task';
  END IF;
END;
CREATE TRIGGER trg_vm_deletion_no_vbox_link BEFORE INSERT ON virtualbox_sources FOR EACH ROW
BEGIN
  CALL assert_vm_not_deleting(NEW.emulator_type, NEW.vm_name, TRUE);
  IF EXISTS (SELECT 1 FROM vm_deletion_virtualbox_tasks t
    WHERE t.agent_id = NEW.agent_id AND t.machine_uuid = NEW.machine_uuid) THEN
    SIGNAL SQLSTATE '45000' SET MYSQL_ERRNO = 30053, MESSAGE_TEXT = 'The VirtualBox machine is reserved for permanent deletion';
  END IF;
END;
CREATE TRIGGER trg_vm_deletion_no_vbox_relink BEFORE UPDATE ON virtualbox_sources FOR EACH ROW
  IF NEW.machine_uuid <> OLD.machine_uuid OR NEW.agent_id <> OLD.agent_id OR NEW.vm_name <> OLD.vm_name THEN
    CALL assert_vm_not_deleting(NEW.emulator_type, NEW.vm_name, TRUE);
    IF EXISTS (SELECT 1 FROM vm_deletion_virtualbox_tasks t
      WHERE t.agent_id = NEW.agent_id AND t.machine_uuid = NEW.machine_uuid) THEN
      SIGNAL SQLSTATE '45000' SET MYSQL_ERRNO = 30053, MESSAGE_TEXT = 'The VirtualBox machine is reserved for permanent deletion';
    END IF;
  END IF;
CREATE TRIGGER trg_vm_deletion_no_media BEFORE INSERT ON vm_media FOR EACH ROW
  CALL assert_vm_not_deleting(NEW.emulator_type, NEW.vm_name, TRUE);
CREATE TRIGGER trg_vm_deletion_no_media_update BEFORE UPDATE ON vm_media FOR EACH ROW
  CALL assert_vm_not_deleting(OLD.emulator_type, OLD.vm_name, TRUE);
CREATE TRIGGER trg_vm_deletion_no_foreign_removal BEFORE INSERT ON local_copy_removals FOR EACH ROW
BEGIN
  IF NEW.deletion_task_id IS NULL THEN
    CALL assert_vm_not_deleting(NEW.emulator_type, NEW.vm_name, TRUE);
  ELSEIF NOT EXISTS (
    SELECT 1 FROM vm_deletion_local_tasks t JOIN vm_deletion_reservations d ON d.id = t.reservation_id
    WHERE t.id = NEW.deletion_task_id AND t.agent_id = NEW.agent_id
      AND (t.expected_version_id <=> NEW.expected_version_id) AND t.media_only = NEW.media_only
      AND t.retired_at IS NULL
      AND d.emulator_type = NEW.emulator_type AND d.vm_name = NEW.vm_name
      AND d.completed_at IS NULL AND t.removal_id IS NULL
  ) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Local cleanup is not bound to this deletion task';
  END IF;
END;

DROP TRIGGER trg_vm_version_deletions_snapshots_only;
CREATE TRIGGER trg_vm_version_deletions_snapshots_only BEFORE INSERT ON vm_version_deletions FOR EACH ROW
BEGIN
  -- These are durable receipts. Verify the live identities here; their rows may later be purged.
  IF NOT EXISTS (
    SELECT 1 FROM vm_versions v WHERE v.id = NEW.version_id
      AND v.emulator_type = NEW.emulator_type AND v.vm_name = NEW.vm_name
      AND v.repository_id = NEW.repository_id AND v.archive_key = NEW.archive_key
      AND v.archive_sha256 = NEW.archive_sha256 AND v.archive_size_bytes = NEW.archive_size_bytes
  ) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Archive cleanup does not identify an existing version';
  END IF;
  IF NEW.remaster_operation_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM vm_remaster_operations r WHERE r.id = NEW.remaster_operation_id
      AND r.emulator_type = NEW.emulator_type AND r.vm_name = NEW.vm_name
  ) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Archive cleanup does not belong to this remaster';
  END IF;
  IF NEW.vm_deletion_id IS NULL THEN
    CALL assert_vm_not_deleting(NEW.emulator_type, NEW.vm_name, TRUE);
    IF (SELECT kind = 'master' AND retired_at IS NULL FROM vm_versions WHERE id = NEW.version_id) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'only snapshots can be deleted, and masters once retired: the current master never is';
    END IF;
  ELSEIF NOT EXISTS (
    SELECT 1 FROM vm_deletion_reservations d
    WHERE d.id = NEW.vm_deletion_id AND d.state = 'deleting'
      AND d.emulator_type = NEW.emulator_type AND d.vm_name = NEW.vm_name
  ) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Archive cleanup is not bound to this deletion reservation';
  END IF;
END;

CREATE TRIGGER trg_version_deletion_keep_owner BEFORE UPDATE ON vm_version_deletions FOR EACH ROW
  IF NOT (NEW.vm_deletion_id <=> OLD.vm_deletion_id)
     OR NOT (NEW.remaster_operation_id <=> OLD.remaster_operation_id) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'The owner of an archive deletion cannot change';
  END IF;
