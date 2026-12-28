# 0087 — Fence whole-VM deletion before cleanup

**Status:** C1e implementation decision. Extends [0041](0041-storage-cleanup.md)
and [0048](0048-master-and-snapshot-lifecycle.md) only for whole-VM deletion.
The current master is still not deletable through an individual version action.
For 86Box and QEMU, [0088](0088-complete-native-zip-deletion-without-offline-agents.md)
supersedes the offline confirmation and retirement rules below.

- Reserve the canonical VM identity while checking activity and inventory under
  the VM row lock. Block name reuse while cleanup is pending or a retired native
  Agent's on-disk copy remains unconfirmed. Confirmed completion releases the
  name; the historical request ID still identifies only the old deletion.
  Browser name reuse is safe after server cleanup because the new storage UUID
  is different. Never infer that an unknown process stopped.
- Track Agent copies and repository removals independently. Commands identify
  a version or workspace, never a path. A received command, a missing workspace
  listing, and a copy with leftovers are not proof of completed cleanup.
- A revoked Agent can be explicitly retired from cleanup. Keep the actor, time,
  and reason, and report the outcome separately from confirmed physical removal.
  Revocation alone must not satisfy any cleanup task.
- Reuse verified archive deletion and shared Gallery reference checks. A current
  master archive may be queued only through the whole-VM reservation. Retain
  archive receipts, but remove the purged VM's metadata once cleanup is confirmed.
  Repository and Gallery/notes work can finish while an Agent is offline; a
  reachable authorized repository path is still required. Keep versions and
  other records needed to authorize the outstanding client work.
  Completed clones keep informational provenance and no runtime dependency.
- Filesystem paths come from existing managed storage. Package and library assets,
  shared media still referenced, historical backups, and unattributable files
  never enter the deletion scope. A database rollback is not file recovery.

Browser deletion is owner-only and requires no active Workbench lease or
tracked disk write. Use the immutable storage UUID for server files and use the
owner's existing local storage namespace for optional deletion in that browser.
An offline browser's OPFS cannot be remotely erased. VirtualBox checks attachment
ownership separately from the machine UUID and refuses unverified layouts.
Neither platform treats a missing response as proof of physical cleanup.

For native ZIP caches, C1e-R1 adds a durable task per previously paired Agent
and archive identity (version UUID and SHA-256). The reservation waits for
confirmed unlink/absence or explicit unconfirmed retirement. Repository cleanup
does not wait for these receipts. Snapshot tombstones and master retirement
enqueue the same exact cleanup asynchronously without blocking those operations
on an offline Agent. This does not alter server archive retention.
