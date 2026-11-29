# EmuCat — M4: Seekable archive packaging and Disk Explorer UI polish — report

Markers used throughout:

| Marker                     | Meaning                                                                                       |
| -------------------------- | --------------------------------------------------------------------------------------------- |
| **[verified-synthetic]**   | Observed in this session with synthetic data                                                  |
| **[verified-real]**        | Observed with the project owner's real VM directories or archives, which were only read       |
| **[verified-path]**        | Observed through the complete API, SFTP and repository path (and, where said, a real browser) |
| **[verified-container]**   | Observed in the production images, built locally                                              |
| **[source]**               | Concluded from reading the code                                                               |
| **[not run]**              | Asked for and not done in this session, with the reason                                       |
| **[not verified on MARS]** | Nothing in this report ran on MARS or MOON                                                    |

Measurements are from the development workstation (Intel i7-13650HX, 20 logical cores, 16 GB, Windows 11, Node
22.22.3, Rust 1.99, MariaDB in Docker Desktop), never from MARS or MOON. Performance on MARS is not claimed.

## 1. Executive summary

- **Agents now write large Deflate entries seekable** ([decision 0065](../decisions/0065-seekable-archive-packaging.md)).
  Every Deflate entry of at least one interval (4 MiB, larger only beyond 64 GiB) gets a full flush at each interval:
  byte-aligned restart points with no dictionary. The agent records them in an **Embedded Seek Index** (ESI v1, extra
  field `0x4345`) in the central directory only. There is no new compression method, sidecar, extra entry, manifest
  change or migration. The archive is still a plain ZIP: Python `zipfile` and 7-Zip read every real M4 archive, and the
  M3 agent restores them **[verified-real]**.
- **The server reads such images directly.** No preparation is needed. Each segment it reads is checked on decode:
  exact length, every input byte consumed, and a bound on output. A bad index is dropped once and for all, and the image
  falls back to the legacy path. On the owner's real archives, `104mb-dos622ita` and both NT 4.0 disks reached their
  partitions in 44–65 ms, reading 1.5–2.4 MB. The same images in archives of the previous agent needed a preparation
  of 0.25–1.3 s that reads 8.7–197 MB, and a manual **Prepare** for the NT 4.0 disks **[verified-real, verified-path]**.
- **Integrity is stated accurately.** A seekable image says "Each segment read decoded completely…" (`segments`),
  never that the whole image matched its CRC-32.
- **The Disk overview's partition table has no scrollbars.** The root cause was the hidden tooltip of the **Browse**
  button: it is laid out even while invisible and overflowed the table's scroll box. It now opens above and to the
  start, and does not leave the box. A second defect, the overview running over the status bar at small heights, is
  also fixed. Four real-browser tests cover 5 viewports, 2 themes and 5 images **[verified-path]**.
- **Archive cost:** −0.042 % to +0.012 % in size, and packaging time unchanged or faster. Manifests are byte for byte
  identical to the previous agent's, and so are the header fields apart from the index **[verified-real]**.
- **Validation completed after a Docker interruption.** Once Docker Desktop was restarted, the SFTP suites and the
  combined load in the production API container ran (§8.1–8.5).
  - The SFTP suite: 152 passed, plus 6 new server-side SFTP tests of seekable reads.
  - The container at its 1 GiB limit: peak 314 MiB, no OOM, no restart, event-loop p99 13 ms, 572 requests served,
    48 refused as busy, 0 failed, nothing written to disk.
  - No production defect was found.
- **Nothing was deployed. `main` is unchanged.** Readiness (§13): implementation, SFTP, container resources and the
  agent artifact **GO**; MARS stage 1 and stage 2 **CONDITIONAL GO**; MOON **NO-GO** until MARS acceptance passes.

## 2. Repository state

- Start: `develop` at `4a67758` (M3 report), level with `origin/develop`; `main` at `79981c5`. The latest decision was
  0064, so this milestone's is **0065**.
- M4 commits on `develop`:

