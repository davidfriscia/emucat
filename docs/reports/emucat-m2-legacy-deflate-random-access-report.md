# EmuCat — M2: Legacy Deflate random access and extensionless disk discovery — report

Markers used throughout:

| Marker                        | Meaning                                                                                                  |
| ----------------------------- | -------------------------------------------------------------------------------------------------------- |
| **[verified-synthetic]**      | Observed in this session with synthetic data                                                             |
| **[verified-real]**           | Observed with the real acceptance images, read locally                                                   |
| **[verified-path]**           | Observed through the complete browser or API, SFTP and repository path, against a local test SFTP server |
| **[implemented, not tested]** | Code exists; no test exercises it                                                                        |
| **[source]**                  | Concluded from reading the code                                                                          |
| **[design]**                  | A decision of this milestone                                                                             |
| **[not verified on MARS]**    | Nothing in this report ran on MARS or MOON                                                               |
| **[deferred]**                | Left to M3 or M4                                                                                         |

Measurements are from the development workstation, a Windows 11 machine whose specification is in §30, never from
MARS or MOON.

## 1. Executive summary

M2 makes large Deflated disk images explorable in Archive Explorer, and fixes the discovery of disk images without an
extension ([decision 0063](../decisions/0063-deflate-random-access.md)).

- **The reported defect.** The project owner's `486-dos622ita\104mb-dos622ita` (RAW, MBR, FAT16, 109,051,904 bytes, no
  extension) was not offered as a disk on MARS.
  - **Root cause, discovery:** the tree recognizes disks by extension only. The one alternative was an unlabeled icon
    button in the File panel.
  - **Root cause, reading:** the agent stores extensionless files Deflated, and M1 refused Deflated images over 16 MiB.
  - **Resolution:** a labelled **Explore as disk image** action, structural detection on the server, and random access
    to Deflated entries through a checkpoint index built in memory.
  - **Result:** the image is now explored as it is, without renaming or repackaging. Locally it is prepared in 0.23 s,
    and its references match **[verified-real, verified-path]**.
- **Engine.** zlib-rs 0.6.9, compiled to a reproducible 65,824-byte WebAssembly module, run in bounded worker threads.
  - Each index is built in one pass that verifies the whole stream: CRC-32, both sizes, the exact end, and the
    checkpoint gaps.
  - Random reads decode from the nearest checkpoint: one gap at most, and an 8 MiB segment cache.
- **Real images** (Deflated in memory as the agent stores them, then prepared and browsed through the API and SFTP;
  every reference matched, and every image was unchanged afterwards) **[verified-real, verified-path]**:

  | Image                    | Size    | Compressed | Prepared in | Checkpoints | Index  |
  | ------------------------ | ------- | ---------- | ----------- | ----------- | ------ |
  | `104mb-dos622ita`        | 104 MiB | 4.5 MB     | 0.23 s      | 26          | 25 KB  |
  | Programmer's Library ISO | 600 MB  | 249 MB     | 2.0 s       | 121         | 2.0 MB |
  | Windows 98 VHD           | 1.1 GiB | 791 MB     | 4.7 s       | 273         | 6.5 MB |

- **Beyond 4 GiB.** A 4.5 GiB entry was indexed, and a marker at 4,400 MiB read back correctly
  **[verified-synthetic]**.
- **Coordination.** Builds are shared between users, and every consumer can cancel. Heartbeats, a queue, a deadline,
  memory budgets, cache pinning and invalidation on `archive_changed` are all tested.
- **Deployment impact.** API and web images only. Two Dockerfile lines, four optional variables, and no migration,
  tooling, agent or Compose change. **Nothing was deployed.**

## 2. Starting repository state **[verified]**

| Item                      | Value                                                                                      |
| ------------------------- | ------------------------------------------------------------------------------------------ |
| Branch                    | `develop`, clean, equal to `origin/develop`                                                |
| Baseline                  | `acf1634b829eb6d2f3a8b1c21e7cca364ab9678e` (M1 docs)                                       |
| `origin/main`             | `79981c5f49c1fd820572bf3c28915a511533d9a4`, unchanged by this session                      |
| Git identity              | `david <davidfriscia@gmail.com>`                                                           |
| Newest decision before M2 | 0062, so this one is **0063**                                                              |
| Newest migration          | `0021_server_repository_access`, unchanged                                                 |
| Node.js                   | 22.22.3 (fnm)                                                                              |
| Rust                      | 1.99.0 with `wasm32-unknown-unknown`; reproducible builds in Docker `rust:1.99.0-bookworm` |
| Docker                    | 29.9.3                                                                                     |
| `gh` CLI                  | Not installed: GitHub Actions results could not be read from here (§38)                    |

## 3. M1 architecture review **[source]**

M1 reads an image through a stack of exact-read byte sources:

```text
entry source → block cache → virtual disk → partitions → filesystem
```

`entry-source.ts` chose the entry source:

- a Stored ZIP entry, read in place;
- a TAR member, read in place;
- a Deflated entry of at most 16 MiB, inflated whole into memory;
- anything larger, refused with `disk_deflated_too_large`.

Open disks (`DiskSessions`) are keyed by user and archive identity, and revalidated with one `STAT`. The NTFS worker
reads through the main thread with `Atomics.wait`.

The seam for M2 was explicit: an `IndexedDeflateSource` as one more `EntrySource`, with nothing above it changing.
M2 keeps that shape exactly. `openEntrySource` takes an optional `IndexedOpener`.

