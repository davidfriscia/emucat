# 0066: VMDK disk images are read on the server, in place, for three hosted sparse profiles only

**Status:** Accepted (M5). Extends [0062](0062-disk-image-explorer.md) (Disk Image Explorer),
[0063](0063-deflate-random-access.md) (large Deflated images), [0064](0064-disk-overview-and-production-hardening.md)
(Disk overview and hardening) and [0065](0065-seekable-archive-packaging.md) (seekable entries). Changes no archive
format, no agent, no manifest, no protocol, no database schema, no migration and no configuration variable.

## Context

VirtualBox exports (OVA) and many VMware and VirtualBox virtual machines keep their disks as VMDK. Until M5 the Disk
Image Explorer recognised a `.vmdk` name and refused it as an unsupported format, so an OVA's only disk could not be
browsed. The feasibility assessment (`emucat-assessments/vmdk-support`) measured the four real images the owner keeps
(a Xenix 386 OVA, a Windows XP SP3 OVA, a DOS 6.22 and a Windows XP standalone VMDK, all VirtualBox) and found that the
profiles they use are small, well specified and can be read through the existing ByteSource → CachedSource →
VirtualDisk chain with the existing budgets, without a native dependency, WebAssembly or an external executable.

## Decision

### 1. What is read

Only a **single-file, hosted sparse VMDK whose descriptor is embedded** in it, in one of three profiles:

| Profile                          | Directory                                 | Grains                                   |
| -------------------------------- | ----------------------------------------- | ---------------------------------------- |
| Stream Optimized, footer-indexed | at the end (footer, end-of-stream marker) | zlib, one marker per grain               |
| Stream Optimized, front-indexed  | after the descriptor                      | zlib, one marker per grain               |
| Monolithic Sparse                | after the descriptor, redundant copy kept | uncompressed (zero grains and holes too) |

The embedded descriptor must name **exactly one** `SPARSE` extent, whose file name equals the archive member's own
base name (the server passes the authorized member name; the VMDK cannot point elsewhere), whose capacity equals the
header's, with `parentCID=ffffffff`, `createType` matching the profile, and only known fields (`version`, `CID`,
`parentCID`, `createType`, `encoding`, `ddb.*`). Its text is UTF-8 or ASCII without control characters.

### 2. What is refused, each with its own message

External descriptors and extents, multiple extents, `monolithicFlat`, split (`twoGbMaxExtent*`) images, snapshots,
differencing and linked clones (any non-null parent), encrypted VMDKs (`encryption`, keys), raw device mappings, the
legacy `COWD` format, unknown flags, versions or compression, and any descriptor that does not match the member. Every
check is on bytes: a `.vmdk` name only makes the tree offer the file as a disk image.

Out of scope, and not offered: modifying a guest, converting an image, extracting a whole image, keeping an index
between requests or restarts, and decoding in the browser.

### 3. How it is read

- **Validation before use.** Header and footer agree; the grain size (4 KiB–1 MiB, a power of two) and table size
  (128–1,024 entries, a power of two) are bounded; the directory is at most 2 MiB; tables, descriptor, grains and
  markers may not overlap or exceed the member; a Monolithic Sparse image's redundant tables must equal the primary
  ones where they are read; each marker's LBA must match its grain; a zlib grain must inflate to exactly one grain and
  consume exactly its declared input.
- **Partial, lazy reads.** Only the header, descriptor, directory, the grain tables a read needs and the grains it
  touches are read. Nothing is read ahead, and the image is never read whole.
- **Memory.** Every directory, table and grain buffer is reserved in the global disk metadata budget before it is
  read or decoded. A zlib grain is inflated by Node's built-in zlib into **one** output chunk a byte larger than the
  grain (`chunkSize`, `maxOutputLength`), so neither several chunks nor a concatenated copy is made, plus a 64 KiB
  reservation for zlib's native state. At most **four** decoded grains (256 KiB) are kept per disk
  (`vmdkGrainCacheBytes`, also charged to the global budget). Decodes go through `DecodeSlots(2, 8)`: two at a time,
  eight waiting, the rest refused as busy.
- **Cancellation.** A request given up on stops waiting at once: its waits race its own and the disk session's abort
  signals. A grain decode already running is not interrupted; it finishes for any reader still waiting for it, keeps
  its memory reserved until it settles, and its result or failure is always observed. A reader given up on before its
  decode starts starts none (M5.1). Closing a session releases its reservations and cache once its last decode has
  finished.
- **Every source.** It works on each way an archive member is read: a TAR member (OVA, physical view), ZIP Stored,
  ZIP64 Stored, a small Deflated entry in memory, a large Deflated entry prepared through the legacy index (0063) and
  an M4 seekable entry (0065).

### 4. What a person sees

A VMDK opens on its Disk overview like any other disk, with the facts _Variant_, _Index layout_, _Virtual capacity_,
_Grain size_, _Internal compression_ and _Extents_, and the warning that only the structures and grains visited were
checked. Partitions, filesystems, previews and downloads are those of 0062.

## Consequences

- An OVA's disk can be browsed in place, without importing the VM or extracting the image.
- No new dependency: the decoder is about 600 lines of TypeScript using Node's own zlib.
- One browse of the owner's Windows XP OVA measured a tracked decoder memory peak of 497,242 B with the cache
  (235,094 B without), under the assessment's 512 KiB guardrail. This is a measurement for that fixture and that
  browse, not a general bound: what bounds every image is the per-disk cache, `DecodeSlots(2, 8)` and the global disk
  metadata budget, each reservation made before its buffer exists.
- VMDK variants outside the three profiles remain refused; adding one needs its own decision. The profiles were checked
  against the owner's two VirtualBox OVAs and two standalone VMDKs and against synthetic images, not against every
  exporter: an OVA works only when its disk is in one of the profiles.
- Verification is selective: a VMDK has no whole-image checksum, and the server does not compute one.

## Amendment (M5.1): provenance and review

- **Provenance.** The decoder, its recognition and its first tests were written by an earlier GitHub Copilot session
  and committed as recovered (`1766fd9`); the takeover reviewed and fixed them (M5 report, section 4). An independent
  review of M5 then found that a decode could be left without an observer when its reader was cancelled during a
  cached grain-table lookup (M5-02); M5.1 fixed it (`9f1d1d1`) and narrowed the cancellation statement above to what
  the code does. Findings in code shared by every format (NTFS worker retirement, shared openings) are in the
  [M5.1 report](../reports/emucat-m5-1-lifecycle-linux-acceptance-report.md).
- **Evidence strength.** Real-image correctness rests on representative guest files and directory listings compared
  with QEMU and 7-Zip, not on every file. A version's catalogued archive SHA-256 says the archive is the one registered;
  it says nothing about the guest bytes the decoder produces.
- **Open.** The robustness gate on malformed input (declined in M5) remains open; native Linux container acceptance
  and Linux browser acceptance are M5.1 Stage A, not yet run.
