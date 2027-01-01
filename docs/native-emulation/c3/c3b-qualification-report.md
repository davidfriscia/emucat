# C3b — Source-based qualification

**Evidence class: pinned source plus synthetic executable tests of the TypeScript tools.** No real 86Box executable, guest run, ROM bytes, private VM CFG or live system was used. This is not package verification. The tests trace [C3a source tables and loader routines](c3a-configuration-semantics.md) and the [observed C3b release delta](c3b-cross-version-delta.md).

The results, profile digests and CLI examples below are historical C3b evidence. See [C3c native
qualification](c3c-native-qualification-report.md) for executable results, rule changes and current output.

| Cases                                      | What is asserted against source                                                                                                                                                                                                                                                                               |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ibmpc` and `ibmat`, both releases         | Intel 8088 at 4,772,728 Hz with 8087 and 64 KiB cap; 80286 at 8,000,000 Hz; BIOS filename/pair; MFM geometry clamp and SCSI bus/target.                                                                                                                                                                       |
| `pc1512`, `deskpro`, `mca`, `optisx`, both | Fixed onboard video versus conflicting CFG, Deskpro CPU/BIOS migration across releases, ISA selection conditional on MCA, SCSI legacy target, 486 next-faster row and CPU-specific FPU fallback.                                                                                                              |
| `socket7`, both                            | Different P55T2P4 limits; two video and sound selectors, S3 memory schema explicit/default, SB16 FM model/port, legacy NIC precedence, PIIX3 candidate, IDE controller migration and nominal 528,482,304-byte HDD, inactive second HDD, floppy alias, optical model fallback, ZIP/MO and history suppression. |
| Malformed, absent, duplicate, unsupported  | Exact spelling, first matching section/key and line diagnostics, numeric default versus malformed, unsupported no-fallback result, 5 native removable/write-protect, unknown versus disabled devices.                                                                                                         |
| Generator/Catalog                          | Parse brace groups and literal quoting with branch evidence; profile pins and canonical bytes; both exact checkout regeneration tests compare two independent runs with the bundled bytes.                                                                                                                    |

Commands from EmuCat root (use the [generation guide](c3b-profile-generation-guide.md) to prepare `BOX86_SOURCE_ROOT`):

```bash
pnpm build:contracts
pnpm --filter @emucat/api check
pnpm --filter @emucat/api build
BOX86_SOURCE_ROOT="$scratch" pnpm --filter @emucat/api exec vitest run test/box86-hardware.test.ts
pnpm exec eslint apps/api/src/box86-hardware apps/api/scripts/box86-hardware apps/api/test/box86-hardware.test.ts
pnpm exec prettier --check package.json apps/api/package.json apps/api/tsconfig.json \
  'apps/api/{scripts,src}/**/box86-hardware/**/*.ts' apps/api/test/box86-hardware.test.ts \
  'docs/native-emulation/c3/*.md' docs/emucat-project-handbook.md