## 4. Assessment findings reused

The Seekable Deflate assessment (`emucat-assessments/seekable-deflate`) supplied the following:

- **The algorithm:** zran checkpoints at `Z_BLOCK` boundaries, primed with `inflatePrime` plus the 32 KiB window.
- **I-1:** an index is trusted only from its own verified build. M2 never accepts one from outside the process and
  never persists one.
- **F-1:** a prefetched SFTP read that rejected with nobody awaiting it ended the process. In M2, every pending read
  has a handler, and a test makes a repository read fail mid-pass.
- **The PoC's budget-before-boundary bug:** when a feed call stopped at its output budget, a boundary at that point was
  never recorded, so checkpoints were skipped. Fixed in the production crate, where the boundary is checked first.
- **Adaptive spacing** (4 MiB, doubling for very large entries), and keeping windows deflated, which made indexes 1.4×
  to 26× smaller in the assessment.
- **Performance expectations,** used for comparison in §30.

The PoC code was **not copied**. The Rust crate, the worker, the builder, the source and the coordinator were written
for production, with their own bounds, errors and tests.

## 5. Extensionless disk root cause **[verified]**

There are two independent causes. Both had to be fixed.

1. **Discovery (web).** `Tree.tsx` expands a file as a disk only when `isDiskImageCandidate(entry.name)` matches the
   `DISK_IMAGE_NAME` regular expression, which checks extensions only. `104mb-dos622ita` has none. The File panel had
   a hidden fallback: an **icon-only** "Browse as a disk image" button, shown only for remote binary files of at least
   64 KiB. On MARS the owner did not see the image as explorable.
2. **Reading (API).** The agent stores files Deflated unless their extension marks them as a disk (miniz, level 6;
   compressed about 4.52 MB). The entry is 104 MiB, above M1's 16 MiB in-memory limit, so even the fallback would have
   answered `disk_deflated_too_large`.

## 6. Why M1 validation missed it **[verified]**

- M1's real-image validation (`disk-fixtures-archive.test.ts`) put fixture 4 into a virtual **Stored** ZIP64. The
  extensionless image was therefore read in place, which is not what the agent produces.
- `disk-fixtures.test.ts` read the file directly, with no archive at all.
- The jsdom test of the fallback button (`disk-explorer.test.tsx`, "browses a file without a disk image's name")
  mocked the server's answer with a Stored summary. It never met the Deflate refusal.
- No test exercised the deployed combination: an extensionless name, Deflated by the agent, larger than 16 MiB, and
  discovered from the UI.

The regression tests now take that path (§36).

## 7. Extensionless discovery implementation

- **Web.** The File panel's action is now **Explore as disk image**: a Lucide `HardDrive` icon with a visible label
  and a tooltip. It is offered for every remote binary file of at least `DISK_EXPLORE_MIN_BYTES` (64 KiB, a shared
  contract constant), whatever its name. Files with a disk extension keep their own expand arrow and the "Browse this
  disk image" button.
- **API, full path.** `openImage` now refuses a RAW image whose MBR has an empty table, or only partitions with
  unknown type ids and unrecognized filesystems (`disk_not_recognized`). A signature at bytes 510–511 is not a disk.
  M1 already refused status bytes other than `00`/`80` and extents outside the disk.
- **API, before a full pass.** `head-probe.ts` inflates the first 2 MiB of a large Deflated entry (from at most 4 MiB
  of compressed input) and applies the same rules. A file that cannot be a disk is refused after reading about 4 MiB;
  the measured case read 2 requests, about 4 MB. A structure that lies beyond the head is "undecided", so it is not
  refused there; the full path judges it once the image is indexed.
- **Refusals** keep the normal File Viewer: the file stays selected and shown **[verified-synthetic]** (web test).

## 8. Final architecture **[design]**

```text
Browser (Archive Explorer)
  File panel: Explore as disk image ──► Tree: access → (auto)prepare → poll → summary
API
  routes/admin-disks.ts   GET access · POST/GET/DELETE preparations · existing GET routes
  disk/explorer.ts        resolves the entry through the archive index (authorization), scope = VM + version
  disk/deflate/preparations.ts
     DeflatePreparations: builds (shared, queued, deadline), preparations (per user + scope), sweeper
     DeflateIndexCache:   64 MiB budget, LRU, pins, idle expiry, invalidation
  disk/deflate/index.ts   buildIndex: pipelined SFTP reads → worker → verified DeflateIndex
  disk/deflate/source.ts  IndexedDeflateSource (EntrySource): segments, LRU, coalescing
  disk/deflate/workers.ts EngineWorkers pool: ≤ 3 threads, memory reservations, idle exit, kill on cancel/timeout
  disk/deflate/worker-source.ts  the worker (eval'd CommonJS) driving the WASM ABI
  wasm/deflate-index.wasm  zlib-rs 0.6.9 (Rust 1.99.0), sha256 cf3be268…d4303
  disk/session.ts         DiskSessions pass the IndexedOpener; archive_changed invalidates
```

## 9. Deflate algorithm

**Build.** The stream is fed in chunks. `inflate(Z_BLOCK)` stops after each block header. A **boundary** is a point
where `data_type & 128` is set and `data_type & 64` is not: the end of a block, not the last one.

- At a boundary at least `spacing` bytes of output past the previous checkpoint, a checkpoint is recorded:
  - bit position = `total_in·8 − (data_type & 63)`;
  - output offset = `total_out`;
  - the last 32 KiB of output (fewer at the very start).
