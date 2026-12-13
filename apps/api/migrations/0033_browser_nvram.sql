CREATE TABLE browser_nvram (
  vm_id UUID NOT NULL,
  revision UUID NOT NULL,
  target JSON NOT NULL,
  record JSON NULL,
  PRIMARY KEY (vm_id),
  CONSTRAINT ck_browser_nvram_bounds CHECK (
    OCTET_LENGTH(target) <= 512 AND (record IS NULL OR OCTET_LENGTH(record) <= 512)
  ),
  CONSTRAINT fk_browser_nvram_vm FOREIGN KEY (vm_id) REFERENCES browser_vms (storage_id)
    ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_uca1400_ai_ci;

CREATE TABLE browser_nvram_receipts (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  vm_id UUID NOT NULL,
  attempt UUID NOT NULL,
  fingerprint CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  receipt JSON NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_browser_nvram_attempt (vm_id, attempt),
  KEY ix_browser_nvram_receipt_order (vm_id, id),
  CONSTRAINT ck_browser_nvram_receipt_bounds CHECK (OCTET_LENGTH(receipt) <= 1024),
  CONSTRAINT fk_browser_nvram_receipt_vm FOREIGN KEY (vm_id) REFERENCES browser_nvram (vm_id)
    ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_uca1400_ai_ci;
