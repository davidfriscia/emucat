# EmuCat — M5: VMDK disk image support — report

> **Corrected by M5.1.** An independent review of M5 found statements in this report stronger than the evidence. They
> are corrected in place below, each marked **[corrected M5.1]**; the original runs, numbers and decisions are kept.
> What changed and why: [M5.1 report](emucat-m5-1-lifecycle-linux-acceptance-report.md), section 9.

Markers used throughout:

| Marker                     | Meaning                                                                                              |
| -------------------------- | ---------------------------------------------------------------------------------------------------- |
| **[verified-synthetic]**   | Observed in this session with synthetic data                                                         |
| **[verified-real]**        | Observed with the project owner's real VM images, which were only read                               |
| **[verified-path]**        | Observed through the complete API, SFTP and repository path (and, where said, a real browser)        |
| **[verified-container]**   | Observed in the production images, built locally                                                     |
| **[copilot-retained]**     | Evidence produced by the earlier GitHub Copilot session, kept as it was and not re-run unless stated |
| **[assessment]**           | From the feasibility assessment (`emucat-assessments/vmdk-support`), not repeated                    |
| **[source]**               | Concluded from reading the code                                                                      |
| **[not run]**              | Asked for and not done in this session, with the reason                                              |
| **[not verified on MARS]** | Nothing in this report ran on MARS or MOON                                                           |

Measurements are from the development workstation (Intel i7-13650HX, 20 logical cores, 16 GB, Windows 11, Node
22.22.3, MariaDB and the production image in Docker Desktop), never from MARS or MOON. Performance on MARS is not
claimed.

## 1. Executive summary

- **The server reads VMDK disk images in place** ([decision 0066](../decisions/0066-vmdk-disk-image-support.md)):
  Stream Optimized (footer- or front-indexed, as in VirtualBox and VMware OVA exports) and Monolithic Sparse, each with
  one embedded extent whose name must be the archive member's. Every other variant is refused with its own reason.
  There is no new dependency, WebAssembly or executable; no agent, protocol, schema, migration or setting changes.
- **Implementation taken over, not restarted.** The GitHub Copilot session's implementation was committed byte for
  byte as recovered (`1766fd9`), then reviewed and fixed.
- **Real images read as the references read them.** The Xenix 386 and Windows XP SP3 OVAs, and the DOS 6.22 and
  Windows XP standalone VMDKs, browse through the managed API and SFTP with the same entries and file hashes as QEMU
  and 7-Zip **[verified-real, verified-path]**. Repository reads are within every target (section 6).
- **The XP decoder memory regression is fixed.** One XP browse's tracked decoder peak fell from 562,773 B
  **[copilot-retained]** to 497,242 B, under the assessment's 512 KiB guardrail **[verified-real]**. **[corrected
  M5.1]** This is the tracked decoder memory of that fixture's browse, not a bound for every image.
- **The container acceptance found three defects older than M5**, all in code shared by every disk format, and all
  fixed with regression tests that fail on the previous code:
  - the NTFS worker could serve a cancelled call's answer to the next call, and crash the API when it stopped;
  - opening an NTFS volume with every worker in use could close an idle disk without a worker and refuse
    `503 disk_busy`;
  - a disk's shared opening failed for everyone when the first request waiting for it was given up on (`408`, `502`).
- **Browser acceptance passed** in headless Microsoft Edge: 5 of 5 **[verified-path]**.
- **The 15-minute production-container acceptance did not pass in full.** At the unchanged 1 GiB limit: peak 335
  MiB, no OOM or restart, 0 of 3,286 readiness probes failed, no write seen by the samples, 23 of 23 disks reopened
  and 17 of 17 configured guest-file hashes matched **[corrected M5.1]** (six disks, both real OVAs among them, were
  reopen-only). Two assertions are not met: 15 requests (of about 43,300) failed `502 repository_unreachable` on SSH
  connects that the test repository did not record as slow (the run was in Docker Desktop; **[corrected M5.1]** the
  cause was not established); and served-to-refused is 3.85 to 1, below the harness's 4 **[verified-container]**.
  Neither was masked.
- **Full regression matrix green** (section 8.3); the four originals are unchanged.
- **Nothing was deployed. `main` is unchanged.** Readiness (section 13): implementation **GO**; MARS **CONDITIONAL
  GO**; MOON **NO-GO** until MARS acceptance passes.

## 2. Repository state

