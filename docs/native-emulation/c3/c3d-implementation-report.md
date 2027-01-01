# C3d — Archived 86Box hardware configuration

**Review candidate only.** Native 86Box management now has a private, read-only Hardware page
for the current master and available snapshots. This implements the approved
[C3d-A proposal](c3d-a-integration-proposal.md) with the owner's revisions: capture at publication
and on first view, no application encryption or new key, legacy fallback to the currently
associated package, and a presentation-only release override. The
[C3c-R1 Inspector](c3c-r1-implementation-report.md) is unchanged and remains independent.

## Acquisition and lifecycle

[`RegistrationCoordinator`](../../../apps/api/src/registration/coordinator.ts) records any declared
publication release as part of the catalog transaction and dispatches
[`ArchivedHardware`](../../../apps/api/src/archived-hardware.ts) only after the new 86Box version
commits and the transaction connection is released. The acknowledgement does not wait for
the capture. The in-process queue permits one running capture and up to seven additional versions,
coalesces repeated requests for a version, and times out a running acquisition after 15 seconds.
On restart or after a miss, first view or Refresh can acquire the exact archive. No watcher,
periodic sync, persistent jobs or full archive fetches were added.

| Archive operation                                                                       | Behavior                                                                                                                                                                                                                                                      |
| --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Registration Copy/Transfer, Snapshot, local Remaster                                    | Capture the new committed master or snapshot, including saved remote/manual workspaces.                                                                                                                                                                       |
| Server Clone / Clone to Emulator Version                                                | Reuse a saved source CFG only when the verified destination manifest/member SHA-256 proves identical bytes. Store it under the destination UUID and use the destination package context. Otherwise read the committed destination selectively.                |
| Clone Tested Workspace / Apply Tested Workspace                                         | The existing publication coordinator receives a newly packaged destination. Capture that destination, never the tested source CFG. Apply records the target package with the new master.                                                                      |
| Promote snapshot                                                                        | Same version and archive identity; keep capture and publication context without a read.                                                                                                                                                                       |
| Change Emulator Version without applying, Start, Restore, Sync, Volatile Start, Dry Run | No new archive or capture. Binding-only changes do not rewrite historical publication context.                                                                                                                                                                |
| Delete a version or VM                                                                  | Existing reservation/tombstone rules hide and fence the version immediately. A DB trigger removes the CFG when the archive is confirmed deleted/absent; physical version purge also cascades. A capture that loses the deletion race cannot recreate the row. |

Read only root `86box.cfg`, using one positioned SFTP session and handle, the existing ZIP/ZIP64
directory/manifest reader, and full-entry size, CRC and manifest SHA-256 checks. Match the
publication manifest digest when available. A legacy manifest without a digest in the
registration can verify its member but cannot attest the whole archive; this weaker evidence
is recorded internally. Compare remote size, restat the object, and check committed identity
and deletion fences again before writing. Both compressed and expanded CFG are limited to
1 MiB; directory/manifest limits come from the archive policy. No CFG value becomes a path,
and no file is extracted to local disk. The ZIP footer probe can incidentally read a bounded
tail of a nearby entry, as measured in the assessment.

Relay and server clone already use server-side SFTP. Agent direct SFTP alone does not guarantee
server access; without it publication still succeeds and Hardware can report the missing
access. A stored capture can be viewed or reinterpreted with both Agent and repository offline.
Refresh verifies the selected archive again and cannot overwrite a different previously
captured digest or erase a good capture after a failed read.

## Data, API and page

[`0056_archived_86box_cfg`](../../../apps/api/migrations/0056_archived_86box_cfg.sql) adds a nullable
publication release to `vm_versions` and one dependent row per captured version. The row holds
the original `MEDIUMBLOB` bytes, CFG SHA-256, manifest digest/evidence flag and acquisition time.
No derived JSON is persisted or cached. Private CFG bytes use the same MariaDB access and
backup policy as other private application data. The existing dump's `--hex-blob` preserves
the bytes. Restrict access to DB dumps as they now contain private CFGs; deletion from the live
DB does not revoke historical backups.

