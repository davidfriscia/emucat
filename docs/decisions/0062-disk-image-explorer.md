# 0062: Disk Image Explorer reads guest filesystems on the server, in place

**Status:** Accepted (M1). Large Deflated images: see [0063](0063-deflate-random-access.md). Extends [0056](0056-archive-explorer.md) (Archive Explorer), reuses its file panel and its
viewers ([0058](0058-browser-local-nested-archives.md)), and keeps the read-only repository model of
[0055](0055-server-repository-access.md). Changes no archive, no agent, no protocol and no database schema.

## Context

A version's archive often holds the VM's disk images: RAW hard disks and floppies (86Box, often without an extension),
ISO and High Sierra CD images, VHD (86Box, Virtual PC), QCOW2 (QEMU) and VDI (VirtualBox). Until now Archive Explorer
showed them as files: a hex view, and a download up to the single-file limit. To see what a guest held, an
administrator had to restore the version, or download a multi-gigabyte image and mount it.

The two feasibility assessments (Disk Image Explorer; Seekable Deflate) showed that a guest file can be found and read
from an image **where it lies in the repository**, by reading a few hundred kilobytes of it through the server's SFTP
connection, and that this works for every format and filesystem of the seven real images of the acceptance set. They
also showed what does not: a Deflated ZIP entry has no random access, so a large Deflated image needs an index (M2).

## Decision

### Where and how it is read

The **server** reads disk images, with its own repository connection ([0055](0055-server-repository-access.md)),
through a stack of exact-read byte sources (`apps/api/src/disk/`):

```text
archive object (SFTP reader, opened once per open disk)
  └─ entry source: a stored ZIP entry's data | a TAR/OVA member | a small Deflated ZIP entry, inflated in memory
      └─ block cache (64 KiB blocks, LRU, in-flight reads coalesced)
          └─ virtual disk: RAW | VHD fixed/dynamic | QCOW2 v2/v3 | VDI fixed/dynamic
              └─ partition: MBR (+ EBR chain) | GPT (+ backup) | superfloppy | optical | whole disk
                  └─ filesystem: FAT12/16/32 | NTFS (WebAssembly worker) | ISO 9660, High Sierra, Joliet, Rock Ridge
```

Every layer is a `ByteSource`: `read(offset, length, context)` returns exactly `length` bytes or throws; a read
outside the source is a typed `*_malformed` error, never a short buffer. Each call carries a `ReadContext`: an
`AbortSignal` and a `ReadBudget` that counts bytes and block reads (cache hits included), so that one request can never
read more than the policy allows, however the image is built.

Nothing is ever written: no temporary image, no extracted guest file, no persistent cache, no FUSE, loop device,
qemu-nbd, libguestfs, native addon, privileged operation or external command. The image is never downloaded whole, by
the server or the browser. A guest file the administrator downloads is streamed to the browser in pieces of at most
1 MiB, as Archive Explorer streams an archive file.

### Archive sources

| Entry in the version's archive | How it is read                                                                               |
| ------------------------------ | -------------------------------------------------------------------------------------------- |
| ZIP, stored (method 0)         | In place: the entry's data range, after its local header                                     |
| TAR / OVA member               | In place: the member's data range (OVA files are TAR, [0057](0057-ova-tar-compatibility.md)) |
| ZIP, Deflated, ≤ 16 MiB        | Inflated whole into memory (64 MiB in all), checked against its size and CRC-32 first        |
| ZIP, Deflated, > 16 MiB        | Read through a checkpoint index, prepared first ([0063](0063-deflate-random-access.md))      |

`entry-source.ts` is the seam M2 extends: an `IndexedDeflateSource` is one more entry source; nothing above it changes.

### Formats

- **RAW** (also floppies and extensionless images): the bytes are the disk.
- **VHD**: fixed and dynamic, footer and header checksums checked (a mismatch is a warning, as Virtual PC tolerates
  it), the block bitmap honoured. Differencing disks are refused (`disk_feature_unsupported`).
- **QCOW2** v2 and v3: L1/L2 tables, the L2 tables cached with memory reservations, compressed clusters inflated with
  their bounds checked; refused: backing files, encryption, external data files, extended L2, zstd, unknown incompatible
  features, internal snapshots are ignored (the active image is read).
- **VDI**: fixed and dynamic (block map), refused: differencing.
- **VHDX** and **VMDK** are recognized and refused (`disk_format_unsupported`), not read.

Capacity is limited to 2 TiB; a table to 4 Mi entries.

### Partitions

MBR with its EBR chain (loops, steps and the number of partitions limited to 128), protective MBR then GPT (header
and entry CRCs; the backup header when the primary is damaged), a superfloppy (a filesystem from sector 0) and an
optical volume (ISO 9660 at sector 16). A partition is named by an id the server gives it: `p<n>` as the scheme
numbers it, or `whole`. A partition beyond the end of the disk is shown truncated, with a warning.

