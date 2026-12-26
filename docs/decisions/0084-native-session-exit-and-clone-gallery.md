# 0084 — Native session exit evidence and clone Gallery inheritance

**Status:** Local C1d-R1 implementation decision, not a release or compatibility decision.
Supersedes the empty-Gallery rules in [0052](0052-vm-clones.md) and
[0083](0083-native-86box-version-clones.md). Extends the temporary process-group lifecycle in 0083.
It does not change managed package binding rules.

- A Windows Agent starts a small same-user process for each managed execution that requires a
  tracked Job. Before the primary leaves suspension, the witness opens the exact Job and confirms
  that it is nonempty. It independently retains a Job handle and writes a local exit receipt after
  the kernel reports zero active processes in that Job. The receipt includes the journal's unique
  Job ID and is flushed before publication. The witness does not run an emulator, elevate, constrain
  filesystem access or create a second Agent connection.
- On restart the Agent uses a matching receipt, verified new boot, or accounting from the
  recovered Job. An unavailable Job on its own is not proof of exit. Neither a missing PID nor a
  reused PID proves that all descendants have exited. A missing receipt, unreadable state, or a
  pre-upgrade journal without sufficient evidence keeps the resources protected. Recover Session
  rechecks the assigned Agent's evidence without sending Stop or Force Stop.
- The temporary package is independent of a stopped Dry Run's writable copy. A verified exit permits
  package cleanup; the recoverable working copy remains available for an explicit decision.
- An unverified tracked session with no publication request can be abandoned. This durably
  prevents publication, but does not dismiss the execution, delete any uncertain files, or lift
  exclusivity. A remote working copy is discarded only after an accounted-for exit. A persistent
  VM directory is never removed by abandonment.
- Master clones inherit the source Gallery. A snapshot has no authoritative screenshot relation.
  Include only screenshots whose recorded entry creation and, when present, capture are no later
  than the source snapshot's creation. This is a conservative time filter, not reconstructed
  lineage: it omits later uploads even if a client timestamps them earlier.
- A clone receives new private Gallery rows and its own tag assignments, order and main selection,
  but shares immutable image files and derivatives. Keep the original main image if included;
  otherwise select the newest eligible capture (entry creation when capture is unavailable), then
  break ties by entry creation and ID. Existing access control uses the owning VM, not the shared
  storage key. Deletion removes files only after the last reference disappears.
- Commit Gallery entries in the registration receipt transaction, for ordinary, cross-package,
  Dry Run original and tested-workspace clones. A Gallery error aborts the VM registration; a replayed
  receipt does not create another VM or another Gallery. Dry Run itself does not collect screenshots.
