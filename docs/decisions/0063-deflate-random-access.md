# 0063: Large Deflated disk images are read through a checkpoint index built in memory

**Status:** Accepted (M2). Extends [0062](0062-disk-image-explorer.md) (Disk Image Explorer) at the seam it left in
`entry-source.ts`. Keeps the read-only, diskless repository model of [0055](0055-server-repository-access.md) and
[0056](0056-archive-explorer.md). Changes no archive, no agent, no protocol and no database schema.

## Context

The agent stores a VM's files in a ZIP. Files with a known disk-image extension are Stored; anything else is Deflated
(miniz, level 6). 86Box hard disks often have **no extension** (`486-dos622ita\104mb-dos622ita`: RAW, MBR, FAT16,
109,051,904 bytes), so they arrive Deflated. A Deflated entry has no random access: reaching byte N means inflating
everything before it.

M1 (decision 0062) read small Deflated images (≤ 16 MiB) whole into memory and refused larger ones with
`disk_deflated_too_large`. So the project owner's own DOS 6.22 disk, the first image anyone would try, could not be
explored. Two gaps hid this from M1's validation:

1. **The file was not offered.** The tree treats a file as a disk image only by its extension (`isDiskImageCandidate`).
   The File panel had a "Browse as a disk image" button for other binary files, but M1's jsdom test mocked the server's
   answer with a Stored image.
2. **The real fixture was only ever Stored.** M1's real-image tests put `104mb-dos622ita` into a virtual **Stored** ZIP64
   (`disk-fixtures-archive.test.ts`) or read the file directly. They never took the path the agent produces: Deflated,
   104 MiB, beyond the 16 MiB in-memory limit.

The Seekable Deflate assessment showed that zran-style checkpoints (bit offset plus 32 KiB window at block boundaries)
give random access to a Deflate stream after one sequential pass. Its findings shape this decision: I-1 (an index must
never be trusted from anywhere but its own verified build), F-1 (a prefetched read that rejects with nobody awaiting it
ends the process), and the PoC's budget-before-boundary bug (checkpoints silently skipped).

## Decision

### Explore as disk image

Any remote file of at least 64 KiB (`DISK_EXPLORE_MIN_BYTES`) gets an explicit **Explore as disk image** action
(Lucide `HardDrive`, with a visible label), whatever its name. The server decides from **structure**, never from a
signature alone:

- QCOW2 or VDI magic, or a VHD footer: a disk. VHDX or VMDK: `disk_format_unsupported`.
- A raw disk needs an optical volume descriptor, a boot sector with a valid BIOS parameter block, a GPT that passes its
  own checks, or an MBR whose entries are well formed (status bytes `00`/`80`, extents inside the disk) and of which at
  least one partition has a known type id or holds a recognized filesystem. An MBR over an empty table, or over
  unknown partitions only, is `disk_not_recognized`: any file can end a sector with `55 AA`.

A refusal leaves the file where it was: the normal File Viewer still shows it.

### Access kinds

`GET .../archive/disk/access` says how an entry would be read, reading nothing of it:

| Entry                            | Access        | Source kind                |
| -------------------------------- | ------------- | -------------------------- |
| Stored ZIP entry, TAR/OVA member | `direct`      | `zip-stored`, `tar-member` |
| Deflated, ≤ 16 MiB uncompressed  | `memory`      | `zip-deflated-memory`      |
| Deflated, > 16 MiB uncompressed  | `index`       | `zip-deflated-index`       |
| Another method, or encrypted     | `unsupported` | n/a                        |

An `index` entry without a prepared index is answered `409 disk_preparation_required` by every disk route.

### The engine

**zlib-rs** (`libz-rs-sys =0.6.9`, Zlib licence) compiled to `wasm32-unknown-unknown`. This is a memory-safe Rust
implementation of zlib's API with `inflatePrime`, `inflateSetDictionary` and `Z_BLOCK`, which zran needs and Node's
zlib binding does not expose. The crate (`apps/api/deflate-wasm/`) is small and audited by hand:

- a single-state ABI, version 1;
- imported memory only;
- 64-bit totals, since `c_ulong` is 32-bit on wasm32;
- a boundary check **before** the output budget, which fixes the PoC's skipped checkpoints.

It is built reproducibly, like the NTFS reader:

- a pinned toolchain (Rust 1.99.0), a locked `Cargo.lock`, and remapped paths;
- the result committed as `apps/api/wasm/deflate-index.wasm` (65,824 bytes, SHA-256
  `cf3be268926501bdee647dbf627d9093543e41706c82830b766a60b804c4d303`);
