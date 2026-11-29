# EmuCat — M3: Production hardening, extensionless disk discovery and Disk Explorer UX — report

Markers used throughout:

| Marker                     | Meaning                                                                                                |
| -------------------------- | ------------------------------------------------------------------------------------------------------ |
| **[verified-synthetic]**   | Observed in this session with synthetic data                                                           |
| **[verified-real]**        | Observed with the project owner's real images or real agent archives, read locally and only read       |
| **[verified-path]**        | Observed through the complete API, SFTP and repository path (and, where said, a real browser), locally |
| **[verified-container]**   | Observed in the production image, built locally, with the production memory limit                      |
| **[source]**               | Concluded from reading the code                                                                        |
| **[design]**               | A decision of this milestone                                                                           |
| **[theoretical]**          | A concern with no observed failure                                                                     |
| **[not verified on MARS]** | Nothing in this report ran on MARS or MOON                                                             |
| **[deferred]**             | Left to M4 or later                                                                                    |

Measurements are from the development workstation (Intel i7-13650HX, 20 logical cores, 16 GB, Windows 11, Node
22.22.3, MariaDB and Linux runs in Docker Desktop), never from MARS or MOON.

## 1. Executive summary

- **Extensionless disk on MARS: precisely isolated, not closed.** The owner's four local agent archives of
  `486-dos622ita` and its two clones (all with `104mb-dos622ita` Deflated, 4,515,525 bytes for 109,051,904) were
  explored end to end on M2's code and on M3's, through the API and SFTP and in a real browser: prepared in about
  0.22–0.26 s, 21 checkpoints, 25,018 bytes of index, one FAT16 partition **[verified-real, verified-path]**. Nothing
  local reproduces the MARS report. No root cause is claimed. The runbook's section 9 lists the seven pieces of
  read-only evidence (deployed revision, archive identity, browser bundle, entry facts, request codes, log lines, a
  panel screenshot) that tell the possible causes apart.
- **Discovery is stronger whatever the cause.** A binary file of 64 KiB or more is checked from its first 36 KiB when
  it is selected. The 104 MiB disk now shows "This file looks like a disk image. Its first bytes hold an MBR partition
  table" with **Explore as disk image**, instead of its hex. Once explored, it stays a disk for the page's lifetime.
- **Disk overview.** A recognized disk opens on a Disk overview (format, capacity, image and compressed sizes, how it is
  read, the index, partition table, a to-scale layout, partitions); a partition on a Partition overview; Hex is a mode,
  loaded only when chosen.
- **Two confirmed defects fixed** (§16): an open disk stayed broken (`502` on every request) after its repository
  connection dropped; a preparation that lost its connection reported `disk_worker_failed`.
- **Hardening.** Coverage-guided differential fuzzing of the Deflate engine (≥ 20 minutes per target, no engine defect
  found); a 9 GiB ZIP64 entry indexed and read past 4 and 8 GiB; combined-load stress with bounded memory; worker
  failure recovery; read amplification measured.
- **Nothing was deployed. `main` is unchanged.** Readiness (§54 and the final summary): M3 implementation **GO**;
  extensionless issue, MARS deployment and cumulative release **CONDITIONAL GO**; MOON promotion **NO-GO** until the
  MARS acceptance passes.

## 2. Starting repository state

