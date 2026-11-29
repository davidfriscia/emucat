# 0065: Agents write large Deflate entries seekable, with an Embedded Seek Index; the server reads them directly

**Status:** Accepted (M4). Extends [0063](0063-deflate-random-access.md) (large Deflated images) and
[0064](0064-disk-overview-and-production-hardening.md) (Disk overview). Keeps the archive format of
[0052](0052-vm-clones.md) and the ZIP64 rules of [0061](0061-zip64-duplicate-records.md). Changes no compression
method, no entry list, no manifest, no protocol, no database schema and no configuration variable.

## Context

Since 0063, a deflated disk image larger than 16 MiB is explored by **preparing** it first: the server reads the whole
compressed entry once, checks it against its CRC-32, and keeps an index of checkpoints (with their 32 KiB windows) in
memory. On MARS that is a wait of seconds to minutes per image and per server restart, and the index is lost with the
process. The feasibility assessment (`emucat-assessments/seekable-deflate`) measured the alternative: an agent that
writes the stream with restart points while packaging costs about ±0.05 % in size and no measurable CPU, and lets a
server read any part at once, without a scan, a window or WebAssembly.

## Decision

### 1. What an M4 agent writes

- **Policy unchanged.** Whatever was Stored stays Stored; Deflate levels stay 6, or 1 from 256 MiB. Only deflated files
  of at least **4 MiB** change.
- **Restart points.** Such a file is one raw Deflate stream (method 8) with a **full flush** (`Z_FULL_FLUSH`: an empty
  stored block, byte-aligned, dictionary reset) before every interval of input after the first. Segment _k_ starts at
  uncompressed offset _k_·interval and decodes on its own. There is no flush after the last byte, so there is no empty
  trailing segment: `count = max(0, ceil(size / interval) − 1)`.
- **Interval.** 4 MiB, or the smallest larger power of two whose index fits the extra field in the worst case (up to
  2^30). At 4 MiB that covers entries up to 64 GiB; a larger entry gets 8 MiB, and so on. An entry too large for any
  interval is written as before, with no index.
- **Embedded Seek Index (ESI) v1**, extra field ID **0x4345**, in the entry's **central** directory record only:

  | Offset | Size | Field                                                                                    |
  | ------ | ---- | ---------------------------------------------------------------------------------------- |
  | 0      | 4    | `"ESI"` and version `0x01`                                                               |
  | 4      | 1    | flags: bit 0 = restart points need no dictionary (must be set); no other bit in v1       |
  | 5      | 1    | `interval_log2`, 16–30                                                                   |
  | 6      | 4    | `count`                                                                                  |
  | 10     | 8    | the entry's compressed size                                                              |
  | 18     | 4    | the entry's CRC-32                                                                       |
  | 22     | …    | `count` unsigned LEB128 deltas: minimal, at most 7 bytes, each ≥ 1; offset _k_ = sum 1…k |
  | end−4  | 4    | CRC-32 of the bytes before it                                                            |

  Its worst case is bounded before anything is written: the extra field holds at most 65,535 bytes, less a ZIP64 record
  (28) and the ESI header (4), so the payload may take 65,503. A segment's compressed size is at most
  `interval + interval/1024 + 65,536`, which bounds every delta.

- **One ZIP64 record** per entry, written with the sizes it needs; ESI never replaces or moves it. The `zip` crate
  wrote two for large entries, which the server has resolved since 0061; an M4 agent no longer writes them.
- **No new entry, no sidecar, no manifest change, no new method.** Every ZIP reader sees an ordinary Deflate entry. The
  index is validated by the agent before it is attached, and left out (with a warning) if it does not validate.

The `zip` crate offers no full flush and no way to write a raw central extra, so packaging and clones use a small
streaming writer of their own (`agent/src/zip_writer.rs`), whose headers match what the crate wrote. Packaging still
streams, holds one 1 MiB buffer and never buffers an image.

