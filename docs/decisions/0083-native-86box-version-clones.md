# 0083 — Native 86Box version clones, temporary execution and Dry Run

**Status:** C1d implementation decision, not a release or compatibility decision.
Extends [0052](0052-vm-clones.md), [0055](0055-server-repository-access.md), and
[0082](0082-managed-86box-execution.md). Where 0052 leaves descriptive VM fields empty, this
decision makes an exception only for an explicit cross-package clone.

- Clone one immutable master or snapshot of a bound native 86Box VM. Select a different verified
  package by its full Package ID. Reserve the new name, archive identity, exact source and target
  package before dispatch. Package deletion and reservation serialize on the package row.
- Run the existing server-side clone on the source repository. Check both archive hashes, preserve
  the existing format and copy hardware and guest data without conversion. Refuse known unsafe or
  missing attachment references; do not reinterpret them as paths on the server or workstation.
  No package transfer or emulator process is needed to register the clone.
- Commit a new private VM with one master, the selected immutable binding, copied display
  name and description, and informational provenance. [0084](0084-native-session-exit-and-clone-gallery.md)
  supersedes the original empty-Gallery rule. No other snapshot, VM tag, note, publication or operational
  reference to the original is created.
- Ordinary clones still inherit the original binding and keep their existing metadata behavior.
  The Start API still cannot override a binding. A previously supported managed Agent can
  start this VM through C1c without understanding how it was cloned.
- Launching a copy of an archived configuration is not a compatibility certification. A
  new process, usable emulator window, guest boot and the owner's assessment are separate outcomes.
- For a normal Start, package placement is independent of VM workspace placement. Persistent
  keeps the C1c installer and remains the default. Volatile always downloads the VM's exact
  bound package into operation-owned storage, even if an identical persistent installation exists.
  An Agent must advertise support before it receives the optional volatile launch field.
- Use the same package verifier, transfer provider and native execution journal. A Windows
  Job tracks temporary emulator processes and descendants. Only proven process-group
  completion lets the Agent remove the temporary package; an uncertain group retains both
  the package and any affected workspace. The independent installed library is never a
  session cleanup target. This is a lifetime mechanism, not filesystem confinement.
- Dry Run adds a distinct purpose to the existing durable workspace and session. The
  selected package is a reservation, not a new source binding. Restore the selected archive
  immutably, record its checksum, and grant only the exact target package to the assigned
  Agent. Normal Start, save, workspace preservation and Gallery paths accept no override.
- Use standard Windows process execution with independent VM workspaces, application-level
  persistence guards and process lifecycle tracking. All native execution modes must work under
  a standard Windows user account without elevation, administrator group membership, services,
  privileged ACLs or host policy changes. Existing dependencies required by individual emulators
  are separate. If Windows refuses the required Job, fail explicitly without an untracked launch.
- Dry Run uses the managed executable, ROM, arguments, DLL/environment and foreground conventions.
  Reject AppContainer: its different networking, audio, video or device behavior could create
  false compatibility failures, and profile/ACL management is unnecessary. Do not replace it
  with another security sandbox or filesystem virtualization.
- The workspace is a separately extracted, bounded tree of regular files. Reject links and
  reparse points; normalize supported absolute attachment paths only if proven inside the copy.
  Missing, ambiguous or external references are not configured automatically. A normal user
  process can still access files that the user deliberately selects in 86Box. The application
  refuses to publish nonportable tested attachments. This is functional and persistence isolation,
  not OS access isolation.
- Reuse verified immutable packages without granting new rights or copying an intact installed
  package. Keep package bytes separate from the writable VM and verify fingerprints during
  qualification; do not repair or replace a package while a managed process uses it.
- Process-group exit leaves the test copy retained for a decision. Discard is explicit.
  Cloning the original requires the exact tested archive identity; cloning the tested copy
  requires a stopped workspace and the Agent's verified archive publication. Both reserve a
  new identity and use the clone commit and registration receipt. Failed publication and
  lost acknowledgements must not erase the working copy or admit a duplicate clone.

See [C1d implementation](../native-emulation/c1/c1d-implementation.md) for current scope and limits.
