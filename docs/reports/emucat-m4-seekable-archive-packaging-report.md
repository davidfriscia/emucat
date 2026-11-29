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
- **Nothing was deployed. `main` is unchanged.** Readiness (§13): implementation **GO**; MARS stage 1 and stage 2
  **CONDITIONAL GO**; MOON **NO-GO** until MARS acceptance passes.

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

**[not run]:**

- Combined stress inside a Linux container.
- `pnpm test:sftp` against real OpenSSH, including network shaping.

Docker Desktop's engine stopped responding mid-session ("500 Internal Server Error" on every API call), and was not
restarted from here. Both need Docker. The images above were built and verified before the engine failed.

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

## 11. Runbooks

[`docs/runbook-0065-mars.md`](../runbook-0065-mars.md) covers:

- Stage 1, the server (S1–S7: existing archives unchanged, table without scrollbars).
- Stage 2, the Windows agent update by hand, keeping `emucat-agent.previous.exe` (T1–T12).
- Resources, rollback of either stage, and the prospective MOON promotion.

No migration, configuration or limit change. `api.Dockerfile`'s `verify` stage runs one more test file.

## 12. Risks and residuals

| Risk                                                                   | Treatment                                                                                                                      |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| A wrong ESI from a future or faulty writer                             | Validated in full before use. Each segment is checked on decode; one failure drops the index for good and the image falls back |
| Integrity of a seekable image is per segment, not whole-entry CRC      | Said so in the overview; restore and download still check whole-file CRC-32 and SHA-256                                        |
| Older servers (M3) on M4 archives                                      | They ignore the ESI and prepare as before                                                                                      |
| Performance on MARS (SFTP latency, its disks)                          | Not measured: runbook T4 and T11 record it                                                                                     |
| Linux-container stress and the SFTP suite were not run in this session | To run before stage 2 is accepted (`pnpm test:sftp`; the testing.md "Linux validation" command with `EMUCAT_STRESS=1`)         |

## 13. Readiness

| Item                               | Decision           | Condition                                                                 |
| ---------------------------------- | ------------------ | ------------------------------------------------------------------------- |
| M4 implementation on `develop`     | **GO**             | —                                                                         |
| MARS stage 1 (server)              | **CONDITIONAL GO** | Runbook section 2 and S1–S7 pass on MARS                                  |
| MARS stage 2 (Windows agent)       | **CONDITIONAL GO** | Stage 1 accepted; `pnpm test:sftp` and the Linux stress pass; T1–T12 pass |
| MOON promotion                     | **NO-GO**          | Until both MARS stages are accepted                                       |
| Unconditional production readiness | **Not declared**   | MARS acceptance pending                                                   |
