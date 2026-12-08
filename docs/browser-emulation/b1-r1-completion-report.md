# B1-R1 completion report

## Outcome and approved decisions

**Ready for owner fixture acceptance on MARS.** B1-R1 supplies an owner-operated, MARS-only procedure
for the private synthetic PCjs catalog definition, and records the approved Windows/MARS/MOON split and
future runtime release model in [ADR 0070](../decisions/0070-browser-runtime-release-delivery.md). No B2
implementation, live environment access or application deployment was performed.

The owner reported B1 deployed on MARS, native regression passed with the feature off, and 8/8 checks
passed with the feature on and no browser records. This report does not independently verify those results
or record fixture acceptance.

## Starting baseline and changes

The in-place `C:\Users\david\src\emucat` checkout was clean (index and worktree) on `develop`.
`HEAD` and live `origin/develop` were both the published B1
`6300a6061de376ac9b99e85cb1e5cebb1f85b865`, with no intervening commits. The live deployed revision
is an owner preflight input, not assumed from Git. The PCjs checkout was read only, clean on `master` at
`34b65f9abfff12ee6916f689bdafe6f1c33c3b9c`; the assessment was consulted without modifying either PoC.

| Files                                                                                                                                   | Purpose                                                                                                               |
| --------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `b1-r1-mars-fixture-runbook.md`, `b1-r1-mars-fixture.sql`                                                                               | Exact owner commands, portable MariaDB action, 20 acceptance checks, backup and optional recovery/removal.            |
| `development-and-runtime-delivery-workflow.md`, this report, `../decisions/0070-browser-runtime-release-delivery.md` and decision index | Approved release/acceptance policy, B2 proposal, source/asset evidence and validation.                                |
| Browser README, B1 report and handoff, architecture 04/10/12                                                                            | Find current operating procedures without changing historical B1 results or prior qualification disposition.          |
| Project Handbook, Copilot instructions, testing and deployment guides                                                                   | Make MARS primary for manual acceptance while retaining disposable automated checks and the existing deployment path. |

No API, frontend, protocol, Agent, migration, Compose, deployment executable, PCjs source or artifact changes.
No new dependency, application configuration key, volume or database migration is required.

## Fixture safety and evidence

The [MARS runbook](b1-r1-mars-fixture-runbook.md) is the authoritative owner command sequence: verify
deployed revision, DB identity/readiness/flag and existing active EmuCat owner, copy the SQL, take and
check a backup, run `fixture create` and `fixture verify`, then use the
[private browser URL](https://emucat-test.dfri.info/vms/pcjs/IBM%20AT%20-%20Reference%20Machine).
Removal is optional; it requires verified provenance, the selected owner, no extra dependent data/files,
a new backup and the B1 schema. It removes only subtype then parent, with FK checks on.

The SQL follows the actual `0022_browser_vm_foundation` constraints: exact synthetic marker, case-sensitive
verification of the name after case-insensitive lookup, unchanged common identity and private subtype.
The transaction owns both inserts/deletes. A different owner, edited/partial record, downstream schema or
dependent data refuses the operation. Readiness's orphan check is verified separately. The on-host operator
must check target and provenance; SQL cannot attest to the host or actor that originally inserted an
identical record. This is not an operation for a B2-upgraded fixture.

| Status         | Validation                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PASS           | `pnpm --filter @emucat/api test test/migrations.test.ts test/browser-catalog.test.ts --maxWorkers=1` — 62 tests, disposable real MariaDB 11.4.14, current migration runner and application ownership/flag paths.                                                                                                                                                                                                                                                                                                          |
| PASS           | Exercised the exact SQL through the MariaDB batch client after applying repository migrations: exact owner/private creation and verification; repeat without rewrite; wrong DB, missing/disabled owner, conflicting owner/marker, case-variant, partial parent and later schema refusal; refusal with unexpected media dependency; forced subtype insert and parent delete failures roll back both-row operations; controlled removal preserves all three native identities and users; readiness checks before and after. |
| PASS           | Scoped documentation formatting, relative link and changed anchor checks, Bash syntax checks for runbook blocks, Git diff/scope and exclusion checks.                                                                                                                                                                                                                                                                                                                                                                     |
| NOT EXECUTED   | Live MARS SQL, the MARS flag toggle and owner fixture acceptance. If another user or non-owner admin is unavailable, mark those manual cases pending; existing real-DB tests cover both.                                                                                                                                                                                                                                                                                                                                  |
| NOT APPLICABLE | Application/Agent builds for changed source, guest execution, runtime build/publication, deployment acquisition, media import and MOON fixture. No such source or functionality changed.                                                                                                                                                                                                                                                                                                                                  |

## Runtime delivery and B2 handoff

The [delivery workflow](development-and-runtime-delivery-workflow.md) contains the PCx86 2.30 build recipe
evidence, pin and manifest requirements, application/bridge ownership, concrete integration points in the
current `emucatctl` lifecycle, cache/rollback and private release-access requirements. It also records
the reference IBM AT Rev. 3 profile and verified-at-source inventory: BIOS, CGA font, 360 KiB PC-DOS 3.30
install floppy, source profile, logical type-2 blank disk and compatibility evidence.

PoC-local authorization and technical use are not rights clearance for MARS or onward serving. B2 needs
separate authorization, production source/lock and reproducible release qualification, private release
access if required, isolated origin/security qualification, explicit media rights, controlled import and
real guest acceptance. No proprietary bytes were copied or published. The B0.x qualification register
is unchanged. Keep browser execution unimplemented and do not start B2 while awaiting owner acceptance.

## Publication

This report is part of the B1-R1 documentation/fixture SQL commit on `develop`; the containing commit and
push verification are recorded in the delivery handoff (a commit cannot embed its own object ID). No
PCjs publication, merge to `main`, or deployment is part of B1-R1.
