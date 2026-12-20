# B5g.5a — Differential PCx86 hardware catalog assessment

## Result and provenance

The strongest next expansion is a small **B5g.5b catalog and preset** slice using the pinned
runtime: already-admitted Portable, LTE286 and PRO386 paths, the 6300/M24 provenance pair, and
alternate BIOS/video on already supported board routes where the exact mapping fits. This is not
automatic enablement: component and firmware association, private launch, L2 runtime exercise
and scoped L3 guest outcomes remain separate requirements. Keep B5g.5c–e separate, no B5g.6,
and retain ABI 2 and construction v1. This assessment changes no runtime, catalog, firmware,
qualification, NVRAM policy or live database.

The application baseline is `8e68311a6b0db045908f214e5f1ddbd4f11d63fc`, schema
`0040_generated_hardware_revisions` (before R2 publication), with ABI 3
`pcx86-emucat-abi3-b5g4-r2`, archive
`c0786cc3333b10fbb2d10d599cd952272dafcf67c5f786386fa01310d830048c`, authenticated
profile `84b4a14f13772417559701f3ffe4fdd3ec166b3d00d8d6df8eb610b65facb1d6`.
The pinned fork commit is `6fd4c0cb3b56316fbb25bdc6faac2012150f88f1`. The inspected
fork `master` HEAD is `3a7376cf18bebd96988fce353e0588fe3bb9ce12`; its only delta from
the pin is `tools/emucat-runtime/abi3/browser.test.mjs` (additional real FDC boot test
coverage, not a feature in the archive). Comparing the corpus source
`a76ee2e1ef147dffe78f90be99047362f2c7815f` to the pin shows no delta in
`machines/pcx86`, `tools/pc` or the test386 census payload. In between, the bridge,
construction registry and profile did change, including the early floppy override and
generated NVRAM; do not use the corpus commit as the runtime source.

## Matrix and repeatability

[The structured matrix](inventory/b5g5a-differential.json) records the exact source path,
include graph, component evidence, firmware paths/availability, observed hardware identities,
exact inventory tuple IDs, compiler status, historical construction and qualification mappings,
preset-source candidates, and evidence boundaries. Use the `inputs` hashes to select the same
owner-local system packages. The rows contain metadata, not media or diagnostic bytes.
Unbound presets, user-created VMs, private associations and mutable production state are not
inventoried by this committed-source assessment.

The pinned archive was verified by `firmware-admission.mts` before evaluating the 127
`machine.xml` roots; namespace and closure resolutions are from committed Git blobs. **112**
project, admit under the pinned manifest and resolve exact source firmware length; **15** fail
projection (missing firmware, unsupported components, unresolved or ambiguous source). None
of the projected roots failed that static profile/firmware stage. That is not 112 production
VMs: XML display/debugger variants, application attachment, scope digest, runtime execution,
persistence and guest tests are distinct. The matrix includes **15** additional `machine.json`
paths as outside this XML compiler run. It is not a census of every page-level JavaScript
override, historical disk image or possible user intent. JSON definitions and site overrides
need separate evidence before use; they are not silently equated to XML counterparts.

The reviewed hardware input join finds **142** unique cited tuple IDs across these source
rows. This is not the number of profiles, current host rows or available presets. The reviewed
receipt has exactly **44** definition/media scopes: **16** Experimental L2 and **28** Validated
L3. The matrix joins these by exact _imported_ definition digest and preserves revision,
tuple, disk-template and evidence hash. The fresh compiler digest records a different source
revision; do not promote it on the basis of a historical root-path match. A guest pass only
supports the tested action in that guest; see [integrated B5g.4 evidence](b5g4-validation.md),
[R1](../production-consolidation/11-b5g4-r1-production-acceptance.md) and
[B5f.5 devices](../b5f/b5f5/integrated-validation.md).

Reproduce on Windows with the attached PCjs checkout and owner-local reviewed artifacts:

1. Run `pnpm --filter @emucat/api exec tsx ..\..\docs\browser-emulation\b5g\poc\firmware-admission.mts`
   with absolute PCjs path, exact ABI 3 archive path and a new CSV output path.
