# MOON readiness closure — MariaDB 10.11.14

## Decision

**Keep the installed Ubuntu MariaDB 10.11.14 server.** The current application,
migrations, catalog publication, Server persistence and logical recovery paths
passed on a disposable 10.11.14 server. No change to database code, migrations,
dependencies, runtime pins or Agent is required. This is version-specific evidence,
not a claim that every 10.11 patch, SQL mode, or distribution build is supported.

The Product Owner confirmed MOON uses
`10.11.14-MariaDB-0ubuntu0.24.04.1` with database `emucat-db`. The disposable AMD64
test used Docker `mariadb:10.11.14`, server
`10.11.14-MariaDB-ubu2204`, image digest
`sha256:dbe56e20372fc6d6b8e0e396866ba89c4c7f128c38c4f59aaa54d957db95790c`.
The upstream engine version is the same; the Ubuntu package build differs.
Tests were run from Windows against disposable Linux Docker containers.
No production database or data was accessed. The checkout tested was
`d78d58a998009812ae8c18cd957f7717d4d196d8`; the behavior anchor is unchanged
B5b.1 `740f309d70a8362909c7782dbc0eefe8313a170d`.

## Evidence

| Check                                         | Observed on MariaDB 10.11.14                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Populated `0021` → `0032`                     | Loaded migrations from exact Git trees with the production migration runner. All 11 applied in order; all original fields/rows in 14 native tables and the public gallery view matched. Rerun applied nothing; the baseline runner rejected the newer schema.                                                                                                                                                                                                                                                      |
| Baseline logical recovery                     | Dumped with the 10.11.14 client (`--single-transaction --routines --triggers --events --hex-blob --default-character-set=utf8mb4`), verified the completion marker and gzip stream, imported into a fresh database, and matched the original rows, view and baseline migration history.                                                                                                                                                                                                                            |
| Browser identity upgrade                      | Populated `0030` → `0032` preserved both browser owners, assigned distinct storage UUIDs and kept them on retry. The current populated B4 regression also passed.                                                                                                                                                                                                                                                                                                                                                  |
| Browser catalog and exact ABI 3 qualification | B3 original verified asset package imported and retried, 130 tuples; census matched the reviewed proposal. Audited 225 exact firmware uses, imported 88 definitions and 85 exact attachments; exact import retry was a no-op. With the real immutable ABI 3 artifact, all 20 qualification scopes passed the dry run, published transactionally in the disposable catalog, and verified on retry. Software import used fixtures; the owner still chooses the private MOON software manifest.                       |
| Server persistence and concurrency            | Real API suite passed private bounded RAW uploads/downloads, interrupted body, revision/receipt privacy, same-attempt retry, stale revision refusal, competing floppy saves, tombstone handling and failure after durable candidate placement. Separate storage rehearsal used an exact 49,090,560-byte `940/6/17/512` HDD and a 368,640-byte floppy; one of two concurrent identical-parent writes won, the other got revision conflict, a duplicate returned the winning receipt and stale download was refused. |
| Paired `0032` recovery                        | Paired SQL, browser file tar, gallery/notes tar, and verified current-master inventory. Checked archive integrity/digests and restored into a fresh 10.11.14 DB and separate file root. Matched migration history, storage namespace, both current RAW byte digests, receipts and representative firmware/library/gallery/notes files. It did not back up previous revisions as selectable history.                                                                                                                |
| Production image/Compose smoke                | **63 passed, 0 failed.** Invoked the candidate's `deploy/test/compose-smoke.sh` with only the MariaDB image and disposable harness path substituted in a temporary script. The API used the scoped application DB account; bootstrap, 32 migrations, real API/web health, packaged construction import, Server flag reload, and persistence on Linux passed. The tracked harness and production images' source were not changed.                                                                                   |

Ran the repository's targeted API command with a disposable database/port and the
original B3 v1 package: **82 passed, 2 opt-in private fixture cases skipped**.

```bash
pnpm --filter @emucat/api test test/migrations.test.ts test/browser-construction-import.test.ts test/browser-persistence.test.ts test/browser-workbench.test.ts test/browser-vm-creator.test.ts test/browser-hardware-library.test.ts test/browser-software-library.test.ts test/qualification-package.test.ts --maxWorkers=2
```

The previous cumulative/catalog rehearsal also ran on 11.4.14, and the
[complete TypeScript CI-equivalent run](ci-validation.md#results) used 11.8.9.
Those are historical validation lanes, not a requirement to upgrade MOON.

## SQL compatibility and recovery requirements

The cumulative workload uses MariaDB's native `UUID` columns and `UUID()`
defaults, `utf8mb4_uca1400_ai_ci`, JSON extraction/validation and generated
columns, InnoDB foreign keys/checks/triggers, advisory migration locking and
transactional `FOR UPDATE` publication of exact catalog/revision pointers.
All these exercised operations work on 10.11.14. No dependency on a feature
introduced after 10.11 was found in the reviewed migration, catalog,
qualification, Server persistence and recovery paths. The candidate does not
require a shared-server change or a migration edit.

For the maintenance checkpoint and incident restore, keep the `emucat-db`
logical dump, corresponding data files and matching release/configuration
together. Use the installed MOON 10.11 clients; replay into a clean database
on the same server version with the recorded charset/collation. Do not replace
the shared MariaDB datadir, import other schemas, or use an 11.x-generated
dump as the MOON recovery source. `rollback-app` by itself cannot undo applied
migrations. The verified synthetic restore does not replace the owner's
quiesced, verified, off-host MOON checkpoint.

## Release identification

The final documentation-only candidate is the commit that introduces this
report, a direct child of `d78d58a998009812ae8c18cd957f7717d4d196d8`.
Resolve and record its exact SHA using the
[approval phase](moon-deployment-runbook.md#phase-1--release-approval).
The server and Agent behavior remain unchanged; no MOON, MARS, VPS or
Cloudflare mutation is implied by this evidence.
