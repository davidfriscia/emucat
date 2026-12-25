ALTER TABLE vm_sessions
  ADD COLUMN volatile_emulator BOOLEAN NOT NULL DEFAULT FALSE,
  ADD CONSTRAINT ck_vm_sessions_volatile_emulator CHECK (
    volatile_emulator = FALSE OR (
      volatile_emulator = TRUE AND emulator_type = '86box' AND emulator_package_id IS NOT NULL
    )
  );

ALTER TABLE vm_workspaces
  ADD COLUMN volatile_emulator BOOLEAN NOT NULL DEFAULT FALSE,
  ADD CONSTRAINT ck_vm_workspaces_volatile_emulator CHECK (
    volatile_emulator = FALSE OR (
      volatile_emulator = TRUE AND emulator_type = '86box' AND purpose IN ('remote_volatile', 'remote_snapshot')
    )
  );
