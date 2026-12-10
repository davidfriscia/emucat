# Recovery and rollback

Use [the managed deployment recovery guide](../../../deployment.md#12-backups-and-recovery).
Keep the `emucat-db-*.sql.gz` and matching `.browser-media.tar.gz` from `emucatctl backup`
together, alongside the previous commit, release images, runtime pins/cache and protected
configuration. Preserve native archive and notes backups separately. The managed import
also backs up the running release before attempting a write.

- **Before activation:** refusal or interrupted import must not be worked around with SQL.
  Check status and receipt, export fresh census, resolve conflicts and retry the **same**
  verified package if still applicable. In a disposable MariaDB rehearsal, the real import
  CLI was terminated after the server reported it waiting on an exact membership lock
  with uncommitted writes. The census, import receipts and definitions remained unchanged.
  The next actual import attached the 85 reviewed memberships and its identical retry
  made no writes. Use `EMUCAT_B5_INTERRUPT_IMPORT=1` with the historical reconciliation test;
  never apply this fault injection to a managed deployment.
- **Eligibility:** use the existing admin flow to withdraw the exact launch scope.
  This prevents later launch and asset reads but cannot retrieve bytes already delivered
  to running frames. Ending owner sessions discards session-local state.
- **Application/runtime rollback:** use `sudo /opt/emucat/tooling/bin/emucatctl rollback-app --to "$PREVIOUS_COMMIT"`
  only if the schema compatibility check permits it. The tool verifies the prior release
  and its own artifacts. Do not point the previous release at the new runtime or attempt a
  schema downgrade. A disabled optional ABI 3 configuration takes effect with the next
  approved release transition, not a healthy same-commit no-op.
- **Incompatible schema or bad data:** keep the app stopped and use the documented matched
  SQL and browser-media recovery into a clean database and staged media tree, with the
  original configurations and matching app/pins. Confirm ownership, immutable asset
  digests and old bindings before routing traffic. Never restore only one half of the pair
  or overwrite the last good backup.

## Local recovery rehearsal

On MariaDB 11.8.9, a standalone rehearsal imported the actual B3 library and verified
local proposal, created a `mariadb-dump` with the managed tool's transaction/hex-blob options
and a matching private media archive, then restored both into a fresh database and directory.
The restored census matched exactly: 130 tuples, 85 attachments, 356 verified firmware uses,
no pending migrations, and zero writes on exact import retry. This tests data recovery, not
`emucatctl` activation or production-pin rollback of a running populated release.

The private script, pair and result are under session `1a5acdcd-bc61-44ab-865d-fda34975412b`,
`files\rehearse-b5-recovery.mts` and `files\paired-recovery`. The SQL gzip SHA-256 is
`7b505b27ec635de2692ce21944834f6195c9dc9108095d41be4e4e11021a89ef`; the browser-media archive
SHA-256 is `8e7ae9e4b497f92f35bd6e288bee129ff0063c9393eb19f48843485e47cf0741`.
Both backups contain private data and must stay outside Git. The managed update and
rollback harness verifies separate gating and pin pairings with simulated host clients.
The later [B5.2 rehearsal](strategy-continuation-report.md#managed-update-and-matched-rollback)
closed the populated local update and rollback gate with the actual candidate and
verified both halves of the newly emitted backup by restoring them together. The
public release download and actual MARS ingress remain outside that local proof.
If recovery requires restoring an existing dump, use the authorized database
operator: a dump can contain trigger definers that the application account is
not permitted to recreate. Do not grant that privilege to the application.