- The output budget per feed call is 4 MiB. **The boundary is checked before the budget**, which fixes the PoC bug.
- Checkpoint 0 is always bit 0 with no window.

**Restart.** The worker receives the compressed bytes from the byte holding the checkpoint's bit. It calls
`inflateResetKeep` and `inflateSetDictionary(window)`. When the bit offset is not 0, it then calls
`inflatePrime(8 − r, byte >> r)` and inflates from the next byte. Output before the requested offset is decoded and
dropped. That costs at most one gap, which is bounded by `maxGapBytes`.

**Spacing.** 4 MiB, doubled while `spacing × 1024 < size` and `2 × spacing ≤ maxGap/2`. That gives:

| Entry size | Spacing |
| ---------- | ------- |
| 100 MiB    | 4 MiB   |
| 16 GiB     | 16 MiB  |
| 1 TiB      | 32 MiB  |

**[verified-synthetic]**

## 10. WASM implementation

- **Crate.** `apps/api/deflate-wasm/` is a `cdylib` built for `wasm32-unknown-unknown`.
  - Dependency: `libz-rs-sys = "=0.6.9"`, with default features off and `rust-allocator` on.
  - Release profile: `opt-level 3`, LTO, `panic = abort`, strip.
  - `rust-toolchain.toml` pins 1.99.0, and `Cargo.lock` is committed.
- **ABI version 1.**

  | Function                                                                        | Role                                                                                                                                  |
  | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
  | `dz_alloc`, `dz_free`                                                           | Memory                                                                                                                                |
  | `dz_build_begin(span)`                                                          | Start a build                                                                                                                         |
  | `dz_build_feed(ptr, len)`                                                       | Feed input. Returns 0 = needs input, 1 = end, 2 = output budget reached; < 0 = data / trailing / memory / state / argument / internal |
  | `dz_build_info`                                                                 | Nine `u64` counters                                                                                                                   |
  | `dz_build_point`, `dz_build_clear_points`                                       | Read and drop the checkpoints found                                                                                                   |
  | `dz_extract_begin(bits, value, dict, len)`, `dz_extract_run`, `dz_extract_info` | Random-access decode                                                                                                                  |
  | `dz_end`                                                                        | Free the state                                                                                                                        |

  Totals are kept in 64 bits because `c_ulong` is 32-bit on wasm32.

- **Imports.** Only `env.memory`, at 64 initial pages and a maximum of 256 (16 MiB) **[verified]**.
- **Reproducible build.** `scripts/wasm-build.mjs` builds both modules (NTFS unchanged) in Docker
  `rust:1.99.0-bookworm`, with remapped paths, and records size and SHA-256 in `deflate-artifact.ts`. `--check`
  rebuilds and compares bytes. Locally, `--check` passed for both modules **[verified]**. In CI, the job
  `deflate-wasm` runs it (§38).
- **Loading.** The module is refused if its size or hash differs from the recorded artifact.
- **Licence.** zlib-rs is under the Zlib licence, compatible with the project.

## 11. Worker architecture

- **Pool.** `EngineWorkers` is a pool separate from NTFS's.
  - At most `workers = 3` threads, each reserving 48 MiB in its own budget.
  - V8 limits: heap 32 MiB, young generation 8 MiB, code 16 MiB, stack 4 MiB.
  - WebAssembly memory: at most 256 pages.
- **Scheduling.** `acquire(signal)` is FIFO. `release(worker, healthy)` keeps a healthy worker for 30 s idle and
  terminates an unhealthy one.
- **Data.** Buffers are always **copied** into a fresh `ArrayBuffer` before they are transferred, so an index's
  windows or a reader's buffer are never detached.
- **No deadlock.** A Deflate worker never calls back to the main thread. The NTFS worker blocks with `Atomics.wait`
  until the main thread answers. The main thread answers from the block cache, the cache from the
  `IndexedDeflateSource`, and that source from a **different** pool, so neither pool waits on itself.
  `disk-preparation.test.ts` reads two NTFS files at once through an index **[verified-path]**.
- **Failure.** A cancelled or late extract (`extractTimeoutMs` = 20 s) terminates its worker. Its reservation is
  released on exit.

## 12. Checkpoint representation

Each point costs `Float64Array` entries for bits, outs and window offsets, plus `Uint32Array` raw lengths and a
`Uint8Array` deflated flag. Windows are concatenated in one `Buffer`, each deflated at level 1 when that is smaller.

- **Cost.** An index is counted as its windows plus 64 bytes per checkpoint.
- **Validation.** `checkIndex` checks every invariant before use:
  - the lengths of all arrays;
  - checkpoint 0 is (0, 0) with no window;
  - bits and outs strictly increasing, and inside the entry;
  - every gap within the maximum;
  - windows at most 32 KiB and no larger than their output offset;
  - window offsets consistent.

Measured: dos622 26 points, 25 KB; ISO 121 points, 2.0 MB; W98 273 points, 6.5 MB **[verified-real]**.

## 13. Large-offset correctness

- **Arithmetic.** Offsets are JavaScript numbers, exact to 2^53, and every value is checked with
  `Number.isSafeInteger`. The engine's totals are `u64` and are read through `BigUint64Array`.
- **ZIP64.** ZIP64 locators come from the existing archive index (decisions 0055 and 0061).
- **Test.** `deflate-index.test.ts` "indexes and reads an entry larger than 4 GiB": 4,608 MiB of zeros with a marker
  at 4,400 MiB, compressed at level 1. The build reached `outs.at(-1) > 2^32`. The marker, the bytes before it and the
  last sector were read correctly, in 4.5 s **[verified-synthetic]**.
