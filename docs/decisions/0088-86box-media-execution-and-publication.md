# 0088 — 86Box media execution and publication

**Status:** C2.1 implementation decision. Production release remains subject to candidate verification and owner acceptance.

This decision supersedes the blanket attachment portability checks in
[0082](0082-managed-86box-execution.md) and [0083](0083-native-86box-version-clones.md).
It retains their package selection, native process tracking and workspace protections, and
extends the archive-independence rule in [0052](0052-vm-clones.md) to active 86Box hard disks.

- Portable HDDs are a requirement for new persistent archives, not an ordinary Start requirement
  for existing VMs. An active HDD must be VM-relative and included in that exact archive.
  An absolute path into the current VM is not portable just because the file exists today.
- A clone uses its selected source. It may convert an absolute path to a verified internal relative
  path in the destination only; never infer a disk's identity from its basename. The server cannot
  infer a Windows workstation root from historical archive contents. It must reject unproven
  absolute HDD references without requiring a workstation download.
- External and unresolved removable media are dependencies, not reasons to reject an otherwise
  self-contained HDD archive. Warn and require confirmation for the selected operation. Volatile
  VM execution must disclose that external writable media are not discarded with the working copy.
  Emulator package placement is independent of working-copy placement.
- Never interpret history or disabled drives as active media. Leave existing archives, Restore,
  Sync, ordinary local retention, snapshot promotion and package-only changes outside the new
  publication gate. Preserve independent destination outcomes on Save Both.
- Keep archive containment, link and reparse protections, atomic publication, source verification,
  process recovery and guarded deletion independent of media policy. Introduce no sandbox,
  optional strictness mode, feature flag or database migration.

See the [C2.1 technical report](../native-emulation/c2/c2.1-media-consistency.md) for the operation
matrix, implementation status and open qualification.
