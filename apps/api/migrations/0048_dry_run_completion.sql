ALTER TABLE vm_workspaces
  DROP CONSTRAINT ck_vm_workspaces_publication,
  ADD COLUMN dry_run_completion_id UUID NULL,
  ADD COLUMN dry_run_clone_name VARCHAR(64) CHARACTER SET ascii COLLATE ascii_general_ci NULL,
  ADD UNIQUE KEY uq_dry_run_completion (dry_run_completion_id),
  ADD CONSTRAINT ck_workspace_dry_run_completion CHECK (
    (dry_run_completion_id IS NULL AND dry_run_clone_name IS NULL)
    OR (purpose = 'dry_run' AND dry_run_completion_id IS NOT NULL AND dry_run_clone_name IS NOT NULL)
  ),
  ADD CONSTRAINT ck_vm_workspaces_publication CHECK (
    purpose = 'remote_snapshot'
    OR (purpose = 'dry_run' AND dry_run_completion_id IS NOT NULL)
    OR state NOT IN ('publishing', 'publish_failed')
  );
