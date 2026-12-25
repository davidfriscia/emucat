ALTER TABLE vm_sessions
  ADD COLUMN package_placement ENUM('reused', 'installed', 'temporary') NULL,
  ADD COLUMN package_transport ENUM('sftp', 'relay') NULL;

-- A source workspace is authorized while packaging, but the finished clone is not dependent on it.
ALTER TABLE registration_operations DROP CONSTRAINT fk_clone_tested_workspace;
