# C1e implementation checkpoint

**NO-GO.** This is a development checkpoint against accepted C1d-R1
`fbdbbe9fd6746599ce3e4f993ae13de7bb71e7fc`, not a complete production candidate.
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
  and uncertain/offline states in the surfaces that adopt it. Actual transfer
  measurements remain in the existing progress models; animations honor
  reduced motion. Coverage is not yet exhaustive for all Agent command surfaces.
- The Emulator Library lists packages in a compact responsive table. Package detail
  still owns verification, deletion and VM references. Registration is opened
  explicitly; active/recoverable operations stay in view and finished history
  is collapsed by default. No package-operation data was removed.
- Migration `0052_vm_notes_publication` adds an opt-in per-revision marker for
  existing native VM Markdown notes. No existing notes are published. The public
  endpoint requires a published VM and an exact ETag match; it returns no
  administrator metadata and is not cached. Saving a changed revision makes that
  revision private until explicitly published. See
  [ADR 0086](../../decisions/0086-publish-saved-vm-notes-explicitly.md).
- The [portable Windows build guide](portable-windows-agent.md) uses a statically
  linked MSVC CRT. There is no Agent source, protocol, TOML or pairing change in
  this checkpoint. [MOON cumulative guidance](c1e-moon-cumulative-rollout.md)
  separates the current `main` inventory from the unknown live MOON state.

## Distributed deletion assessment

**Not implemented in this checkpoint.** No new destructive action is exposed.
The following existing operations are not safe substitutes for deleting a VM:

| Surface                      | Existing mechanism                                                                                                                                                                                                                    | Required separation                                                                                                                                                                                                                                                                                                |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Native catalog / versions    | `virtual_machines` is the durable identity for versions, receipts and other references. Snapshot deletion reserves one version and cannot delete an active master. Retired masters may also have immutable archives.                  | Fence the VM before preparing a bounded manifest covering all its verified repository keys. Keep physical removal separate from SQL commit; deleting catalog rows first would lose retry identities.                                                                                                               |
| 86Box and QEMU local storage | `LocalCopyRemovalCoordinator` reserves one online capable Agent. Rust removal validates the recorded copy and protects unknown processes and junction boundaries.                                                                     | Persist separate per-Agent receipts, including dormant and offline copies. Never infer ownership by name or report a retired/unreachable Agent's files as deleted.                                                                                                                                                 |
| Native execution / workspace | Activity and cleanup include uncertain processes, held Dry Runs, explicit Apply receipts and pending migration locks.                                                                                                                 | Reject incompatible work before accepting deletion, then make reservations and late operation/publication callbacks check the same durable fence. Do not alias unknown process state to stopped or remove a held test copy accidentally.                                                                           |
| VirtualBox                   | Host-machine deletion is a separate operation gated by linked UUID and power state. An OVA in the repository is not the local registered machine.                                                                                     | Clean up only the verified linked machine; no name search, no automatic power-off, no deletion of detached or shared media.                                                                                                                                                                                        |
| Browser Machines             | `deleteCreatedBrowserVm` only deletes supported owner-created machines. It removes Gallery files while a DB transaction is open. Browser persistence is separate, keyed by storage identity, and local OPFS is origin/browser scoped. | Do not generalize that route to active or ownerless VMs. Fence new save/launch and old browser persistence receipts. Server-side cleanup must reference the exact durable storage UUID. Offline OPFS cannot be remotely erased; it can only be removed by that browser/user, and personal assets are not VM-owned. |
| Gallery and notes            | Clone media can share original, JPEG and thumbnail keys. Notes paths are derived from the stored identity.                                                                                                                            | Recheck all references before physical deletion; preserve shared data. Include note files and the publication marker. Keep public and private reads gated during retries.                                                                                                                                          |

A full deletion needs a durable VM-level reservation shared across catalog and all
writers, independent bounded cleanup receipts for repository, media, Browser and
client effects, as well as an explicit administrative final disposition for unknown
or retired Agents. A catalog-only tombstone without those integration points would
leave either late publication or permanently inaccessible data without recovery.

## MARS review checklist

This checkpoint is not authorized for rollout; use the exact complete candidate and
matching backup when available. On a disposable fixture check Info/Run links,
single Run Volatile dispatch (including back, forward and reload), notes revocation,
package history, and Start/Stop/Restore/Sync/Dry Run/migration. The full milestone
must also prove offline Agent deletion, failure/retry, shared references, Browser
persistence limits, timeout/fallback and HTTPS relay. A schema rollback across
0052 requires the matched app and data recovery procedure in
[deployment.md](../../deployment.md); do not hand-edit migration history.
