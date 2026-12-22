# B5g.4-R3 / B5g.5b — Catalog covers and PCx86 hardware expansion

Baseline: application `720311bfcc03f25e4e696692f60c8431592fe0be`, schema
`0041_browser_vm_publication`, ABI 3 `pcx86-emucat-abi3-b5g4-r2`, PCjs source
`6fd4c0cb3b56316fbb25bdc6faac2012150f88f1`, and 44 existing reviewed scopes.
The attached PCjs checkout was read only. Its `master` is
`3a7376cf18bebd96988fce353e0588fe3bb9ce12`; its delta from the pin is a browser test,
not part of the production runtime. The test archive matched SHA-256
`c0786cc3333b10fbb2d10d599cd952272dafcf67c5f786386fa01310d830048c`.

The M24/6300 entries below describe the original CGA-compatible recipes. See
[B5g.5b.2a-B](b5g5b2a-m24-implementation.md) for the later, explicitly selected
native controller; it does not change these recipes or inherit their qualification.

## Catalog cover

The public listing already projected a candidate Browser VM cover. The authenticated owner's
separate listing explicitly declared and returned `mainImage: null`, and the owner card passed
`null` directly to the image renderer. The owner catalog, unified public catalog and native catalog
are distinct projections. The fix shares the Browser cover ordering and suppression predicate,
uses the owner Gallery derivative for owner cards, and leaves public URLs behind the existing
VM visibility check. See [R2/R3 publication boundaries](b5g4-r2-public-browser-catalog.md).
MariaDB and Edge reproduced the owner-only failure, then verified signed-out and signed-in
public views, owner cover and Gallery, non-owner refusal, and revocation without changing native
cover semantics.

## Differential coverage and evidence

The [B5g.5a matrix](inventory/b5g5a-differential.json) counts historical roots and exact imported
qualification records, not Configurator choices. At the application baseline the Configurator
had 18 system recipes across seven families (15 stored recipes plus three IBM 5150 derivatives).
This adds **three** recipes across three families, for **21 recipes / 10 families**.
The hardware delta is versioned separately in `presets.b5g5b.json`. It keeps existing recipe IDs,
defaults, canonical graphs and revisions; it does not transfer any of the 44 existing reviews.
The generated configurations still use Experimental admission. “DOS” below means that Edge
decoded the PC-DOS 3.30 guest prompt and `VER` output from the framebuffer with the mapped font,
not that the Workbench merely reported `Running`.
The original PCjs roots for the emitted families passed the compiler and authenticated profile.
Alternative BIOS/option ROMs were checked separately for exact byte length and required routes,
then admitted with the generated graph. Historical source and corpus availability alone never
enabled a route. No new configuration is persistence-qualified.

