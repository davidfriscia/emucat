# EmuCat — M1: Disk Image Explorer foundation — report

Markers used throughout: **[verified]** observed in this session by running it; **[source]** concluded from reading the
code; **[design]** a decision of this milestone; **[proposed]** an operational procedure not yet run; **[unverified]**
deployment behaviour that cannot be run from here; **[limit]** a remaining limitation. Measurements are from the
Windows 11 workstation (14 cores, 16 GB) and Docker Desktop's Linux VM (WSL 2), never from MARS or MOON.

## 1. Executive summary

M1 lets an administrator browse what a VM's disk images hold, from Archive Explorer, without restoring the version or
downloading the image ([decision 0062](../decisions/0062-disk-image-explorer.md)). The server reads the image **where it
lies in the repository**, through its own SFTP connection, a few kilobytes to a few megabytes at a time, and never
writes anything.

- **Sources:** stored ZIP entries and TAR/OVA members are read in place; Deflated ZIP entries up to 16 MiB (64 MiB in
  all) are inflated into memory and checked against their CRC-32 first; larger Deflated entries are refused
  (`disk_deflated_too_large`, the M2 seam).
- **Formats:** RAW (floppies, extensionless 86Box disks), VHD fixed and dynamic, QCOW2 v2/v3 (compressed clusters
  included), VDI fixed and dynamic. VMDK and VHDX are recognized and refused.
- **Partitions:** MBR with EBR chains, GPT with its backup, superfloppy, optical.
- **Filesystems:** FAT12/16/32 and ISO 9660/High Sierra/Joliet/Rock Ridge in TypeScript; NTFS through the `ntfs` Rust
  crate compiled to a reproducible 153 KiB WebAssembly module, run in at most two bounded worker threads.
- **Interface:** disk images expand in Archive Explorer's tree into partitions and folders; guest files open in the
  existing viewers and download; the Info panel shows guest, filesystem, partition and disk facts; guest files are
  never called "verified" (`integrityScope: 'guest-none'`).
- **Validation:** all seven real images of the acceptance set were read through the API, SFTP and a virtual ZIP64
  archive, and every reference value of 7-Zip and libguestfs (directory counts, sizes, SHA-256) matched **[verified]**;
  the images were byte-for-byte unchanged afterwards (size, modification time and SHA-256 identical). Typical costs: a disk summary 22–59 ms and
  139–590 KB read from images of 1.4 MB to 7.1 GB; Windows 7 `winsxs` (6,477 entries) 161 ms and 4.9 MB.
- **A real defect found and fixed during testing:** a reused open disk did not notice that its archive had been
  replaced in the repository; it now revalidates (one SFTP `STAT`, at most once a second) and answers
  `archive_changed`.
- **Deployment:** API and web images only; one Dockerfile line; no migration, configuration, Compose, tooling or agent
  change. Nothing was deployed. **Recommendation:** do not promote M1 alone to MOON; follow the M1 → M2 → M3 train
  (§61).

## 2. Milestone scope

In scope and done: the random-access source layer, the bounded block cache, disk sessions, the four formats, the
partition schemes, the three filesystem families, the NTFS WebAssembly worker, five read-only API routes and their
contracts, Archive Explorer and file-viewer integration, typed errors, the resource policy, the tests listed in
§41–§50, the real-fixture validation, Linux production-like validation, decision 0062, documentation, the MARS
runbook and this report.

Not in scope and not implemented (M2 and later): an indexed Deflate source, zran checkpoints, ESI, preparation jobs,
VMDK, VHDX, differencing disks, backing chains, ext2/3/4, exFAT, UDF, LZNT1-compressed NTFS data, alternate data
streams, following reparse points or links, guest search. `entry-source.ts` names the seam (§62).

## 3. Repository baseline [verified]

| Item                        | Value                                                                        |
| --------------------------- | ---------------------------------------------------------------------------- |
| Repository                  | `C:\Users\david\src\emucat`, remote `git@github.com:davidfriscia/emucat.git` |
| Branch                      | `develop`, clean, up to date with `origin/develop` at the start              |
| Baseline (`origin/develop`) | `33ce21402d20ae63511b94ed8fd32d498518a954` (M0.2)                            |
| `origin/main`               | `79981c5f49c1fd820572bf3c28915a511533d9a4` (unchanged by this session)       |
| Newest decision before M1   | 0061 (ZIP64 duplicate records), so this one is **0062**                      |
| Newest migration            | `0021_server_repository_access` (unchanged)                                  |
| Node.js, pnpm               | 22.22.3 (fnm), pnpm from `packageManager`                                    |
| Rust for the WebAssembly    | 1.99.0 with `wasm32-unknown-unknown`, in Docker (`rust:1.99.0-bookworm`)     |

## 4. Assessment evidence reviewed

`C:\Users\david\emucat-assessments\disk-image-explorer` and `…\seekable-deflate` (read, not modified) **[verified]**:

- The Disk Image Explorer feasibility PoC: format, partition and filesystem probes of the seven images; the 7-Zip
  26.00 listing (`verify-7z.json`) and the libguestfs 1.48/ntfs-3g references used as independent truth (§39).
- The seekable-Deflate assessment: why a large Deflated entry cannot be read at random, the zran checkpoint design,
  its memory cost; this is M2's input, used here only to place the seam and to set the 16 MiB in-memory limit.
- The assessment's Docker image `emucat-assess-diskref:local` (qemu-utils, dosfstools, mtools, gdisk, genisoimage,
  ntfs-3g, libguestfs), reused to generate the synthetic fixtures (§41).

## 5. Architectural decisions [design]

Recorded in decision 0062. In short: read on the server, in place, through exact-read `ByteSource` layers carrying a
cancellation signal and a read budget; never mount, convert, extract, cache on disk or run an external command; name
guest entries only by the names the server listed (never by offsets); NTFS through a reviewed crate in WebAssembly
rather than a new TypeScript NTFS or a native addon; every growing allocation reserved against a global budget; guest
files never "verified".

## 6. PoC reuse and productionization [source]

