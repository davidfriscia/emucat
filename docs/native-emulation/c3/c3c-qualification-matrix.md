# C3c — Native qualification matrix

Each row covers both exact executables in the [qualification report](c3c-native-qualification-report.md).
**Settings** means observed in Qt with the supplied ROM set; **saved** means emitted by the emulator
after accepting that dialog; **Inspector** means interpreted from the original synthetic CFG.
Chipset, bus composition, nominal capacity, loader defaults and conditional board wiring use pinned
source where the UI cannot establish them. No row implies runtime activation or a boot result.

| Input                          | Inspector: core hardware                                                                                                                                                           | Native Settings and saved comparison                                                                                                                                                                                                                                                                                                                                | Result                                        |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| `ibmpc`                        | IBM PC (1981), discrete ISA/cassette, Intel 8088 4,772,728 Hz, 8087, 64 KiB from 640 KiB; IBM CGA and two 360K floppy drives.                                                      | Both show 4.77 MHz, 8087, 64 KiB and CGA, and save the exact CPU/RAM. 5.3 adds a PC/XT keyboard. The source-expected first IBM BIOS differs by release; both corresponding files are present in their ROM trees.                                                                                                                                                    | Match                                         |
| `ibmat`                        | IBM AT, discrete ISA/ISA16, Intel 80286 8 MHz with no FPU, 512 KiB, Adaptec AHA-154xC, ambiguous HDC token; MFM 1024/15/26 (204472320 bytes) and SCSI 0:05 (134217728 bytes).      | Both show HDC None and the AHA-154xC, 195 and 128 MiB disk rows, and save the clamped CHS and SCSI location. `st506_at_wd1003` is not the native `st506_at` ID. 5.3 uses the AT keyboard. The expected IBM AT ROM pairs are present.                                                                                                                                | Match; bad token remains unknown              |
| `pc1512`                       | Amstrad PC1512, proprietary ISA, Intel 8086 8 MHz with no FPU, 640 KiB, fixed integrated video `vid_1512` despite the CGA selector, integrated mouse.                              | Both show and save internal video and mouse. 5.3 Settings shows/saves an internal keyboard; its loader default for the original CFG is PC/XT. The PC1512 initializer expects the `40044`/`40043` pair and `40078`; the Inspector does not infer a resolved board BIOS for it.                                                                                       | Explained keyboard distinction                |
| `deskpro`                      | Compaq Deskpro 386, discrete ISA/ISA16, Intel i386DX 25 MHz with 387, 2 MiB. 4.2.1 retains the dated machine ID; 5.3 migrates it and expects the May 1988 BIOS via schema default. | Both select the Deskpro CPU family. In 5.3 Save changes machine ID to `deskpro386` and writes the stale BIOS token `deskpro386_05_1988`; the board schema's recognized May 1988 ID is `deskpro386`. The ROM is present.                                                                                                                                             | BIOS interpretation corrected in 5.3          |
| `mca`                          | IBM PS/2 55SX, proprietary MCA/PS2 ports, Intel i386SX 16 MHz, no FPU, 2 MiB, internal video (model unknown), PS/2 mouse, conditional ISA SB16, SCSI 0:06 by old key.              | Both show internal video and the PS/2 mouse, hide the incompatible audio, and save the migrated SCSI address. 5.3 selects PS/2 keyboard. No SCSI controller was selected; the drive row is not proof of usable storage.                                                                                                                                             | Explained filtering                           |
| `optisx`                       | DataExpert SX495 with ISA/VLB, Intel i486DX 33,333,333 Hz from a 30 MHz request, internal FPU fallback, 8 MiB.                                                                     | Both show 33 MHz/internal FPU and save the chosen tuple. 4.2.1 retains `mr495` and OPTi 495; 5.3 saves `ami495`, OPTi 495SX, and `bios = mr495`, with `opt495sx.mr` present.                                                                                                                                                                                        | Match                                         |
| `socket7`                      | ASUS P/I-P55T2P4, Intel 430HX, PCI/ISA, Pentium 75 MHz with internal FPU, S3 Trio64 PCI (2 MiB), Voodoo, SB16/AdLib, NE2000/3Com, PIIX3 IDE candidate and tertiary IDE.            | 4.2.1 caps 300000 KiB to 262144; 5.3 loader retains 300000 and Qt saves 299008 (292 MiB UI). Both show S3 and Voodoo, retain the S3 setting, and filter secondary CGA. Both preserve the sound and NIC IDs, including legacy NIC precedence (null host backend). Both display IDE 0:1, 1024/16/63, 504 MiB; only the named disk is saved. `0207_j2.bin` is present. | Explained RAM, display and writer differences |
| `socket7`, removable media     | 4.2.1 keeps the PS/2 floppy ID; 5.3 folds it. Generic ATAPI optical at 1:0 in 4.2.1; GoldStar at 0:0 with 8× loader default in 5.3. ZIP 250 / SCSI MO address 2:05.                | Both floppy/optical pages agree on IDs and addresses after release alias/fallback. 5.3 shows and saves rated 6× from the GoldStar preset and writes `rdisk_01_parameters = 2, atapi`, dropping the shadowed second record. Both show SCSI MO. History-only CD does not become a mounted device.                                                                     | Explained Qt speed / writer normalization     |
| `slot1`                        | ASUS P3B-F, Intel 440BX, AGP/PCI/ISA/USB/PS2, Pentium II Deschutes 350 MHz, internal FPU, 64 MiB, S3 Trio64 4 MiB, SB16, PCI RTL8029AS, PS/2 mouse and integrated IDE candidate.   | Both show the board/CPU and selected graphics, audio and NIC, and save their IDs and S3 `memory = 4`. ATAPI appears at 1:0 with the 4.2.1 generic model and at 0:0 with the 5.3 generic model, both 8×. 5.3 adds PS/2 keyboard. Pinned board code expects `p3bf/1008f.004`; static firmware is unknown.                                                             | Match                                         |
| `p55t2p4-cpu`                  | Exact WinChip 2 250 MHz at 3× for 4.2.1; 240 MHz at 4× fallback for 5.3.                                                                                                           | Both selected Settings speed and saved `cpu_speed`/`cpu_multi` agree. Board bus ceilings are 83,333,333 and 75,000,000 Hz, respectively.                                                                                                                                                                                                                            | Match; release-specific regression            |
| `controller-migration`         | 4.2.1 keeps two standalone IDE switches; 5.3 uses available slots 1 and 2 even with the two unknown selectors.                                                                     | 4.2.1 saves `hdc = none` and both switches. 5.3 shows and saves tertiary/quaternary IDE in slots 1/2.                                                                                                                                                                                                                                                               | Corrected in 5.3                              |
| `socket7-defaults`             | S3 Trio64 PCI option `memory` defaults to 4 MiB; otherwise the same as `socket7`.                                                                                                  | S3 remains selected; the writer does not invent an explicit `memory` key. The 4 MiB value is from the device schema, not a measured video-memory probe.                                                                                                                                                                                                             | Match; size source-backed                     |
| `capacity`                     | P55T2P4/Pentium 200 MHz, 8 MiB, one IDE disk at 0:1, CHS 1024/16/63, 528482304 nominal bytes.                                                                                      | Both tables show 504 MiB and the same CHS and address, and both files retain the geometry and explicit address. No guest or filesystem test.                                                                                                                                                                                                                        | Match                                         |
| `syntax` / `syntax-terminated` | First exact section/key wins despite duplicate keys/section; final `gfxcard` only participates with a newline.                                                                     | Both inputs select IBM PC and 64 KiB after cap. Without CRLF both show/save no display; with CRLF both show/save CGA.                                                                                                                                                                                                                                               | Corrected in both                             |