- Start: `develop` at `311ca47`, level with `origin/develop`; `main` and `origin/main` at `857721e` (M4). The M5 code
  was uncommitted in the working tree, as the Copilot session left it.
- M5 commits on `develop`:

| Commit    | What                                                                                                 |
| --------- | ---------------------------------------------------------------------------------------------------- |
| `1766fd9` | The Copilot implementation as recovered (decoder, recognition, member name, policy, tests)           |
| `ff170ef` | Takeover fixes: decoder memory, reservations, lint; archive matrix; real-fixture tests; harness      |
| `164abad` | NTFS worker: a call cancelled while queued is never sent; browser acceptance; large harness fixtures |
| `4d60323` | NTFS workers: an idle NTFS disk is closed for another volume, and its worker freed at once           |
| `6f2e99d` | Shared disk opening outlives the cancellation of the request that started it                         |
| `1e26859` | Test only: repository handshake and harness stall diagnostics in the container stress                |
| next      | Docs: ADR 0066, runbook 0066, Archive Explorer, testing, handbook, architecture; this report         |

- The Copilot session's robustness test file (`apps/api/test/disk-vmdk-fuzz.test.ts`) was declined by its provider.
  As instructed, it is preserved untracked, was **not run, not extended and not committed**, and every type-check and
  test run in this report excludes it. **[corrected M5.1]** The owner has since removed it from the checkout; its
  preservation is recorded in the M5.1 report, section 2.

## 3. Design (summary of decision 0066)

- **Profiles.** Footer-indexed and front-indexed Stream Optimized (zlib grains with markers) and Monolithic Sparse
  (uncompressed grains, redundant tables checked where read).
- **Bound to the member.** The embedded descriptor must name exactly one `SPARSE` extent with the member's own base
  name and the header's capacity, no parent and only known fields. A VMDK cannot point outside its member.
- **Refused, each with its reason:** external descriptors and extents, multi-extent, `monolithicFlat`, split,
  snapshots, differencing and linked clones, encryption, raw device mappings, `COWD`, unknown flags or compression.
  Out of scope: guest modification, conversion, whole-image extraction, persistent indexes, browser-side decoding.
- **Reading.** Header, descriptor, directory, the grain tables a read needs and the grains it touches, nothing more.
  Every buffer is reserved in the disk metadata budget before it is read. A grain inflates into one output chunk a
  byte larger than the grain; at most four decoded grains (256 KiB) are cached per disk; decodes go through
  `DecodeSlots(2, 8)`.
- **Every access path:** OVA (TAR member), ZIP Stored, ZIP64 Stored, small Deflated in memory, large Deflated through
  the legacy index (0063), M4 seekable entries (0065).

## 4. Takeover review and fixes

| Finding                                                                                       | Fix                                                                                                  | Evidence                     |
| --------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ---------------------------- |
| XP decoder memory: grains inflated into Node's default 16 KiB chunks plus a concatenated copy | One output chunk of grain + 1 bytes (`chunkSize`, `maxOutputLength`); an over-long stream is refused | 562,773 → 497,242 B peak     |
| Reservations counted chunks and a copy that no longer exist                                   | Output chunk for the job and cache; 64 KiB for zlib's state during the inflate                       | Unit tests                   |
| Lint error (`no-control-regex`) in the descriptor check                                       | Same characters refused, without a control-character regular expression                              | ESLint clean                 |
| Archive matrix incomplete                                                                     | `disk-vmdk-archives.test.ts`: every profile through every access path, equal to the same RAW disk    | 3/3 **[verified-synthetic]** |
| No managed-route test of the real images                                                      | `disk-vmdk-real.test.ts` (opt-in): the four real images against QEMU and 7-Zip references            | 2/2 **[verified-real]**      |

Inflating with one chunk was measured about 2–3 times faster and with 3–5 times less transient memory per grain.
No validation was weakened, no reservation is released early and no global limit changed.

## 5. Defects found by the container acceptance (older than M5)

All three are in code shared by every disk format since decision 0062; M5's VMDK and NTFS load made them visible.