| Candidate                                                         | Source, mapping and firmware identity                                                                                                                                                                                                 | Configurator / preset                                                                                | Observed validation and limits                                                                                                                                                                                                                                                                                     |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| AT&T 6300                                                         | Existing `att6300` board, BIOS 1.43 at `FC000`, 16 KiB, `708e321b…`; Columbia CGA font route                                                                                                                                          | Already available; existing preset retained                                                          | Cold POST to DOS, physical key input, writable floppy write/read, Gallery; standard CGA mode 6 probe after cold start and reset.                                                                                                                                                                                   |
| Olivetti M24                                                      | Same verified board and payload as the 6300; distinct Olivetti source path                                                                                                                                                            | Added family and historical compatibility preset; same hardware graph, not duplicated in the catalog | From-scratch UI creation; cold POST, DOS, text, key input, writable floppy write/read, Gallery, cold graphics boot and reset. Genuine M24 640×400 is deferred.                                                                                                                                                     |
| COMPAQ Portable, Rev C                                            | 5150-compatible board, 8088 at 4.772727 MHz, 128 KiB, US83, VDU, two 360 KiB bays; Rev C `2b6d23a5…`, 8 KiB at `FE000`                                                                                                                | Added family and preset, exact Rev C default                                                         | Rev C booted DOS and rendered readable VDU text and Gallery. No HDD route or Portable III substitution.                                                                                                                                                                                                            |
| COMPAQ Portable, Rev B                                            | Original PCjs source default `603f99cf…`, same 8 KiB mapping; PCjs source used COMPAQ DOS 1.10                                                                                                                                        | Deferred                                                                                             | Pinned runtime started but remained at a blank VDU with a cursor during the PC-DOS 3.30 probe. No claim about the untested DOS 1.10 setup.                                                                                                                                                                         |
| COMPAQ LTE/286 Model 1, B.1 and B.3                               | PCjs `deskpro386` chipset path on a 24-bit bus, 80286 at 12 MHz, 640 KiB, US84, generic IBM CGA, one 1.44 MiB bay, no HDD. BIOS at `F0000` / reset alias `FF0000`, 64 KiB; B.1 (1989-09-07) `3ec59036…`, B.3 (1990-02-22) `a05e25b1…` | Added family, B.1 preset, B.3 BIOS option on the same base topology                                  | Both booted DOS and reached Gallery after explicit **F1** at `304-Keyboard or System Unit Error`. No clean POST, laptop LCD, alternative storage, or CMOS claim.                                                                                                                                                   |
| COMPAQ Portable III                                               | Rev K `1987-01-29` ROM exists, but no exact board, display, keyboard, storage and mapping combination in the pinned source census                                                                                                     | Deferred                                                                                             | No compiler/guest evidence; COMPAQ Portable is not a substitute.                                                                                                                                                                                                                                                   |
| Progressive PRO386                                                | Exact `progressive/pro386/ega/2048kb` source, 32-bit bus, 16 MHz 80386, `5170` board model, 64 KiB BIOS at `F0000` / `FFFF0000`, IBM EGA and AT Type 5                                                                                | Deferred; no selectable production recipe                                                            | Compiler and pinned graph admitted. Workbench ran but the POST display stayed in a character/attribute pattern without a DOS prompt (original empty slot, exact blank Type 5, and detached disk tried). A boot on the source's referenced COMPAQ DOS 720 KiB media or further BIOS/board diagnosis is outstanding. |
| COMPAQ DeskPro 386 Rev E, F and J.4                               | `256fab4c…` IBM EGA, `834ce0ae…` IBM CGA, `fe25babe…` IBM VGA respectively                                                                                                                                                            | Already available, retained exact defaults                                                           | Each reached PC-DOS 3.30 and owner Gallery on the pinned artifact. Rev F is the exact reconstructed `1986-09-04-HI` representation, not a lane swap.                                                                                                                                                               |
| COMPAQ DeskPro 386 Rev K.2 and N.1                                | `8d7e9885…` / `cccafc75…`; 32 KiB at `F8000` and aliases `F0000`, `FFFF0000`, `FFFF8000`; tested IBM VGA default                                                                                                                      | Added two firmware choices on the unchanged VGA topology, not two presets                            | Both reached DOS and Gallery. K.2 passed the mode `13h` pixel probe after cold boot and reset; N.1 did not demonstrate that probe. Not built-in choices on CGA/EGA or a changed topology. No NVRAM inheritance.                                                                                                    |
| COMPAQ EGA Rev B and G                                            | `e3ce21b0…` / `ed95be03…`; 16 KiB option ROM at `C0000`, standard EGA font tables at `3160` / `2230`, 256 KiB video RAM                                                                                                               | Added to the DeskPro EGA firmware selector; no new board preset                                      | **Limited validation:** both initialized for readable DOS text and owner Gallery. The mode `10h` synthetic cold-boot probe did not draw the expected pattern, unlike the IBM option ROM. Graphics fidelity and proprietary extensions are not established.                                                         |
| COMPAQ EGA Rev E, COMPAQ VGA 1988, ATI Wonder 1.02, Paradise 1988 | Existing archive assets; the authenticated graph admits only the pinned IBM EGA/VGA font-notify layouts. The known IBM glyphs do not match at those offsets in any of these ROMs                                                      | Deferred, not interchangeable with IBM options                                                       | COMPAQ VGA and Paradise have matching test glyphs at **different** offsets. ROM presence or resolution alone is not evidence; both graph/bridge changes and vendor-specific tests are needed.                                                                                                                      |
| IBM 5150/5160/5170; Columbia MPC 1600; Zenith Z-150               | Existing MDA/CGA and IBM EGA/VGA routes retained. IBM 5150 Rev 2, XT Rev 0–3 and AT Rev 2 have archived representations; they do not justify mixing switch banks, option ROMs and board mappings                                      | Existing recipes and options unchanged; additional BIOS combinations deferred                        | IBM AT Rev 3 with IBM EGA and VGA reached DOS and Gallery and passed mode `10h` / `13h` pixel probes across reset. No new Columbia or Zenith route was demonstrated.                                                                                                                                               |

