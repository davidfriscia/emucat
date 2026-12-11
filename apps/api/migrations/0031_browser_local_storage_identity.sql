-- A browser VM deleted and recreated under the same catalog key must never
-- discover the old VM's saved disk. No guest media is stored on the server.
ALTER TABLE browser_vms
  ADD COLUMN storage_id UUID NOT NULL DEFAULT (UUID()),
  ADD UNIQUE KEY uq_browser_vms_storage_id (storage_id);

CREATE TABLE browser_storage_namespace (
  singleton TINYINT UNSIGNED NOT NULL,
  id UUID NOT NULL,
  PRIMARY KEY (singleton),
  CONSTRAINT ck_browser_storage_namespace CHECK (singleton = 1)
) ENGINE=InnoDB;

INSERT INTO browser_storage_namespace (singleton, id) VALUES (1, UUID());