2. Run `py -B docs\browser-emulation\b5g\poc\differential_catalog.py --help`. Supply that CSV,
   the full pinned source SHA, archive and profile digests above, the R1 system firmware package,
   exact qualification receipt, baseline and three staged reviewed hardware/construction
   packages, and `apps\api\src\hardware-configuration\presets.v1.json`. Supply a new `--out`
   path. JSON formatting is not part of the evidence; compare parsed values when replaying.

## Firmware Library

The pinned source and the exact R1 MOON package
(`f5293265685ed691b3817b0f80d2b3e8f3c488aa8a6662c31bd5a08b80fbdae7`) are the comparison,
not the earlier 19-source bootstrap selection or current live rows. All **118** candidate
source labels in the joined census are represented: **103** source records use an available
representation, **14** are archival, and **1** is unresolved. The corresponding documented
library counts are **114** original representations, **84** assets (69 available, 14 archival,
1 unresolved) and **69** distinct normalized payload identities. Counts by vendor are unrelated.
No new uncataloged path was found in the enumerated corpus; external links and archives not
available as committed blobs remain outside this completeness claim.

Of the 103 available source labels, **79** are neither a declared recipe firmware path nor a
reviewed historical construction attachment source in these inputs. That is a path-level measure,
not proof that 79 assets lack live associations: multiple originals can normalize to one asset,
and private approvals were not read. Examples are original ROM and JSON containers,
AT&T/Olivetti independently attributed BIOS dumps with one normalized identity
`708e321b…`, and interleaved versus component chip representations. Do not equate half-ROM or
archival material to a compatible full image or replace a stored original. Keep both
provenance records for equivalent payloads. Validate exact route, original and normalized
identity before adding any association; reconcile ambiguous vendor metadata using the R1
source/notice rules, particularly fonts and card ROMs. Availability is technical, source
attribution is evidence, and distribution rights are not inferred (ADR 0071).

One concrete discrepancy is PCjr's legacy `/devices/pcx86/ibm/4860/rom/JRBIOS.json5` link.
The corpus already includes an available modern-path `machines/pcx86/ibm/4860/rom/JRBIOS.json5`
representation. This is not a missing corpus asset in the ordinary sense. Verify identity,
length, address mapping and provenance before resolving the stale source reference; don't
alias it generically or silently replace the unresolved source entry.

## Recommended sequence