### Olivetti M24 / AT&T 6300 boundary

The test uses the source `att/6300/cga/640kb/machine.xml` board model (not a generic
IBM XT substitution), Intel 8086 at **8 MHz**, **640 KiB** at `00000`–`9FFFF`,
DIP banks `01001000` / `11111001`, US83 input, two 360 KiB 5.25-inch bays and **no HDD
controller**. PCjs explicitly models the AT&T board identity and the BIOS's DMA temporary-register
read. The keyboard and FDC are the compatible PCjs implementations, not a claim about all
native keyboard ports or floppy formats. Both tagged ROM paths have identical original SHA-256
`d9c974a657049e31ed3dfcf4647541eb56642b359121028a8e83bf4c020a6e75` and normalized SHA-256
`708e321b6638ae26918d85ea2156af56b3aa098db41b723a5e2eb4b5d856982b`, with distinct source
records in the Firmware Library. The shared `att6300` graph is reused, not copied into an
invented M24 board/device.

The display node is the **Columbia CGA compatibility route**, with its 2 KiB font; the
pinned renderer and bridge have no M24-specific high-resolution video adapter or guest
mode. A scaled canvas does not imply 640×400 hardware. The test boot sector checks
the actual BIOS mode number and two alternating foreground/background pixel regions
in **640×200 mode 6**; the marker is checked again after reset. It does not attempt to
pass a 640×400 test using doubled CGA scanlines. The dedicated DOS runs saved Gallery
JPEGs and checked a file round trip on an explicitly writable copy, not persistent
master qualification.

The production manifest and reviewed R1 corpus were independently verified. All displayed firmware
uses refer to managed originals; no library rows, association records, pin, runtime, native archive,
schema, Agent or infrastructure changes are required. The exact metadata can be regenerated with:

```powershell
pnpm --filter @emucat/api exec tsx scripts\prepare-hardware-presets.ts $Pcjs $Archive $NewJson --b5g5b
```

`$Pcjs` is the absolute read-only checkout path; `$Archive` is the pinned release archive and
`$NewJson` must not exist. Use the existing owner corpus, not newly downloaded or re-encoded copies.
The R1 corpus used for the tests is identified by SHA-256
`f5293265685ed691b3817b0f80d2b3e8f3c488aa8a6662c31bd5a08b80fbdae7`; the production-targeted
package is not a MARS deployment input. Exact ROM identities and mappings are in the snapshot.

### Persistence and owner acceptance

There is no new NVRAM enrollment. Compare the IBM AT Rev 3 EGA/VGA guest's initialized display
with its prior CGA setup marker in a separate qualification; a successful POST is not proof of
equivalent CMOS state. No raw CMOS/RTC state or saved record is transferred. A reconfiguration
or restore continues to address the stable VM and its exact, revision-scoped storage; it does
not move local or server state between definitions.

1. On MARS, reproduce publication with a non-sensitive Browser VM as the owner, signed out and as
   an independent non-owner. Revoke and reload the old public derivative; verify private Gallery
   and a native cover.
2. Create the M24 from scratch and the 6300 from a preset. Verify exact board and BIOS preview,
   boot a disposable writable floppy, test text/input and the standard CGA probe, capture to
   Gallery, reset and cold boot. Do not expect proprietary 640×400.
3. Check Portable Rev C and both LTE BIOS choices; the latter need F1 at the documented POST
   prompt. On DeskPro, verify the exact selected BIOS/option ROM, an incompatible pairing
   refusal, and accessible text/Gallery. Retain the previous VM revision for restore.
4. Spot-check an existing native VM, ABI 2 and a construction v1 VM, and an existing generated
   VM with Local/Server media and NVRAM. Do not reuse the new test floppy as an operational master.

See the [delivery and rollback guide](b5g5b-rollout.md). A local test result is not owner acceptance.
