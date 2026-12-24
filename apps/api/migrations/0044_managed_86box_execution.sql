ALTER TABLE virtual_machines
  ADD COLUMN emulator_package_id CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
  ADD CONSTRAINT fk_vm_emulator_package FOREIGN KEY (emulator_package_id) REFERENCES emulator_packages(package_id),
  ADD CONSTRAINT ck_vm_emulator_package CHECK (emulator_package_id IS NULL OR (execution_model = 'native' AND emulator_type = '86box'));

CREATE TRIGGER trg_vm_emulator_package_immutable BEFORE UPDATE ON virtual_machines FOR EACH ROW
BEGIN
  IF OLD.emulator_package_id IS NOT NULL AND NOT (NEW.emulator_package_id <=> OLD.emulator_package_id) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'A VM emulator package binding is immutable';
  END IF;
END;

ALTER TABLE registration_operations
  ADD COLUMN emulator_package_id CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
  ADD CONSTRAINT fk_registration_emulator_package FOREIGN KEY (emulator_package_id) REFERENCES emulator_packages(package_id);

ALTER TABLE vm_sessions
  ADD COLUMN emulator_package_id CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
  ADD CONSTRAINT fk_session_emulator_package FOREIGN KEY (emulator_package_id) REFERENCES emulator_packages(package_id),
  ADD KEY ix_session_emulator_package (agent_id, emulator_package_id, active_marker);
