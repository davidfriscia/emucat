# B5f.5b — Optical assessment and catalog checkpoint

**Status: qualified on the combined ABI 3 release; not deployed to MARS.** Content
detection, upload and catalog browsing are available independently of whether
a particular VM has a qualified optical runtime.

## Exact source and scope

The [IBM 5170 ATAPI page](https://www.pcjs.org/machines/pcx86/ibm/5170/vga/cdrom/)
links `machines/pcx86/ibm/5170/vga/2048kb/cdrom/machine.xml`. The
`2048kb` directory name is historical: the XML declares 640 KiB conventional and
3,456 KiB extended at `0x100000`. Its 8 MHz 80286 uses a 24-bit bus, IBM AT BIOS Rev 3
(1985-11-15), IBM VGA option ROM dated 1986-10-27, US84, two serial adapters and COM1 mouse.
The unchanged XML at the candidate source `39729bd4e0ee2070147e4c0e76feb2de1f5f862c`
projects to `770e7a9f328a44e8d9a6aed5222f766b061aaba5d1cfa80fb5a355f0d8cc8d3a`.

| Controller | Exact structure                                                                                                                                                                                                                                                           |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Floppy     | FDC with A at 1,440 KiB and B at 1,200 KiB, no media bound by the recipe.                                                                                                                                                                                                 |
| Fixed disk | Primary AT PIO (`0x1F0–0x1F7`, control `0x3F6`, IRQ 14), AT type 2 `615/4/17/512` (21,411,840 bytes) in slot 0. The formatted site disk is excluded.                                                                                                                      |
| Optical    | Secondary ATAPI PIO (`0x170–0x177`, control `0x376`, IRQ 15), one type-0 removable CD-ROM at position 0. IDENTIFY PACKET reports `PCJS CD-ROM`; INQUIRY reports `PCJS.ORG`; reads carry 2,048-byte logical sectors. The site mount and external library URL are excluded. |

The compiler emits one `atapi` component with an empty drive, independently
of `hdc` and `fdc`. It does not infer a disk template, path, boot media, or
qualification. The existing profile refuses `optical.atapi.secondary-pio`.

## Native engine evidence

The original browser page initialized both controllers, mounted the site disk as C
and reached Windows 3.1 Program Manager in disposable Chromium. In its PC-DOS
3.30 prompt, `D:` followed by `DIR` identified the mounted volume and listed
its root. The browser retrieved six named 32 KiB server chunks (HTTP 200).
The guest's boot configuration uses `VIDE-CDD.SYS` and `MSCDEX`, linked by
device name `MSCD001`; the driver scans `0x170` with IRQ 15 among its configured
interfaces. A read-only CD-to-HDD copy returned success and the 2,841-byte
destination was listed on C. The disposable C disk was not exported. These are
real guest observations on the public reference, not the EmuCat runtime.

A separate Chromium source probe called the fork's native packet handlers and
served bounded HTTP 206 fixtures. It observed INQUIRY (type 5, IRQ 15), unit
attention `06/28` on initial insert and replacement, and not-ready `02/3A` on
eject. READ(10) returned the expected markers across a 32 KiB chunk boundary and
at LBA 300,000. Four requests transferred 262,144 bytes for a **650 MiB synthetic
address space**; eight 32 KiB chunks remained in the native cache with no requests
pending. This is native packet and transport evidence, not the authenticated
Workbench path or a real guest installation.

The engine dispatches TEST UNIT READY, REQUEST SENSE, INQUIRY, READ(10), SEEK
(acknowledgment only), READ TOC (format 0), MODE SENSE (selected pages), and PLAY
AUDIO (no playback). No guest-controlled START STOP/eject or READ CAPACITY packet
path was observed in the source; host mount/eject calls change the mounted source.
The native site can fetch chunk directories or use HTTP Range to read ISO and
extract 2,048-byte payloads from some 2,352-byte raw sectors. This is not a
BIN/CUE track interpreter or support for mixed-mode, CD audio, or multisession.
The native path is not a suitable authorization boundary: the Workbench must
replace direct URLs and bound packet buffers, requests, errors and stale completions.

## Software Library and Workbench

The existing inventory, SHA-256 scan, publication and orphan workflow are
retained. A bounded ISO 9660 descriptor check validates both byte orders,
2,048-byte sectors, volume and root-directory extents, and the descriptor terminator.
An extension or magic string alone does not qualify a data ISO. Explicit Verify
rescans can add the new diagnostic to a previously recognized, unchanged ISO
without changing its identity or descriptive metadata. No schema or reset.

Small media still use the existing bounded batch upload. The set's CD-ROM ISO
form uploads in sequential 8 MiB-or-smaller requests, validates the completed
ISO and publishes it at the same filesystem location the census would discover.
The existing floppy, HDD and reverse-proxy envelopes are unchanged. Provenance,
set revision and asset digest are retained; canceled staging is never published.

The candidate Media Browser and Drive Bay distinguish CD-ROM from floppy
geometries. In compatible configurations they support explicit insert,
replacement and eject, a filter, and native controller activity. The owner-only
range route checks the exact qualified VM, normal session authorization,
cataloged media identity, requested digest, on-disk fingerprint, and an aligned,
bounded range. The isolated runtime requests blocks over its mount-specific
port and does not receive a URL, cookie, host path, or write primitive.

The combined archive exercised native guest sector reads through the private
port across a 650 MiB address space, then ejected the ISO and excluded it from
capture. The API independently returned the exact authorized bytes as HTTP 206
and rejected invalid ranges, changed identities, anonymous sessions and
runtime-origin callers. No guest or firmware bytes are published.

On the exact IBM AT binding, PC-DOS 3.30 loaded the reference driver and
MSCDEX. It listed D, read markers from separated extents of the 650 MiB ISO,
copied the near marker to C, saved the HDD to the Server, and reread the
copied marker after cold boot. The SHA-256 of the Software Library original
was unchanged.

The selection is a read-only reference, retained through Stop/Start within
the Workbench session. It is not yet a persistent association across browser
reload. Local, Server and Both still capture HDD/floppy state only. Full guest
acceptance on the new artifact is accounted for separately from packet,
catalog and endpoint tests.
