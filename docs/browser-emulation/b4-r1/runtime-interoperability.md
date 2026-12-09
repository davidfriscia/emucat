# PCjs runtime handoff (B4-R1-B2 proposal)

**B1 publishes data only.** It does not change `pcx86-emucat-b4`, bridge/adapter 2, the release pin, or launch.
This is a wire-independent constructor contract. The next workstream must agree an ABI and verified
manifest with EmuCat before wiring a new runtime into the app. Do not extend ABI 2 payload interpretation or
silently replace its three selectors. Retain B2's reference path and existing ABI 1 rollback as applicable.

## Inputs and validation

The bridge receives an already authorized, bounded definition and private decoded buffers indexed by
firmware use ID, plus explicit nullable VM media selections by exact slot (not embedded into the definition).
It receives no host credentials, private URLs or runtime resource callbacks. Verify the MessagePort/session
nonce and paired release/adapter as in B4. Verify shape with the standalone schema, semantic rules from the
[definition specification](machine-construction-definition.md), and SHA-256 of canonical bytes independently
of host or CLI. Read no source paths from the definition. Validate the package before allocating a CPU, browser
resources or mapping a byte, including missing/extra buffers, decoded length and decoded SHA-256 against the
authenticated asset descriptors. The host must reconcile immutable library identity, verify original and
decoded digests and lengths, and pass bounded copies. A definition can omit expected digests; a runtime asset
authorization cannot. Refuse resizable or shared buffers and mismatched exact CHS/byte length.

The verified release capability profile must cover every requested enum token; unavailable capabilities are
a separate failure from invalid data. The profile explicitly names the admitted construction version and
reviewed engine compatibility baseline, build switches, permitted formats/limits and supported operations
per recognized slot. A new fork commit containing only an adapter is not automatically an engine semantic
change, but must prove and declare the pinned baseline compatibility; an engine semantic change is not
a version-string fallback. Capability claims from the iframe alone are not trusted. Launch eligibility
and qualification remain outside the registry.

## Constructor phases for the fork

1. **Validate and prepare.** Establish a private machine namespace and stable local component IDs. Provide
   a fixed registry of compiled PCx86 v2 constructors; registry keys are schema enums, not class names
   read from input. Refuse unsupported component/build combinations before registration. No XML, XSL,
   dynamic imports, website markup or guest program scripts.
2. **Register constructor parameters.** Use `CPUx86`, `ChipSet`, `RAMx86`, `ROMx86`, `Videox86`,
   `Keyboardx86`, `FDC`, optional `HDC`, `SerialPort`, `ParallelPort` and `Mouse` from the existing fork
   as appropriate. Bind local IDs within the scoped machine. Preserve source mapping order and stable roles
   such as `ramCPQ`; construct no arbitrary dependency graph. Retain `size=0` for switch-allocated RAM while
   independently verifying the expected size, explicit addresses for the other regions, and the DIP and
   board-monitor/speaker semantics. No autoPower, resume from site state, autostart or media requests.
3. **Initialize bus and devices.** Construct suspended `Computer` with exact bus width and call the existing
   `initBus` path for device wiring, DIP/CMOS, DMA and port registration. Preserve PCjr versus 5150 ports,
   COMPAQ high-memory registers and shadowing, native adapter apertures and serial-to-mouse association.
   Confirm EGA/VGA and COMPAQ build features in the compiled release, not from source labels.
4. **Firmware and storage.** Map private ROM bytes and ordered aliases using the native equivalent of
   `ROM.copyROM`; verify addresses and readiness including the CPU reset-vector alias. For standalone
   character ROMs use 8 KiB `[0x1800,0]` or 2 KiB `[0]` layout, not a network font loader.
   For linked EGA/VGA use typed local notification with exact ordered offsets (`Videox86.onROMLoad`),
   not a raw notify expression. Ensure the Video is registered before mapping notification. Attach only
   selected media after controller construction, with exact table, slot, type and effective geometry
   checked again after mounting. Leave all other slots empty; no controller is not an empty controller.
5. **Readiness and lifecycle.** Use the existing suspended computer/readiness path and bounded timeouts.
   Do not power the CPU at initialization. On Start preserve native device-before-CPU power/reset order
   and report effective CPU, memory, display modes, slot layout and media geometry. Keep B4 nonce/order,
   focus/key release, screenshot and disposal semantics; replace fixed display/bay assumptions only in a
   separately matched adapter. Dispose registrations and bytes on failure and on close.
6. **Stable capture.** Preserve the AT PIO and XT DMA busy/aborted capture refusals, port interception,
   shape verification, generation/race handling and atomic per-operation behavior in
   `tools/emucat-runtime/engine-hooks.js`; a new controller cannot inherit capture qualification.
   Status and capture must not fabricate bytes or success. No new persistence.

Use typed construction errors with `{category, code, component?, sourcePath?, message}` from static
validation (categories `structure`, `semantics`, `integrity`); diagnostics must not expose host URLs or
asset contents. Important stable codes include `schema_version`, `engine_compatibility`, `definition_bounds`,
`unknown_component_type`, `unknown_field`, `duplicate_component`, `component_reference`, `address_range`,
`memory_overlap`, `invalid_alias`, `reset_vector`, `firmware_binding`, `video_rom_route`, `disk_controller`,
`disk_geometry`, `required_capabilities`, and `digest_mismatch`. A future bridge should add distinct failures
for `capability-unavailable`, `asset-integrity`, `bus-initialization`, `device-readiness`, `media-geometry`,
and `capture-unstable`; names and envelope require bilateral ABI agreement.

## Test vectors

Use the dependency-free [fixture directory](../../../packages/contracts/fixtures/pcx86-construction/):

- `schema.json`; positive `ibm-pc-5150.json`, `ibm-xt-5160.json`, `ibm-at-5170.json`, `ibm-xt-ega.json`
  and `deskpro-386.json`. Each contains its expected canonical SHA-256. Validate with an independent serializer
  and validator; mutate version, order, aliases, capability set, asset and slot references and verify rejection.
- `b4-parity.json` identifies the exact B4 and native cases and intentional differences. The AT native US84,
  B4 US101, speakers and peripherals are not interchangeable. For runtime parity test both realizations and
  controller-empty and controller-attached cases independently, preserving the old B4 path.
- `pcjr-missing-firmware.json`, `xt-unsupported-fpu.json`, and `xt-ambiguous-override.json` are negative
  projection reports, not constructor inputs. The DeskPro vector specifically tests sparse RAM, alias order,
  an option-ROM route and AT PIO with COMPAQ table. Include a table-discriminating type (e.g. type 4)
  in follow-on tests; type 5 alone cannot distinguish AT from COMPAQ.

B2 should first use synthetic buffers/controlled harnesses for validation and construction; then exact
permitted private assets for reviewed L2 initialization (readiness, display, input, disposal), and L3
write/capture refusal, exact geometry and cold restore. No vector ships firmware or implies L2/L3.
