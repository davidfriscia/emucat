CREATE TABLE browser_construction_qualification_reviews (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  profile_id VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  revision INT UNSIGNED NOT NULL,
  tuple_id VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  definition_digest BINARY(32) NOT NULL,
  archive_digest BINARY(32) NOT NULL,
  capability_digest BINARY(32) NOT NULL,
  qualification ENUM('inventoried', 'experimental', 'validated', 'unsupported') NOT NULL,
  evidence_kind ENUM('automated', 'owner_reported') NOT NULL,
  evidence VARCHAR(2000) NOT NULL,
  reviewed_by CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  reviewed_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY idx_construction_qual_scope
    (profile_id, revision, tuple_id, definition_digest, archive_digest, capability_digest, id),
  CONSTRAINT fk_construction_qual_membership
    FOREIGN KEY (profile_id, revision, tuple_id, definition_digest)
    REFERENCES browser_hardware_membership_construction (profile_id, revision, tuple_id, definition_digest)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_uca1400_ai_ci;
