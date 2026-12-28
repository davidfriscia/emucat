# C1e-R2 — ZIP VM deletion

## What the MARS evidence shows

The local-removal and archive log entries are confirmations of distinct
operations; neither implies completion. On C1e-R1, the whole-VM coordinator and
version-deletion worker ran separate 15-second sweeps. Recording an archive job
did not dispatch it, and an Agent receipt did not advance whole-VM deletion.
An unexpected coordinator error delayed further processing by 60 seconds;
unsuccessful archive attempts had a separate backoff. Those paths explain
how delays longer than a sweep occur, but the supplied Agent log does not
identify which server error or retry contributed to the observed 76 seconds.
The exact cause of the intermediate error needs the corresponding API log and
is not inferred from the timestamps.

The loopback relay regression found a separate, reproducible root cause for
relay-only deletion: the reservation blocks ordinary archive reads, and the
Agent's existence/size check used the same authorization as a download.
The relay now permits metadata checks only for the assigned archive deletion,
without reopening archive downloads. This does not explain MARS's recorded
direct SFTP success.

The archive command removed only the named ZIP, never its parent directory.
C1e-R1 targeted every previously paired Agent and refused to complete until
every cache task was confirmed or explicitly retired. A pending check for
`DAVIDLOQ` is not proof that the Agent still held a ZIP or that the ZIP was
removed. `LOQ Test Agent — Removal confirmed` covered a different local-copy
record. The frontend treated any pending cache task as Waiting for Agent and
offered **Retire cache cleanup** only when that Agent record was revoked. No live system was accessed in the
investigation.

## Change

[ADR 0088](../../decisions/0088-complete-native-zip-deletion-without-offline-agents.md)
narrows [ADR 0087](../../decisions/0087-fence-whole-vm-deletion-before-cleanup.md)
for 86Box and QEMU. The [coordinator](../../../apps/api/src/cleanup/vm-deletion-coordinator.ts)
advances from request, retry and successful worker reports. It sends online
cleanup immediately and still checks whether a local copy is running.
Archive operations use the existing direct SFTP and relay paths. A final,
non-recursive `rmdir` uses the existing server-side SSH connection or the
updated Agent's direct SFTP; no generic remote-filesystem API was added.
If no repository Agent is available and the server has an existing SSH
connection, it also removes the verified archive objects over that connection.
The path is derived from the exact stored VM/archive identity; unknown
contents leave the directory intact and make the operation retryable.

Catalog completion no longer depends on offline Agent copies or cache receipts.
It does not mark unconfirmed deletion as confirmed on disk. Offline or
unsupported local directories and workspaces are left alone; only cache ZIPs
remain eligible for automatic reconnect cleanup. No new name-based removal
can be issued for the old VM after completion. This preserves name reuse and
avoids a second visible workflow. The existing background ZIP cache work and
obsolete-version invalidation both retain exact UUID/SHA-256 identities.

[Migration 0055](../../../apps/api/migrations/0055_native_vm_deletion_progress.sql)
adds one repository-directory completion timestamp and makes unfinished ZIP
deletions eligible for recovery immediately. Confirmed archive/media work
is not replayed; a leftover empty directory is removed before purging the
catalog entry. Browser and VirtualBox maintain their previous cleanup
semantics; cache budget, Emulator Library, restore and pairing are unchanged.

## Minimal MARS rollout

Owner only, after review and publication. From C1e-R1, update the server first:

```bash
sudo /opt/emucat/tooling/bin/emucatctl update --yes --expect '<published C1e-R2 commit>'
```

Expect `0055_native_vm_deletion_progress`. Replace the Windows Agent with the
hash-verified Release executable from the receipt, then restart it without
changing pairing or state. The updated Agent is required for directory cleanup
when the server has no configured repository SSH connection. No `app.env`,
Agent TOML, Nginx, tooling or private qualification input changes are required.

Confirm an existing pending deletion finishes without retirement; delete one
disposable VM with a cached snapshot while a second Agent is offline; verify
repository directory removal, catalog completion and preservation of an
unrelated VM. If migration recovery is needed, use the matched checkpoint
procedure in [Deployment](../../deployment.md), not an app-only rollback.
