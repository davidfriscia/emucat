# C1e implementation and acceptance

The accepted C1d-R1 baseline is `fbdbbe9fd6746599ce3e4f993ae13de7bb71e7fc`.
The separately attached validation receipt identifies the final candidate commit,
its exact gate results, and the matching portable Agent.
DEP-DEF-01 remains out of scope. No deployment, publication, main-branch change
or live infrastructure access was performed.

## Implemented changes

- Native VM management has **Info** for metadata, notes and the exact managed 86Box
  package link, and **Run & Verify** at `/run` for execution, verification and Now.
  Older notes and workspace links redirect to the appropriate section. VirtualBox
  continues running only in place. The version history keeps archive identity separate
  from emulator package placement.
- Start uses Play, Clone uses CopyPlus, version clone uses GitCompareArrows, and
  Dry Run uses FlaskConical. A Run Volatile history entry carries the immutable version
  ID and one request UUID. An eligible single Agent is selected automatically; if
  more than one is eligible, the only prompt is Agent selection. Before dispatch, the
  tab claims that intent in session storage, so restoring the history entry or
  remounting it does not send another POST. The server's workspace reservation and
  request ID remain authoritative. The browser does not dispatch automatically
  if it cannot record the claim. Dry Run and Run and snapshot are not auto-started.
- Agent activity distinguishes dispatch, preparation, waiting, running, terminal
  and uncertain/offline states using the existing operation models. Transfer
  labels and measured bytes come from receipts, not estimates; animations honor
  reduced motion.
- The Emulator Library lists packages in a compact responsive table. Package detail
  still owns verification, deletion and VM references. Registration is opened
  explicitly; active/recoverable operations stay in view and finished history
  is collapsed by default. No package-operation data was removed.
- Migration `0052_vm_notes_publication` adds persistent Public/Private visibility for
  native VM Markdown notes. Existing notes default to Private; editing or clearing
  the text does not change visibility. The public endpoint checks both publication
  settings, returns only Markdown and is not cached. See
  [ADR 0086](../../decisions/0086-publish-saved-vm-notes-explicitly.md).
- The [portable Windows build guide](portable-windows-agent.md) uses a statically
  linked MSVC CRT. The deletion work adds optional Agent capabilities without
  changing the TOML or pairing format. Earlier Agents retain manual copy removal
  and are not sent strict whole-VM commands. The current native cleanup preview
  is a separate executable from the committed UX checkpoint.
  [MOON cumulative guidance](c1e-moon-cumulative-rollout.md) separates the current
  `main` inventory from the unknown live MOON state.

## Distributed deletion assessment

The forward-only migration
`0053_vm_deletion_reservations` adds a durable deletion receipt and per-Agent
tasks for 86Box and QEMU. Info opens a confirmation and then a reloadable status
page. The inventory is read under the VM row lock; it rejects incompatible work,
derives archive keys and retains offline Agent copies.
The internal dispatcher waits for a compatible Agent and requires exact directory
and version lineage even when local changes may be discarded. Reconnect and a
bounded queue sweep resume eligible copy tasks. A moved-aside copy with leftovers
is not confirmed deleted. Only explicit pre-move busy refusals may be retried as
new operations; lost journals and unknown ownership remain unconfirmed.

Manual working copies require an exact version-bound discard receipt; a missing
workspace listing is not proof of removal. Current and former copy holders are
asked to clear their VM-specific queued media and exact recorded QEMU captures.
Revoked Agents can be explicitly retired with an operator reason. Their final
receipt reports unconfirmed physical cleanup independently of the server result.

The archive stage reuses the existing repository verification and retry coordinator
for the exact master and snapshot keys without waiting for Agents that hold local
copies. An authorized repository-capable Agent still has to be available. Gallery
cleanup works in bounded batches, checks last references under a
lock, and can retry after partial physical cleanup. Notes use the checked path.
A scheduled worker resumes these phases after restart; final metadata purge
preserves archive deletion receipts and other VMs' clone provenance. It releases
confirmed native names and Browser names whose server cleanup finished. Native
names with unconfirmed retired copies stay fenced. See
[ADR 0087](../../decisions/0087-fence-whole-vm-deletion-before-cleanup.md).