- recorded in `deflate-artifact.ts`, and refused at load if its size or hash differs;
- CI job `deflate-wasm` rebuilds it and requires the same bytes.

It runs in its own pool of `worker_threads`:

- at most 3 workers, each with a 48 MiB reservation in a global budget, V8 heap limits, and at most 256 WebAssembly
  pages;
- separate from the NTFS pool. The NTFS worker waits on the main thread through `Atomics.wait`, while a Deflate worker
  never calls back, so neither can deadlock the other.

A job that is cancelled or late ends its worker.

### The index

One sequential pass, in a worker:

- **Reading.** The entry is read through the archive's open SFTP connection: 1 MiB chunks, 4 in flight, at most 2
  waiting in the worker. Every pending read is settled (F-1).
- **Checkpoints.** One is taken at a block boundary (`inflate(Z_BLOCK)`, `data_type & 128` and not `& 64`) once
  `spacing` bytes of output have passed since the last. A checkpoint is the bit position
  (`total_in·8 − (data_type & 63)`), the output offset, and the 32 KiB window. The window is kept deflated at level 1
  when that is smaller, which it usually is on disks.
- **Spacing.** It starts at 4 MiB and doubles while the entry is more than 1024 times the spacing and the result stays
  within half of `maxGapBytes` (64 MiB).
- **Verification.** The index is accepted only when the whole stream:
  - inflated without error;
  - ended exactly at the entry's last byte, with no trailing data (`ceil(endBit/8) = compressedSize`);
  - produced exactly the uncompressed size;
  - matched the CRC-32;
  - kept every gap between checkpoints within `maxGapBytes`.

  Then one `STAT` confirms the archive is still the object that was opened. Nothing partial is ever kept.

- **Limits.** An index is at most 32 MiB (`disk_index_too_large`), and its invariants are checked again before use.

`IndexedDeflateSource` reads by **segments**: the output between two checkpoints, or 8 MiB parts of it.

- **Decoding.** A segment is decoded in a worker from its checkpoint: it reads the compressed range up to the next
  checkpoint, primes the bits, sets the window, and drops the output before the segment.
- **Bounds.** No read can make the server inflate more than one gap.
- **Caching.** Two segments are kept per open disk, and 32 MiB for all of them. Concurrent reads of the same segment
  share one decode.
- **Failures.** A decode that no longer matches what the index says is `disk_entry_integrity`. The summary's integrity
  is `entry-crc`.

### Cache and identity

Indexes live in memory only, 64 MiB in all, and are dropped after 900 s unused, least recently used first.

- **Identity.** An index is keyed by the archive object (repository, key, size, SHA-256, modification time) and the
  entry (name, local header offset, sizes, CRC-32, method).
- **Sharing.** It is shared by everyone, because it is derived from the archive alone. Every request is still
  authorized, and resolves its entry again through the version's row.
- **Admission.** A build first reserves its index's upper bound, `(⌊size/spacing⌋+1) × (32 KiB+64)` capped at 32 MiB,
  dropping idle indexes to make room (`disk_resource_limit` when none can be). The reservation shrinks to the real
  size on publication.
- **Pinning.** An open disk pins its index. A pinned index is never dropped; one invalidated while pinned is released
  when its last reader closes.
- **Invalidation.** An `archive_changed` drops every index of that archive and stops its builds.
- **Restarts.** A restart forgets everything: nothing is persisted.

### Preparations

A **preparation** is one person's request for an index, and it is held in memory:

- **Identity.** An opaque 22-character id (16 random bytes, base64url), made by the server. It is usable only by the
  user who made it and only under the version it was made for. Anyone else gets `404 disk_preparation_not_found`.
- **Joining.** Everyone asking for the same entry joins the same **build**, each as a consumer with an id of their
  own. Asking again for one's own preparation that is still running joins it, which covers refresh and other tabs.
- **States.** `queued → detecting → reading → verifying → ready | failed | cancelled`, with `compressedDone` and
  `compressedTotal` as real progress.
- **Detecting.** Before the full pass, the first 2 MiB are inflated (from at most 4 MiB compressed) and probed as
  above. A file that cannot be a disk is refused after reading about 4 MiB, never the whole entry.
- **Limits.** At most 2 builds run and 4 wait (`disk_preparation_busy` beyond that). There are 32 preparations in all
  and 4 per user. The deadline is 900 s from queueing (`disk_preparation_timeout`).
