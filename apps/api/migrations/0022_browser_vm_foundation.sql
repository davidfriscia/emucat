-- Install native backstops before the common identity can represent PCjs.
ALTER TABLE vm_versions
  ADD CONSTRAINT ck_vm_versions_native CHECK (emulator_type IN ('86box', 'qemu', 'virtualbox'));
ALTER TABLE agent_vm_state
  ADD CONSTRAINT ck_agent_vm_state_native CHECK (emulator_type IN ('86box', 'qemu', 'virtualbox'));
ALTER TABLE vm_sessions
  ADD CONSTRAINT ck_vm_sessions_native CHECK (emulator_type IN ('86box', 'qemu', 'virtualbox'));
ALTER TABLE local_copy_removals
  ADD CONSTRAINT ck_local_copy_removals_native CHECK (emulator_type IN ('86box', 'qemu', 'virtualbox'));
ALTER TABLE vm_remaster_operations
  ADD CONSTRAINT ck_vm_remaster_operations_native CHECK (emulator_type IN ('86box', 'qemu', 'virtualbox'));
ALTER TABLE vm_clone_provenance
  ADD CONSTRAINT ck_vm_clone_provenance_native CHECK (emulator_type IN ('86box', 'qemu', 'virtualbox'));

ALTER TABLE virtual_machines
  ADD COLUMN execution_model VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'native',
  ADD UNIQUE KEY uq_virtual_machines_identity_model (emulator_type, vm_name, execution_model),
  ADD KEY ix_virtual_machines_execution_visibility (execution_model, visibility),
  ADD CONSTRAINT ck_virtual_machines_engine_model CHECK (
    (execution_model = 'native' AND emulator_type IN ('86box', 'qemu', 'virtualbox'))
    OR (execution_model = 'browser' AND emulator_type = 'pcjs' AND visibility = 'private')
  );

CREATE TABLE browser_vms (
  emulator_type VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  vm_name VARCHAR(64) CHARACTER SET ascii COLLATE ascii_general_ci NOT NULL,
  execution_model VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'browser',
  owner_user_id UUID NOT NULL,
  PRIMARY KEY (emulator_type, vm_name),
  KEY ix_browser_vms_owner (owner_user_id, emulator_type, vm_name),
  CONSTRAINT ck_browser_vms_model CHECK (execution_model = 'browser'),
  CONSTRAINT fk_browser_vms_identity FOREIGN KEY (emulator_type, vm_name, execution_model)
    REFERENCES virtual_machines (emulator_type, vm_name, execution_model),
  CONSTRAINT fk_browser_vms_owner FOREIGN KEY (owner_user_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_uca1400_ai_ci;

ALTER TABLE virtual_machines DROP CONSTRAINT ck_virtual_machines_emulator;
