# B5c.2 — COMPAQ DeskPro 386 expansion

## Scope and decision

The baseline is EmuCat `e36d9aab8f4295adae8197fb276f468a7b540a6f` on `develop`
and [B5c.1](b5c1-non-volatile-state-persistence-completion-report.md#22-windows-release-verification).
The project owner reported that B5c.1 was installed on MARS with schema head `0033_browser_nvram`,
both runtime origins and all 20 qualifications. No live environment is used for development or mutation.

The [boot assessment](../pcjs-boot-and-nvram-persistence-assessment.md) distinguished two issues:
the original Disk 1 runs FASTART from its DOS startup batch, and EmuCat's ABI 3 preparation rejected
its geometry before POST. The hardware compiler already projects all five original machine roots.
The last saved MARS census `727ff4c6b1e538c74204daed70f4599870d59a354da3ac1c7d303bf2ebeb9a27`
contains the required attachments; the four EGA/VGA revisions were draft. No new hardware, firmware,
disk template, compiler mode, schema migration or Creator bypass is required. A reviewed qualification
for the exact scope and artifact, not projection or successful POST, is what enables selection.

This follows [ADR 0069](../../decisions/0069-explicit-browser-media-persistence.md),
[0070](../../decisions/0070-browser-runtime-release-delivery.md),
[0071](../../decisions/0071-separate-technical-development-and-licensing.md),
[0072](../../decisions/0072-browser-hardware-launch-eligibility.md), and
[0073](../../decisions/0073-pcx86-machine-construction-definitions.md) without superseding them.
No browser VM is routed through a Windows Agent. No fixture firmware or software is bundled.

## Exact hardware and battery-state matrix

The definitions refer to the original [CGA](https://www.pcjs.org/machines/pcx86/compaq/deskpro386/cga/),
[EGA](https://www.pcjs.org/machines/pcx86/compaq/deskpro386/ega/) and
[VGA](https://www.pcjs.org/machines/pcx86/compaq/deskpro386/vga/) XML roots under
`machines/pcx86/compaq/deskpro386` at PCjs catalog revision
`7461b71afee6af4ff997d65602ef33b9d9ad28f4`. All are revision `1` in the EmuCat catalog.

| Root                     | RAM at 1 MiB | BIOS                 | Display and ROM                                     | A/B       | Original demo A/B   | Catalog tuple                 | NVRAM                                                     |
| ------------------------ | -----------: | -------------------- | --------------------------------------------------- | --------- | ------------------- | ----------------------------- | --------------------------------------------------------- |
| `cga/640kb/machine.xml`  |         None | Rev F HI, 1986-09-04 | IBM CGA, 16 KiB VRAM, 1280×800, 8 KiB character ROM | 1200/1200 | 720 Disk 1 / empty  | `config-9079d37a7a78cdae6827` | B5c.1 selective 40/80-column codec                        |
| `ega/2048kb/machine.xml` |        1 MiB | Rev E, 1986-08-19    | IBM EGA, 128 KiB VRAM, 1280×700, 16 KiB option ROM  | 1200/1200 | 720 Disk 1 / empty  | `config-0a9c22d99c887f08c521` | Not qualified or exposed                                  |
| `ega/4096kb/machine.xml` |        3 MiB | Rev F HI, 1986-09-04 | IBM EGA, same adapter as above                      | 1200/1200 | 720 Disk 1 / empty  | `config-9a0ae2bc1b7e47cab38d` | Not qualified or exposed; same BIOS is not the same scope |
| `vga/2048kb/machine.xml` |        1 MiB | Rev J.4, 1988-01-28  | IBM VGA, 256 KiB VRAM, 1280×960, 24 KiB option ROM  | 1200/1200 | 720 Disk 2 / Disk 3 | `config-b2d8fe534dbf274e52ee` | Not qualified or exposed                                  |
| `vga/4096kb/machine.xml` |        3 MiB | Rev J.4, 1988-01-28  | IBM VGA, same adapter as above                      | 1440/1440 | 720 Disk 2 / Disk 3 | `config-c76dc7fc3c82e2871e39` | Not qualified or exposed                                  |

All five share a 16 MHz 80386, 32-bit bus, DeskPro chipset, 640 KiB conventional RAM, and
384 KiB COMPAQ remap at `FA0000h`. The 32 KiB system BIOS loads at `F8000h` with aliases
`F0000h`, `FFFF0000h` and `FFFF8000h`. EGA and VGA option ROMs load at `C0000h`;
EGA uses switches `0110`, IRQ 2 and ROM font offsets `3160h/2230h`; VGA uses IRQ 2 and
offsets `378Dh/3F8Dh/4EBAh`. CGA and EGA have parallel adapter 2; VGA omits it.
All have US84 keyboard, COM1, COM2, a serial mouse on COM1 and speaker enabled.
The PCx86 FDC starts with physical CMOS drive types `22h` or `44h`, independent of mounted media.
All have AT PIO with the COMPAQ type-5 disk constraint `940×6×17×512` (49,090,560 bytes);
the second hard-disk position is empty. PCjs's demo starts with an unformatted drive;
EmuCat requires explicit selection of that matching template.

| Component          | Decoded firmware SHA-256                                           |
| ------------------ | ------------------------------------------------------------------ |
| Rev E              | `256fab4c5e5f76c9e9d029e45030176ab6eadba5e5a162d5a7b576887b1f0921` |
| Rev F HI           | `834ce0ae3865e1be69c81eaedf32e7d663b4927c29dcea38748659bf15da4d43` |
| Rev J.4            | `fe25babe6bc7281f19a90c5bd8d958d35b2c2c98c6897da7773fb20b790e234a` |
| IBM CGA font       | `37527f661580e5a09710051cec67422abfadf31c61b841537a91e7f27be19304` |
| IBM EGA option ROM | `bf1583dd387d6e078ab3f5039bcb3f7020a66a63d5f0e57039883c5081dbbf9c` |
| IBM VGA option ROM | `14b8506381837caa7b1b99be671fa5fac650cc74cf1de28b2d13ad1101f51a3d` |

Firmware and guest Setup may change CMOS during a run. Only the exact B5c.1 AT and CGA
definition/firmware bindings have a codec. For COMPAQ CGA it captures only the qualified
`14h & 30h` width preference, guards the AT-style CMOS checksum (`10h..2Dh`,
sum stored high/low at `2Eh/2Fh`), and never stores equipment, disk types, RAM sizing,
diagnostic status or RTC/CPU state. The EGA and VGA configurations use different video
equipment settings even when BIOS bytes match. No stable EGA/VGA battery field and
revision-specific checksum behavior is qualified for capture; Initial and volatile guest Setup are
separate from a persistence claim. These scopes must not offer NVRAM Local, Server, Both,
source selection or reset. An attempt to supply another scope's record is refused.
HDD and personal floppy storage do not depend on that codec.

## Floppy media compatibility

| RAW medium (KiB) | CHS × bytes | 360 bay                   | 1200 bay     | 1440 bay     |
| ---------------: | ----------- | ------------------------- | ------------ | ------------ |
|              160 | 40×1×8×512  | Not admitted              | Not admitted | Not admitted |
|              180 | 40×1×9×512  | Not admitted              | Not admitted | Not admitted |
|              320 | 40×2×8×512  | Not admitted              | Not admitted | Not admitted |
|              360 | 40×2×9×512  | B5c.1                     | B5c.1        | B5c.1        |
|              720 | 80×2×9×512  | Refused (40-cylinder bay) | B5c.2        | B5c.2        |
|             1200 | 80×2×15×512 | Refused                   | B5c.1        | B5c.1        |
|             1440 | 80×2×18×512 | Refused                   | Refused      | B5c.1        |

This is the ABI 3 runtime admission table, not a claim that every possible DOS or physical
drive understands an accepted geometry. The three low-density formats remain excluded:
their lengths and CHS are distinct, and native representability alone is insufficient evidence
for guest operations. ABI 2 remains 360/1200 only. Neither nominal bay size nor equal byte
length is a compatibility rule. The pinned PCx86 profile and bridge use the same explicit
lookup for initialize and exchange. EmuCat projects compatible exact CHS from the authenticated
profile, treats that CHS as authoritative for the software library, and uses the same known
geometry for personal import and persisted RAW. A 720 KiB image stays 737,280 bytes for
read-only mount, writable copy, capture, export and Local/Server saving; no padding or conversion.
Immutable library content and the existing Stop/Save, conflicts, partial save and working-copy
policies are unchanged.

## Immutable runtime release and provenance

The code-only Windows x64 release
[pcx86-emucat-abi3-b5c2](https://github.com/davidfriscia/pcjs/releases/tag/pcx86-emucat-abi3-b5c2)
(GitHub release `480620266`, `isImmutable=true`) uses PCjs source
`36f55c30a791f3260c77ba0c55698a70097c4552`, unchanged engine baseline
`3f4b8fb08c8552256623b9ab93916beda1fa375c`, ABI/adapter 3 and definition version 1.
The two independent builds produced the same 685,568 bytes:

| Identity           | SHA-256                                                            |
| ------------------ | ------------------------------------------------------------------ |
| Archive            | `9003a56cad009466cd80141c388a3580ac8a3d3779463b958b1dfc04b8ebcbd6` |
| Manifest           | `b90d357aa43e7759a472ddb24b1487e1b50c8d23aefabe7d0ba1796791e1d3b2` |
| Capability profile | `5a1a7589578f3c9777eb158fcd683287773b4d4a2a0e8d53687e2c1004df9da0` |
| Archive sidecar    | `f7189ef98277a3a08122b87319ce47badbc64bf1e09b5f3e559f499ea46c63b7` |

Build inputs: Node 22.22.3, npm 10.9.8, Gulp 5.0.1, Gulp CLI 3.1.0,
Closure 20260128.0.0 ADVANCED using Java 21.0.11+9-LTS-211.
The `pcjs-emucat-gulp-advanced-v3` recipe hash is
`aab140046ad425fba79ff948c382f453d83dc7044c35677c4512a6508ae7def2`;
the lock and input-closure hashes are
`c560a579329480d0e8673885f91744a1ce427ad192d149d27b4e35e6cb277425` and
`ebeadcd2dd3a780c74b4a43d87fef68b58db0d000029d08aa30a9a8d84f1c52b`.
Both builds used separate clean staging trees. The fork verified both, then published only
the exact tested archive and checksum sidecar, without rebuilding. The remote tag resolves to
the stated commit and fresh public downloads match both files byte-for-byte.

The release extends the medium enum but not the hardware bay enum, definition digests,
protocol operations, NVRAM gate or budgets. The deployment verifier accepts the exact
old and new profile structures and still checks canonical, manifest and outer hashes.
EmuCat pins B5c.2. The B5c.1 release and the legacy ABI 2 pin and archive remain unchanged.
Both `node deploy/bin/browser-runtime.mjs acquire deploy/browser-construction-runtime-pin.json CACHE`
and `node deploy/bin/browser-runtime.mjs verify deploy/browser-construction-runtime-pin.json CACHE`
passed against a new empty cache on Windows; the acquired archive is byte-identical to the
qualified candidate.

## Qualification

L1 scope identities and synthetic native topology/720 KiB probes are established.
L2 requires positive guest evidence; L3 requires actual guest installation and marker readback
from a cold boot on the exact scope. Those results, not the admission table, govern publication.
The original demo loads media automatically; the Workbench chooses it explicitly. For VGA,
choosing Disk 1 to check FASTART is deliberately not the original Disk 2/Disk 3 boot selection.
No Windows 3.1 or Windows 95 claims are made.

The exact private RAW fixtures were identified by the prior boot assessment's decoded hashes:
`8b5be3d0f2c9b0d4cf6dbd88f41a3dbf19c71896e7ec9ccf65ba8cab41224b5d` (Diagnostics 5.08),
`b3312ae42cd0cb2deef81a235dbe7a26044f3bbbc02c3f801c3964d4d60cdbab` (Disk 1) and
`8e486ee196d0d4ee7c0035e46083fe77ea39c9b77099abfebcc9391884388972` (Disk 2).
With a real blank Type 5 HDD, all five exact definitions reached the FASTART continue/cancel
prompt over the production bridge in a separate disposable browser harness. With no HDD,
four showed the explicit fixed-disk prerequisite instead; this is a guest requirement,
not an alternate EmuCat boot flow. In EmuCat, the two 720 KiB disks are explicitly selected
as read-only and FASTART is invoked by the guest's Disk 1 startup, never by Workbench.

The latest exact runtime also passed the two B5c.1 private NVRAM bridge scenarios
(including reopened recovered CMOS). The IBM AT Workbench case passed Local, Server,
Both reset and independent Chromium profile checks on disposable MariaDB.
This does not broaden the EGA/VGA NVRAM gate.

### Exact qualification package

`pcx86:construction prepare-qualification PROPOSAL OUTPUT RECORD... --reviewed-bootstrap REVIEW`
produced `b5c2-qualification-review.json`, SHA-256
`d37631fe97a6f82fd030d9d1d5178d9b4875bd95f3bd13427caafcd2f0482232`.
The package contains 16 Experimental and eight Validated reviews for the exact B5c.2 runtime,
retaining all 20 B5c.1 scopes and adding the four original EGA/VGA configurations. It is stored
with the private evidence, not embedded in either application or runtime release.

The production qualification CLI (`dist/browser-workbench/qualification-cli.js`, called
by `emucatctl`) ran authenticated dry-run, publication and repeat verification against a
disposable B3-populated MariaDB with the exact attachments and B5c.1 reviews. All 24
candidate scopes became eligible in Creator; all 20 prior reviews still independently
verified through the B5c.1 runtime resolver. This was not a live host wrapper invocation
or a MARS update. Use the [MARS runbook](b5c2-mars-runbook.md) for owner publication.

Each L3 record includes POST and guest keyboard/display interaction, PC DOS 3.30 install on
the exact selected HDD, refusal of a guest write to the immutable install floppy, marker
readback after terminal capture and cold boot, and Gallery save. The IBM AT also passed
matched disposable SQL and browser-media restore with the marker read in a fresh profile.
The five DeskPros separately reached the FASTART 1.00 continue/cancel screen in EmuCat
with the two 720 KiB disks selected; the DOS used for the L3 install was the PC DOS control,
not an assertion that a complete FASTART installer session ran. Diagnostics and the actual
SETUP 5.05 screen were reached on all five. The read-only guest probes are discarded before
the HDD installation rail; the install rail checks Stop/capture separately.

A separate CGA run imported the exact Disk 2 RAW in Personal Floppy Library with **Both**,
exported both Local and Server copies and compared each byte-for-byte with the 737,280-byte
input. The writable personal copy was inserted in B, and the real DOS guest listed
`DISKINIT.EXE` from its filesystem. The exact Disk 1/2 library originals remained read-only.

| Validated scope             | Evidence SHA-256                                                   |
| --------------------------- | ------------------------------------------------------------------ |
| IBM XT CGA 640 KiB debugger | `66a389a067b351ec26cde40f08e37cb3c2d1c7d54b96714ff1a4d59fdac5e57b` |
| IBM XT CGA 256 KiB          | `269cccacf4650a9b5c75ccffb10e59d38625f0fabedd9aeec72dbd79d2398590` |
| IBM AT Rev 3 CGA 640 KiB    | `aa848feac6f0e2fdf990ad4f160b235c72f4d9340f8cbb6d0b5a48106e87528a` |
| DeskPro CGA 640 KiB         | `50d0abb4010d10c4922495823888aca8e8e5694d056343d36ae7c36925f37883` |
| DeskPro EGA 2 MiB           | `d10bc30aa9f4113963a91a11e4cb7f6d24ead1306eb26218944b3e6d69737c2f` |
| DeskPro EGA 4 MiB           | `f9062d8b5912b4abd439c5453b641c92a6456eedb7eca6f626aa5cace5849a38` |
| DeskPro VGA 2 MiB           | `7175ec24a4f83c8a8a47969cc27153581ed5f286d6ec07ec741bab9158372a91` |
| DeskPro VGA 4 MiB           | `cd45772fa70ce9412f647f3efe02d20ad7dc4e970b16650605a3a7a700c746b7` |

Selected FASTART screen digest examples: CGA
`18e882e2f2d845bcf3e3c420ebbdacc4e1757367016caa4f8fd910d1b777e245`;
EGA 2 MiB `892e9ed1f58fdb096da3273970cfcfbca2bfdf8c5695056827059e8ff799ff57`;
VGA `27fde6116a6f8ddc2d7579ef3ce45fbb631d169b03f5008483f2f2e01e68cdac`.
The VGA 2 MiB and 4 MiB frames match, but each has its own construction, start and HDD record.

## Regression evidence

Windows tests used Node 22.22.3, pnpm 12.10.1, Chromium and dedicated MariaDB
10.11.14 containers. The runtime iframe was served by a disposable Nginx origin
with a local TLS SPKI pin. Tests used the exact candidate archive when marked ABI 3.

| Command or rail                                                                                                                                                                                                                    | Observed result                                                                                                                                                                                                                                                                                                     |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm build:contracts`; `pnpm --filter @emucat/api build`; `pnpm --filter @emucat/api --filter @emucat/web check`                                                                                                                  | Passed; the compiled wire contract contains 720 KiB in initialize/exchange, not in the nominal bay definition.                                                                                                                                                                                                      |
| `pnpm --filter @emucat/contracts test test/browser-construction-launch.test.ts test/pcx86-construction.test.ts`                                                                                                                    | 15 passed.                                                                                                                                                                                                                                                                                                          |
| `pnpm --filter @emucat/api test test/browser-persistence.test.ts test/browser-software-library.test.ts test/pcx86-construction.test.ts test/browser-construction-import.test.ts test/qualification-package.test.ts --maxWorkers=2` | 33 passed; two opt-in historical fixture cases skipped. Includes 720 KiB immutable library, incompatible equal-size CHS, owner-only Server RAW round trip/CAS and stale revision refusal.                                                                                                                           |
| `pnpm --filter @emucat/api test test/pcx86-capability-profile.test.ts`                                                                                                                                                             | Three passed, including old and new exact drive/media tables.                                                                                                                                                                                                                                                       |
| `pnpm --filter @emucat/api pcx86:construction --git PCJS_CHECKOUT --revision 7461b71afee6af4ff997d65602ef33b9d9ad28f4 --compiler 1.0.0 --root ROOT`                                                                                | All five XML roots rebuilt to their existing digest. No compiler change.                                                                                                                                                                                                                                            |
| `pnpm --filter @emucat/web test test/workbench-media-session.test.tsx test/workbench-media-browser.test.tsx test/pcx86-abi3-transport.test.ts`                                                                                     | 10 passed; includes storage retry and partial save behavior.                                                                                                                                                                                                                                                        |
| `pnpm --filter @emucat/web test:browser e2e/browser-local-media.browser.test.ts`                                                                                                                                                   | Seven passed on Chromium, including exact 737,280-byte OPFS reopening and final-byte readback.                                                                                                                                                                                                                      |
| `pnpm --filter @emucat/web test:browser e2e/browser-qualification.browser.test.ts`                                                                                                                                                 | Passed; built Creator pagination and explicit Qualification Management approval.                                                                                                                                                                                                                                    |
| `pnpm --filter @emucat/api test:e2e e2e/browser-workbench.e2e.test.ts --maxWorkers=1 --testTimeout=600000`                                                                                                                         | Legacy ABI 2 guest passed unchanged.                                                                                                                                                                                                                                                                                |
| `pnpm --filter @emucat/api test:e2e e2e/browser-qualification.e2e.test.ts --maxWorkers=1 --testTimeout=600000`                                                                                                                     | Candidate retained all 16 L2 scopes: eight matching ROM BASIC/input observations and eight matching floppy bootstrap/keyboard challenges. The other eight native-only observations were inconclusive and were not promoted. All 16 diagnostic challenges passed; only the historically matched eight were selected. |
| `pnpm --filter @emucat/api test:e2e e2e/browser-construction.e2e.test.ts --maxWorkers=1 --testTimeout=600000 -t 'persists guest CMOS'`                                                                                             | Passed IBM AT Local, Server, Both and a fresh profile. HDD state remained unchanged by NVRAM reset.                                                                                                                                                                                                                 |
| `pnpm --filter @emucat/api test:e2e e2e/browser-construction.e2e.test.ts --maxWorkers=1 --testTimeout=600000 -t 'installs real DOS'`                                                                                               | Eight exact L3 scopes passed as above.                                                                                                                                                                                                                                                                              |
| Same selector with `EMUCAT_B5_DOS_MACHINE=deskpro`, `EMUCAT_B5C2_COMPAQ_MEDIA`, `EMUCAT_B5C2_PERSONAL_720=1`, and `EMUCAT_B5B_SERVER_E2E=1`                                                                                        | Passed the additional authenticated 720 KiB personal import, Both, byte-exact exports, mount and guest filesystem read; HDD Server save and marker readback also passed.                                                                                                                                            |
| `node --test deploy/test/browser-runtime.test.mjs`; `node scripts/check-pcx86-abi3-contracts.mjs PCJS_CHECKOUT 36f55c30a791f3260c77ba0c55698a70097c4552`                                                                           | Six verifier checks passed, optional preview archive skipped; all seven vendored files were byte-identical. The actual B5c.1 and candidate ABI 3 archives were separately verified.                                                                                                                                 |
| `bash deploy/test/compose-smoke.sh`                                                                                                                                                                                                | 63 checks passed: production images, all 33 migrations, packaged importer/audit, isolation, reconfigure and replacement with persistent app media.                                                                                                                                                                  |
| `cargo test --manifest-path agent/Cargo.toml --test contract_fixtures --test execution --test virtualbox_operations --test virtualbox_management --quiet`                                                                          | 75 passed across native contracts, execution and VirtualBox. No physical native emulator or live fleet was started.                                                                                                                                                                                                 |

On the fork, the exact candidate passed 35 bridge checks (two optional private cases initially
skipped), then 28/28 production-browser cases with those private NVRAM fixtures. A separate test
used the five exact normalized definitions and synthetic inputs to check initialize, exchange,
write/capture at the final 720 KiB sector and Type 5 capture; it did not substitute for real firmware
or a guest installation. The legacy ABI 2 payload was byte-identical to an independent B5c.1 build.

Initial attempts failed at fixture TLS setup, the outer-pin shape, test UI locators,
and an IBM AT restore harness container-name guard; the corrected disposable runs passed.
The pre-calibration VGA observer timed out even with guest prompts visibly present: the IBM
option ROM supplies sparse alternate glyphs for 9-dot text mode. The corrected test observer
reads those glyphs without altering runtime video. Early read-only Setup stops encountered
controller-busy pauses; the probe now discards unsaved scratch state, while the L3 test checks
terminal capture and cold boot. The XT 256 KiB retry waited for the full DOS critical-error prompt
and successfully verified the Server marker after a Local save timeout in an earlier run.

There is no schema, native wire, archive format or Windows Agent change. Owner functional
acceptance, full FASTART installation, Windows guest compatibility, and EGA/VGA NVRAM
persistence are not claimed. No writes or deployment were made to MARS or MOON.
