# Archive Explorer in the web application

How Archive Explorer is built in the browser: its interface primitives, its file panel, and the archive worker that
opens archives inside a version's archive. The decisions are [0056](decisions/0056-archive-explorer.md) (the server
side, previews, downloads) and [0058](decisions/0058-browser-local-nested-archives.md) (this layout and nested
archives).

## Icons and toolbars

`lucide-react` is the application's icon library. Import each icon by name (`import { Info } from 'lucide-react'`),
never the whole set, and never load icons from a CDN. Do not add a second icon library, or use emoji or Unicode
symbols as icons.

| Component                                           | Use                                                                                              |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `IconButton`                                        | An action. `label` is its accessible name and tooltip; `loading` shows a spinner and `aria-busy` |
| `IconToggleButton`                                  | A state: `pressed`, `onPressedChange`; announces `aria-pressed`                                  |
| `Toolbar`                                           | `role="toolbar"`; Left/Right/Home/End move between its controls; text fields keep their arrows   |
| `ToolbarGroup`, `ToolbarSeparator`, `ToolbarSpacer` | Grouping (`role="group"` with a label), a vertical rule, a push to the end                       |
| `InfoPopover`                                       | A button that opens a non-modal dialog over the content; Escape and outside clicks close it      |
| `FileTypeIcon`, `fileIconKind`                      | The one place file icons are decided (below)                                                     |

All are in `apps/web/src/components/ui/`, with styles under "Icon buttons, toolbars and information popovers" in
`styles.css`. Keep words where an icon would be ambiguous: the VM files / Stored entries switch, the encoding, offsets,
page numbers, zoom percentages, ASCII/CP437.

### File icons

| Kind                      | Icon                    | Decided by                                             |
| ------------------------- | ----------------------- | ------------------------------------------------------ |
| Directory (closed / open) | `Folder` / `FolderOpen` | Entry type                                             |
| Archive                   | `FileArchive`           | An archive node, or an archive extension               |
| Text / document           | `FileText`              | `.txt`, `.md`, `.nfo`, …; detected text; `.pdf`        |
| Configuration             | `FileCog`               | `.cfg`, `.ini`, `.ovf`, `.nvr`, `CONFIG.SYS`, …        |
| Source code               | `FileCode`              | `.c`, `.asm`, `.bas`, `.html`, …                       |
| Image                     | `FileImage`             | Image extensions; detected image                       |
| Binary                    | `Binary`                | `.bin`, `.rom`, `.dat`; detected binary                |
| Disk image / optical      | `HardDrive` / `Disc`    | `.img`, `.vhd`, `.vmdk`, … / `.iso`, `.cue`, `.chd`, … |
| Executable                | `FileTerminal`          | `.exe`, `.com`, `.bat`, `.sys`, …                      |
| Link                      | `Link2`                 | A link inside a nested archive                         |
| Unknown                   | `File`                  |                                                        |

The icon only suggests. What a file is for previews always comes from its bytes.

## The file panel

```text
[←] [icon] name                                     (← only below 768 px)
     VM files › utilities.zip › docs › manual.pdf   (breadcrumb, buttons reveal in the tree)
[modes] | [viewer controls …]        [Browse][Download][Info]
┌───────────────────────────────────────────────────────────┐
│ preview: fills the remaining height, scrolls once, inside │
└───────────────────────────────────────────────────────────┘
status: encoding · image size · page · bytes · integrity · warnings
```

A viewer (`viewers.tsx`, `PdfViewer.tsx`) renders its controls inside `<ViewerTools>` and its status inside
`<ViewerStatus>` (`chrome.tsx`). Those are portals into the panel's toolbar and status bar. File details are under
**File information**, archive details under **Archive information**.

## Where a file comes from

`FileSource` (`archive-explorer/source.ts`) hides whether a file is read by the server (`remoteSource`) or by the
browser from a nested archive (`nestedSource`). Both yield `ArchiveEntryDetails` and `ArchivePreviewBytes`, so every
viewer works with both. `integrityScope` says what a check means: `server`, `nested-crc` (the nested archive's
CRC-32), or `nested-none` (TAR).

## The archive worker