These are eight hardware configurations and six variants (the `socket7` removable row reports a
second facet of the same CFG). Per release: 14 successful Cancel checks, 14 successful Save checks.
The separate 5.3 board configuration popup showed `5700671 (10/19/81)` for IBM PC, `62X082x
(11/15/85)` for IBM AT, `MR BIOS V1.60` for SX495, and no selected value for the legacy Deskpro
token (both BIOS choices were offered). GUI filtering and omissions do not overwrite known loader
values. Firmware actually loaded, guest-visible peripherals and backend connectivity were not tested.

## Reproduction inputs

The tracked fixtures are in [`apps/api/test/fixtures/box86-hardware`](../../../apps/api/test/fixtures/box86-hardware).
Use the original bytes. For the untracked synthetic variants, build `capacity` with machine
`p55t2p4`, `cpu_family = pentium_p54c`, `cpu_speed = 200000000`, `cpu_multi = 3`, `mem_size = 8192`,
and `[Hard disks]` containing `hdd_01_parameters = 63, 16, 1024, 0, ide`,
`hdd_01_ide_channel = 0:1`, `hdd_01_fn = synthetic.img`; use CRLF, a blank line before the
second section and a final CRLF. Put a blank 528482304-byte test file next to the CFG in each run
(the Settings table also covers referenced, absent, and unnamed media in the other cases).
For `socket7-defaults`, remove just `memory = 2` and its newline. For `syntax` use CRLF between
the lines below, with no final CRLF; `syntax-terminated` appends one. Before `gfxcard`, the file
contains a tab followed by a space.