- **Real ZIP64.** The real W98 VHD (1.1 GiB) and the ISO were served through `vmZip64` archives **[verified-real]**.

## 14. Integrity verification

A build is accepted only when every condition holds. Each failure has a typed code:

| Condition                                                                                        | Failure                                |
| ------------------------------------------------------------------------------------------------ | -------------------------------------- |
| Inflate succeeds                                                                                 | `disk_deflate_invalid`                 |
| The stream ends inside the entry (no premature end)                                              | `disk_entry_integrity`/`truncated`     |
| No data after the final block: `ceil(endBit/8) = compressedSize` and `total_in = compressedSize` | `disk_deflate_invalid`                 |
| `total_out = uncompressedSize`, also checked during the pass                                     | `disk_entry_integrity`/`size_mismatch` |
| CRC-32 = the central directory's                                                                 | `disk_entry_integrity`/`crc_mismatch`  |
| Every checkpoint gap ≤ `maxGapBytes`                                                             | `disk_index_gap_exceeded`              |
| Index ≤ `maxIndexBytes`                                                                          | `disk_index_too_large`                 |
| The archive is still the object opened (`STAT`)                                                  | `archive_changed`                      |

Later reads decode the same bytes again and are not re-verified by CRC. A decode that fails, or yields another length,
is `disk_entry_integrity`. The summary's integrity is `entry-crc`.

Each refusal is tested in `deflate-index.test.ts` **[verified-synthetic]**, and the archive replacement in
`disk-preparation.test.ts` **[verified-path]**.

## 15. Cache identity

The archive identity is `[repositoryId, archiveKey, sizeBytes, sha256, remoteModifiedAt]`. An index key is that, plus
the entry's `[name, localHeaderOffset, compressedSize, uncompressedSize, crc32, method]`.

- **Sharing.** The cache is shared across users, because the data is derived from the archive alone.
- **Authorization.** Every request first resolves its entry through the version's row and the archive index, which
  is the authorization.
- **Replacement.** A replaced archive has another size or time, and is caught by `archive_changed` or by the CRC-32.
  An in-place rewrite that keeps both is not detectable by a cache, and no stronger claim is made.

## 16. Cache lifecycle

- **Budget.** 64 MiB in all (`cacheBytes`).
- **Admission.** A build reserves its upper bound, `(⌊size/spacing⌋+1) × (32 KiB+64)` capped at 32 MiB, and drops
  idle indexes, least recently used first, to make room. When nothing can be dropped the result is
  `disk_resource_limit`. The reservation shrinks to the real size on publication, and is released on failure.
- **Pinning.** An open disk pins its index. A pinned index is never dropped. One invalidated while pinned is released
  when its last reader closes **[verified-synthetic]**.
- **Expiry.** 900 s unused (`idleMs`), checked by a 5 s sweeper.
- **Persistence.** None: a restart forgets everything.

## 17. Preparation coordination

- **Builds.** One build per index key. Further requests join it as consumers.
- **Ids.** A preparation is one consumer: an id of 16 random bytes in base64url (22 characters), the user, and the
  scope (`emulator type`, `vmName` lower-cased, `versionId`).
  - Asking again for one's own preparation that is still running returns the same id.
  - A preparation whose build ended is never joined. This bug was found by the lifecycle tests and fixed.
- **States.** `queued → detecting → reading → verifying → ready | failed | cancelled`. Progress is the compressed
  bytes the engine has consumed.
- **Admission.**

  | Limit                           | Value | Beyond it                  |
  | ------------------------------- | ----- | -------------------------- |
  | Running builds                  | 2     | queued                     |
  | Queued builds                   | 4     | `disk_preparation_busy`    |
  | Preparations in all             | 32    | `disk_preparation_busy`    |
  | Preparations per user           | 4     | `disk_preparation_busy`    |
  | Deadline, counted from queueing | 900 s | `disk_preparation_timeout` |

- **Heartbeat.** A preparation not asked about for 30 s loses its consumer. A finished one is kept for 120 s after it
  was last asked about.
- **Auto-prepare.** The web prepares at once when the compressed size is ≤ 64 MiB, and asks first otherwise.

## 18. Cancellation behavior

- **Cancelling.** `DELETE` (or the heartbeat) removes one consumer. When none is left, the build's `AbortController`
  aborts. The pending reads settle, the worker is terminated, the archive connection is closed, and the reservation
  is released.
- **Tests.**
  - "stops the build when its last consumer leaves" **[verified-synthetic]**;
  - the API test with held SFTP reads **[verified-path]**: SFTP connections and handles return to 0;
  - the web test: Stop preparing → `DELETE`, then "was stopped" and Prepare again **[verified-synthetic]**.
- **Readers.** A disk read that gives up stops waiting only. The decode it started ends at `extractTimeoutMs`, or when
  the disk closes.

## 19. SFTP reuse

The build opens the archive once through `inspection.openArchive`: the existing SFTP reader, 64 KiB requests with a
window of 16.

- **Pipelining.** It reads 1 MiB chunks with 4 in flight and at most 2 waiting in the worker.
- **Verification.** It ends with `archive.check()`, one `STAT`, and closes the connection.
- **Random reads.** These use the open disk's own connection, as in M1, with one read per segment.

Measured, W98 VHD: 791 MB in 36,416 SFTP requests and 4.7 s, about 170 MB/s over loopback **[verified-path]**.

