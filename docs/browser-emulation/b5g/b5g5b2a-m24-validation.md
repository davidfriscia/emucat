# B5g.5b.2a-B — Native M24/6300 validation

This is technical evidence, not owner acceptance or permission to deploy. The
[implementation](b5g5b2a-m24-implementation.md) defines the exact color reference
tuple and [rollout](b5g5b2a-m24-rollout.md) defines the publication and operator gates.

## Exact inputs and runtime

The starting EmuCat `develop` head was `909e50033fb10b28c295f43f8a67f29279dae6f8`.
[PR #16](https://github.com/davidfriscia/emucat/pull/16) added the two assessment
documents (`548c84755705630c8f065729f3d14f05ef8dc467`) and their merge; there was no
application change after `8ae97315a56b7c49995d82d02d62af3333e70805`. PCjs `master`
started at `e141bc9a84e3825f5efbe64399845297806d7690`. Both working trees were clean and
matched the requested remote heads. EmuCat's production verifier accepted the retained
R1b archive against the old pin.

| Candidate field  | Identity                                                           |
| ---------------- | ------------------------------------------------------------------ |
| PCjs source      | `d66b926cb8682b29ca10ccfeb702807e88d8cb42`                         |
| ABI 3 artifact   | `pcx86-emucat-abi3-b5g5b2a.tar`, 741,888 bytes                     |
| Archive SHA-256  | `e7a1cb937dc02205035f6f0eb8204b06c5104a2d753593b72d9945131867852d` |
| Manifest SHA-256 | `c68b0663fa9e8de313d6ba18d4036dd61b7db5fd14f67c01416d2f504ccd253c` |
| Profile SHA-256  | `fa72a32e4c3eec37d05feedd61676efbdf42d3d0ceb8076f3b5e2918743ba874` |

Two independent Windows builds from the clean PCjs candidate produced byte-identical
archives, verified by the fork verifier and EmuCat's production verifier. They used
Node 22.22.3, npm 10.9.8, Java 21.0.11, and pinned Closure ADVANCED. Closure reported
one nonfatal type warning on the optional profile parameter `shortFloppies`. The
archive contains exactly the six engine, bootstrap, style, manifest, and notice files.
No firmware, diagnostic or operating system image is included. This candidate corrects
an unpublished draft's VGA hybrid wrap base. The focused wrap tests check both the
legacy VGA base and the OGC display page independently. The earlier archive and its
review are not used for publication.

The owner OEM distribution had three 368,640-byte raw FAT12 images, each with
40 cylinders, two heads, nine 512-byte sectors. `COMMAND.COM` identifies Microsoft
MS-DOS 3.30a, Olivetti revision 1.03. Disk 1 is the Start system disk and booted.
Disk 2 is the Operations disk; it includes `DEBUG.COM`, `GRAFTABL.COM`, and
`GRAPHICS.COM`. Disk 1 also includes `DISPLAY.SYS`, `MODE.COM` and `SELECT.COM`.
Disk 3 is the Supplemental disk, with system files and `GWBASIC.EXE` identifying
Olivetti GW-BASIC revision 3.29. No standalone System Test diagnostic or separate
`BASIC.COM`/`BASIC.EXE` was identified in the three directory listings. The exact
archive and media access details are in the private session report, not this repository.

## Exact Chromium device evidence

Both unmodified Olivetti OEM MS-DOS and IBM PC-DOS 3.30 booted after real BIOS 1.43 POST.
The original diagnostic ran as a DOS program through ABI 3 on the production Closure
bundle in an isolated Chromium frame. It did not depend on EmuCat or any test-only
engine API. It checked independent bank words, misaligned reads and writes across bank
boundaries, and the final aperture boundary. The BIOS-selected and directly programmed
640×400 modes matched all 256,000 positions in the independent pixel map. The tests
checked distinct scanlines at 0–7 and 396–399, inter-byte and horizontal-edge bits,
an upper-bank-only update, a word-offset change and the resulting row-end wrap,
and display blanking. A vertically doubled 200-line raster cannot match the oracle.
The 320×200 and 640×200 tests independently located pixels in both compatible banks.

The DOS program verified the BIOS mode query and data area on the BIOS and direct paths.
It observed both phases of horizontal and vertical status polling and the color/no
expansion ID, exact glyphs in both text widths, cursor scanlines, and the alternate text
page. Keyboard input ran `VER`, the diagnostic, and a DOS file copy. Terminal capture
exported only the writable floppy and its FAT12 file matched the original program
byte-for-byte. The OEM source disk was read-only. Machine Reset reached DOS again,
then disposal and fresh construction did not retain the active mapping or output.
The retained R1b runtime rejected the native definition before creating a guest canvas.

The combined PCjs construction, package, NVRAM and compiled ABI 2 and ABI 3 test command
reported 179 passes and five private/inventory skips. The standalone compiled
construction-v1 harness passed 47 tests, including the IBM PC, XT, AT, IBM EGA,
COMPAQ DeskPro and VDU controls. Shared EmuCat contracts passed 486. Configurator,
generated VM revision/persistence and migration tests with the private firmware bundle
and exact local candidate passed 69 on MariaDB. The eight checked-in schema and fixture
files match the exact PCjs commit. The private firmware bundle and guest test evidence
remain separate from the public source and runtime.

The existing seven R1b raw bindings all ran through the candidate Workbench with their
exact definitions. IBM Diagnostics 2.00 and COMPAQ SETUP 5.05, real DOS, cold Local
restore, Server cold restore in an independent browser, Both and Reset passed. The
explicit IBM CGA legacy adoption path retained the semantic record and subsequently
published a raw record only through Save Server. No raw target was added to `att6300`.
The separate compiled checksum canary refused a bad guest CMOS checksum but still
exported the stable changed disks. That observer build is not the published archive.

The Workbench created both native presets and booted real PC-DOS. It checked the
640×400 boot probe after native mode entry and Reset, Raw Pixels at 8:5, Historical
4:3, a 480-pixel display preference, fullscreen, and Gallery full/thumbnail sizes.
The existing CGA M24 explicitly switched to OGC with the selected GO380 route and
restored its exact prior definition without changing VM identity or Gallery.
The original Workbench text probe separately measured bright and normal foregrounds,
both emulated blink phases, and the same attribute's brighter background after a
deliberate guest key disabled blink. An unpackaged observer diagnosed the initial
test fixture advancing early; the final attribute assertions used the uninstrumented
production bundle.

In the disposable application rollback, the native VM and its Gallery already
existed when the exact R1b application and runtime were re-opened on the same
schema-0041 database. The old pair refused the native launch, served the independent
CGA control and the native VM's Gallery, and made no rebind. Re-upgrade recovered
the exact native definition, storage identity and Gallery. This was an application
pair rehearsal, not an update or rollback on MARS or MOON.

Olivetti GW-BASIC 3.29 booted from the OEM Supplemental working image in the native
Workbench. `SCREEN 100` followed by `PSET` lit the distinct pixels `(638,398)` and
`(639,399)` on the actual 640×400 image. `SCREEN 0` and `SYSTEM` returned to DOS.
This confirms the workload for this distribution and native color configuration.

The Windows runs used the pinned Node executable and existing private fixture variables:

```powershell
node --test --test-reporter=spec tools\emucat-runtime\construction\video.test.mjs tools\emucat-runtime\construction\definition.test.mjs tools\emucat-runtime\construction\prepare.test.mjs tools\emucat-runtime\abi3\contract.test.mjs tools\emucat-runtime\abi3\nvram.test.mjs tools\emucat-runtime\abi3\browser.test.mjs tools\emucat-runtime\runtime.test.mjs
node --test --test-reporter=spec tools\emucat-runtime\construction\browser.test.mjs
pnpm --filter @emucat/contracts test --reporter=dot
pnpm --filter @emucat/api exec vitest run test/hardware-configuration.test.ts test/generated-machine.test.ts test/migrations.test.ts --reporter=dot
pnpm --filter @emucat/api exec vitest run --config e2e/vitest.config.ts e2e/generated-machine.e2e.test.ts --disableConsoleIntercept
```

The PCjs browser lane uses `PCJS_ABI3_OGC_FIXTURES` (interleaved BIOS and GO380
working copies), `PCJS_ABI3_OGC_DOS`, `PCJS_ABI3_TEST_DIR`, `PCJS_RUNTIME_TEST_DIR`,
`PCJS_CONSTRUCTION_TEST_DIR` for the separate harness, and `PCJS_CHROMIUM_PATH`.
The Workbench E2E uses the pinned local artifact, the existing private firmware
inventory, a disposable MariaDB and loopback TLS. Its OGC lanes additionally take
`EMUCAT_M24_OGC_FONT` and `EMUCAT_M24_OGC_BOOT_PROBE`; its R1b persistence lanes
use `EMUCAT_B5G5B1_R1B_EXPECT_RAW=1` and the diagnostic inputs documented in
[R1b validation](b5g5b1-r1b-validation.md).

## Fresh historical qualification

The existing Windows campaign ran against the exact 741,888-byte archive using four
workers and independently verified 44 scopes: eight firmware, eight bootstrap, and
28 L3 guests. The review retains 16 Experimental and 28 Validated scopes. It does
not inherit evidence or enroll native OGC as a historical Validated tuple.
The source snapshot, frontend inventory, individual guest results and exact input
verification are retained in the private campaign output.

The new review package is 46,516 bytes. Its SHA-256 is
`6d28b5998134cde89618a10343648fdcddaf8ae1a96cccbfa6ede2cb7bbda702`.
The disposable review rehearsal found no membership additions; its revision
impact SHA-256 is `edbd550661a3bf66d50e16b4b67e58e44c5e805c8350f18e63cf2ff6f4eeb1e3`.
The checked-in release descriptor names this new package, not the R1b review.

## Acceptance matrix

| ID   | Evidence or gate                                                                                     |
| ---- | ---------------------------------------------------------------------------------------------------- |
| AC01 | Explicit `m24-ogc` identity; verified in compiled ABI 3                                              |
| AC02 | 32 KiB effective CPU aperture; verified                                                              |
| AC03 | Four bank readbacks, odd words, boundary cases and cache update; verified                            |
| AC04 | Original BIOS 1.43 cold POST; verified                                                               |
| AC05 | Real OEM MS-DOS and IBM PC-DOS boots; verified                                                       |
| AC06 | Native 640×400 one-bit raster; verified                                                              |
| AC07 | Unmodified BIOS `40h` path; verified                                                                 |
| AC08 | Direct register programming with BIOS still reporting mode 3; verified                               |
| AC09 | Full independent pixel oracle on both routes; verified                                               |
| AC10 | 320×200 and 640×200 compatible modes; verified                                                       |
| AC11 | Exact original GO380 dump; verified                                                                  |
| AC12 | 8×16 glyph oracle, including unequal adjacent rows; verified                                         |
| AC13 | 40×25 and 80×25 text; verified                                                                       |
| AC14 | Text, compatible and native transitions; verified                                                    |
| AC15 | Cursor pixels, both blink phases, foreground and background intensity verified                       |
| AC16 | Color/no expansion monitor ID and display; verified within the reference tuple                       |
| AC17 | Real DOS keyboard commands; verified                                                                 |
| AC18 | Guest floppy copy and exact exported file; verified                                                  |
| AC19 | Machine Reset and cold restart; verified                                                             |
| AC20 | Disposal and fresh construction in Chromium; verified                                                |
| AC21 | Distinct model and font capabilities; verified                                                       |
| AC22 | Exact generated recipe and digest; checked in both Workbench recipes                                 |
| AC23 | Explicit native component and separate historical choices; verified                                  |
| AC24 | Existing BIOS/GO380 private routes and exact hashes checked; verified                                |
| AC25 | Both new presets created through the real Configurator                                               |
| AC26 | Previous CGA graph unchanged; old M24 boot and Gallery verified                                      |
| AC27 | Explicit stopped CGA-to-OGC revision and exact CGA restore preserved VM identity and Gallery         |
| AC28 | Native Workbench raster, both aspect modes, fullscreen and Reset observed                            |
| AC29 | 640×400 Gallery image and 400×250 thumbnail checked after native screenshot capture                  |
| AC30 | No fallback; old exact runtime refused explicit native device                                        |
| AC31 | Unsupported definitions and wrong firmware rejected by construction/preview                          |
| AC32 | Retained compiled ABI 2 regression passed                                                            |
| AC33 | Compiled ABI 3 v1/v2 regression passed; historical replay remains independent                        |
| AC34 | Schema 0041 unchanged; focused MariaDB migrations passed                                             |
| AC35 | Existing writable floppy/HDD regression, real Local, Server and Both storage flows; schema unchanged |
| AC36 | Seven exact R1b raw bindings proven in the candidate Workbench; legacy adoption preserved            |
| AC37 | All 44 historical scopes freshly replayed against the exact archive                                  |
| AC38 | Exact production Closure archive tested in Chromium                                                  |
| AC39 | Two byte-identical builds verified                                                                   |
| AC40 | Exact Linux-export API and Web Docker verification required; see delivery verification               |
| AC41 | Previous pair retained and rehearsed; native metadata and Gallery recovered on re-upgrade            |
| AC42 | Private firmware, update, owner acceptance and rollback procedure in rollout guide                   |
| AC43 | No new proprietary files in either source change or the verified runtime allowlist                   |

| ID   | Best effort                                                                                     |
| ---- | ----------------------------------------------------------------------------------------------- |
| BE01 | Olivetti GW-BASIC 3.29 `SCREEN 100` lit distinct pixels at rows 398 and 399 and returned to DOS |
| BE02 | No separate Olivetti/AT&T System Test executable identified on the supplied disks               |
| BE03 | Additional OEM utility workloads not qualified                                                  |
| BE04 | No second monitor exposed; monochrome attributes and monitor identification unqualified         |
| BE05 | Independent guest warm-reset not qualified; Machine Reset is separately verified                |
| BE06 | Additional RAM sizes not exposed or qualified                                                   |

The separate delivery record must tie the app commit, exact review package, Docker
results and remaining application checks to the candidate before MARS is authorized.