- Branch `develop`, clean, at `c931dd1` (M2 report), level with `origin/develop`; `main` at decision 0058.
- Baseline on the unmodified M2 tree: API 1,331 passed, 42 skipped (gated); contracts 456; deployer 51; web 666.
- The latest decision was 0063. No local or remote branch had 0064 or above, so this milestone's decision is **0064**.
- Pre-existing: a Prettier warning in `apps/api/test/deflate-bench.test.ts` (M2's, left untouched).

## 3. M2 acceptance status

M2 was implemented, pushed to `origin/develop` and documented with [its runbook](../runbook-0063-mars.md). It was not
deployed by the development environment. Whether MARS ran M2 when the owner observed the problem is **not known
here**: it is evidence E1 of the diagnostic procedure. M2's own acceptance on MARS is therefore pending, and is folded
into M3's cumulative acceptance ([runbook section 5](../runbook-0064-mars.md#5-cumulative-acceptance-checklist-m1m3-mars)).

## 4. Initial risk register

| #   | Risk                                                                          | Likelihood | Impact | Initial treatment                                |
| --- | ----------------------------------------------------------------------------- | ---------- | ------ | ------------------------------------------------ |
| R1  | The extensionless disk still fails on MARS for a cause not reproduced locally | Medium     | High   | Real archives end to end; a diagnostic procedure |
| R2  | Discovery of an extensionless disk depends on finding a button under its hex  | High       | Medium | Hint from the head; candidate card               |
| R3  | All memory pools full at once exceed the 1 GiB container                      | Low        | High   | Budget accounting; combined stress in the image  |
| R4  | A Deflate decoder defect on hostile input (memory safety, wrong bytes)        | Low        | High   | Coverage-guided differential fuzzing             |
| R5  | 32-bit truncation past 4 GiB in offsets, totals or bit positions              | Low        | High   | A real 9 GiB ZIP64 entry                         |
| R6  | A replaced archive served from a stale index                                  | Low        | High   | Review of identity checks; existing tests        |
| R7  | One administrator's preparation visible to or cancellable by another          | Low        | Medium | Review; existing tests                           |
| R8  | A worker crash leaves reservations held or waiters hanging                    | Medium     | Medium | Kill workers mid-job in tests                    |
| R9  | A dropped SFTP connection breaks open disks or builds                         | Medium     | Medium | Drop connections in tests                        |
| R10 | Read amplification: a small guest file reads far more than itself             | Medium     | Low    | Measure bytes read                               |
| R11 | Recognized disks still show hex automatically, costing reads                  | High (M2)  | Low    | Disk overview by default                         |

## 5. Extensionless disk investigation

The whole path, archive entry to visible interaction, was traced **[source]** and exercised **[verified-path]**:

| Step                      | Where                                                               | Finding                                                                     |
| ------------------------- | ------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Logical view              | `inspection.ts` (manifest entries → locators)                       | `104mb-dos622ita` listed, size 109,051,904, with its Stored-entries locator |
| Physical view             | central directory                                                   | Method 8 (Deflate), 4,515,525 compressed; not ZIP64 for this entry          |
| Manifest                  | `.emucat-manifest.json`                                             | VM name, emulator, 7 files; checked against the registration                |
| Classification            | `isDiskImageCandidate` (name)                                       | No extension → not a candidate by name: no arrow (by design since M1)       |
| Eligibility               | `explorer.ts`, `DISK_EXPLORE_MIN_BYTES` 64 KiB                      | Eligible: binary, ≥ 64 KiB                                                  |
| Frontend selection (M2)   | `FilePanel.tsx`                                                     | Hex loaded; **Explore as disk image** among the hex panel's controls        |
| Preparation request       | `POST …/disk/preparations`                                          | Accepted; auto-prepare (≤ 64 MiB compressed)                                |
| Head probe                | `probeDiskHead`                                                     | MBR with a FAT16 entry → disk                                               |
| RAW detection, partitions | `formats/index.ts`, `partitions.ts`                                 | RAW, MBR, p1 FAT16 supported                                                |
| Error mapping             | `problemCode`, `DISK_EXPLORER_ERROR_TEXT`                           | No error on this path                                                       |
| Tree expansion, session   | `Tree.tsx`, `DiskSessions`                                          | Row expands; one session; "Disk image opened"                               |
| Deployed revision, cache  | `docker inspect` labels; nginx `index.html no-cache`, hashed assets | Not observable from here: evidence E1 and E3                                |

Production archive reproduction:

| Property          | Local archives (4)                                      | MARS archive                                            |
| ----------------- | ------------------------------------------------------- | ------------------------------------------------------- |
| Made by           | The agent's own packaging (cache of the development PC) | The agent (presumed)                                    |
| Archive type      | ZIP, 9 entries, `.emucat-manifest.json`                 | Unknown here                                            |
| `104mb-dos622ita` | Deflated, 4,515,525 / 109,051,904                       | "Deflated, about 4.5 MB" per M2's runbook; not verified |
| Sizes and SHA-256 | Listed in runbook §9                                    | **Not available locally**: evidence E2                  |

**The actual MARS archive is not available locally**, and no claim is made that a local archive is identical to it. The
runbook lists the four local SHA-256 values so the owner can compare.

## 6. Confirmed root cause or unresolved diagnostic findings

**Unresolved; isolated to production-specific conditions.** Locally verified:

- the real archives, both views, the real browser path: all succeed on M2's code and on M3's **[verified-real,
  verified-path]**;
- a non-disk file, a false boot signature, an unsupported format: refused or shown as intended **[verified-path]**.

Remaining candidates, each with the evidence that decides it (runbook §9): MARS not running M2 (E1); a tab or cache
holding an older bundle (E3); a different archive (E2, E4); a backend refusal (E5, E6); a frontend defect not
reproduced (E5 all `200` and E7). A discoverability gap (R2) is **confirmed by inspection** of M2's UI. It may be all
or part of "not recognized": M2 never marks such a file as a disk until it is explored.

## 7. Explanation of the local-versus-Mars discrepancy

M2's local test proved the API path with a synthetic archive built like the agent's, and with the real image. M3 adds
the owner's real agent archives through the web app's exact request sequence and a real browser. What remains is
what no local test can see: what MARS ran, what the browser loaded, and which archive MARS holds. The procedure
collects exactly that, without credentials, cookies, HAR files or guest contents.

## 8. Extensionless discovery changes

- `diskHeadHint` (`apps/api/src/disk/deflate/head-probe.ts`) shares `judgeHead` with the preparations' probe:
  verdicts `disk`, `undecided`, `not-disk`, `unsupported`, with the structure found.
- `details()` reads 36 KiB (`DISK_HINT_BYTES`) for binary files ≥ 64 KiB and returns `diskCandidate`. A hint failure
  leaves it `null` and never fails the details.
- The web shows the candidate card (`disk`), an inline action (`undecided`), and the server's refusal; it hides the
  toolbar's duplicate button in the undecided case.
- Recognition memory: `recognizedDisks` in `Tree.tsx`, keyed by VM, version, view and path, for the page's lifetime.
- Nothing probes entries the user did not select; the tree never asks; preparation still needs **Explore as disk
  image** (auto below 64 MiB compressed) **[design]**.

## 9. Disk overview architecture

`DiskPanel.tsx`, mounted for a disk image file in the existing right-hand panel. It reads only the disk summary the tree
already fetched (`disk.facts`, layout, partitions, preparation). It starts nothing of its own, and creates no second
session. Sections: identity (name, location, format, its version where the parser reports it), capacity and storage
(capacity, image size, compressed size, compression, access method: direct, in memory, indexed Deflate), the index
(checkpoints, size, build time), the partition table, a to-scale layout bar ("Partition geometry only: how full a
filesystem is is not shown"), and the partition list with filesystem, size, start, type and browse status. Facts the
overview already states are not repeated from `disk.facts` **[verified-synthetic]**.

## 10. Partition overview

A partition row opens a Partition overview: scheme, number, type code, start, size, filesystem, label where supported,
and whether it can be browsed (supported, unsupported, or why not), with **Browse** **[verified-synthetic,
verified-path]**.

## 11. Hex Viewer integration

The Disk panel's toolbar has two modes, **Disk overview** (default) and **Hex view**. Hex is mounted only when chosen,
so no hex request is sent for a recognized disk until then. jsdom tests assert there is no preview request on
selection; the e2e asserts the same on the network **[verified-synthetic, verified-path]**.

## 12. Generic preview warning analysis

The hex view of a compressed (Deflated) entry is limited to its first bytes, because "reaching a byte means
decompressing everything before it". M2 always added "Download the file to see the rest". For a disk image over
100 MiB, whose download is refused, that advice was wrong. It is now added only when the download is allowed. For a
disk read through an index, the note adds that the limit is the hex view's alone, since the disk itself is read at
random. The status bar still states the download limit ("Files larger than 100.0 MiB cannot be downloaded one at a
time. Restore the version to get it.") **[verified-synthetic]**.

## 13. Preparation UX integration

The overview shows the preparation's state ("must be read once, in full: X for Y", progress, verifying, stopped,
failed) and its **Prepare** / **Stop preparing**. They call the tree's own actions, so the tree row and the overview
always show one state **[verified-synthetic]** (jsdom: prepare from overview, stop, switch disks).

## 14. Frontend state model

The ten states of the brief map to the panel as in [decision 0064 §2](../decisions/0064-disk-overview-and-production-hardening.md#2-a-recognized-disk-opens-on-its-disk-overview-hex-is-a-mode).
They are derived from data the panel already has: details (`detected`, `diskCandidate`), the tree node's disk state
and preparation, and the summary. A recognized disk is never shown as an unknown binary. No backend work is duplicated.

## 15. Visual and accessibility validation

- Real-browser e2e (`disk-extensionless.e2e.test.ts`, Edge, production bundle) with screenshots kept out of the
  repository, because they show guest names: the candidate card, the overview, the partition overview, a refusal,
  NT 4.0's QCOW2 overview, and the real DOS 6.22 archive's overview.
- Named regions and labels: the card is `role="region"` "Potential disk image"; the facts are a `dl` "Disk image"; the
  mode buttons are labelled; icons are `aria-hidden` with text beside them.
- The final run (after the facts dedupe) shows each fact once: Format "Raw (sector by sector)", capacity and image file 104.0 MiB, Deflated, Indexed Deflate, 21 checkpoints, 24.4 KiB, sector size 512, MBR with 1 partition, the layout bar with the 1.6 MiB outside any partition, and Partition 1, FAT16, 102.3 MiB, start 31.5 KiB, type 0x06, browsable, read-only. The first run had repeated Format, Size and Partition table rows from `disk.facts`; fixed before commit `f2d1a1b`.

## 16. Security review

| Area                              | Finding                                                                                                   | Status                                                  |
| --------------------------------- | --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| New input surface                 | None: `diskCandidate` is a field of the existing admin-only, same-site details route                      | Reviewed **[source]**                                   |
| Hint cost                         | Bounded: 36 KiB of the selected entry, through the existing bounded extraction; failure → `null`          | Reviewed, tested                                        |
| **D1** Lost connection, open disk | `upload_interrupted` / `repository_unreachable` were not treated as a lost connection: `502` until closed | **Confirmed, fixed** (`session.ts`) **[verified-path]** |
| **D2** Lost connection, build     | Mapped to `disk_worker_failed`, hiding the retryable code                                                 | **Confirmed, fixed** (`preparations.ts`)                |
| Decoder memory safety             | Fuzzing under AddressSanitizer: no crash in the engine                                                    | §21                                                     |
| Authorization                     | Preparations keyed by user and version; another admin cannot see or cancel them                           | Existing tests pass                                     |
| Logging                           | Log lines carry version IDs, sizes, counts and codes; no guest names, contents, sectors or credentials    | Reviewed **[source]**                                   |
| Browser storage                   | Recognition memory in a module variable; nothing in local storage, IndexedDB or cookies                   | Reviewed **[source]**                                   |

## 17. Combined memory budget

| Pool                                | Limit                 |
| ----------------------------------- | --------------------- |
| Disk block cache                    | 64 MiB                |
| In-memory Deflated images           | 64 MiB                |
| Disk session metadata               | 32 MiB                |
| NTFS workers                        | 2 × 128 MiB           |
| Deflate workers                     | 3 × 48 MiB            |
| Deflate indexes                     | 64 MiB                |
| Decoded segments                    | 32 MiB                |
| **Disk side**                       | **≈ 656 MiB**         |
| Archive listings                    | 64 MiB                |
| Image previews                      | 2 conversions at once |
| Process baseline (production image) | ≈ 108 MiB             |

All full at once, ≈ 1 GiB in theory **[theoretical]**. Observed peak growth under the combined stress: 186 MiB (§35).
No limit was raised and `EMUCAT_API_MEMORY_LIMIT` stays `1g`.

## 18. Resource admission

Unchanged from M2 and verified again under the combined stress: builds queue (2 at a time), per-user limits,
`download_busy` (`503`) when guest downloads exceed their concurrency (10 of 135 in the stress, by design), and
`disk_resource_limit` when no worker budget is left (new test) **[verified-synthetic]**.

## 19. Deflate decoder hardening

The engine (zlib-rs `=0.6.9` in WebAssembly) was audited for the paths a hostile stream reaches: checkpoint capture at
block boundaries, the window copy, `dz_extract_begin`'s bit priming, totals in 64 bits, and the host's END rule
(`totalIn === compressedSize`, `ceil(endBit/8) === compressedSize`, `worker-source.ts`). No defect was found in the
code **[source]**. Fuzzing checked the same paths **[verified-synthetic]**.

## 20. Fuzzing methodology

`apps/api/deflate-wasm/fuzz` (cargo-fuzz, libFuzzer, AddressSanitizer, nightly), compiling the engine's own `lib.rs`:

- **`build_extract`** (differential): input mode either compresses a fuzz payload with miniz_oxide (levels 0–10,
  repeated, optionally bit-flipped) or feeds raw bytes as Deflate. The build is fed in chunks of fuzz-chosen sizes with
  the host's END rule. The oracle is a one-shot zlib-rs `inflate(Z_FINISH)`. They must agree on validity, length and
  CRC-32. Every checkpoint's 32 KiB window must equal the reference's bytes before it, and up to 12 checkpoints must
  re-extract the reference's bytes (up to 68 KiB each). miniz_oxide cross-checks the output when it also accepts.
- **`extract_raw`**: arbitrary sequences of ABI calls (begin, run, info, end) with arbitrary windows, bit offsets and
  buffers: robustness of the state machine.

Runs in Docker (`rust:1-bookworm`), 20 minutes per target, `-max_len=65536`, `-rss_limit_mb=2048`.

## 21. Fuzzing results

| Target          | Run             | Executions | Rate    | Coverage / features | Corpus | Crashes                    |
| --------------- | --------------- | ---------- | ------- | ------------------- | ------ | -------------------------- |
| `extract_raw`   | 1,203 s         | 7,221,937  | 6,003/s | 658 / 3,005         | 603    | **0**; peak RSS 390 MB     |
| `build_extract` | run 1 (stopped) | 38,975     | 564/s   | —                   | 250    | 2 harness findings (below) |
| `build_extract` | run 2, 1,202 s  | 393,320    | 327/s   | 2,148 / 9,458       | 1,359  | **0**; peak RSS 113 MB     |

Run 2 started from run 1's corpus with both harness fixes. Both targets thus ran ≥ 20 minutes with no crash, no
sanitizer report and no differential mismatch. `build_extract` is slower because each input runs the build, the
reference, and up to 12 extractions of up to 68 KiB.

The two findings of run 1 were investigated to their cause; neither is an engine defect:

1. **Oracle disagreement.** miniz_oxide accepts an incomplete distance code set ("invalid distances set" in zlib)
   that zlib-rs refuses. Engine and zlib agree. Fix: the oracle is zlib-rs one-shot; miniz only cross-checks.
2. **"Engine accepted a stream the reference refuses"**: input with trailing bytes after the final block. The engine
   reports END and leaves the trailing input unused. The host refuses such an entry
   (`totalIn !== compressedSize`), but the harness had not applied that rule. Fix: the harness applies the host's
   rule. Both inputs replay clean.

The corpus and artifacts stay out of the repository.

## 22. Large-stream validation

`zip64-beyond-4gib.test.ts`, part A **[verified-real archive, synthetic content]**: the engine indexed `big.img` of
the Seekable Deflate assessment's `big9g-legacy.zip` (written by the agent's packaging code), directly from the file:

| Measure                | Value                                          |
| ---------------------- | ---------------------------------------------- |
| Compressed / output    | 4,884,194,429 / 9,663,676,416 bytes            |
| Build                  | 15.9 s, 307 MB/s compressed                    |
| Checkpoints / index    | 576 / 18,271,354 bytes; largest gap 17,160,842 |
| Main-thread RSS growth | 99 MiB                                         |

Then reads of 64 KiB at 4 GiB − 2,048, 4 GiB + 123,457, ≈ 6 GiB, ≈ 8 GiB, the last 70,000 bytes and 12,345, each
checked byte for byte against the assessment's generator (ported to TypeScript), 0–55 ms each.

## 23. ZIP64 validation

Part B, through the API and SFTP on the same archive (4,901,056,234 bytes, served in place):

- listing in both views: `big.img` 9,663,676,416 bytes, 4,884,194,429 compressed (ZIP64 sizes), `z-after.img`;
- `z-after.img`, whose local header lies past 4.9 GB: details Deflated, hex at 1 MiB + 4,099 equals the generator,
  163,065 bytes read for 64 KiB shown;
- `big.img` prepared: `failed`, `disk_not_recognized` (it starts with 1 MiB of zeros), after 4,194,341 bytes read
  (the head probe's input), 119 ms. The 4.9 GB were never read.

Size and modification time of the archive were the same before and after. The first run failed with
`archive_malformed`: the test registered the VM under another name than the archive's manifest (`assess-big`), which
the server refuses by design. Test fixed, not code.

## 24. Archive identity guarantees

**[source]** An index is keyed by repository, archive key, size and SHA-256 of the version record, and the build checks
the object it opened with one STAT on the same connection before publishing (`archive.check()`). Sessions revalidate
the archive's size and modification time. A replaced archive fails the build and drops its indexes (existing tests
`fails a preparation whose archive was replaced`, `drops the indexes of an archive found replaced` pass). Limitation:
a replacement with the same size and modification time is not detectable without rereading. This is documented since
0063 and unchanged. Archives are immutable by the repository model.

## 25. Cache invalidation

Indexes expire 15 minutes after last use, workers 30 seconds after their last job, preparations nobody asks about after
30 seconds. A restart forgets everything. The browser's recognition memory is per page and per version ID. A new
version is a new key **[source, verified-synthetic]**.

## 26. Authorization isolation

Every disk and preparation route is admin-only and same-site (`is for administrators only, from the same site`).
Preparations are kept to the person and version they were made for (`keeps preparations to the person and version they
were made for`). Two administrators share one build without sharing control **[verified-path]**. No change in M3.

## 27. Cancellation results

`cancels a preparation, and stops the build once nobody waits for it`; `releases everything when a request is
cancelled while it waits on the repository`; the stress runs abort nothing and leave no reservation. The e2e's close
check confirms that closing Archive Explorer releases sessions (`idleMs` 1 s) **[verified-path]**.

## 28. Worker recovery

New tests in `deflate-index.test.ts` **[verified-synthetic]**:

- a worker killed mid-job: the job fails `disk_worker_failed`, its memory is released, the next reads are correct;
- a waiter for a busy worker that dies gets a new worker;
- no budget left: `disk_resource_limit`, at once.

## 29. SFTP resilience

New hook `dropConnections()` in the test SFTP server; two tests in `disk-preparation.test.ts` **[verified-path]**:

- a build whose connection drops fails with `upload_interrupted` or `repository_unreachable`, and a new preparation
  then succeeds;
- an open disk keeps browsing after the drop, the first request answering `200`. **On M2's code this test failed with
  two consecutive `502 upload_interrupted`** (D1); fixed by counting both codes as a lost connection in the
  reconnect-once rule.

## 30. Filesystem parser hardening

The parsers were not changed in M3. `disk-malformed.test.ts` (damaged headers, tables, chains, loops) and the
synthetic set pass, and run in the image's `verify` stage. The head hint adds tests for zeros, noise, a lone `55 AA`,
unknown MBR types and unsupported formats **[verified-synthetic]**.

## 31. FAT read amplification

`disk-read-amplification.test.ts` **[verified-path]**:

| Case                                               | File      | Read from the repository            | Second read                                    |
| -------------------------------------------------- | --------- | ----------------------------------- | ---------------------------------------------- |
| Stored FAT16, `BIG.TXT` contiguous                 | 360,000 B | 360,000 B in 17 reads               | 360,000 B (bypasses the block cache by design) |
| Stored FAT16, `FRAG.BIN` fragmented                | 32,000 B  | 65,536 B in 3 reads                 | 0                                              |
| Deflated 160 MiB via index, cold summary + listing | —         | 1,130,839 B of a 36,119,500 B entry | —                                              |
| Same, `BIG.TXT` after that                         | 360,000 B | 0 (same decoded segment)            | 0                                              |

## 32. Real fixture validation

- The owner's real agent archives (§5): 4 of 4 explored end to end, integrity (size, mtime, SHA-256) the same before
  and after **[verified-real, verified-path]**.
- NT 4.0 archive (287,949,475 bytes): `nt40.qcow2.img` (QCOW2 v3, 95 MB compressed, 56 checkpoints, 0.9 s) and
  `nt40_disk2.qcow2.img` (193 MB compressed, 102 checkpoints, 1.3 s), both MBR/FAT16 **[verified-real]**.
- The seven-image acceptance set (`EMUCAT_DISK_FIXTURES=1`), on M3's final code: `disk-fixtures`,
  `disk-fixtures-archive` and `disk-fixtures-deflate`, 3 files, 38 tests passed in 93 s, each image's size and
  modification time checked unchanged by the tests **[verified-real, verified-path]**.
- The original `C:\Users\david\emulation\86Box\486-dos622ita\104mb-dos622ita`, after every test of the session:
  109,051,904 bytes, modified 2026-03-30T20:56:13Z, SHA-256
  `3f3442e779085553dad244321abe781e2ecb9cb9e9378987d0bd41f31e8a8080`, the same as at the session's start. It was never
  copied, renamed or written.

## 33. Independent reference comparisons

The fixture tests compare with 7-Zip and libguestfs references (`disk-references.ts`); the Deflate engine is compared
with node:zlib (tests), zlib-rs and miniz_oxide (fuzzing); the 9 GiB stream with the assessment's own generator.

## 34. Performance benchmarks

| Measure                                     | M2                         | M3                   |
| ------------------------------------------- | -------------------------- | -------------------- |
| dos622 preparation over SFTP (real archive) | 255 ms (M2 code, same run) | 220–238 ms           |
| dos622 checkpoints / index                  | 21 / 25,018 B              | 21 / 25,018 B        |
| NT 4.0 disk 1 / disk 2 preparation          | 1,009 / 1,577 ms           | 903 / 1,343 ms       |
| `deflate-bench` 512 MiB synthetic build     | 517 ms (989 MiB/s)         | 479 ms (1,069 MiB/s) |
| `deflate-bench` 512 MiB cold read p50 / p95 | 2.89 / 4.10 ms             | 2.87 / 5.07 ms       |
| `deflate-bench` dos622 build (in memory)    | 100 ms                     | 94 ms                |
| Two concurrent 512 MiB builds (wall)        | 578 ms                     | 559 ms               |

M3 did not change the engine or the read path's performance-relevant code. Differences are run-to-run noise.

## 35. Concurrent workload measurements

`disk-stress.test.ts` (`EMUCAT_STRESS=1`), five rounds, each: three large Deflated preparations (160, 160, 96 MiB;
41, 41, 19 MiB compressed), browsing four stored images (FAT16, FAT32 on GPT, two NTFS), in-memory Deflated images, two
4096² PNG previews, text and hex previews, guest previews and downloads **[verified-path]**:

| Round | Wall time | RSS after (vs baseline) | Peak growth |
| ----- | --------- | ----------------------- | ----------- |
| 0     | 2,660 ms  | +118 MiB                | 166 MiB     |
| 1     | 1,522 ms  | +130 MiB                | 166 MiB     |
| 2     | 1,540 ms  | +142 MiB                | 168 MiB     |
| 3     | 1,514 ms  | +149 MiB                | 186 MiB     |
| 4     | 1,539 ms  | +71 MiB                 | 186 MiB     |

Responses: 170 guest previews, 125 guest downloads, 57 summaries, 45 listings, 10 images, 5 text, 5 hex, all `200`;
10 downloads `503 download_busy` (the designed limit); no other error. The test asserts peak growth < 700 MiB and no
growth trend (< 96 MiB between first and last round).

## 36. Container memory measurements

Production image `emucat-api:m3-local` run with `--memory=1g` **[verified-container]**: Node v22.22.3, V8 heap limit
524 MiB, RSS after importing the app 108 MiB, cgroup `memory.max` 1,073,741,824. With 186 MiB peak growth under the
combined stress (measured in the Windows test process, not in the container), the same load would put the container near 300 MiB, under a third of its limit **[verified-container for the baseline; the load was not run in the container]**.

## 37. Event-loop measurements

Inflation runs in workers only, as in M2 (event-loop delay p99 13.1 ms for a 512 MiB build, max 7.44 ms for two
concurrent builds). M3, same benchmark: p99 8.62 ms and max 9.08 ms for the 512 MiB build; p99 6.93 ms and max 7.93 ms during two concurrent builds; 15.89 ms max for dos622 (main-thread RSS growth 15.4 MiB). Nothing in M3 runs inflation or parsing on the main thread **[verified-synthetic]**.

## 38. Resource leak checks

- The stress's RSS returned toward baseline in round 4 (+71 MiB) and did not trend upward; heap after each round 7–8
  MiB with GC exposed.
- Worker tests assert reservations released after a kill.
- The ZIP64 run closed every handle; the fixtures' and archives' integrity was unchanged.

## 39. Diskless architecture verification

No M3 code writes to disk. The API container stays read-only; `/tmp` is checked in the runbook. Recognition memory
lives in browser memory only **[source]**.

## 40. Existing VM operation regressions

The full API suite (restore, clone, registration, versions, transfers, workspaces, VirtualBox) and web suite pass
(§41). M3 touched no VM operation code **[source]**.

## 41. Complete Windows test results

Windows 11, MariaDB in Docker, on the final code (before the docs commit):

| Suite                                                  | Result                                                                   |
| ------------------------------------------------------ | ------------------------------------------------------------------------ |
| `packages/contracts`                                   | 20 files, 456 passed                                                     |
| `apps/deployer`                                        | 3 files, 51 passed                                                       |
| `apps/web`                                             | 32 files, 678 passed (M2: 666)                                           |
| `apps/api`                                             | 53 files passed, 8 skipped (gated); 1,347 passed, 48 skipped (M2: 1,331) |
| `pnpm check` (tsc, cargo check)                        | passed                                                                   |
| `pnpm lint` (ESLint, Prettier, rustfmt, clippy)        | passed after formatting five files untouched since M2 (commit `style:`)  |
| Real fixtures, seven images (`EMUCAT_DISK_FIXTURES=1`) | 3 files, 38 passed; integrity unchanged                                  |
| Real agent archives (`EMUCAT_REAL_ARCHIVES=1`)         | DOS 6.22 ×4 archives and NT 4.0: passed; integrity unchanged             |
| Stress (`EMUCAT_STRESS=1`)                             | passed (§35)                                                             |
| ZIP64 beyond 4 GiB (`EMUCAT_BIG_ZIP64`)                | 3 passed (§22–23)                                                        |
| Benchmark (`EMUCAT_DEFLATE_BENCH=1`)                   | 2 passed (§34)                                                           |

The 8 skipped API files are gated: the seven above and `archive-explorer-real-ova` (needs a local OVA, none here).
`tar-termination` is gated in part and ran its ungated tests. The agent (Rust) was not changed, and its suite was not re-run.

## 42. Complete Linux test results

In Docker (Linux), through the images' `verify` stages:

| Suite                                                    | Result                                                                                                                                            |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Web (`web.Dockerfile --target verify`)                   | 32 files, 678 passed                                                                                                                              |
| API database-free set (`api.Dockerfile --target verify`) | contracts 20 files; config, auth, system, media, deployment, disk synthetic and malformed, Deflate engine and preparations, head hint: all passed |
| Fuzzing (Linux container)                                | §21                                                                                                                                               |

A first web `verify` run, made while both fuzzers used the CPU, timed out two unrelated jsdom tests
(`registration.test.tsx` "shows launchers…", `virtualbox.test.tsx` "offers a powered-off machine…", both waiting for
a heading). Run again without that load, all 678 passed. They are classified as load-sensitive timing, not defects.
The database-backed API suites run on Windows only in this session.

## 43. Browser and E2E results

Real browser (Microsoft Edge through Playwright), production bundle, real API, OpenSSH-compatible SFTP **[verified-path]**:

| File                                 | Result                                                                                                                                                                                                               |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `e2e/disk-extensionless.e2e.test.ts` | 6 passed: candidate card without a preview request, explore, overview, partition, Hex on request; `.qcow2.img`; two non-disks refused; VHDX unsupported; the real `486-dos622ita` archive (integrity checked); close |
| `e2e/disk.e2e.test.ts` (M1)          | 6 passed                                                                                                                                                                                                             |

The first run of both files together, right after the Linux image builds, failed two M1 tests: a download wait timed
out, and Chromium logged `net::ERR_NO_BUFFER_SPACE` (Windows socket buffers exhausted). Run alone, then both files
together again, all 12 passed. It is recorded as an environment flake. The M1 e2e's stale "too large" expectation was
updated in `bd02dbf`.

## 44. CI results

The `gh` CLI is not installed here, so GitHub Actions results were not read. No workflow was changed. `pnpm lint` and
`pnpm check` passed locally (§41). **CI status after the push is unverified, and is for the project owner to
confirm.**

## 45. Production image builds

Built locally with Docker Desktop (not on MARS, not pushed) **[verified-container]**:

| Image / target                   | Result                                                                                                                                             |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `api.Dockerfile --target verify` | Built from the final tree: contracts 20 files pass; 10 API files (disk, Deflate, head hint), 206 passed                                            |
| `api.Dockerfile` (production)    | Built from the final tree, 400 MB; `deflate-index.wasm` 65,824 bytes, `cf3be268…` (M2's); no Rust toolchain; cgroup limit 1 GiB with `--memory=1g` |
| `web.Dockerfile` (runtime)       | Built from the final tree, 93.4 MB                                                                                                                 |
| `web.Dockerfile --target verify` | Built: 32 files, 678 passed                                                                                                                        |

## 46. Deployment impact matrix

| Change             | Impact                                         |
| ------------------ | ---------------------------------------------- |
| API and web images | Rebuilt                                        |
| `api.Dockerfile`   | One more `verify` test file (`disk-head-hint`) |
| Configuration      | None                                           |
| Database migration | None                                           |
| Tooling, Compose   | None                                           |
| Agent or protocol  | **None: no agent update is required**          |

## 47. Mars deployment runbook

[`docs/runbook-0064-mars.md`](../runbook-0064-mars.md), sections 1–4.

## 48. Extensionless diagnostic runbook

[Runbook section 9](../runbook-0064-mars.md#9-extensionless-disk-diagnostic-procedure): evidence E1–E7, how to read
it, and the local archives' identities. No new endpoint, no HAR file, no guest contents.

## 49. Mars cumulative acceptance checklist

[Runbook section 5](../runbook-0064-mars.md#5-cumulative-acceptance-checklist-m1m3-mars): Scenario A (A1–A12) first,
then B–H covering M1 and M2.

## 50. Rollback instructions

[Runbook section 7](../runbook-0064-mars.md#7-rollback): `emucatctl rollback-app --to <previous>`; nothing to clean.

## 51. Cumulative Moon promotion runbook

[Runbook section 8](../runbook-0064-mars.md#8-moon-prospective-not-done-here): only after MARS acceptance; the owner
promotes `develop` to `main` and updates MOON.

## 52. Final risk register

| #   | Risk                                                       | Status after M3                                                      |
| --- | ---------------------------------------------------------- | -------------------------------------------------------------------- |
| R1  | Extensionless disk fails on MARS for an unreproduced cause | **Open**, isolated: diagnostic procedure ready                       |
| R2  | Discovery depends on a button under hex                    | Mitigated: candidate card                                            |
| R3  | Combined memory over 1 GiB                                 | Low: 186 MiB observed growth; theoretical ceiling ≈ 1 GiB            |
| R4  | Decoder defect on hostile input                            | Low: 20+ min per target, no engine defect                            |
| R5  | Truncation past 4 GiB                                      | Closed for the engine and the API listing/preview (9 GiB real ZIP64) |
| R6  | Stale index after replacement                              | Low; same-size-and-mtime replacement undetectable (documented)       |
| R7  | Cross-admin preparation access                             | Closed by tests                                                      |
| R8  | Worker crash leaks                                         | Closed by tests                                                      |
| R9  | Dropped SFTP connection                                    | **Fixed** (D1, D2)                                                   |
| R10 | Read amplification                                         | Measured and bounded                                                 |
| R11 | Automatic hex for disks                                    | Closed                                                               |

## 53. Known limitations

- The extensionless issue is not closed until MARS acceptance Scenario A passes.
- The theoretical all-pools ceiling is close to the container limit; only observed loads are far below it.
- Same-size, same-mtime archive replacement is undetected (immutability is the repository model).
- Fuzzing is time-boxed and not in CI.
- VMDK, VHDX, differencing disks, exFAT, ext, UDF, HFS: not read **[deferred]**.
- Screenshots are not committed (guest names).

## 54. M4 readiness

M4 (seekable packaging with `Z_FULL_FLUSH`, persistent indexes, VMDK/VHDX, new filesystems) can build on: the engine
fuzzed and proven past 4 GiB, the head-hint seam for new formats, and the overview for new facts. It should start
after the MARS acceptance of M1–M3, so that a production defect is not carried into a packaging change. **CONDITIONAL
GO.**

## 55. Git commits and final repository state

On `develop`, after `c931dd1` (M2), in order:

| Commit    | Subject                                                                             |
| --------- | ----------------------------------------------------------------------------------- |
| `a3f9e15` | feat(api): disk candidate hint in archive entry details                             |
| `f2d1a1b` | feat(web): Disk overview, Partition overview and an explicit Hex view               |
| `bd02dbf` | test: real agent archives and the extensionless disk end to end                     |
| `24bc4d7` | fix(api): reconnect an open disk after its repository connection drops              |
| `22bb08c` | test: Deflate engine fuzzing and worker failure recovery                            |
| `4efd597` | test: combined stress, read amplification and ZIP64 beyond 4 GiB                    |
| `09869cb` | style: Prettier on five files left unformatted                                      |
| (last)    | docs: disk overview and production hardening (decision 0064), M3 runbook and report |

Pushed to `origin/develop` with a normal push (no force). `main` is unchanged. Nothing was deployed. Nothing committed
contains credentials, guest file contents, screenshots, original images, real archives, the fuzzing corpus or
artifacts. Real-file tests only read paths named by environment variables or the development PC's defaults.