### Filesystems

- **FAT12/16/32** (`fs/fat.ts`): geometry checked against the boot sector; long names with their checksum; 8.3 names
  in code page 437 with the NT case flags; the FAT read in 64 KiB chunks; cluster chains checked for loops and for
  leaving the volume; a directory larger than 2 MiB refused.
- **ISO 9660 / High Sierra / Joliet / Rock Ridge** (`fs/iso.ts`): the richest names win (Rock Ridge `NM`, then Joliet,
  then ISO); SUSP `CE` continuations bounded; multi-extent files; a directory larger than 4 MiB refused. Rock Ridge
  symbolic links are shown, never followed.
- **NTFS** (`fs/ntfs.ts`): the `ntfs` crate (Rust, MIT/Apache-2.0), compiled to WebAssembly and run in Node worker
  threads (below). Directory indexes, `$DATA` (resident and non-resident), timestamps, attributes, short names. NTFS's
  own system files and the root `.` are hidden at the root. Compressed, encrypted and sparse-only data, alternate data
  streams, and reparse points are shown as unsupported entries (`guest_entry_unsupported`), never followed. Listings of
  up to 1,000 entries carry exact sizes; larger ones carry the index's copy (`sizeExact: false`) and the details read
  the exact size.

exFAT, UDF and ext2/3/4 are recognized by their signatures and named, but not read (`filesystem_unsupported`).

A guest name that is not well-formed text, holds a control character or `/`, or is `.`/`..`, is listed but cannot be
opened (`guest_name_unusable`).

### NTFS in WebAssembly

`apps/api/ntfs-wasm/` is a small Rust crate around `ntfs` 0.4, with a C-like ABI (version 1): open a volume, list a
directory by file record number, stat, read a range. It is built by `scripts/build-ntfs-wasm.mjs` with Rust 1.99.0
(`rust-toolchain.toml`), `--locked` dependencies and remapped source paths, so that the same sources give the same
bytes on any machine; `--check` rebuilds and compares (a CI job does). The committed artifact is
`apps/api/wasm/ntfs-reader.wasm` (about 153 KiB); its SHA-256 is recorded in `src/disk/fs/ntfs-artifact.ts` and checked
before the module is compiled. The image ships only the `.wasm`: no Rust toolchain, no build script.

The module runs in at most 2 `worker_threads` workers (V8 old generation 48 MB, young 8 MB, code 16 MB, stack 4 MB),
each with an imported memory of at most 1,024 pages (64 MiB). The worker reads the disk synchronously through a
`SharedArrayBuffer` (an 8-byte control word and a 1 MiB window) and `Atomics.wait`, while the main thread serves the
read through the same cached, budgeted, cancellable source as every other filesystem. A call that times out (30 s), is
cancelled, traps or exceeds its memory terminates its worker; the next call starts a new one. A worker's reservation of
128 MiB is held against the API's memory accounting while it lives.

### Open disks

An open disk (`session.ts`) keeps its archive reader, entry source, block cache, partition table, opened filesystems
and recent listings, keyed by user, version, archive identity (repository, key, size, SHA-256, modification time),
view and path. It closes 60 s after its last request (and at the latest 10 min after it opened); at most 4 are open,
the least recently used closed first. A reused disk checks at most once a second, with one SFTP `STAT` on its own
connection, that the archive is still the object it opened: one replaced in the repository is `archive_changed`, and
the disk is closed. A reused disk whose connection was lost is opened again once.

### API

A sibling of Archive Explorer's routes, under the same version, administrators only, read-only, `GET` only, with the
same origin, session, same-site-fetch, `no-store` and inert-content guards:

```text
GET /api/v1/admin/vms/:emulatorType/:vmName/versions/:versionId/archive/disk                  ?view&path
GET …/archive/disk/entries        ?view&path&partition&guestPath[&offset&limit]
GET …/archive/disk/entry          ?view&path&partition&guestPath
GET …/archive/disk/entry/preview  ?view&path&partition&guestPath&kind[&offset]
GET …/archive/disk/entry/download ?view&path&partition&guestPath
```

`view` and `path` name the image file exactly as an Archive Explorer listing did. `partition` is an id the summary
returned. `guestPath` is a JSON array of name segments, each as a listing returned it: at most 64 segments, 4,096 bytes
in all, 1,024 a segment, well-formed text, no `/`, no control character, never `.` or `..`. A request never names an
offset into the image, a sector, a cluster, a file record or a repository path; the only offsets are a listing's page
and a hex view's position in the guest file. A segment that matches more than one entry (a damaged FAT, a case
collision) is `guest_entry_ambiguous`, never a guess.

