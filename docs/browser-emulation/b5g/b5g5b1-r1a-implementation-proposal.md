# B5g.5b.1-R1b: Proposed implementation and validation

**Status: proposal only, pending owner decision.** The
[R1a assessment](b5g5b1-r1a-device-nvram-assessment.md) verified the pinned device and lifecycle
in PCjs `f82ae534122c2be4c1d3dade1c226a439637cf80` against EmuCat
`691ea0bdd88e24bac8843ea32cadb2138c378c0c` (schema 0041). No raw prototype, guest qualification,
runtime release, application activation or deployment was performed. This proposal assumes
that a focused Windows pilot can prove one bounded layout without changing the existing
hardware/firmware, explicit-save or current-master policies.

## Minimum viable implementation

Implement a **device-level RAM codec with narrow, evidence-based compatibility guards**; do not
reimplement the MC146818 or create a general device serialization subsystem. Keep semantic
`pcx86-at-cmos-v1` intact. Start only with authenticated, exact generated v2 IBM 5170 Rev 3 and
DeskPro 386 Rev F tuples; prototype the IBM CGA and DeskPro CGA controls before adding the
matching IBM EGA/VGA v2 routes. Release only individually evidenced tuples. Keep construction v1
semantic and ABI 2 unchanged. No raw support for general AT-class, LTE, PRO386 or non-AT
machines on the basis of a chipset label.

For the pilot admit only a graph with one authorized primary drive attached at its exact
declared geometry, or a graph which has no HDC and no HDD. No secondary/ATAPI storage in this
pilot. App authorization and the fork use the effective media selection, not just HDC presence
in the graph; `disk_attached` can change without changing the graph digest. Same-definition
detached launches retain the previous image but do not use or replace it. If actual deployment
needs two persistent attachment states for one graph, reserve that for separate key design
and review. Keep normal private VM, firmware, graph, disk and runtime authorization independent
of NVRAM.

### Record and negotiation

Reserve `pcx86-at-cmos-ram-v1` as the codec/layout identity. Concatenate the guest-visible bytes
for `0x10..0x31` and `0x33..0x3f` in increasing address order (34 + 13 = **47 bytes**). Normalize
an unwritten sparse entry to `0xff` (the value actually read on the bus), never zero; reject an
out-of-range or fractional stored number. Include firmware-owned checksum bytes unchanged.
Exclude `0x00..0x0f` and `0x32`, address/NMI, IRQ/timers, controller state, and mutable RAM/disk
contents. No imported raw images, offsets, masks or user-supplied device types. Only a fixed
layout under the trusted native device.

| Field                                                 | Proposed constraint                                                                                                                                                                                                                                                                    |
| ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `codec`, `deviceModel`                                | `pcx86-at-cmos-ram-v1`; model `5170` or `deskpro386` selected by the verified graph and live chipset.                                                                                                                                                                                  |
| `definitionVersion`, `definitionDigest`, `biosSha256` | Exact integer `2`, canonical graph digest, exact decoded system BIOS digest. Compare against authorized construction and verified firmware, not request assertions.                                                                                                                    |
| `byteLength`, `payloadHex`                            | Exactly `47`; exactly 94 lowercase hexadecimal digits, fixed order, no whitespace or other encodings. Validate shape and budget before decoding or touching a device.                                                                                                                  |
| `sha256`                                              | SHA-256 over canonical UTF-8 compact JSON of an ordered array `[codec, deviceModel, definitionVersion, definitionDigest, biosSha256, byteLength, payloadHex]`. FIXED identity and bytes, not a MAC and not the BIOS checksum. Cross-check browser, Node, and compiled runtime vectors. |
| App target and revision                               | `{vmId, codec, deviceModel, definitionVersion, definitionDigest, biosSha256}` plus existing revision UUID, expected revision, attempt receipt and nullable record. VM UUID/owner stay out of the runtime. No extra metadata unless a demonstrated compatibility need appears.          |

Using the longest proposed `deviceModel`, fixed-width identifiers and compact JSON, an
illustrative fully populated target is **293 B**, record **449 B**, receipt **862 B**, and Local
manifest **933 B**. These fit existing 512/512/1024/1024-byte envelopes and the 32-character
Server codec key; the canonical key order does not change size. Confirm with real marshaling,
SQL constraints and OPFS tests. Reject unexpected fields, wrong layout/identity, missing or
extra bytes and digest mismatches. Verify the reviewed `0x10..0x2d` BIOS sum separately. If a
valid device state conflicts with the powered graph or ROM convention, refuse recovery to that
target without changing either copy. No checksum repair on raw capture or restore.