## 20. API changes

| Route (under `/admin/vms/:type/:vm/versions/:id/archive/disk`) | Result                                   |
| -------------------------------------------------------------- | ---------------------------------------- |
| `GET /access?view&path`                                        | `DiskAccess`                             |
| `POST /preparations` `{view, path}`                            | 202 `DiskPreparation`, or 200 when ready |
| `GET /preparations/:preparationId`                             | `DiskPreparation`                        |
| `DELETE /preparations/:preparationId`                          | `DiskPreparation`, cancelled             |

The existing guards apply: same origin, `no-store`, a session, administrator, and CSRF on POST and DELETE. Ids are
validated as `/^[A-Za-z0-9_-]{22}$/`, giving 400 otherwise. Another user's or another version's preparation is 404.
The existing GET routes answer `409 disk_preparation_required` for an unprepared `index` entry.

## 21. Shared contract changes

`packages/contracts/src/disk-explorer.ts` adds:

- `'zip-deflated-index'` to `DISK_SOURCE_KINDS`;
- `DISK_EXPLORE_MIN_BYTES`;
- `DISK_ACCESS_KINDS` and `diskAccessSchema`;
- `DISK_PREPARATION_STATES` and `DISK_PREPARATION_FINAL`;
- `DISK_PREPARATION_ID`, `diskPreparationParamsSchema` and `diskPreparationRequestSchema`;
- `diskPreparationSchema`;
- nine error texts, with `disk_deflated_too_large`'s text revised.

Every addition is backward compatible.

## 22. Frontend changes

- **`api.ts`:** `fetchDiskAccess`, `startDiskPreparation`, `fetchDiskPreparation`, `cancelDiskPreparation`.
- **`Tree.tsx`:** a disk node has the states `prepare` and `preparing`.
  - **Opening.** `loadDisk(path, prepare)` reads the summary. On `disk_preparation_required` it reads the access, then
    auto-prepares or offers **Prepare …**.
  - **Following.** It polls every 1 s and shows `preparationText`:
    - waiting;
    - checking that the file is a disk;
    - "Preparing X: a of b read (n%)", capped at 99%;
    - verifying.

    **Stop preparing …** cancels. When ready, it reads the summary again.

  - **Runs.** One run per image, aborted on unmount or when it starts again.
  - **Errors.** The final-error set adds `disk_deflate_invalid`, `disk_entry_integrity`, `disk_index_too_large` and
    `disk_index_gap_exceeded`, which get no retry. Other errors are retried with prepare.
- **`FilePanel.tsx`:** **Explore as disk image**, labelled, and the Info label for `zip-deflated-index`.
- **Lifecycle.**
  - **Refresh:** a new run POSTs again and joins the running build.
  - **Expired or restarted server:** `disk_preparation_not_found` can be retried.
  - **Archive changed:** shown with retry.

## 23. Error taxonomy

| Code                             | Status | Final in the UI               |
| -------------------------------- | ------ | ----------------------------- |
| `disk_preparation_required`      | 409    | n/a (it triggers preparation) |
| `disk_preparation_not_found`     | 404    | no, retry                     |
| `disk_preparation_cancelled`     | 409    | n/a                           |
| `disk_preparation_timeout`       | 504    | no, retry                     |
| `disk_preparation_busy`          | 503    | no, retry                     |
| `disk_deflate_invalid`           | 422    | yes                           |
| `disk_entry_integrity`           | 422    | yes                           |
| `disk_index_too_large`           | 422    | yes                           |
| `disk_index_gap_exceeded`        | 422    | yes                           |
| `disk_resource_limit` (existing) | 503    | no                            |

Engine codes never reach the client: `engineProblem` maps them, and messages hold no guest data.

## 24. Configuration

| Variable                                            | Default | Range       |
| --------------------------------------------------- | ------- | ----------- |
| `ARCHIVE_DEFLATE_INDEX_SPACING_MIB`                 | 4       | 1–64        |
| `ARCHIVE_DEFLATE_INDEX_MAX_BYTES`                   | 32 MiB  | 1–256 MiB   |
| `ARCHIVE_DEFLATE_INDEX_CACHE_BYTES`                 | 64 MiB  | 1 MiB–1 GiB |
| `ARCHIVE_DEFLATE_AUTO_PREPARE_MAX_COMPRESSED_BYTES` | 64 MiB  | 0–64 GiB    |

Checks at start:

- the cache must be at least the maximum index;
- 2 × spacing must be at most the maximum gap.

The other policy values are built in: `DEFAULT_DISK_POLICY.index`. `deploy/config/app.env.example` documents all four
variables, commented out.

## 25. Security controls

- **Access.** Administrators only, with the existing guards, and CSRF on state changes. A forged POST was refused with
  403 **[verified-path]**.
- **Isolation.** Preparation ids are server-made and random, and bound to user and scope. Every other combination is
  404 **[verified-path]**.
- **Inputs.** A request names `view` and `path` only, never an offset, an index or a window. Indexes are never
  accepted from a client or from disk (I-1).
- **Engine.** The WebAssembly module is hash-checked at load, runs in a worker with heap and memory limits, and has
  imported memory only.
- **Logs.** Versions, sizes, checkpoints and timings only. No file names inside images, and no contents.
- **Nothing committed** of the private images, guest data or assessment archives (§48).

## 26. Global resource budget