| #   | Defect                                                                                                                                                                                                                        | Fix                                                                                                                                                                          | Test (fails before, passes after)                                                               |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| D1  | NTFS call cancelled while queued was still sent. `raceAbort` returned at once without observing it: the worker stopping later rejected it unhandled (**API exit 1**), and its answer could resolve the next call (wrong data) | A call with an aborted signal is refused before it is sent; a result is taken only by the call with its id; every call's promise is observed (`ntfs.ts`)                     | `disk-ntfs-worker.test.ts`: wrong data ("A file shorter than its size") and unhandled rejection |
| D2  | With every NTFS worker in use, opening another volume closed the least recently used idle disk even when it held no worker (FAT, VMDK), then refused `503 disk_busy`; an NTFS disk freed its worker only after the refusal    | Close the least recently used idle disk that holds a live worker; close its filesystems synchronously so the worker is free at once (`session.ts`)                           | `disk-ntfs-worker.test.ts`: `503 disk_busy`                                                     |
| D3  | Requests for a disk being opened share the opening, which ran under the first request's signal; that request's cancellation failed all of them (`408 request_cancelled`, or `502 repository_unreachable` mid-SSH-connect)     | The opening has its own controller; each request waits on its own signal; the opening is aborted only when every waiter has left; a disk opened after that is closed at once | `disk-explorer.test.ts`: `408` for the second request                                           |

## 6. Real images (managed API, SFTP)

`disk-vmdk-real.test.ts` and the opt-in real-image part of `disk-vmdk.test.ts` register each image as a version and
browse it through the API over the SFTP test server **[verified-real, verified-path]**:

- Xenix 386 OVA (`Xenix 386-disk001.vmdk`, footer-indexed): the FAT boot partition, `IO.SYS` hash as 7-Zip reads it.
- Windows XP SP3 OVA (`Windows XP ITA SP3 (x86)-disk001.vmdk`, footer-indexed): NTFS, `ntldr` hash as 7-Zip reads it.
- DOS 6.22 and Windows XP standalone VMDKs (Monolithic Sparse) in virtual ZIP64 archives: the same root and `DOS`
  entries (123) and file hashes as QEMU `convert` read by 7-Zip. The references were made in temporary files only;
  they are not the exploration path.

Repository reads, against the assessment's targets **[verified-real]**:

| Image | Initialization (magic + decoder) | Target     | Browse (cold)         | Target      | Warm |
| ----- | -------------------------------- | ---------- | --------------------- | ----------- | ---- |
| Xenix | 93,184 B, 4 READs                | 128 KiB, 6 | 291,328 B, 16 READs   | 384 KiB, 22 | 0 B  |
| XP    | 132,608 B, 7 READs               | 160 KiB, 9 | 1,313,792 B, 64 READs | 1.5 MiB, 76 | 0 B  |

Ten runs each gave the same byte and READ counts. Through the managed routes (summary, listing, details, preview,
download) the warm pass read 0 B for all four images. **[corrected M5.1]** "Warm" means a second pass over the same
items while the disk session that read them is still open: it is served from that session's caches. A disk reopened
after its session closed (idle time, eviction) reads its structures from the repository again.

## 7. Browser acceptance

`apps/api/e2e/disk-vmdk.e2e.test.ts` (new) in headless Microsoft Edge: a VirtualBox version whose OVA holds a
footer-indexed VMDK, and an 86Box version with a Stored Monolithic Sparse and a Deflated front-indexed VMDK.
**5 passed of 5** **[verified-path]**: overview facts (_Variant_, _Index layout_, _Internal compression_, _Extents_);
browse, preview, information and download; switching disks; close and reopen; cleanup. The first run failed on a test
defect (an ambiguous tree item with two disks expanded), fixed in the test.

## 8. Validation

### 8.1 Linux production-container stress

`apps/api/test/disk-container-stress.test.ts` (M4's harness, extended for M5) runs the production API image hardened
as `deploy/compose.yaml` runs it: read-only root, `init`, `no-new-privileges`, every capability dropped, UID/GID
1000:1000, 512 PIDs and **1 GiB of memory** (`memory.max` 1,073,741,824, unchanged). For M5 it adds VMDK disks of
every profile and access path, two large VMDKs that really exceed the in-memory limit, and the owner's two real OVAs,
read from where they lie (`EMUCAT_CONTAINER_REAL_OVA`). It runs a **15-minute sustained phase**
(`EMUCAT_CONTAINER_STRESS_MINUTES=15`), then a second phase, each followed by an idle wait past the session idle
time, then a sequential pass that opens all 23 disks again and checks a guest file's SHA-256 on each. **[corrected
M5.1]** On each disk that has a configured guest file: 17 of the 23; the other six, both real OVAs among them, were
only reopened.

