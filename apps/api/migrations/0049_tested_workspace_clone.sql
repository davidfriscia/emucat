ALTER TABLE vm_workspaces
  ADD COLUMN dry_run_clone_tested BOOLEAN NOT NULL DEFAULT FALSE,
  ADD CONSTRAINT ck_dry_run_clone_tested CHECK (
    dry_run_clone_tested = FALSE OR (purpose = 'dry_run' AND dry_run_completion_id IS NOT NULL)
  );

ALTER TABLE registration_operations
  DROP CONSTRAINT ck_clone_to_emulator_version,
  ADD COLUMN clone_workspace_id UUID NULL,
  ADD CONSTRAINT fk_clone_tested_workspace FOREIGN KEY (clone_workspace_id) REFERENCES vm_workspaces (id),
  ADD CONSTRAINT ck_clone_to_emulator_version CHECK (
    clone_to_emulator_version = FALSE OR (
      clone_to_emulator_version = TRUE AND mode = 'clone'
      AND (agent_id IS NULL) = (clone_workspace_id IS NULL)
      AND emulator_type = '86box' AND emulator_package_id IS NOT NULL
    )
  ),
  ADD CONSTRAINT ck_clone_tested_workspace CHECK (
    clone_workspace_id IS NULL OR (clone_to_emulator_version = TRUE AND agent_id IS NOT NULL)
  );
