# B5g.5b.2a-B — Native Olivetti Graphics Controller

PCx86 owns the `m24-ogc` video device. EmuCat selects it explicitly, supplies verified
private firmware, and presents the resulting guest display through the existing Workbench.
Selecting an `att6300` motherboard does not change ordinary CGA hardware.

## Device and reference tuple

The pilot models an Olivetti GO380-class Indigenous Display Controller with a color monitor,
an `att6300` motherboard, an 8 MHz Intel 8086, 640 KiB of conventional RAM, BIOS 1.43,
the existing US83 keyboard path, and two 360 KiB floppy bays. It represents both the
Olivetti M24 and AT&T PC 6300 under this exact shared topology, not all board revisions
or shipping configurations. The brands retain separate system BIOS source attribution.

The CPU sees `B8000h–BFFFFh` as four independent 8 KiB banks. In the 640×400 one-bit mode,
the low two raster bits select banks in physical order and the CRTC word address selects
the byte pair within each bank. For the standard timing each bank supplies 100 lines of
80 bytes, with the most significant bit drawn first. The CRTC start address selects the
starting word; the compatible graphics modes use two banks in the selected display page.
The page bit does not remap CPU accesses.

The device handles the indexed CRTC ports and aliases at `3D0h–3D7h`, mode control at
`3D8h`, color select at `3D9h`, and status at `3DAh`. It implements the native graphics
and compatible page selection bits of the `3DEh` control latch. Graphics enable plus the
native control bit selects the four-bank scanout; the bit alone does not turn text into
graphics. The original BIOS can select `40h` through `INT 10h`. A directly programmed
controller produces the same scanout without changing the BIOS mode metadata. No BIOS
patch or interrupt hook is involved.

The 80- and 40-column modes render the same 8×16 original character cells; their
logical rasters are 640×400 and 320×400 respectively. The compatible graphics rasters
are 320×200 and 640×200. Pixel scaling into the authorized 640×400 presentation surface
does not determine the guest mode or create native scanlines. Cursor, text attributes
and display start reuse PCx86's buffered text renderer. Status and blink advance with
emulated CPU cycles; the browser repaint cadence is not a guest clock. The timer and
standard-mode renderer are not verified for cycle-exact timing, arbitrarily programmed
rasters, or every GO380 revision. No physical monitor measurement is claimed.

Machine Reset reconstructs the volatile control latches and the native memory mapping.
EmuCat exports neither VRAM nor the controller registers on stop. There is no new
clock, hard disk controller, battery-backed store, keyboard protocol, DEB, or general
PCjs hardware expansion program.

## Construction and application boundaries

The ABI stays at 3. Construction v2 adds `m24-ogc` and `m24-ogc-4k`, requiring
`video.m24-ogc` and `video.font.m24-ogc-4k`. The closed profile, recipe, verifier and
construction schemas retain the older models and versions. Native readiness checks
the effective adapter, eight distinct 4 KiB bus blocks, monitor, font and display
before starting the CPU. ABI 2 retains its original video source and pin.

The change follows [ADR 0070](../../decisions/0070-browser-runtime-release-delivery.md)
for paired release delivery, [ADR 0072](../../decisions/0072-browser-hardware-launch-eligibility.md)
and [ADR 0076](../../decisions/0076-generated-browser-hardware-and-firmware-library.md)
for separate structural admission and qualification, and
[ADR 0073](../../decisions/0073-pcx86-machine-construction-definitions.md) for construction
ownership. [ADR 0079](../../decisions/0079-pcx86-device-level-nvram.md) is unchanged.

The Configurator has additional, opt-in native recipes for each brand. The original
CGA recipes, identities, defaults and serialized definitions are unchanged. A generated
v2 machine uses the existing stopped Edit Hardware / Restore Previous Hardware flow
to change its adapter under [ADR 0077](../../decisions/0077-generated-browser-hardware-revisions.md).
It preserves the machine, Gallery, and media identities. There
is no automatic conversion, no v1 revision support, and no database migration.
Workbench aspect, scale, fullscreen, screenshot bounds and Gallery processing continue
to use the shared pipeline. Missing or incorrect firmware and absent runtime capability
block native launch instead of selecting Columbia CGA.

## Private firmware identities

| Use                        | Exact required decoded SHA-256                                     |  Bytes | Route                                             |
| -------------------------- | ------------------------------------------------------------------ | -----: | ------------------------------------------------- |
| BIOS 1.43, date `04/03/86` | `708e321b6638ae26918d85ea2156af56b3aa098db41b723a5e2eb4b5d856982b` | 16,384 | Existing BIOS use, mapped at `FC000h`, no aliases |
| Olivetti GO380 258 PQBQ    | `2e0388c9e5c53432679a4a87fbe7705f55585420a55d2004ad2c1ea78119fda8` |  4,096 | Video font, `m24-ogc-4k`, no CPU mapping          |

The GO380 original and normalized bytes are identical. The file matches the GO380
character image identified by the comparator listed in the [assessment](b5g5b2a-m24-hardware-assessment.md).
The dump has a single bank of 256 characters with 16 consecutive rows per character,
top to bottom, most-significant pixel bit on the left. It is not a BIOS software font,
a Columbia CGA font, or an 8×8 font expanded by repeating rows. The separate display
logic PROM is not supplied as character data. The local interleaved BIOS matched the
already managed normalized BIOS; its local representation does not replace the two
existing library source records.

Use the existing private Firmware Library, not the runtime archive, for both uses.
[ADR 0071](../../decisions/0071-separate-technical-development-and-licensing.md) governs
the distinction between exact technical identity and redistribution. The fork's
original `tools/emucat-runtime/abi3/m24-diagnostic.mjs` generates the DOS program and
the two diagnostic floppy forms without private payloads.
