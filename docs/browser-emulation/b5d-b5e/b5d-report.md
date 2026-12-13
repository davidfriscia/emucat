# B5d technical report — Filesystem Software Library

**Baseline:** `84272f3478fde757bb2ddb118f147e1d81ac0ce7`, local and remote `develop`.
No live host was inspected or changed. See [assessment and design](filesystem-library.md)
and [ADR 0075](../../decisions/0075-filesystem-software-library.md).

- `packages/contracts` and `apps/api` define relative paths, scan settings and reports, bounded
  file fingerprinting and geometry recognition, shared ingestion, catalog reconciliation, and
  protected verified reads. The B2 reference is independent of catalog records; its binding
  and bytes remain available through the owning VM only.
- Migration `0034_browser_software_filesystem` resets the old catalog once, preserves other
  rows, and adds location and scan tables. Deployment declares a storage change, private bind
  mount and reset in the approved plan, with the ordinary matched checkpoint first.
- The Windows targeted test run on disposable MariaDB 10.11.14 passed 19 filesystem and
  Software Library API tests: compatibility, upload collisions, authenticated read, tampering
  refusal, natural ordering, incremental skip, modified/restored/orphaned states, subtree
  relocation, missing marker, validation and physical deletion confirmation. The migration
  suite separately verified the populated one-time reset and retained personal media provenance.

The [integrated report](integrated-validation.md) separately records the passing managed
installed-release upgrade, pre-reset restore, separate new repository restore, and browser
evidence. No runtime, hardware qualification, native archive, Windows Agent or transport
protocol change is part of B5d.