Keep ABI 3 and both construction versions. Add a bounded manifest capability naming exactly
the new layout and supported v2 routes (derived from the runtime's actual rules or shared
vectors, not a second hand-maintained firmware list). Require a selected, explicitly negotiated
raw mode in `initialize` and the matching per-machine codec in the response/capture. When the
extension is absent or not selected, use today's request, response and capture shapes exactly.
Raw mode may accept **one** mutually exclusive seed: a raw record, verified legacy semantic
record for the same target, or Initial. In raw mode capture only raw/Initial; a legacy-only
client keeps the original response and behavior. Partially deployed combinations that do not
know the extension must never receive it. The new manifest/protocol still needs a paired
runtime/app release: current schemas are closed. If paired downgrade/upgrade vectors disprove
additive compatibility, stop and revisit the wire design before proposing an ABI change.

## Implementation sequence and repository impact

1. **PCjs device and bridge prototype (moderate).** In `machines/pcx86/modules/v2/chipset.js`
   or the narrow device codec beside `tools/emucat-runtime/abi3/nvram.mjs`, add bounded
   read/apply operations. In `construction/registry.js` / `engine-hooks.js`, reuse the synchronous
   after-power `beforeStart` hook, moving/adding raw native readiness and topology checks before
   CPU release. Snapshot the initial protected bytes from the powered device, validate all inputs
   before the first write, then apply once. Compare to the same powered seed at paused capture;
   do not take a seed from an already running guest. Keep the existing paused/media-stability
   checks and capture before disposal; report a failed raw capture without publishing a successful
   export or silently losing the existing NVRAM or dirty disks. Use the existing recoverable
   paused/retry path if the guest can fix its CMOS; do not weaken the no-disposal-before-success
   behavior. Distinguish invalid restore, bad guest sum and hardware conflict. Do not change
   `ChipSet` snapshots, native reset routes or RTC emulation.
2. **Wire and build (moderate).** Extend `tools/emucat-runtime/abi3/{bridge.js,contract.mjs,package.mjs}`
   and `tools/emucat-runtime/build.mjs`, regenerate the checked-in schemas, and document the
   capability mode in `wire.md`. Cover exact legacy shapes, frame isolation, the first-instruction
   barrier (including failed native component power), and fail-closed admission in a compiled
   Chromium build before integrating. Do not bundle test instrumentation in an approved runtime.
3. **EmuCat plumbing and storage (moderate).** Extend `packages/contracts/src/browser-nvram.ts`
   and paired ABI 3 schemas/verification. Reuse `apps/api/src/browser-workbench/browser-nvram.ts`
   and the VM-owned routes. Retain the old semantic endpoint behavior; add a bounded explicit
   format selector/endpoint for the raw target, derived server-side from the verified launch.
   Re-read the current definition **and effective attachment** under the same VM lock at write
   time, before accepting retries or CAS. Store separate raw and semantic current rows/receipts
   using existing codec isolation. Do not rewrite applied migrations or legacy JSON. If measured
   envelopes or populated rollback do not fit, stop and review the scope before adding a
   forward-only migration.
4. **Workbench and revisions (moderate).** Extend `pcx86-abi3-adapter.ts`, `session.ts`,
   `nvram.ts`, `StorageTools.tsx`, `local-media.ts` and `apps/web/src/api.ts`. Keep the old
   semantic ledger and keys byte-compatible; use a distinct raw ledger and namespace with
   the existing A/B retry and verification mechanics and explicitly bounded combined usage.
   Render verified/absent/Initial/Reset, interrupted, corrupt, unavailable, legacy-only and
   divergent sources without presenting unsupported hardware as NVRAM-less. Configurator
   and owner detail display admission/evidence but do not modify graph construction. Restore
   Previous Hardware reuses the saved exact layout/definition only when its effective topology
   and launch are reauthorized. Keep the disks' current-only semantics.
5. **Compatibility adoption and recovery (moderate).** Make raw mode a deliberate choice on
   qualified v2 graphs; legacy mode stays accessible. If verified legacy is the only supported
   saved copy, present it explicitly. To adopt: start with this same-VM/graph legacy seed, apply
   the old field to fresh native CMOS, run a successful guest session, capture raw and explicitly
   save to the chosen raw destination(s). Never synthesize a complete raw record offline or
   replace/delete the source. If raw and legacy differ or Local/Server disagree, show them
   distinctly and require selection; do not treat a legacy hash as the hash of equivalent raw
   bytes, or promise the formats sync. If the legacy source changes during adoption, the captured
   bytes still describe the explicitly selected revision: keep the newer legacy revision and
   report divergence on review. Raw CAS always guards the actual target destination. A saved
   raw Reset is authoritative for that destination in raw mode and suppresses implicit legacy
   adoption; explicit selection never erases another source. A failed trial/confirmation/save,
   or an older runtime, causes no conversion and no unrequested save.
