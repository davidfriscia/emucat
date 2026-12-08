-- One-off B1-R1 operation. Inputs are session variables set by the runbook.
-- Do not use against a schema newer than B1, or with concurrent deployments.
DELIMITER //
BEGIN NOT ATOMIC
  DECLARE fixture_name VARCHAR(64) CHARACTER SET ascii COLLATE ascii_general_ci
    DEFAULT 'IBM AT - Reference Machine';
  DECLARE marker VARCHAR(255)
    DEFAULT 'Synthetic private browser catalog fixture for B1 integration acceptance. No runtime or guest media attached.';
  DECLARE selected_owner UUID DEFAULT NULL;
  DECLARE actual_owner UUID DEFAULT NULL;
  DECLARE owner_active BOOLEAN DEFAULT FALSE;
  DECLARE parent_name VARCHAR(64) DEFAULT NULL;
  DECLARE subtype_name VARCHAR(64) DEFAULT NULL;
  DECLARE pristine BOOLEAN DEFAULT FALSE;
  DECLARE dependent BOOLEAN DEFAULT FALSE;
  DECLARE EXIT HANDLER FOR SQLEXCEPTION
  BEGIN
    ROLLBACK;
    RESIGNAL;
  END;

  IF DATABASE() IS NULL OR NOT (BINARY DATABASE() <=> BINARY @fixture_db)
     OR @@foreign_key_checks <> 1 OR @@check_constraint_checks <> 1
     OR @fixture_action IS NULL OR BINARY @fixture_action NOT IN ('create', 'verify', 'remove')
     OR @fixture_owner IS NULL
     OR @fixture_owner NOT REGEXP '^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Invalid database, action or owner input, or checks disabled';
  END IF;

  START TRANSACTION;
  IF (SELECT COUNT(*) FROM schema_migrations) <> 22
     OR EXISTS (SELECT 1 FROM schema_migrations WHERE finished_at IS NULL)
     OR NOT EXISTS (SELECT 1 FROM schema_migrations WHERE version = '0022_browser_vm_foundation') THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Requires the complete B1 schema and no later migrations';
  END IF;
  IF EXISTS (
    SELECT 1 FROM virtual_machines v LEFT JOIN browser_vms b
      USING (emulator_type, vm_name, execution_model)
    WHERE v.execution_model = 'browser' AND b.owner_user_id IS NULL
  ) OR EXISTS (
    SELECT 1 FROM browser_vms b LEFT JOIN virtual_machines v
      USING (emulator_type, vm_name, execution_model)
    WHERE v.vm_name IS NULL
  ) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Inconsistent browser parent/subtype rows; no changes made';
  END IF;

  SELECT id, disabled_at IS NULL INTO selected_owner, owner_active
    FROM users WHERE id = CAST(@fixture_owner AS UUID) FOR UPDATE;
  IF selected_owner IS NULL OR (@fixture_action = 'create' AND NOT owner_active) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Selected owner is missing or disabled for creation';
  END IF;

  SELECT vm_name, execution_model = 'browser' AND visibility = 'private'
      AND (BINARY description <=> BINARY marker)
      AND display_name IS NULL AND registered_by_user_id IS NULL AND discovered_by_agent_id IS NULL
    INTO parent_name, pristine
    FROM virtual_machines WHERE emulator_type = 'pcjs' AND vm_name = fixture_name FOR UPDATE;
  SELECT vm_name, owner_user_id INTO subtype_name, actual_owner
    FROM browser_vms WHERE emulator_type = 'pcjs' AND vm_name = fixture_name FOR UPDATE;

  -- Guard both FK-backed and independently keyed B1 data. No cascade is expected.
  SELECT EXISTS (
    SELECT 1 FROM vm_versions WHERE emulator_type = 'pcjs' AND vm_name = fixture_name
    UNION ALL SELECT 1 FROM vm_sessions WHERE emulator_type = 'pcjs' AND vm_name = fixture_name
    UNION ALL SELECT 1 FROM agent_vm_state WHERE emulator_type = 'pcjs' AND vm_name = fixture_name
    UNION ALL SELECT 1 FROM vm_media WHERE emulator_type = 'pcjs' AND vm_name = fixture_name
    UNION ALL SELECT 1 FROM vm_media_suppressions WHERE emulator_type = 'pcjs' AND vm_name = fixture_name
    UNION ALL SELECT 1 FROM vm_tags WHERE emulator_type = 'pcjs' AND vm_name = fixture_name
    UNION ALL SELECT 1 FROM vm_version_tags WHERE emulator_type = 'pcjs' AND vm_name = fixture_name
    UNION ALL SELECT 1 FROM vm_media_tags WHERE emulator_type = 'pcjs' AND vm_name = fixture_name
    UNION ALL SELECT 1 FROM vm_workspaces WHERE emulator_type = 'pcjs' AND vm_name = fixture_name
    UNION ALL SELECT 1 FROM vm_verifications WHERE emulator_type = 'pcjs' AND vm_name = fixture_name
    UNION ALL SELECT 1 FROM registration_operations WHERE emulator_type = 'pcjs' AND (vm_name = fixture_name OR clone_source_vm_name = fixture_name)
    UNION ALL SELECT 1 FROM restore_operations WHERE emulator_type = 'pcjs' AND vm_name = fixture_name
    UNION ALL SELECT 1 FROM qemu_captures WHERE emulator_type = 'pcjs' AND vm_name = fixture_name
    UNION ALL SELECT 1 FROM local_copy_removals WHERE emulator_type = 'pcjs' AND vm_name = fixture_name
    UNION ALL SELECT 1 FROM vm_version_deletions WHERE emulator_type = 'pcjs' AND vm_name = fixture_name
    UNION ALL SELECT 1 FROM vm_remaster_operations WHERE emulator_type = 'pcjs' AND vm_name = fixture_name
    UNION ALL SELECT 1 FROM vm_clone_provenance WHERE emulator_type = 'pcjs' AND (vm_name = fixture_name OR source_vm_name = fixture_name)
    UNION ALL SELECT 1 FROM virtualbox_sources WHERE emulator_type = 'pcjs' AND vm_name = fixture_name
    UNION ALL SELECT 1 FROM virtualbox_operations WHERE emulator_type = 'pcjs' AND vm_name = fixture_name
  ) INTO dependent;
  IF dependent THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Unexpected fixture dependencies; no changes made';
  END IF;

  IF parent_name IS NULL AND subtype_name IS NULL THEN
    IF @fixture_action <> 'create' THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Fixture is absent';
    END IF;
    INSERT INTO virtual_machines (emulator_type, vm_name, execution_model, visibility, description)
      VALUES ('pcjs', fixture_name, 'browser', 'private', marker);
    INSERT INTO browser_vms (emulator_type, vm_name, execution_model, owner_user_id)
      VALUES ('pcjs', fixture_name, 'browser', selected_owner);
    COMMIT;
    SELECT 'created' AS outcome;
  ELSE
    IF NOT (BINARY parent_name <=> BINARY fixture_name)
       OR NOT (BINARY subtype_name <=> BINARY fixture_name)
       OR NOT (actual_owner <=> selected_owner)
       OR pristine IS NOT TRUE THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Identity, owner or fixture provenance conflict; no changes made';
    END IF;
    IF @fixture_action = 'remove' THEN
      DELETE FROM browser_vms WHERE emulator_type = 'pcjs' AND vm_name = fixture_name;
      DELETE FROM virtual_machines WHERE emulator_type = 'pcjs' AND vm_name = fixture_name;
      COMMIT;
      SELECT 'removed' AS outcome;
    ELSE
      COMMIT;
      SELECT IF(@fixture_action = 'create', 'already present; unchanged', 'verified') AS outcome,
        'pcjs' AS emulator_type, parent_name AS vm_name, 'browser' AS execution_model,
        'private' AS visibility, actual_owner AS owner_user_id, owner_active,
        dependent AS has_unexpected_dependencies;
    END IF;
  END IF;
END//
DELIMITER ;