Shapes are in `packages/contracts/src/disk-explorer.ts`; every error code has a sentence in `DISK_EXPLORER_ERROR_TEXT`,
so the web never shows the server's wording.

### Concurrency and resources

| Limit                                   | Value                                   |
| --------------------------------------- | --------------------------------------- |
| Virtual disk capacity                   | 2 TiB                                   |
| Table entries (BAT, L1, block map, GPT) | 4 Mi                                    |
| QCOW2 L2 cache                          | 8 MiB a disk                            |
| Partitions, EBR steps                   | 128                                     |
| Directory entries                       | 20,000                                  |
| Guest path                              | 64 segments, 4,096 bytes                |
| One read                                | 1 MiB                                   |
| Bytes read for one listing              | 32 MiB                                  |
| Block reads for one operation           | 4,096                                   |
| Concurrent operations, queue            | 2, 8 (`disk_busy` beyond)               |
| NTFS workers                            | 2                                       |
| Operation timeout                       | 60 s                                    |
| FAT directory, ISO directory            | 2 MiB, 4 MiB                            |
| Block cache                             | 64 KiB blocks, 8 MiB a disk, 64 MiB all |
| Deflated entries in memory              | 16 MiB each, 64 MiB all                 |
| Open-disk metadata                      | 32 MiB all                              |
| Open disks; idle; maximum age           | 4; 60 s; 10 min                         |

Every allocation that can grow with the image (cache blocks, inflated entries, L2 tables, listings, NTFS workers) takes
a reservation from a budget first, and a refused reservation is `disk_resource_limit`. The budgets add up to well under
the API container's 1 GiB: 64 MiB of cache, 64 MiB of inflated entries, 32 MiB of metadata and 2 × 128 MiB of workers.
Previews and downloads of guest files share Archive Explorer's preview and download slots; summaries and listings have
their own.

Every request's `AbortSignal` (the client going away, the timeout) reaches every read: SFTP reads stop, a worker is
terminated, reservations are released.

### Archive Explorer

A disk image file of the archive (by its name, or any binary file the administrator asks to "Browse as a disk image")
expands in the tree into its partitions, labelled with their number, filesystem and label; a partition whose
filesystem the server reads expands into its directories, listed in pages of 200, and its files open in the same file
panel, with the same viewers (text, Markdown, image, PDF, hex) and download. The Info panel shows the guest entry's
own metadata, its filesystem's, its partition's and the disk's. The breadcrumb names the image, the partition and the
folders. Refusals are shown in the tree, in the contracts' words; only passing failures (busy, timeout, connection)
offer a retry. Nothing about a disk is kept in the browser.

### Integrity

A guest filesystem records no checksum of its files, and the archive's CRC-32 and the manifest's SHA-256 cover the
whole image only, so **a guest file is never "verified"**. Its integrity scope is `guest-none`: a whole read is
`complete` ("read whole, not verified"), any other `partial`. The disk summary says what was proven about the image:
`selective` (only ranges were read) or, for a small Deflated image inflated whole, `entry-crc` (it matched its CRC-32).

## Alternatives rejected

- **Mounting** (FUSE, loop devices, qemu-nbd, libguestfs): privileged, native, writes or caches outside the API's
  read-only model, and turns a malformed image into a kernel or daemon problem.
- **Converting or downloading the image**, on the server or in the browser: gigabytes for kilobytes, and temporary files.
- **NTFS in TypeScript**: a second, unreviewed NTFS implementation. The `ntfs` crate is maintained, `no_std`-friendly
  and its failure modes are contained by the WebAssembly sandbox and the worker's limits.
- **A native NTFS addon**: a native dependency in the API image, and a crash in it is a crash of the API.
- **Offsets from the client**: the server would have to trust them; names from its own listings need no trust.
- **"Verified" for a whole guest file**: nothing it could be checked against exists.

## Consequences

- An administrator can browse, preview and download what a guest holds, for every format, scheme and filesystem of
  the acceptance set, reading kilobytes to a few megabytes of a multi-gigabyte image (see the M1 report).
- The API image gains about 153 KiB of WebAssembly. No new service, configuration, migration or agent change.
- The repository is read a little more while a disk is open (one `STAT` a second at most, on the open connection).
- Large Deflated images are refused until M2 indexes them.

## Deferred

M2: an indexed Deflate source (zran-style checkpoints) for large Deflated entries, preparation jobs. Later: VMDK,
VHDX, differencing disks and backing chains, ext2/3/4, exFAT, UDF, LZNT1-compressed NTFS data, alternate data streams,
following reparse points and links, search inside guest filesystems.