```ini
; synthetic first-match case
[Machine]
machine = ibmpc
mem_size = 032000 ; octal prefix
mem_size = 64
[Machine]
machine = ibmat
[Video]
	 gfxcard = cga
```

| Exact original CFG     | SHA-256                                                            |
| ---------------------- | ------------------------------------------------------------------ |
| `ibmpc`                | `7825440f1c2d6ca0911028191eb5a89f90a52df4796eae26070fedef7ac9610e` |
| `ibmat`                | `19fa3cd8d80b1ef973e052196e95b76fe7d79f00266181a10d0104c175d2d877` |
| `pc1512`               | `6568182a1fe853029973bc7593b51129db69a4f8aea5dd25dc00f42abd0a85e9` |
| `deskpro`              | `9cfd4105f2b619105a9104f5de722ebe7e59e239a529c8222e4a9d2004db8867` |
| `mca`                  | `00a1fd6a4fcbd2944583b2833dd315dbf1d23a60315520c84aaba5c3b6d93b4c` |
| `optisx`               | `d04e274fbdad336e6dc5bb5ef937be5cbe6d89de6555121e0d7d6cedbe1d4e2c` |
| `socket7`              | `3787519d1b1d62c5209bbca73ef88cb05efec3579b69414cf239877a5635aeb3` |
| `slot1`                | `e0d87a348169819742f2b9904f7b5e4fd05d917b41966fde068e9765196a8c01` |
| `p55t2p4-cpu`          | `06777e11d7a1a95ea85442a2606f34431fb869a98950d81860db08a91dba0b87` |
| `controller-migration` | `b34fc6a6accc63bb8f6d6707d119c5440986fef653c5e685c344e95af9763171` |
| `socket7-defaults`     | `0b91682b37fab16b948e558b6d2c35a801648d47d471c4501e1a5c56ccbd9c09` |
| `capacity`             | `fc34981e0bd2378037dc05070fc22590410b9cf3068516f5d9e0b4f567003d24` |
| `syntax`               | `fb6aa411dab77654e0823ad50009e8ac52eb309f3f71b80258876709af64338d` |
| `syntax-terminated`    | `d2d9da9fa4ac8cab1c95e1a0587c20c5456f1f5e079eb071ef444fc09521cac1` |

Git checkout line endings can change the input digest. Do not normalize bytes when attempting
to reproduce tokenizer behavior.

## Five complete Inspector text examples

Use `pnpm --silent hardware:inspect --version 5.3 --config <fixture>` from the repository root.
These are the complete text projections of the original CFGs; append `--format json` for the
machine-readable report (addresses, evidence and declared values). `versionMatched` describes
profile selection by the CLI and does not inherit executable verification from this document.

### IBM PC / 8088 (`ibmpc.cfg`)

```text
86Box 5.3 — versionMatched
Source: v5.3 69a7db1af627fd4b36ee08579429bfd08fdb8c1e
Profile SHA-256: 18f4db152f3f7132da6dfe0a194b21e01c3e89b429c708754424370af32192ac
Matched by declared version; executable identity and runtime state are not verified.
System: [8088] IBM PC (1981) / Discrete
Buses: CASSETTE, ISA
CPU: Intel 8088 (4.77), 4772728 Hz; FPU: 8087
RAM: 65536 bytes
video:1: IBM CGA (selected)
fdc:1: Internal device (model unresolved) (unknown, integrated)
keyboard:1: PC/XT Keyboard (selected)
floppy:1: 5.25" 360k (configured); media none
floppy:2: 5.25" 360k (configured); media none
floppy:3: None (disabled); media none
floppy:4: None (disabled); media none
BIOS selector: ibm5150_5700671 (not observed)
Firmware requirements: expected
```

### IBM AT / 286 (`ibmat.cfg`)

```text
86Box 5.3 — versionMatched
Source: v5.3 69a7db1af627fd4b36ee08579429bfd08fdb8c1e
Profile SHA-256: 18f4db152f3f7132da6dfe0a194b21e01c3e89b429c708754424370af32192ac
Matched by declared version; executable identity and runtime state are not verified.
System: [ISA] IBM AT / Discrete
Buses: ISA, ISA16
CPU: Intel 80286 (8), 8000000 Hz; FPU: None
RAM: 524288 bytes
fdc:1: Internal device (model unresolved) (unknown, integrated)
scsi:1: Adaptec AHA-154xC (selected)
hdc:1: Unknown (unknown)
keyboard:1: AT Keyboard (selected)
hdd:1: mfm (configured); media referenced; 204472320 nominal bytes
hdd:2: scsi (configured); media referenced; 134217728 nominal bytes
floppy:1: 5.25" 360k (configured); media none
floppy:2: 5.25" 360k (configured); media none
floppy:3: None (disabled); media none
floppy:4: None (disabled); media none
BIOS selector: ibm5170_111585 (not observed)
Firmware requirements: expected
Diagnostics:
  unknown_legacy_hdc_id [hdc] at line 9
  unknown_device_id [hdc:1] at line 9
```

