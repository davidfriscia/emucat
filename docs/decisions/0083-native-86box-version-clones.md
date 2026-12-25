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
  name and description, an empty Gallery and informational provenance. No other snapshot, tag,
  note, publication or operational reference to the original is created.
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
- Launch the existing 86Box image with a per-run Windows AppContainer profile. Grant write
  access only to the independent restored VM root and read/execute to the verified
  package; grant no network or device capabilities. Use the existing Job and native
  readiness/foreground behavior. This is scoped to C1d launch, not a general sandbox,
  filesystem virtualization, or compatibility certification.
- Process-group exit leaves the test copy retained for a decision. Discard is explicit.
  Cloning the original requires the exact tested archive identity; cloning the tested copy
  requires a stopped workspace and the Agent's verified archive publication. Both reserve a
  new identity and use the clone commit and registration receipt. Failed publication and
  lost acknowledgements must not erase the working copy or admit a duplicate clone.

See [C1d implementation](../native-emulation/c1/c1d-implementation.md) for current scope and limits.
