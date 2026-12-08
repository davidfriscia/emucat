# 0069: Explicit browser media saves; server keeps the current master only

**Status:** Accepted (B0.5 closeout, OD-3 / AD-09 and AD-06). Supersedes the original B0.5 bounded-history recommendation, not native snapshot rules.

## Context

Browser sessions have volatile writable copies; the operator chooses which disks become durable and where. Safe replacement needs an exact revision identity even when no revision history is exposed.

## Decision

Safe Stop consolidates RAM copies without persistence. Only a stopped session may initiate Save Local, Save Server or Save Both. Local saves use OPFS; the separate Browser Media Repository uses authorized HTTP and server filesystem + MariaDB. Shared library assets are immutable. Destinations have independent success/failure and retry; no automatic checkpoints or CPU/RAM snapshots.

For each server machine disk and each server personal medium, keep only the current valid master, with historical recovery through EmuCat backup and restore. Preserve stable media IDs, revision IDs, strong ETags (or equivalent), SHA-256, compare-and-swap, conflicts, bounded publication receipts and ambiguous-outcome reconciliation. Keep the old valid master until the new file is durable and the new pointer commits. Active reads may finish against the bytes they opened. After commit, an old file is eligible for safe cleanup once no read or recovery step needs it; it is never a selectable historical master. Temporary staging, read/recovery-held files and receipts are mechanisms, not history.

No permanent prior masters, configurable history retention, historical quotas, user history/rollback or automatic disk snapshots. B6 may assess disk snapshots but does not authorize implementation.

## Rationale and consequences

Current-only avoids operating a second version history while preserving conflict safety and crash recovery. B5a qualifies local persistence; B5b specifies and validates file/DB publication, active-reader cleanup, receipt recovery and a paired backup/restore drill. No cross-resource atomicity is assumed. The native repository rules [0012](0012-direct-agent-repository.md) and [0048](0048-master-and-snapshot-lifecycle.md) are unchanged. [0051](0051-screenshots-are-not-vm-state.md) remains compatible: screenshots are not disk or runtime state. See [handbook §22](../emucat-project-handbook.md#22-architectural-guardrails).
