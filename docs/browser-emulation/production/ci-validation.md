# Candidate CI validation

## Why the B4 construction upgrade assertion had to change

The test seeds a populated schema through `0028_browser_hardware_qualification_reviews`
and then invokes the production migration runner with its default directory. Its
destination is the **current** schema, not the historical B4.2 milestone. The
runner correctly applies `0029` and `0030` followed by `0031_browser_local_storage_identity`
and `0032_browser_server_media`. Expecting only the first two contradicts the
current forward-only upgrade contract. The original failure on MariaDB 11.4 was
an exact-list assertion, not a failed migration.

[ADR 0069](../../decisions/0069-explicit-browser-media-persistence.md) requires
stable storage identities and independent, explicit saves. Migration `0031`
therefore deliberately adds a unique `storage_id` to each existing browser VM
and a single deployment storage namespace. An equality check on `SELECT * FROM
browser_vms` across that upgrade would mistake the new identity column for a
change to pre-existing data. Migration `0032` adds the server media and receipt
tables; upgrading does not implicitly publish a Server master or receipt.

The test should keep the real current migration runner and compare the exact
ordered migration list. It should compare every original fixture field across
the upgrade, verify that the new storage identities are valid and distinct and
that the namespace is a valid singleton, require empty Server storage/receipts
after migration, and verify the identities are stable on a no-op rerun. The
native row, ownership, readiness, immutable construction references, package
and firmware checks remain in scope. No production code, migration, API, runtime
pin or release configuration changes are needed.

## Scope of the CI rerun

The checked-in [CI workflow](../../../.github/workflows/ci.yml) runs on a push to
`main` or a pull request, not on a push to `develop`, and does not declare
`workflow_dispatch`. There was no open PR from `develop`. The checks below run
the same configured commands locally on the Windows development host and in
disposable Linux containers; they are not a GitHub Actions result. GitHub's
Windows artifact upload is a hosted-only step; the local release binary and its
version are checked instead. This validation does not merge, open a PR, deploy,
or use production or MARS data.

- Focused regression: `pnpm --filter @emucat/api test test/browser-construction-import.test.ts
--maxWorkers=1` on MariaDB 11.8.9: **3 passed, 2 opt-in private fixture cases skipped**.
- The release correction is test/documentation only. No Agent binary or Agent
  protocol upgrade is required, and there are no additional runtime, migration,
  configuration, or deployment steps beyond the [MOON runbook](moon-deployment-runbook.md).