Image: `emucat-api:m5-rc4`, built from `6f2e99d` through `git archive` (id `sha256:2a0c7d33…`, OCI revision label
`6f2e99d4df64…`). Its `verify` stage passed 456/456 and 241/241 tests. Runs and evidence, in
`emucat-assessments/vmdk-support/evidence/m5-claude/` **[verified-container]**:

| Run                    | Image (commit)                    | Result                                                                                                 |
| ---------------------- | --------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `rc1-crash`            | `ff170ef`                         | **API exited (code 1)** after minutes: D1's unhandled rejection; stack trace in the logs               |
| `rc2-wrong-member`     | `164abad`                         | Invalid: a wrong real-OVA member name in the harness's settings (`Xenix 386-disk001.vmdk` has a space) |
| `rc2-disk-busy`        | `164abad`                         | Final pass refused `503 disk_busy` (D2)                                                                |
| `rc3-sync-reads`       | `4d60323`                         | 32 unexpected (`408` and `502`); the harness read the real OVAs synchronously                          |
| `rc3-async-reads`      | `4d60323`                         | 28 unexpected: 19 × `408 request_cancelled`, 9 × `502 repository_unreachable` (D3)                     |
| `rc4-502`              | `6f2e99d`                         | 14 unexpected, all `502 repository_unreachable`; no `408`                                              |
| `rc4-diag` (reference) | `6f2e99d` + `1e26859` (test only) | 15 unexpected, all `502 repository_unreachable`; with repository and harness diagnostics               |

Result of the reference run: **the test did not pass**. Two of its assertions are not met. Everything else holds:

| Measure                            | Value (`rc4-diag`)                                                                                                                |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Container memory (cgroup)          | 68 MiB at start, **335 MiB peak** (`memory.peak`), 233 MiB at the end; limit 1,024 MiB                                            |
| After each idle wait               | 256 MiB, 273 MiB; repository connections and handles 0 and 0 each time                                                            |
| Process                            | RSS 116 → 380 peak → 286 MiB; V8 heap peak 47 MiB; external peak 179 MiB; threads 11 → 16 → 11                                    |
| OOM, restarts                      | `oom 0`, `oom_kill 0`; `OOMKilled` false; 0 restarts; running throughout                                                          |
| Event-loop delay (API, per second) | median of the per-second p99s 11.0 ms; their p99 12.8 ms; largest single delay 83.5 ms                                            |
| Readiness (every 250 ms, 1,122 s)  | **3,286 probes, 0 failed**; p50 5.2 ms, p99 17.0 ms, max 51.4 ms                                                                  |
| Requests                           | **33,160 served**, 8,613 refused as busy (`503 *_busy`), 2 "needs preparation", 1,525 abandoned by the client, **15 unexpected**  |
| Opened as expected                 | Every disk through its own source every time (no silent fallback); 0 seek indexes rejected; 0 fatal                               |
| Every kind listed and previewed    | Yes, including `vmdk-real` (54 listings) and `vmdk-ntfs` (34)                                                                     |
| Final pass                         | All 23 disks opened at the first attempt; 17 of 17 configured guest-file SHA-256 as expected (6 reopen-only) **[corrected M5.1]** |

**Not met (1): 15 × `502 repository_unreachable`** (14 in `rc4-502`). Each request waited about 15 s, the SSH
connect timeout (`REPOSITORY_SSH_CONNECT_TIMEOUT_SECONDS`), spread over the whole run and over every disk kind, not
only VMDK. The evidence pointed to the test environment **[corrected M5.1: this was an attribution, not an
established cause; the observations below are kept, the conclusion is withdrawn]**:

- The repository in this harness is the in-process SFTP test server, on the Windows host at `127.0.0.1`, reached from
  the container through Docker Desktop's host gateway (`host.docker.internal`).
- The test server accepted 8,820 TCP connections. **None** took more than 2 s to become ready, and none stayed open
  more than 2 s without becoming ready (87 closed within 2 s before becoming ready, consistent with the 1,525 requests
  abandoned by the client, some while connecting). A connect that
  timed out after 15 s would have shown here as a connection open for 15 s: none did, so those 15 connects never
  reached the server.
- The harness's own event loop, which also serves the repository, never stalled for more than 1 s.
- The API's event loop never stalled for more than 83.5 ms, and readiness never failed.

