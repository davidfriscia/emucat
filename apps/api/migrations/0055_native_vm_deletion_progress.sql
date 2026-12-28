ALTER TABLE vm_deletion_reservations
  ADD COLUMN repository_dirs_cleaned_at DATETIME(3) NULL;

UPDATE vm_deletion_reservations
SET next_retry_at = NULL, last_error_code = NULL
WHERE completed_at IS NULL AND emulator_type IN ('86box', 'qemu');

UPDATE vm_version_deletions
SET next_retry_at = NULL
WHERE state = 'deleting' AND vm_deletion_id IS NOT NULL AND emulator_type IN ('86box', 'qemu');