### Compaq Deskpro / 386 (`deskpro.cfg`)

```text
86Box 5.3 — versionMatched
Source: v5.3 69a7db1af627fd4b36ee08579429bfd08fdb8c1e
Profile SHA-256: 18f4db152f3f7132da6dfe0a194b21e01c3e89b429c708754424370af32192ac
Matched by declared version; executable identity and runtime state are not verified.
System: [ISA] Compaq Deskpro 386 / Discrete
Buses: ISA, ISA16
CPU: Intel i386DX (25), 25000000 Hz; FPU: 387
RAM: 2097152 bytes
fdc:1: Internal device (model unresolved) (unknown, integrated)
keyboard:1: AT Keyboard (selected)
floppy:1: 5.25" 360k (configured); media none
floppy:2: 5.25" 360k (configured); media none
floppy:3: None (disabled); media none
floppy:4: None (disabled); media none
BIOS selector: deskpro386 (not observed)
Firmware requirements: expected
Diagnostics:
  machine_migrated [machine] at line 2
  cpu_tuple_resolved at line 3
  bios_selector_fallback [deskpro386_device]
```

### DataExpert SX495 / 486 (`optisx.cfg`)

```text
86Box 5.3 — versionMatched
Source: v5.3 69a7db1af627fd4b36ee08579429bfd08fdb8c1e
Profile SHA-256: 18f4db152f3f7132da6dfe0a194b21e01c3e89b429c708754424370af32192ac
Matched by declared version; executable identity and runtime state are not verified.
System: [OPTi 495SX] DataExpert SX495 / OPTi 495SX
Buses: ISA, ISA16, VLB
CPU: Intel i486DX (33), 33333333 Hz; FPU: Internal
RAM: 8388608 bytes
fdc:1: Internal device (model unresolved) (unknown, integrated)
keyboard:1: AT Keyboard (selected)
floppy:1: 5.25" 360k (configured); media none
floppy:2: 5.25" 360k (configured); media none
floppy:3: None (disabled); media none
floppy:4: None (disabled); media none
BIOS selector: mr495 (not observed)
Firmware requirements: expected
Diagnostics:
  machine_migrated [machine] at line 2
  cpu_tuple_resolved at line 3
  fpu_fallback at line 6
```

### ASUS P/I-P55T2P4 / Socket 7 (`socket7.cfg`)

```text
86Box 5.3 — versionMatched
Source: v5.3 69a7db1af627fd4b36ee08579429bfd08fdb8c1e
Profile SHA-256: 18f4db152f3f7132da6dfe0a194b21e01c3e89b429c708754424370af32192ac
Matched by declared version; executable identity and runtime state are not verified.
System: [i430HX] ASUS P/I-P55T2P4 / Intel 430HX
Buses: ISA, ISA16, PCI, PS2_PORTS
CPU: Intel Pentium (75), 75000000 Hz; FPU: Internal
RAM: 307200000 bytes
video:1: S3 Trio64 PCI (Phoenix) (conditional); 2097152 bytes VRAM
video:2: IBM CGA (selected)
videoAddon:1: 3Dfx Voodoo Graphics (conditional)
sound:1: Sound Blaster 16 (selected)
sound:2: AdLib (selected)
network:1: NE2000 Compatible 8-bit (selected)
network:2: 3Com EtherLink (3c500/3c501) (selected)
fdc:1: Internal device (model unresolved) (unknown, integrated)
hdc:1: Intel PIIX3 integrated IDE (conditional, integrated)
hdc:2: Tertiary IDE Controller (selected)
keyboard:1: PS/2 Keyboard (selected)
hdd:1: ide (configured); media referenced; 528482304 nominal bytes
hdd:2: ide (disabled); media none; 528482304 nominal bytes
floppy:1: 3.5" 1.44M (configured); media referenced
floppy:2: 5.25" 360k (configured); media none
floppy:3: None (disabled); media none
floppy:4: None (disabled); media none
optical:1: GOLDSTAR GCD-R560B 1.00 (6x) (configured); media referenced
zip:1: IOMEGA ZIP 250 (configured); media referenced
mo:1: FUJITSU M2513-MCC3064SS (configured); media none
Firmware requirements: expected
Diagnostics:
  rdisk_shadowed_by_legacy_zip [rdisk_02] at line 46
```
