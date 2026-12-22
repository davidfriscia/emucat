# B5g.5b.2a-A — Proposal for local M24 / AT&T PC 6300 hardware fidelity implementation

## Recommendation

**GO with explicit prerequisites for a local B5g.5b.2a-B prototype; NO-GO for release or
qualification until the guest and regression gates below pass.** Implement an explicitly
selected **M24/6300 native video device** inside PCx86's existing video subsystem. Use the
existing `att6300` board, 8 MHz 8086, exact BIOS 1.43 and two 360 KiB floppy bays.
Keep the two current CGA-compatible presets and every existing binding unchanged. The
goal is a new, usable 640×400 one-bit mode selected by the guest and backed by real
four-bank VRAM, not more variants or a general video rewrite.

The [assessment](b5g5b2a-m24-hardware-assessment.md) distinguishes **S** (verified source),
**H** (historical documentation), **G** (previous guest evidence) and **C** (comparative
code). Here **P** marks a proposal, **I** inference, **U** unresolved hypotheses, and
**V** local validation required. No implementation, release, approval or new qualification
is implied. The assessment used EmuCat `8ae97315a56b7c49995d82d02d62af3333e70805`,
PCjs `e141bc9a84e3825f5efbe64399845297806d7690` and the verified
`pcx86-emucat-abi3-b5g5b1-r1b` archive.

## Alternatives and trade-offs

| Alternative | Fidelity, maintenance and regression | Construction, ABI and testability | Decision |
| --- | --- | --- | --- |
| **A. Extend IBM CGA in place** | Least initial code, but a `chipset === att6300` switch in stock CGA would change existing graphs. Even an explicit flag would mix 16 KiB mirrors versus 32 KiB distinct VRAM, incompatible address generation, font and status differences in the general path. CGA, COMPAQ and hybrid EGA/VGA CGA modes would share the risk. | An implicit switch looks schema-free but breaks immutable semantics and old runtimes. An explicit, versioned opt-in is still required. Test interactions across every ordinary CGA route if any common behavior changes. | Reject implicit or generic behavior changes. Reuse shared CGA helpers only where behavior is demonstrably shared. |
| **B. Distinct video model in `Videox86`** | Isolates register, address, timing and font policy, while sharing bus/card lifecycle, palette/canvas, cursor/font and cache primitives where compatible. A different model does not require separate Workbench rendering or a full duplicate CGA emulator. | Make the model/capability explicit in v2, preserve all v1 behavior, and use ABI 3's existing messages and bounds. Test the 32 KiB aperture, phase/scanout and reset without an application, then the authenticated build and exact EmuCat graph. Future hardware may reuse targeted helpers without inheriting M24 behavior. | **Recommended.** Medium–high core complexity; small UI surface. Keep model-specific logic local to the video device unless a concrete board coupling is observed. |
| **C. Integrate an existing native implementation from PCjs** | Ideal if the fork already has an equivalent native card; the inspected exact fork and upstream routes have the same generic display choice and no appropriate implementation was found (**S**). Comparative devices in other engines are not drop-in PCjs native constructors. | A real reusable model would still require explicit admission, firmware layout and guest evidence. Comparing other emulators informs tests, not an import/translation plan. | Not available on the inspected PCjs paths. Reopen only on concrete source and compatibility evidence. |

### PCjs device and lifecycle (P)

Use an explicit model identifier such as `m24-ogc` and required capability such as
`video.m24-ogc` (names proposed, not existing IDs). Represent the original base
controller, not the DEB. A separate `Card` strategy or localized model branch within
`Videox86` is sufficient; do not add a generic device framework. Begin with the register
trace for 1.43 `POST → 03h → 06h → 40h → 03h`, recording board/revision and monitor.
Capture a second trace with direct programming as an independent control.

- **Decode and state:** register the original CGA-facing subset and the verified extension
  port(s) only for the new model; implement `3DEh`, `3DAh`, CRTC index/data/masks, video
  enable, start/cursor latches and the confirmed monitor/page behavior. Decode the actual
  graphics enable and address-generator state; BIOS mode query and adapter scanout can
  differ after direct programming. Do not patch the BIOS, intercept mode 40h, or infer
  native scanout from presentation dimensions. Leave unverified/reserved bits out of
  advertised support, but resolve those touched by the selected BIOS/workload.
