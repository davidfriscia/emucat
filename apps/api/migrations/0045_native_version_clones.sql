ALTER TABLE registration_operations
  ADD COLUMN clone_to_emulator_version BOOLEAN NOT NULL DEFAULT FALSE,
  ADD CONSTRAINT ck_clone_to_emulator_version CHECK (
    clone_to_emulator_version = FALSE OR (
      clone_to_emulator_version = TRUE AND mode = 'clone' AND agent_id IS NULL
      AND emulator_type = '86box' AND emulator_package_id IS NOT NULL
    )
  );
