-- Publication changes catalog visibility, not VM ownership or private runtime authorization.
ALTER TABLE virtual_machines
  DROP CONSTRAINT ck_virtual_machines_engine_model,
  ADD CONSTRAINT ck_virtual_machines_engine_model CHECK (
    (execution_model = 'native' AND emulator_type IN ('86box', 'qemu', 'virtualbox'))
    OR (execution_model = 'browser' AND emulator_type = 'pcjs')
  );