| Budget                   | Value                                               |
| ------------------------ | --------------------------------------------------- |
| Index cache              | 64 MiB                                              |
| Decoded segments         | 32 MiB (2 per open disk)                            |
| Deflate workers          | 3 × 48 MiB reserved                                 |
| Build reads in flight    | 4 MiB plus 2 MiB in the worker, per build, 2 builds |
| M1's budgets (unchanged) | about 420 MiB                                       |

That is about 660 MiB at the very most, inside the 1 GiB container.

## 27. Real fixture validation **[verified-real, verified-path]**

`disk-fixtures-deflate.test.ts` (with `EMUCAT_DISK_FIXTURES=1`) works on each image in memory, in this order:

1. Size, mtime and SHA-256 are recorded.
2. The image is Deflated with zlib level 6 into a virtual ZIP64 VM archive, served by the test SFTP server.
3. It is prepared through the API and polled until ready.
4. It is browsed: every reference of `disk-references.ts` (7-Zip 26.00 and libguestfs) must match.
5. Size, mtime and SHA-256 are checked again.

| #   | Image                             | Layout                  | Prepared                                    | Summary | References                                                                  |
| --- | --------------------------------- | ----------------------- | ------------------------------------------- | ------- | --------------------------------------------------------------------------- |
| 4   | `104mb-dos622ita` (extensionless) | RAW · MBR · FAT16       | 229 ms server time, 401 reads, 8.7 MB read¹ | 51 ms   | `DOS` 171 entries; `AUTOEXEC.BAT`, `CONFIG.SYS`, `QBASIC.EXE` SHA-256 match |
| 3   | Programmer's Library ISO          | optical · High Sierra   | 1,984 ms, 253 MB read                       | 52 ms   | root 9 entries, `BOOKS` 267 entries                                         |
| 5   | Windows 98 VHD                    | VHD fixed · MBR · FAT32 | 4,741 ms, 796 MB read                       | 43 ms   | all references match                                                        |

¹ This is the head probe's 4 MiB plus the 4.5 MB pass. For an entry smaller than the probe window, the probe reads the
whole entry once more (§45).

All three images were byte-for-byte unchanged afterwards. Fixtures 6 and 7 (QCOW2 and VDI) are stored by the agent by
extension, so they stay on M1's path.

## 28. Independent correctness comparisons **[verified-synthetic]**

The reference is node:zlib's encoder, with `deflateRawSync` and `createDeflateRaw`. On 6 MiB of disk-like data,
random reads were compared byte for byte with the source: 60 random ranges, plus both sides of every checkpoint, plus
the edges. The streams were:

- dynamic Huffman (level 6), stored (level 0), fixed Huffman, Huffman only, and level 9;
- a **mixed** stream whose blocks change kind (`params()` between writes), which includes checkpoints at unaligned
  bits;
- an empty entry, one byte, and 40 KiB (a single checkpoint).

The real images were compared with 7-Zip and libguestfs references (§27).

## 29. ZIP64 validation

The real ISO and W98 images were served as **ZIP64** VM archives built by `vmZip64`, which mirrors the agent's
records. The 4.5 GiB synthetic entry validated output offsets beyond 2^32. The local header and ZIP64 handling are
M1's (decision 0061), unchanged and covered by its tests.

## 30. Performance benchmarks

The machine, the build throughput, the random-read latency and the assessment comparison come from
`deflate-bench.test.ts` with `EMUCAT_DEFLATE_BENCH=1`:

Machine: Intel i7-13650HX, 20 logical cores, 16 GB, Windows 11, Node 22.22.3. Local measurements, not Mars.

| Input                                         | Build  | Throughput (output) | Checkpoints | Index   | Cold read p50 / p95 / max | Warm read p50 / p95 |
| --------------------------------------------- | ------ | ------------------- | ----------- | ------- | ------------------------- | ------------------- |
| Synthetic 512 MiB (136 MB compressed, mixed)  | 517 ms | 989 MiB/s           | 125         | 1.42 MB | 2.89 / 4.10 / 5.96 ms     | 0.01 / 0.49 ms      |
| `104mb-dos622ita`, Deflated as the agent does | 100 ms | 1,042 MiB/s         | 26          | 25 KB   | 1.23 / 4.78 ms            | 0.01 / 0.32 ms      |

Cold reads are 64 KiB at random offsets with an empty segment cache (one checkpoint restart and at most 4 MiB of
inflation each); warm reads hit the segment LRU.

Comparison with the assessment (§28 of the feasibility report):

|                                        | Assessment                             | M2                                                       |
| -------------------------------------- | -------------------------------------- | -------------------------------------------------------- |
| W98 legacy index, local                | 3.1 s                                  | see above                                                |
| W98 over SFTP at 0 ms                  | 11.1 s (2 requests of 1 MiB in flight) | **4.7 s** over loopback SFTP (4 in flight)               |
| dos622 over SFTP at 0 ms               | 123 ms                                 | 229 ms (including the head probe and polling)            |
| W98 index size                         | 6.25 MB                                | 6.5 MB (273 checkpoints; zlib level 6 rather than miniz) |
| Random read, 4 MiB checkpoints, median | 6.2 ms                                 | see above                                                |

## 31. Concurrency benchmarks

| Scenario                                  | Result                              |
| ----------------------------------------- | ----------------------------------- |
| One 512 MiB build                         | 517 ms                              |
| Two concurrent 512 MiB builds (2 workers) | 578 ms wall; 547 ms and 488 ms each |
| Event-loop delay during the two builds    | max 7.44 ms                         |