VirtualBox reuses the verified OVA path and queues known linked and imported
machines by UUID. A capable Agent requires the machine to be powered off and
each hard disk to be a normal, exclusive VDI inside its verified local machine
directory. It refuses shared disks, local VirtualBox snapshots, external
locations, unverifiable descriptor formats and unsafe paths. Removable and
unrelated files are not sent to the deletion command. Success requires an
explicit physical cleanup receipt, not merely disappearance from the inventory.

Browser deletion is owner-only and separate from Agent/SFTP flows. It refuses
active Workbench leases and disk writes, revokes access, verifies the exact
server disk UUID, size and SHA-256, and purges Browser metadata, NVRAM and
Gallery while preserving personal floppies and shared library assets. The
receipt can request separate local cleanup of the same VM in the current
origin/account/browser. It cannot remove offline or other-profile OPFS.

| Surface                      | Existing mechanism                                                                                                                                                                                                                    | Required separation                                                                                                                                                                                                                                                                                                |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Native catalog / versions    | `virtual_machines` is the durable identity for versions, receipts and other references. Snapshot deletion reserves one version and cannot delete an active master. Retired masters may also have immutable archives.                  | Fence the VM before preparing a bounded manifest covering all its verified repository keys. Keep physical removal separate from SQL commit; deleting catalog rows first would lose retry identities.                                                                                                               |
| 86Box and QEMU local storage | `LocalCopyRemovalCoordinator` reserves one online capable Agent. Rust removal validates the recorded copy and protects unknown processes and junction boundaries.                                                                     | Persist separate per-Agent receipts, including dormant and offline copies. Never infer ownership by name or report a retired/unreachable Agent's files as deleted.                                                                                                                                                 |
| Native execution / workspace | Activity and cleanup include uncertain processes, held Dry Runs, explicit Apply receipts and pending migration locks.                                                                                                                 | Reject incompatible work before accepting deletion, then make reservations and late operation/publication callbacks check the same durable fence. Do not alias unknown process state to stopped or remove a held test copy accidentally.                                                                           |
| VirtualBox                   | Host-machine deletion is a separate operation gated by linked UUID and power state. An OVA in the repository is not the local registered machine.                                                                                     | Clean up only the verified linked machine; no name search, no automatic power-off, no deletion of detached or shared media.                                                                                                                                                                                        |
| Browser Machines             | `deleteCreatedBrowserVm` only deletes supported owner-created machines. It removes Gallery files while a DB transaction is open. Browser persistence is separate, keyed by storage identity, and local OPFS is origin/browser scoped. | Do not generalize that route to active or ownerless VMs. Fence new save/launch and old browser persistence receipts. Server-side cleanup must reference the exact durable storage UUID. Offline OPFS cannot be remotely erased; it can only be removed by that browser/user, and personal assets are not VM-owned. |
| Gallery and notes            | Clone media can share original, JPEG and thumbnail keys. Notes paths are derived from the stored identity.                                                                                                                            | Recheck all references before physical deletion; preserve shared data. Include note files and the publication marker. Keep public and private reads gated during retries.                                                                                                                                          |

Still required: final-candidate release qualification and evidence for any
later-reviewed VirtualBox disk layouts.
Confirmed cleanup does not include backups, unattributable files, or offline
browser OPFS. Close all Workbenches before the migration; an already-open
legacy client may not hold a lease and an offline guest cannot be remotely stopped.

## Qualification status

### Agent action inventory