| Commit    | What                                                                                      |
| --------- | ----------------------------------------------------------------------------------------- |
| `d8d0b50` | Agent: seekable Deflate packaging with ESI, own streaming ZIP writer, clones keep the ESI |
| `51e6d41` | API: ESI validation, seekable source, fallback, integrity, contracts                      |
| `24743d4` | Web: partition table without scrollbars; seekable access facts; layout browser tests      |
| `b047f49` | Agent: header fields as zip 7.3 wrote them; real, restore and ZIP64 seekable tests        |
| `e5c51f1` | API tests: `deflate-esi` in the image `verify` stage; real archives and stress            |
| `e39ff91` | Web test: why an ESI is not used                                                          |
| `6a4f91f` | Docs: ADR 0065, runbook, agent, Archive Explorer and testing notes                        |
| `cb6ddea` | Docs: this report                                                                         |
| next      | Tests and docs: seekable reads over SFTP, production-container stress, validation results |

## 3. Design (summary of decision 0065)

| Item           | Choice                                                                                                                                                                                                                        |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Restart points | `Z_FULL_FLUSH` after every 4 MiB of input, deferred so there is no trailing empty segment; count = ⌈size/interval⌉ − 1                                                                                                        |
| Eligibility    | Deflate entries of at least one interval; Stored entries, small entries and the manifest are unchanged                                                                                                                        |
| ESI v1         | `"ESI" 01`, flags (bit 0 required), interval log2 (16–30), count, compressed size, CRC-32, LEB128 deltas, CRC-32 of the record                                                                                                |
| Capacity       | Payload at most 65,503 bytes beside one ZIP64 record. Above 64 GiB the interval doubles (up to 2³⁰), so any entry's index fits                                                                                                |
| ZIP64          | Exactly one record per header that needs one (zip 7.3 wrote two for large entries)                                                                                                                                            |
| Server         | Valid ESI → `zip-deflated-seekable`; unsupported or invalid → legacy path, with the reason shown; a segment failing at run time → index rejected (bounded list of 256), session closed, reopened once through the legacy path |
| Clones         | Server clones and agent clones copy raw bytes and keep a valid ESI; an agent clone drops an ESI that does not validate                                                                                                        |
| Mixed fleet    | Earlier servers and agents ignore the extra field; M4 servers read every earlier archive                                                                                                                                      |

## 4. Header compatibility (fixed during M4)

Comparing M4 archives field by field with archives the previous agent (zip 7.3) wrote from the same VMs showed two
differences. "Version made by" was `0x032d` instead of the version needed, with host 0. The UTF-8 flag was always set,
where zip 7.3 set it only for non-ASCII names. Both are fixed (`b047f49`), and a unit test pins them. After the fix,
for all four VMs, the names, methods, sizes, CRC-32s, external attributes, host, versions and flags of every entry, and
the manifest bytes, are identical. Only packaging timestamps differ **[verified-real]**.

## 5. Real VM packaging (release build)

The four VMs were fingerprinted (size, modification time, SHA-256 of every file) before and after. They were unchanged:
25 files, 2,804,033,630 bytes, checked again at the end of the session **[verified-real]**.

| VM                    | Archive bytes (M4) | Previous agent | Δ size   | Build (M4 / previous) |
| --------------------- | ------------------ | -------------- | -------- | --------------------- |
| `486-dos622ita`       | 270,553,994        | 270,667,536    | −0.042 % | 2.59 s / 3.59 s       |
| `3ds_v02`             | 32,038,694         | 32,040,380     | −0.005 % | 2.10 s / 2.14 s       |
| `w98se_vs97`          | 822,756,597        | 822,661,816    | +0.012 % | 5.98 s / 6.24 s       |
| `nt40-3dsmaxr2-maya1` | 287,945,839        | 287,949,475    | −0.001 % | 8.86 s / 8.97 s       |

| Seekable entry                          | Size          | Compressed  | Restart points | ESI bytes | All segments decoded alone |
| --------------------------------------- | ------------- | ----------- | -------------- | --------- | -------------------------- |
| `104mb-dos622ita`                       | 109,051,904   | 4,516,297   | 25             | 80        | 0.15 s                     |
| `Microsoft-Programers-Library-v1.3.iso` | 600,610,816   | 265,856,142 | 143            | 528       | 1.69 s                     |
| `3ds.img`                               | 263,725,056   | 30,691,398  | 62             | 172       | 0.47 s                     |
| `w98_hd0.vhd`                           | 1,153,376,256 | 822,582,813 | 274            | 1,037     | 4.33 s                     |
| `nt40.qcow2.img`                        | 237,633,536   | 95,099,192  | 56             | 198       | 0.91 s                     |
| `nt40_disk2.qcow2.img`                  | 437,387,264   | 192,844,905 | 104            | 371       | 1.37 s                     |

