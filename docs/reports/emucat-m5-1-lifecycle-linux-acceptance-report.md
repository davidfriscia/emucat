# EmuCat — M5.1: lifecycle hardening and native Linux acceptance — report

Markers:

| Marker               | Meaning                                                                                        |
| -------------------- | ---------------------------------------------------------------------------------------------- |
| **[verified-local]** | Observed in this session on the Windows workstation (Docker Desktop where containers are used) |
| **[source]**         | Concluded from reading the code                                                                |
| **[not run]**        | Not done in this session, with the reason                                                      |
| **[Stage A]**        | Left to the owner-authorized native Linux acceptance (runbook below)                           |

Nothing in this report ran on MARS, MOON or a native Linux host. Docker Desktop runs are not native Linux acceptance.

## 1. Executive summary

- **Three lifecycle defects found by the independent M5 review are fixed**, each with regression tests that fail on
  the previous code: a VMDK grain decode left unobserved when its reader was cancelled (M5-02); an NTFS worker's slot
  and 128 MiB reservation freed before its thread exited (M5-03); disk openings not drained at shutdown and abandoned
  openings not counted toward the disk limit (M5-07).
- **The container acceptance can now run on native Linux**: the test repository listens on one configured address,
  the API container joins a named network, and a preflight from inside the container checks the database and the
  repository (host key included) before the timed workload (M5-04).
- **Failed repository connections are now diagnosable**: one `warn` line per failed attempt with how far it got
  (TCP, SSH handshake, times, source port), correlated by the harness with the repository's own records and with each
  `502` request id (M5-05). No retry, timeout or classification changed.
- **Reports and documentation corrected** where M5 claimed more than its evidence (M5-06, M5-09): 23 of 23 reopens and
  17 of 17 configured guest hashes; the XP 512 KiB figure is a fixture measurement; the `502` cause is not
  established; cancellation, OVA support, warm-cache and hash statements narrowed; Linux browser acceptance open.
- **Local validation**: see section 7.
- **Native Linux acceptance (M5-01, M5-08) is not done**: it is Stage A,
  [runbook M5.1](../runbook-m5-1-native-linux-acceptance.md), to be run by the owner. MARS is not updated; `main` is
  unchanged.

## 2. Repository state and the excluded file

- Start: `develop` at `8ce71c08a82e45c83ed3af35a45acf5a4994871b` (M5), level with `origin/develop`; `main` and
  `origin/main` at `857721e04f3491bcf7c34118c88586cec0f4ebc2` (M4). Work in the primary checkout, on `develop`.
- M5.1 commits: section 3. Final candidate: the commit that adds this report (the completion report names its SHA).
- **`apps/api/test/disk-vmdk-fuzz.test.ts`** (the declined robustness test from M5) was untracked in the checkout at
  the start. It was never opened, run, extended, committed or recreated by this session. Because the repository's
  own type-check and test discovery include `apps/api/test`, it would have entered them; full validation was held
  until the owner removed it. Interim checks of the changed files used a scratch configuration outside the
  repository, since deleted; no exclusion or compiler setting was added to the repository.
- **Preservation (as reported by the owner, not checked by this session):** the owner removed the file from the
  checkout and located two preserved copies, under
  `emucat-assessments/vmdk-support/recovery/m5-backup-20261201-235346/files/…` and
  `…/recovery/m5-pre-continuation/files/…`, byte-identical to each other (SHA-256 `C3D80548…677B24DA`). A first
  report of a missing backup came from a path without `files`. **Limitation:** the copies were not compared with the
  working-tree file before its removal, so their identity with it is not established. This session did not read or
  hash them. The repository-hygiene finding is closed; the robustness gate stays open.

## 3. Changes

| Commit    | Finding      | Change                                                                                                                                        |
| --------- | ------------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `9f1d1d1` | M5-02        | `vmdk.ts`: a reader already given up on starts and joins no decode; every decode's result is observed; reservations follow the decode         |
| `33bbc17` | M5-03        | `ntfs.ts`: `NtfsWorkers.acquire` gives a slot that is _retiring_ when the worker is told to stop and _released_ (once) when its thread exits  |
| `687a5b1` | M5-07        | `session.ts`, `explorer.ts`, `app.ts`: every opening tracked until it settles and counted toward the limit; `closeAll` aborts and awaits them |
| `f35b2f1` | M5-04, M5-05 | Test repository address, container network, preflight; connection-attempt log in `ssh.ts`; harness correlation                                |
| `7f5eafc` | M5-06, M5-08 | Optional guest-file hash per real OVA after the workload; `EMUCAT_BROWSER_PATH` and the virtual-capacity check in the VMDK browser test       |
| next      | M5-06, M5-09 | Documentation and this report                                                                                                                 |