| Surface                         | Agent actions and feedback                                                                                                                                                                                                             |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Run & Verify / Now              | Launch (local, volatile or snapshot), stop/force stop, verify, capture/retry, recover, dismiss and abandon. Dispatch is local UI state; active comes only from the session report.                                                     |
| Version History / Copies        | Restore/Sync and cancel, snapshot/preserve/discard, clone/version clone, remaster/retry, archive or local copy deletion and retry, Dry Run and migration. The version and workspace receipts carry ongoing state on refresh.           |
| Agents and registrations        | Discovery, native and VirtualBox registration, cancel, reconcile and retry cleanup. A scan that has not reported is not confirmation that scanning started.                                                                            |
| Emulator Library / Repositories | Inspect/register/verify/delete/retry package operations and Agent repository checks. Connecting and fallback use real transfer reports. Completed operations stay in history.                                                          |
| VirtualBox and VM deletion      | Import and UUID-checked removal, plus whole-VM reservation, Agent/client cleanup, verified archive jobs and server cleanup. VirtualBox attachment approval and repository association are server-side mutations, not execution states. |

| Workstream                      | Status        | Remaining qualification                                                                                                                              |
| ------------------------------- | ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| C1e.1 Action icons              | PARTIAL       | Final responsive and light/dark Chromium pass.                                                                                                       |
| C1e.2 Run Volatile              | PASS          | Exact managed 86Box master booted after one Version History request; snapshot reload/back/forward checked in Chromium.                               |
| C1e.3 Agent activity            | PARTIAL       | Real relay fallback and direct retry exercised locally; TLS ingress and the complete feedback matrix remain open.                                    |
| C1e.4 Distributed deletion      | PARTIAL       | Native physical deletion passed; Browser server/OPFS and VirtualBox ownership checks passed separately. Final integrated qualification remains open. |
| C1e.5 Package reference         | PARTIAL       | Final Chromium pass against exact package references.                                                                                                |
| C1e.6 Info, Run & Verify, notes | PARTIAL       | Final browser navigation and publication qualification.                                                                                              |
| C1e.7 Emulator Library          | PARTIAL       | Real Chromium registration, verification and collapsed history passed; final-candidate run remains open.                                             |
| C1e.8 MOON rollout              | NOT QUALIFIED | No final candidate or confirmed installed MOON revision.                                                                                             |
| C1e.9 Portable Windows Agent    | PARTIAL       | Native cleanup preview ran on development Windows, not a clean host or a final revision.                                                             |

The targeted checks below are for the development slice, not an exact-candidate
release receipt. The focused API suites use MariaDB and scripted Agents over
WebSocket. The targeted full-stack test separately passed in Chromium with real
MariaDB, disposable OpenSSH and the portable Windows Release Agent: deletion was
accepted while the Agent was offline, resumed on reconnect, then removed the
physical master, snapshot and local copy. The original Gallery endpoint was
revoked and an unrelated working directory kept its exact fingerprint. The
Chromium operations suite also covered the confirmation and status reload at
390 px in dark mode with reduced motion.

The native deletion preview was built with the portable recipe and verified as
Windows x64 PE, with no delay-load directory and only operating-system imports.
It ran from a separate copy on `PATH` and paired during the full-stack test.
The later local Release executable also removed a linked VirtualBox 7.1.10
fixture with a verified exclusive VDI and showed confirmed cleanup in the API.
Chromium, MariaDB and the same Release Agent exercised direct Run Volatile from
Version History, with real QEMU start and cleanup. A separate test used managed
86Box 5.3 and a synthetic IBM PC boot floppy: the guest wrote `C1EBOOT!` to the
temporary disk, the persistent disk's marker sector stayed unchanged, and a
reload did not send a second launch request.

Local Release SHA-256:
`b2b3be45d01bb6f79c6fed0813ab096b3827eab5adc3356c669c8ef7ffdc4b9d`.
This hash is not a final candidate receipt. Browser server disk retry and
lease fencing passed against real MariaDB, and Chromium verified exact OPFS
removal while retaining another VM, another account and personal floppies.