Every segment, decoded alone with `03 00` appended to all but the last, gave exactly its part of the file. Their
SHA-256 together matched the manifest's. No entry had more than one ZIP64 record. Small, Stored and manifest entries had
no index **[verified-real]**.

## 6. Independent readers and restore

| Check                                                               | Result                                                                      |
| ------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Python `zipfile`, every member read and hashed against the manifest | 4/4 archives OK                                                             |
| `7z t`, and `7z x` of every file hashed against the manifest        | 4/4 archives OK                                                             |
| Restore with the **previous agent** (`4a67758`, release)            | 4/4 archives restored and verified (CRC-32 and SHA-256), 12.3 s             |
| Restore with the M4 agent                                           | 4/4 restored and verified, 32.6 s                                           |
| 4 GiB seekable entry                                                | One ZIP64 record, ESI (2²², 1,024 points), segments 0, 512 and 1,024 decode |
| Seekable entry placed beyond 4 GiB (4,298,688,663-byte archive)     | Offset and ESI kept; Python `zipfile` reads all 4 members; `7z t` OK        |

All rows are **[verified-real]**, except the last two, which are **[verified-synthetic]**.

## 7. Server reading (real archives, through API and SFTP)

| Image                  | M4 archive: first summary | Bytes read to open    | Previous agent's archive                                                           |
| ---------------------- | ------------------------- | --------------------- | ---------------------------------------------------------------------------------- |
| `104mb-dos622ita`      | 200 in 62 ms              | 2,410,747 (112 reads) | 409, auto-prepared: 247 ms, 8,709,919 bytes read, index 25,018 bytes, 324 ms total |
| `nt40.qcow2.img`       | 200 in 60 ms              | 1,524,072 (76)        | 409, **Prepare** needed: 902 ms, 99,356,879 bytes read, index 884,191 bytes        |
| `nt40_disk2.qcow2.img` | 200 in 44 ms              | 1,839,632 (86)        | 409, **Prepare** needed: 1,319 ms, 197,046,488 bytes read, index 1,503,849 bytes   |

Partitions, filesystems and guest root listings were identical for both **[verified-real, verified-path]**.

## 8. Validation