Two builds in two workers run in parallel at almost no cost to each other: wall time grew 12 % for twice the work.

The lifecycle tests also verified:

- a full queue → `disk_preparation_busy`;
- the per-user limit;
- joining a running build takes no queue room;
- two administrators get one build.

## 32. Event-loop measurements

| Build                         | Event-loop delay p99 | max      | Main-thread RSS growth |
| ----------------------------- | -------------------- | -------- | ---------------------- |
| Synthetic 512 MiB             | 13.1 ms              | 16.1 ms  | —                      |
| `104mb-dos622ita`             | —                    | 17.97 ms | 15.8 MB                |
| Two concurrent 512 MiB builds | —                    | 7.44 ms  | —                      |

The assessment's main-thread PoC reached a p99 of 69 ms with 8 builds. M2 runs inflation in workers only: the main
thread does reads and message passing.

## 33. Memory measurements

- **W98 build** through the API (`disk-fixtures-deflate`): peak RSS growth of the test process **43 MB** for a 791 MB
  compressed entry; **103 MB** for the ISO; **51 MB** for dos622. Each figure includes the worker and the SFTP buffers
  in the same process **[verified-real]**.
- **Synthetic benchmark:** see §30.
- **Indexes:** 25 KB, 2.0 MB and 6.5 MB for the three real images. The worst case allowed is 32 MiB each and 64 MiB
  in all.
- **Segment cache:** bounded by its reservation, with `keptBytes` equal to the memory used, and 0 after close
  **[verified-synthetic]**.

## 34. Diskless architecture verification **[source, verified-synthetic]**

- **No writes.** No M2 module imports `fs` for writing. `workers.ts` reads only the committed `.wasm` (`readFileSync`).
  The worker gets its module as data and uses no file system.
- **No persistence.** Indexes, windows and segments live in memory, and nothing is persisted.
- **Container.** The API stays read-only, with no new volumes (`compose.yaml` unchanged). The runbook checks that
  `/tmp` is unchanged during a build **[not verified on MARS]**.
- **Fixtures.** The real-fixture test checks that the images are unchanged.

## 35. Fuzzing results and limitations **[verified-synthetic]**

The fuzz test in `deflate-index.test.ts` takes a seeded number of cases (`EMUCAT_FUZZ_SEED`, default 20261129;
`EMUCAT_FUZZ_CASES`, default 150).

- **Input:** 512 KiB of data compressed at level 6.
- **Mutations:** bit flips (1–4), truncation, byte insertion, and deletion of 1–64 bytes.
- **Required outcome:** a build either refuses with a typed code (`disk_deflate_invalid`, `disk_entry_integrity`,
  `disk_index_gap_exceeded`, `disk_index_too_large`), or succeeds and then reads back **exactly** the original data.
- **Result:** 150 cases, 0 crashes, 0 hangs, 0 unexpected errors. Every outcome was typed.

Limitations: the fuzzing is bounded and seeded, not coverage-guided. It mutates compressed data, not the WASM ABI. The
ABI is only called by the committed worker.

## 36. Before-and-after regression evidence

- **API, on M1 (`acf1634`).** The M2 regression test "explores the extensionless deflated disk" was run against a
  temporary worktree of `acf1634` (removed afterwards). It fails: `GET /access` does not exist, so the response fails
  `diskAccessSchema` parsing; opening the image directly returns `422 disk_deflated_too_large`, which is exactly
  what the project owner saw. On M2 the same test passes: 409 `disk_preparation_required`, preparation, then
  `raw / mbr / fat16` and the guest root.

- **Web.** "explores an extensionless deflated disk" drives a 409 `disk_preparation_required` response through
  preparing to partitions. M1's web code had no handling for that code: it would show the refusal text.
- **The M1 assertion that changed.** `disk-explorer.test.ts` "reads a small deflated image in memory… and asks for a
  large one to be prepared" now expects 409 `disk_preparation_required` where M1 expected 422
  `disk_deflated_too_large`.

## 37. Complete test results

Run locally on Windows 11 with MariaDB in Docker, on the final tree:

| Suite                                    | Result                                                       |
| ---------------------------------------- | ------------------------------------------------------------ |
| `packages/contracts`                     | 456 passed                                                   |
| `apps/deployer`                          | 51 passed                                                    |
| `apps/web` (32 files)                    | 666 passed                                                   |
| `apps/api` (55 files)                    | 51 files passed, 4 skipped (gated); 1,331 passed, 40 skipped |
| `apps/agent` (cargo test)                | 26 suites, 619 passed, 0 failed, 27 ignored                  |
| `pnpm lint`                              | passed                                                       |
| `pnpm check`                             | passed                                                       |
| Real fixtures (`EMUCAT_DISK_FIXTURES=1`) | `disk-fixtures-deflate.test.ts` passed; integrity unchanged  |
| Benchmarks (`EMUCAT_DEFLATE_BENCH=1`)    | `deflate-bench.test.ts` passed                               |

The skipped API files are the gated real-fixture, real-fixture-archive, Deflate-fixture and benchmark files, which
were each run separately with their flag.

## 38. CI results

The `gh` CLI is not installed here, so GitHub Actions results were not read. A new job, `deflate-wasm`, runs
`node apps/api/scripts/build-deflate-wasm.mjs --check` with Rust 1.99.0. Locally:

- `--check` passed for both WebAssembly modules;
- `pnpm lint` (ESLint, Prettier, rustfmt, clippy) and `pnpm check` passed.