This is about 0.17 % of connects. The observations are consistent with a loss between the container and the Windows
host, but the API side did not record how far those attempts got, so that was not shown **[corrected M5.1]**; M5.1
added that diagnostic. It was **not** reproduced with a
repository on a real network (MARS's NAS), and the assertion was not changed. The API's answer to a connect timeout
(`502`, the next request connects again) is M3 behaviour and unchanged.

**Not met (2): "mostly served"**: 33,160 served against 8,613 refused is 3.85 to 1; the harness asks for more than 4.
All refusals are `503` from the limits working (3,001 `disk_busy` on VMDK disk summaries alone, 604 of them on the real OVAs, with 23 disks sharing the
session and NTFS worker limits). M5's VMDK disks raised the share of refusals. The limits were not raised and the
threshold not lowered; the assertion stands as not met.

### 8.2 Diskless

Measured in the reference container run **[verified-container]** (**[corrected M5.1]** sampling every second cannot
show a file written and removed between samples; `docker diff` shows only what remains at its end): nothing appeared
in `/tmp` (sampled every second);
media and notes stayed empty; the staging area held only the two empty directories the API creates at startup; the
repository directory was byte-for-byte unchanged; `docker diff` showed only Docker's own mount points and the probe.
The VMDK reader writes nothing: grains are decoded into budgeted memory **[source, verified-container]**.

### 8.3 Regression matrix

Run on Windows at `1e26859` plus the uncommitted documentation, after every code change. Every count is one run;
runs are not summed. `apps/api/test/disk-vmdk-fuzz.test.ts` was excluded everywhere (ESLint and Prettier ignore it,
the API type-check uses a configuration without it, Vitest `--exclude`). Logs in `evidence/m5-claude/matrix/`.

| Target                                                              | Result                                                             |
| ------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Lint: ESLint, Prettier, `cargo fmt --check`, clippy `-D warnings`   | All clean                                                          |
| Check: contracts build and check, web, deployer, API, `cargo check` | All 0 errors                                                       |
| Contracts                                                           | 20 files, **456 passed**                                           |
| API (`vitest run`, MariaDB)                                         | 58 files passed, 10 skipped; **1,418 passed, 54 skipped** (opt-in) |
| Web                                                                 | 32 files, **679 passed**                                           |
| Deployer                                                            | 3 files, **51 passed**                                             |
| Agent `cargo test`                                                  | **634 passed, 0 failed, 30 ignored** (the SFTP ones, run below)    |
| `test:e2e` (API end to end, separate database)                      | 8 files passed, 1 skipped; **116 passed, 2 skipped**               |
| `test:browser` (web, real browser)                                  | 5 files, **35 passed**                                             |
| `test:sftp` (agent against OpenSSH)                                 | **152 passed** (31 + 100 + 21)                                     |
| `test:deploy`                                                       | 46 passed, 1 skipped (needs root) as user; 3 passed as root        |
| `test:compose` (production images under Compose)                    | **48 passed, 0 failed**                                            |
| `pnpm -r build`; agent release build (separate target directory)    | Succeeded; the owner's running agent executable was not touched    |
| WebAssembly `--check` (NTFS `0e784715…`, Deflate `cf3be268…`)       | Both reproducible from their sources                               |
| VMDK browser e2e in Edge (section 7)                                | **5 passed**                                                       |
| Disk suites after the last product fix                              | 10 files passed, 6 skipped; 114 passed, 46 skipped                 |

**[not run]** The complete API suite inside a Linux container: the image's `verify` stage (456 and 241 tests) is the
Linux evidence; CI runs the rest on the pull request to `main`.

**[copilot-retained]** `evidence/m5-windows-tests.txt` holds the Copilot session's own test output (XP tracked peak
562,773 B, Xenix 371,836 B); it was not re-run as such and is superseded by the runs above.

### 8.4 Fixture integrity

The four originals were only read, and checked against the assessment's records at the start of the takeover and at
the end (`originals-integrity-takeover-start.json`, `originals-integrity-final.json`) **[verified-real]**:

| Original                   | Bytes         | Size | Timestamp | SHA-256 |
| -------------------------- | ------------- | ---- | --------- | ------- |
| Xenix OVA                  | 23,498,240    | Same | Same      | Same    |
| Windows XP OVA             | 910,112,768   | Same | Same      | Same    |
| DOS 6.22 standalone VMDK   | 6,356,992     | Same | Same      | Same    |
| Windows XP standalone VMDK | 1,666,187,264 | Same | Same      | Same    |

