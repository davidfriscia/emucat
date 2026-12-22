# B5g.5b.2a-A — Olivetti M24 / AT&T PC 6300 hardware fidelity assessment

## Executive summary

EmuCat runs a useful **CGA-compatible** representation of these machines. It uses the fork's actual
`att6300` motherboard branch, an 8 MHz 8086 configuration and a shared BIOS 1.43 payload, but attaches
**Columbia CGA**, not the original Olivetti display controller. The original controller has 32 KiB of
video RAM and can scan 400 independently addressable graphics lines. The pinned core maps 16 KiB
of CGA RAM and mirrors it into the upper half of the aperture; neither its port decode nor its
scanout implements the native mode. The verified runtime and EmuCat construction also have no
native device identity to select. Workbench scaling cannot repair any of these omissions.

The two brand presets share topology and BIOS bytes, not a proof of interchangeability across board
revisions, monitors, keyboard models, disk controllers or firmware. Basic DOS keyboard and floppy
operation are established in a previous exact setup; the native keyboard protocol, battery clock and
HDD configurations are separate gaps. Recommend an explicitly selected M24/6300 video model in the
existing PCx86 video pipeline, validated first on one controller/BIOS/monitor tuple. See the
[implementation proposal](b5g5b2a-m24-implementation-proposal.md).

## Verified baseline and evidence labels

| Item | Exact identity and what was checked |
| --- | --- |
| EmuCat | `davidfriscia/emucat` `develop` at `8ae97315a56b7c49995d82d02d62af3333e70805`, including the R1b deployment verification fix; schema `0041_browser_vm_publication`. |
| PCjs | `davidfriscia/pcjs` `master` at `e141bc9a84e3825f5efbe64399845297806d7690`; the annotated tag for `pcx86-emucat-abi3-b5g5b1-r1b` peels to this exact commit. No later commits were present on either requested ref at the check on 2026-12-21. The fork source was accessible and inspected read-only. |
| Release | `pcx86-emucat-abi3-b5g5b1-r1b`, 737,280 bytes, SHA-256 `f2e4ad715eb6986062b351a08a08fc06995ab2130e2a933aa39ec7593a2edd35`. Downloaded the engine-only release archive, independently hashed the archive and `manifest.json`, and accepted it with EmuCat's baseline `verifyBundle` and [production pin](../../../deploy/browser-construction-runtime-pin.json). |
| Manifest / profile | Manifest `6740780bbb68d1dca5506dc16f7a3563d1ee96115c83d56f2930057709076d5c`; profile `84b4a14f13772417559701f3ffe4fdd3ec166b3d00d8d6df8eb610b65facb1d6`; bridge ABI 3, construction v1 and v2. The six-file archive contains no media. ABI 2 remains a separate runtime lane. |

**S** = verified from the stated source, manifest or archive; not necessarily exercised.
**H** = manufacturer or component documentation inspected in available indexed excerpts.
**G** = previous guest evidence, scoped to its exact report, not rerun here.
**C** = comparative emulator code or explicitly identified secondary evidence.
**I** = inference from evidence. **P** = architectural recommendation.
**U** = unverified hypothesis, missing evidence or inaccessible material.
**V** = requires local guest or hardware validation.

No live Firmware Library, private corpus, production host, physical machine, or proprietary ROM
or disk payload was accessed. The primary manuals were accessible through indexed text in this
environment; the full System Programmer's Guide BIOS listing, schematic signal paths and
revision-specific timing tables were not independently examined. A register claim based on
emulator source is marked **C**, not promoted to **H**.

The [B5g.5a crosswalk](inventory/b5g5a-differential.json), [PCjs inventory projection](../b4-r1/hardware-inventory-projection.md),
[firmware census](firmware-inventory.csv), [provenance](inventory/pcx86_firmware_provenance_refs.csv),
[construction architecture](../b4-r1/machine-construction-definition.md), [delivery workflow](../development-and-runtime-delivery-workflow.md)
and [qualification register](../qualification/outstanding-qualification-register.md) describe distinct
inventory, admission, and evidence layers. Apply [ADR 0071](../../decisions/0071-separate-technical-development-and-licensing.md)
to media and reuse, [0072](../../decisions/0072-browser-hardware-launch-eligibility.md) to qualification,
[0073](../../decisions/0073-pcx86-machine-construction-definitions.md) and
[0076](../../decisions/0076-generated-browser-hardware-and-firmware-library.md) to construction,
[0077](../../decisions/0077-generated-browser-hardware-revisions.md) to VM revisions, and
[0079](../../decisions/0079-pcx86-device-level-nvram.md) to device persistence.

## Historical machine and variant boundaries

**H1/H2** describe a 16-bit 8086 motherboard, not an 8088 PC/XT with a faster clock. The AT&T
manual specifies the 8086-2 at 8 MHz, optional 8087, motherboard RAM in two even/odd DRAM banks
with parity and DMA refresh, and supported totals from 128 to 640 KiB depending on board and
expansion. The 16-bit CPU/memory side uses a bus converter for PC-compatible expansion; the
native display interface, memory wait logic and board I/O must not be inferred from an ISA card
in a generic XT. There are system-board revisions and two physical switch banks. The public
manuals describe an onboard floppy interface, asynchronous serial and parallel facilities, a
speaker, and optional HDD, memory, display enhancement and other expansions.

