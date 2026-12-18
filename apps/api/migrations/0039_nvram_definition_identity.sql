-- Store an independent CMOS master per exact hardware definition and codec.
-- Existing v1 targets, revisions and receipts retain their byte representation.
ALTER TABLE browser_nvram
  ADD COLUMN definition_digest BINARY(32) NULL,
  ADD COLUMN codec VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NULL;
UPDATE browser_nvram
SET definition_digest = UNHEX(JSON_VALUE(target, '$.definitionDigest')),
    codec = JSON_VALUE(target, '$.codec');

ALTER TABLE browser_nvram_receipts
  ADD COLUMN definition_digest BINARY(32) NULL,
  ADD COLUMN codec VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NULL;
UPDATE browser_nvram_receipts r JOIN browser_nvram n ON n.vm_id = r.vm_id
SET r.definition_digest = n.definition_digest, r.codec = n.codec;

ALTER TABLE browser_nvram_receipts DROP FOREIGN KEY fk_browser_nvram_receipt_vm;
ALTER TABLE browser_nvram
  MODIFY definition_digest BINARY(32) NOT NULL,
  MODIFY codec VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  DROP PRIMARY KEY, ADD PRIMARY KEY (vm_id, definition_digest, codec);
ALTER TABLE browser_nvram_receipts
  MODIFY definition_digest BINARY(32) NOT NULL,
  MODIFY codec VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  DROP INDEX uq_browser_nvram_attempt,
  DROP INDEX ix_browser_nvram_receipt_order,
  ADD UNIQUE KEY uq_browser_nvram_attempt (vm_id, definition_digest, codec, attempt),
  ADD KEY ix_browser_nvram_receipt_order (vm_id, definition_digest, codec, id),
  ADD CONSTRAINT fk_browser_nvram_receipt_vm
    FOREIGN KEY (vm_id, definition_digest, codec) REFERENCES browser_nvram (vm_id, definition_digest, codec)
    ON DELETE CASCADE;
