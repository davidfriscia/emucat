CREATE TABLE browser_vm_hardware (
  emulator_type VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  vm_name VARCHAR(64) CHARACTER SET ascii COLLATE ascii_general_ci NOT NULL,
  profile_id VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  revision INT UNSIGNED NOT NULL,
  tuple_id VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  disk_template_id VARCHAR(24) CHARACTER SET ascii COLLATE ascii_bin NULL,
  creation_sha256 CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  PRIMARY KEY (emulator_type, vm_name),
  CONSTRAINT fk_browser_vm_hardware_vm FOREIGN KEY (emulator_type, vm_name)
    REFERENCES browser_vms (emulator_type, vm_name),
  CONSTRAINT fk_browser_vm_hardware_tuple FOREIGN KEY (profile_id, revision, tuple_id)
    REFERENCES browser_hardware_revision_tuples (profile_id, revision, tuple_id),
  CONSTRAINT fk_browser_vm_hardware_disk FOREIGN KEY (disk_template_id)
    REFERENCES browser_disk_templates (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_uca1400_ai_ci;

CREATE TRIGGER trg_browser_vm_hardware_immutable BEFORE UPDATE ON browser_vm_hardware FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Browser VM hardware bindings are immutable';

-- Add exact Creator revisions to the populated B3 library; leave all original revisions intact.
CREATE TEMPORARY TABLE b4_creator_revisions AS
  SELECT t.profile_id, t.id AS tuple_id, MAX(r.revision) + 1 AS revision,
    JSON_VALUE(t.evidence, '$.display_name') AS title
  FROM browser_hardware_tuples t
  JOIN browser_hardware_revisions r ON t.profile_id = r.profile_id
  WHERE t.id IN ('config-9fbbe8a61850c1a18cd8', 'config-82fd7b5061557fcf79ef', 'config-f8611ecfdd546471bc08')
    AND NOT EXISTS (
      SELECT 1 FROM browser_hardware_revision_tuples rt
      JOIN browser_hardware_revisions prior USING (profile_id, revision)
      WHERE rt.tuple_id = t.id AND prior.state IN ('published', 'retired')
    )
  GROUP BY t.profile_id, t.id, title;

START TRANSACTION;
INSERT INTO browser_hardware_revisions (profile_id, revision, title, default_tuple_id)
  SELECT profile_id, revision, title, tuple_id FROM b4_creator_revisions;
INSERT INTO browser_hardware_revision_tuples (profile_id, revision, tuple_id)
  SELECT profile_id, revision, tuple_id FROM b4_creator_revisions;
UPDATE browser_hardware_revisions r JOIN b4_creator_revisions b USING (profile_id, revision)
  SET r.state = 'published';
UPDATE browser_hardware_tuples t JOIN b4_creator_revisions b ON b.tuple_id = t.id
  SET t.qualification = 'experimental'
  WHERE t.id = 'config-9fbbe8a61850c1a18cd8' AND t.qualification = 'inventoried';
COMMIT;
DROP TEMPORARY TABLE b4_creator_revisions;
