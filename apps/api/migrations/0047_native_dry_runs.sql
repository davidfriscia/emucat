ALTER TABLE vm_workspaces
  DROP CONSTRAINT ck_vm_workspaces_purpose,
  ADD COLUMN dry_run_package_id CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
  ADD COLUMN dry_run_source_package_id CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
  ADD COLUMN dry_run_archive_sha256 CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
  ADD CONSTRAINT fk_workspace_dry_run_package
    FOREIGN KEY (dry_run_package_id) REFERENCES emulator_packages (package_id),
  ADD CONSTRAINT ck_vm_workspaces_purpose CHECK (
    purpose IN ('manual', 'remote_volatile', 'remote_snapshot', 'dry_run')
  ),
  ADD CONSTRAINT ck_workspace_dry_run CHECK (
    (purpose = 'dry_run' AND emulator_type = '86box' AND NOT volatile_emulator
      AND dry_run_package_id IS NOT NULL AND dry_run_source_package_id IS NOT NULL
      AND dry_run_package_id <> dry_run_source_package_id
      AND dry_run_archive_sha256 REGEXP '^[0-9a-f]{64}$'
      AND dry_run_archive_sha256 IS NOT NULL)
    OR (purpose <> 'dry_run' AND dry_run_package_id IS NULL AND dry_run_source_package_id IS NULL
      AND dry_run_archive_sha256 IS NULL)
  );

ALTER TABLE vm_sessions
  ADD COLUMN dry_run BOOLEAN NOT NULL DEFAULT FALSE,
  ADD CONSTRAINT ck_session_dry_run CHECK (
    dry_run = FALSE OR (
      dry_run = TRUE AND emulator_type = '86box' AND mode = 'remote_volatile'
      AND workspace_id IS NOT NULL AND emulator_package_id IS NOT NULL AND NOT volatile_emulator
    )
  );
