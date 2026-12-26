# 0085 — Migrate native 86Box only after an accounted-for Dry Run

**Status:** C1d-R1 implementation decision, not a release or compatibility decision.
Supersedes absolute VM package binding immutability in [0082](0082-managed-86box-execution.md)
and [0083](0083-native-86box-version-clones.md) only for this workflow. The Package ID still
identifies an immutable package, and the VM and all its snapshots always share one binding.

- Capture the original binding, exact tested archive and then-current master when reserving a
  Dry Run. Only the initiating administrator can migrate an accounted-for, stopped test using
  its assigned capable Windows Agent, with a current repository grant and verified target
  package. Compare the binding, current master, tested version and archive SHA-256 again while
  holding the per-VM reservation. A snapshot test can change the binding but cannot replace the
  master.
- **Change Emulator Version** changes the binding in one MariaDB transaction and retains the
  exact previous master and every snapshot. Local copies are not invalidated because no archive
  has been replaced. Nothing about testing one archive certifies the others.
- **Apply Tested VM & Change Version** reuses the tested-workspace packaging, publication and
  receipt. The Agent checks its master-source attestation and exact stopped workspace; it does
  not package the persistent VM directory. A unique archive key is staged and verified first.
  No VM metadata, Gallery row, snapshot row or existing archive is rewritten. One SQL
  transaction retires the prior master, inserts the new master, changes the binding, increments
  the VM's local-copy generation and commits the operation and working-copy receipts. The
  trigger refuses arbitrary rebinding and generation changes.
- Preserve the retired master's immutable row and bytes as part of the migration record.
  Version History displays the surviving branches under the current master, exposing their
  actual previous parent in version information. The original parent IDs remain unchanged in
  the database; this does not imply that an old snapshot was derived from the new master.
  Neither restore nor clone treats the retired root as a selectable archive.
- After Apply, a persistent local copy with the old generation cannot start or publish. Discovery
  and Agent reconnect do not clear that barrier. An explicit verified restore or Sync uses the
  normal overwrite protections and records the generation it reserved. An old restore receipt
  cannot mark a copy current. Remote sessions explicitly restore a selected version in an
  independent workspace and do not require a persistent copy.
- A pending migration excludes other archive and execution operations for that VM, not for
  other VMs. Reconnect and replay use durable IDs and the same action. A failed, reconciled
  publication can be retried without converting a pending migration to a clone. A confirmed
  result permits cleanup; a rejected or unavailable receipt must not change the binding, erase
  the previous master, or remove the working copy. Do not create an implicit snapshot or infer
  compatibility of any untested archive.
