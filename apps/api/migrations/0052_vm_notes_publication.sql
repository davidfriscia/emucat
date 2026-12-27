-- Absence of a row keeps a note private, including all notes from earlier releases.
CREATE TABLE public_vm_notes (
  emulator_type VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  vm_name VARCHAR(64) CHARACTER SET ascii COLLATE ascii_general_ci NOT NULL,
  note_etag VARCHAR(80) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  PRIMARY KEY (emulator_type, vm_name),
  CONSTRAINT fk_public_vm_notes_vm FOREIGN KEY (emulator_type, vm_name)
    REFERENCES virtual_machines (emulator_type, vm_name) ON DELETE CASCADE
) ENGINE=InnoDB;