| Suite                                                                         | Result                                                                                                                                        |
| ----------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm -r test` (before the last test-only changes)                            | contracts 456, deployer 51, web 678, API 1,351 passed and 48 skipped (gated)                                                                  |
| Agent `cargo test` (final tree)                                               | 634 passed, 0 failed, 30 ignored (opt-in)                                                                                                     |
| `deflate-esi` + `disk-seekable`                                               | 38 passed                                                                                                                                     |
| ESI record fuzzing (20,000 mutations)                                         | 17,725 refused, 2,275 accepted, none threw                                                                                                    |
| Seekable stream fuzzing (300 mutations)                                       | 1 refused, 299 served, always the exact length                                                                                                |
| Combined stress, 3 rounds (Windows)                                           | Passed. Peak RSS growth 221 MiB, budget < 700 MiB; 3 `disk_busy`, 9 `download_busy` refusals (designed)                                       |
| Real-browser layout tests                                                     | 4 passed; whole browser suite 35 passed                                                                                                       |
| Web unit tests                                                                | 679 passed                                                                                                                                    |
| `eslint`, Prettier, `cargo fmt --check`, `clippy -D warnings`, `tsc --noEmit` | Clean                                                                                                                                         |
| `api.Dockerfile --target verify`                                              | contracts 456; API 11 files, 240 passed (now with `deflate-esi`) **[verified-container]**                                                     |
| `web.Dockerfile --target verify`                                              | 32 files, 679 passed **[verified-container]**                                                                                                 |
| Production images                                                             | API 400 MB, Node v22.22.3, heap limit 524 MiB, `memory.max` 1 GiB with `--memory=1g`, no Rust toolchain; web 93.4 MB **[verified-container]** |

**The stress assertion was corrected, not weakened.** The first version expected 6 seekable opens per run. Under
combined load the session limit legitimately refuses some summaries with `503 disk_busy`: the test is written to accept
"answers or refuses", and saw 3 such refusals. The test now asserts two things. Every seekable image that opened under
load opened through its index, never through a fallback. Each opens through its index once the load is over.

**Docker Desktop interruption.** During the first M4 session, Docker Desktop's engine stopped responding ("500
Internal Server Error" on every API call) and was not restarted from there. The images above had been built and
verified before it failed. The SFTP suite and the Linux-container stress could not run, and the report first said so.
Docker Desktop was restarted with the owner's agreement (`docker desktop restart`). Both were then run, on the final
source, with the results in sections 8.1 to 8.5. Nothing was left behind by the interrupted run: its container had
been started with `--rm`. The six stopped `seek-sftp-*` containers present belong to an earlier seekable-Deflate
assessment, not to M4, and were left alone.

### 8.1 SFTP

- **`pnpm test:sftp`** (the agent against real OpenSSH in Docker, with `--include-ignored`): 152 passed, 0 failed, in
  254 s. That is packaging 31 (including both 4 GiB ZIP64 seekable tests), restore 100 and SFTP 21
  **[verified-path]**.
- **The server's side.** `pnpm test:sftp` exercises the agent, not the server's reads. The server reads a repository
  through `SshRepositoryAccess` over a real SSH/SFTP server in the API tests (`test/sftp-server.ts`). M4 added six
  integration tests to `disk-seekable.test.ts` on that path, all using the smallest interval an index allows (64 KiB),
  so that reads cross many restart points. The suite has 10 tests, all passing **[verified-path]**:

| Scenario                                                             | Evidence                                                                                                                                                                                                                                                                                                |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Concurrent reads across restart points, never the whole entry        | 40 MiB FAT16 image, 21,099,536 bytes compressed, 639 restart points. Opened by reading 134,099 bytes (15 reads). Four downloads and a hex preview at once read 130,644 bytes (10 reads) on one connection. Every file's SHA-256 matched the reference. No read covered more than a quarter of the entry |
| NTFS through the index (the NTFS worker reads segments)              | 50 MiB NTFS image: root listing, `BIG.TXT` and `README.TXT` correct. This fixture is mostly zeros (273,639 bytes compressed), so its scattered metadata touches most segments: 277,633 bytes in 25 reads, recorded and not bounded                                                                      |
| Connection lost during a segment read                                | The repository connection was dropped while the read was held. The request reconnected and answered 200 with the right bytes, and a retry also answered 200. The index was kept (`seekable`, not rejected)                                                                                              |
| Cancellation during a segment read                                   | The client closed the request while a read was held. Every SFTP handle and connection was released; the next read answered 200 with the right bytes; the index was kept                                                                                                                                 |
| Archive replaced in the repository                                   | `409 archive_changed`: the old index is never served for a new archive                                                                                                                                                                                                                                  |
| Nothing written                                                      | The temporary directory, storage and repository are unchanged after open, listings and five downloads                                                                                                                                                                                                   |
| Invalid ESI fallback, rejection, server clone (from M4's first part) | As before: unsupported → legacy with the reason; segments not matching → rejected once and never used again; a server clone keeps the ESI byte for byte                                                                                                                                                 |

Network shaping (netem) was not added. The existing hold, drop and delay controls of the SFTP test server cover the
failure paths without timing guesses.

### 8.2 Linux production-container stress

`apps/api/test/disk-container-stress.test.ts` (new, opt-in) runs the production API image. The image,
`emucat-api:m4-final`, was built from the final source with `api.Dockerfile --target runtime`. The container is
hardened as `deploy/compose.yaml` runs it:

- read-only root, `init`, `no-new-privileges`, every capability dropped;
- UID/GID 1000:1000 plus the socket group, `/tmp` a 64 MiB tmpfs, 512 PIDs;
- **1 GiB of memory**: `memory.max` 1,073,741,824, swap as Compose leaves it.

It is configured as `emucatctl` configures it, including the server's repository key and `known_hosts`. Its
surroundings are a test database and the SFTP test server, reached as `host.docker.internal`. A read-only probe loaded
with `NODE_OPTIONS` measures without changing anything.

Each run has two phases, 3 and then 2 rounds, each followed by 70 s idle, past the 60 s session idle time. Every round
runs these at once:

- legacy preparations of three large images, then indexed reads;
- two large seekable FAT images and a seekable NTFS one;
- the owner's real `486-dos622ita` archives: the M4 agent's (seekable) and the previous agent's (legacy, prepared);
- stored FAT, GPT and NTFS images (both NTFS workers), and small images inflated in memory;
- image previews at the pixel limit, text, hex and guest previews, and downloads;
- catalog and administration requests;
- 7 requests abandoned after 5–47 ms;
- a readiness probe every 250 ms throughout.

Result: **passed** **[verified-container]**.

| Measure                                    | Value                                                                                                                                                                                               |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Container memory (cgroup `memory.current`) | 75 MiB at start, 314 MiB peak (`memory.peak`), 232 MiB at the end; limit 1,024 MiB                                                                                                                  |
| Container memory after each idle wait      | 256 MiB after phase 1, 271 MiB after phase 2; 232 MiB at the end (anon 216 MiB, file cache 9 MiB)                                                                                                   |
| Process RSS (the API's Node process)       | 114 MiB at start, 342 MiB peak, 275 MiB at the end; V8 heap peak 41 MiB; external and array buffers peak 188 MiB                                                                                    |
| OOM, restarts                              | `memory.events`: `oom 0`, `oom_kill 0`; `OOMKilled` false; restart count 0; running throughout                                                                                                      |
| Event-loop delay (main thread, per second) | median of the per-second p99s 10.8 ms; their p99 13.0 ms; the largest single delay 124.9 ms                                                                                                         |
| Readiness (`/api/v1/ready` every 250 ms)   | 669 probes, 0 failed, p50 7.4 ms, p99 16.5 ms, max 23.0 ms                                                                                                                                          |
| Threads (workers)                          | 11 at start, 15 at peak (the Deflate and NTFS workers), 11 at the end                                                                                                                               |
| Repository                                 | Peak 6 SSH connections and 6 SFTP handles; 0 and 0 after each idle wait and at the end                                                                                                              |
| Request latency under load (p50 / p99)     | Catalog 34 / 79 ms; seekable guest downloads 13 / 37 ms; legacy indexed downloads 10 / 206 ms; disk summaries 65–760 / 940–1,130 ms; listings 410–1,110 / 990–1,250 ms; image previews 620 / 724 ms |
| Requests                                   | **572 served**, **48 refused** as busy, 3 answered "needs preparation" (expected for legacy images), 26 abandoned by the client, **0 unexpected**                                                   |

Process RSS (342 MiB peak) exceeds the container's peak (314 MiB) because the two count different things. RSS
includes the shared pages of the image's Node binary and libraries, which the cgroup charges only once and partly to
the page cache. The container figure is what the 1 GiB limit applies to.

Not observable from outside the production image, and not claimed as measured: the queue depths and the fill levels of
the seek-segment and legacy index caches. They are bounded by design (decode slots 2 and 32 queued; segment pools
32 MiB; index cache 64 MiB) and covered by the unit tests of `deflate-esi` and `deflate-preparations`. Their effect
shows above: memory stays bounded, `disk_busy` and `*_busy` refusals appear, and nothing grows across phases beyond the
page cache.

### 8.3 Resource admission

- **Refusals are intentional and classified.**
  - 48 refusals, all `503` with a `_busy` code: `disk_busy` (session limit 4) 20, `preview_busy` 16, `download_busy` 12.
  - The container's 49 error-level log lines are all "request completed 503". They are these refusals, plus one whose
    client had already aborted.
  - The test fails on any other 4xx or 5xx, and on any error line that is not a 503.
- **Meaningful work was done.** Served requests are 12 times the refusals; the test requires more than 4 times. Every
  workload class (legacy, seekable, seekable NTFS, stored, stored NTFS, memory, previews, catalog) succeeded.
- **No leak, no starvation.** After every idle wait the repository had 0 connections and 0 handles, and threads were
  back to 11. Rounds took 2.3–6.1 s in both phases, with no growth.
- **Refused requests succeed later.** After the load, every one of the 14 images opened on the first attempt, each
  through the path it must use: 6 seekable, 5 indexed, 4 stored, 2 in memory, counting both real archives. Every FAT
  and NTFS image with a known file returned it with the reference SHA-256.
- **No silent fallback.** Every open under load used the expected source; 0 "Seek index rejected" lines.
- **The Windows combined stress** (`disk-stress.test.ts`) now asserts the same balance: served more than 4 times
  refused, and no answer other than busy refusals and "needs preparation".

### 8.4 Diskless architecture

Evidence from the container run:

- `/tmp` (the only writable path in the container besides the mounts) was listed every second: always empty.
- `docker diff` shows only the mount points and Docker's `init`.
- The media and notes directories stayed empty.
- The transfer staging directory holds only the two empty directories the API creates at startup (`transfers/`,
  `clones/`, `Staging.prepare`).
- The repository is unchanged: no index, segment, extracted image or staging file was written.

`disk-seekable` asserts the same in process for seekable reads, and `disk-explorer` for the other sources. The
security settings were read back from `docker inspect` and asserted: user 1000:1000, read-only root, `CapDrop [ALL]`,
`no-new-privileges`, not privileged, 1 GiB, 512 PIDs.

### 8.5 Remaining regression coverage

Every mandatory suite, on the final source. Where a result is from earlier in M4, the code it covers has not changed
since: `apps/api/src` is unchanged since `51e6d41`, `apps/web/src` and `apps/web/e2e` since `24743d4`, and `agent/`
since `6a4f91f`.

| Suite                                                                                            | Result                                                                                                                                                                                  |
| ------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Agent, Windows (`cargo test`)                                                                    | 634 passed, 0 failed, 30 ignored (opt-in), on `6a4f91f`'s agent                                                                                                                         |
| Agent, Linux (`rust:1-bookworm`, UID 1000, testing.md)                                           | 597 passed, 0 failed, 35 ignored (the Windows-only tests testing.md lists, and the opt-in ones)                                                                                         |
| `pnpm test:sftp`                                                                                 | 152 passed, 0 failed (section 8.1)                                                                                                                                                      |
| `pnpm test` (contracts, deployer, web, API)                                                      | contracts 456, deployer 51, web 679 passed. API **1,390 passed, 1 failed**, 49 skipped (gated). The failure is a known defect from before M4 (below); that file passed alone, 21/21     |
| `pnpm test:e2e`                                                                                  | **110 passed, 1 failed**, 2 skipped. The failure was one browser console line, `net::ERR_NO_BUFFER_SPACE` (below); that file passed alone, 5 passed and 1 skipped (opt-in real archive) |
| Real-browser tests (`test:browser`)                                                              | 35 passed, including the 4 layout tests; earlier in M4, on the same web code                                                                                                            |
| `pnpm test:deploy`                                                                               | 46 passed, 0 failed, 1 skipped (needs root) in the first container; that case passed in the second, which runs as root (3 passed)                                                       |
| `pnpm test:compose`                                                                              | 48 checks passed, 0 failed                                                                                                                                                              |
| `pnpm lint` (ESLint, Prettier, `cargo fmt`, Clippy `-D warnings`), `pnpm check`, `pnpm -r build` | Clean                                                                                                                                                                                   |
| NTFS WebAssembly reproducibility (`build-ntfs-wasm.mjs --check`)                                 | Byte for byte identical to the committed file                                                                                                                                           |
| Deflate WebAssembly reproducibility (`build-deflate-wasm.mjs --check`)                           | Byte for byte identical to the committed file                                                                                                                                           |
| Production images                                                                                | `emucat-api:m4-final` (runtime) built from the final source; `verify` stages of both images as above; Compose builds its own in `test:compose`                                          |
| Combined stress, Windows (`EMUCAT_STRESS=1`)                                                     | Passed with the stricter assertions of section 8.3                                                                                                                                      |
| Combined stress, production container (section 8.2)                                              | Passed                                                                                                                                                                                  |

**The two failures.**

1. **`storage-cleanup.test.ts`, "never lets a restore and a deletion of one version both through"** (not M4). In one of
   its six races, under the full suite's load, the snapshot deletion answered `500 internal_error`. The racing restore
   answered `version_deleted`, so the deletion had been committed: the error came after the commit, which points to
   `VersionDeletions.create`'s post-commit first attempt. The cause is not established. The test app logs nothing
   (`logger: false`), and the race did not recur in 8 runs of the test alone (48 races) or in a rerun of the whole file.
   Neither the code (`src/cleanup/version-deletions.ts`, decision 0059's area) nor the test changed in M4, and MARS
   already runs this code, so it does not block M4. It is recorded as a separate defect to investigate: a recorded
   deletion must never answer 500.
2. **`disk-extensionless.e2e.test.ts`, "closes, leaving nothing open…"**. Its functional assertions all held: no
   connection or handle left open, no other origin contacted, no download. It failed on one console line from Edge,
   `Failed to load resource: net::ERR_NO_BUFFER_SPACE`, which is Windows' WSAENOBUFS, out of socket buffers. It came
   after hours of local load: the container stress through Docker Desktop's port forwarding, and the deploy and Compose
   suites. The file passed alone straight after. It is environmental, not a product defect, but it is reported as a
   failure, not counted as a pass.

## 9. Disk overview: partition table scrollbars

- **Reported:** on MARS, `nt40.qcow2.img`'s partition table showed horizontal and vertical scrollbars.
- **Root cause (proven in a real browser):** the **Browse** button's tooltip (`span.icon-tooltip.icon-tooltip-below`).
  It is laid out while invisible (`opacity: 0`, `position: absolute`), centred below the button in the last column, and
  extends beyond `.table-responsive`, the table's scroll box, in both directions.
- **Fix:** a new `above-start` placement opens the tooltip above, aligned to the button's end, so it stays inside the
  box. Long filesystem labels wrap (`text-break`). Nothing hides the overflow; no global rule changed.
- **Second fault:** at small heights the overview ran over the status bar. In the two-pane layout only, the overview is
  now the scrolling element (`flex: 1 1 auto; min-height: 0; overflow-y: auto`), and its sections do not shrink.
- **Tests:** `apps/web/e2e/disk-overview-layout.browser.test.ts` covers 1440×900, 1280×720, 1024×640, 800×600 and
  700×700 (narrow mode). It runs in both themes, on a seekable NT 4.0-like image, legacy, Stored, 12 partitions and a
  long label. Each test asserts:
  - nothing reaches outside the table box;
  - scroll size equals client size;
  - no status-bar overlap, and at most one scroller, never horizontal;
  - the layout holds after the splitter is resized and after going to Hex and back.

  Screenshots before and after were taken locally and not committed.

## 10. Release artifact (Windows agent)

| Field      | Value                                                                 |
| ---------- | --------------------------------------------------------------------- |
| Path       | `C:\Users\david\emucat-releases\m4\emucat-agent.exe`                  |
| Built from | `6a4f91f`, `cargo build --release` with a separate `CARGO_TARGET_DIR` |
| Size       | 15,806,976 bytes                                                      |
| SHA-256    | `23d596e0444fdeadcac7920b712a2411d4910af994b70849a0c1c6f4acef79c1`    |
| Version    | `emucat-agent 0.1.0` (crate version unchanged)                        |

The owner's running agent (`agent\target\release\emucat-agent.exe`) was not replaced or stopped, and its
configuration was not touched. Updating it is the runbook's manual stage 2.

**Still the M4 agent at the final revision.** Every commit after `6a4f91f` changes only documentation, server tests
and test tooling (`git diff --stat 6a4f91f <final> -- agent Cargo.lock` is empty), so the executable's sources,
dependencies, build configuration and embedded assets are unchanged. It was not rebuilt. It was checked again at the
end of M4: 15,806,976 bytes, the SHA-256 above, `emucat-agent 0.1.0`.

**Identifying it.** The version stays `0.1.0`: the crate version is not bumped per milestone, and both the agent's
`--version` and the Agents page (`agentVersion`, sent in the agent's hello) report it, so they cannot tell M4 from the
previous agent. No version scheme or protocol change was added for this. The runbook (section 3.1) identifies the M4
agent in two ways: the SHA-256 of the executable it runs from, and its log once it has built an archive. Only the M4
agent writes "Archive built" with `seekable_entries`, `restart_points` and `seek_index_bytes`.

## 10a. CI

`.github/workflows/ci.yml` runs on pushes to `main` and on pull requests only. A push to `develop` starts no workflow,
and the GitHub API lists **no check runs** for M4's commits. No CI result is claimed. The jobs are:

- TypeScript: lint, type check, test, build;
- NTFS reader and Deflate index engine, each a reproducible WebAssembly build checked byte for byte;
- Rust on Windows and Linux (fmt, clippy, tests, and the Windows agent artifact).

Every one of them was run locally on the final source instead (section 8.5). The remaining differences from CI:

- **TypeScript:** CI's job runs on Ubuntu, with a MariaDB service in the job. Locally the API suite ran on Windows
  against Docker's MariaDB; the Linux runs were the image `verify` stages and the container stress.
- **Rust on Linux:** run in `rust:1-bookworm`, as testing.md describes, rather than on GitHub's runner.

The final revision's CI runs when `develop` is proposed to `main` (a pull request), and must be green before MOON.
Actions page: `https://github.com/davidfriscia/emucat/actions`.