### 2. Clones

- **Agent clones** copy every entry's compressed bytes unchanged, with their ESI when it is valid for those exact
  bytes (size, CRC-32, count, offsets within the entry), and without it otherwise. An index is never rebuilt or guessed.
- **Server clones** already copy central extras (without their ZIP64 records, which they write again once), so the ESI
  survives them byte for byte.

### 3. What the server does with it

- **Discovery is free.** The record is in the central directory, which the archive index has already read. An ESI is
  parsed and checked against the central record (size, CRC-32, count, minimal varints, strictly increasing offsets,
  every segment within its bound, nothing trailing) before it is used, and never decides an entry's size, method, CRC
  or identity.
- **Access.** A deflated entry larger than 16 MiB with a valid ESI is read **`seekable`**: a read decodes only the
  segments it covers, with Node's zlib on its thread pool. No preparation, no scan, no WebAssembly. Smaller entries are
  still inflated whole and checked against their CRC-32, which costs little and proves more.
- **Every segment is checked on its own**: a non-final segment followed by an empty final block must be one complete
  stream; the last one must be complete on its own; every input byte must be consumed; the output must be exactly its
  length (output beyond it is refused as soon as it is produced). Decodes are bounded server-wide (2 at once, 32
  waiting), time-limited (20 s), and decoded segments share the segment cache budget of 0063 (4 per open disk).
- **Integrity is stated as it is.** The summary's `integrity` is `segments`: each segment read decoded completely and to
  its exact length. The whole image's CRC-32 is not checked, because the whole image is not read. The Disk overview
  never says "The whole image matched its CRC-32 and sizes" for a seekable image. Restore and verification, which read
  everything, still check every CRC-32 and SHA-256.
- **Fallback, once.** An unsupported record (another version or flag, an interval above 16 MiB) or an invalid one means
  "read as any other deflated entry" (the legacy path of 0063), never "unreadable". A segment that fails to decode
  rejects that entry's index: the open disk is closed, the rejection is remembered (up to 256 entries, until restart)
  and logged once, and the next open uses the legacy path. It never goes back to the index, so there is no loop.

### 4. A mixed fleet

Archives stay plain ZIP, so **every agent restores every archive**: an older agent ignores the extra field and inflates
the stream sequentially, which yields the same bytes and CRC-32. Older agents keep writing archives without an index;
those are read through the legacy path, as before. There is no migration and no bulk repackaging: an existing version
gets an index only when a new version or a clone is written by an M4 agent (an agent clone of an archive without an
index copies it as it is).

## Alternatives considered

- **A checkpoint index built by the server and stored next to the archive** (a sidecar): an extra object to keep
  consistent, write access to the repository, and a first full read anyway.
- **A custom compression method or an extra entry:** breaks other readers or changes the manifest's view of a version.
- **The index in the local header, or in both:** local headers are written before the data, when the offsets are not
  known; patching them means seeking back over large extras, and nothing reads them.
- **Writing each segment as its own temporary ZIP and copying it raw:** doubles the I/O of packaging.
- **Forking the `zip` crate:** a larger surface to maintain than a writer of a few hundred lines.

## Consequences

- New versions written by M4 agents open at once in the Disk Image Explorer, with no preparation and no index in
  memory beyond a few decoded segments.
- Archives grow or shrink by about ±0.05 % (measured in the M4 report); packaging time and memory do not change
  measurably.
- The server trusts nothing in the index it has not checked, and a bad index costs one failed read, then the legacy
  path.
- The agent must be updated by hand (Windows), as always; until then, nothing changes for that agent's archives.
- Validated before MARS (M4 report, section 8): seekable reads over real SFTP survive a dropped connection, a
  cancellation and a replaced archive without rejecting the index, and never read the whole entry. In the production
  API image at its 1 GiB limit, the combined load peaked at 314 MiB, with no OOM, nothing written to disk, and every
  image reopening through its expected path.
