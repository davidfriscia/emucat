ALTER TABLE emulator_package_operations
  ADD COLUMN phase VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NULL,
  ADD COLUMN run_id UUID NULL,
  ADD COLUMN source_path VARCHAR(512) NULL,
  ADD COLUMN review JSON NULL,
  ADD COLUMN workflow_error VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NULL,
  ADD COLUMN progress JSON NULL,
  ADD COLUMN transport ENUM('sftp', 'relay') NULL,
  ADD COLUMN diagnostic VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
  ADD KEY ix_emulator_package_work (phase, state, created_at);

ALTER TABLE repository_transfers
  DROP CONSTRAINT ck_repository_transfers_shape,
  ADD CONSTRAINT ck_repository_transfers_shape CHECK (
    (direction = 'upload' AND agent_id IS NOT NULL AND size_bytes IS NOT NULL AND sha256 IS NOT NULL
      AND (object_key LIKE 'archives/.staging/%' OR object_key REGEXP
        '^emulator-packages/[.]staging/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}[.]part$')
      AND state IN ('receiving', 'received', 'publishing', 'published', 'failed', 'cancelled', 'expired'))
    OR (direction = 'download' AND agent_id IS NULL
      AND state IN ('staging', 'ready', 'failed', 'cancelled', 'expired'))
  );
