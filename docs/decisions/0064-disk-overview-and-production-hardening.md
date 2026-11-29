# 0064: Disk images open on a Disk overview; candidates are hinted from their head; the disk path is hardened

**Status:** Accepted (M3). Extends [0062](0062-disk-image-explorer.md) (Disk Image Explorer) and
[0063](0063-deflate-random-access.md) (large Deflated images). Keeps the read-only, diskless repository model of
[0055](0055-server-repository-access.md) and [0056](0056-archive-explorer.md). Changes no archive, no agent, no
protocol, no database schema and no configuration variable.

## Context

After M2, the project owner reported that `486-dos622ita/104mb-dos622ita` (RAW, MBR, FAT16, 109,051,904 bytes, no
extension, Deflated by the agent) was still not recognized on MARS. Tracing the whole path locally, with the owner's
**real agent archive** of that VM (270,667,536 bytes, made by the agent's own packaging) through the API, SFTP and a
real browser, gave the same result on M2's code and on M3's: the file is listed, **Explore as disk image** prepares it
in about 0.25 s (21 checkpoints, 25 KB of index) and shows Partition 1, FAT16. Nothing local reproduces the report.

What M2 did leave weak is discovery. The tree recognizes disks by name only, so the file had no expand arrow; selecting
it loaded its hex, and the action was a button among the hex viewer's controls. Whether MARS ran M2 at all when the
report was made, whether the browser had an older bundle, and whether the archive on MARS is the one examined locally
are not known here. They are production facts, collected by the read-only procedure of
[the M3 runbook](../runbook-0064-mars.md#9-extensionless-disk-diagnostic-procedure). This decision does not claim a root
cause.

M2 also opened a recognized disk image on its bytes, so a disk looked like any binary file in the right panel, and its
generic warning about a compressed entry's hex suggested a download that is refused for disk images.

## Decision

### 1. A disk candidate hint, from the head the details already read

`GET …/archive/entry` (details) reads a binary file's first bytes to detect its type. For a file of at least 64 KiB it
now reads 36 KiB instead of 4 KiB (through the first ISO 9660 volume descriptor, at 32 KiB) and returns
`diskCandidate: { verdict, structure }`:

| Verdict       | Meaning                                                                                                                                                   |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `disk`        | The head probe of preparations (0063) would accept it: a partition table with known entries, a boot sector, an optical volume, a QCOW2, VDI or VHD header |
| `undecided`   | Something disk-like that needs more than the head to judge (an MBR whose entries are of unknown types, an extended partition chain beyond 36 KiB)         |
| `not-disk`    | No structure: zeros, noise, a lone `55 AA`                                                                                                                |
| `unsupported` | A disk format that is recognized but not read yet (VHDX, VMDK)                                                                                            |

- The rules are the head probe's own (`judgeHead` in `head-probe.ts`), shared, so the hint and the preparation never
  disagree on what the same bytes are. `probeDiskHead` itself is unchanged.
- It is a **hint**. Exploring the file still decides, on the server, from the whole structure.
- The cost is bounded: the 36 KiB are part of the details request, once per selected file. For a Deflated file they
  come from the same bounded inflation that already produced the first 4 KiB. No other entry is probed, and the tree
  never asks.

### 2. A recognized disk opens on its Disk overview; Hex is a mode

The right panel distinguishes the selection states of the brief:

| State                              | Right panel                                                                                                               |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Ordinary archive entry             | File Viewer, as before                                                                                                    |
| Potential disk image (`disk`)      | "This file looks like a disk image", the structure found, **Explore as disk image**, **Show its bytes**; no hex is loaded |
| Undecided (`undecided`)            | File Viewer, with an inline **Explore as disk image** above the bytes                                                     |
| Recognized disk image              | **Disk overview**: identity, capacity and storage, how it is read, partitions, a to-scale layout                          |
| Preparation required / in progress | Disk overview with the preparation's state, **Prepare** / **Stop preparing**; the tree shows the same state               |
| Prepared disk image                | Disk overview with its index (checkpoints, size)                                                                          |
| Partition                          | **Partition overview**: scheme, type, offset, size, filesystem, label, browse status                                      |
| Guest directory / guest file       | Unchanged (listing; File Viewer, "read whole, not verified")                                                              |
| Unsupported or invalid candidate   | "Not explored as a disk image: …" with the server's reason; the file stays a file                                         |

- Every value shown is one the server read from the image (`disk.facts`, layout, partitions) or from the archive's
  directory. Nothing is computed from a name, and an unknown value is not shown.
- **Hex view** is the second mode of a disk's panel, loaded only when chosen.
- The overview and the tree share one preparation state: neither starts work of its own.
- The compressed-entry hex warning no longer suggests downloading the entry.

### 3. Recognition is remembered for the page, by archive identity

Once the server has opened a file without a disk image's name as a disk, the tree treats it as one for the page's
lifetime. The key is the VM, the version (whose archive never changes), the view and the path. Reopening Archive
Explorer shows it as a disk without asking again. A `disk_not_recognized` answer forgets it. Nothing is stored in the
browser beyond the page, and no name-based guess is remembered.

### 4. A lost repository connection is reconnected once, also mid-read

`DiskSessions.use` already reopened a session's connection once when the repository said it was unavailable. A
connection dropped under an open disk surfaces as `upload_interrupted` or `repository_unreachable` from the SFTP
layer, which M2 did not count as a lost connection: an open disk answered `502` on every request until it was closed.
These two codes now trigger the same single reconnect. A preparation whose connection is lost fails with that code
instead of `disk_worker_failed`, so the browser offers the retry the code allows.

### 5. Hardening without new limits

- **Memory.** No limit changes. The combined ceiling of every pool (section 6 of the runbook) is about 1 GiB in theory.
  Under the M3 stress load (three large preparations, four stored disks browsed, previews, downloads, repeated), the
  process grew by at most 186 MiB, and did not keep growing across rounds. `EMUCAT_API_MEMORY_LIMIT` stays `1g`.
- **Deflate decoder.** A coverage-guided, differential fuzzing crate (`apps/api/deflate-wasm/fuzz`, cargo-fuzz,
  nightly) checks the engine's build and extract against zlib-rs and miniz_oxide, and its ABI against misuse. It is a
  development tool: not in CI, not in the image, and its corpus is not committed.
- **Gated tests** for stress, amplification and archives past 4 GiB run on demand, with real or large inputs that are
  never committed.

## Consequences

- An extensionless disk is offered as one when it is selected, not only once its bytes are shown. Its preparation still
  starts only on **Explore as disk image** (automatically below 64 MiB compressed, as in 0063).
- A details request for a binary file of at least 64 KiB decodes 32 KiB more of its head.
- The extensionless issue on MARS stays open until the MARS acceptance (runbook section 5, Scenario A) passes or the
  diagnostic procedure identifies another cause.

## Not done (M4 or later)

Seekable packaging (`Z_FULL_FLUSH`), persistent indexes, VMDK and VHDX, new filesystems, write access.
