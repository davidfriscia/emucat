# B5f.5a — Sound Blaster assessment and construction checkpoint

**Status: not launchable.** This checkpoint adds offline projection, not runtime
admission, a Creator entry, or a Workbench control.

## Exact source and scope

The [Windows 95 Installation Machine](https://www.pcjs.org/software/pcx86/sys/windows/win95/install/)
links `machines/pcx86/compaq/deskpro386/vga/4096kb/soundblaster/machine.xml`.
The XML at B5f.4 source `66bf9c592e9384d2c14482b197c2a63bd6c1d482` projects to
`289bf94c46b01d69137faab1b6ea4051c6d370dec7b4d731854e242a4ba3b64f`:

| Component | Effective source |
| --- | --- |
| CPU and memory | 80386 at the engine default of 16 MHz, 32-bit bus; 640 KiB conventional at `0`, 384 KiB COMPAQ high at `0xFA0000`, 3 MiB extended at `0x100000`. |
| Firmware and display | COMPAQ BIOS dated 1988-01-28, 32 KiB at `0xF8000`, aliases `0xF0000`, `0xFFFF0000`, `0xFFFF8000`; IBM VGA with the 1986-10-27 option ROM and native font notification. |
| Input and removable storage | US84 keyboard, COM1 serial mouse, second serial adapter, two 1.44 MiB floppy drives. The web page overrides the XML floppy selection with MS-DOS 5.00 720 KiB disk 1. Neither mount is a hardware parameter. |
| Fixed storage | Primary AT PIO with the COMPAQ table. XML type 5 is `940/6/17/512` (49,090,560 bytes); the page overrides it to type 4, `1023/8/17/512` (71,233,536 bytes). Type 4 exceeds the current Local/Server envelope; XML projection does not authorize or implement that page override. |
| Audio | One Sound Blaster 2.0 (`sb2`), DSP version 2.01, base `0x220`, IRQ 7, DMA 1, and AdLib-compatible OPL ports `0x388–0x389`. |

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

No runtime, firmware, install media, profile, review, persistence envelope, or VM binding was
published or changed. Windows 95 driver playback and HDD install/cold-boot acceptance are pending.