**CI status after the push is unverified, and is for the project owner to confirm.**

## 39. Production image build results

Built locally with Docker Desktop on the final tree (not on Mars, not pushed to a registry):

| Image / target                   | Result                                                                               |
| -------------------------------- | ------------------------------------------------------------------------------------ |
| `api.Dockerfile --target verify` | Built. Contracts 20 files / 456 passed; disk and Deflate suites 9 files / 194 passed |
| `api.Dockerfile` (production)    | Built, 400 MB. `test -s` of both WASM modules passed; runs as `node` (uid 1000)      |
| `web.Dockerfile`                 | Built, 93.4 MB                                                                       |

In the production image `wasm/deflate-index.wasm` is 65,824 bytes with sha256
`cf3be268926501bdee647dbf627d9093543e41706c82830b766a60b804c4d303`, identical to the committed module, and the
Rust sources (`deflate-wasm/`) are absent.

## 40. Deployment impact matrix

See the [MARS runbook](../runbook-0063-mars.md#1-what-this-release-changes-on-a-host).

| Change             | Impact                                                        |
| ------------------ | ------------------------------------------------------------- |
| API and web images | Rebuilt                                                       |
| `api.Dockerfile`   | Two more `verify` tests, and the new `.wasm` asserted present |
| `.dockerignore`    | Excludes the crate                                            |
| Configuration      | Four optional variables                                       |
| Database migration | None                                                          |
| Tooling            | None                                                          |
| Compose            | None                                                          |
| Agent or protocol  | None                                                          |

## 41. Mars deployment runbook

[docs/runbook-0063-mars.md](../runbook-0063-mars.md):

- §2: pre-checks;
- §3: `emucatctl update`;
- §4: post-checks, including the `.wasm` hash;
- §6: resources.

## 42. Mars acceptance checklist

Runbook §5, **Scenario A first**: the DOS 6.22 disk without an extension, steps A1–A11, from discovery to archive
integrity. Then B (a large image: Prepare and Stop), C (not a disk), D (M1 paths unchanged), E (two administrators),
F (themes) and G (logs).

## 43. Rollback runbook

Runbook §7: `emucatctl rollback-app --to <previous>`. There is no migration, nothing is persisted, and the variables
are ignored by older releases.

## 44. Prospective Moon promotion instructions

Runbook §8. Not done here: promote the M1 → M2 → M3 train after a cumulative acceptance on MARS. The project owner
merges `develop` into `main` and runs `emucatctl update` on MOON.

## 45. Known limitations

- **First exploration costs a full read** of the compressed entry. Over a 100 Mbit/s link, the W98 VHD would take
  about 66 s (assessment). Indexes are lost on restart, after 900 s idle, or under cache pressure.
- **The head probe reads up to 4 MiB of compressed input,** even when the entry is smaller, so small entries such as
  dos622 are read about twice. This costs bandwidth, not correctness.
- **Polling is every second.** There is no push channel.
- **Only Deflate (method 8)** is supported. Other methods remain `disk_format_unsupported`.
- **Indexes are per server process.** Two API replicas would each build their own.
- **No CRC re-verification on random reads** after the build: a decode error is caught, a silent bit flip in the
  repository after indexing is not, as with M1's Stored path.
- **Not explorable yet [deferred]:** VMDK and VHDX (M3), and nested archives inside guest filesystems.

## 46. Remaining risks

- **MARS.** Nothing here ran on MARS. The NAS link speed, the CPU and the memory pressure are unknown
  **[not verified on MARS]**.
- **Builds of different images.** Two at a time hold two SFTP connections and two workers. Under the 1 GiB limit this
  leaves margin, but it was not measured on the deployment host.
- **zlib-rs** is a young implementation, pinned exactly and reproducibly built. A behaviour bug in it would surface as
  a verification failure, never as wrong data, because of the CRC-checked build.

## 47. Recommendations for M3

- Add VMDK (stream-optimized and monolithic) and VHDX through the same `EntrySource` and virtual-disk seams.
- Consider having the agent **store** disk-like files, by structure rather than extension, for new versions. The
  assessment's seekable option removes the first full read.
- Measure on MARS the preparation of the real VMs, and tune `readAhead` for the NAS.
- Consider a lighter head probe: read until the head is inflated, not a fixed 4 MiB.

## 48. Git commits and final repository state

M2 is committed on `develop`, on top of M1 (`acf1634`), by `david`, in logical commits:

| Commit    | Subject                                                                                    |
| --------- | ------------------------------------------------------------------------------------------ |
| `9184de9` | build(api): Deflate index engine, zlib-rs in reproducible WebAssembly (decision 0063)      |
| `6f12f5a` | feat(api): indexed random access to large Deflated entries (decision 0063)                 |
| `91efe07` | feat(api): disk preparations, index cache and routes; structural disk detection            |
| `1fdf445` | feat(web): Explore as disk image, and preparing large Deflated images                      |
| `b9462d3` | test: Deflate engine, preparations, the extensionless disk end to end, real images         |
| `9f468eb` | docs: large Deflated disk images (decision 0063), M2 report and MARS runbook               |

A last docs commit fills this section. Everything was pushed to `origin/develop` as a normal fast-forward, with no
force-push. `main` and `origin/main` are unchanged at `79981c5`. Nothing was merged into `main`, and nothing was
deployed to Mars or Moon. No fixture, guest data, credential or assessment archive is in the repository; the only
binary added is the 65,824-byte `deflate-index.wasm`, which CI rebuilds and compares.
