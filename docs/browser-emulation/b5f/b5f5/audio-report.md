# B5f.5a — Sound Blaster assessment and construction checkpoint

**Status: qualified on the combined ABI 3 release; not deployed to MARS.** The
construction, native playback bridge and Workbench controls are independent of
the catalog's runtime-specific qualification.

## Exact source and scope

The [Windows 95 Installation Machine](https://www.pcjs.org/software/pcx86/sys/windows/win95/install/)
links `machines/pcx86/compaq/deskpro386/vga/4096kb/soundblaster/machine.xml`.
The unchanged XML at the candidate source `39729bd4e0ee2070147e4c0e76feb2de1f5f862c`
projects to `927f1c4115c9b0fd713e26ece82c64d79f8db4c807673bdbca3259b638d6b275`:

| Component                   | Effective source                                                                                                                                                                                                                                                                 |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| CPU and memory              | 80386 at the engine default of 16 MHz, 32-bit bus; 640 KiB conventional at `0`, 384 KiB COMPAQ high at `0xFA0000`, 3 MiB extended at `0x100000`.                                                                                                                                 |
| Firmware and display        | COMPAQ BIOS dated 1988-01-28, 32 KiB at `0xF8000`, aliases `0xF0000`, `0xFFFF0000`, `0xFFFF8000`; IBM VGA with the 1986-10-27 option ROM and native font notification.                                                                                                           |
| Input and removable storage | US84 keyboard, COM1 serial mouse, second serial adapter, two 1.44 MiB floppy drives. The web page overrides the XML floppy selection with MS-DOS 5.00 720 KiB disk 1. Neither mount is a hardware parameter.                                                                     |
| Fixed storage               | Primary AT PIO with the COMPAQ table. XML type 5 is `940/6/17/512` (49,090,560 bytes); the page overrides it to type 4, `1023/8/17/512` (71,233,536 bytes). Type 4 exceeds the current Local/Server envelope; XML projection does not authorize or implement that page override. |
| Audio                       | One Sound Blaster 2.0 (`sb2`), DSP version 2.01, base `0x220`, IRQ 7, DMA 1, and AdLib-compatible OPL ports `0x388–0x389`.                                                                                                                                                       |

`soundblaster` is a distinct, closed construction component. It does not depend on the
machine ID or guest OS. Projection rejects unreviewed resource settings; semantic validation
rejects duplicate cards and parallel adapters that also use IRQ 7. The existing profile lacks
`audio.soundblaster.sb2` and refuses the definition independently of the compiler.
Older definitions and their digests are unchanged (ADRs 0070–0073).

## Evidence and limits

- Disposable Chromium 141 loaded the original page, created its guest canvas and fetched the
  referenced DOS floppy with HTTP 200. This is not a Windows installation or a guest audio test.
- A disposable Chromium source probe against PCjs `543da2f04cdbb48fbf718045b20ada4f22128557`
  exercised the native Sound Blaster port handlers, emulated cycle timers with a test clock,
  a deterministic channel-1 DMA feed, and actual Web Audio output through an analyser.
  The DSP returned reset byte `0xAA` and version 2.01. PCM produced 8,192 DMA samples and IRQ 7
  (peak 0.387, maximum RMS 0.275 on a normalized scale). OPL was tested independently without
  DMA (peak 0.249, maximum RMS 0.190). These are measured signals, not evidence from a DOS driver,
  a cross-origin Workbench, or the compiled ABI 3 artifact.
- Native audio uses the chipset Web Audio context, cycle-timed render buffers and bounded
  scheduling. The card implements 8-bit PCM/ADPCM and OPL; the source explicitly excludes SB16
  commands. The native gesture handler is document-local; autoplay behavior in the isolated
  Workbench, app-level gain/mute, pause/reset flushing and per-session cleanup remain unverified.
- `pnpm --filter @emucat/contracts build` and `pnpm --filter @emucat/api exec vitest run
test/pcx86-construction.test.ts test/pcx86-capability-profile.test.ts --maxWorkers=1` passed
  (23 tests); the compiler CLI independently projected the exact tagged XML.

## Candidate implementation

The fork constructs the card from the validated resource tuple and reports the
effective resources over ABI 3. Sound Blaster audio uses a separate session-owned
Web Audio context and output gain; native PC Speaker audio keeps its existing
path. The Display's Motif Audio menu controls a browser-local mute/volume
preference. The candidate delegates only autoplay permission to Sound Blaster
frames and can ask for a direct, user-initiated activation inside the frame.
Pause, reset, Stop and disposal flush scheduled sources. No input permissions or
runtime-origin network permissions were relaxed. Existing artifacts do not
advertise or receive the new command.

The combined artifact passed browser measurements of actual OPL output, its
mute path and pause behavior in the isolated runtime, independently of the
earlier uncompiled PCM probe. Real PC-DOS 3.30 ran separate directly generated
PCM and OPL utilities and produced measurable signals in the Workbench. The
exact Type-5 HDD passed installation, explicit Server save and cold marker
readback. Windows 95 driver playback
and the larger Type-4 HDD's persistence were not established. The combined
pin and its exact review descriptor are delivered together; there is no
media envelope or existing VM binding change.
