# C1d-R1-DEF-01 — Incorrect local 86Box launch availability

## Root cause and correction

Published C1d-R1 `1a6988318a54a58808b2a7916e52f36aef1505b0` can report a stopped 86Box VM as
busy even when its persistent local copy is current. On the unchanged published API, a
disposable MariaDB regression test reproduced `launch.eligible: false`,
`reason: operation_in_progress` and the migration Sync hint while `activeSession` was null.
The fixture had a valid local copy, a historical stopped session and no Dry Run or migration.
This reproduces the reported symptom without reading MARS; it does not rule out genuine
operation conflicts on individual live VMs.

The previous C1d server (`a5f9cb95eaf517517adc6bee1a1dfc4cbe9791fd`) did not compare copy
generations. R1.5 introduced the comparison to enforce [ADR 0085](../../decisions/0085-native-86box-version-migration.md).
Migration 0051 correctly adds non-null generations with default zero. In R1, the query in
`ExecutionCoordinator.executionOptions` selected the binding but not the VM's generation;
the unrelated `requireRemote` query selected both even though it only needed the binding.
With a local copy present, the options code compared its number with `Number(undefined)`
(`NaN`), so even a zero-generation or freshly restored copy appeared stale. React's local
launch eligibility uses the API's boolean and maps `operation_in_progress` to
“busy with this VM”; it does not count processes itself.

The API now projects both values in the options query and only the binding in
`requireRemote`. No eligibility gate is removed. Agent pairing, revocation, connectivity,
execution capability, managed/external mode and exact package verification remain unchanged.
Per-VM facts still count active sessions and pending registrations, restores, verifications
and removals for the Agent. Historical sessions are not active; an uncertain unreconciled
session still is. Remote workspace occupancy remains separate from local-copy eligibility.
Start still reserves execution under the existing locks, checks workspace identity and
purpose for remote execution, checks pending migration reservations, and rejects a genuinely
stale persistent copy. Save and Sync rules and recovery/abandonment from
[ADR 0084](../../decisions/0084-native-session-exit-and-clone-gallery.md) are unchanged.

## Qualification

The exact-candidate receipt records the commands, results and AC01–AC18 matrix. The
regressions cover two ordinary 86Box VMs on one Agent, historical sessions on populated 0050
and 0051 data, and browser-driven launch and a real DOS receipt after a master restore.
The migration scenario checks launch options after Change, after Apply with a stale local
copy, and after explicit Sync, in addition to Start and Save enforcement.

## MARS update and rollback

Do not deploy from this document alone. The owner first approves publication and deployment
of the exact SHA in the qualification receipt. On MARS verify that
`sudo /opt/emucat/tooling/bin/emucatctl status` shows the published R1 revision
`1a6988318a54a58808b2a7916e52f36aef1505b0` with schema through
`0051_dry_run_version_migration`. Verify readiness and repository health, account for active
operations, and retain the matched checkpoint described in the [R1 rollout guide](c1d-r1-mars-rollout.md).
Use the managed update with `--expect` and the exact approved SHA; check status and
`/api/v1/ready` before testing local Launch. No new migration, data repair, Agent replacement,
re-pairing, tooling update or TOML change is needed. Do not delete journals or reservations.

The previous R1 server and this fix have the same schema and Agent protocol. For rollback,
quiesce writers and confirm the prior release images are still present. Run
`sudo /opt/emucat/tooling/bin/emucatctl rollback-app --to 1a6988318a54a58808b2a7916e52f36aef1505b0`
and verify status and readiness. That revision reintroduces this launch-availability defect.
No schema downgrade is required.
Do not roll back to a pre-0051 application by swapping images over a 0051 database; restore
matching data only through the [coordinated recovery procedure](../../deployment.md).