| Milestone                             | Historical coverage and actual gap                                                                                                                                                                                                                                                                                                                                          | Needed work and validation                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Delivery and complexity                                                                                                                                                                                                                      |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **B5g.5b — Families, BIOS and video** | Source roots: Portable 2/2, LTE286 3/3, PRO386 2/2, 6300 2/2 and DeskPro 39/39 pass static admission. Older IBM 5150/5160/5170 models include both admitted roots and 14 blocked variants. Columbia MPC 1600 and Zenith Z-150 are also statically admitted. Portable III has a Rev K 1987 ROM but no exact machine XML in this census; do not substitute Portable hardware. | First expose exact already admitted boards/mappings. COMPAQ LTE286 B.1 (1989-09-07) has historical attachment evidence, B.3 (1990-02-22) is available but not declared/attached by path in the assessed inputs. Progressive PRO386 and Portable need explicit preset/launch coverage, 6300/M24 needs source attribution, and supported IBM BIOS variants should use board-specific switches, RAM and firmware mapping. For DeskPro distinguish Rev E `1986-08-19`, reconstructed Rev F `1986-09-04-HI`, Rev J.4 (`1988-01-28`), K.2 and N.1; do not infer interchangeable shadowing or NVRAM. PCjs also has available COMPAQ EGA B/E/G, COMPAQ VGA 1988, ATI Wonder 1.02 and Paradise 1988. Test ROM decode, mapping, notification offsets, video init/modes/IRQ, POST, keyboard, DOS and a graphics workload. If the exact graph fits the pinned capability envelope, catalog/association/preset changes suffice; unrepresented board/video quirks, FPU and ambiguous source constructs need separate compiler/runtime work. | Lowest-risk first slice; owner-reviewed private package only if an actual association or approval changes. No pin change for an existing compatible graph; forward-only release for any schema additions, exact approved rollback otherwise. |
| **B5g.5c — Storage**                  | The pinned controller tables include larger geometries, but `hardDisk.selectable=[0]`; the second descriptor is not a second supported HDD. The firmware/guest and application persistence ceiling is not the runtime's geometry ceiling.                                                                                                                                   | Start with exact CHS for an already admitted slot and controller, and mixed floppies already expressible as explicit A/B choices. Test controller/drive-type parity and boot/read/write/export in DOS, aborted transfer, wrong heads/sectors with equal length, independent Local/Server readback, cold restore, disk identity retention and old bytes. A second HDD requires runtime admission, independent stable slots/capture, app identities, UI, transfer budgets and a persistence/recovery design. Do not silently reinterpret existing media.                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Medium for one pinned-compatible option; high/new release for slot 1 or new shapes not admitted by the pin. Use version-matched migrations and matched restore/rollback if larger persisted masters change limits or identity.               |
| **B5g.5d — IBM PCjr**                 | One blocked 4860 root: 8088, 64 KiB, PCjr chipset, BIOS mapped at F0000, CGA presentation, IBM FDC descriptor and US62 keyboard. Neither `chipset.4860` nor US62 is advertised by the pinned ABI 3 profile. The XML's generic CGA/FDC descriptors are not proof of PCjr-specific video, audio or storage fidelity.                                                          | Resolve the identified ROM reference and independently validate the modern representation. Confirm board I/O, memory/refresh, native keyboard signaling and mapping, video modes, speaker and any PCjr-specific audio and storage paths. Distinguish CGA fallback from genuine PCjr rendering and cartridge/hardware support. Add recipe/firmware routes only after compiler, registry and runtime support. Test cold POST, input/reset, floppy exact geometry, PCjr graphics/sound and actual guest boot.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | High: new fork release and paired application admission, then a targeted private pilot. No assumption of CMOS or Server persistence for this board.                                                                                          |
| **B5g.5e — Additional peripherals**   | Pinned ABI 3 advertises SB2 and secondary ATA/ATAPI PIO, along with speaker, serial, parallel and serial mouse. Source-native FPU/debugger and other devices/input modes are not exposed by every constructor, route or guest. Driver and IRQ/DMA requirements are device-specific.                                                                                         | Prioritize actual collection use: SB2 on audited IRQ/DMA/port resources then bounded read-only ATAPI ISO. Preserve B5f.5's exact sound waveform/driver and optical-sector marker evidence only on its tested guest/topology. Measure additional drivers/guest modes, reset/disposal, rejected bus/resource conflicts, range read and ISO read-only behavior. Do not classify a source component or CD descriptor as usable merely because XML contains it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Existing admitted SB2/ATAPI variants can be primarily catalog/testing work, any missing wire or device capability needs a new runtime paired with application gates. Optical remains read-only; existing media/pins stay intact.             |

### Storage boundaries to carry forward

The verified COMPAQ Type 5 is `940/6/17/512`, **49,090,560 bytes**. Pinned examples
are COMPAQ Type 4 `1023/8/17/512` (71,233,536 bytes), Type 25 `966/16/17/512`
and Type 35 `966/8/34/512` (both 134,529,024 bytes). These are profile shapes, not
guest/persistence qualification. The runtime's selectable slot and per-controller tables
are enforced by `construction/prepare.mjs`, whereas `BROWSER_PERSISTENT_IMAGE_BYTES`,
API streaming length/deadline and SQL admission, host proxy body limit, disk capacity and
OPFS working allocation independently bound persistence. The current example Nginx
limit is 80 MiB; do not change it before measuring the actual deployment path. Keep XT
DMA and AT PIO distinct, and the COMPAQ table separate even with the same PIO interface.
The pinned floppy media list is 160/180/320/360/720/1200/1440 KiB, mapped to exact CHS
and each slot's physical capacity. Preserve single-head/double-head restrictions, per-slot
A/B mixed geometry, read-only media and existing compatible images. The separate
[capacity and transfer evidence](../b4-r1/b5/b5b-hdd-capacity-assessment.md) does not
justify a larger Server cap.

### NVRAM placement

See the [CMOS/chipset/BIOS matrix](b5g5a-nvram-compatibility.md). Retain definition-scoped
storage and the exact two supported BIOS behavior families. Treat the first verified
same-BIOS/alternative-display expansion as an independently approved follow-up after the
relevant B5g.5b evidence, before adding B5g.5c storage variation or more BIOS families.
Do not silently expand any numbered milestone or couple its release to this optional work.