6. **Qualification and release candidate (significant evidence work).** Run the Windows matrix
   below against independently reproduced runtime bytes and paired EmuCat builds. Reuse the
   isolated ABI 3 protocol, authorization, exact release verification, current Server row
   backup/recovery, and explicit stopped UX. No production changes until owners approve the
   design, pilot evidence and delivery separately.

The essential work is one layout, a safe lifecycle, admission, independent verified storage,
coexistence and evidence. Later work includes revision-specific vendor exceptions, alternate
attachment keys, other BIOS/hardware, v1 raw, deliberate RTC offsets/alarms, or exporting and
transferring records. Do not start it as part of this proposal. Relative effort is **moderate
implementation, significant qualification and rollback testing**. The copying logic is small;
guest behavior, format negotiation and state transitions dominate.

## Validation plan

### Fixtures and initial matrix

Use owner-supplied, already managed private materials under [ADR 0071](../../decisions/0071-separate-technical-development-and-licensing.md):
normalized BIOS and option-ROM identities from the [B5g.5b.1 matrix](b5g5b1-nvram-compatibility.md#compatibility-matrix),
private IBM Diagnostics 2.00, COMPAQ SETUP 5.05, a bootable DOS fixture with an observable
`VER`, and disposable floppy/HDD working copies of exact geometry. Use a Windows workstation,
isolated Chromium/Edge profiles, loopback TLS and disposable MariaDB, with the
[B5c.1 private fixture preparation](../b5c/b5c1-web-to-local-handover.md#8-private-test-inputs)
and [B5g.5b.1 Windows recipe](b5g5b1-nvram-compatibility.md#windows-guest-recipe) as starting
points. Keep firmware, proprietary tools, diagnostic output containing customer data and media
outside Git, runtime archives and public artifacts. A project-authored diagnostic guest may
exercise only disposable emulated device I/O; no host direct-port access is needed.

| Lane               | Exact initial target or control                                                                                                                                            | Required observations                                                                                                                                                                                                  |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| IBM anchor         | Rev 3 IBM CGA, generated v2, US84, 640+384 KiB, two 1200 KiB drives, Type 2 `615/4/17/512`.                                                                                | IBM Diagnostics Setup from Initial; no manual dismissal of saved-state POST warnings; DOS `VER`; several retained bytes plus correct RAM, video and drive information. Run full Local/Server/Both/Reset/adoption here. |
| IBM option ROMs    | Same BIOS, reviewed IBM EGA then VGA; use stock topology, plus one mixed RAM/US101/mixed 1200/1440 KiB no-HDC graph for VGA, based on the already exercised source shapes. | Execute the real option ROM, verify display/mode and BIOS hardware reports, run Diagnostics and DOS, perform independent cold reopen. Only exact successful graphs can enroll.                                         |
| COMPAQ anchor      | Exact Rev F `1986-09-04-HI`, `deskpro386`, reviewed CGA, US84, two 1200 KiB drives, Type 5 `940/6/17/512`.                                                                 | Real SETUP 5.05 (not FASTART), both widths and vendor/unnamed test bytes; DOS and scratch disk round trip; covered checksum bytes unchanged by raw restore. Keep COMPAQ's high RAM out of the counted memory totals.   |
| Legacy controls    | Reviewed IBM and COMPAQ CGA construction v1, legacy generated v2 CGA and IBM option-ROM path, and one ABI 2 binding.                                                       | Old initialize/capture shapes, semantic Local and Server, v1 key and v2 record isolation, no forced conversion. ABI 2 has no NVRAM exchange.                                                                           |
| Isolation controls | Different BIOS, RAM, keyboard, video, HDD CHS and floppy topology as independent definition edits; same-digest detached HDD; 5150 or 6300; unreviewed EGA/VGA COMPAQ.      | No cross-definition or wrong-device restore. Detach leaves copies intact and cannot commit after an attachment race. Explicit prior revision restore can reach its own compatible data. No AT CMOS injected on non-AT. |

The source matrix also covers Rev 1/2 IBM; DeskPro E/J.4/K.2/N.1; LTE B.1/B.3; PRO386;
Portable III and PCjr. They are **not** release acceptance lanes for R1b. Expansion needs
exact-identity and guest evidence rather than a matrix of unexecuted claims. The existing
LTE 304/F1 and PRO386 boot limits are not resolved by this design.

### Test layers and evidence

| Layer                         | Tests required                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Evidence boundary                                                                                                                                                                                                                                                                 |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Device unit                   | Assert exact address coverage and final size; compare values read through `0x70/0x71` including `0xff` holes and aliases; write distinct bytes in both ranges, including unnamed/vendor addresses. Test excluded clock/century/alarm/control/IRQ/POST bytes, guard masks and extended drive cases, byte/canonical digest validation and pre-write atomic refusal. Use deterministic RTC fixtures; verify Initial does not apply a record.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Static source identifies code paths and bounds; passing unit behavior needs execution. Synthetic tests cannot establish firmware interpretation.                                                                                                                                  |
| Compiled bridge               | Instrument a test ROM with an earliest-possible read or an execution canary, compare at powered seed, immediately after restore, and at its first CMOS access. Test native power failure, wrong device/definition/BIOS/codec/length/digest, illegal shapes/oversize and unsupported mode; hit both legacy and raw paths. Observe stable pause/capture, unsuccessful capture with dirty media retained, unchanged pause/resume and both guest CPU reset and machine Reset.                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Compiled proof is needed for initialization order, code optimization, readiness and actual first read. Instrumentation is test-only.                                                                                                                                              |
| Firmware/guest                | First boot from Initial; use real Setup utility; reboot as requested; record byte deltas in multiple ordinary offsets and the expected Setup outcome. Write and reread at least two independently chosen safe offsets outside the existing semantic fields, including a vendor/unnamed offset and preferably one in each range. Choose offsets after a baseline trace and on scratch media only; update the firmware sum in the test guest if a controlled write changes its checked range. Include a separate deliberate bad-sum negative, without substituting a synthetic guest for actual Setup. Compare immediately before POST (test hook), after POST, and in DOS. Record legitimate firmware rewrites and do not call those bytes persistent through the guest unless observed. Check host-seeded RTC, alarms/control defaults, date/century, shutdown routing, memory/floppy/HDD/equipment and actual DOS boot, not just Workbench `Running`. | Private ROMs plus IBM Diagnostics, COMPAQ SETUP and DOS execution required for any guest or vendor claim. An unexplained byte loss, POST warning or manual F1 rescue is not a pass. If a candidate cannot show more than the legacy fields through cold reopen, keep it semantic. |
| Local/Server/Both             | Local persists across reload in the same profile and is absent from an independent profile. Server cold-restores in an independent profile with no Local fallback. Save Both matches canonical bytes; simulate partial failure, uncertain response and receipt replay. Check HTTP stale CAS/non-owner/feature-off, wrong scope, interrupted OPFS write and explicit recovery. Verify no rollback of a successful peer, no false clean state, no silent writes on load, no persistence before explicit save, and no effect on disk contents from Reset NVRAM.                                                                                                                                                                                                                                                                                                                                                                                           | Execute with browser OPFS and disposable MariaDB, not mocks alone. Inspect target/record revision and guest observations.                                                                                                                                                         |
| Revision, upgrade, regression | After each hardware edit, boot Initial only where appropriate; old copies survive. Restore exact old definition and current compatible disk; observe old CMOS but current disk contents. Test an attachment-only revision and apply/save race. Reopen an upgraded and downgraded app in the same profile and use the same schema; confirm old Local ledger/disk paths work, older runtime sees only supported format, raw rows survive re-upgrade and no reset resurrects legacy. Replay same-format runtime upgrade and reject a deliberately changed device layout. Exercise existing semantic digests, v1 and v2 guest cases, ABI 2 boot, floppy/HDD capture and mutation regressions.                                                                                                                                                                                                                                                              | Use real tests across paired versions, not just profile/ABI equality assertions. Distinguish tested release scopes from reported historical evidence.                                                                                                                             |

Extend the fork's `abi3/nvram.test.mjs`, `abi3/contract.test.mjs`, `abi3/browser.test.mjs` and
construction browser suite. On EmuCat extend `packages/contracts/test/browser-nvram.test.ts`,
`apps/web/test/workbench-media-session.test.tsx`, `apps/web/e2e/browser-local-media.browser.test.ts`,
and `apps/api/e2e/{browser-construction,generated-machine}.e2e.test.ts`, and the deploy verifier
tests. Use the existing Windows scripts and opt-in fixture paths; run
`node scripts/check-pcx86-abi3-contracts.mjs <PCjs-checkout> <full-PCjs-candidate-SHA>`
and check the matching runtime verifier. Keep the
[ABI 3 integration](../b4-r1/b42/implementation.md) trust boundaries.
Record exact commands, skips, matched fixture identities, failures and limitations in the
future candidate report. None of these proposed guest/regression runs occurred in R1a.

## Acceptance criteria

1. The released layout's 47 ordered bytes round-trip exactly at the pre-POST boundary;
   the compiled execution canary proves no earlier BIOS instruction. A wrong or unsafe seed
   produces an explicit refusal with no partial apply. RTC, diagnostic and shutdown state
   and all other excluded bytes retain native fresh-frame behavior. A later guest POST change
   is observable separately from the restore.
2. Every enrolled tuple cold-boots real Setup and DOS with correct media, display, keyboard
   and memory. In the two anchor guests, real Setup state and at least two independently
   changed non-legacy CMOS bytes are observed after an explicit save and cold reopen,
   including a byte normally unnamed or vendor-owned. Verify meaningful changes relative to
   Initial, not default bytes happening to match. Do not enroll a display/BIOS route that
   requires unexplained POST workarounds.
3. Local, independent-profile Server and Both produce verified, independently scoped
   revisions. Failure/retry, Reset/tombstones, conflicts and corruption preserve established
   behavior and never silently lose or overwrite a copy. Invalid guest sum or inconsistent
   hardware is not a successful capture.
4. Hardware edits, detached selections and stale sessions cannot consume or overwrite another
   image. Exact previous-revision restore works with that definition's compatible topology
   without reverting disk contents. The same raw record survives a demonstrated compatible
   runtime upgrade; incompatible format is explicitly refused.
5. Semantic IBM/COMPAQ with existing v1/v2 Local and Server data remain usable, with no
   migration on discovery or boot. Adoption has a real guest capture and explicit save.
   ABI 2, native Agent/archive behavior, firmware authorization, media validation and
   Workbench runtime isolation remain unchanged. Downgrade does not damage Local ledger or
   Server state.
6. Both repositories agree on closed schemas and the authenticated capability. Exact release
   artifact verification, separate scope replay, populated backup/rollback rehearsal and owner
   acceptance are recorded separately. A failed condition leaves the affected tuple on its
   current path; a record-size or topology-key blocker reopens the design.

## Release, qualification and deployment boundaries

Future authorized delivery: follow [ADR 0070](../../decisions/0070-browser-runtime-release-delivery.md)
and the [runtime release workflow](../development-and-runtime-delivery-workflow.md). Build the
fork from a clean exact commit in two independent Windows staging directories; compare archive
bytes and immutable archive/manifest/profile identities. Ship only runtime code and notices.
Publish the runtime independently, then pair the exact verified EmuCat pin/schema/verifier
on the application candidate. Keep old ABI 2 and ABI 3 pins and artifacts available for rollback.
Do not install an ad hoc bundle or route firmware through the runtime origin.

Replay the previously reviewed archive scopes from scratch on the candidate artifact (the
B5g.5b.1 reference was 44: 8 firmware, 8 bootstrap, 28 L3); confirm the current authorized
inventory rather than assuming that count at rollout. Qualify raw behavior for the exact
additional feature tuples and evidence in the matrix; static device presence, unchanged
profile hash or DOS display alone is not qualified NVRAM. Any private evidence/qualification
package must be target-bound and verified separately. R1a does not change the register.

No schema, Agent, archive, tooling or deployment changes are made here. For an authorized
R1b candidate, if existing bounds and the rollback rehearsal hold, schema 0041 should suffice.
Rehearse populated backup and restore, retaining the pinned pre-update app/runtime pair and
both stored formats; rollback may expose only legacy behavior until re-upgrade. Once approved,
the owner refreshes the installed verifier with `sudo bash deploy/bin/emucatctl install` from
the exact candidate source if it changed, then uses the existing managed `emucatctl update`
with exact commit and qualification package, with candidate digest allowlisting only as
required by the runtime origin. Use the [current candidate runbook](b5g5b1-nvram-compatibility.md#operator-boundary-and-acceptance-checklist)
as a pattern, not its old digests or package; write candidate-specific instructions before
delivery. For schema-compatible rollback use the retained pair via `emucatctl rollback-app`,
not a manual runtime swap or schema downgrade. Run affected type checks and both uncached
Docker verify targets on the exact future deployment candidate per the
[handbook publication gate](../../emucat-project-handbook.md#deployment-verification-before-publication).
MARS testing/promotion and any subsequent MOON rollout are separate owner operations.