| Boundary | Olivetti M24 | AT&T PC 6300 | Assessment |
| --- | --- | --- | --- |
| Board and display | **H2** describes the indigenous 6845 display board and optional display controller options board. | **H1**, System Overview and reference material, distinguishes controller/monitor configurations, including P4/P8 controller references and optional Display Enhancement Board (DEB). | Shared architecture is well supported. No verified one-to-one pairing of Olivetti board/character ROM revisions with all AT&T board and monitor assemblies. |
| Regional configurations | **H2/H3** document the Olivetti keyboard interface and operator layouts; language and physical keyboard choice must be recorded per unit. | **H1**, figures 2-25 and 2-26, identifies Model 301 (ten function keys on the left) and Model 302 (function keys across the top), both accepting the AT&T Mouse 6300. | Do not map model numbers, national key legends, monitor phosphor or keyboard-controller firmware solely by brand. |
| HDD and firmware packages | **H3** documents hard-disk/controller diagnostics; exact controller/CHS require the drive, card and BIOS combination. | **H1** documents one 360 KiB floppy plus optional 10/20 MB hard disk, and DTC and WD controller support with 1.43 and later. | Shared system ROM bytes do not imply identical bundled DOS, option ROMs, shipped controller or geometry. |
| BIOS revisions | **S** 1.43 is the EmuCat source; **C** MAME separately lists M24 1.1, 1.21, 1.36 and 1.43. | **S** 1.43 is the selected source. **H1** and the fork's switch comments distinguish older firmware and later disk/DIP behavior. | Exact 1.43 equivalence is verified only for these two dumps. No claim that versions with the same label from other units match or that all revisions expose identical video services. |

The initial scope excludes M24 SP, M28, M240/6300 WGS, 6300 PLUS, and enhanced video boards.
M21 and other rebadges (such as Logabax Persona 1600 and Xerox 6060) are identification leads
only; each would need independent board/BIOS/display evidence. The 6300 PLUS reference used
by 86Box for the **optional** DEB is not authority for the base 6300 motherboard.

## Native video: guest-visible hardware, not output scaling

### Board, I/O and mode selection

**H1/H2.** The 6845 is the address/timing generator, not the entire adapter. Board decode,
arbitration, graphics shift/attribute circuitry and the character generator sit around it.
The base adapter provides 32 KiB of refresh RAM, 40/80-column 25-row text, 320×200
CGA-compatible color, 640×200 CGA-compatible monochrome, and 640×400 one-bit graphics.
The active monitor is a separate choice: the AT&T monochrome monitor displays green
intensities, and an optional color monitor permits color text and low-resolution color
graphics. A 16-color **640×400** DEB mode is not the base board's one-bit mode.