No route, contract, schema, migration, setting, limit, timeout, retry or threshold changed.

## 4. Lifecycle fixes

**M5-02 — VMDK decode ownership.** A grain-table hit resolves within a microtask, so a reader whose request was
already cancelled went on to create a decode job; `raceAbort` returns at once for an aborted signal without observing
the job's promise, and its later failure was an unhandled rejection (an API exit in production). Now the reader checks
its signal before it starts or joins a decode, and every job's result has an observer of its own. A decode already
running still finishes for any live reader and keeps its memory reserved until it settles **[source]**.
`disk-vmdk-lifecycle.test.ts` (new, 3 cases for each of the footer and front profiles: 6 tests): cancelled during a cached lookup (no unhandled rejection, memory back to
baseline); a live reader gets its data when another leaves; the last reader leaving leaves the reservation in place
until the decode settles. Two fail on the previous code **[verified-local]**.

**M5-03 — NTFS worker retirement.** `close()` and a failed open released the worker's slot and reservation
synchronously, before the asynchronous `terminate()` had stopped the thread, and an `error` event released before
`exit`. Up to twice the configured workers' memory could be live. Now a slot is _retiring_ from the stop until the
thread's `exit`, still counted and reserved; admission waits for a retiring worker (never longer than its own
request) or evicts an idle one; release is idempotent. `disk-ntfs-worker.test.ts` (4 new tests, including a real
worker observed as `[1, 1, 134217728]` until it exits, then `[0, 0, 0]`). The real-worker test fails on the previous
code **[verified-local]**.

**M5-07 — shared openings.** `closeAll` closed open sessions but not openings in flight, which could complete after
shutdown and keep a disk, cache and repository connection; an opening replaced after its waiters left stopped counting
toward `maxOpenDisks`. Now every opening is tracked until it settles, counted by `makeRoom`, aborted by `closeAll`
(new openings are refused `disk_busy` while closing) and awaited; the Fastify `onClose` hook awaits the explorer.
`disk-session-lifecycle.test.ts` (new, 3 tests). Two fail on the previous code **[verified-local]**.

## 5. Native Linux portability and diagnostics (M5-04, M5-05)

- `EMUCAT_TEST_SFTP_HOST`, `EMUCAT_CONTAINER_NETWORK`, `EMUCAT_CONTAINER_DB_HOST`, `EMUCAT_CONTAINER_DB_PORT`,
  `EMUCAT_CONTAINER_SFTP_HOST` ([testing](../testing.md)). Defaults keep the Docker Desktop behaviour. `0.0.0.0` and
  `::` are refused. The container's `known_hosts` names the address it uses, so host-key verification is unchanged.
- Preflight: readiness (database, migrations) and Test Server Connection, from the API container, before the load;
  recorded as `preflight`.
- `SshRepositoryAccess.log` (set by `app.ts`): per failed attempt, `{host, port, address, localPort, tcpConnectedMs,
handshakeMs, elapsedMs, outcome: failed|cancelled, code}` at `warn` (`debug` when cancelled); a ready attempt at
  `debug`. Never a key, passphrase, user name or payload; a test checks that and the port correlation
  (`repository-access.test.ts`) **[verified-local]**.
- Harness: the fixture records each accepted connection's peer address and port, readiness and close;
  `connections.failedAttempts` matches the API's lines to them by port; `connections.failedRequests` lists each `502`
  with its request id, start and end.

The Docker Desktop runs of M5 cannot be re-correlated after the fact: their logs predate the attempt log.

## 6. Container acceptance (M5-01)

Not re-run in this session as acceptance: Docker Desktop is not native Linux, and the brief keeps the workload, the
1 GiB limit and the threshold unchanged. The criteria stand: zero unexpected outcomes and `ok > 4 × refused`
(strict). `ok` counts every successful request the harness made, **control-plane calls included** (catalog,
preparation start and polls, the post-workload summaries and downloads), not only disk reads. The M5 runs, failed
ones included, are kept unchanged in `evidence/m5-claude/`. Stage A runs it on native Linux, with a repeat when it
passes narrowly ([runbook](../runbook-m5-1-native-linux-acceptance.md), section I) **[Stage A]**.

