# B5g.5a — NVRAM compatibility assessment

## What exists

This assessment reads PCjs at `6fd4c0cb3b56316fbb25bdc6faac2012150f88f1`, especially
`machines/pcx86/modules/v2/chipset.js`, `fdc.js`, `hdc.js`, `ram.js`, `keyboard.js`,
`tools/emucat-runtime/abi3/nvram.mjs`, `abi3/bridge.js`, and `construction/registry.js`.
On the application side see [contract and admission](../../../packages/contracts/src/browser-nvram.ts),
[Server store](../../../apps/api/src/browser-workbench/browser-nvram.ts),
[Workbench coordinator](../../../apps/web/src/workbench/nvram.ts), and migrations
[`0033`](../../../apps/api/migrations/0033_browser_nvram.sql) and
[`0039`](../../../apps/api/migrations/0039_nvram_definition_identity.sql).

EmuCat is not a full CMOS or RTC store. The authenticated ABI 3 manifest must advertise
`pcx86-at-cmos-v1`; v2 additionally needs generated NVRAM support. Both application and bridge
admit two exact chipset/BIOS pairs, exactly two firmware uses, and the same exact CGA font.
Construction v1 additionally matches one reviewed definition digest per board. The codec
validates identity, checksum and allowed value; a null record means initialization, not an
arbitrary CMOS array. Capture happens at stopped/disposal time before an explicit save. The
bridge restores only the validated selected field into a freshly initialized chipset at cold
start, before the guest sees it. Reset is explicit; it writes the initial-state revision when
saved, not a byte dump. Local OPFS and Server use different storage and never implicitly
substitute one for the other. Server compare-and-swap and attempt receipts prevent stale saves;
Local verifies the selected copy in the current browser profile. Returning to the exact prior
definition can reach its previous copy; hardware edits do not move it to the new definition.
The R1 UI reports capability, known copies and verified save/reset revision, not a timestamp.

