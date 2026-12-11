CREATE TABLE browser_server_media (
  owner_id UUID NOT NULL,
  kind ENUM('hard-disk', 'personal-floppy') NOT NULL,
  media_id UUID NOT NULL,
  vm_id UUID NULL,
  revision UUID NOT NULL,
  last_attempt UUID NULL,
  fingerprint CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
  metadata JSON NOT NULL,
  file_id UUID NULL,
  sha256 CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
  byte_length INT UNSIGNED NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (owner_id, kind, media_id),
  UNIQUE KEY uq_browser_server_media_file (file_id),
  CONSTRAINT fk_browser_server_media_owner FOREIGN KEY (owner_id) REFERENCES users (id),
  CONSTRAINT fk_browser_server_media_vm FOREIGN KEY (vm_id) REFERENCES browser_vms (storage_id)
    ON DELETE CASCADE,
  CONSTRAINT ck_browser_server_media_identity CHECK (
    (kind = 'hard-disk' AND vm_id IS NOT NULL AND vm_id = media_id AND file_id IS NOT NULL)
    OR (kind = 'personal-floppy' AND vm_id IS NULL)
  ),
  CONSTRAINT ck_browser_server_media_publication CHECK (
    (file_id IS NULL AND sha256 IS NULL AND byte_length IS NULL)
    OR (file_id IS NOT NULL AND sha256 IS NOT NULL AND byte_length BETWEEN 1 AND 49090560)
  )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_uca1400_ai_ci;

CREATE TABLE browser_server_media_receipts (
  owner_id UUID NOT NULL,
  kind ENUM('hard-disk', 'personal-floppy') NOT NULL,
  media_id UUID NOT NULL,
  attempt UUID NOT NULL,
  fingerprint CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  receipt JSON NOT NULL,
  expires_at DATETIME(3) NOT NULL,
  PRIMARY KEY (owner_id, attempt),
  KEY ix_browser_server_receipts_expiry (owner_id, expires_at),
  CONSTRAINT fk_browser_server_receipts_media FOREIGN KEY (owner_id, kind, media_id)
    REFERENCES browser_server_media (owner_id, kind, media_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_uca1400_ai_ci;