Post-workload pass (M5-06): of the M5 reference run's 23 disks, 23 reopened and 17 of 17 configured guest-file hashes
matched; six were reopen-only, both real OVAs among them. The harness can now hash a representative guest file of each
real OVA (`IO.SYS` on Xenix, `ntldr` on XP) and reports configured against executed counts (`afterSummary`).

Diskless: the M5 run's `docker diff` showed only Docker's own mount points and the probe; `/tmp` was sampled every
second. Sampling cannot prove that no short-lived file was written and removed between samples; it is not claimed.

## 7. Local validation

Run on Windows at `7f5eafc` (the code of the candidate; the candidate adds documentation only), with the repository's
standard configuration, after the owner removed the excluded file: no exclusion, no special configuration. Each count
is one run. Logs in `emucat-assessments/vmdk-support/evidence/m5-1/` **[verified-local]**.

| Target                                                                     | Result                                                                |
| -------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| `pnpm lint`: ESLint, Prettier, `cargo fmt --check`, clippy `-D warnings`   | All clean                                                             |
| `pnpm check`: contracts build and check, web, deployer, API, `cargo check` | All 0 errors                                                          |
| Contracts                                                                  | 20 files, **456 passed**                                              |
| API (`vitest run`, MariaDB)                                                | 60 files passed, 10 skipped; **1,432 passed, 54 skipped** (opt-in)    |
| Web                                                                        | 32 files, **679 passed** (with 4 workers; see below)                  |
| Deployer                                                                   | 3 files, **51 passed**                                                |
| Agent `cargo test`                                                         | **634 passed, 0 failed, 30 ignored** (the SFTP ones, run below)       |
| `test:e2e` (API end to end, Edge; includes `disk-vmdk.e2e.test.ts`)        | 8 files passed, 1 skipped; **116 passed, 2 skipped**                  |
| `test:browser` (web, Edge)                                                 | 5 files, **35 passed**                                                |
| `test:sftp` (agent against OpenSSH)                                        | **152 passed** (31 + 100 + 21)                                        |
| `test:deploy`                                                              | 46 passed, 1 skipped (needs root) as user; 3 passed as root           |
| `test:compose` (production images under Compose)                           | **48 passed, 0 failed**                                               |
| `pnpm -r build`; agent release build (separate target directory)           | Succeeded; the owner's running agent executable was not touched       |
| WebAssembly `--check` (Deflate, NTFS)                                      | Both reproducible (Deflate `cf3be268…c4d303`, NTFS `0e784715…b04080`) |
| VMDK browser test in Edge, alone (after `7f5eafc`'s change)                | **5 passed**, the virtual capacity checked on every overview          |
| Focused lifecycle suites (VMDK, NTFS, sessions, repository access)         | Pass; each new test fails on the code before its fix                  |

The API suite grew by 14 tests over M5 (1,418): 6 VMDK lifecycle (3 cases, footer and front profiles), 4 NTFS
retirement, 3 session lifecycle, 1 connection log. **Web, first run:** `pnpm test` (all workspaces at once) and
then the web suite alone with default workers both failed in UI tests on 5-second timeouts and elements not yet
rendered (43, then 30 tests, different ones each time); the web source is unchanged since M4. With `--maxWorkers=4`
it passed 679 of 679. This is recorded as an environment limitation of this workstation, not hidden: all three logs
are kept (`test-all-concurrent-failed.txt`, `test-web.txt`, `test-web-maxworkers4.txt`).

**[not run]** The full suites on Linux, and the VMDK browser test in Linux Chromium: Stage A, sections J.1 and J.2.

## 8. Integrity

All six inputs were checked against the baseline records, read only **[verified-local]**:

| Input                      | Bytes         | Size | Timestamp | SHA-256 |
| -------------------------- | ------------- | ---- | --------- | ------- |
| Xenix OVA                  | 23,498,240    | Same | Same      | Same    |
| Windows XP OVA             | 910,112,768   | Same | Same      | Same    |
| DOS 6.22 standalone VMDK   | 6,356,992     | Same | Same      | Same    |
| Windows XP standalone VMDK | 1,666,187,264 | Same | Same      | Same    |
| `fat16-mbr.img.gz`         | 140,511       | Same | —         | Same    |
| `ntfs-mbr.img.gz`          | 276,397       | Same | —         | Same    |

The four specimens against `integrity-before.json` and `xp-originals-before.json`
(`evidence/m5-claude/m51-originals-integrity.json`); the two public fixtures against `integrity-before.json`
(`m51-public-fixtures-integrity.json`). No VM was launched, imported, exported or modified.

## 9. Documentation corrections (M5-09)

| Document                       | Correction                                                                                                                                                                          |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Handbook                       | VirtualBox limitations and the known-limitations row no longer say OVA disks cannot be browsed; VHDX and non-0066 VMDKs are refused                                                 |
| Archive Explorer, runbook 0066 | Not every OVA works: only disks in 0066's profiles; the profiles were checked on the owner's OVAs and synthetic images                                                              |
| ADR 0066                       | Cancellation stated as the code does it; 497,242 B is a fixture measurement under the 512 KiB guardrail, not a bound; amendment with provenance, evidence strength and what is open |
| M5 report                      | Marked **[corrected M5.1]** in place: 23/23 reopens and 17/17 hashes; `502` cause not established; warm means same open session; sampling limits; Edge only                         |
| Testing                        | The same, plus the new variables, the preflight, the correlation output and the optional OVA guest hash                                                                             |
| Runbook 0066                   | Stage A is a prerequisite; `update --expect` only as the Stage B instruction for the final candidate; M5.1 fixes and the new log line                                               |

Catalogued hashes: a version's archive SHA-256 identifies the archive registered; it does not verify the guest bytes
the decoder produces, which rest on representative files compared with QEMU and 7-Zip.

## 10. Finding disposition

| Finding | Subject                                  | Disposition                                                         | Evidence                                      |
| ------- | ---------------------------------------- | ------------------------------------------------------------------- | --------------------------------------------- |
| M5-01   | Container acceptance not passed          | **Open — Stage A**: harness ready; criteria and limits unchanged    | Section 6; runbook M5.1, section I            |
| M5-02   | VMDK cancellation ownership              | **Fixed, verified locally**                                         | `9f1d1d1`; `disk-vmdk-lifecycle.test.ts`      |
| M5-03   | NTFS worker retirement accounting        | **Fixed, verified locally**                                         | `33bbc17`; `disk-ntfs-worker.test.ts`         |
| M5-04   | Native Linux fixture-network portability | **Implemented, verified locally; native run open — Stage A**        | `f35b2f1`; runbook M5.1, sections G–H         |
| M5-05   | Connection diagnostics                   | **Implemented, verified locally**                                   | `f35b2f1`; `repository-access.test.ts`        |
| M5-06   | Report overstatements (hashes, diskless) | **Corrected**; OVA guest hashes added to the harness                | `7f5eafc`; M5 report; section 6               |
| M5-07   | Shared-opening lifecycle                 | **Fixed, verified locally**                                         | `687a5b1`; `disk-session-lifecycle.test.ts`   |
| M5-08   | Linux regression and browser acceptance  | **Prepared; Windows Edge rerun passed; Linux run open — Stage A**   | `7f5eafc`; section 7; runbook M5.1, section J |
| M5-09   | Documentation accuracy                   | **Corrected**                                                       | Section 9                                     |
| Hygiene | Declined test file in the checkout       | **Closed** (owner removed it; preservation limitation in section 2) | Section 2                                     |
| Gate    | Robustness on malformed input (declined) | **Open**, not attempted                                             | —                                             |

## 11. Image

The production API image is built from the final candidate (this report's commit) through `git archive`, so nothing
untracked enters it: the `verify` target, then `runtime` with `EMUCAT_COMMIT` and `EMUCAT_BUILD_TIME`. Its full SHA,
image ID, OCI revision label and `verify` result are in the completion report (a commit cannot name its own SHA). It is
a local image on Docker Desktop: it is not Stage A evidence, which builds its own image from the same commit
(runbook M5.1, section F).

## 12. Readiness

| Item                    | Decision    | Condition                                                            |
| ----------------------- | ----------- | -------------------------------------------------------------------- |
| M5.1 implementation     | **GO**      | —                                                                    |
| Local validation        | **GO**      | Section 7; web suite needed 4 workers on this workstation            |
| Native Linux acceptance | **NOT RUN** | Stage A by the owner, on the exact candidate                         |
| Active MARS update      | **NO-GO**   | Until Stage A passes; then runbook 0066 Stage B for that candidate   |
| MOON                    | **NO-GO**   | Until MARS is accepted and CI is green on the pull request to `main` |