The real 86Box 4.2.1 package Browser workflow passed registration through the
relay, collapsed completion history, verification failure and retry through
direct SFTP. The Agent was stalled during the SSH handshake and Chromium
showed the measured preparation phase before fallback. The relay in this
disposable test uses loopback HTTP, not a production HTTPS ingress.

```powershell
fnm exec --using=default pnpm.CMD --filter @emucat/api test test/storage-cleanup.test.ts test/storage-cleanup-schema.test.ts test/migrations.test.ts test/clones.test.ts test/remote-sessions.test.ts test/execution.test.ts test/captures.test.ts test/restore.test.ts
fnm exec --using=default pnpm.CMD --filter @emucat/api test test/storage-cleanup.test.ts test/virtualbox-management.test.ts
fnm exec --using=default pnpm.CMD --filter @emucat/api test test/browser-catalog.test.ts test/browser-workbench.test.ts test/browser-persistence.test.ts test/browser-vm-deletion.test.ts test/migrations.test.ts test/notes.test.ts test/storage-cleanup.test.ts test/virtualbox-management.test.ts
fnm exec --using=default pnpm.CMD --filter @emucat/web test test/vm-deletion.test.tsx test/vm-detail.test.tsx test/admin.test.tsx
fnm exec --using=default pnpm.CMD --filter @emucat/web test:browser e2e/operations.browser.test.ts
fnm exec --using=default pnpm.CMD --filter @emucat/web test:browser e2e/version-history.browser.test.ts -t 'dispatches the exact snapshot'
fnm exec --using=default pnpm.CMD --filter @emucat/web test:browser e2e/browser-local-media.browser.test.ts -t 'deletes only the requested'
fnm exec --using=default pnpm.CMD --filter @emucat/contracts test
$env:EMUCAT_AGENT_E2E_BINARY = (Resolve-Path agent\target\x86_64-pc-windows-msvc\release\emucat-agent.exe).Path
fnm exec --using=default pnpm.CMD --filter @emucat/api test:e2e e2e/restore.e2e.test.ts -t 'deletes a whole disposable'
fnm exec --using=default pnpm.CMD --filter @emucat/api test:e2e e2e/virtualbox.e2e.test.ts -t 'verified exclusive storage'
fnm exec --using=default pnpm.CMD --filter @emucat/api test:e2e e2e/execution.e2e.test.ts -t 'snapshots the verified local copy|runs the master once'
fnm exec --using=default pnpm.CMD --filter @emucat/api test:e2e e2e/registration.e2e.test.ts -t 'C1e boots the exact'
$env:EMUCAT_R1_RELAY = '1'
fnm exec --using=default pnpm.CMD --filter @emucat/api test:e2e e2e/registration.e2e.test.ts -t 'registers and verifies the real'
cargo test --manifest-path agent\Cargo.toml --lib --test media --test registration -- whole_vm
cargo test --manifest-path agent\Cargo.toml --test restore distributed_cleanup
cargo clippy --manifest-path agent\Cargo.toml --all-targets -- -D warnings
```

The last committed UX checkpoint is `208bc9b497fde434512001d2d23feb355ce7dd69`.
The local verification receipt identifies the frozen worktree source separately
from that commit. A source tree ID is not a candidate commit SHA.

## MARS review checklist

This report does not authorize rollout; use the [MARS owner guide](c1e-mars-rollout.md)
only with the exact complete candidate and matching backup. On a disposable fixture check Info/Run links,
single Run Volatile dispatch (including back, forward and reload), notes revocation,
package history, and Start/Stop/Restore/Sync/Dry Run/migration. The full milestone
must also prove offline Agent deletion, failure/retry, shared references, Browser
persistence limits, timeout/fallback and HTTPS relay. A rollback across the
C1e migrations requires the matched app and data recovery procedure in
[deployment.md](../../deployment.md); do not hand-edit migration history.
A schema rollback alone cannot restore physically deleted archives or media.