```text
apps/web/src/archive-local/
  limits.ts        every browser-side limit, with its default
  errors.ts        error codes and their words
  bytes.ts         readers, CRC-32
  zip.ts tar.ts gzip.ts   format readers (0056's checks, 0057's TAR endings)
  inflate.ts       bounded streaming inflate (fflate)
  detect.ts        names and signatures; disk images are never archives
  images.ts        header dimensions; PPM, PCX, TGA decoders
  engine.ts        one opened archive: index, reads, details
  host.ts          the archives held, the cache, eviction
  worker-handler.ts archive.worker.ts protocol.ts   the worker
  client.ts        the page's side: requests, abort, slots, dispose
```

`ArchiveExplorerDialog` creates one `LocalArchiveClient` and disposes it when it closes. `dispose()` is not final:
React's StrictMode cleans up effects once on mount, and a later request starts a new, empty worker. The tree
(`Tree.tsx`) holds what it shows of each nested archive (its index and directories), and the worker holds the
bytes. When the worker releases an archive, the tree collapses that branch.

### Browser memory

What can be released explicitly, and what is left to garbage collection:

| Resource                                  | Released by                                                                            |
| ----------------------------------------- | -------------------------------------------------------------------------------------- |
| The worker, every payload and index in it | `client.dispose()` (dialog closed) → `Worker.terminate()`: immediate                   |
| One archive and everything inside it      | Eviction (`host.release`): its references dropped, memory reclaimed by the worker's GC |
| An API download in flight                 | Its `AbortController`, on collapse or close                                            |
| A worker operation in flight              | `cancel` message, checked between slices; termination as the last resort               |
| Image `blob:` URLs                        | Revoked when the image is no longer shown                                              |
| Download `blob:` URLs                     | Revoked 10 s after the save starts                                                     |
| PDF documents                             | `destroy()` with their PDF.js worker when the file changes or the dialog closes        |
| Preview bytes on the page                 | Dropped with the file panel; reclaimed by garbage collection                           |

The 128 MiB cache budget counts payloads owned and an estimate of the indexes. It is not a measurement of the tab:
see decision 0058 §6 for the transient buffers outside it.

## Disk images

Decision [0062](decisions/0062-disk-image-explorer.md). The server reads guest filesystems; the browser only shows
them, and keeps nothing of a disk.

### For administrators

**Opening a disk.** In Archive Explorer, a disk image (`.img`, `.vhd`, `.qcow2`, `.vdi`, `.iso`, a floppy) has a disk
icon and an arrow: expand it to see its partitions, then a partition to see its folders. Selecting the image shows its
Disk overview. A disk saved without an extension (86Box often does this) is offered as a potential disk image when it
is selected (below). Guest files open in the usual viewers and can be downloaded one by one. The image
itself is never downloaded or copied.

| Supported                                                                       | Not yet                                                             |
| ------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| RAW hard disks and floppies, also without an extension                          | VHDX                                                                |
| VMDK: Stream Optimized (OVA exports) and Monolithic Sparse, one embedded extent | VMDK split, flat, external, multi-extent, encrypted, snapshots, RDM |
| VHD fixed and dynamic (86Box, Virtual PC)                                       | Differencing disks, QCOW2 backing files, snapshot chains            |
| QCOW2 v2 and v3, also with compressed clusters (QEMU)                           | Encrypted QCOW2, external data files                                |
| VDI fixed and dynamic (VirtualBox)                                              | VDI differencing                                                    |
| MBR with extended partitions, GPT, floppies, CDs                                |                                                                     |
| FAT12, FAT16, FAT32, with long names                                            | exFAT, ext2/3/4, UDF, HFS                                           |
| NTFS: folders, files, times, attributes, short names                            | NTFS compressed or encrypted files, alternate streams, links        |
| ISO 9660, High Sierra, Joliet, Rock Ridge                                       | UDF-only DVDs                                                       |

**Explore as disk image.** A disk image is recognized by its name (`.img`, `.vhd`, `.qcow2`, …) and opens in the
tree. Any other file of at least 64 KiB, such as an 86Box hard disk without an extension, has an **Explore as disk
image** button in its File panel. The server decides from the file's structure (a partition table with known
partitions or filesystems, a boot sector, an optical volume, a disk format's header), never from a signature alone.
A file that is not a disk says so, and stays shown as a file.