| Chipset and BIOS                                                                                 | Format and present behavior                                                                                                                                                    | Evidence and boundary                                                                                                                                                                                                                                                                         |
| ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| IBM AT 5170 Rev 3 (1985-11-15), CGA, Type 2                                                      | AT CMOS; semantic `setup-completed`, value `1`; restore clears mask `0x40` in byte `0x33` without changing the checksum range.                                                 | [IBM Diagnostics 2.00 and R1 isolation](../production-consolidation/11-b5g4-r1-production-acceptance.md#gallery-and-nvram); exact v1 digest `ccef5f43…`, BIOS `872febf7…`; audited v2 pair also supported. No evidence that this marks setup correctly under Rev 1/2 or every option/display. |
| COMPAQ DeskPro 386 Rev F (`1986-09-04-HI` representation), CGA, Type 5                           | AT-family CMOS with COMPAQ interpretation; retain the selected CGA width as value `1` or `2` from equipment byte `0x14` mask `0x30`. Recalculate checksum after merging.       | [COMPAQ SETUP 5.05, 40/80 columns](b5g4a-nvram-report.md); exact v1 digest `b9dab88e…`, BIOS `834ce0ae…`; audited v2 pair also supported. It would be unsafe to apply a saved CGA width to EGA/VGA.                                                                                           |
| Same IBM Rev 3 BIOS with EGA/VGA, different RAM, keyboard or disk                                | Hypothesis: the setup marker may still represent the same thing. EGA/VGA changes option firmware and the PCjs equipment byte; another BIOS/ROM may inspect different settings. | Current CGA firmware gate excludes EGA/VGA; no claim of POST or restore equivalence. Variants with the same pair/font and arbitrary otherwise admitted graphs can be policy-admitted in v2, which is not an individual guest-validation claim.                                                |
| DeskPro Rev F with EGA/VGA; alternate DeskPro BIOS, LTE286, PRO386, Portable III or AT BIOS revs | AT-like emulation or historical battery-backed CMOS is not a compatible codec. The CGA width is inapplicable off CGA.                                                          | First demonstrate BIOS-specific register meaning and exact initialization. Use a new semantic policy/codec only for an observable non-CGA setting with positive evidence.                                                                                                                     |
| DOS-era XT/PC DIP-based chipset paths, including IBM 5150/5160; IBM PCjr                         | No reviewed AT codec. On PC/XT the emulated model uses pre-AT switches/timer paths; PCjr's actual configuration is a separate hardware investigation.                          | No generic claim that all historical configurations or third-party RTC options lack NVRAM. ABI 2 and unresolved graphs do not establish device absence.                                                                                                                                       |

## Safe scope and exclusions

PCjs AT-class ports `0x70/0x71` multiplex MC146818-compatible registers. RTC time,
alarms, interrupt/oscillator/status bits and the century are initialized separately (`initRTC`
and the RTC handlers). Do not carry them across boots. Interrupt flags, NMI selection, hardware
status and POST/shutdown/diagnostic fields are not durable user settings. `initCMOSData`
derives legacy defaults and equipment; `addCMOSMemory` and `setCMOSDriveType` let the initialized
RAM and HDC supply computed size/type fields that reset deliberately does not overwrite.
Neither floppy-drive type/count nor HDD type, extended type, CHS, conventional/extended memory,
FPU/switch selections or video equipment as a whole should come from a saved copy. Let the FDC,
HDC, RAM, chipset, adapter and configuration supply these. No keyboard field is in either codec;
US84/US101/ISO102 compatibility depends on chipset/8042 and successful guest setup input, not
stored keystrokes or keyboard controller state.

PCjs sums bytes `0x10..0x2d` inclusive and stores the high/low bytes at `0x2e/0x2f`.
The bridge refuses to capture if the sum does not match, then extracts only the whitelisted
field. The IBM marker is outside this sum; a valid checksum alone does not establish semantic
compatibility. COMPAQ restore changes a checksummed byte, so it merges the exact mask and
recalculates the sum. Do not retain the old checksum, raw CMOS, RTC, POST latch state or device
identity. Unresolved slots, unknown BIOS, invalid values and checksum failure must fail closed;
a missing record is a separate, valid clean boot.

The CGA font is not read by `nvram.mjs` as state or input to the checksum. For IBM it is an
initial conservative evidence identifier, potentially removable for representative same-BIOS
variants after actual guest tests. For COMPAQ, the exact font bytes are likewise not intrinsic,
but **CGA equipment semantics are** to the width setting. Replace a font hash in the admission
predicate only with demonstrably equivalent topology/BIOS behavior; keep all normal firmware
integrity checks. An option ROM is not automatically irrelevant just because the codec does
not hash it as a field: it can run at POST or alter time, equipment or configuration. The hard
disk and memory changes should be orthogonal to the IBM semantic field only if POST still
uses the native values and the guest captures/reads the marker without error.

## Proposed scopes, not changes

Define separate compatibility entries for chipset, CMOS layout, codec and exact known BIOS
behavior, with explicit semantic feature predicates (for example `CGA width` only for compatible
CGA equipment). Keep application admission and runtime admission aligned against authenticated
capabilities. First keep codec serialization and all current identity keys, and broaden only
the IBM Rev 3 allowlist for one representative alternative display if evidence warrants it.
Preserve legacy v1 admission until separately requalified. The shipped bridge checks the font,
BIOS and firmware count independently, so changing only the server policy cannot widen actual
support; widening hard-coded gates requires a separately approved fork release and paired app
delivery. A new semantic field or BIOS layout may require a new versioned codec, not simply a
larger set of accepted values. A v1 record stays readable in its original target.

Keep all copies scoped to `(VM ID, definition version/digest, codec, BIOS)`, including the
Local namespace/version separation, Server revision/receipt and compare-and-swap semantics.
Compatibility is **eligibility**, never permission to copy between definitions. A possible
future, separately authorized migration could copy one typed semantic field only after source
and target scope validation, explicit consent, guest proof and a fresh target revision. This
assessment does not recommend transferring raw bytes or implementing migration.

| Representative test                                                                                           | Required observable outcome                                                                                                                                                       | Negative control                                                                                                    |
| ------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| IBM Rev 3 CGA Type 2, original v1 and generated v2                                                            | Diagnostics 2.00 Setup state persists through Local, Server, Both, isolated browser and reset; cold boots with and without saved data.                                            | Wrong definition, BIOS and record checksum refused; no Local leakage to another profile.                            |
| IBM Rev 3 on one EGA and one VGA option ROM                                                                   | Use exact `POST -> Diagnostics Setup -> stop/save -> cold boot`; guest marker persists and the initialized adapter retains its equipment/option ROM behavior.                     | No inheritance from the CGA target. Unreviewed BIOS and option ROM stay unsupported until evaluated.                |
| IBM Rev 3 representative RAM, US84/US101, and no-disk/Type 2 changes; then mixed floppy with correct geometry | Report correct memory and devices from POST/diagnostics and DOS; complete setup with each keyboard, verify disk/files and floppy read/write, and capture only the intended state. | No stale drive-type, head count, video or NV storage identity; verify cold start after resetting one target.        |
| DeskPro Rev F CGA Type 5 with alternate compatible font/keyboard/RAM                                          | COMPAQ SETUP 5.05 retains both widths and sees applicable RAM/disk; checksum stays valid and Type 5 data survives.                                                                | No CGA-width merge on EGA/VGA, bad checksum, or wrong BIOS. Test other BIOS only with a separate observed behavior. |

The first row has historical guest evidence; the variation rows are future tests, not qualified
scopes. Verify repeated cold start, explicit captures, stale Server CAS rejection, independent
profile behavior and corruption handling before any expansion. Qualification evidence must record
runtime archive/profile, exact policy and hardware scope, BIOS and relevant option ROM digests,
guest utility, action, and outcome; a codec fixture alone is not guest evidence.

For terminology, **Supported** presently means policy-admitted with usable hardware and runtime,
not universal CMOS fidelity. **Not supported** can mean compatible emulation has not been
qualified, or actually incompatible; **Not applicable** also includes unresolved definition or
ABI 2, so it must not be read as no physical CMOS. A future status design should distinguish
no applicable mechanism, emulated but unreviewed, verified compatible, unresolved, and confirmed
incompatible, without implying raw state. No enum/API/UI change is part of B5g.5a.
