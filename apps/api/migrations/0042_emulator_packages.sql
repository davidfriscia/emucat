CREATE TABLE emulator_packages (
  package_id CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL PRIMARY KEY,
  emulator_version VARCHAR(63) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  repository_id UUID NOT NULL,
  variant VARCHAR(80) NOT NULL,
  archive_sha256 CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  archive_size_bytes BIGINT UNSIGNED NOT NULL,
  expanded_size_bytes BIGINT UNSIGNED NOT NULL,
  file_count INT UNSIGNED NOT NULL,
  state ENUM('reserved', 'ready', 'deleting', 'deleted') NOT NULL,
  verification ENUM('verified', 'failed') NOT NULL DEFAULT 'failed',
  verified_at DATETIME(3) NULL,
  CONSTRAINT fk_emulator_packages_repository FOREIGN KEY (repository_id) REFERENCES repositories (id),
  CONSTRAINT ck_emulator_packages_digests CHECK (
    package_id REGEXP '^[0-9a-f]{64}$' AND archive_sha256 REGEXP '^[0-9a-f]{64}$'
  ),
  CONSTRAINT ck_emulator_packages_limits CHECK (
    archive_size_bytes BETWEEN 1 AND 1073741824
    AND expanded_size_bytes BETWEEN 1 AND 2147483648
    AND file_count BETWEEN 2 AND 10000
  ),
  CONSTRAINT ck_emulator_packages_verified CHECK (state = 'reserved' OR verified_at IS NOT NULL)
);

CREATE TABLE emulator_package_operations (
  id UUID NOT NULL PRIMARY KEY,
  kind ENUM('import', 'verify', 'delete') NOT NULL,
  state ENUM('pending', 'prepared', 'succeeded', 'cancelled') NOT NULL DEFAULT 'pending',
  agent_id UUID NOT NULL,
  repository_id UUID NOT NULL,
  requested_by_user_id UUID NOT NULL,
  package_id CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
  variant VARCHAR(80) NULL,
  last_error ENUM('sftp_unavailable', 'repository_conflict', 'verification_failed') NULL,
  created_at DATETIME(3) NOT NULL DEFAULT UTC_TIMESTAMP(3),
  active_marker TINYINT GENERATED ALWAYS AS (IF(state IN ('pending', 'prepared'), 1, NULL)) STORED,
  UNIQUE KEY uq_emulator_package_agent_active (agent_id, active_marker),
  UNIQUE KEY uq_emulator_package_id_active (package_id, active_marker),
  KEY ix_emulator_package_operation_time (created_at, id),
  CONSTRAINT fk_emulator_package_operation_agent FOREIGN KEY (agent_id) REFERENCES agents (id),
  CONSTRAINT fk_emulator_package_operation_repo FOREIGN KEY (repository_id) REFERENCES repositories (id),
  CONSTRAINT fk_emulator_package_operation_user FOREIGN KEY (requested_by_user_id) REFERENCES users (id),
  CONSTRAINT fk_emulator_package_operation_package FOREIGN KEY (package_id) REFERENCES emulator_packages (package_id),
  CONSTRAINT ck_emulator_package_operation_shape CHECK (
    (kind = 'import' AND variant IS NOT NULL AND (state IN ('pending', 'cancelled') OR package_id IS NOT NULL))
    OR (kind <> 'import' AND variant IS NULL AND package_id IS NOT NULL)
  )
);