## 11. Runbooks

[`docs/runbook-0065-mars.md`](../runbook-0065-mars.md) covers:

- Stage 1, the server (S1–S7: existing archives unchanged, table without scrollbars).
- Stage 2, the Windows agent update by hand, keeping `emucat-agent.previous.exe` (T1–T12).
- Resources, rollback of either stage, and the prospective MOON promotion.

No migration, configuration or limit change. `api.Dockerfile`'s `verify` stage runs one more test file.

## 12. Risks and residuals

| Risk                                                              | Treatment                                                                                                                      |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| A wrong ESI from a future or faulty writer                        | Validated in full before use. Each segment is checked on decode; one failure drops the index for good and the image falls back |
| Integrity of a seekable image is per segment, not whole-entry CRC | Said so in the overview; restore and download still check whole-file CRC-32 and SHA-256                                        |
| Older servers (M3) on M4 archives                                 | They ignore the ESI and prepare as before                                                                                      |
| Performance on MARS (SFTP latency, its disks)                     | Not measured: runbook T4 and T11 record it                                                                                     |
| Memory on MARS                                                    | Measured locally in the production image at 1 GiB (314 MiB peak, section 8.2); MARS's own figure is runbook T11                |
| CI has not run on M4's commits                                    | It runs on the pull request to `main`; required green before MOON (section 10a)                                                |
| A version deletion racing a restore answered 500 once (before M4) | Section 8.5; not reproduced alone; to investigate separately. MARS already runs this code                                      |
| Two agents report the same version (`0.1.0`)                      | Identified by executable SHA-256 and by the "Archive built" log fields (runbook 3.1)                                           |

## 13. Readiness

| Item                                           | Decision           | Condition                                                                         |
| ---------------------------------------------- | ------------------ | --------------------------------------------------------------------------------- |
| M4 implementation on `develop`                 | **GO**             | —                                                                                 |
| SFTP integration                               | **GO**             | Agent suite against OpenSSH and server reads over SFTP pass (section 8.1)         |
| Linux production-container resource validation | **GO**             | Passed at 1 GiB, locally (section 8.2); MARS's own memory is T11                  |
| Windows agent release artifact                 | **GO**             | Hash checked before and after copying (runbook 3.1–3.2)                           |
| MARS stage 1 (server)                          | **CONDITIONAL GO** | Runbook section 2 and S1–S7 pass on MARS                                          |
| MARS stage 2 (Windows agent)                   | **CONDITIONAL GO** | Stage 1 accepted; T1–T12 pass on MARS                                             |
| MOON promotion                                 | **NO-GO**          | Until both MARS stages are accepted and CI is green on the pull request to `main` |
| Unconditional production readiness             | **Not declared**   | MARS acceptance pending                                                           |
