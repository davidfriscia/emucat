# C3d-A — Archived 86Box CFG acquisition and persistence

**Recommendation: acquire the root CFG on the backend after archive publication (A), store its exact
bytes privately per archived version, and generate the hardware description in-process on demand.**
Use a single post-commit hook for new publications, with selective refresh for missing copies. No
Agent change is needed for repositories the API can read. An Agent-only direct SFTP installation
must configure server access to enable capture; its existing publication workflows stay available
without it. Nothing is implemented by this proposal.

Assessed baseline: `bf31050f74393d98a59b2333e5db0b2a524a08d8` on `origin/develop`. The approved
[C3c-R1 module](c3c-r1-implementation-report.md#standalone-module-and-json-contract) remains
`describe86BoxHardware(cfgText, version)`: no repository, database or API dependencies, no runtime
inference, no package whitelist. This proposal supersedes the earlier recommendation to defer
persisting the original CFG. It assumes the owner's rule that all archive changes go through
EmuCat's existing workflows.

## Publication and lifecycle

Use [`RegistrationCoordinator.commit`](../../../apps/api/src/registration/coordinator.ts#L1724),
**after the DB commit and outside the transaction/connection**, as the single capture dispatch point.
Agent verification (direct or relay), server clone verification, and registration reconciliation
already converge there. Dispatch only committed native 86Box versions, by exact `versionId`.
Dispatch must not be awaited on the publication acknowledgement or enter its rollback/error path.
Use one small, bounded in-process task slot/queue, deduplicate by version ID, and attempt once per
commit. A replay may reoffer a missing copy without re-reading a captured one. If the task is dropped,
the server restarts, or the repository is unavailable, manual refresh uses the same acquisition
function. No persistent job table, polling, periodic sync or repository watcher.

| Workflow                                                                  | What happens now                                                                                                                                                                                                                    | CFG action                                                                                                                                                                                                                                                                                                         |
| ------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Register an 86Box VM (copy or transfer)                                   | The verified published archive gets a new master UUID in `commitIn`.                                                                                                                                                                | Capture the exact published version. Agent discovery/local files are not evidence.                                                                                                                                                                                                                                 |
| Create snapshot, including preserved manual workspace and Remote Snapshot | `createSnapshot` and `commitSnapshotIn` create a new archive UUID; workspace publication calls the same coordinator.                                                                                                                | Capture the resulting CFG; never assume it equals the parent CFG.                                                                                                                                                                                                                                                  |
| Replace master / Remaster from local copy                                 | `RemasterCoordinator.commitIn` inserts a new master and tombstones replaced versions.                                                                                                                                               | Capture the new master; remove only the CFG metadata for versions actually deleted.                                                                                                                                                                                                                                |
| Promote an existing snapshot                                              | `RemasterCoordinator.promote` changes kind and ancestry while preserving the chosen version UUID, repository, object and digest.                                                                                                    | Keep its row and historical version context. No SFTP read for a successful promotion.                                                                                                                                                                                                                              |
| Clone a master/snapshot, including an explicit target-package clone       | `ServerCloneRunner` copies member bytes, rewrites the VM manifest, validates the destination, then calls `commitServerClone`. The destination has a new version and archive digest even when the CFG is identical.                  | Copy the existing CFG value into an independent destination row only with explicit byte-preserving proof and the verified same root member SHA-256; otherwise selectively read the published destination. Use the destination's declared package context, not the source row's context or a live dependency on it. |
| Clone a tested workspace / Apply Tested Workspace                         | Tested clone uses `server.clone_tested_request` to publish from the stopped Agent workspace, not the server archive copier. Apply is `remaster` with a migration workspace and commits the new version and target binding together. | Capture the new destination in both cases; never inherit the tested base's CFG just because the action is named Clone.                                                                                                                                                                                             |
| Change Emulator Version without applying the workspace                    | `reserveMigration` calls `finish` to switch the VM-level binding; no archive or version is created.                                                                                                                                 | Keep the archived bytes and their recorded publication context. Current binding may differ and should be labelled separately, not silently applied to all historic archives. No archive I/O.                                                                                                                       |
| Delete a version or VM                                                    | Individual deletion/remaster can leave `vm_versions` rows with `vm_version_deletions` tombstones; whole-VM purge physically removes the version tree.                                                                               | Hide and fence as soon as deletion starts; delete the CFG in the transaction that confirms the archive `deleted`/`absent` (including server and Agent paths). Cascade on physical version deletion. A retained or retired-but-still-usable version keeps its metadata.                                             |
| Start, Restore, Sync, Volatile Start, or Dry Run                          | These select/prepare a working copy or run the emulator, but do not publish a new archive.                                                                                                                                          | No capture, rewrite or refresh. A subsequent explicit publication is a separate operation.                                                                                                                                                                                                                         |
| Existing version without a capture                                        | The API can resolve an exact existing version by ID even with the Agent offline.                                                                                                                                                    | Offer a per-version Acquire/Refresh action; it does not edit the archive. No fleet scan or automatic backfill is required.                                                                                                                                                                                         |

Relevant code: [snapshot publication](../../../apps/api/src/workspaces/coordinator.ts),
[remaster](../../../apps/api/src/versions/remaster.ts), [server clone](../../../apps/api/src/clones/server-runner.ts),
[clone commit](../../../apps/api/src/clones/commit.ts), [binding-only vs. Apply](../../../apps/api/src/workspaces/version-migration.ts),
[version deletion](../../../apps/api/src/cleanup/version-deletions.ts) and
[VM purge](../../../apps/api/src/cleanup/vm-deletion-purge.ts). This follows the existing
[master/snapshot lifecycle](../../decisions/0048-master-and-snapshot-lifecycle.md),
[server repository access](../../decisions/0055-server-repository-access.md) and
[accounted-for migration](../../decisions/0085-native-86box-version-migration.md) decisions.

## Selective read and repository access

- Resolve the positively authorized `(emulatorType, vmName, versionId)` to the committed repository,
  exact object key, byte length, archive digest and registration manifest digest (where present).
  No client path, offset, label or live Agent may supply the object identity.
- Reuse `repositoryRecord` / `RepositoryAccess.open` / `openReader`, then `inspectZip` and
  `readEntry` on **the same SFTP session and handle**. This is a small internal operation reusing
  the archive primitives, not an HTTP call to Archive Explorer. Composing `ArchiveInspection.entry`
  and `withArchive` today would commonly open two connections on a cold index and build view trees
  that capture does not need. Keep the Explorer contract and its own cache unchanged.
- Resolve the exact root entry `86box.cfg`, as the existing server clone does. Never match a nested
  file or an ambiguous entry. Enforce observed ZIP size, bounded directory and manifest under the
  existing inspection policy, and a 1 MiB maximum for both compressed and uncompressed CFG before
  extraction. Apply a total deadline and close on abort. Validate local header, CRC, complete size
  and member SHA-256 from the validated manifest. Where a registered manifest digest exists it must
  match. A legacy version with no registered manifest digest can use a structurally valid manifest
  and matching member hash under the single-writer assumption, labelled `manifest/self-described`;
  do not claim registered-manifest verification or reuse it as clone identity proof. No manifest,
  malformed object, duplicate, missing root or exceeded bound means unavailable, not partial bytes.
- Re-stat on the same connection after reading and compare size/mtime where reported. Before
  inserting, re-check the original `(versionId, repositoryId, archiveKey, archiveSize, archiveSha256)`
  and existing deletion fences under a short DB lock (reuse `lockUsableVersion` checks with the
  applicable lock ordering). Never hold a DB lock over SFTP. SFTP mtime/length, a trusted manifest
  and member verification **do not re-hash the entire archive**, and inspection must not do so.
  No archive or medium is downloaded, extracted to disk, or followed from a CFG path.

| Transfer configuration                            | Server-side capture availability                                                                                                                                                                                                                                                                                                                        |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Agent direct SFTP (`sftp`, or successful `auto`)  | Agent uses its own credentials and network path. The API separately needs its configured SSH key, `known_hosts`, readable object/root, and a reachable endpoint (optionally `serverHost`/`serverPort`). Agent success does not imply any of these.                                                                                                      |
| Agent relay (`relay`, or `auto` fallback)         | HTTPS relay already uses the API's own `RepositoryAccess` for publication; the final object was reachable from the API. Acquire via that same repository interface, not via an Agent relay request or its transfer spool. Later outages/permission changes remain possible.                                                                             |
| Server-side archive copy                          | Already requires server repository access. The existing clone verifies the source and destination and preserves the CFG member. No new whole-archive read is justified for metadata.                                                                                                                                                                    |
| Endpoint or key unavailable / repository disabled | A server-only access failure does not prevent publication via a separately working Agent path. A DB-disabled repository still follows the existing publication refusal. Missing metadata is recoverable once server reads are permitted again. Existing captures are readable without SFTP or the Agent. Never bypass host-key/authentication failures. |

Evidence: [access setup](../../../apps/api/src/config.ts), [repository endpoint](../../../apps/api/src/registration/repositories.ts#L59),
[positioned SSH reader](../../../apps/api/src/repository-access/ssh.ts#L944),
[relay service](../../../apps/api/src/transfers/service.ts),
[ZIP manifest validation](../../../apps/api/src/archives/manifest.ts#L266),
[whole-entry verification](../../../apps/api/src/archives/extract.ts#L267) and
[Archive Explorer](../../../apps/api/src/archives/inspection.ts). No live repository availability is inferred.

## Local measurements and A/B comparison

Windows, Node 22.22.3. The API's real SFTP client connected to the repository's authenticated
loopback [test SFTP server](../../../apps/api/test/sftp-server.ts). Synthetic
[`vmZip64`](../../../apps/api/test/archive-sources.ts#L442) objects were served by positions from
virtual segments (no multi-GiB file materialized). The disk was a stored zero-filled member; the
`socket7.cfg` fixture was 912 B decoded. Each row is 12 samples after one warm-up, with a fresh SSH
connection each time. Handshake timing includes credentials/known-hosts reading and SFTP setup;
total is through open, directory/manifest, verified CFG read and post-read stat, excluding DB,
handle/session teardown and JSON generation. Byte counts are SFTP READ payloads, not protocol framing.

| Synthetic archive                                              | Index + manifest read (B) | CFG payload / CFG step (B) | Total read (B) / SFTP READ requests | SSH/SFTP setup median (ms) | Total median / p95 (ms) |
| -------------------------------------------------------------- | ------------------------: | -------------------------: | ----------------------------------: | -------------------------: | ----------------------: |
| 64 MiB ZIP, stored CFG                                         |                     66056 |                  912 / 951 |                          67007 / 10 |                        5.5 |              9.5 / 12.4 |
| 5 GiB ZIP64, deflated CFG beyond 4 GiB                         |                     66286 |                  473 / 512 |                          66798 / 11 |                        4.2 |              8.1 / 14.7 |
| Same ZIP64 with 128 KiB gap before CFG                         |                     66286 |                  473 / 512 |                          66798 / 11 |                        3.9 |               7.6 / 9.6 |
| 5 GiB ZIP64, 1000 additional small entries                     |                    188363 |                  473 / 512 |                         188875 / 15 |                        3.8 |             15.2 / 22.4 |
| Compact 5 GiB ZIP64, delayed READ responses (+10 ms per reply) |                     66286 |                  473 / 512 |                          66798 / 11 |                        4.4 |           187.3 / 215.5 |

The index column includes the bounded EOF search (up to 65577 B), central directory (including the
ZIP64 records) and manifest reads. In compact layouts this tail probe overlaps the last 64125 B
of the ZIP disk or 64294 B of the ZIP64 disk and reads the CFG payload once incidentally, in addition
to its intentional read. The padded and 1000-entry ZIP64 layouts touch no disk member bytes. The
implementation does not stream disk data to find a header. Metadata size and connection/reply latency,
not archive size, account for the observed acquisition cost. The artificial READ delay is a
sensitivity check, not a NAS/relay or WAN measurement.

`describe86BoxHardware` first call (profile already imported, first profile identity hash included)
was **12.1 ms**; warmed median/p95 **0.59 / 0.99 ms** (200 calls after 20 warm-ups). A local
copy of the synthetic CFG read and SHA-256 hashed in **0.13 / 0.20 ms** median/p95 over 200 warm
samples. The latter is a lower bound for local capture, not an Agent transfer benchmark.

| Alternative                           | Assessment                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **A — Backend post-publication**      | Independently links verified members to the committed version, handles existing and server-created archives, and needs no wire or Agent change. A single short connection and bounded reads suffice on the tested layouts. It needs server-side access, and latency can increase with metadata count/network. Keep it off the publication critical path.                                                                                                                                                                                                                                                                     |
| **B — Agent during archive creation** | Could reuse the exact bytes fed into packaging, avoiding an extra repository read and covering new direct-only publications. Must not send a separate read of a mutable working CFG; bind the captured bytes/hash to the exact manifest, published object and operation. Requires a bounded authenticated upload outside the control WebSocket, capability/old-Agent handling and coordination across both transports. Does not by itself cover server-side clones or historical captures. Not justified unless a deployment must capture with permanently Agent-only access, or measured real acquisition cost warrants it. |

## Persistence, API and web

Use one private MariaDB child row per `vm_versions.id` (PK/FK with `ON DELETE CASCADE`): byte
length, plaintext CFG SHA-256, verified manifest digest/evidence tier, capture time and an opaque
`MEDIUMBLOB` for the exact original bytes. Limit bytes before persistence. The CFG can contain
arbitrary comments, paths and private values; do not store possible secrets in cleartext. Seal its
bytes with authenticated encryption and one dedicated server key from an existing restricted
`config/` mount (bind associated data to the version UUID and archive identity; store only the
envelope nonce/tag/version with the ciphertext). No new storage service. Never reuse SSH/session
credentials or put the key in the DB, logs, frontend, or Git. This retains exact bytes including
BOM, line endings and unrecognized keys. The existing [`emucatctl` dump](../../../deploy/bin/emucatctl#L743)
already uses `--hex-blob`; back up/recover the key with the existing protected host `config/`
backup, separately from the DB dump. Rehearse restoring exact bytes and missing-key behavior.
Follow existing backup retention; live deletion does not rewrite historical dumps.

Freeze the **declared interpretation context** separately from the optional capture so a failed
read or delayed refresh cannot pick up a later VM binding. Use the same forward-only migration to
add the nullable publication release and its source to `vm_versions`; set them in the existing
version insert, taking an explicit registration/target package where recorded, otherwise the
authoritative VM binding in that publication transaction. Do not make this context a new foreign
key or launch condition. The snapshot
registration currently does not carry a package ID. The `emulator_packages.emulator_version`
string is context, not an assertion that these CFG bytes were generated by that executable.
For older rows use an exact release only if a matching publication receipt proves its context.
If unknown, show declared-only, distinct from a known unsupported version; do not infer a release
from `emu_build_num`, a filename, the current VM package, or the nearest profile. No change to
version promotion or execution binding semantics.

- **API / contracts:** version-scoped admin `GET .../hardware` for status and description, and
  same-origin authenticated `POST .../hardware/refresh` for bounded acquisition of that version.
  Reuse the native version authorization model, including deletion fencing and `no-store`.
  Return only safe resolution/status codes and the allowlisted hardware JSON, never raw CFG,
  arbitrary parser/repository messages or host paths. Log version ID and stable error codes only.
  An acquisition error cannot undo or delay a successful publication; a bad explicit refresh
  cannot overwrite a previously verified copy. If a stable identity disagrees with a stored digest,
  report it instead of attaching different bytes. Invalid text/encoding can still be captured as
  bytes but reported as not interpretable. Decode strictly (currently UTF-8), then run the unchanged
  Inspector in-process. No persisted JSON, cache or invalidation machinery: a later profile revision
  naturally describes the same bytes on read.
- **Web:** add a Hardware action/panel on the selected native 86Box master/snapshot in
  [`Versions.tsx`](../../../apps/web/src/components/Versions.tsx), using
  [`api.ts`](../../../apps/web/src/api.ts). Show archived version and profile context, unavailable
  vs. missing CFG vs. unsupported release, and one explicit Acquire/Refresh action. No public
  projection, CFG download/editor, auto-polling, or changes to launch/restore.

## Proposed implementation order

1. Implement the bounded one-session read and verification (no side effects), and qualify stored,
   deflated and ZIP64 using the existing positioned/SFTP fixtures. Cover non-root, missing and
   oversized entries, changed object, spoofed manifest, timeout and access failures.
2. Add version context, the private row, key handling and deletion fencing. Test concurrent
   publish/delete/refresh, idempotency, a failed capture with successful publication, copying a
   byte-preserving member and showing an old version after binding-only migration. Extend the
   existing [registration](../../../apps/api/test/registration.test.ts),
   [snapshot](../../../apps/api/test/snapshots.test.ts), [remaster](../../../apps/api/test/remaster.test.ts),
   [clone](../../../apps/api/test/clones.test.ts) and [relay](../../../apps/api/test/relay.test.ts) suites.
3. Wire the single post-commit dispatch, then the admin read/refresh and version UI. Verify a
   server-unreachable direct publication still succeeds, recovery works after fixing access,
   and already captured data remains usable while both Agent and repository are offline. Rehearse
   the database/config backup and restore before enabling capture.

The assessment exercised the reader and Inspector locally, not the proposed database/API/GUI
integration. The existing Inspector/ZIP64/extraction unit suites passed (91 tests; seven
source-checkout regeneration cases skipped). No MARS, MOON, NAS, registered archive, real Agent
or VM was accessed or modified.