```

The source suite reported **24 passed** with both regeneration tests enabled. Without `BOX86_SOURCE_ROOT`, the two checkout-dependent tests are explicitly skipped; the remaining tests consume only checked-in data. There is no need to run an Agent, database, Docker or emulator to run those fixtures. The API build emits both JSON resources with the compiled interpreter. See candidate publication evidence for the separate required Docker `verify` gates.

## CLI examples

These are complete CLI text results for synthetic fixtures (without package-runner command echoes). Use `--format json` for the same data with declared values, device properties, storage addresses and evidence.

### IBM PC (8088), 4.2.1

```bash
pnpm hardware:inspect --version 4.2.1 --config apps/api/test/fixtures/box86-hardware/ibmpc.cfg
```

```text
86Box 4.2.1 — versionMatched
Source: v4.2.1 f6948478adddc31b768e9a1117402e7b56623166
Profile SHA-256: 6be8daed20e3057b4ec79aa3255cac528c79f193b75abea9510cf2aed60eb62b
Matched by declared version; executable identity and runtime state are not verified.
System: [8088] IBM PC (1981) / Discrete
Buses: CASSETTE, ISA
CPU: Intel 8088 (4.77), 4772728 Hz; FPU: 8087
RAM: 65536 bytes
video:1: IBM CGA (selected)
fdc:1: Internal device (model unresolved) (unknown, integrated)
floppy:1: 5.25" 360k (configured); media none
floppy:2: 5.25" 360k (configured); media none
floppy:3: None (disabled); media none
floppy:4: None (disabled); media none
Firmware requirements: expected
```

### IBM PS/2 (386SX MCA), 5.3

```bash
pnpm hardware:inspect --version 5.3 --config apps/api/test/fixtures/box86-hardware/mca.cfg
```

```text
86Box 5.3 — versionMatched
Source: v5.3 69a7db1af627fd4b36ee08579429bfd08fdb8c1e
Profile SHA-256: 77bff1c4dcf03840ab689b68a7e8346097b92438baf096a08cfc6b386c8f66ba
Matched by declared version; executable identity and runtime state are not verified.
System: [MCA] IBM PS/2 model 55SX / Proprietary
Buses: MCA, PS2_PORTS
CPU: Intel i386SX (16), 16000000 Hz; FPU: None
RAM: 2097152 bytes
video:1: Internal device (model unresolved) (unknown, integrated)
sound:1: Sound Blaster 16 (conditional)
fdc:1: Internal device (model unresolved) (unknown, integrated)
mouse:1: PS/2 Mouse (selected)
keyboard:1: PS/2 Keyboard (selected)
hdd:1: scsi (configured); media referenced; 134217728 nominal bytes
floppy:1: 5.25" 360k (configured); media none
floppy:2: 5.25" 360k (configured); media none
floppy:3: None (disabled); media none
floppy:4: None (disabled); media none
Firmware requirements: unknown
Diagnostics:
  machine_bus_mismatch [sound:1] at line 9
```

### ASUS P/I-P55T2P4 (Socket 7), 5.3

```bash
pnpm hardware:inspect --version 5.3 --config apps/api/test/fixtures/box86-hardware/socket7.cfg
```

```text
86Box 5.3 — versionMatched
Source: v5.3 69a7db1af627fd4b36ee08579429bfd08fdb8c1e
Profile SHA-256: 77bff1c4dcf03840ab689b68a7e8346097b92438baf096a08cfc6b386c8f66ba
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

## Original proposal for C3c executable qualification

After review, use a Windows x64 development machine with Git, pinned Node/pnpm and the official Windows x64 releases `b6130` (4.2.1) and `b8200` (5.3); obtain test ROM sets separately and record their provenance and availability. No MARS/MOON, Agent, MariaDB or EmuCat server is needed. Fetch the reviewed candidate and create a detached checkout (Git Bash; replace `<C3b-commit>` with the publication receipt SHA):

```bash
git fetch origin
git worktree add --detach ../emucat-c3c <C3b-commit>
cd ../emucat-c3c
pnpm install --frozen-lockfile
pnpm --filter @emucat/api exec vitest run test/box86-hardware.test.ts
pnpm --silent hardware:inspect --version 5.3 --config apps/api/test/fixtures/box86-hardware/socket7.cfg --format json
```

Record SHA-256 of each 86Box executable (`Get-FileHash -Algorithm SHA256` in PowerShell) and the exact release/ROM identity. Copy a fixture to each disposable VM root; do not launch against the original fixture or a real VM. From each isolated Windows build use settings-only, explicit paths and a test config copy, e.g. PowerShell:

```powershell
& $exe --vmpath $scratchVm --rompath $romRoot --config (Join-Path $scratchVm '86box.cfg') --settings
```

Use the [C3a oracle strategy](c3a-validation-strategy.md) to compare both settings and saved CFG with the inspector report. Start with IBM PC, IBM AT, PC1512, Deskpro, MCA, 486 and Socket 7; include negative/conditional cases and report UI filtering or writer normalization separately from runtime observation. Capture any actual runtime observation only in a dedicated disposable run with separately approved test media. Report match, explained difference, unresolved, or not run per case. Never promote `versionMatched` to `verified` from a settings screenshot or release name alone.