| Surface | Evidence and provisional compatibility contract |
| --- | --- |
| CPU aperture | **C** 86Box `ogc_init` and `ogc_read`/`ogc_write` map `B8000h–BFFFFh` as 32 KiB of distinct storage. PCem also allocates/masks 32 KiB; MAME's M24 adapter requests 32 KiB. **I/V** Probe the upper 16 KiB with unequal values at equal offsets, including byte, aligned word and odd-boundary writes. Do not retain IBM CGA's alias. |
| CGA-facing ports | **C** `3D4h/3D5h` select/access the 6845 (MAME also decodes `3D0h–3D7h` aliases; 86Box's visible switch uses `3D4h/3D5h`); `3D8h` controls text/graphics, video enable, resolution and blink; `3D9h` is color select; `3DAh` carries status. **V** Capture alias decode, implemented register masks, latch/readback behavior and display disable, rather than copying all IBM CGA reads. |
| Extension | **C** Writes to `3DEh`, bit 0, select 400-line addressing **when graphics is active**. Bit 3 selects the upper 16 KiB display page in compatible operation; it need not remap CPU writes. 86Box uses bit 6 in monochrome underline logic. MAME reads back `3DEh`; the compared 86Box and PCem paths do not. `3DAh` monitor/expansion ID bits and retrace behavior also differ. **V** Confirm masks, reset values, IDs, page coverage (including text), and whether `3DEh` reads are defined on the chosen board. Do not add `3DDh/3DFh` DEB behavior or infer it from the base adapter. |
| BIOS selection | **C** The [period-software compatibility survey](http://archives.oldskool.org/pub/drivers/ATT/6300/Software/Software%20supporting%20640x400.html) identifies `INT 10h`, `AH=00h`, `AL=40h` as the OEM 640×400 entry point, distinct from IBM mode `06h`. OEM software can request it through BIOS, then write VRAM directly. **V** Determine the exact 1.43 return mode (`AH=0Fh`), BIOS data-area updates, clear/no-clear semantics and any supplementary BIOS services from local execution. The original BIOS must perform the programming; do not intercept `INT 10h` to force a renderer mode. |
| Direct programming | **I/V** Independently reconstruct the register sequence for the chosen board: trace POST, `03h`, `06h`, `40h` and return to text; log indexed 6845 writes, `3D8h/3D9h/3DEh`, start/cursor addresses, display enable and VRAM initialization. Replay the programming without invoking BIOS `40h` or writing a BIOS mode byte. A normal entry is expected to program the CRTC and video control while output is blanked, initialize the window as requested, then enable output; the actual ordering and values are not asserted here. |
| Detection and reset | **C/V** Mode `40h` and direct adapter/status probing are different ways software can identify or use a compatible mode. MAME's comment identifies an OEM DOS driver leaving extension bit 0 set in text, so status or that bit alone cannot classify a frame. Confirm boot firmware signatures or probes only for software actually selected for testing. Trace cold power, PCjs Machine Reset and keyboard warm reset separately; initialize latches deterministically, let POST establish the display, and measure whether VRAM is retained or cleared on each path. |

### Addressing, colors and timing

**C/I.** The expected standard 640×400 layout at zero display start uses 80 bytes per visible
line and four interleaved 8 KiB banks. In the 86Box/PCem normal line progression the low
two visible row bits select banks in physical order (`B8000h`, `BA000h`, `BC000h`, `BE000h` for
rows 0–3); row 4 resumes at `B8050h`. For the standard timing that gives
`0xB8000 + (y % 4) * 0x2000 + floor(y / 4) * 80 + floor(x / 8)`, with the most
significant bit first inside a byte. This uses 8,000 visible bytes per bank (32,000 total),
leaving 192 bytes in each 8 KiB bank outside the default visible rectangle. Upper banks are
not more colors or a synthetic extension of an IBM CGA frame. A start-address change is a
CRTC address change, not a shift of the CSS image. **V** Confirm the order with physical/BIOS
evidence: PCem and 86Box use a scanline count and a separate line flip-flop; MAME derives
the bank from `RA[1:0]`. The formula above is an oracle candidate for the standard mode,
not a description of arbitrary CRTC programming, and the two emulator paths are not
independent hardware measurements.

**C.** 86Box and PCem emit a fixed bright foreground in the extended mode, whereas MAME uses
the low nibble of color select. The manufacturer's mode list establishes monochrome
**pixel encoding**, not the exact foreground DAC response of every card and monitor.
Capture palette/foreground, blanking and mono/color ID concurrently before making
software-visible color promises. Lower graphics modes have their own compatible palette and
page behavior; a native CRT can repeat lower-mode scanlines physically without exposing
400 independent graphics rows in those modes.

**H1/H2/C/V.** Native monitor timings are board and mode dependent. H1's controller overview
reports nominal 25, 19 and 12 MHz figures for different display modes, not a measured
CRTC input division or vertical rate. It also distinguishes the video-disable capability of
P4 revision 5 and later and P8, relevant when evaluating blanking across cards. The 86Box
path uses a poll/line flip-flop, while MAME
sets a bootstrap raster then reconfigures from its 6845 callbacks. Neither the host
animation rate nor an emulator's bootstrap raster is evidence of the original vertical
refresh. Resolve the specific card's dot/character clock divisions, vertical/horizontal
totals, blank/retrace and `3DAh` duty against a schematic or measured trace. For the pilot,
retrace must advance with emulated time, reliably change during polling, and be consistent
with the documented/programmed raster. Do not publish a universal Hz value from power-line
frequency or generic CGA timings.

### Text, fonts and monitor presentation

**H1/H2.** Both text modes use 8×16 character cells, 25 rows and 400 vertical dots:
80 columns represent 640 active character dots; 40 columns represent 320 character dots
before horizontal repetition/presentation. The base board has a separate character-generator
ROM: Olivetti documents 4 KiB (one character set) or 8 KiB (second set possible). A software
BIOS graphics font is not that ROM. **C** MAME reads 16-row glyphs; 86Box/PCem acquire the
odd/even font rows via the line flip-flop. An 8×8 Columbia font doubled to 16 output rows
cannot reproduce those glyphs.

**C/V.** The attributes and cursor matter to DOS and diagnostic screens: validate intensity
versus blink, cursor start/end and enable/blink, text start/page, and mono intensity/underline
against the chosen board, including cursor behavior while attribute blink is enabled. MAME
transforms certain CRTC writes in `io_write` rather than implementing the PAL/PROM path; it is
not authoritative for masks or cursor endpoints. Native active raster ratio (**640:400 =
8:5**) is a sample ratio, not a measurement of a particular CRT. Keep Workbench's historical
4:3 presentation preference and raw-pixel option without claiming that every original
monitor's physical image was calibrated identically. No optional phosphor/scanline simulation
is needed to qualify genuine VRAM and register behavior.

## Exact fork lifecycle and EmuCat integration

All **S** PCjs links here are pinned to `e141bc9a84e3825f5efbe64399845297806d7690`.

| Stage | Verified source behavior |
| --- | --- |
| Source construction | The [AT&T XML root](https://github.com/davidfriscia/pcjs/blob/e141bc9a84e3825f5efbe64399845297806d7690/machines/pcx86/att/6300/cga/640kb/machine.xml#L3-L16) and [debugger XML](https://github.com/davidfriscia/pcjs/blob/e141bc9a84e3825f5efbe64399845297806d7690/machines/pcx86/att/6300/cga/640kb/debugger/machine.xml#L3-L15) select `att6300`, 8086/8 MHz, 640 KiB, BIOS 1.43, IBM FDC XML and US83. The non-debug XML computer display name `MPC 1600` is not its chipset. Both reference [CDP `cdp-cga.xml`](https://github.com/davidfriscia/pcjs/blob/e141bc9a84e3825f5efbe64399845297806d7690/machines/pcx86/cdp/video/cga/cdp-cga.xml#L1-L5). The M24 tree has the BIOS JSON5 and XML fragment, not a second machine root, `machine.json` or native display ID. |
| Definition to power-on | [ABI 3 `bridge.js`, initialize](https://github.com/davidfriscia/pcjs/blob/e141bc9a84e3825f5efbe64399845297806d7690/tools/emucat-runtime/abi3/bridge.js#L187-L215) owns transferred buffers and calls `initializeConstruction`. [`prepare.mjs`, profile and admission](https://github.com/davidfriscia/pcjs/blob/e141bc9a84e3825f5efbe64399845297806d7690/tools/emucat-runtime/construction/prepare.mjs#L33-L58) and [`definition.mjs`, video rules](https://github.com/davidfriscia/pcjs/blob/e141bc9a84e3825f5efbe64399845297806d7690/tools/emucat-runtime/construction/definition.mjs#L299-L324) restrict models, memory, font routes and conflicts before construction. [`registry.js`, `constructors.video`](https://github.com/davidfriscia/pcjs/blob/e141bc9a84e3825f5efbe64399845297806d7690/tools/emucat-runtime/construction/registry.js#L90-L121) uses `Videox86` and injects validated fonts. `initializeConstruction` creates isolated components, checks native board, ROM mapping/font, bus aperture and storage, and gates start on native readiness ([effective checks](https://github.com/davidfriscia/pcjs/blob/e141bc9a84e3825f5efbe64399845297806d7690/tools/emucat-runtime/construction/registry.js#L526-L625)). There is no runtime XML interpretation, name-based adapter switch, or dormant native model in the profile. |
| Board I/O and CPU | `ChipSet.MODEL_ATT_6300` is a distinct pre-AT identity within a shared engine. [`initBus`](https://github.com/davidfriscia/pcjs/blob/e141bc9a84e3825f5efbe64399845297806d7690/machines/pcx86/modules/v2/chipset.js#L1385-L1421) layers 6300 handlers onto common PIC/PIT/DMA; the [read](https://github.com/davidfriscia/pcjs/blob/e141bc9a84e3825f5efbe64399845297806d7690/machines/pcx86/modules/v2/chipset.js#L6713-L6719) and [write](https://github.com/davidfriscia/pcjs/blob/e141bc9a84e3825f5efbe64399845297806d7690/machines/pcx86/modules/v2/chipset.js#L6816-L6820) tables expose 8041-style data/control/status, both DIP banks and NMI control, not a battery RTC. `inDMATemp` recognizes AT&T BIOS's temporary-register read ([implementation and limitation](https://github.com/davidfriscia/pcjs/blob/e141bc9a84e3825f5efbe64399845297806d7690/machines/pcx86/modules/v2/chipset.js#L3468-L3495)). [`CPUx86.initProcessor`](https://github.com/davidfriscia/pcjs/blob/e141bc9a84e3825f5efbe64399845297806d7690/machines/pcx86/modules/v2/cpux86.js#L788-L810) selects the pre-286 `CYCLES_8088` table for this 8086; frequency is not proof of cycle accuracy, wait-state or prefetch fidelity. |
| Video bus and ports | [`Videox86.MODE/MODEL`](https://github.com/davidfriscia/pcjs/blob/e141bc9a84e3825f5efbe64399845297806d7690/machines/pcx86/modules/v2/video.js#L2433-L2478) enumerates stock modes/models (VDU is a construction route, not a hidden M24 model). [`CARD_SPECS`](https://github.com/davidfriscia/pcjs/blob/e141bc9a84e3825f5efbe64399845297806d7690/machines/pcx86/modules/v2/video.js#L2796-L2804) gives CGA `B8000h`, `0x4000` bytes. `initBus` registers the selected port families; CGA handlers feed `inCRTCData`/`outCRTCData`, `outCardMode` and `inCardStatus`, with no native `3DEh` register ([handlers](https://github.com/davidfriscia/pcjs/blob/e141bc9a84e3825f5efbe64399845297806d7690/machines/pcx86/modules/v2/video.js#L8086-L8325)). [`setMode`](https://github.com/davidfriscia/pcjs/blob/e141bc9a84e3825f5efbe64399845297806d7690/machines/pcx86/modules/v2/video.js#L6048-L6134) maps CGA memory and mirrors its blocks across the 32 KiB window; this is precisely the wrong alias behavior for a native four-bank framebuffer. |
| Scanout and state | `checkMode`/`setMode` derive CGA mode from the emulated card, not from an `INT 10h` result. [`updateScreenGraphicsCGA`](https://github.com/davidfriscia/pcjs/blob/e141bc9a84e3825f5efbe64399845297806d7690/machines/pcx86/modules/v2/video.js#L6920-L7000) addresses two CGA banks; native four-bank scanout is absent. `Card` calculates retrace periods from monitor defaults ([constructor](https://github.com/davidfriscia/pcjs/blob/e141bc9a84e3825f5efbe64399845297806d7690/machines/pcx86/modules/v2/video.js#L1060-L1098)). `Videox86.powerUp`, `reset`, `save` and `restore` reconstruct card state and mappings ([lifecycle](https://github.com/davidfriscia/pcjs/blob/e141bc9a84e3825f5efbe64399845297806d7690/machines/pcx86/modules/v2/video.js#L3967-L4284)); `Computerx86.reset` resets bus then components ([reset](https://github.com/davidfriscia/pcjs/blob/e141bc9a84e3825f5efbe64399845297806d7690/machines/pcx86/modules/v2/computer.js#L1306-L1320)). Internal engine state handling is not an EmuCat persistent machine snapshot. ABI 3 stable capture exports supported storage/NVRAM, not VRAM or CRTC state. |
| Useful existing test | The [compiled fork fixture](https://github.com/davidfriscia/pcjs/blob/e141bc9a84e3825f5efbe64399845297806d7690/tools/emucat-runtime/construction/browser.test.mjs#L739-L766) drives `IN 66h/67h` through a guest on the `att6300` branch. It is not a native video, RTC or real-1.43 POST test. Comparing the B5g.5b fork pin `6fd4c0cb3b56316fbb25bdc6faac2012150f88f1` to R1b showed no `machines/pcx86` delta; R1b did change the bridge/registry for its separate NVRAM work. |

**S.** [The 6300 seed](../../../apps/api/src/hardware-configuration/presets.v1.json#L2129-L2255)
and [M24 alias](../../../apps/api/src/hardware-configuration/presets.b5g5b.json#L271-L285)
resolve to the same component graph, not duplicate boards. The baseline
[API test](../../../apps/api/test/hardware-configuration.test.ts#L36-L48) checks this equality
and distinct BIOS attribution. Effective configuration: 20-bit bus, conventional RAM
`00000h–9FFFFh`, DIP strings `01001000` / `11111001` in engine order, color monitor,
speaker, 16 KiB `cga` and its `cga-2k` font, US83, two 360 KiB bays and no HDC.
`960×480` is authorized presentation size, not guest geometry. The source preset evidence
digests and imported debugger-v1 attachment in the differential inventory are different
objects from actual v2 launch or runtime-qualification digests; do not identify a VM by
copying one of those values. The shared [contract](../../../packages/contracts/src/pcx86-construction.ts#L34-L50),
[semantic validation](../../../packages/contracts/src/pcx86-construction-validation.ts#L371-L414),
compiler and verified profile explicitly reject an unrecognized adapter. The current profile
also has `hdc: null` for `att6300`.

**G.** [B5g.5b](b5g5b-hardware-expansion.md#olivetti-m24--att-6300-boundary) reports PC-DOS 3.30
boot and readable text, keyboard input, write/read on a disposable writable floppy, Gallery
and CGA BIOS mode `06h` pixel evidence through reset for the compatibility lanes; M24 was
created from scratch and 6300 from a preset in the owner recipe. The
[guest harness](../../../apps/api/e2e/generated-machine.e2e.test.ts#L1064-L1184) and
[graphics probe](../../../apps/api/e2e/diagnostic-floppy.ts#L278-L345) are concrete controls,
not 640×400 fixtures or proof of persistent masters. That evidence used the older runtime;
[R1b validation](b5g5b1-r1b-validation.md) documents a separately replayed set of 44 historical
scopes and targeted NVRAM guests, not a newly demonstrated native M24 display, and its listed
nine B5g.5b.1 comparison lanes are COMPAQ/DeskPro, not new M24/6300 tests. Nothing here
reclassifies an exact qualification binding.

### Workbench does not determine the guest mode

1. **Guest:** BIOS or direct I/O programs the adapter; VRAM and CRTC reads and writes are observable.
2. **Native scanout:** PCx86 turns device state into pixels in `canvasBuffer`; status uses its
   width/height and `nMode`, and independently reports aperture and `canvasScreen` presentation size
   ([`nativeStatus`/`displayState`](https://github.com/davidfriscia/pcjs/blob/e141bc9a84e3825f5efbe64399845297806d7690/tools/emucat-runtime/construction/registry.js#L231-L261)).
3. **Presentation:** [`Workbench.tsx`](../../../apps/web/src/workbench/Workbench.tsx#L439-L465)
   uses ABI 3 framebuffer geometry for Raw Pixels, or 4:3 for Historical, with independent
   scaling and fullscreen. [`PCx86Abi3Adapter.verifyStatus`](../../../apps/web/src/workbench/pcx86-abi3-adapter.ts#L203-L226)
   checks the authorized presentation dimensions, not a fixed guest mode. 640×400 fits
   the profile's pixel budget; using the existing pipeline is realistic if the model reports accurate bounds.
4. **Capture:** On the production buffered path [`registry.js`, `screenshot`](https://github.com/davidfriscia/pcjs/blob/e141bc9a84e3825f5efbe64399845297806d7690/tools/emucat-runtime/construction/registry.js#L446-L453)
   encodes **`canvasScreen`**, not `canvasBuffer`. The
   [adapter checks PNG IHDR](../../../apps/web/src/workbench/pcx86-abi3-adapter.ts#L483-L512)
   against the authorized presentation size. The [session](../../../apps/web/src/workbench/session.ts#L1607-L1635)
   previews and uploads the PNG; the [server's media pipeline](../../../apps/api/src/media/process.ts#L166-L192)
   derives the Gallery JPEGs. A correctly sized Gallery JPEG is not a bus-level oracle.

## Keyboard, RTC, storage and firmware

**Keyboard (H1/H2/S/C/V).** The base Olivetti manual identifies a motherboard Intel 8041
with a bidirectional clock/data link, an eight-bit serial transfer and clock-low reset.
Model, language and replacement controller matter: MAME's M24 board config models a
TMS7000 replacement and a separate keyboard MCU/matrix, not proof that all M24s or AT&T
301/302 machines use those MCUs. 86Box models a deluxe keyboard scan table, separate
commands and a keyboard-connected mouse. Per-model timing, make/break bytes, repeat,
cursor/keypad behavior, special keys such as the reported Olivetti CE key and mouse packets
remain to be confirmed on the selected physical layout. In the fork
[`in8041Kbd`/`out8041Kbd`/`in8041Status`](https://github.com/davidfriscia/pcjs/blob/e141bc9a84e3825f5efbe64399845297806d7690/machines/pcx86/modules/v2/chipset.js#L5483-L5554)
deliver data, clear the output-full bit on read, and log the data-port write without
executing the commented-out receive-command call. `receiveKbdData` injects IRQ1 through
the shared pre-AT path ([code](https://github.com/davidfriscia/pcjs/blob/e141bc9a84e3825f5efbe64399845297806d7690/machines/pcx86/modules/v2/chipset.js#L6098-L6122)).
The generic [`Keyboardx86` queue](https://github.com/davidfriscia/pcjs/blob/e141bc9a84e3825f5efbe64399845297806d7690/machines/pcx86/modules/v2/keyboard.js#L1752-L1775)
and US83 are a **functional approximation** for ordinary DOS typing, not sufficient for
all command-sensitive software. US84 is a separate PC/AT-style UI/engine choice, not
historical evidence for this board. ANSI101 and ISO102 (with localized legends) are
enhanced geometries and are not substitutes for the native scan matrix. The
[Workbench templates](../../../apps/web/src/workbench/keyboard-layout.ts#L49-L67)
label physical positions; a dedicated template could display the correct deck in future
but cannot supply missing guest-visible commands or scan sequences.

**RTC (H2/H4/C/S/V).** The battery-backed **MM58174AN**, not an AT-compatible indexed CMOS
device, is documented for the M24. AT&T documents a standby calendar; the exact marking on
all 6300 revisions is not separately confirmed. National Semiconductor documents a 32.768 kHz
timebase, direct four-bit time/date registers (tenths, seconds, minutes, hours, weekday, day,
month), leap-year, stop/start/test and interval controls, not general-purpose setup RAM or
a full year byte. MAME and 86Box map the nibble registers directly to `70h–7Fh`. 86Box's
year reconstruction via the interrupt register is a BIOS-specific lead, not a chip
feature; no RTC IRQ routing or exact BIOS date read/set sequence is claimed. Verify
coherent reads at rollover, guest date writes, retained clock across cold start and
setup/DIP interaction on real 1.43 locally. Configuration switches are physical;
there is no evidence of an AT-style battery-backed configuration array. The fork's
`initRTCTime`/`initCMOSData` and guest CMOS port handlers serve the AT-family path,
not the `att6300` port table. Do **not** apply `pcx86-at-cmos-v1` or
`pcx86-at-cmos-ram-v1`; neither is negotiated for this board. A future clock device can
follow ADR 0079's device-specific boundary if separately authorized, but its clock/time
semantics need their own design, not an opaque AT record or whole-machine state.

**Storage (H1/H2/S/G).** The original µPD765-family floppy controller does DMA transfers
and interrupts on completion; 5.25-inch 360 KiB is the documented AT&T configuration.
The common [PCx86 `FDC.initBus`/`initDrive`](https://github.com/davidfriscia/pcjs/blob/e141bc9a84e3825f5efbe64399845297806d7690/machines/pcx86/modules/v2/fdc.js#L680-L728)
implements conventional floppy commands and IRQ/DMA, with a 40-cylinder, two-head,
9×512-byte geometry for the preset. The recorded round trip is not a claim about drive
timing, change lines, formatting or Olivetti-specific media. Do not infer native 720 KiB
or high-density support from the generic runtime media list. H1's WD/DTC fixed-disk
options (a half-length WD card and full-length DTC card) are configured by drive type;
for example, H1 documents `320h` controller I/O selection with the specified jumper pair.
Similar I/O addresses do not make a generic [`HDC` XT/AT path](https://github.com/davidfriscia/pcjs/blob/e141bc9a84e3825f5efbe64399845297806d7690/machines/pcx86/modules/v2/hdc.js#L816-L880)
equivalent: qualify the card decode, DMA/IRQ, option ROM or BIOS service ownership,
controller type and CHS before any HDD claim. Obtain CHS from Appendix A and the exact
controller/drive markings or INT 13h readback; a drive-type/CHS crosswalk was not verified here.
This pilot has no controller or disk. Do not borrow the IBM XT type table based only
on the stated 10/20 MB size.

| Firmware or hardware ROM | Verified identity and association | Required action |
| --- | --- | --- |
| AT&T and Olivetti BIOS 1.43, date string `04/03/86` | **S** Both `BIOS-143.json5` paths refer to Git blob `746df9605bc64d39548f0e41a63856bca4ea84c9` at the pinned fork. The [inventory](firmware-inventory.csv) records the same 116,749-byte JSON representation SHA-256 `d9c974a657049e31ed3dfcf4647541eb56642b359121028a8e83bf4c020a6e75`, normalized 16 KiB SHA-256 `708e321b6638ae26918d85ea2156af56b3aa098db41b723a5e2eb4b5d856982b`, mapped `FC000h–FFFFFh` (reset at `FFFF0h`). [AT&T provenance](https://github.com/davidfriscia/pcjs/blob/e141bc9a84e3825f5efbe64399845297806d7690/machines/pcx86/att/6300/rom/README.md#L8-L16) and [Olivetti provenance](https://github.com/davidfriscia/pcjs/blob/e141bc9a84e3825f5efbe64399845297806d7690/machines/pcx86/olivetti/m24/rom/README.md#L8-L16) describe distinct input chip names and sources, interleaved from two 8 KiB halves. The library crosswalk and presets keep both source records for one asset. | Use the existing exact owner-managed BIOS; verify actual runtime binding, both attributions and `40h` behavior locally. No new BIOS ingest just to rename the graph. Original split chip dumps are not required if the approved normalized bytes match. Do not infer all other BIOSes are identical. |
| Columbia MPC 1600 character ROM v1.0 | **S** `MPC_VID-1.0.json5`; original SHA-256 `e4f1298fc47f135bd5df68504d5169fdf176dcc65dc3641017f487738f78dc2d`; normalized 2 KiB `e1935cd2bfdf0188775e0bcfd9fdc263dcfb17c81fd465ce1c671269f3d6a2a3`. Current `cga-2k` route consumes it as font data, not a CPU-mapped option ROM. | Preserve it on existing definitions; do not relabel or stretch it into the 16-row character ROM for the new board. |
| Native character ROM and board PROM | **H2/C/U** 4/8 KiB character-generator variants; MAME lists a 4 KiB GO380 character image and a separate CRTC PROM. No exact native font route is present in the baseline approved profile/census. No byte identity, precise layout or association is established for an owner fixture. | Obtain the privately managed board-matched font, document digest/offsets and bind it as a bounded video-font use. Check whether the board logic/PROM can be modeled from verified behavior or requires a separate private input. Neither is a system BIOS nor an arbitrary `C0000h` option ROM. A lab graphics probe could run before a native font is ready; a historically labeled pilot must not quietly use the Columbia font. |
| Other firmware | **C/U** Other BIOS revisions, keyboard MCU/replacement firmware, HDD controller firmware/option ROM, an optional DEB and OEM application/diagnostic images are not the current pair's admitted dependencies. The inventory is not a dump of live associations or private owner holdings. | Treat these as separate exact variants or optional inputs. Confirm whether an HDD card's ROM is present or needed on that card; no new ROM or controller association is proposed for the video pilot. |

## Hardware fidelity gap matrix

Statuses are scoped to the feature named. **Core**, **runtime**, **construction**, **catalog**,
**firmware**, **UI**, and **qualification** identify different gap surfaces. Estimates are relative
to this milestone, not elapsed time. “Requires guest validation” does not mean “Not implemented.”

| Subsystem | Original hardware | Current PCjs | Current EmuCat | Gap | Evidence | Priority | Complexity |
| --- | --- | --- | --- | --- | --- | --- | --- |
| CPU identity / clock | 8086-2, 8 MHz, optional 8087 | Functionally compatible 8086 configuration; generic cycle table | Functionally compatible for booted guest | Core: exact prefetch/wait/timing and optional FPU not qualified | H1/H2, S `CPUx86`, G | Deferred unless blocking | High |
| Board / switches / bus | 16-bit motherboard, bus converter and separate DIP banks | Partially implemented; distinct model, DIP and common peripherals | Same `att6300` graph for both brands | Core / catalog: board revision effects and physical expansion not represented | H1/H2, S `ChipSet.initBus`, compiled DIP fixture | High for verified board/POST, otherwise deferred | Medium–high |
| Memory | Two odd/even banks, parity, refresh, up to 640 KiB | Functionally compatible linear map | Fixed 640 KiB selected | Core / catalog: contention, parity and alternative bank maps require evidence; memory tests may observe differences | H1/H2, S/G | Deferred | Medium–high |
| BIOS / cold POST | Interleaved reset ROM, hardware probes and OEM services | Shared 1.43 mapping, generic video downstream | Functionally compatible on old graph; new POST requires guest validation | Qualification: clean 1.43 POST with native adapter and exact trace; no firmware patch | H1, S/G | Mandatory | Medium |
| CGA graphics | 320×200 and 640×200 compatibility on native board | Functionally compatible IBM CGA model; native compatible page/timing partial at best | `06h` guest evidence on compatibility graph only | Core / qualification: preserve stock CGA and test low modes of the new device | H1, S/G, C | Mandatory | Medium |
| Native graphics | Four-bank 640×400 1bpp and hardware scanout | Not implemented | Not implemented | Core aperture/ports/timing/scanout; runtime profile; construction enum; catalog preset; qualification | H1/H2, C, S | Mandatory | High |
| Text / glyphs | 40/80×25, native 16-row glyphs, cursor, blink and attributes | Partially implemented: CGA text and different font | Functionally compatible DOS text; no native font association | Core / firmware: native glyph/attribute path and declared font layout; qualification | H1/H2, C, S/G | Mandatory for legible native text; high for fidelity refinements | Medium |
| Display and Gallery | Native mono or color CRT; active raster separate from physical presentation | Generic framebuffer and presentation pipeline implemented | Existing pipeline functionally compatible; native raster requires guest validation | Runtime / UI: accurate status and capture for the new tuple; optional monitor metadata | H1, S/G | Mandatory; optional CRT refinements deferred | Medium |
| Keyboard | OEM 8041 protocol, national layouts, dedicated keys/mouse | Partially implemented 8041 port subset with generic scan input | US83 functionally compatible for simple input | Core commands/timing and scan map; UI deck only after mapping; special software can fail | H1–H3, C, S/G | High only for POST/input blockers; otherwise deferred | Medium–high |
| Floppy | Onboard 765-family controller, DMA/IRQ, 360 KiB documented on AT&T | Functionally compatible shared FDC | Two bays with a tested writable 360 KiB guest copy | Qualification: rerun on native display; nonstandard formats unresolved | H1/H2, S/G | Mandatory smoke; no new storage | Low |
| HDD | Optional DTC/WD and BIOS-dependent card/drive geometries | Generic XT/AT HDC implemented; target integration unresolved | Not applicable to existing no-HDC graph; not exposed for this board profile | Core compatibility unresolved; runtime / construction / firmware / catalog / qualification for HDD variants | H1/H3, S | Deferred | High |
| RTC | Standby MM58174AN calendar on documented M24 | Not implemented for `att6300` | Not implemented | Core clock/guest registers; no persistence implementation proposed | H1/H2/H4, C, S | Deferred unless exact guest blocks | Medium–high |
| Persistent setup | Physical DIP switches and a standby clock, no established AT-style setup RAM | AT CMOS device exists, not applicable here | Raw and semantic AT codecs not applicable | No general configuration codec gap shown; future clock-specific scope only | H1/H2/H4, S | Deferred | Separate design |
| IRQ / NMI | Single 8259-class PIC; keyboard, PIT, floppy and device IRQs; parity/channel checks | Partially implemented shared PIC/NMI and keyboard delivery | Functional input/floppy; detailed routing unqualified | Core / qualification: exact NMI sources, interrupt timing and optional routes | H1/H2, C, S/G | High only if POST or video polling depends on it | Medium |
| DMA / refresh | 8237-class DMA; refresh, floppy and optional expansion transfer/waits | Partially implemented; temp read workaround and shared DMA | Functional floppy; no bus timing claim | Core / qualification: DMA flip-flops, segment decode, wait/refresh and diagnostic behavior | H1/H2, S/G | High for observed blockers, else deferred | Medium–high |
| PIT / speaker | Three 8253 channels for tick, refresh and tone | Functionally compatible shared PIT/speaker; generic tick constant | Speaker declared; native divisor/timing requires guest validation | Core: board clock/routing mismatch possible (MAME uses 1.2288 MHz; fork uses 1,193,181 Hz); confirm hardware before changing | H1/H2, C, S | Deferred unless blocker | Medium |
| Expansion | Machine-specific display/keyboard mouse, converter slots and optional boards | Generic serial/parallel/mouse paths exist; OEM expansion not implemented | No native expansion on assessed graph | Core / catalog: do not equate serial mouse to keyboard-connected mouse or DEB to CGA | H1/H2, C, S | Deferred | High |
| Diagnostics | Resident POST plus separate diagnostic programs, CRTC/keyboard/disk tests | Basic BIOS path; compiled probes are narrower | Historical clean compatibility POST, no native diagnostics evidence | Qualification: a real OEM test may expose more than a working DOS prompt | H1/H3, C, G | Mandatory POST; high for OEM diagnostics | Medium |

## Comparative evidence and references

| Reference | What it establishes and what it does not |
| --- | --- |
| **H1** — [AT&T PC 6300 Service Manual](https://www.manualslib.com/manual/1360348/AtAndt-Pc-6300.html), [indexed manual text](https://archive.org/stream/bitsavers_att6300ATT_26191876/ATT_PC_6300_Service_Manual_djvu.txt) | System Overview (motherboard, memory, display controllers, bus converter, Mini-Floppy Disk Units p. 2-34, monitors and keyboards figs. 2-22, 2-25/26); System Test, Resident Diagnostic Error Messages, Installing Hard Disk Controller Board (fig. 3-38), and Appendix A, Hard Disk Controllers / HDUs Supported. Primary for stated components, display modes and diagnostics, not an exact BIOS 1.43 port trace. |
| **H2** — [Olivetti M21/M24 Theory of Operation](https://olivettim24.hadesnet.org/docs/TheoryofOperation.pdf), [archival catalog](https://archive.org/details/olivetti-m21-m24-theory-of-operation) | Motherboard wait logic and memory; DMA, keyboard interface, clock/calendar, floppy interface and Indigenous Display Controller sections. Do not treat all material about optional boards as a base feature. |
| **H3** — [Olivetti M24 Installation and Operator's Manual](https://www.manualslib.com/manual/1410365/Olivetti-M24.html) | Keyboard and System Test/Autodiagnostics sections, including keyboard, video, diskette and HDD/controller tests. Does not identify the exact privately available diagnostics disk version. |
| **H4** — [National Semiconductor MM58174A data sheet](https://media.digikey.com/pdf/Data%20Sheets/National%20Semiconductor%20PDFs/MM58174A.pdf) | Register organization, oscillator and standby behavior; board address decode comes from separate evidence. |
| **U/H leads** — [AT&T System Programmer's Guide and BIOS listing](https://archive.org/details/att-6300-system-programmers-guide), [Olivetti/AT&T schematic/service collection](https://archive.org/details/m-24-att-6300-psg), [AT&T GW-BASIC programming guide](https://archive.org/details/bitsavers_att6300999GuidePC6300GWBASICbyMicrosoft1985_16538724) | These identify primary materials for follow-up. The listing OCR/full schematics were not available for a direct, revision-matched register comparison in this session. |
| **C — 86Box** | [`vid_cga_olivetti.c` at `aecbd91`](https://github.com/86Box/86Box/blob/aecbd91d9daeea453dd14a7904c2d7924824ac59/src/video/vid_cga_olivetti.c#L100-L185), `ogc_out`, `ogc_in`, [`ogc_poll`](https://github.com/86Box/86Box/blob/aecbd91d9daeea453dd14a7904c2d7924824ac59/src/video/vid_cga_olivetti.c#L455-L485) and [`ogc_init`](https://github.com/86Box/86Box/blob/aecbd91d9daeea453dd14a7904c2d7924824ac59/src/video/vid_cga_olivetti.c#L715-L761) isolate Olivetti state, reuse CGA helpers and model 32 KiB, line flip-flop and optional DEB separately. Source explicitly reports a 6845 write/read diagnostic failure. [Motherboard source](https://github.com/86Box/86Box/blob/aecbd91d9daeea453dd14a7904c2d7924824ac59/src/machine/m_xt_olivetti.c#L500-L700) models commands, keyboard IRQ and mouse; [`mm58174_init`](https://github.com/86Box/86Box/blob/aecbd91d9daeea453dd14a7904c2d7924824ac59/src/machine/m_xt_olivetti.c#L325-L343) registers the RTC range. This is not a 1.43 guest result. |
| **C — PCem** | [`vid_olivetti_m24.c` at `02d38ce`](https://github.com/sarah-walker-pcem/pcem/blob/02d38cec4e20136908a526130cc39bf0d0e14838/src/video/vid_olivetti_m24.c#L45-L103), `m24_out`/`m24_in`, and [`m24_poll`](https://github.com/sarah-walker-pcem/pcem/blob/02d38cec4e20136908a526130cc39bf0d0e14838/src/video/vid_olivetti_m24.c#L247-L284) implement the extension and scanline split independently from generic CGA dispatch, but are related to 86Box's implementation lineage. Shared conclusions are not hardware corroboration. |
| **C — MAME** | [`isa8_cga_m24_device` at `83e7f7b`](https://github.com/mamedev/mame/blob/83e7f7b5b91124bb5ce351468b944e8415277726/src/devices/bus/isa/cga.cpp#L1720-L1920) subclasses the CGA base, uses HD6845S, separate start offset, transforms certain writes and selects separate 1bpp row update. [`m24_state::m24_io`](https://github.com/mamedev/mame/blob/83e7f7b5b91124bb5ce351468b944e8415277726/src/mame/olivetti/m24.cpp#L450-L479) and [machine configuration](https://github.com/mamedev/mame/blob/83e7f7b5b91124bb5ce351468b944e8415277726/src/mame/olivetti/m24.cpp#L543-L629) separate RTC/PIT/PIC/DMA and the replacement keyboard controller. The [M24 driver is marked not working](https://github.com/mamedev/mame/blob/83e7f7b5b91124bb5ce351468b944e8415277726/src/mame/olivetti/m24.cpp#L673-L678); useful device evidence, not a qualification oracle. |
| **S/C — upstream PCjs** | [`jeffpar/pcjs` at `3b212b1`, 6300 XML](https://github.com/jeffpar/pcjs/blob/3b212b11ec5a6b3237e77f73f37ef31cf53aef3e/machines/pcx86/att/6300/cga/640kb/machine.xml) still points to Columbia CGA; the inspected upstream PCx86 [video source](https://github.com/jeffpar/pcjs/blob/3b212b11ec5a6b3237e77f73f37ef31cf53aef3e/machines/pcx86/modules/v2/video.js) has no corresponding native model on that route. No suitable native implementation was found to enable or cherry-pick. This was not a census of all third-party forks. |

**Reuse boundary.** Use observed behavior, primary documentation and independent tests, not
comparative source copied or translated into PCjs. 86Box and PCem carry GPL-family terms;
MAME is a mixed-license tree (the compared `cga.cpp` declares BSD-3-Clause). PCjs's MIT
software license expressly excludes third-party archival programs, images and documentation.
Check actual file notices and distribution obligations separately if reuse is ever proposed.
Neither source visibility nor this assessment authorizes reuse, or import/publication of
any firmware, disks or diagnostics. No comparative code is required by the recommendation.

## Open evidence gates

- Identify one exact native card revision, monitor class and privately managed 16-row font.
  Verify the 1.43 `40h` path, physical port readback/ID behavior, VRAM order and address units,
  CRTC masks, raster timing, cursor/blink and POST/reset behavior. Compare differing emulator
  interpretations against an independent trace or manufacturer specification.
- No historical workload has been run here. Verify one OEM application/driver, its actual
  selected adapter and a unique upper-bank pixel result, on the pinned local candidate.
  A successful DOS boot or a screenshot of the correct size is not that evidence.
- Defer general CPU cycle fidelity, expansion, new storage and device persistence. Investigate
  keyboard/IRQ/PIT/RTC changes only if the selected BIOS or workload demonstrably requires them;
  document any blocker rather than silently substituting another board.
