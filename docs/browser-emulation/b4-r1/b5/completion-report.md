# B5 completion report — partial

This report records the initial delivery at `6c46cdb`. See the
[B5.1 continuation report](continuation-report.md) for later results and current gaps.

**Do not publish, activate, or deploy this candidate.** B5 verified a reproducible Windows
ABI 3 artifact, a historical B3 population and tooling, and actual local cross-origin
execution. It did not establish production eligibility, a full real-guest regression,
or an end-to-end MARS rollout.

## Baselines and delivery

EmuCat started on `develop` at `117a96bfa8d2f07591d2590263669310ffdd7934`, including PR #9
and acceptance commit `0155b6d`. PCjs started at the clean `master`
`2aecac98c856c9de56567b8a1e8ffee1f9bcf906`, including PR #3 and engine delivery commit
`660628bb906a76501f5f2c8600b75e2516441e55`. Both starting HEADs matched their live remotes.
Use `git log 117a96bfa8d2f07591d2590263669310ffdd7934..develop` for the exact implementation
and documentation commits; this report does not embed its own commit ID. No PCjs source
change, production release, fixed pin, push to `origin/develop`, merge, or remote deployment.

`apps/api/src/browser-construction` adds a read-only bounded inventory snapshot,
`reconcile-inventory` and `audit-inventory-firmware`. `deploy/bin/emucatctl` adds the matching
`export-browser-construction` guard and keeps the existing `import-browser-construction`
path. `deploy/test/compose-smoke.sh` uses a disposable normal file for curl output on Windows.
The Chromium tests stage the exact production artifact and add an opt-in firmware/guest
observation procedure. No Agent, native contract or protocol change, new migration, legacy
pin change, or mutable remapping of archive/catalog/VM identity. The unchanged design
implements ADRs 0070–0073; no replacement ADR was needed.

## Evidence

Development ran on Windows x64, Node 22.22.3/pnpm 12.10.1, Docker Desktop 29.9.3/Compose
5.7.0 and Chrome 158.0.8127.108. Commands below are shown without the Windows
`fnm exec --using=22.22.3 corepack.cmd` launcher prefix. Bash scripts ran with Git for
Windows Bash rather than WSL. Private evidence paths are under the session-state `files`
directories identified by the linked reports.

| Check                                                   | Command and observations                                                                                                                                                                                                                                                                                                                                             |
| ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PCjs builds and release verifiers                       | [Exact recipe, commands, digest, source and test counts](runtime-release.md). EmuCat staging used `node deploy\bin\browser-runtime.mjs verify $Pin $Cache`.                                                                                                                                                                                                          |
| Actual production Chromium Workbench and runtime origin | `pnpm --filter @emucat/api test:e2e e2e/browser-construction.e2e.test.ts e2e/browser-runtime-origin.e2e.test.ts --maxWorkers=1`: two passed, one preview-only case skipped. Nine synthetic pairings ran within the authenticated Workbench test.                                                                                                                     |
| Real firmware and guest                                 | `pnpm --filter @emucat/api test:e2e e2e/browser-qualification.e2e.test.ts --maxWorkers=1`: 85 L2 scopes plus calibrated retries produced one independently repeated pass and 84 inconclusive. Two L3 scopes: one repeated partial (AT floppy), one failed (XT). See [results](qualification-results.md).                                                             |
| Legacy runtime application                              | `pnpm --filter @emucat/api test:e2e e2e/browser-workbench.e2e.test.ts --maxWorkers=1`: pinned ABI 1 synthetic flow passed. The real ABI 2 private DOS run did not complete; initial failure waited for the native `#guest canvas`. Do not substitute upstream bundle or synthetic results for the ABI 2 guest test.                                                  |
| Historical database and import                          | `pnpm --filter @emucat/api test test/browser-construction-import.test.ts test/browser-hardware-library.test.ts test/migrations.test.ts --maxWorkers=1`: 68 passed on MariaDB 11.8.9 and 68 on 11.4.14, including actual B3 import and immutability/retry. Early runs hit a missing opt-in input or a 30-second fixture setup/test limit; the final runs had neither. |
| Host Compose smoke                                      | Git Bash `deploy/test/compose-smoke.sh`: 49 passed, including host HTTP, `/ready`, proxy/auth, Agent WebSocket and container replacement; the earlier Windows curl error was an output file issue, not a host connectivity defect.                                                                                                                                   |
| Managed update and rollback                             | Git Bash `deploy/test/integration.sh`: disposable harness guards paired backup, invalid pin refusal, independent overlay, prior release recovery and managed export. Host clients are simulated in the main suite; a second disposable root container installs tooling. Not a populated service restore.                                                             |
| Contracts and web availability                          | `pnpm --filter @emucat/contracts test test/pcx86-construction.test.ts test/pcx86-abi3-wire.test.ts`: 14 passed. `pnpm --filter @emucat/web test test/browser-catalog.test.tsx`: seven passed. The Creator already defaults to available configurations with opt-in unavailable reasons.                                                                              |
| Windows Agent                                           | `cargo test --manifest-path agent\Cargo.toml --locked --quiet`: 634 passed, 30 ignored. Private fixture and external integration opt-ins not supplied.                                                                                                                                                                                                               |

The ABI 2 retry reached the `FORMAT C: /s` completion check inside the Creator loop,
then lost the guest observation and Workbench state readout. That is positive boot/guest
interaction evidence, not successful format, storage capture, cold restart, gallery or
disposal acceptance across all ABIs. The exact failure cause was not established.

The documented offline `reconcile-inventory` dry run and `verify-package` reproduced
the same 88-definition proposal byte for byte. The tooling suite passed 52 checks,
with one actual systemd sandbox case skipped (host lacks systemd), plus three checks
in the separate root installation container.
The standalone paired restore (`pnpm --filter @emucat/api exec tsx $Evidence\rehearse-b5-recovery.mts`)
restored a real populated MariaDB dump and its media, rechecked the identical census
and blob verification, and made no writes on retry. See [recovery](recovery-and-rollback.md);
this did not exercise a managed production-pin rollback.
The targeted API resolver/Workbench/capability/crosswalk command
`pnpm --filter @emucat/api test test/browser-workbench.test.ts test/pcx86-construction.test.ts test/pcx86-capability-profile.test.ts test/pcx86-crosswalk-parity.test.ts --maxWorkers=1`
passed 29 checks. `pnpm -r check`, `pnpm -r build`, targeted ESLint and Prettier,
`bash -n` on changed shell scripts and `git diff --check` were run; the workspace
build retained pre-existing Vite native-config import warnings.

## Remaining gates

The [matrix](acceptance-matrix.md) records the incomplete B4.2 negatives and open
release gates. Next, calibrate observable family-specific POST/firmware setup milestones,
resolve three exact revision ambiguities only from an approved target census, and complete
real guest storage/legacy ABI 2 and managed populated release/rollback rehearsals. Qualification
evidence is offline and needs exact-scope governance; no bulk eligibility import exists.
Only after these gates pass, publish and download-verify the immutable PCjs release,
approve the final EmuCat rollout commit, and use the [owner runbook](mars-deployment-runbook.md)
for target verification. No target data or infrastructure was accessed.
