# Exact B3 crosswalk and future immutable attachment

## Read-only dry-run

`pnpm --filter @emucat/api exec tsx src/browser-construction/cli.ts crosswalk /absolute/path/to/evidence.json`
reads at most 8 MiB and 512 inventory rows. Provide `{version:1,candidate,inventory}`.
Candidate has `{definition,assets,disks}`. Inventory rows have the same evidence plus
`membership:{profileId,revision,tupleId}` and nullable `attachedDigest`. `definition` is an
independently digest-valid recipe materialized from reviewed evidence; never project a historical row
from a convenient label. Each asset record has `{binding,assetId,repository,revision,sourcePath,
originalSha256?,decoded:{bytes,sha256}}`; disk records have `{slot,templateId,table,type,chs}`.

Require exact source repository, revision, root and hashed closure; exact effective hardware and local
relationships; firmware use, identity, original metadata when supplied and decoded hash/length; all
applicable disk slots, template identity, controller table, drive type and full CHS. Not a fuzzy search
on family name, RAM total or disk capacity. Match evidence uses stable construction order and IDs.
Preserve existing B3 membership, firmware and template IDs as-is. Exact same binding is `already-attached`;
otherwise a lone clean match is only `review-attachment`. Zero, multiple, duplicate or conflicting rows have
no disposition; even an otherwise unique row is not proposed if there are conflicting same-root rows.
The mechanism reports `source_provenance`, `hardware_semantics`, `firmware_identity`, `storage_association`,
`immutable_attachment` or `duplicate_membership`, and never writes.

Three dry-run fixtures use the documented B4 tuple IDs and revision-2 memberships, existing curated
asset IDs/digests, exact native source definitions and hardware/disk facts. They yielded three individually
unique, review-only results. This exercises the exact reconciliation mechanics; it is **not** an export
of B3 or proof of what is stored on MARS. The original B3 inventory and asset evidence are needed to produce
reviewed production rows; an authorized export could supply equivalent normalized evidence. Leave incomplete
rows explicitly unresolved, including the other 127 tuple associations. A compiler projection is not a
substitute for missing B3 identities. Do not change old B3 identifiers, inventory, firmware blobs or templates.

## Proposed additive MariaDB model (not implemented)

| Table                                      | Key and rule                                                                                                                                                                                                                                                                 |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `browser_machine_construction_definitions` | Binary SHA-256 primary key; store canonical bytes, schema/engine/source metadata and import receipt. On a duplicate, compare length and bytes. Different bytes under the same digest are an integrity failure.                                                               |
| `browser_hardware_membership_construction` | PK `(profile_id, revision, tuple_id)` and FK to `browser_hardware_revision_tuples`; FK to definition digest. A unique `(profile_id, revision, tuple_id, definition_digest)` supports the VM FK. Insert only, never reassign.                                                 |
| `browser_hardware_construction_asset_uses` | Membership, definition digest and local use ID as key; FK to existing exact firmware binding and existing asset (using its tuple ordinal or existing unique tuple/asset key) plus verification metadata. Invalid/missing storage or firmware associations block publication. |
| `browser_vm_construction_binding`          | Optional one row per existing `browser_vm_hardware` identity, with an exact composite membership/digest FK. Create in the same transaction as a **new** generic VM. Missing row preserves B2/B4 launch, never chooses the latest available digest.                           |

Store only metadata in a B3 supplement: deduplicated canonical definition, exact membership/source receipt,
and existing asset/template cross-references. Before writes, dry-run the whole artifact. Then lock exact
membership and asset/template rows, rerun validation and compare immutable existing records. Commit receipt,
definitions and attachments atomically; identical reruns are no-ops. Conflicts fail without replacing assets,
editing existing published identities, or changing the default tuple. Construct a new draft revision for changed
semantics and publish only after review, compatibility and policy/qualification checks. Publication and
technical eligibility remain independent. Retirement stops new creation but does not alter pinned historical
VMs; launching a bound retired revision still rechecks the exact runtime and assets under existing policy.
Do not delete reachable definitions, attachments or assets; exact digests are needed to replay and audit.

Deploy additive application/database support before any matching new release activation, only after a
separate decision and approval. Verify paired backups of DB and private assets, receipt/digest checks and
restore reconciliation. Rollback disables new binding creation and returns legacy B2/B4 to the prior verified
pin; any new-binding VM whose runtime is inactive reports unavailable, never a silent legacy downgrade.
No migration, import, publication, retirement or deployment is performed in B1.