The admin-only, same-origin and `no-store` API accepts `GET
/api/v1/admin/vms/86box/:vmName/versions/:versionId/hardware` (uses the saved CFG or acquires
it) and `POST` to the same path plus `/refresh` (explicitly re-reads). Both accept an optional
exact `release` of a bundled profile. The response is version-scoped and contains the
declared context and its source, supported choices, last acquisition time, an optional stable
issue code, and a presentation projection of the Inspector's versioned result
(`documentVersion`, interpretation release, profile state, resolution level, grouped fields).
The raw CFG, arbitrary unrecognized tokens, host/media paths and internal diagnostics are
never returned by these routes. Private/free-form device fields are labelled, not displayed.

The default is the archived publication release, then the historical package in its receipt,
then the VM's current package, otherwise unknown. Unknown or unsupported contexts produce a
declared-only view. There is no release guessing, including no numeric-to-beta inference.
The picker changes only interpretation. The Hardware page uses the native VM management
navigation and existing version tree. The current master is selected initially; snapshots
without a deletion reservation can be chosen. Sections mirror 86Box Setup, with board,
device, drive and firmware parameters where the Inspector has data; unknown or defaulted
fields remain distinct. There are no controls that edit hardware. No hardware content
appears on public pages or on QEMU, VirtualBox or Browser Machines.

## Verification and limits

Backend integration uses the application's disposable MariaDB databases, authenticated
loopback SFTP and a scripted Agent, without recompiling the Agent. It covers resource-bounded
ZIP/ZIP64 reads, version scoping and privacy, publication/capture failure isolation, stored data
while offline, failed refresh, deletion races, and release interpretation. The focused suites
also exercise migrations, snapshot/remaster, cloned archives and relay.
The Chromium suite loads the built web application with synthetic API fixtures produced by
the same server projection, independently of the backend integration tests. It covers two
hardware generations, version selection, device-specific settings, unsupported release,
missing CFG, Refresh and responsive light/dark layouts. Screenshots stay in the review
session, not in Git.

No runtime device or firmware is verified. Only root `86box.cfg` is acquired; unsupported
text encoding is stored as bytes but not interpreted. No archive, Agent protocol, Agent
executable, launch/restore control flow or repository retention policy changes. Unavailable
or out-of-budget captures may need a later manual refresh; there is no batch backfill.

Run the relevant suites from the repository root (use the local disposable database for the
integration cases):

```bash
pnpm build:contracts
pnpm --filter @emucat/api check
pnpm --filter @emucat/web check
pnpm --filter @emucat/api exec vitest run test/archived-hardware.test.ts test/relay.test.ts test/clones.test.ts test/migrations.test.ts
pnpm --filter @emucat/api exec vitest run test/box86-hardware.test.ts test/archive-extract.test.ts test/zip64.test.ts
pnpm --filter @emucat/web exec vitest run test/versions.test.tsx
pnpm --filter @emucat/web test:browser e2e/archived-hardware.browser.test.ts
```

Use `EMUCAT_BROWSER_SCREENSHOTS` with the browser command to capture the review images. The
separate exact-commit Linux build uses both `api:verify` and `web:verify`, each run with
`--no-cache-filter verify` as described in the [handbook](../../emucat-project-handbook.md#deployment-verification-before-publication).

## Owner rollout and rollback (MARS, after review)

1. Review the local candidate and screenshots. Publish only the approved, verified commit by
   fast-forward to `develop`. Confirm existing MARS server SFTP access with **Admin → Repositories
   → Test Server Connection**; use the [server repository guide](../../runbook-0055-mars.md) if
   it is not already configured. No new settings, key, Agent or tooling update is required
   on an already current installation.
2. Follow the [managed update instructions](../../deployment.md) with the exact approved commit:
   `sudo /opt/emucat/tooling/bin/emucatctl update --expect "$APPROVED"`. It takes the normal
   backup and applies migration 0056. After readiness, open Hardware on an existing master,
   select a snapshot when available, then refresh manually; check that a saved hardware
   view remains readable when repository access is unavailable. Do not start a VM solely to
   verify the view.
3. Prefer fixing forward after a migration. Before 0056 is applied, a schema-compatible
   `rollback-app --to "$PREVIOUS"` is possible if the prior images remain. After 0056, the
   old app will refuse the new schema; quiesce the app and follow the documented manual
   restore of the matched pre-update dump into a clean database, then select the matched
   application release. Do not edit applied migrations or drop the table in place. Account
   for catalog writes made after the dump before restoring, including any archives published
   in that interval.
