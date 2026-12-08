CREATE TABLE browser_reference_bindings (
  emulator_type VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  vm_name VARCHAR(64) CHARACTER SET ascii COLLATE ascii_general_ci NOT NULL,
  package_sha256 CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  bios_sha256 CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  cga_sha256 CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  install_sha256 CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  rights_reference VARCHAR(255) NOT NULL,
  bound_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (emulator_type, vm_name),
  CONSTRAINT fk_browser_reference_vm FOREIGN KEY (emulator_type, vm_name)
    REFERENCES browser_vms (emulator_type, vm_name),
  CONSTRAINT ck_browser_reference_digests CHECK (
    package_sha256 REGEXP '^[0-9a-f]{64}$' AND bios_sha256 REGEXP '^[0-9a-f]{64}$'
    AND cga_sha256 REGEXP '^[0-9a-f]{64}$' AND install_sha256 REGEXP '^[0-9a-f]{64}$'
  )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_uca1400_ai_ci;

ALTER TABLE vm_media
  ADD COLUMN uploaded_by_user_id UUID NULL,
  ADD CONSTRAINT fk_vm_media_browser_user FOREIGN KEY (uploaded_by_user_id) REFERENCES users (id),
  ADD CONSTRAINT ck_vm_media_browser_actor CHECK (
    uploaded_by_user_id IS NULL OR (emulator_type = 'pcjs' AND visibility = 'private')
  );
