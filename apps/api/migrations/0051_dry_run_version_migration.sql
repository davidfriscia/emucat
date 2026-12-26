ALTER TABLE virtual_machines ADD COLUMN local_restore_generation INT UNSIGNED NOT NULL DEFAULT 0;
ALTER TABLE agent_vm_state ADD COLUMN local_restore_generation INT UNSIGNED NOT NULL DEFAULT 0;
ALTER TABLE restore_operations ADD COLUMN local_restore_generation INT UNSIGNED NOT NULL DEFAULT 0;
ALTER TABLE vm_sessions ADD COLUMN recovery_abandoned_at DATETIME(3) NULL;

ALTER TABLE vm_workspaces
  DROP CONSTRAINT ck_workspace_dry_run_completion,
  ADD COLUMN dry_run_master_id UUID NULL,
  ADD COLUMN dry_run_master_attested BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN dry_run_migration VARCHAR(8) CHARACTER SET ascii COLLATE ascii_bin NULL,
  ADD COLUMN dry_run_migration_committing BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN dry_run_migration_committed_at DATETIME(3) NULL,
  ADD COLUMN dry_run_migration_active TINYINT AS (
    CASE WHEN dry_run_migration IS NOT NULL AND state = 'publishing' THEN 1 END
  ) STORED,
  ADD UNIQUE KEY uq_dry_run_migration_active (emulator_type, vm_name, dry_run_migration_active),
  ADD CONSTRAINT ck_workspace_dry_run_completion CHECK (
    (dry_run_completion_id IS NULL AND dry_run_clone_name IS NULL AND dry_run_migration IS NULL)
    OR (purpose = 'dry_run' AND dry_run_completion_id IS NOT NULL
        AND (dry_run_clone_name IS NOT NULL) <> (dry_run_migration IS NOT NULL))
  ),
  ADD CONSTRAINT ck_workspace_dry_run_migration CHECK (
    (dry_run_master_id IS NULL OR purpose = 'dry_run')
    AND (NOT dry_run_master_attested OR (dry_run_master_id IS NOT NULL AND dry_run_master_id = base_version_id))
    AND (dry_run_migration IS NULL OR (
      dry_run_migration IN ('change', 'apply') AND dry_run_master_id IS NOT NULL
      AND NOT dry_run_clone_tested
      AND (abandoned_at IS NULL OR (
        dry_run_migration_committed_at IS NULL AND state IN ('discarding', 'discarded', 'failed', 'lost')
      ))
      AND (dry_run_migration <> 'apply' OR dry_run_master_attested)
    ))
    AND (NOT dry_run_migration_committing OR (
      dry_run_migration IS NOT NULL AND state = 'publishing'
      AND dry_run_migration_committed_at IS NULL
    ))
    AND (dry_run_migration_committed_at IS NULL OR dry_run_migration IS NOT NULL)
  );

ALTER TABLE registration_operations
  ADD COLUMN dry_run_migration_workspace_id UUID NULL,
  ADD KEY ix_registration_clone_source_vm (emulator_type, clone_source_vm_name, active_marker),
  ADD CONSTRAINT fk_registration_dry_run_migration
    FOREIGN KEY (dry_run_migration_workspace_id) REFERENCES vm_workspaces (id),
  ADD CONSTRAINT ck_registration_dry_run_migration CHECK (
    dry_run_migration_workspace_id IS NULL OR
      (mode = 'remaster' AND emulator_type = '86box' AND agent_id IS NOT NULL
       AND emulator_package_id IS NOT NULL AND workspace_id IS NULL)
  );

DROP TRIGGER trg_vm_emulator_package_immutable;
CREATE TRIGGER trg_vm_emulator_package_immutable BEFORE UPDATE ON virtual_machines FOR EACH ROW
BEGIN
  IF (OLD.emulator_package_id IS NOT NULL AND NOT (NEW.emulator_package_id <=> OLD.emulator_package_id))
      OR NEW.local_restore_generation <> OLD.local_restore_generation THEN
    IF NOT EXISTS (
      SELECT 1 FROM vm_workspaces w
      JOIN vm_sessions s ON s.id = w.session_id AND s.workspace_id = w.id AND s.agent_id = w.agent_id
      JOIN vm_versions v ON v.emulator_type = w.emulator_type AND v.vm_name = w.vm_name
        AND v.master_marker = 1
      LEFT JOIN registration_operations r ON r.id = w.snapshot_operation_id
      JOIN emulator_packages p ON p.package_id = w.dry_run_package_id
        AND p.state = 'ready' AND p.verification = 'verified'
      WHERE w.emulator_type = OLD.emulator_type AND w.vm_name = OLD.vm_name
        AND w.purpose = 'dry_run' AND w.state = 'publishing' AND w.dry_run_migration_committing
        AND OLD.emulator_package_id = w.dry_run_source_package_id
        AND NEW.emulator_package_id = w.dry_run_package_id
        AND s.dry_run AND s.emulator_package_id = w.dry_run_package_id
        AND s.execution_state IN ('stopped', 'exited') AND s.started_at IS NOT NULL
        AND ((w.dry_run_migration = 'change' AND w.dry_run_master_id = v.id
              AND NEW.local_restore_generation = OLD.local_restore_generation)
          OR (w.dry_run_migration = 'apply' AND w.base_version_id = w.dry_run_master_id
              AND r.dry_run_migration_workspace_id = w.id AND r.state = 'committing'
              AND r.version_id = v.id AND NEW.local_restore_generation = OLD.local_restore_generation + 1))
    ) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'A VM emulator package binding is immutable outside a verified Dry Run migration';
    END IF;
  END IF;
END;