The PoC (`…\disk-image-explorer\poc`: `poc.mjs`, `lib/`, a first `ntfs-wasm` crate, the 7-Zip and libguestfs
reference scripts) was read, not copied. What carried over: the layering it proved (SFTP → archive entry → container
decoder → partition slice → FAT/ISO/NTFS → file), the choice of the `ntfs` crate in a `worker_thread` with a host
`read` import (its module was 146 KB; M1's is 156,445 bytes, with a stat/read ABI and pinned, reproducible builds),
its finding that a small Deflated image can be inflated whole and a large one cannot be read at random, and its
reference values. What was written anew for production **[design]**: exact reads that fail instead of returning
short buffers; read budgets per operation and memory reservations against global budgets; step limits on every
chain and table walk; typed error codes without guest data; open-disk sessions with identity, revalidation and
cleanup; the worker's memory, heap and time limits with termination and restart; the contracts, routes and
interface. The PoC's measurements (peak RSS at most 108 MB, cache at most 3.7 MB, NTFS heap at most 6.8 MB) were
assessment figures; M1's own are in §40 and §52.

## 7. Random-access source architecture [source]

`apps/api/src/disk/io.ts` defines `ByteSource` (`sizeBytes`, `read(offset, length, context)`, `close`) and
`ReadContext` (`signal`, `budget`). `ReadBudget` counts bytes and reads of one operation (`disk_read_budget_exceeded`
beyond); `MemoryBudget` hands out reservations (`disk_resource_limit` when refused). A read outside a source, or a
short read from below, is a typed `*_malformed` error of that layer. The chain is: archive reader → entry source →
block cache → virtual disk → partition slice → filesystem.

## 8. Stored ZIP source [source, verified]

`entry-source.ts`: for method 0 the source is the entry's data range after its local header, whose length fields are
checked against the central directory's (the local header is read once). Validated by `disk-explorer.test.ts`
(`zip-stored`) and by all seven real images inside virtual ZIP64 archives (§40).

## 9. TAR/OVA source [source, verified]

A TAR or OVA member is its data range as the archive index located it (decision 0057's TAR endings). Validated by
`disk-explorer.test.ts` (`tar-member`, an OVA holding a RAW disk). A VMDK inside an OVA is reached and then refused as
a format (`disk_format_unsupported`), see §63.

## 10. Small Deflate source [source, verified]

A Deflated entry whose uncompressed size is at most 16 MiB is inflated whole, under a 64 MiB global reservation,
with the inflated length and CRC-32 checked before any byte is used (`zip-deflated-memory`, summary integrity
`entry-crc`). A larger one is refused before anything is read: `disk_deflated_too_large` (422). Verified by
`disk-explorer.test.ts` (a Deflated floppy browsed; a 17 MiB Deflated image refused) and the E2E test (§50).

## 11. Cache architecture [source, verified]

`BlockCache` (`io.ts`): 64 KiB aligned blocks, LRU, at most 8 MiB per open disk and 64 MiB in all, each block a
reservation from the global budget; concurrent reads of the same block share one fetch; a cached block still counts
against the operation's read budget, so a malicious layout cannot loop over the cache. Reads of four blocks (256 KiB)
or more go around the cache (`DIRECT_BLOCKS`). A repeat summary of a real image reads 0 bytes (§46) **[verified]**.

## 12. Disk session lifecycle [source, verified]

`session.ts`: an open disk keeps the archive reader, entry source, cache, partition table, opened filesystems and
recent listings. Keyed by user, version, archive identity, view and path. Closed 60 s after its last request, 10 min
after it opened, or as the least recently used when a fifth opens. A reused disk whose SFTP connection was lost is
reopened once. Verified: reuse reads 0 bytes and keeps one connection; the idle close releases the connection
(`disk-explorer.test.ts`), and the E2E test ends with no connection or handle open (§50).

## 13. Archive identity and cache safety [source, verified]

The key includes repository, archive key, size, SHA-256 and modification time. A reused disk re-`STAT`s its archive
at most once a second (`sessions.revalidateMs`); a different size or time is `archive_changed` (409), and the disk is
closed and the archive index evicted. **This was a defect found by the test written for it**: before the fix, a disk
opened before the archive was replaced went on serving the old bytes. The test replaces the archive with same-size
content and a later time **[verified]**.

## 14. Disk detection [source]

`formats/index.ts` decides from bytes only: VHD footer (`conectix` at the end, or at 0 for a dynamic copy), QCOW2
magic, VDI signature, VHDX (`vhdxfile`) and VMDK (`KDMV`, descriptor) refused; anything else is RAW. Then
`partitions.ts` and `fs/probe.ts` decide the scheme and filesystems; a RAW file with none is `disk_not_recognized`,
and stays a plain file. The web offers disk browsing by name (`isDiskImageCandidate`) or on request for any binary
file of at least 64 KiB; the name never decides what the server reads.

## 15. RAW support [verified]

RAW hard disks with MBR, floppies (superfloppy FAT12) and extensionless 86Box images (fixture 4, `104mb-dos622ita`) are
read directly. Synthetic `fat16-mbr.img`, `floppy.img`, `fat32-gpt.img`, `ebr.img`, `ntfs-mbr.img`, the ISO images;
real fixtures 1–4.

## 16. VHD support [verified]

Fixed and dynamic: footer and dynamic header checked (bad checksum: warning), BAT bounded by `maxTableEntries`,
sector bitmaps honoured (an unallocated sector reads as zeros). Differencing (type 4) is `disk_feature_unsupported`.
Synthetic `fat16-fixed.vhd`, `fat16-dynamic.vhd`, `empty.vhd`; real fixture 5 (86Box Windows 98 SE, FAT32).

## 17. QCOW2 support [verified]

v2 and v3: L1 bounded, L2 tables cached (8 MiB per disk, reserved), standard and compressed clusters (raw Deflate,
bounded output), zero clusters; refused: backing file (`backing.qcow2`), encryption, external data file, extended L2,
zstd, unknown incompatible bits. Synthetic `fat16-v2.qcow2`, `fat16-v3-4k.qcow2` (4 KiB clusters),
`fat16-compressed.qcow2`, `ntfs.qcow2`; real fixture 6 (QEMU Windows XP, NTFS).

## 18. VDI support [verified]

Fixed and dynamic, block map bounded, unallocated blocks read as zeros; differencing refused. Synthetic
`fat16-fixed.vdi`, `fat16-dynamic.vdi`; real fixture 7 (VirtualBox Windows 7, NTFS, 7.1 GB image of a 25 GB disk).

## 19. Partition support [verified]

MBR (four primary, the EBR chain with loop and step limits, at most 128 partitions), protective MBR then GPT (header
CRC, entry-array CRC, backup header when the primary is damaged), superfloppy, optical (ISO 9660 at sector 16), and
`whole` when there is no table. Partitions past the disk's end are kept, truncated, with a warning. Synthetic
`ebr.img` (logical partitions), `fat32-gpt.img`; malformed loops and overlaps in `disk-malformed.test.ts`.

## 20. FAT support [verified]

FAT12/16/32 from the boot sector, geometry cross-checked; long names with checksums; 8.3 names in CP437 with the NT
lower-case flags; FAT read in 64 KiB chunks; cluster chains checked for loops and range; directories over 2 MiB
refused; deleted entries and volume labels skipped. Real fixtures 1, 2, 4 (FAT16, FAT12) and 5 (FAT32).

## 21. ISO, High Sierra, Joliet and Rock Ridge support [verified]

Primary and supplementary descriptors, High Sierra's own layout (fixture 3), Joliet UCS-2 names, Rock Ridge `NM`,
`PX`, `TF`, `SL` (shown, never followed), SUSP `CE` continuations bounded, multi-extent files, directories over 4 MiB
refused. Synthetic `cd-plain.iso`, `cd-joliet.iso`, `cd-rr-joliet.iso`; real fixture 3 (High Sierra CD).

## 22. NTFS support [verified]

Through `ntfs` 0.4.0: boot sector, `$MFT`, index roots and allocations, `$FILE_NAME` (Win32 and DOS names), `$DATA`
resident and non-resident, `$STANDARD_INFORMATION` times and attributes. Hidden at the root: `$MFT`, `$LogFile` and the
other system files, and `.`. Shown as `guest_entry_unsupported`: compressed, encrypted and sparse data, reparse
points; alternate data streams are not listed. Exact sizes for listings of up to 1,000 entries, the index's copy
beyond (`sizeExact: false`), exact in details. Real fixtures 6 and 7, synthetic `ntfs-mbr.img` and `ntfs.qcow2`.

## 23. NTFS WASM worker architecture [source, verified]

`fs/ntfs.ts` runs at most two `worker_threads` workers (`ntfs-worker.ts`) with `resourceLimits` (old generation 48 MB,
young 8 MB, code 16 MB, stack 4 MB) and a WebAssembly memory of at most 1,024 pages (64 MiB). The worker asks the main
thread for disk bytes through a `SharedArrayBuffer` (an 8-byte control word and a 1 MiB window) and `Atomics.wait`;
the main thread serves it from the same cached, budgeted, cancellable source as every filesystem. A call that times
out (30 s), is aborted, traps or runs out of memory terminates its worker, and the next call starts a fresh one. A
worker holds a 128 MiB reservation while alive. Verified: cancellation of a large listing in the production image
(§52): the call rejected with `cancelled`, the worker ended (`alive: false`), the volume opened again in a new worker and listed its root, as `DiskSession.filesystem()` does; worker failures in `disk-malformed.test.ts`.

## 24. WASM build and distribution [verified]

`apps/api/ntfs-wasm/` (551 lines of Rust; dependencies `ntfs =0.4.0`, `serde =1.0.229`, `serde_json =1.0.154`,
`Cargo.lock` committed) is built by `node apps/api/scripts/build-ntfs-wasm.mjs` with the toolchain pinned in
`rust-toolchain.toml` (1.99.0), `--locked`, `opt-level = "s"`, LTO, `panic = "abort"`, stripped, and remapped source
paths; natively on Linux with that toolchain, else in `rust:1.99.0-bookworm`. The result, `apps/api/wasm/ntfs-reader.wasm`
(156,445 bytes, SHA-256 `0e784715…b04080`), is committed with its hash in `src/disk/fs/ntfs-artifact.ts`; the API
refuses a module with another hash. `--check` rebuilds and compares byte for byte; a new CI job (`ntfs-wasm`) runs it.
Reproducibility **[verified]**: `node apps/api/scripts/build-ntfs-wasm.mjs --check` rebuilt the module from scratch in a
fresh `rust:1.99.0-bookworm` container at the end of the session (16 s) and printed `built 0e784715…b04080 (156445
bytes)`, equal to the committed file and to the recorded hash: "The committed NTFS reader is reproducible from its
sources." Cargo warns that `binrw` 0.11.3 (a dependency of `ntfs`) has code a future Rust will reject; with the
pinned 1.99.0 toolchain it builds, and it is noted for M3 **[limit]**. The image ships only the `.wasm`.

## 25. API endpoints [source, verified]

`apps/api/src/routes/admin-disks.ts`, under `/api/v1/admin/vms/:emulatorType/:vmName/versions/:versionId/archive/disk`:
the summary (`?view&path`), `/entries`, `/entry`, `/entry/preview`, `/entry/download`. Administrators only, `GET`
only, the same origin, session, `Sec-Fetch-Site`, `no-store`, `nosniff`, `default-src 'none'; sandbox` and
attachment headers as Archive Explorer's routes; previews and downloads share Archive Explorer's slots. Documented in
`docs/api.md`.

## 26. Shared contracts [source]

`packages/contracts/src/disk-explorer.ts`: query schemas (`guestPath` as a JSON array with every limit), the summary,
listing and details shapes, `DISK_IMAGE_NAME`, `isDiskImageCandidate`, `GUEST_LISTING_MAX_LIMIT` (1,000), and
`DISK_EXPLORER_ERROR_TEXT` (24 codes). The contracts suite (456) passes.

## 27. Guest locator security [source, verified]

A guest entry is named only by its segments, each matched against the server's own listing of its parent: at most 64
segments, 4,096 bytes, 1,024 a segment, valid UTF-8, no `/`, no control character, never `.` or `..` (400
`validation_failed` otherwise). An ambiguous match is 409 `guest_entry_ambiguous`; a name the guest stores that would
fail those rules is listed but `guest_name_unusable`. No request carries an image offset, sector, cluster, MFT record
or repository path. Verified in `disk-explorer.test.ts` (bad `guestPath`, bad partition, cross-site, non-admin).

## 28. Archive Explorer integration [verified]

`Tree.tsx` adds `partition` and `guest` rows, keyed `G\0image\0partition\0JSON(path)`; partitions labelled
"Partition 1 · FAT16 · “LABEL”" or "Whole disk · ISO 9660"; directory pages of 200 with "Show more"; Lucide
`HardDrive`/`Disc` icons; aria labels with size and ", cannot be browsed"; breadcrumbs image › partition › folders.
Refusals show the contract sentence; only `disk_busy`, `disk_timeout` and connection errors offer a retry. **One
existing assertion changed on purpose** (`apps/web/test/archive-nested.test.tsx`): `disk.img` used to be a leaf; it
is now the treeitem "disk.img, disk image" with `aria-expanded="false"`, the M1 behaviour.

## 29. File Viewer integration [verified]

`guestSource` is a `FileSource` (`origin: 'guest'`), so text, Markdown, image, PDF and hex viewers and the download
work unchanged. `DiskFacts` in the Info panel: Guest file, Filesystem, Partition, Disk image. "Stored as" is hidden for
guest files.

## 30. Integrity semantics [design]

Guest filesystems record no file checksums, and the archive's CRC-32 and the manifest's SHA-256 cover the image as a
whole, so a guest file is never "verified". `integrityScope: 'guest-none'`; a whole read is `complete` ("The whole file
was read from the disk image. A guest filesystem records no checksum, so it is not verified."), otherwise `partial`; a
finished download says "Saved from the disk image (its filesystem records no checksum).". The disk summary says what
was proven of the image: `selective` or `entry-crc`.

## 31. Error taxonomy [source]

| Status | Codes                                                                                                                                                                                                                                                                                                     |
| ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 400    | `validation_failed` (bad `guestPath`, partition, kind, offset)                                                                                                                                                                                                                                            |
| 404    | `partition_not_found`, `guest_entry_not_found`                                                                                                                                                                                                                                                            |
| 409    | `guest_entry_ambiguous`, `guest_entry_not_file`, `guest_entry_not_directory`, `disk_session_expired`, `archive_changed`                                                                                                                                                                                   |
| 422    | `disk_not_recognized`, `disk_format_unsupported`, `disk_feature_unsupported`, `disk_malformed`, `partition_table_malformed`, `filesystem_*`, `disk_deflated_too_large`, `disk_read_budget_exceeded`, `guest_directory_too_large`, `guest_path_too_deep`, `guest_entry_unsupported`, `guest_name_unusable` |
| 502    | `disk_worker_failed`                                                                                                                                                                                                                                                                                      |
| 503    | `disk_busy`, `disk_resource_limit`                                                                                                                                                                                                                                                                        |
| 504    | `disk_timeout`                                                                                                                                                                                                                                                                                            |

Messages hold no guest data (no names, paths or contents); the web shows only the contract sentences.

## 32. Resource limits [design, verified]

`apps/api/src/disk/policy.ts`, as in decision 0062: capacity 2 TiB; tables 4 Mi entries; QCOW2 L2 cache 8 MiB a disk;
128 partitions and EBR steps; 20,000 directory entries; 64 segments / 4,096 bytes; 1 MiB a read; 32 MiB and 4,096
reads an operation; 2 concurrent, 8 queued; 2 NTFS workers; 60 s an operation, 30 s an NTFS call; FAT directory
2 MiB, ISO directory 4 MiB; cache 64 KiB blocks, 8 MiB a disk, 64 MiB all; Deflated 16 MiB each, 64 MiB all; metadata
32 MiB; 4 open disks, 60 s idle, 10 min age. Tests that exceed each limit are in `disk-malformed.test.ts`,
`disk-synthetic.test.ts` and `disk-explorer.test.ts` (§44).

## 33. Global memory accounting [design]

Worst case of the disk path, all at its limit at once: cache 64 MiB + Deflated entries 64 MiB + metadata 32 MiB +
2 workers × 128 MiB = 416 MiB; beside Archive Explorer's own (index cache 64 MiB, previews about 200 MiB) about
680 MiB of the API container's 1 GiB. Measured in the production image (§52): the probe process peaked at 208 MB RSS while listing Windows 7 `winsxs`, and every budget was back at 0 bytes at the end.

## 34. Cancellation and cleanup [verified]

The request's `AbortSignal` (client gone, timeout) reaches every read: SFTP reads stop, a pending NTFS call
terminates its worker, reservations are released in `finally`. Verified: `disk-explorer.test.ts` destroys a raw socket
mid-listing with reads held, and checks that the operation slot, the reservations and the handles are released and the
next request works; the browser test closes the dialog mid-read (`net::ERR_ABORTED`); the E2E test ends with zero
connections and handles; the production probe aborts NTFS listings in their workers on two real images and finds every reservation released (§52).

## 35. Security analysis [source, verified]

- **Input is hostile.** Every field read from an image is bounded before use; every chain and table walk has a step
  limit; every structure that grows is reserved; NTFS parsing runs in WebAssembly in a worker with memory, heap and
  time limits, so a crate bug is a terminated worker, not a crashed API. `disk-malformed.test.ts` (§42) exercises it.
- **No path from a request to the repository or the image's offsets** (§27).
- **Read-only:** no write call exists in the disk code; the SFTP session opens the archive read-only; no temporary
  file (§47); no external command (`child_process` is not imported under `src/disk`) **[source]**.
- **No guest data in logs:** error messages are codes; the two info logs ("Disk image opened", "Guest file
  downloaded") carry the version id, format, scheme, partition id, counts and byte sizes, never a guest name, path
  or content **[source]**. The archive is opened with SFTP flag `r` (`openReader`) **[source]**.
- **Browser:** guest bytes are served with `default-src 'none'; sandbox`, `nosniff`, attachment; same-origin only;
  nothing stored (`localStorage` holds only `emucat.*` UI keys, checked in the E2E and browser tests).
- **Administrators only**, checked per request; non-admin and cross-site refused (tests).

## 36. Supported-format matrix

| Layer       | Supported                                                           | Recognized and refused                                                                        |
| ----------- | ------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Source      | ZIP stored; TAR/OVA member; ZIP Deflated ≤ 16 MiB                   | ZIP Deflated > 16 MiB; other methods                                                          |
| Format      | RAW; VHD fixed/dynamic; QCOW2 v2/v3 (compressed); VDI fixed/dynamic | VMDK, VHDX; VHD/VDI differencing; QCOW2 backing, encryption, external data, extended L2, zstd |
| Partitions  | MBR + EBR; GPT (+ backup); superfloppy; optical; whole              | —                                                                                             |
| Filesystems | FAT12/16/32; NTFS; ISO 9660, High Sierra, Joliet, Rock Ridge        | exFAT, ext2/3/4, UDF (named, not read)                                                        |
| NTFS data   | Resident, non-resident                                              | Compressed, encrypted, sparse-only, reparse points; ADS not listed                            |

## 37. Real fixture inventory [verified]

| #   | Image                                                 | Emulator   | Format, scheme, filesystem | Size          |
| --- | ----------------------------------------------------- | ---------- | -------------------------- | ------------- |
| 1   | `3ds_v02/3ds.img`                                     | 86Box      | RAW, MBR, FAT16            | 263,725,056   |
| 2   | `3ds_v02/floppy_1.44mb.img`                           | 86Box      | RAW, superfloppy, FAT12    | 1,474,560     |
| 3   | `486-dos622ita/Microsoft-Programers-Library-v1.3.iso` | 86Box      | RAW, optical, High Sierra  | 600,610,816   |
| 4   | `486-dos622ita/104mb-dos622ita` (no extension)        | 86Box      | RAW, MBR, FAT16            | 109,051,904   |
| 5   | `w98se_vs97/w98_hd0.vhd`                              | 86Box      | VHD, MBR, FAT32            | 1,153,376,256 |
| 6   | `qemu-winxp/winxppro_15g.qcow2`                       | QEMU       | QCOW2, MBR, NTFS           | 1,631,518,720 |
| 7   | `Windows 7 x86/Windows 7 x86-disk001.vdi`             | VirtualBox | VDI, MBR, NTFS (p2)        | 7,111,442,432 |

None is committed. No emulator process was running during the session (checked before and after).

## 38. Original fixture integrity verification [verified]

Size, modification time and SHA-256 of each image were recorded before any test opened it, and again at the end:

| #   | Size (bytes)  | Modified (UTC)               | SHA-256 before and after |
| --- | ------------- | ---------------------------- | ------------------------ |
| 1   | 263,725,056   | 2026-03-26T14:04:03.0128130Z | `5e73b305…a41a`, equal   |
| 2   | 1,474,560     | 2026-03-26T06:40:34.6457654Z | `8ee6fe50…34bd1`, equal  |
| 3   | 600,610,816   | 2026-03-29T22:26:58.1888531Z | `910dd5ea…c6933`, equal  |
| 4   | 109,051,904   | 2026-03-30T20:56:13.4971115Z | `3f3442e7…a8080`, equal  |
| 5   | 1,153,376,256 | 2026-04-11T20:34:12.0438490Z | `6863ac9c…586f6`, equal  |
| 6   | 1,631,518,720 | 2026-03-18T23:03:19.8056469Z | `26b9466a…2f7f7`, equal  |
| 7   | 7,111,442,432 | 2026-04-10T12:27:31.8635810Z | `b7f1fc7e…44b6e`, equal  |

Recorded with PowerShell `Get-FileHash -Algorithm SHA256` and `Get-Item` before the first test, and again after
every test, the Linux probe (which mounted three of them read-only) and the archive-backed run. Size, time and hash
are identical for all seven. Every test opens them with flag `r`; `disk-fixtures.test.ts` also checks size and
time around its own run. No emulator process (86Box, QEMU, VirtualBox) was running before or after.

## 39. Independent correctness comparisons [verified]

`apps/api/test/disk-references.ts` holds, per fixture, what 7-Zip 26.00 and libguestfs 1.48/ntfs-3g read: directory
entry counts (e.g. fixture 1 `DOS`: 123) and file sizes and SHA-256 (e.g. `COMMAND.COM`: 54,645 bytes,
`65fa71b0…6110`). `disk-fixtures.test.ts` (28 tests, one per reference item and layout, all passed in 1.1 s) compares EmuCat's readers on the files directly; the
synthetic suite compares with `reference.txt`, written by mtools, isoinfo, guestfish and qemu-img. Every value
matched.

## 40. Archive-backed real fixture validation [verified]

`disk-fixtures-archive.test.ts` puts each real image at the root of a **virtual** stored ZIP64 archive (its bytes
produced on read, the CRC-32 and SHA-256 streamed, so nothing is copied), registers it as a version in a real SFTP
repository, and reads every reference item through the API. **7 of 7 passed.** Measured (bytes read from the image):

| #   | Summary          | Listing                                                                      | Files                                                                                 |
| --- | ---------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| 1   | 59 ms, 139,708 B | `DOS` 9 ms, 128 KiB                                                          | `COMMAND.COM` (54,645 B) 5 ms, 128 KiB                                                |
| 2   | 28 ms, 164,309 B | root 4 ms, 0 B (cached)                                                      | `MOUSE.EXE` 6 ms, 0 B                                                                 |
| 3   | 25 ms, 170,512 B | root, `BOOKS` 6 ms, 64 KiB each                                              | —                                                                                     |
| 4   | 22 ms, 197,072 B | `DOS` 8 ms, 256 KiB                                                          | `QBASIC.EXE` (194,663 B) 9 ms, 256 KiB                                                |
| 5   | 26 ms, 205,256 B | `WINDOWS` 16 ms, 768 KiB                                                     | `EXPLORER.EXE` (180,224 B) 9 ms, 320 KiB; `SETUPLOG.TXT` (116,008 B) 46 ms, **3 MiB** |
| 6   | 29 ms, 328,155 B | `WINDOWS` 164 ms, 3.4 MiB; `system32` (1,902) 82 ms, 4.7 MiB                 | `explorer.exe` (1,036,288 B) 26 ms, 1.06 MiB                                          |
| 7   | 34 ms, 590,494 B | `System32` (2,851) 38 ms, 0.7 MB; `winsxs` (6,477) 161 ms, 4.9 MB, 225 reads | `explorer.exe` (2.6 MB) 73 ms                                                         |

A second summary of every image read 0 bytes. `SETUPLOG.TXT` on fixture 5 read 3 MiB for 116 KB: its clusters are
scattered across the FAT32 volume, and each cache block is 64 KiB **[limit]** (§63).

## 41. Synthetic fixture coverage [verified]

`apps/api/test/fixtures/disk/` holds 21 gzipped images (2.0 MB in all) made by `generate.sh` with independent tools,
and `reference.txt`. `disk-synthetic.test.ts` (22 tests) reads every one through each format, scheme and filesystem,
including long names, CP437 and UTF-8 names, deep paths, multi-cluster files, Joliet and Rock Ridge names, NTFS
resident and non-resident data, and the refused VMDK, VHDX and backing QCOW2.

## 42. Malformed-input tests [verified]

`disk-malformed.test.ts` (25 tests): truncated and lying headers of every format; BAT, L1, L2 and block-map
entries pointing outside the image; compressed QCOW2 clusters that inflate beyond their cluster; EBR loops and
overlong chains; GPT with bad CRCs (backup used) and both bad; FAT cluster loops and chains leaving the volume; ISO
`CE` loops and directories pointing outside; NTFS with a corrupted boot sector and MFT records. Each one ends in its
typed error, within its budget, without a hang, and the next request succeeds.

## 43. Security regression tests [verified]

In `disk-explorer.test.ts`: non-administrator (403), another site (403), `guestPath` with `..`, `.`, `/`, a control
character, too many segments, too many bytes, not JSON (400), an unknown partition (404), an unsupported kind (400);
the E2E test checks requests stay same-origin, no image is downloaded whole, and nothing but `emucat.*` is stored.

## 44. Resource-limit tests [verified]

A 17 MiB Deflated image refused (422); directory-entry, path-depth, read-budget and table-size limits exceeded with
crafted images (`disk-malformed`, `disk-synthetic`); bytes read far below the image size for every operation
(`disk-explorer`); the open-disk limit and idle close (`disk-explorer`).

## 45. SFTP integration results [verified]

`disk-explorer.test.ts` and `disk-fixtures-archive.test.ts` run against the test SFTP server of `test/sftp-server.ts`
(real `ssh2` protocol, counting connections, handles and bytes): one connection per open disk, reused; handles closed
on idle, on abort and at the end. The disk E2E test uses the same SSH/SFTP server (the `ssh2` protocol
implementation over TCP) behind the real API, Vite and Edge (§50). `pnpm test:sftp` exercises only the agent's
SFTP code, which M1 does not change: **151 passed, 0 failed** (30 + 100 + 21, real OpenSSH in Docker, including the
ZIP64 archive beyond 4 GiB), 290 s.

## 46. Performance measurements [verified, env]

See §40 for the real images through SFTP, and §52 for the production image on Linux (Windows XP `system32`, 1,902 entries: 105 ms cold, 31 ms warm, 4.98 MB read; Windows 7 `winsxs`, 6,477 entries: 207 ms cold, 143 ms warm, 4.9 MB read; NTFS worker start and first listing: 78 ms; event-loop delay p99 33 ms). These are
local measurements; they say nothing about MARS's NAS latency **[unverified]**.

## 47. No-temporary-file verification [verified]

Three independent checks:

1. **API, every operation** (`disk-explorer.test.ts`, "writes nothing anywhere"): with the process's temporary
   directory redirected to a new, empty one, it runs detection, a FAT listing, an NTFS listing in its worker, a small
   Deflated floppy inflated in memory, text and hex previews, two guest file downloads, and the cancellation of an
   NTFS listing while its worker waits on the repository (which ends the worker). Afterwards the temporary directory
   is still empty, and the whole SFTP server directory (repository and staging: every name, size and modification
   time) and the API's storage root (media, notes, transfer staging) are unchanged. Passed.
2. **Production image** (§52): the probe ran with a read-only root filesystem, where any write outside `/tmp`
   fails with `EROFS`; none failed, and `/tmp` (a 64 MiB tmpfs) was empty at the end, after detection, listings,
   NTFS in workers, whole-file reads, two cancellations and two worker restarts.
3. **Browser**: the E2E and browser tests check that `localStorage` holds only `emucat.*` interface keys, and that no
   request downloads the image (`/archive/entry/download` is never called). The only file the browser saves is the
   guest file the administrator downloads, as allowed.

**[source]** `src/disk` imports no write function of `node:fs` and no `child_process`.

## 48. Frontend and accessibility tests [verified]

`apps/web/test/disk-explorer.test.tsx`: 6 tests, 6 passed: disk rows and their accessible names, partitions, guest
listings and paging, previews, Info sections, refusals and retries, keyboard expansion. The web suite as a whole: §51.

## 49. Real-browser results [verified]

`apps/web/e2e/disk-explorer.browser.test.ts` (production bundle in Edge, stand-in disk routes): 3 tests — browse,
preview, hex, download and Info; refusals and recovery in the dark theme; abandoning reads when the dialog closes,
nothing stored. Passed 3 of 3, in 3 separate runs. Full browser suite
(`pnpm --filter @emucat/web test:browser`, Edge): **4 files, 31 tests passed** (the 28 of M0.2 and these 3) in 38 s.

## 50. E2E results [verified]

`apps/api/e2e/disk.e2e.test.ts` (6 tests): the API with MariaDB, the SSH/SFTP test server, the web app under Vite and
Edge. Sign-in, expand a stored RAW disk (bytes read < 1/8 of the image), partition, folders; Markdown and text
previews; a download whose bytes equal the image's; an image preview; the Info sections; the refusals of a VHDX, a
17 MiB Deflated image and a QCOW2 whose L1 table lies beyond its end, and a Deflated floppy browsed afterwards; and,
after closing, no open connection or handle, same-origin requests only, no image download, nothing stored.

- First run: **5 of 6 failed**. Two causes: Vite's first start on this checkout pre-bundled dependencies and reloaded
  the page during the first test, which every later test of the file depends on; and two assertions of mine were
  wrong (the Info panel's section headings are upper-cased by CSS, so `innerText` reads "GUEST FILE"; the
  too-large message says "larger than the server can browse", not "too large"). The product behaved correctly in
  both cases: the saved page showed the right sections and the right message.
- After correcting the two assertions: **6 of 6 passed, in 3 consecutive runs** (11 s each).

The full E2E suite, `pnpm test:e2e` (builds the agent, then every E2E file, with real QEMU and 86Box where
installed): **6 files passed, 1 skipped; 106 tests passed, 1 skipped** in 424 s: M0.2's 100 passed and 1 skipped,
plus these 6.

## 51. Complete regression suite results [verified]

Final runs, on the final code (Windows 11, MariaDB 11.8 in Docker, Node.js 22.22.3), one suite at a time:

| Suite                            | Command                                                       | Result                                                   | Duration |
| -------------------------------- | ------------------------------------------------------------- | -------------------------------------------------------- | -------- |
| Lint and format                  | `pnpm exec eslint .` and `pnpm exec prettier --check .`       | Clean                                                    | —        |
| Type check                       | `pnpm --filter @emucat/api check`, `… web check`              | Clean                                                    | —        |
| Contracts                        | `pnpm --filter @emucat/contracts test`                        | 20 files, **456 passed**                                 | 1.5 s    |
| API                              | `pnpm --filter @emucat/api test`                              | 48 files passed, 3 skipped; **1,303 passed**, 37 skipped | 1,526 s  |
| API, real images (gated)         | `EMUCAT_DISK_FIXTURES=1 … disk-fixtures.test.ts`, `…-archive` | **28 passed**; **7 of 7 passed**                         | 1 s; —   |
| Web                              | `pnpm --filter @emucat/web test`                              | 32 files, **663 passed**                                 | 32 s     |
| Deployer                         | `pnpm --filter @emucat/deployer test`                         | 3 files, **51 passed**                                   | 1 s      |
| Real browser                     | `pnpm --filter @emucat/web test:browser`                      | 4 files, **31 passed**                                   | 38 s     |
| E2E                              | `pnpm test:e2e`                                               | 6 files passed, 1 skipped; **106 passed**, 1 skipped     | 424 s    |
| Agent SFTP                       | `pnpm test:sftp`                                              | **151 passed**                                           | 290 s    |
| Compose (production images)      | `pnpm test:compose`                                           | **48 passed**                                            | 117 s    |
| NTFS WebAssembly reproducibility | `node apps/api/scripts/build-ntfs-wasm.mjs --check`           | Identical bytes                                          | 16 s     |
| API image `verify`, Linux        | `docker build … --target verify`                              | 456 + **172 passed**                                     | 51 s     |

The API's 37 skips are the 35 tests of the two gated real-image files (run separately, above) and the 2 of
`archive-explorer-real-ova.test.ts` that M0.2 also skipped (no OVA in the repository). Against M0.2's counts
(contracts 456, API 1,245 passed and 2 skipped, web 657, deployer 51, browser 28, E2E 100 + 1 skipped): every earlier
test still runs and passes; M1 adds 58 API tests, 6 web tests, 3 browser tests and 6 E2E tests, plus the 35 gated ones.

**Not re-run, and why:** `cargo test` of the agent and `pnpm test:deploy`: M1 changes no file under `agent/`,
`apps/deployer/`, `deploy/bin` or `deploy/systemd` (`git diff --stat 33ce214` of those paths is empty), and M0.2 ran
both on this commit's parents.

**Failures met during this session, all resolved, none hidden:**

1. `test/repository-access.test.ts`, "uploads to staging…": expected `stat()` to return `{ sizeBytes }` only. M1
   adds `modifiedAt` (for the open-disk revalidation, §13). The assertion now checks both, the time against the file's
   own modification time: stricter, not weaker. 12 of 12 then.
2. `apps/web/test/versions.test.tsx`, "opens Archive Explorer…": looked for the treeitem "hdd0.img", which M1 names
   "hdd0.img, disk image". The assertion now finds it by that name and also checks that it is closed and that nothing
   of the disk was requested. Like the change to `archive-nested.test.tsx` (§28), an intended behaviour change.
3. The new disk E2E's first run (§50): a cold Vite start and two wrong assertions of the new test itself.
4. The first Linux probe run (§52): the probe itself bypassed the session's reopen of an ended NTFS worker.
5. A duplicated `build:ntfs-wasm` key in `apps/api/package.json`, found while reviewing the diff, removed.

## 52. Linux production-like validation [verified, env]

Docker Desktop's Linux VM (WSL 2 kernel), not a native Linux host and not MARS.

**Images.** Built from this working tree with the production Dockerfile:

```bash
docker build -f deploy/docker/api.Dockerfile --target verify -t emucat-api:m1-verify .
docker build -f deploy/docker/api.Dockerfile --target runtime --build-arg EMUCAT_COMMIT=m1-local -t emucat-api:m1 .
docker build -f deploy/docker/web.Dockerfile --target runtime -t emucat-web:m1 .
```

- `verify` (exit 0, 51 s with a warm cache): `tsc` of contracts and API, the contracts tests (**456 passed**) and the
  database-free API tests, now with `disk-synthetic` and `disk-malformed`: **7 files, 172 tests passed**, on Linux.
- `runtime` (exit 0, 10 s): runs as `uid=1000(node)`; `/app/wasm/ntfs-reader.wasm` is there (156,445 bytes);
  `/app/ntfs-wasm` and `/app/scripts` do not exist; neither `cargo` nor `rustc` is on `PATH`; `/app` is 58 MB.

**Probe in the hardened runtime container.** `prod-probe.mjs` (kept in the session scratchpad, not committed) imports
the image's own compiled modules (`/app/dist/disk/…`) and its shipped `.wasm`, and browses a synthetic NTFS image
and three real ones mounted read-only, with the production container's restrictions:

```bash
MSYS_NO_PATHCONV=1 docker run --rm --read-only --cap-drop ALL --security-opt no-new-privileges --user 1000:1000 \
  --memory 1g --pids-limit 512 --tmpfs /tmp:size=64m --network none \
  -v <scratchpad>/linux/prod-probe.mjs:/probe/prod-probe.mjs:ro -v <repo>/apps/api/test/fixtures/disk:/fixtures:ro \
  -v <qemu-winxp>:/images/xp:ro -v "<Windows 7 x86>":/images/win7:ro -v <3ds_v02>:/images/3ds:ro \
  --entrypoint node emucat-api:m1 /probe/prod-probe.mjs
```

| Step (second run)                         | Time         | Entries / bytes   | Image bytes read      |
| ----------------------------------------- | ------------ | ----------------- | --------------------- |
| NTFS worker start + first open + listing  | 78 ms        |                   |                       |
| XP QCOW2: disk and partitions             | 5 ms         | p1 NTFS           | 262,144               |
| XP: `WINDOWS`, cold / warm                | 60 / 18 ms   | 112               | 2,818,048 / 0         |
| XP: `WINDOWS/system32`, cold / warm       | 105 / 31 ms  | 1,902             | 4,980,736 / 0         |
| XP: `explorer.exe` whole                  | 35 ms        | 1,036,288 B       | 1,114,112             |
| XP: totals                                | —            | of 1,631,518,720  | 9,961,472 (152 reads) |
| Win7 VDI: disk and partitions             | 11 ms        | p1, p2 NTFS       | 524,288               |
| Win7: `Windows`, cold / warm              | 36 / 13 ms   | 85                | 851,968 / 0           |
| Win7: `Windows/winsxs`, cold / warm       | 207 / 143 ms | 6,477             | 4,915,200 / 0         |
| Win7: `explorer.exe` whole                | 37 ms        | 2,616,320 B       | 2,616,320             |
| Win7: totals                              | —            | of 7,111,442,432  | 9,759,744 (114 reads) |
| 3ds RAW FAT16: root, `DOS`, `COMMAND.COM` | 1 ms each    | 24, 123, 54,645 B | 335,872 in all        |

- Every SHA-256 the probe computed equals the independent references (`explorer.exe` of XP and of Windows 7,
  `COMMAND.COM`, the synthetic `README.TXT`).
- **Cancellation in the worker**, XP and Windows 7: a large listing aborted 2 ms after it started rejected with
  `cancelled`; the worker was ended (`alive: false`); the volume, opened again in a new worker as
  `DiskSession.filesystem()` does, listed its root (14 and 12 entries). (The first probe run listed through the ended
  worker's filesystem object directly, bypassing the session, and got `disk_worker_failed`: the intended behaviour of
  an ended worker; the probe was corrected to follow the session's path.)
- **Memory:** RSS peaked at **208 MB** (while holding `winsxs` listings); 188 MB at the end, heap 13 MB,
  array buffers 59 MB (WebAssembly memory of the live worker and caches). Cache, metadata and worker budgets all at
  **0 bytes** at the end.
- **Event loop:** delay p50 10 ms, p99 33 ms, max 33 ms over the whole run (the NTFS work runs off the main thread).
- `/tmp` empty at the end; no write failed on the read-only root.

The API tests that need MariaDB were not run in a Linux container this time (M0.2 ran the whole API suite there);
their disk paths are platform-independent TypeScript, and the database-free disk suites ran on Linux in `verify`.

## 53. Build and image-size impact [verified]

| Image                    | Size                   | Note                                                                                         |
| ------------------------ | ---------------------- | -------------------------------------------------------------------------------------------- |
| `emucat-api:m1` runtime  | 399,904,648 B (400 MB) | The `.wasm` adds 156,445 B; the code of `src/disk` about 4,500 lines of TypeScript, compiled |
| `emucat-api:m1-verify`   | 973,099,136 B          | Build stage only, never deployed                                                             |
| `emucat-web:m1` runtime  | 93,352,390 B (93 MB)   | Web bundle with the disk tree and panels                                                     |
| Local `emucat-api:local` | 392,541,356 B          | An older local build (revision `4a205cc`), for scale only: not this milestone's baseline     |

No dependency was added to `package.json` or the lockfile; the Rust crate's dependencies exist only at build time
of the `.wasm`, outside the images. Build time added to `verify`: the two disk test files (about 10 s).

## 54. Configuration changes

None: no environment variable, no `app.env` or `deploy.env` change, no Compose change. The limits are constants of
`policy.ts`, as Archive Explorer's are.

## 55. Deployment impact matrix

| Component                      | Change                                                             | Mandatory                        |
| ------------------------------ | ------------------------------------------------------------------ | -------------------------------- |
| API image                      | Code: disk readers, five `GET` routes, 156 KiB `.wasm`             | Yes                              |
| API Dockerfile                 | `verify` runs two more DB-free test files; prod checks the `.wasm` | Yes (used by `emucatctl update`) |
| Web image                      | Code: disk rows, guest files, Info                                 | Yes                              |
| Database                       | None (newest migration still `0021`)                               | —                                |
| Agent, protocol, packaging     | None                                                               | No                               |
| `emucatctl`, deployer, Compose | None: no tooling refresh                                           | —                                |
| Configuration                  | None                                                               | —                                |
| CI                             | New `ntfs-wasm` job (Rust 1.99.0, `--check`)                       | —                                |

## 56. Mars deployment runbook [proposed, unverified]

[`docs/runbook-0062-mars.md`](../runbook-0062-mars.md): pre-checks (status, check-update, check, tooling diff — which
lists only `deploy/docker/api.Dockerfile` —, health, free memory, no active operation, backup), then
`sudo /opt/emucat/tooling/bin/emucatctl update`, then post-checks (revisions, health, the `.wasm` in the image, no
toolchain, the new route answers 401 anonymously, logs).

## 57. Mars functional acceptance checklist [proposed]

Section 5 of the runbook: 23 read-only items, from recognition and partitions through FAT, NTFS, ISO, previews,
downloads, Info, refusals, themes, cleanup and archive integrity.

## 58. Mars resource acceptance procedure [proposed]

Section 6 of the runbook: `docker stats` during the largest NTFS listing (under 600 MiB), `/tmp` unchanged, memory
falling back after the 60 s idle close.

## 59. Agent compatibility [source]

No agent code, protocol, packaging or version changed (`git diff --stat 33ce214 -- agent apps/deployer apps/api/migrations deploy/bin deploy/compose.yaml deploy/systemd` is empty **[verified]**). Every
deployed agent keeps working; disk browsing does not involve agents.

## 60. Rollback runbook [proposed]

`sudo /opt/emucat/tooling/bin/emucatctl rollback-app --to <previous>`: no migration, nothing stored, so nothing to
restore or clean (runbook section 7).

## 61. Moon release guidance [proposed]

Do not promote M1 alone: many 86Box disks in the catalog are large Deflated entries, which M1 refuses, so M1 alone is of
limited use. Recommended: M1 on MARS and its acceptance → M2 (indexed Deflate) on MARS → M3 hardening → one cumulative
acceptance on MARS → **you** promote the approved `develop` to `main` → **you** update MOON with `emucatctl update`
after the same checks against `origin/main` (no operation running, backup). MOON's `<previous>` is older (`main` is
`79981c5`, decision 0058); 0059–0061 and M0.2 add no migration, configuration or tooling change. The decision is
yours; nothing was merged or deployed.

## 62. M2 extension readiness [source]

- `entry-source.ts` is the only place that knows how an entry's bytes are obtained; an `IndexedDeflateSource` (zran
  checkpoints) is one more `kind`, returning a `ByteSource`; formats, partitions, filesystems, sessions, routes and the
  web are unchanged.
- `disk_deflated_too_large` is the single refusal M2 replaces; the web already treats it as final and shows the
  contract text.
- Budgets: M2's checkpoint memory takes a reservation like the cache does; `policy.ts` has the place for it.
- The integrity scope already distinguishes `selective` and `entry-crc` for the image; M2 can add its own.
- Open question for M2: where the index lives (memory only per session vs. a preparation job), decided in M2.

## 63. Remaining limitations [limit]

- Large Deflated images (> 16 MiB) refused until M2.
- VMDK (so OVA exports of VirtualBox/VMware), VHDX, differencing and backing chains not supported.
- ext2/3/4, exFAT, UDF, HFS not read; NTFS compressed/encrypted data, ADS and reparse points not read.
- Fragmented FAT files read whole 64 KiB blocks per fragment (fixture 5's `SETUPLOG.TXT`: 3 MiB for 116 KB).
- No search inside guest filesystems.
- Measurements are local; MARS's NAS latency multiplies the number of reads, not the bytes **[unverified]**.
- Guest files are never verified (by nature, §30).

## 64. Test resource cleanup [verified]

| Resource                                          | Found after the session                                                                        | Action                                        |
| ------------------------------------------------- | ---------------------------------------------------------------------------------------------- | --------------------------------------------- |
| Test databases `emucat_test_*`                    | 65, all with tables created 2026-11-13 to 11-26 (none today)                                   | Left: pre-existing, not this session's        |
| Docker containers                                 | `emucat-mariadb-1` (running), six `seek-sftp-*` (exited, from the Seekable Deflate assessment) | Left: pre-existing; same list as at the start |
| Docker volumes                                    | 22, as at the start                                                                            | None to remove                                |
| Docker networks                                   | `emucat_default` (the development Compose project)                                             | Left                                          |
| Docker images built here                          | `emucat-api:m1`, `emucat-api:m1-verify`, `emucat-web:m1`                                       | Removed                                       |
| SFTP connections, handles, worker threads         | 0 at the end of every test that checks them                                                    | —                                             |
| Browser and Node.js processes                     | No headless browser; the two Node.js processes belong to other applications                    | —                                             |
| Temporary directories `%TEMP%\emucat-*`           | 41, all from 2026-11-13 to 11-26                                                               | Left: pre-existing                            |
| `apps/api/ntfs-wasm/target` (Cargo build, 130 MB) | Created by this session's builds, ignored by Git                                               | Removed                                       |
| A stray `apps/api/.vitest/json/output.json`       | From one `--reporter=json` run                                                                 | Removed                                       |
| Assessment workspaces, original fixtures          | Untouched                                                                                      | —                                             |

Retained on purpose: the session scratchpad (outside the repository) holds the probe script, its JSON results, the
fixture integrity records, the real-image metrics and the test logs quoted in this report. M0.2's cleanup corrections
(`test:compose` removing its MariaDB volume) still hold: the volume count did not change across `pnpm test:compose`.

## 65. M1 acceptance assessment

Against §77 of the milestone's definition of done:

| Criterion                                                                 | Status                                                                       |
| ------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Random-access source abstraction                                          | Done (§7)                                                                    |
| Stored ZIP and TAR sources                                                | Done, tested (§8, §9)                                                        |
| Small Deflated within 16 MiB / 64 MiB; large refused                      | Done, tested (§10)                                                           |
| RAW, VHD, QCOW2, VDI within their boundaries                              | Done, validated on synthetic and real images (§15–§18)                       |
| Partition detection                                                       | Done, validated (§19)                                                        |
| FAT, NTFS, optical browsing                                               | Done, validated (§20–§22)                                                    |
| NTFS in bounded WASM workers                                              | Done; cancellation and restart verified in the production image (§23, §52)   |
| Disk, partition and filesystem nodes; File Viewer; previews and downloads | Done; jsdom, real browser and E2E (§28, §29, §48–§50)                        |
| Read-only; no extraction or temporary images                              | Verified (§35, §47)                                                          |
| Seven real fixtures; independent references; integrity                    | 7 of 7, all references matched, all images unchanged (§38–§40)               |
| SFTP integration                                                          | Verified (§45)                                                               |
| Security boundaries, resource limits, cancellation                        | Verified (§27, §32, §34, §42–§44)                                            |
| Existing Archive Explorer and ZIP64 behaviour                             | Intact: their suites pass; two assertions updated for the new disk rows only |
| Existing regression suites                                                | Pass (§51)                                                                   |
| Production-like Linux validation                                          | Passed, on Docker Desktop's Linux VM (§52)                                   |
| Reproducible, documented WASM build                                       | Verified (§24); CI job added (not yet run on GitHub until the push)          |
| Deployment impact; Mars runbook, acceptance, rollback                     | Documented (§55–§60) **[proposed, unverified on MARS]**                      |
| M2 readiness; report                                                      | Documented (§62, this report)                                                |
| Committed and pushed to `develop`; `main` unchanged; no deployment        | §66                                                                          |

**Assessment: M1 is complete for MARS acceptance.** Its usefulness is limited until M2, because large Deflated images
are refused; that is why promotion to MOON should wait (§61). What only MARS can prove (NAS latency, the real
catalogue's images, the resource figures under real use) is the purpose of the runbook's sections 5 and 6.

## 66. Final repository status and commit references

On `develop`, on top of `33ce214` (M0.2), fast-forward only, author and committer `david`:

| Commit    | Subject                                                                                                |
| --------- | ------------------------------------------------------------------------------------------------------ |
| `d41ee8c` | feat(contracts): Disk Image Explorer shapes, guest locators and error texts (decision 0062)            |
| `3001eec` | feat(api): random-access disk sources, formats, partitions, FAT and ISO 9660 (decision 0062)           |
| `2ac9b3e` | feat(api): NTFS through the ntfs crate in bounded WebAssembly workers (decision 0062)                  |
| `014ecfc` | feat(api): open disks and the read-only disk routes of Archive Explorer (decision 0062)                |
| `b8abad9` | test(api): synthetic, malformed, SFTP, real-image and end-to-end disk tests (decision 0062)            |
| `f8095d2` | feat(web): browse disk images in Archive Explorer (decision 0062)                                      |
| `cfb66ef` | test(web): disk rows, guest files and refusals, in jsdom and a real browser (decision 0062)            |
| `fc306a3` | build: run the disk tests in the API image's verify stage; check the NTFS WebAssembly in CI            |
| (tip)     | docs: Disk Image Explorer (decision 0062), M1 report and MARS runbook — the commit holding this report |

Reviewed before committing: every change is within M1 (no M2 source, no agent, deployer, migration, Compose or
tooling file); no real disk image, guest file or credential is staged; the only binary files are the 156,445-byte
`.wasm` and the 21 synthetic `.gz` test images (2.0 MB); `apps/api/ntfs-wasm/target` is ignored. `origin/main`
stays `79981c5f49c1fd820572bf3c28915a511533d9a4`. Nothing was deployed to MARS or MOON.