- **Leaving.** Cancelling, or a browser that has not asked for 30 s, removes that consumer only. When the last
  consumer leaves, the build stops: worker ended, reads settled, connection closed, reservation released. A finished
  preparation is kept for 120 s after it was last asked about.

API (administrators only, the existing guards, CSRF on state changes):

```text
GET    /admin/vms/:type/:vm/versions/:id/archive/disk/access?view&path       → DiskAccess
POST   /admin/vms/:type/:vm/versions/:id/archive/disk/preparations           { view, path } → 202 DiskPreparation (200 when ready)
GET    /admin/vms/:type/:vm/versions/:id/archive/disk/preparations/:prepId   → DiskPreparation
DELETE /admin/vms/:type/:vm/versions/:id/archive/disk/preparations/:prepId   → DiskPreparation (cancelled)
```

New typed errors:

| Code                         | Status |
| ---------------------------- | ------ |
| `disk_preparation_required`  | 409    |
| `disk_preparation_not_found` | 404    |
| `disk_preparation_cancelled` | 409    |
| `disk_preparation_timeout`   | 504    |
| `disk_preparation_busy`      | 503    |
| `disk_deflate_invalid`       | 422    |
| `disk_entry_integrity`       | 422    |
| `disk_index_too_large`       | 422    |
| `disk_index_gap_exceeded`    | 422    |

### In Archive Explorer

Opening a large Deflated image prepares it **at once** when its compressed size is at most 64 MiB (`autoPrepare`).
Larger ones show what reading them costs, and a **Prepare** action. A preparation shows its state and compressed
progress, never 100% before it is verified, and has **Stop preparing**. The tree asks about it every second:

- **Ready.** The disk opens through the index.
- **Failed.** It says why. Final errors (not a disk, invalid Deflate, integrity) offer no retry; others do.
- **Expired.** A preparation the server no longer knows, after a restart or expiry, is retried by asking again.

### Configuration

There are four new optional variables (defaults in brackets). The cache must hold at least one index of the largest
size.

| Variable                                            | Default  |
| --------------------------------------------------- | -------- |
| `ARCHIVE_DEFLATE_INDEX_SPACING_MIB`                 | 4        |
| `ARCHIVE_DEFLATE_INDEX_MAX_BYTES`                   | 33554432 |
| `ARCHIVE_DEFLATE_INDEX_CACHE_BYTES`                 | 67108864 |
| `ARCHIVE_DEFLATE_AUTO_PREPARE_MAX_COMPRESSED_BYTES` | 67108864 |

## Consequences

- The DOS 6.22 disk, and any large Deflated image, can be explored without renaming, repackaging or re-registering
  the VM.
- **One full read per image per server lifetime** (or per 900 s idle), and none after that. The real figures, over
  loopback SFTP on the development machine:

  | Image             | Size    | Prepared in |
  | ----------------- | ------- | ----------- |
  | `104mb-dos622ita` | 104 MiB | 0.23 s      |
  | ISO               | 600 MB  | 2.0 s       |
  | Windows 98 VHD    | 1.1 GiB | 4.7 s       |

  Over a NAS link the time is bounded by the link: a 4 GiB compressed image at 100 MB/s takes about 40 s.

- **Memory.** At most 64 MiB of indexes, 32 MiB of decoded segments, and 3 × 48 MiB of workers (reserved), in the
  existing budgets' style.
- **Trust.** An index is never accepted from outside the process, persisted, or shared across servers.
- **Rollback.** Disk routes answer `disk_preparation_required` for large Deflated entries only, so removing M2 brings
  back M1's `disk_deflated_too_large`, with no data to migrate.

## Alternatives considered

- **Extract to a temporary file, or keep a persistent index.** Rejected: both write image-derived data to disk. A
  persisted index would also need authentication against tampering (I-1).
- **Store disks uncompressed at registration (an agent change).** Better long-term, but it requires an agent release
  and does nothing for existing versions. Left for later.
- **Node's zlib, pako, or a JavaScript inflater.** Node's binding lacks `inflatePrime` and dictionary-at-restart. Pure
  JavaScript is slower and still needs a worker.
- **Native zlib through an addon.** Rejected: unsafe native code inside the API process, and no reproducible build
  check.
- **Index on every directory listing, without preparations.** Rejected: an unbounded synchronous pass inside a request
  deadline, with no progress or cancellation.

## Not done here

- M3: VMDK and VHDX.
- Indexing at registration time.
- Sharing indexes across servers.
- Exploring nested archives inside guest filesystems.