No VM was launched, modified, imported or exported; no master was overwritten; nothing private was committed.

## 9. Documentation

- [Decision 0066](../decisions/0066-vmdk-disk-image-support.md) (new) and the decisions index.
- [Runbook 0066](../runbook-0066-mars.md) (new): MARS deployment, acceptance V1–V9, rollback; MOON prerequisites
  separately.
- [Archive Explorer](../archive-explorer.md), [testing](../testing.md), [handbook](../emucat-project-handbook.md),
  [architecture](../architecture.md): VMDK support, refusals, tests and the container harness options.

## 10. Runbook

[Runbook 0066](../runbook-0066-mars.md): one stage, application only, `emucatctl update --expect <commit>`. The
Deflate module is unchanged (`cf3be268…c4d303`, checked in the image) and `/app/dist/disk/formats/vmdk.js` is present.
Rollback is `emucatctl rollback-app --to <previous>`: nothing is persisted and no migration runs.

## 11. Cleanup

Removed (created by this session for M5 validation): the images `emucat-api:m5-rc`, `m5-rc2`, `m5-rc3`,
`m5-verify` to `m5-verify4`; the build contexts; the QEMU reference extract of the DOS disk; the separate agent build
directory; the MariaDB container `emucat-m5-validation-db`. The test suites remove their own containers.

Kept: `emucat-api:m5-rc4` (the image the reference run used, for a rerun), all evidence, and everything not created
by M5 validation, including `emucat-api:m5-local` (older than this session), `emucat-mariadb-1`, the assessment's
containers and the owner's VMs.

## 12. Risks and residuals

| Risk                                                                   | Treatment                                                                                                                                                                                                                               |
| ---------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The declined robustness gate (malformed-input exploration) is not done | Not run, extended or committed; its gate stays open. The decoder's bounds checks are covered by the unit tests only                                                                                                                     |
| Verification is selective: a VMDK has no whole-image checksum          | Said in the overview; guest-file downloads say they are not verified                                                                                                                                                                    |
| VMDK variants outside the three profiles                               | Refused with their reason; adding one needs its own decision                                                                                                                                                                            |
| Performance and memory on MARS                                         | Not measured: runbook V8 records memory                                                                                                                                                                                                 |
| CI has not run on M5's commits                                         | It runs on the pull request to `main`; required green before MOON                                                                                                                                                                       |
| D1–D3 are also in the server MARS runs now (M4)                        | Fixed by this release; no workaround needed on M4 beyond retrying a failed request                                                                                                                                                      |
| Container acceptance not fully passed (section 8.1)                    | 15 × `502` observed in Docker Desktop, cause not established **[corrected M5.1]**, not reproduced on a real network; ratio 3.85 < 4. MARS V7 and V8 check errors and memory; a rerun with the repository on a Linux host would close it |
| More `disk_busy` refusals under heavy mixed load with many VMDK disks  | The limits are unchanged and working; a person sees "busy, try again"                                                                                                                                                                   |

## 13. Readiness

| Item                                           | Decision                   | Condition                                                                                                                                                                                                                                                                                   |
| ---------------------------------------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| M5 implementation on `develop`                 | **GO**                     | —                                                                                                                                                                                                                                                                                           |
| Real-image correctness and repository reads    | **GO**                     | Section 6                                                                                                                                                                                                                                                                                   |
| Linux production-container resource validation | **CONDITIONAL GO**         | Memory, OOM, restarts, readiness, release, diskless and final pass met at 1 GiB (8.1). **Not passed**: 15 × `502` observed in Docker Desktop (cause not established **[corrected M5.1]**), and the served-to-refused ratio 3.85 (wants > 4). Confirmed on MARS by V7 (no error line) and V8 |
| Browser acceptance                             | **GO** (Windows Edge only) | Section 7; Linux Chromium acceptance open **[corrected M5.1]**                                                                                                                                                                                                                              |
| MARS                                           | **CONDITIONAL GO**         | Runbook 0066 sections 2–5 and V1–V9 pass on MARS                                                                                                                                                                                                                                            |
| MOON promotion                                 | **NO-GO**                  | Until MARS is accepted and CI is green on the pull request to `main`                                                                                                                                                                                                                        |
| Unconditional production readiness             | **Not declared**           | MARS acceptance pending; container acceptance not fully passed; the declined robustness gate open                                                                                                                                                                                           |