**Disk overview** ([decision 0064](decisions/0064-disk-overview-and-production-hardening.md)). Selecting a disk
image shows its **Disk overview**, not its bytes: format, capacity, image size and compressed size, how the server
reads it (directly, decompressed in memory, through its embedded seek index, or through an index it prepared), how it
was checked, its preparation, the partition table, a to-scale
layout of its partitions, and each partition with its filesystem and label. Selecting a partition shows its
**Partition overview**. **Hex view** shows the image's bytes, only when chosen. Every value is one the server read
from the image or the archive; a value it could not read is not shown.

**Potential disk images.** A binary file of at least 64 KiB without a disk image's name is checked when it is selected:
its first 36 KiB are compared with what disks start with. If they hold a disk structure, the panel says "This file
looks like a disk image", names that structure, and offers **Explore as disk image** and **Show its bytes**, without
loading the bytes. If they are only disk-like, the bytes are shown with **Explore as disk image** above them. Once
explored, the file is treated as a disk image (arrow, icon, Disk overview) for as long as the page is open, also after
closing and reopening Archive Explorer.

**Large Deflated images** ([decision 0063](decisions/0063-deflate-random-access.md)). An image stored in the archive
with Deflate compression (the archive's Info says "Deflated") has no random access: reaching byte N means
decompressing everything before it. The agent stores files without a known disk-image extension this way. Images up
to 16 MiB (floppies, small disks) are decompressed into memory and browsed. A larger one is **prepared** first: the
server reads it once, in full, checks it against its CRC-32, and keeps an index of checkpoints in memory, so that any
part of it can then be read directly.

- An image whose compressed size is at most 64 MiB is prepared as soon as it is opened.
- A larger one shows how much must be read, and a **Prepare** action.
- The tree shows the preparation's progress, and **Stop preparing** stops it.
- Once ready, the image is browsed like any other. Its Info says "read once in full and checked against its CRC-32,
  then read at random through an index".

Nothing is written to disk. The index is kept for 15 minutes after its last use, and a server restart forgets it, so
the next exploration prepares it again. Images stored uncompressed, and images inside TAR or OVA files, are read in
place and never need preparing.

**Seekable images** ([decision 0065](decisions/0065-seekable-archive-packaging.md)). Since M4, an agent writes a
deflated file of 4 MiB or more with restart points every 4 MiB, and records where they are in an **Embedded Seek
Index** in the archive. Such an image larger than 16 MiB opens at once, with nothing to prepare: the overview says
**Read by: Seekable Deflate** and shows the index (`ESI v1, N restart points every 4 MiB`). The server decodes only the
4 MiB segments a read needs, and checks each one completely, so the overview says that each segment read was checked;
the whole image's CRC-32 is checked when it is restored or verified, not when it is explored. Versions written by
earlier agents, and an index the server does not support or finds wrong, are read as above (the overview then says
why the index is not used).

**OVA files and VMDK** ([decision 0066](decisions/0066-vmdk-disk-image-support.md)). An OVA is a TAR file, so its
members are read in place. VirtualBox and VMware usually export their disks inside it as Stream Optimized VMDK. Such a
disk is browsed when its VMDK is one of decision 0066's three profiles (not every OVA qualifies: the profiles were
checked against the owner's two VirtualBox OVAs and synthetic images, not against every exporter or version), in place
and partly: only the VMDK's header, descriptor, directory and the grain tables
and grains a read needs are read, and at most four decoded grains are kept per disk. A standalone `.vmdk` in a ZIP
archive (Stored, ZIP64, Deflated, prepared or seekable) is read the same way, as is a Monolithic Sparse VMDK. The Disk
overview shows the VMDK's variant (Stream Optimized or Monolithic Sparse), its index layout (footer or front), grain
size and internal compression. The VMDK must hold its descriptor and exactly one extent, which names the file itself;
split, flat, multi-extent, externally described, encrypted, snapshot, differencing and raw-device VMDKs are refused,
each with its reason. A VMDK carries no checksum of its contents, so only the structures and grains read are checked.

**Capacity and size.** A disk's **capacity** is what the guest sees (for example 15 GiB); the **image size** is the
file in the archive. A dynamic VHD, QCOW2 or VDI grows only with what was written, so it can be far smaller than its
capacity; a RAW or fixed image is as large as its capacity. The disk's Info shows both.

**Read-only.** Nothing is ever written: not to the archive, the repository, the server's disk or the browser's
storage. No image is mounted, converted or extracted.

**Integrity.** The archive checks cover the whole image, and a guest filesystem records no checksum of its files, so
a guest file is shown and downloaded as read, **not verified**. If the archive is replaced in the repository while a
disk is open, the next request says so and the disk is closed.

- **Which rows expand.** A file whose name `isDiskImageCandidate` accepts (`.img`, `.ima`, `.vfd`, `.flp`, `.dsk`,
  `.raw`, `.hdd`, `.vhd`, `.qcow`, `.qcow2`, `.vdi`, `.iso`, `.vmdk`, and the recognized but refused `.vhdx`)
  gets an expand arrow and a Disk overview. Any other binary file of at least 64 KiB offers "Explore as disk image",
  which asks the server (`TreeRequest.asDisk`). Nested archives' files are never browsed as disks.
- **Candidates and the right panel (M3).** Entry details carry `diskCandidate` (`disk`, `undecided`, `not-disk`,
  `unsupported`, and the structure found), from the server's `diskHeadHint`, which shares the preparations' head
  rules. `FilePanel.tsx` shows the candidate card for `disk`, the inline action for `undecided`, and the server's
  refusal after a failed exploration. `DiskPanel.tsx` renders the Disk overview (from the summary's `disk.facts`,
  layout and partitions) with Hex view as a second mode, and the Partition overview. Its Prepare and Stop run the
  tree's own preparation, so both show one state. `Tree.tsx` remembers the server's recognitions in `recognizedDisks`,
  keyed by VM, version, view and path, for the page's lifetime; `disk_not_recognized` removes one.
- **Rows.** `Tree.tsx` adds two row kinds: `partition` ("Partition 1 · FAT16 · “LABEL”", or "Whole disk · ISO 9660")
  and `guest` (a guest directory or file). A guest row's key is `G\0image\0partition\0JSON(path)`, so the same name in
  two partitions or two images never collides. Guest directories load in pages of 200 with "Show more".
- **Files.** `guestSource` (`source.ts`) is a `FileSource` with `origin: 'guest'` and `integrityScope: 'guest-none'`:
  the same viewers and download as any file, through `fetchGuestPreview` and `downloadGuestFile` (`api.ts`). A
  complete read says "read whole, not verified": a guest filesystem records no checksum.
- **Info.** `DiskFacts` (`FilePanel.tsx`) shows the guest entry's own facts, then its filesystem's, its partition's
  and the disk image's (format, source in the archive, partition table, warnings).
- **Errors.** `problems.tsx` merges `DISK_EXPLORER_ERROR_TEXT`. Only passing failures (`disk_busy`, `disk_timeout`,
  connection errors) offer a retry; every refusal (unsupported, too large, malformed) is final for that row.

## Testing

- `test/disk-explorer.test.tsx`: disk rows, partitions, guest listings and paging, previews, Info and refusals in
  jsdom, against stand-in disk routes. `e2e/disk-explorer.browser.test.ts`: the same in a real browser, with the
  production bundle, including abandoning reads when the dialog closes.
- `test/disk-explorer.test.tsx`, "Disk overview (M3)": overview without hex, Hex view, Partition overview, the candidate
  card and the undecided banner, Show bytes, recognition memory, preparing and stopping from the overview.
  `apps/api/e2e/disk-extensionless.e2e.test.ts`: the same with the real API, SFTP and a browser.
- `test/archive-local/*.test.ts`: the readers, limits, bombs, cache and client, in Node.
  `test/archive-local/zip64.test.ts` holds the ZIP64 cases of decision 0061, mirroring the server's.
- `test/archive-nested.test.tsx`, `test/archive-explorer.test.tsx`: the interface in jsdom, with the real worker
  handler run in the same thread, under StrictMode.
- `e2e/archive-explorer.browser.test.ts`: the production bundle in Edge, Chrome or Chromium, served with nginx's MIME
  types, against a stand-in for the archive routes. See [testing](testing.md#browser-tests-of-the-web-application).