- **VRAM and scanout:** attach one bounded 32 KiB window at `B8000h–BFFFFh` to PCx86's bus.
  Remove CGA mirroring only on the new model. Implement byte/word accesses, verified
  6845 address/row/bank generation, page selection, 1bpp output and normal text/CGA
  transitions without remapping a live allocation unnecessarily. Exercise wrap and
  page boundaries, odd words, the final visible byte, and cache invalidation when
  only an upper bank or start address changes. Render native mode as 640×400 in
  `canvasBuffer` with no line interpolation or duplication. Shared text/palette/canvas
  helpers are preferred; protect existing EGA/VGA paths and avoid subclass assumptions
  that a numeric card ID implies `>= EGA`.
- **Text and timing:** use a verified 16-row font from the chosen card; reproduce
  legible POST/DOS, 40/80-column rendering and the used cursor, blink and attribute
  behavior. Gate national second-font banks and detailed mono attributes on evidence.
  Reuse emulated-cycle timing facilities, but derive status/scan addressing from the
  new model's effective timing. Resolve the comparative `3DEh` readback, `3DAh` ID,
  CRTC transforms and foreground-color disagreements before promising hardware
  equivalence. Do not set 60 Hz because the browser refreshes at 60 Hz.
- **Reset/disposal:** register ports and claim VRAM before first guest instruction,
  validate the effective native aperture and selected card at the ready barrier,
  and let POST establish the display. Cover cold instantiation, paused Machine Reset,
  separately observed guest warm restart and repeated create/dispose. Reset latches,
  phases, timer and render caches at their documented boundaries, preserving or
  clearing VRAM as proven for each reset. Follow native save/restore only where
  used by PCx86; if applicable, preserve the new volatile card fields and actual
  VRAM under a model-specific state path without changing legacy state shapes.
  Do not add a persisted PCjs machine or video snapshot to EmuCat.

### Runtime and application boundaries (P)

| Layer | Indispensable work | Explicit non-goal or optional work |
| --- | --- | --- |
| PCjs construction | Update `tools/emucat-runtime/construction/{definition.mjs,schema-v2.mjs,prepare.mjs,registry.js}` and synchronized fixtures/schema exports. Require the exact new adapter/board/monitor combination, 32 KiB, one display, adjudicated font layout and aperture; reject aliases/overlap, unsupported ROMs, video IRQ/options and invalid cardinality. Assert effective model, registered aperture, monitor/font, bounded dimensions and readiness. | No generic graph editor, arbitrary I/O, alternate ROM addresses, dual-display pairing or v1 reinterpretation. |
| ABI 3 release | Authenticate an additive capability/profile in the new immutable manifest, with a matching source/tag/archive/pin. Use the existing `initialize`, status, display and screenshot messages. Update manifest/profile verifier copies and Closure externs/keys where required, not the protocol if existing bounds suffice. Refuse an unsupported graph before CPU start in an older archive. | A changed **profile digest** is expected; a new **ABI** is not. Keep v1 and v2 negotiation, retain the separate ABI 2 pin and test wire compatibility. Verify rather than assume reported adapter/mode numeric ranges admit the new model. The closed older app manifest parser may reject a new archive; keep app and runtime paired. |
| EmuCat contracts and API | Add a v2-only device/font capability to `packages/contracts/src/pcx86-construction*` and the construction/profile and deployment verifiers. Update generator, canonical fixtures, catalog metadata, constraints, exact firmware route and new historical-configuration choice. Maintain owner-only private bytes and exact preview/launch verification in `generated-machine.ts`. If an offline XML root is added, teach the compiler an explicit projection; do not change the existing XML roots. | No new migration expected under 0041: this is an additive JSON graph and preset, not new SQL state. Confirm on disposable MariaDB. No Windows Agent, SFTP, native protocol, archive, infrastructure, origin, storage cap or NVRAM codec changes. |
| Configurator | New, visibly distinct native display option/preset under each supported family with exact shared device/graph substructure where proven. Keep old default/recipe revisions. A single verified monitor default is enough initially. Show blockers for stale runtime, incompatible board/monitor and missing required font/BIOS; don't silently replace either ROM or adapter. Use the [D12 design](d12-design-brief.md) and existing preview controls. | Optional monitor selector or additional historical boards only with separate validation. Do not add 640×400 as a user-fixed guest mode, replace current presets, or redesign Workbench/Creator. |
| Workbench and Gallery | Reuse existing status, rendering, scale, aspect and fullscreen. First try an authorized **640×400 presentation** for the new definition so a native 640×400 frame is captured one-to-one with the existing PNG IHDR checks; native mode geometry comes independently from scanout/status. Lower modes may be scaled into that presentation surface, with logical geometry and display mode kept distinct. Validate status/PNG agreement and mode changes through the real frame; keep the existing Gallery conversion. Add a model label if the generic status label is unclear. | Do not change global screenshot semantics, relax size checks, claim a legacy `canvasScreen` capture is native VRAM, or introduce an Olivetti Workbench renderer. No new virtual keyboard in the mandatory slice. |

