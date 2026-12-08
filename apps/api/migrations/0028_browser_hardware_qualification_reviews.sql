CREATE TABLE browser_hardware_qualification_reviews (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  tuple_id VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  previous_status ENUM('inventoried', 'experimental', 'validated', 'unsupported') NOT NULL,
  qualification ENUM('inventoried', 'experimental', 'validated', 'unsupported') NOT NULL,
  evidence_kind ENUM('automated', 'owner_reported') NOT NULL,
  evidence VARCHAR(2000) NOT NULL,
  reviewed_by CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  reviewed_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY idx_hardware_qualification_tuple (tuple_id, id),
  CONSTRAINT fk_hardware_qualification_tuple FOREIGN KEY (tuple_id)
    REFERENCES browser_hardware_tuples (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_uca1400_ai_ci;
