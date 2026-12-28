# C1e-R1 — Agent archive cache lifecycle

Baseline: `610a48b6b6c4422255bb8eb10996cddf0f40df57`.
See the accompanying exact-source validation receipt for the immutable source identity,
test outcomes and portable executable hash. This document does not authorize publication or deployment.

| Requirement | Implementation                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| CACHE-01    | The native deletion reservation inventories exact UUID/SHA-256 pairs from current and retained historical version records. Every previously paired Agent is a potential holder, regardless of its repository assignment or local VM copy. A confirmation means a matching ZIP was unlinked or absent; it never means a securely erased file. The reservation cannot complete as confirmed until all cache tasks are confirmed. Explicitly retiring outstanding tasks for a revoked Agent is audited and yields unconfirmed completion. |
| CACHE-02    | Tombstoning a snapshot or retiring a master records a durable invalidation in the same database transaction. The worker expands the invalidation into idempotent per-Agent tasks outside that transaction. Snapshot promotion keeps its ZIP identity. Apply retires the previous master but leaves its server archive under the existing retention rules. Changing only the emulator binding does not invalidate archives.                                                                                                             |
| CACHE-03    | Daemon startup enforces a positive `storage.cache_max_bytes` budget with existing LRU rules. The 20 GiB default, exact cache keys, pin protection and best-effort unlink remain. Zero disables lookup and insertion; it neither flushes the directory nor prevents targeted cleanup of obsolete identities.                                                                                                                                                                                                                            |
| CACHE-04    | Agent details shows measured bytes, configured limit, count, timestamp, enabled state and LRU policy. It fetches the latest report and supports explicit refresh with Agent activity feedback. An offline report is historical; after a server restart it is unavailable until an Agent reports again. Restore details shows **Cache usage at restore**. There is no frontend cache-clear action.                                                                                                                                      |

[`0054_agent_archive_cache_cleanup.sql`](../../../apps/api/migrations/0054_agent_archive_cache_cleanup.sql)
backfills known tombstones, retired identities and unfinished native VM deletions. It does not
reopen completed reservations. The [dispatcher](../../../apps/api/src/cleanup/archive-cache-cleanup.ts)
uses bounded batches; missing responses and failed or busy unlinks remain retryable. Reconnect
replays pending work. Cache-only tasks require no repository grant and cannot read archive bytes.
Server archive removal follows its own authorization and scheduling.

The [Agent cache](../../../agent/src/archive_cache.rs) refuses redirected directories and
link-like entries for exact purge. A task has no path or VM name, so a late receipt cannot affect
a new VM or a different archive. Confirmations are scoped to the Agent and task ID. This is not a
global cache inventory: files on untracked devices and historical archives whose identities are
no longer available cannot be addressed by the server.

## Compatibility and rollout

The Agent protocol extension is additive; existing Agents can continue prior operations and do not
confirm unsupported cache tasks. Upgrade server first, then the Agents. No Agent TOML, pairing,
archive format, package library, relay/direct transport, Browser storage or VirtualBox configuration
changes are required. Old Agents can keep working, but an offline or unsupported Agent with
unconfirmed work holds the deletion reservation. The UI exposes pending tasks and audited retirement.

See [ADR 0024](../../decisions/0024-local-archive-cache.md),
[ADR 0087](../../decisions/0087-fence-whole-vm-deletion-before-cleanup.md),
the [Agent guide](../../agent.md), the [MARS procedure](c1e-r1-mars-rollout.md) and the
[cumulative MOON procedure](c1e-moon-cumulative-rollout.md).