This record was introduced by test/docs candidate
`d78d58a998009812ae8c18cd957f7717d4d196d8`. Use the
[release approval phase](moon-deployment-runbook.md#phase-1--release-approval)
to resolve the documentation-only successor and verify both deltas. The
final release SHA belongs in the owner's approval record and GitHub, not in
the commit that defines it.

## Results

**Not fully green.** The strict Linux Rust Clippy command
`cargo clippy --all-targets --locked -- -D warnings` exited 101: `same_image`
is unused in the non-test Linux build, at [`agent/src/process.rs:79`](../../../agent/src/process.rs#L79).
The `agent/` Git tree is identical in the MOON baseline, B5b.1 and this revision
(`afe6db4d59ec044b20f947975ed933608487adfa`). This is a pre-existing CI gate failure,
not an Agent behavior change or a reason to ask owners to upgrade installed Agents.
It would stop the hosted Linux Rust job at Clippy; later Linux steps are run
separately here for evidence. No lint exemption or Agent change is included.

Linux `cargo fmt --check` passed and default `cargo test --locked` had **597
passed, 35 ignored, 0 failed**. Running the extra
`cargo test --locked --test sftp --test packaging --test restore --include-ignored --test-threads=4`
passed all 28 packaging tests. Restore had 98 passes (including the real ZIP64
restore) and one failure:
`a_directory_that_is_not_this_restores_is_never_touched_after_a_crash`. The test
is explicitly ignored on Linux in default runs because the filesystem can
reuse the same inode after directory recreation
([fixture rationale](../../../agent/tests/restore.rs#L1957)); the CI command
forces it to run. This is separate from the corrected SQL assertion. Cargo
stopped before SFTP in this combined invocation.

The separate `cargo test --locked --test sftp -- --include-ignored --test-threads=4`
rerun passed **21/21** against the real OpenSSH fixture. The Linux runner used
a loopback relay to the same Docker-published test ports because Docker Desktop
publishes them on the Windows host. The relay did not change the fixtures,
SFTP authentication, pinned host keys, or application/Agent code.

The Linux release build (`cargo build --release --locked`) completed with the
same unused-function warning, which is fatal only in the strict Clippy step.
The Windows Rust lane passed `cargo fmt --check`,
`cargo clippy --all-targets --locked -- -D warnings`, `cargo test --locked`
(**634 passed, 30 ignored, 0 failed**), `cargo build --release --locked`, and the
binary reported `emucat-agent 0.1.0`.

Both reproducibility jobs passed with pinned Rust 1.99.0:

- `node apps/api/scripts/build-ntfs-wasm.mjs --check`: byte-for-byte match,
  SHA-256 `0e784715d4f76c231feda7243511c2be0c991c60088796049691056810b04080`.
- `node apps/api/scripts/build-deflate-wasm.mjs --check`: byte-for-byte match,
  SHA-256 `cf3be268926501bdee647dbf627d9093543e41706c82830b766a60b804c4d303`.

The TypeScript lane used Node 22.22.3, pnpm 12.10.1 and isolated MariaDB 11.8.9.
The final local runner included Git, as the hosted workflow does. An initial
default-volume attempt hit a DB fixture setup timeout and was stopped; a second
attempt executed the full workspace tests and build but one immutable-Git-blob
fixture could not spawn Git in the minimal image (`ENOENT`). The final rerun
uses a RAM-backed disposable MariaDB data directory and two API workers to avoid
the workstation's concurrent DDL I/O bottleneck. Workspace test scheduling is
serial and no-bail so independent suites and the build still produce evidence;
test selection, timeouts, assertions and dependency locks are unchanged.

| TypeScript CI step                                          | Final local result                                                                                                                                                                                         |
| ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm install --frozen-lockfile` and `pnpm build:contracts` | Passed.                                                                                                                                                                                                    |
| `pnpm exec eslint .` and `pnpm exec prettier --check .`     | Passed. Final documentation also checked after writing this report.                                                                                                                                        |
| `pnpm -r check`                                             | Passed for all four workspaces.                                                                                                                                                                            |
| `pnpm -r --workspace-concurrency=1 --no-bail test`          | **2,732 passed, 59 skipped, 0 failed**: contracts 477; API 1,486 passed/59 skipped; deployer 51; web 718. The skips are the default opt-in API cases; the corrected populated upgrade test ran and passed. |
| `pnpm -r build`                                             | Passed for all four workspaces.                                                                                                                                                                            |

Publishing this revision to `develop` does not establish production approval:
the Linux CI failures above remain outside the approved test-only scope,
and the [MOON release gates](README.md#risks-gates-and-validation) still apply.

## Production baseline reproduction

Exported `agent/` and its tracked fixtures directly with
`git archive --format=tar 4a3e81ca26007e26cf95299eee73949fc8ba8c2f agent infra packages/contracts/fixtures`.
Ran both commands independently in disposable Linux `rust:1.99.0-bookworm`
(Rust 1.99.0) because the first failure would stop the hosted job. The Git
`agent/` tree is identical in production, B5b.1 and the test/docs candidate.

| Baseline command                                                                                                                                        | Observed evidence                                                                                                                                                                                                                                                    | Classification                                                                                                                                                                                          |
| ------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cargo clippy --all-targets --locked -- -D warnings`                                                                                                    | Exit 101, `dead_code`: `same_image` is unused in the non-test Linux build at `agent/src/process.rs:79`. Same diagnostic as the candidate. The Windows matrix passed previously.                                                                                      | Pre-existing Linux-target code hygiene caught by strict Clippy; not a candidate regression or a reason to rebuild the Windows Agent.                                                                    |
| `cargo test --locked --test restore a_directory_that_is_not_this_restores_is_never_touched_after_a_crash -- --exact --include-ignored --test-threads=4` | Exit 101, 0 passed/1 failed/98 filtered. Same `restore_destination_exists` assertion at `agent/tests/restore.rs:1973`; the test's Linux ignore annotation documents inode reuse. The exact failure was reproduced, not an independent measurement of inode identity. | Pre-existing platform-sensitive restore fixture, forced into the Linux lane by the workflow's broad `--include-ignored`. It does not invalidate Windows continuity or prove a new Linux restore defect. |

**Disposition proposed:** non-blocking only for this server-only MOON release
with unchanged Windows Agents; still a failed Linux CI gate. Do not adjust
tests, Agent, workflow, release flags or severity to make the result look green.
The [technical backlog](deferred-media-ux-backlog.md#technical-backlog) carries
both corrections for separate approval. The earlier full local equivalent result
is recorded above; this closure reran only the relevant baseline Rust checks
and [MariaDB checks](mariadb-10-11-validation.md). GitHub Actions reported no
run for `d78d58a998009812ae8c18cd957f7717d4d196d8`; no hosted job was initiated
during closure. A `develop` push alone is not a hosted CI result.