The [baseline status and screenshot trace](b5g5b2a-m24-hardware-assessment.md#workbench-does-not-determine-the-guest-mode)
shows why the proposal can keep ABI 3, not why a new profile is automatically accepted.
If the prototype reveals a wire incompatibility or the actual storage/schema cannot hold
the new graph, stop and document that concrete constraint before proposing any ABI or
migration change. Do not add an optional message field preemptively.

### Existing VM compatibility (P)

- Give the native adapter a new device identifier and the new historical preset a distinct
  identity or explicitly selected new recipe revision. Produce new immutable definition
  digests and exact firmware uses. Keep all existing v1 imported definitions, v2 CGA
  definitions, recipe revisions, graph defaults, VM IDs, screenshot/Gallery associations and
  qualification records. Never attach new behavior to `cga` merely because the board is `att6300`.
- For new VMs make native a conscious choice. For existing **generated v2** VMs, only an
  explicit stopped **Edit Hardware** may preview and append a revision under
  [ADR 0077](../../decisions/0077-generated-browser-hardware-revisions.md);
  require the usual lease, exact prior revision, owner authorization and firmware/runtime
  checks. Imported v1 machines stay fixed. For prior configurations that cannot satisfy
  exact checks, preserve them or create a new VM, not a bulk rebind.
- A compatible reconfiguration does not modify any Local/Server working copy or master.
  If a VM had an eligible HDD, preserve its stable authorization only under the existing
  exact slot/controller/table/CHS and BIOS/controller map checks; the proposed native
  floppy-only preset does not suddenly support attached HDDs. An incompatible disk is
  refused or explicitly detached, not erased, cloned or replaced. Personal floppy identity,
  format and save boundaries stay unchanged. No new NVRAM target exists. Restore Previous
  Hardware appends a checked revision and can reattach the *then-current* compatible disk;
  it does not restore historical media contents, Gallery state or hardware snapshots.
- On the new paired runtime the old definitions must still boot unchanged. On the prior
  runtime only old graphs are admitted; a native graph must fail explicitly, not silently
  downgrade to CGA. Before an application rollback involving already-created native VMs,
  rehearse access to them after re-upgrade and the operational choice to explicitly restore
  old hardware while the newer app is active. Retain the graph and media; do not promise
  the old application can parse or mutate the new graph.

## Implementation scope and work packages

**Prerequisites.** Owner-local copies of the existing managed BIOS 1.43, a disposable PC-DOS
3.30 boot floppy and writable working copy, and a board-matched original character-generator
representation with identified controller and monitor. Hash the original and normalized
inputs there and document expected layout, address, provenance and association. Find at
least one available OEM application fixture (prefer AT&T/Olivetti GW-BASIC) and a way to
resolve contradictory hardware behavior (versioned manual/schematic or reference hardware
trace; a second emulator is a comparator, not the oracle). Use existing managed private
inputs under ADR 0071; no new generic rights attestations, no firmware/media on Git or
runtime release, and no substituting the Columbia ROM as the historical font.

| Package / scope | Repository and expected files | Dependencies / approach | Acceptance and guest evidence | Complexity / regression risk / private inputs |
| --- | --- | --- | --- | --- |
| **M1 — Establish exact reference tuple and oracles** | PCjs local diagnostics/fixtures and EmuCat evidence documentation | Confirm controller, monitor and 1.43 map; trace POST, BIOS modes, direct port/scanline behavior and hardware uncertainties independently. Write a small original DOS probe, no historical code copied. | Recorded expected register behavior and 32 KiB layout for one tuple; BIOS/direct sequences and evidence from at least one real workload identified; unresolved readback/timing made explicit. | Medium / low code risk, high evidence risk. Managed 1.43, native font, disposable DOS, reference machine or documentation, and OEM media. |
| **M2 — Native controller and basic text** | PCjs `machines/pcx86/modules/v2/video.js`, targeted card helper only if warranted, bus/lifecycle only if required; device tests | M1. Add model-gated decode, state, timing/scanout, four banks, native glyphs and compatible modes in the shared pipeline. | No BIOS patch; DOS text and output through both BIOS and direct native sequences; precise row/bank and reset tests; stock IBM CGA unchanged. | High / high in shared hot paths. Same BIOS/font, independent guest probe on disposable media. |
| **M3 — Compiled runtime admission** | PCjs construction validators/registry and `tools/emucat-runtime/abi3/{bridge.js,contract.mjs,manifest.schema.json}` only as needed; construction and ABI 3 tests and synchronized vectors | M2; coordinate shared contract changes with M4. Confirm no wire change, add exact capability/firmware, build Closure ADVANCED. | Real compiled guest reaches POST/DOS and passes mode/VRAM patterns; no acceptance of overlapping memory or unsupported board/font; compiled lifecycle, screenshot and prior runtime lanes pass. | Medium–high / medium. Exact BIOS/font/DOS, compiled build and regression fixtures. |
| **M4 — EmuCat opt-in configuration and evidence** | EmuCat contracts, API compiler/hardware-configuration/preset and launch admission, profile/deploy verifier and pin; Creator/Workbench only as needed; API, UI and Playwright coverage | M1 and M3. Add immutable definitions/choices; test old and new pairs plus explicit revise/restore and Gallery. | Both brand attributions resolve correctly; no new schema; full native guest probe and one OEM software pass for every pilot topology claimed, healthy old graphs and supported persistence controls. | Medium–high / medium. Private firmware associations, DOS and OEM media, old pair, disposable MariaDB/browser profiles. |
| **M5 — Exact archive/release qualification** | Both repositories' existing verification/delivery paths and future scoped evidence | M2–M4; independently reproduce packages, replay existing exact scopes, verify release candidate and rollback. | Matching hashes, verified profile, explicit prior scope replay, guest results and Docker gates; no publication on partial evidence. | Medium / high operational risk. Historical replay corpus, prior packages and populated test backup. |
| **H1 — Native display edge behavior** | PCjs `video.js`, exact tests | M1–M2. Validate evidenced mono/color IDs, `3DAh` timing, page switch, cursor/blink/attributes and modes 0–6 beyond basic smoke. Fix deviations required by the pilot in M2; do not generalize unsupported monitor combinations. | Measured timing, text and display traces agree on the declared monitor; OEM video diagnostics results record deviations as failures or explicitly out of scope. | Medium–high / medium. Exact board/font, monitor or validated trace, optional original diagnostics. |
| **H2 — Targeted board/input fixes, if blocking** | PCjs `chipset.js`, `keyboard.js`, `fdc.js`, or timing source identified by trace; not all by default | M1–M2. A concrete clean POST or OEM workload failure must show why a small machine-gated fix is necessary. | Reproducer now passes without bypassing POST; existing controller and PC/XT/AT behavior retained. | Medium–high / high if shared code changes. Native diagnostic or documented port trace. |
| **B1 — Narrow improvements** | Either repo, exact component only | After mandatory closure: improve documented text/monitor metadata or try the second verified monitor/keyboard shape first in a local probe. | Show actual mode or key-map evidence before exposing any new choice. | Low–medium / low if data only. Regional font/key legend or monitor reference. |
| **D1 — Deferred as separate work** | No files in this milestone | Full CPU/bus timing, special expansion/DEB, additional PC variants, dedicated keyboard protocol/deck or mouse beyond a blocker, alternate BIOS/ROMs, exotic floppy, HDD and new clock/persistence. | No implied compatibility. Reopen with separate exact hardware/firmware, guest and qualification plan. | Medium–high to high / variable. Board-, controller- or software-specific private inputs. |

## Guest validation plan

### Fixtures and realistic software (V)

| Guest software | Feature and pass observation | Required environment / availability |
| --- | --- | --- |
| **IBM PC-DOS 3.30** (existing control) | Cold POST then DOS prompt and `VER`; readable 80/40-column text, keyboard input, explicitly writable A/B copy write/read/compare, no write to the baseline. This is not a native-mode application. | Shared managed 1.43 and private boot/working images. Existing **G** evidence only on compatibility graph; exact image digest rechecked locally. |
| **Original B5g.5b.2a-B diagnostic COM/boot probe**, version controlled with expected results | BIOS entry and direct CRTC/port programming; independent guest reads, bank/bit pixel patterns, mode switching, cursor/retrace/page tests, warm/cold control. No patched vendor BIOS, ROM or proprietary code. | Not yet written. DOS 3.30 or a minimal original boot program; no DOS dependency for the boot variant; genuine 1.43 for BIOS service tests. Runtime and media association remain exact. |
| **AT&T PC 6300 / Olivetti OEM GW-BASIC** from the OEM MS-DOS 2.11 or 3.x distribution, exact executable version to record | The [historical compatibility survey](http://archives.oldskool.org/pub/drivers/ATT/6300/Software/Software%20supporting%20640x400.html) reports OEM `SCREEN 100`, and the [1985 AT&T GW-BASIC guide](https://archive.org/details/bitsavers_att6300999GuidePC6300GWBASICbyMicrosoft1985_16538724) identifies the OEM product. Run the exact OEM executable, draw with `PSET`/`LINE` at distinct adjacent rows and near the bottom, return to text. Confirm upper-bank writes rather than trusting its screen number. | Preferred real workload for a floppy-only pilot. Owner-supplied media and exact DOS/executable versions and hash required; neither stock IBM BASIC compatibility nor local availability is established. |
| **Olivetti M24 System Test / AT&T PC 6300 System Test**, exact disk version unknown | Manufacturer manuals document keyboard, video, floppy and optionally HDD/controller tests. Record resident diagnostics separately; if the media are available, run CRTC read/write, character, display and keyboard probes and log errors without waiving them. Not assumed to select native mode unless the trace shows it. | Private owner-provided matching diagnostic distribution and BIOS; software contents and version not inspected. No download requested. |
| **Microsoft Windows 3.0**, Olivetti/AT&T monochrome display driver, real-mode candidate | [Microsoft KB Q62098](https://jeffpar.github.io/kbarchive/kb/062/Q62098/) lists the display. If a locally supported installation path exists, exercise the actual driver and native bank writes while rendering controls/text and returning to DOS. Microsoft's list does not prove that a particular installation boots on this pilot topology. | Optional substitute/second workload, owner media and compatible DOS; disk capacity/installation path must already be supported and verified. Do not introduce HDD support to satisfy this row. Do not assume Windows 3.1 or generic Windows/CGA drivers run on an 8086. |

### Native mode acceptance procedure

1. **Start from unmodified firmware.** Cold power on a fresh isolated frame, including an
   empty-media control and then the intended 360 KiB DOS boot. Record exact app/source
   commits, runtime/manifest/profile, definition/use digests, pixels and POST result.
   No warning bypass. Verify keyboard interaction, ordinary text mode, cursor positioning,
   attributes, blink and the actual character generator with glyphs having distinct odd/even
   rows. Exercise 40 and 80 columns, and write/read the test file on the scratch floppy.
2. **Establish compatibility and the BIOS path.** Exercise `03h`, `04h` or `05h`, and `06h`,
   reading the BIOS result and checking a genuine compatible pattern. Switch to
   `INT 10h/AH=00h/AL=40h`. Record BIOS mode query/data area, indexed register writes,
   extension and status values over retrace, and first visible frame. Then return to
   mode `03h` and repeat in a separate run using direct hardware programming without
   changing the BIOS mode metadata. BIOS reporting is corroboration for the BIOS path,
   not a prerequisite for direct scanout. Confirm at least one start-address or compatible
   page change and both enable/blank phases.
3. **Prove distinct VRAM banks and scanlines.** Read back unequal sentinels at equal offsets
   in `B8000h`, `BA000h`, `BC000h`, `BE000h` and assert that neither half aliases the
   other. Compare the oracle to the verified card layout from M1. In native mode, use
   separate one-bit masks for rows 0, 1, 2 and 3 (for example `80h`, `20h`, `08h`, `02h`
   at the same byte column), complementary masks on rows 4–7, and different markers on
   rows 396–399. Include byte edges x=7/8 and x=638/639, the last visible byte in each
   bank, and sentinel bytes in the unused bank tails. Verify bit order and zero
   backgrounds and show that modifying one upper bank changes only its expected
   scanlines. Test a nonzero CRTC start separately. A swapped-bank, mirrored-bank,
   bit-reversed or vertically doubled implementation must fail the oracle.
4. **Verify three distinct outputs.** Device/harness: exact 640×400 **native framebuffer**
   in graphics, compare a generated binary pixel map (or exact known masks and background)
   before interpolation; record the exact port/VRAM observations as separate results.
   Chromium Workbench: assert selected display identity, native width/height and actual
   mode after transitions, Raw Pixels ratio 8:5, Historical 4:3 and independent scaling/
   fullscreen without changing mode or VRAM. Capture: assert the authorized PNG dimensions
   and native-mode pattern, then Gallery ownership, thumbnail and visible JPEG pattern
   with tolerances for lossy encoding. Test a capture after returning to text and old
   CGA Gallery items. Neither canvas size nor JPEG comparison alone passes native mode.
5. **Reset and run real software.** Return to text, switch back twice, perform paused
   Machine Reset and cold restart, and repeat the native probe. Record an independent guest
   warm-reset trace or an explicit failure/unresolved result; neither is identified by the
   Workbench button alone. Verify no stale frame/VRAM/handler leaks into a fresh frame,
   in accordance with the real reset trace. Run at least one privately available OEM
   workload and verify actual mode plus pixels/upper banks. HDD boot/read/write is
   required as an **existing supported regression control** (for example ABI 3 XT or AT),
   not as a claimed feature on the new no-HDC graph.

Collect exact source and fixture identities, firmware status, observed register trace, timing
envelope, pixel mismatch counts/locations, reset kind, mode numbers, selected software/driver,
and reasons for all skipped lanes. Keep confidential media and detailed private dumps local.
The Web assessment provides historical evidence and a verified archive, but cannot supply
these native-mode, monitor, diagnostic or real-workload observations.

## Regression, qualification and release gates

| Level | Required evidence before publication |
| --- | --- |
| Unit / device | Closed model/font allowlists; exact v2 capability and deterministic graph; v1/old v2 canonical vector parity; board/monitor/DIP conflicts, video aperture overlap and invalid mapping/size refusal. Verify decode/masks/readback, byte/word/alias boundaries, every scanline bank, palette/page/start, timing/blank/status, cache, reset and used volatile state path. No new device on ABI 2. |
| Compiled-runtime | Run PCjs `construction/{definition,prepare}.test.mjs`, `abi3/{contract,nvram}.test.mjs` and existing Closure Chromium build lanes (`construction/browser.test.mjs`, `abi3/browser.test.mjs`, ABI 2 `runtime.test.mjs`). Add exact positive/negative model tests on compiled output, including old profile refusal, ABI 3 v1 and v2 readiness and no CPU start on invalid configuration. Test repeatedly switching, stopping and disposing an isolated frame. |
| Display and guest matrix | IBM PC 5150 CGA; IBM PC/XT 5160 CGA; IBM AT 5170 CGA; existing IBM EGA and VGA routes; COMPAQ Portable VDU, LTE CGA and DeskPro CGA/EGA/VGA exact prior behaviors (including known limits, not reclassified); old M24 and 6300 CGA routes; new native v2 pilot. Assert expected clean or historically documented POST status, expected text/CGA/EGA/VGA modes, reset/disposal, capture, scaling/fullscreen, no silent changes in old machines. |
| EmuCat integration | Run focused API tests for hardware configuration, generated machine, construction resolution and hardware revisions; shared contract vectors, Workbench adapter/session/UI tests and real Chromium generated-machine E2E with private fixtures. Verify both compatibility presets and new opt-in routes, closed authorization and unsupported-runtime errors, verified ROM/font load, no active lease leak, exact revise/restore and Gallery. |
| Storage and NVRAM | Preserve writable floppy flow, existing HDD and Local/Server/Both durability; cold restart/independent browser and storage identity. Run existing legacy and R1b raw NVRAM save/restore, checksum refusal and disk stability controls; all seven exact R1b raw bindings remain scoped to their defined devices. Verify no NVRAM appears on the new board. Rehearse populated previous-pair rollback and re-upgrade with unchanged masters and records. |
| Qualification replay | Replay the existing 44 R1b historical scopes (8 firmware, 8 bootstrap, 28 L3) on the **exact** new archive, not on a test-only build or by carrying digests forward. Independently document four-bank native guest work and brand/firmware associations for each newly claimed scope. Structural admission, private Experimental launch, reviewed execution scope and owner acceptance remain separate under ADR 0072. No selective skipping just because the patch appears video-only. |

**Release and deployment implications (P).** In a separately authorized local implementation,
qualify reproducible clean PCjs builds, retain ABI 2 and both previous paired artifacts,
and publish a new immutable engine-only archive through [ADR 0070](../../decisions/0070-browser-runtime-release-delivery.md)
and the [runtime workflow](../development-and-runtime-delivery-workflow.md). Pair EmuCat's
exact pin and verified capability with the exact archive, manifest, profile and qualification
inputs in a delivery record. On Windows run affected package type checks; export the **exact
candidate commit** to a clean Linux build context following the
[handbook publication gate](../../emucat-project-handbook.md#deployment-verification-before-publication).
Run both targets with the verify stage forced to execute:

```bash
for component in api web; do
  docker build --progress=plain --no-cache-filter verify \
    --file "$source/deploy/docker/$component.Dockerfile" --target verify "$source" || exit 1
done
```

Inspect the plain logs, record both results, and rehearse the exact approved bundle via
the owner tooling path in a disposable environment. Under the proposed no-schema-change
plan no migration, Agent update, new runtime origin or infrastructure change should be needed.
Only after authorization use the current managed update workflow for MARS owner acceptance;
apply tooling install only if the delivered tooling actually changes or the matching baseline
requires it. Retain the previous app/runtime pair and matching quiescent SQL/Browser Media
backup for rollback, reobserve old graphs, and verify readability after re-upgrade. Do not
deploy directly from this proposal, promote to MOON, or reuse prior qualification as if it
were for the new runtime. These are future implementation gates, not checks run for this
documentation-only assessment.

**Decision boundary.** Start M1 and a narrowly scoped local device prototype once the exact
firmware/monitor/trace and workload prerequisites can be met. Unknown port masks or timing
that affect real software, an unverified BIOS `40h` path, no owner-provided real workload,
or unresolved regressions block release. Do not trade them for output scaling, an IBM
board substitution, an RTC persistence shortcut, a broadened storage milestone or a claim
of complete machine emulation.
