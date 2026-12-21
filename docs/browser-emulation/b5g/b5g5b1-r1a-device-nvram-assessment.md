# B5g.5b.1-R1a: Device-level NVRAM persistence assessment

## 1. Executive summary

**Feasible as a bounded pilot, not yet qualified.** The released PCjs code implements a 64-address
MC146818-style CMOS/RTC device on the AT and DeskPro chipset paths. It already has a synchronous
restore point after native hardware initialization and before CPU execution, and a stopped capture
point before disposal. Neither a whole-array copy nor a native snapshot is the right battery
image: the array mixes clock and control state, POST scratch, topology-derived values, and ordinary
RAM. A definition digest isolates different graphs, but does not by itself identify a compatible
device layout or even whether a disk declared by the graph is currently attached.

**Recommendation:** retain the existing semantic codec, and pilot a separate, device-owned
47-byte RAM format on reviewed ABI 3 generated v2 tuples. Preserve ordinary bytes, including
vendor and unnamed bytes, and guard against disagreement with the powered hardware. Keep RTC,
POST scratch and machine state out. Keep the BIOS checksum bytes as written, with read-only
checks for the initial reviewed tuples. Do not enroll a new BIOS simply because the array exists.
The [R1b proposal](b5g5b1-r1a-implementation-proposal.md) defines the go/no-go tests and scope.
This assessment neither approves an architecture nor adds a qualification.

### Baseline and evidence

| Item              | Verified identity                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| EmuCat            | `davidfriscia/emucat`, `develop` at `691ea0bdd88e24bac8843ea32cadb2138c378c0c` at inspection; last migration `0041_browser_vm_publication`.                                                                                                                                                                                                                                                                                                                                                                                          |
| PCjs              | `davidfriscia/pcjs`, source `f82ae534122c2be4c1d3dade1c226a439637cf80`; both the release tag and the remote default branch's HEAD resolved to this commit at inspection. No later default-branch source entered the analysis.                                                                                                                                                                                                                                                                                                        |
| Published runtime | [Release][release], `pcx86-emucat-abi3-b5g5b1`, ABI/adapter `3`, construction `[1, 2]`. Independently downloaded and verified with EmuCat's production `verifyBundle` and the [pinned metadata][pin]. Archive: 720,896 bytes, SHA-256 `2182cde80f6919abc89323859d464eaf1434968fdbb9ed3637e203c3627a83ca`; manifest SHA-256 `5e02b8308fb5cad335501af075be0e02dc506b8d2c90d4dce3ce1ceaa9127aed`; profile SHA-256 `84b4a14f13772417559701f3ffe4fdd3ec166b3d00d8d6df8eb610b65facb1d6`. The embedded manifest names the same PCjs commit. |

**Evidence labels:** "Source" means verified at the commits above; "Historical hardware" means
documented physical behavior, not an emulator claim; "prior evidence" is a reported run from an
earlier milestone; "inference" follows from source but was not run; "recommendation" is proposed;
"open" requires further evidence. The archive was verified but not executed or rebuilt here.
No guest, firmware or diagnostic fixture was run; no live inventory, deployment or qualification
ledger was touched. B5g.5b used the earlier `6fd4c0cb` pin and cites a later test-only `3a7376cf`
checkout; B5g.5b.1 added its own requalification at `f82ae534`. Neither report establishes raw
persistence.

The [repository instructions][instructions], [handbook][handbook], [browser index][browser],
[Workbench design][workbench], [roadmap][roadmap], [qualification register][qualification],
[ABI 3 integration][abi3], [construction definitions][construction] and [fork wire contract][wire]
set the boundaries. ADRs [0067][adr67], [0068][adr68], [0069][adr69], [0070][adr70], [0071][adr71],
[0073][adr73], [0076][adr76], [0077][adr77] and [0078][adr78] keep browser execution private and
separate from native agents, firmware separate from runtime delivery, saves explicit and stopped,
and launch qualification exact-runtime scoped. This proposal preserves those boundaries and
does not convert technical fixture use into a licensing assertion.

## 2. Current architecture

**Source.** There is one shipped codec, `pcx86-at-cmos-v1`, with two semantic interpretations:

| Board and normalized BIOS SHA-256                                                                                                   | Selective behavior                                                                                                                                              | Admission                                                                                                                                               |
| ----------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| IBM AT 5170 Rev 3 (1985-11-15), `872febf7d7034bfadf72ed1936e06600eca72456b9ded41d15b7a284de20337d`                                  | `value: 1` is Setup completed. Restore clears bit `0x40` of byte `0x33`, outside the BIOS sum. An unwritten byte is treated as `0xff`.                          | Exact reviewed v1 CGA digest (prefix `ccef5f43`); generated v2 with the reviewed CGA font, or precisely the advertised IBM EGA/VGA path.                |
| COMPAQ DeskPro 386 Rev F, exact reconstructed HI representation, `834ce0ae3865e1be69c81eaedf32e7d663b4927c29dcea38748659bf15da4d43` | Values `1`/`2` retain the 40/80-column field, byte `0x14` mask `0x30`. Restore merges that mask only and recomputes the BIOS sum. Capture refuses encoding `3`. | Exact reviewed v1 CGA digest (prefix `b9dab88e`); generated v2 with the reviewed CGA font. Reviewed non-CGA equipment does not carry the width setting. |

The CGA rule in [`nvramBios`][contract] and [`nvramHooks`][codec] requires the exact decoded font
and two firmware uses, as well as the chipset/BIOS match (and the exact definition for v1).
For IBM v2 EGA/VGA, `admitsIbmOptionRom` / `reviewedIbmVideo` also require a single display,
`ega` chipset monitor, exactly two ROM nodes and two firmware uses, matching BIOS and video
consumers, the display's option-ROM font route, and a matching ROM `notify.video` and decoded
digest. Normal graph, firmware and medium validation still applies. The manifest authenticates
`nvramCodec`, `generatedNvram: true` and `generatedNvramVideo` (up to one digest per EGA/VGA
model). `bridge.initialize` runs the codec predicate as well as construction validation, and
returns the per-machine codec. The [adapter][adapter] requires it to match the application
target and verifies the returned capture. An unsupported runtime/tuple does not get a record.
ABI 2 does not negotiate this capability.

The record is strict JSON `{codec, definitionDigest, biosSha256, value, sha256}`. The digest is
SHA-256 over UTF-8 `codec:definitionDigest:biosSha256:value`, not over CMOS. Target validation also
requires the stable VM storage UUID and definition version (v1 represented by absence; v2 by
`2`). `null` is Initial, not a byte image or an error. On capture the runtime separately checks
the sum of CMOS `0x10..0x2d` against high/low bytes `0x2e/0x2f` before returning a semantic value
or Initial. BIOS sum validity is neither payload authenticity nor evidence that a different
BIOS interprets a field identically.

| Operation          | Source behavior                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Discover and start | Workbench resolves Local and Server independently, verifying target and record. Divergent copies, a saved Reset versus a nonempty peer, or a known unavailable copy require review as applicable. Selecting Initial does not overwrite a stored copy. A retained in-memory capture can be reused by Stop/Start; reload requires an explicit save.                                                                                                                                                                                   |
| Local              | Application-origin, browser-profile OPFS under a deployment/account namespace. [`nvramKey`][opfs] is `nv-<vm>` for v1 and `nv2-<vm>-<definitionDigest>` for v2. Strict target checks also apply to v1 even though its key omits the digest. Web Locks and a separate localStorage ledger coordinate bounded A/B slot writes. Pending/committed manifests have a checksum, are reread, and can be verified or explicitly recovered.                                                                                                  |
| Server             | Feature-gated owner GET/PUT, same-origin checks, active launch target resolved server-side. [`BrowserNvramStore`][server] checks owner, target and digest; saves lock the VM row and recheck the active v2 graph digest. SQL keeps one current row per `(vm_id, definition_digest, codec)` and a bounded set of eight recent attempt receipts per key. Expected-revision CAS, attempt fingerprint/replay protection and receipt verification distinguish stale, ambiguous and confirmed saves. See [0033][sql33] and [0039][sql39]. |
| Save Both          | Explicit while stopped. Two independent commits with their own expected revision and attempt ID, not a cross-store transaction and not a disk save. A verified destination stays committed when the other fails; retry reconciles the uncertain destination. Divergent overwrite requires confirmation. No change to already identical copies is needed.                                                                                                                                                                            |
| Reset NVRAM        | Workbench confirmation sets only the stopped working copy to Initial. Saving commits a destination-specific `null` revision; absence of a row and saved Initial are different. This is separate from the machine Reset command.                                                                                                                                                                                                                                                                                                     |
| Hardware revisions | v2 edits seal a new definition when the graph changes; an exact prior graph can be selected by explicit restore and reuse its own compatible record. Stale sessions cannot save to a changed active definition. The stable VM and compatible _current_ disk remain; there is no disk rollback.                                                                                                                                                                                                                                      |

See [`session.ts`][session], [`nvram.ts`][sources], [`StorageTools.tsx`][storage-ui],
[`browser-workbench.ts`][routes] and [`hardware-revisions.ts`][revisions]. The inspected tests
include [contract admission and digest vectors][contract-test], [Workbench partial save and
reset][session-test], [v1 private browser persistence][v1-e2e], [v2 generated guest and source
selection][v2-e2e], fork [codec][codec-test] and [compiled browser][bridge-test] tests. Current
behavior and actual tests delimit what can be claimed, even when a family has more presets.

**Documented rationale.** The [original boot assessment](../pcjs-boot-and-nvram-persistence-assessment.md)
already preferred a battery-only view to a snapshot, but called for measured guest deltas first.
[B5c.1](../b5c/b5c1-non-volatile-state-persistence-completion-report.md) and
[B5g.4a](b5g4a-nvram-report.md) selected two guest-demonstrated fields to avoid restoring stale
hardware, POST/RTC state or undocumented BIOS assumptions. [B5g.5a](b5g5a-nvram-compatibility.md)
identified the shared CGA font as a conservative evidence gate: the font does not encode either
field, but the COMPAQ width _does_ depend on CGA equipment semantics. [B5g.5b](b5g5b-hardware-expansion.md)
provided hardware and DOS observations, not storage evidence. [B5g.5b.1](b5g5b1-nvram-compatibility.md)
then separated the IBM marker from the font, for two authenticated alternative ROM routes only.
Technical constraints are the bounded trusted bridge, safe lifecycle, exact topology and guest
interpretation; the two-field scope, CGA font identity and two-firmware rule were conservative
admission choices, not limits on addressable RAM. Option ROMs can execute during POST; their
effects still need qualification even if a new payload does not parse their configuration fields.

## 3. PCjs device implementation

**Source.** `machines/pcx86/modules/v2/chipset.js` implements the device in `ChipSet`, not in a
standalone RTC component. The [model map][models] distinguishes `5170` and `deskpro386` from
`5150`, `5160`, `4860`, `att6300`, `compaq`, `mpc1600` and `z150`. AT revision constants also
exist in the source; selecting a firmware representation is not a switch to a different
CMOS buffer. `initBus()` registers [AT port handlers][ports] for models `>= MODEL_5170`.
`reset(true)` allocates `abCMOSData = new Array(ChipSet.CMOS.ADDR.TOTAL)` only on that path.
IBM AT, DeskPro, LTE using `deskpro386`, and PRO386 using `5170` all get a sparse **64-entry
JavaScript array**, not a typed byte buffer. Pre-AT models and the separate PCjr path have no
such array or AT CMOS port handlers. The DeskPro-specific hardware additions do not select a
different CMOS bank; its high RAM controller is not battery memory.

[`ChipSet.CMOS`][map] defines `0x70` (address latch and NMI control at bit 7) and `0x71` (data).
`outCMOSAddr` updates NMI enable; `inCMOSData` and `outCMOSData` mask the index with `0x3f`.
Bit 6 therefore aliases, rather than addressing an upper bank. No second bank, `0x72/0x73` CMOS
interface, or alternate RTC/NVRAM device surfaced in the pinned PCx86 device/constructor paths
inspected. Extended drive types and the second extended-memory fields are still within the
same bank. Other architecture engines and historical expansion cards are outside this conclusion.
The [port methods][data-ports] special-case `0x00..0x0d`; every `0x0e..0x3f` is directly
guest-readable and writable, including unspecified/reserved offsets, BIOS checksum storage,
and the century byte. An unwritten array entry can be `undefined`; the [bus][bus] makes that
read as `0xff`. It is not necessarily stored as `0xff`, and coercing an array hole to zero
would change guest-visible state. Guest port writes to RAM do **not** recompute a checksum.

**Historical hardware.** The [Motorola MC146818A data sheet][motorola] describes 50 general-purpose
RAM bytes, 10 time/calendar/alarm bytes and four control/status registers. Its C and D are read-only,
and UIP is not general storage. PCjs approximates the part with a shared array, time conversions,
computed UIP, timers and IRQ bookkeeping; `setRTCByte` converts time/alarm representation, but
returns other writes unchanged, without enforcing silicon read-only rules for C/D. That is a
reason to avoid serializing its register image, not to infer the behavior of another RTC.

## 4. CMOS and RTC lifecycle

```mermaid
flowchart TD
    A["initialize: bridge verifies record eligibility; registry prepares graph and firmware"]
    B["ChipSet constructor -> reset(true): allocate; initRTCTime; initCMOSData"]
    C["Suspended Computer -> initBus: map ports/ROM; HDC reset seeds drive type; FDC binds bays"]
    D["Ready, CPU autostart disabled; Start -> engine-hooks operate"]
    E["Computer.powerOn(RESUME_NONE): ChipSet.powerUp/reset; RAM.reset re-adds sizes; CPU powers last"]
    F["beforeStart: chipset initialized and CPU stopped; apply validated NVRAM"]
    G["CPU.startCPU -> reset vector -> BIOS POST -> guest Setup and port writes"]
    H["Stop -> pause -> stable capture before dispose"]
    I["powerOff(false, true) -> destroy machine; only explicit application save is durable"]
    A --> B --> C --> D --> E --> F --> G --> H --> I
```

| Phase / writer                             | Verified source behavior and implications                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Construction and bus init                  | The [`ChipSet` constructor][chip-init] calls `reset(true)`; `initBus` registers the ports. [`initializeConstruction`][registry] registers the chipset before RAM, disables `autoStart` in the CPU constructor and `autoPower` in the suspended `Computer`, maps authorized ROM bytes and waits for readiness. [`HDC.initBus`][hdc-init] calls `reset`, which runs `initController(..., true)` and `initDrive` to seed HDD type even before cold power-on. [`FDC.initController`][fdc] takes drive count/capacity from chipset and configured overrides; it does not write the CMOS floppy byte.                                                                                                                                                                                                                                                           |
| Cold power-on                              | [`Computer.powerOn` / `donePowerOn`][power] powers non-CPU components first. `ChipSet.powerUp` calls `reset()` with no saved state; only the constructor's `reset(true)` allocates a new array. [`initCMOSData`][defaults] zeros `0x15..0x18`, fills **undefined** `0x0e..0x2d` entries with zero (not every byte on every reset), unconditionally reseeds equipment `0x14` and floppy types `0x10`, then calls `updateCMOSChecksum`. Equipment is derived from DIP-style monitor/FPU/floppy settings. [`RAMx86.reset`][ram] adds mapped conventional/extended memory (`addCMOSMemory`) and recomputes the sum; `ramCPQ` is excluded. Its optional BIOS-memory-test shortcut writes the BDA warm flag, not CMOS. Plain HDC `powerUp` initializes the controller without the hard-reset argument; chipset reset does not clear an already seeded HDD type. |
| HDD configuration / reset                  | [`HDC.initDrive`][hdc] validates the native drive type from the controller table and sets CMOS on a full-machine initialization/reset. [`setCMOSDriveType`][writers] merges the drive nibble at `0x12`; types above 15 get nibble `15` plus `0x19/0x1a`. `setCMOSByte` updates the sum. The helper does not clear an old extended byte when a non-extended type is set. The HDC's native table, not a saved byte, determines CHS. The bridge checks the effective drive selection and initial encodings.                                                                                                                                                                                                                                                                                                                                                  |
| RTC                                        | [`initRTCTime`][rtc] takes host local date/time (or native `dateRTC` if given; the ABI 3 registry does not pass it). It sets time/calendar, zero alarms, century `0x32`, A=`0x26`, B=24-hour BCD, C=0, D=valid RAM, and resets cycle scheduling. `updateAllTimers` calls `updateRTCTime`; RTC reads can also advance time for UIP calculation. Time is binary/24-hour internally; port reads/writes convert. `SET` inhibits clock updates, RS and PIE affect timing/IRQ, and a guest C read clears event flags and associated IRQ handling. The code increments the two-digit year modulo 100 without advancing the separate century byte in that path.                                                                                                                                                                                                   |
| POST, diagnostics, Setup and normal writes | The CPU executes the actual mapped BIOS, whose POST and Setup decide what to read, overwrite, report or accept. The emulator has no BIOS-independent Setup parser. `0x0e/0x0f` are named diagnostic/shutdown bytes; PCjs zero-fills them only when undefined and accepts raw guest writes. No separate chipset POST/shutdown-byte writer was found. Guest code may use them, update checksum bytes or copy memory totals to `0x30/0x31`; no native mirroring writer for that second pair was found. Firmware-specific writes before/after DOS remain a guest observation, not guaranteed by the hook.                                                                                                                                                                                                                                                     |

**Correct insertion point (source):** `registry.js` calls `operate('start', beforeStart)` with the
NVRAM hook. [`engine-hooks.js`][engine] invokes `Computer.powerOn(RESUME_NONE)`, checks power and
that the CPU is not running, calls the hook synchronously, then calls `cpu.startCPU()`. The
constructor disables autostart and power is complete before this hook. Thus the existing path can
apply bytes before the first BIOS instruction and after initializer writes. Restore during
construction or after `cpu.startCPU()` is wrong. The raw pilot should additionally verify device
readiness and protected topology _inside_ the pre-start path: the existing registry's checks
for failed component initialization and powered RAM run after `operate('start')`, and `Computer`
can report a component exception without refusing to power every other component. First-instruction
and first-read canaries are still needed in a compiled build.

```mermaid
flowchart TD
    A["Guest executing"]
    B["8042 reset pulse/output -> CPU.resetRegs; BIOS chooses warm/shutdown path"]
    C["ABI3 machine Reset -> Computer.reset; ChipSet.reset without allocation; RAM/HDC reseed"]
    D["New frame -> ChipSet.reset(true); fresh cold power-on; optional pre-POST restore"]
    E["Native website snapshot -> Computer.powerOn(resume) -> ChipSet.restore + CPU.restore"]
    F["Workbench Reset NVRAM -> stopped Initial -> optional destination save"]
    A --> B --> A
    A --> C --> A
    A -->|"Stop/dispose then Start"| D --> A
    E --> A
    F --> D
```

- **Warm guest reset:** [`ChipSet` 8042 handlers][reset8042] can call `cpu.resetRegs()` without
  resetting the chipset. The same array and RTC can reach POST; the firmware may use a warm
  BDA flag or shutdown byte and then write others. Ctrl+Alt+Del is guest input, not a guarantee
  that every BIOS takes the same path.
- **Machine Reset (same instance):** [`Computer.reset()`][machine-reset] resets the bus and
  components in registration order. The bridge also resets the COMPAQ memory-controller mapping
  when present, then restarts or stays paused according to CPU state. `ChipSet.reset()` resets
  the RTC, address/NMI and hardware defaults (and recomputes the standard sum); it does not
  replace the array or replay the selected NVRAM record. For example, a width in the reseeded
  equipment byte can be lost while other in-RAM bytes survive. This is different from a fresh
  cold boot. Do not promise that arbitrary guest bytes or a saved BIOS sum survive this reset
  unchanged. The proposal does not change semantics of this command.
- **Power-off versus disposal:** `ChipSet.powerDown(false, ...)` does not save or erase the
  running array; native same-instance repower (`fRepower`) can skip reset/restore. Normal
  native cold-style power-on without a snapshot still reseeds on the same instance. Workbench
  Stop pauses, captures only on a stable boundary, then the [registry][dispose] powers off with
  `fSave=false`, destroys components and discards the frame. A later Start creates a new array
  and can replay the parent working copy or an explicitly chosen saved source. Close/dispose
  alone is not a save.

## 5. Existing state serialization

**Source.** [`ChipSet.save`][chip-snapshot] flushes DMA and returns numeric `State` slots for DIP
switches, DMA, PIC, PIT, PPI/NMI and (AT) 8042 state. Slot 6 is
`[spare7, abDMAPageSpare, bCMOSAddr, abCMOSData, nRTCCyclesLastUpdate, nRTCCyclesNextUpdate]`.
[`ChipSet.restore`][chip-restore] assigns the saved array and restores unrelated state, then
calls `initRTCTime()` **without** the configured date; this refreshes time, alarms, century,
control/status and RTC timing variables. [`CPUx86.save/restore`][cpu-snapshot] includes CPU state
and bus memory; restore calls `syncRTCTime` to reconcile the BDA timer after restoring memory.
Other components have their own payloads, such as `RAMx86.save` for its COMPAQ controller and
controller/disk state in [`HDC`][hdc-state]. [`Computer.powerOff`][machine-snapshot] aggregates by
component ID into a versioned machine JSON with timestamp and other metadata. Native `State`
supports serialized JSON and localStorage keys based on component identity/version; `Computer`
also has a native server-state path. `powerOn(resume)` parses this, restores devices, then powers
the CPU last. This is not the isolated application's ABI 3 persistence path.

| Layer                        | What belongs there                                                                                                                                                                                         |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Device-level NVRAM           | Guest-visible battery RAM only, exact powered topology, fresh CPU and POST. Reuse the native storage/access semantics and lifecycle hooks, not `State` slots or `ChipSet.save()` and its DMA side effects. |
| RTC persistence              | If ever approved, a clock/offset/elapsed-time policy and perhaps independently justified alarm/mode settings. Not a sampled frozen register dump. Native snapshot restore already reinitializes the RTC.   |
| Full chipset/device snapshot | Private PCjs device representation with operational state and internal counters; unsuitable as a portable record or a source for bulk restore.                                                             |
| Full machine snapshot        | Registers, instruction pointer, RAM, device/controller state and potential disk changes; resumes execution, not a cold boot. Not an alternative to battery memory.                                         |

## 6. Persistent memory boundaries

The historical baseline is the [MC146818A data sheet][motorola] and
[IBM 5170 Technical Reference][ibm-tech], not a claim that clones use IBM's firmware map.
The proposed boundary is owned by a **device layout**, with compatibility guards for the
specific native topology and reviewed firmware. The silicon RAM versus register boundary alone
cannot classify POST scratch or the board-maintained century byte.

| Category                                             | Historical hardware                                                                                                                                                                                                                      | Released PCjs                                                                                                                                                                                                               | Proposed cold boot and risk                                                                                                                                                                                                                                                  |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Ordinary battery RAM / BIOS configuration            | Retains bytes with battery power; firmware assigns meaning. IBM configuration records equipment, floppy/HDD types and memory.                                                                                                            | RAM-like `0x0e..0x3f`, but reset/initialization and guest firmware also write it.                                                                                                                                           | Capture `0x10..0x31`, `0x33..0x3f` verbatim as guest-visible bytes, then guard topology before capture/restore. No byte-driven device reconfiguration; reject inconsistent data rather than silently masking or fixing it.                                                   |
| Reserved and vendor RAM                              | Reserved for one BIOS does not mean unwritable or unallocated on the chip; clones can use it.                                                                                                                                            | All these addresses are read/write, regardless of `ChipSet.CMOS.ADDR` names. Sparse holes read `0xff`.                                                                                                                      | Preserve unnamed offsets in both ranges, not just known IBM fields. Reject malformed native values; encode holes as `0xff`. A vendor using an excluded address or more than 64 locations needs explicit review, not a BIOS field whitelist or an invented bank.              |
| Clock/calendar (`0x00,02,04,06..09`, century `0x32`) | Oscillator and battery keep time without host CPU; IBM stores century as a RAM byte outside the ten RTC fields.                                                                                                                          | Host-seeded, CPU-cycle updates; `0x32` directly writable but overwritten at init.                                                                                                                                           | Exclude; preserve host-backed initialization, avoid stale calendar or century. Vendor use of `0x32` other than century is unverified and would block that scope under this layout.                                                                                           |
| Alarm (`0x01,03,05`)                                 | Programmable data is distinct from an alarm-fired flag; can be retained with RTC power.                                                                                                                                                  | Reset to zero; comparators in `updateRTCTime`.                                                                                                                                                                              | Exclude initially; alarm data and scheduling would require independent guest evidence and RTC semantics.                                                                                                                                                                     |
| RTC controls A/B (`0x0a/0x0b`) and oscillator        | Divider/rate and data format can be meaningful configurations. RESET clears B interrupt enables and SQWE on the physical part; it does not imply erasing all programmable settings. UIP is volatile, and SET controls update inhibition. | Defaults are reinstalled by `initRTCTime`; RS and PIE affect cycle timing, SET gates updates, DM/24-hour select conversions. Constants are not proof that all silicon features (divider modes, SQW or DST) are implemented. | Exclude all now. If a target needs retention, evaluate DM/24-hour or rate as explicit masked configuration with timer reinitialization; do not carry UIP, a held divider or SET, pending interrupts, or arbitrary C/D. No RTC control retention is assumed for Setup.        |
| RTC status C/D (`0x0c/0x0d`), IRQ and latches        | C flags are clear-on-read/reset; D indicates valid power/RAM. IRQ state is not RAM.                                                                                                                                                      | C clear-on-guest-read, D initialized valid; approximate write behavior. Address/NMI latch, PIC/DMA, update phase and remaining cycles are separate state.                                                                   | Reinitialize; never replay instantaneous status, NMI/IRQ, timers, oscillator phase or controller state.                                                                                                                                                                      |
| Diagnostic (`0x0e`)                                  | IBM POST uses battery/config/checksum and test-result indications in writable RAM. Some may be sticky by firmware design.                                                                                                                | No dedicated runtime interpretation; undefined becomes zero and guest writes may survive a same-instance reset.                                                                                                             | Exclude from a **fresh-frame** restore, not claim it is physically volatile. Check for any utility or firmware that relies on sticky bits; do not zero live guest RAM at capture.                                                                                            |
| Shutdown (`0x0f`)                                    | IBM POST uses this to select reset/return behavior; not a user configuration despite being in battery RAM.                                                                                                                               | Ordinary writable byte; no hardware clear on every soft reset. 8042 CPU reset leaves it available to firmware.                                                                                                              | Exclude; fresh POST must not resume a stale shutdown path. Same-instance CPU reset must remain unchanged.                                                                                                                                                                    |
| Checksum (`0x2e/0x2f`)                               | BIOS convention in RAM, not MC146818 integrity machinery. Coverage can differ by BIOS.                                                                                                                                                   | Initialization and native topology writers sum `0x10..0x2d`; raw port writes bypass it.                                                                                                                                     | Preserve original bytes. For the pilot's reviewed IBM and COMPAQ scopes, validate the sum at capture and restore without changing it. Unexpected rules or bad checksums get a surfaced refusal; widening needs evidence, not a global generic sum check or automatic repair. |

## 7. Hardware applicability matrix

"RAM implemented" means guest-writable RAM in a PCjs instance, **not** durable storage across
frames. A **candidate** has a suitable device path and requires qualification even if fully
admitted to run. The matrix covers the [pinned-source catalog census](b5g5a-differential-hardware-catalog.md)
and the [B5g.5b catalog additions](b5g5b-hardware-expansion.md); it is not a live installed catalog.

| Family / firmware / display                                                      | Effective emulated device / RAM implemented                                                                                                         | Device-level disposition and evidence limits                                                                                                                                                                                                                                                                                                                                                                                     |
| -------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| IBM AT 5170 Rev 1 (1984-01-10), CGA/EGA/VGA                                      | `5170`, 64 locations, 50 directly writable RAM addresses after RTC registers.                                                                       | **Candidate, unqualified.** Source EGA roots include Rev 1, 640 KiB and 640+384 KiB. CGA and VGA are separate compatibility cells, not implied by EGA. No semantic enrollment.                                                                                                                                                                                                                                                   |
| IBM AT 5170 Rev 2 (1985-06-10), CGA/EGA/VGA                                      | Same device if bound to `5170`; distinct firmware.                                                                                                  | **Candidate / launch applicability unresolved** for individual tuples. Archived representation is documented; no reviewed Rev 2 path follows from it. Its disk support differs from Rev 1.                                                                                                                                                                                                                                       |
| IBM AT 5170 Rev 3 (1985-11-15), CGA/EGA/VGA                                      | Same device. Source CGA, EGA, VGA and MDA routes exist; monitor and option-ROM firmware are different graph inputs.                                 | **Initial candidate.** Legacy semantic CGA v1/v2 and exact generated IBM EGA/VGA are prior evidence only. Include 640+384 KiB and a mixed RAM graph, US84 and US101, Type 2/empty topology, matched and mixed floppies. Source also includes 640 KiB and larger EGA/VGA roots. Other combinations (including ISO102 where allowed, extra storage, MDA and other ROMs) need exact qualification; no Cartesian product is claimed. |
| DeskPro 386 Rev E, CGA/EGA/VGA                                                   | `deskpro386`, same 64-location device plus distinct COMPAQ memory/8042 behavior.                                                                    | **Candidate, unqualified.** Prior DOS and Gallery for IBM EGA only here; CGA/VGA and vendor option-ROM paths are separate.                                                                                                                                                                                                                                                                                                       |
| DeskPro 386 Rev F, CGA/EGA/VGA                                                   | Same DeskPro path.                                                                                                                                  | **Initial candidate for reviewed CGA** with both widths and the exact HI representation. EGA/VGA may have valid RAM but have no CGA-width semantics; require separate guest evidence and no width exception. BIOS or font substitutions are not equivalent by name.                                                                                                                                                              |
| DeskPro 386 Revs J.4, K.2, N.1, CGA/EGA/VGA                                      | Same when constructed as `deskpro386`.                                                                                                              | **Candidates, unqualified.** B5g.5b evidence is for exact VGA routes (and different graphics proof for K.2 and N.1), not Setup. CGA/EGA and COMPAQ option ROMs are additional cells. Alternate RAM, US84/US101/ISO102, HDD types, and floppy sizes in source are independent topology choices.                                                                                                                                   |
| COMPAQ LTE/286 B.1 and B.3, CGA                                                  | `deskpro386` reused on a 24-bit 286 graph, not a laptop-specific RTC; 64 locations.                                                                 | **Unresolved for persistence.** Both reportedly booted DOS only after F1 at 304 keyboard/system-unit diagnostic. Require a clean or explicitly accepted diagnostic boundary and layout/Setup evidence; do not claim new device support or mask the error.                                                                                                                                                                        |
| Progressive PRO386, EGA                                                          | Source `5170`, 64 locations on an 80386 graph with AT HDC.                                                                                          | **Unresolved for persistence.** Compiler/runtime admission and a buffer are not enough: prior run did not reach DOS. No selectable released recipe in the cited expansion.                                                                                                                                                                                                                                                       |
| Other AT-class, including COMPAQ Portable III                                    | Portable III has ROM evidence, not an exact verified board/RTC/boot graph. A generic CPU class or "AT-compatible" label does not identify a device. | **Unresolved.** Determine exact model, bank/layout and guest execution first; **additional device implementation** only if a real, distinct device is missing, never by default.                                                                                                                                                                                                                                                 |
| IBM PC 5150 / XT 5160; Columbia MPC 1600; Zenith Z-150; original COMPAQ Portable | Pre-AT switch/PPI and timer paths; no AT CMOS at these ports.                                                                                       | **Not applicable** for these emulated definitions. A historical add-on RTC would require a separately identified and implemented device.                                                                                                                                                                                                                                                                                         |
| AT&T 6300 / Olivetti M24                                                         | Shared `att6300` model, pre-AT port branch; no emulated battery clock/RAM located here. Physical M24/6300 clock documentation is a separate matter. | **Not applicable** to this codec; **additional device implementation** required to support the physical machine's distinct battery clock, after identifying its exact hardware. Do not attach AT CMOS.                                                                                                                                                                                                                           |
| IBM PCjr 4860                                                                    | Separate `MODEL_4860` port path, no AT CMOS; historical XML uses US62 and an old ROM reference.                                                     | **Not applicable** to this device; source execution route itself is unresolved for the published profile (`chipset.4860`/US62 absent), independent of NVRAM.                                                                                                                                                                                                                                                                     |

Source exhibits: [IBM revision inventory][ibm-bios], [IBM Rev 1 EGA][ibm-ega],
[Rev 3 CGA][ibm-cga] and [Rev 3 VGA][ibm-vga] graphs; [DeskPro ROM metadata][cpq-rom],
[DeskPro CGA][cpq-cga] and [DeskPro XML variants][cpq-tree]; [LTE ROM metadata][lte-rom]
and [LTE graph][lte-graph]; [PRO386 graph][pro-graph]; [6300 graph][att-graph],
[M24 source metadata][m24] and [6300 historical service manual][att-manual]; [PCjr graph][jr-graph].
The [prior B5g.5b.1 matrix](b5g5b1-nvram-compatibility.md#compatibility-matrix) lists full
normalized hashes for unenrolled COMPAQ firmware. Authenticating those bytes and qualifying
each route are distinct operations. No archived firmware bytes are included here.

## 8. Architectural alternatives

| Dimension                         | A. Existing semantic                                                                             | B. Device raw RAM alone                                                                                                                            | C. Device RAM plus narrow compatibility rules                                                                                                      |
| --------------------------------- | ------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Historical fidelity and coverage  | Two behaviors only; preserves native startup.                                                    | High within the chosen aperture even for unnamed bytes; not RTC fidelity. An unchecked raw overlay can contradict real emulated hardware.          | Same byte fidelity on admitted tuples, rejects topology conflicts without rewriting guest RAM.                                                     |
| Generalizability / future devices | Each field depends on BIOS/utility research and a codec interpretation.                          | One layout works for matching device implementations; other clocks/devices still need explicit models.                                             | Reuse layout codec and stores. Qualify firmware routes; add exceptional rules only with observed need.                                             |
| Runtime and app complexity        | No change, lowest delivery cost. Continuing expansion makes both predicates and tests grow.      | Small copy at pre-start/capture but new codec, wire and validation on both sides. Minimal code does not resolve compatibility.                     | Moderate: same bounded codec plus topology, opt-in and legacy/rollback handling. No generic snapshot subsystem.                                    |
| Integrity and reconfiguration     | Typed field and checksum; merges safe bits onto the native seed. Exact graph isolates revisions. | Digest and exact graph validate transport/scope, not powered topology or BIOS checksum. Same-definition detach and runtime changes remain hazards. | Versioned layout, verified graph/authorized media and native seed check. Retain the BIOS sum for reviewed targets. No transfer or implicit repair. |
| Backward compatibility            | Existing behavior and readers unchanged.                                                         | Raw cannot be reconstructed from semantic records; replacing them would lose existing meaning.                                                     | Keep old readers/records, optional real-session adoption via explicit save into a separate format.                                                 |
| Maintenance and tests             | Cheap per supported field, costly to extend; tests can assert individual semantics.              | Easy to test byte round trip, difficult to bound POST impact without policy.                                                                       | Shared byte, integrity and lifecycle vectors; keep a smaller set of real guest topology/Setup tests, plus any proven guard exceptions.             |

Native snapshots do not improve these options. Native array access and the bridge hook are the
reusable parts. A clean deterministic seed is the right Initial control, but it does not preserve
guest settings. **Choose C for a pilot and keep A as baseline/fallback,** not unrestricted B.

## 9. Recommended architecture, isolation and format

**Recommendation.** Define one narrow AT CMOS RAM layout (`pcx86-at-cmos-ram-v1`), with codec ID
encoding the layout version and `deviceModel` distinguishing `5170` and `deskpro386`. An approved
tuple and effective selection must opt in via a pinned runtime manifest, application authorization
and per-machine bridge agreement. Restore only after power initialization, compare protected bytes
to the native seed, then copy exactly the 47 selected bytes. Capture uses the same checks from
paused stable state against the original native seed, not guest-updated topology fields; qualify
which firmware-owned mirrors are safe rather than assuming every board uses IBM's map.

Start with equality for `0x10`, `0x12`, `0x15..0x18`, active HDD extension bytes and the
topology-owned portions of `0x14`. For the reviewed DeskPro Rev F CGA case only, allow the known
width mask `0x30` without permitting a different adapter or changing drive/FPU bits. Guard the
rest of `0x14` against the powered seed until guest evidence justifies a narrower condition.
Do not treat `0x30/0x31` as native-authoritative: they may mirror firmware-calculated memory
or be assigned differently. Verify them in guest traces. Capture incompatibility as a recoverable
refusal when possible, not as Initial; preserve disk and already saved bytes. Wrong or invalid
input must never silently become a clean boot. Checksum failure is not an invitation to fix bytes:
current PCjs recomputes the IBM-style sum during initialization; selective COMPAQ replay
recomputes because it **changes** a covered value. Raw only verifies and preserves the sum;
any future translation or repair needs an explicitly reviewed firmware rule and owner action.

| Change                                                                                     | Isolation rule                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Restart, metadata edits, disk contents change                                              | Same VM and canonical graph plus compatible device and effective topology can use its own record. Media contents/revisions are not hardware identity; accepting the same geometry does not rewind contents.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| BIOS, RAM, adapter or option ROM, keyboard, controller/HDD geometry, floppy capacity/count | These are in the canonical v1/v2 construction inputs (v2 includes sealed recipe/graph and authorized normalized firmware metadata). A change in the resulting definition digest starts a different storage scope, never an automatic copy.                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Disk attach/detach without graph change                                                    | `applyHardwareRevision` can append a different `disk_attached` for the **same** digest; `resolveGeneratedLaunch` derives the selected disk separately. The bridge seeds HDD type from the actual selection. For the pilot, admit one effective topology per graph: declared primary drive attached at its exact geometry, or a graph with no HDC and no HDD. Defer empty/detached declared controllers; expose unavailability without erasing the attached revision's copy. If both attachment modes must later be persistent, extend the scope with an explicit effective topology discriminator and recheck it under the Server lock. Do not pretend codec or graph digest encodes this variation. |
| Explicit Restore Previous Hardware                                                         | Reauthorize exact definition, firmware, runtime and current disk. Use its prior compatible image if present; a different definition, attachment or unsupported device gets no implicit restore. Same old digest can be reached by a new revision number, so key by definition (with layout/effective guards), not append sequence. Keep one current record per supported definition/format/destination, not history of every save.                                                                                                                                                                                                                                                                   |
| Runtime / device upgrade                                                                   | Pin and qualify a new release. Identical bytes and length are insufficient: keep the layout ID only if aperture, normalization, cold seed and restore semantics remain compatible. Otherwise use a distinct format and report the old one as unavailable to that runtime; do not auto-translate. Do not key by archive hash alone, which would strand every compatible upgrade.                                                                                                                                                                                                                                                                                                                      |

See [`canonicalPcx86Construction`][v1-digest], [`canonicalGeneratedConstruction`][v2-digest],
[`resolveGeneratedLaunch`][launch-storage] and [ADR 0077][adr77].

The proposed app/device record has `codec`, `deviceModel`, `definitionVersion`, `definitionDigest`,
`biosSha256`, `byteLength`, `payloadHex`, `sha256`. No VM/account identifier goes to the isolated
engine; the authorized application target includes VM UUID and validates the whole record.
The payload is binary in meaning, encoded in its one lowercase hex form for the small JSON/SQL
envelope (47 bytes, 94 digits). The application/bridge SHA-256 covers identity and encoded
bytes canonically, independent of the BIOS's in-payload sum. No timestamps, session identifiers,
runtime commit or optional metadata are required in v1. A measured example and bounds are in
the [proposal](b5g5b1-r1a-implementation-proposal.md#record-and-negotiation).

## 10. Backward compatibility

- **ABI 3 construction v1:** retain both exact IBM/COMPAQ semantic paths, records, wire shape and
  original OPFS key. Do not rebind v1 VMs or offer raw in R1b. **ABI 2** stays disk-only and unchanged.
- **ABI 3 construction v2:** retain semantic admission and old copies. On a qualified v2 binding,
  explicitly choose the verified same-definition legacy source to adopt. Run a fresh guest
  with that legacy field on the native seed, complete Setup/boot validation, and capture the
  actual RAM. Save to the separate raw scope only on the owner's explicit action, with independent
  CAS and receipts. A failed session, bad capture, or declined save changes neither format.
  Avoid offline synthesis: two allowed values cannot reconstruct unknown RAM.
- **Local and Server:** discover each format/destination deliberately. A known-invalid or unknown
  format is not absence. Do not let a raw reset marker be bypassed by legacy fall-through; user
  review must distinguish Initial, a saved Reset, absent, retained legacy, unavailable and
  divergent copies. No read-time migration, automatic overwrite, cross-definition transfer or
  migration of existing hardware revisions. Keep legacy rows/paths untouched for older readers.
  An older runtime/app cannot consume raw-only changes; rollback retains those copies for
  re-upgrade and presents the older semantic behavior, not a conversion.
- **OPFS rollback trap:** the current ledger uses a closed key-pattern schema. Placing additional
  raw key shapes in that ledger could break unrelated legacy Local reads on rollback. Use a
  separate versioned raw namespace and ledger with bounded keys, while reusing the lock/A-B
  machinery. Server keys already include the codec; keep the old endpoint's response and saved
  rows disjoint. Review backup/restore for coexistence and test an older app reopening the
  same profile and DB.

## 11. Impact assessment

These are estimated **future** impacts, not implementation work in this change.

| PCjs component                            | Impact      | Why                                                                                                                                        |
| ----------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Core `ChipSet`                            | Minor       | Add narrowly bounded layout access/validation or put it beside the codec. Do not alter ports, RTC emulation or the historical size.        |
| Native device/machine snapshots           | No change   | Do not use or change `ChipSet.save/restore`, CPU state or native resume.                                                                   |
| ABI 3 bridge and wire schemas             | Moderate    | Gated request/response variants, selected format, failure handling and downgrade pairing. ABI number can remain 3.                         |
| Runtime manifest / capability negotiation | Moderate    | Closed manifest and wire validators must evolve together. Old payloads must retain their exact shape when the extension is not negotiated. |
| NVRAM codec                               | Moderate    | Keep semantic implementation; typed byte projection, canonical digest, compatibility checks and explicit legacy-seed capture.              |
| Construction lifecycle                    | Minor       | Reuse existing hook and capture path; move/add raw preconditions before CPU release. No graph format or ROM mapping change.                |
| Fork tests                                | Significant | Unit, compiled bridge, first-instruction checks, real firmware/Setup matrix and exact archive regression.                                  |

| EmuCat component                            | Impact                       | Why                                                                                                                                                                                            |
| ------------------------------------------- | ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Shared contracts and API                    | Moderate                     | Add closed discriminated records/capability, authorized format selection, errors and unchanged semantic API shapes.                                                                            |
| Persistence service / Server storage        | Moderate                     | Reuse codec-keyed row/receipts, ownership, active-definition lock, CAS and backup; add exact device/selection checks. No new object store.                                                     |
| Database schema                             | No change expected for pilot | Proposed envelope fits existing bounds; confirm in MariaDB. **Requires further investigation** if both attachment modes or a larger payload need separate keys. Never edit applied migrations. |
| Local OPFS                                  | Moderate                     | Reuse verified A/B saves and recovery in a bounded rollback-safe namespace; retain old manifests and ledger.                                                                                   |
| Workbench / Storage Manager                 | Moderate                     | Select and verify mode and sources, expose adoption/unavailability without silent fallback, retain partial save and reset semantics.                                                           |
| Machine Configurator / owner detail         | Minor                        | Capability presentation should distinguish device fit, qualification and optional raw mode; no new graph generator needed.                                                                     |
| Hardware revision management                | Minor                        | Preserve existing revision machinery; hold the effective topology invariant during discovery/save/restore and expose detached state.                                                           |
| Runtime release verification                | Moderate                     | Extend paired schemas/verifier; publish independently reproduced artifact before any paired application pin.                                                                                   |
| Qualification                               | Significant                  | Fresh archive-scoped replay plus feature matrix and separate owner acceptance.                                                                                                                 |
| Deployment tooling                          | Minor                        | Existing exact commit update/rollback path; refresh the installed verifier with `emucatctl install` if changed. No new rollout mechanism.                                                      |
| Native agents, archives and native protocol | No change                    | Feature stays in the private browser Workbench.                                                                                                                                                |

## 12. Risks and open questions

1. **Firmware may rewrite or reject a faithful image.** Obtain phase-separated traces for
   native seed, first BIOS read, POST, Setup, DOS and reset. Verify protected bits and checksum
   conventions, including diagnostics, the `0x30/0x31` pair and vendor-owned bytes; tests must
   distinguish BIOS rewriting from emulator restoration failure.
2. **Hardware-derived fields are firmware data, not hardware.** A POST or Setup tool may encode
   valid values differently from the seed. Start with known-compatible tuples and reject
   conflicts; if legitimate settings repeatedly fail, refine only a proven guard or keep that
   tuple semantic. Do not loosen validated CHS/RAM or silently normalize the saved sum.
3. **Reset routes differ.** Warm CPU reset can retain scratch and RTC; in-frame machine Reset
   rewrites hardware bytes/RTC; Stop/Start is a new cold session. If the owner needs persisted
   battery semantics across in-frame reset for protected bytes, decide separately after
   observing the firmware use of the shutdown/diagnostic fields.
4. **Coexistence can look like data loss.** Mixed Local/Server formats, a reset tombstone,
   interrupted adoption, stale tabs, or older software must not silently resurrect legacy
   settings or mark unavailable raw data as absent. Exercise same-profile downgrade and
   independent-profile restore before publication. Keep diagnostic logging to metadata and
   error categories; do not log payload bytes or include private fixtures in artifacts.
5. **No evidence supports broader enrollment today.** RTC retention, unreviewed alternate
   option ROMs, LTE keyboard diagnostics, PRO386 boot, Portable III, and any non-AT physical
   RTC are separate questions. If an excluded byte or a different layout is needed, stop the
   affected qualification rather than stretching this format.

## 13. Implementation feasibility conclusion

**Verified:** the released device exposes ordinary guest-writable bytes and the released bridge
has the necessary pre-instruction apply and stopped capture points. The existing storage model
can hold a small additional layout without replacing semantic records or snapshots. **Inference:**
a 47-byte device projection with exact effective hardware guards can retain more than the two
existing settings and reduce BIOS-specific serialization work. **Unverified:** the proposed
aperture, validation limits and mixed-format UX have not passed real guest or persistence tests.
Proceed only after owner authorization and the [R1b acceptance criteria](b5g5b1-r1a-implementation-proposal.md#acceptance-criteria).
If guest evidence cannot separate configuration from volatile/register/topology state for a
tuple, leave that tuple on its current path rather than claiming generic raw support.

[release]: https://github.com/davidfriscia/pcjs/releases/tag/pcx86-emucat-abi3-b5g5b1
[pin]: https://github.com/davidfriscia/emucat/blob/691ea0bdd88e24bac8843ea32cadb2138c378c0c/deploy/browser-construction-runtime-pin.json#L1-L18
[instructions]: ../../../.github/copilot-instructions.md
[handbook]: ../../emucat-project-handbook.md
[browser]: ../README.md
[workbench]: ../workbench-design/README.md
[roadmap]: ../architecture/12-implementation-roadmap.md
[qualification]: ../qualification/outstanding-qualification-register.md
[abi3]: ../b4-r1/b42/implementation.md
[construction]: ../b4-r1/machine-construction-definition.md
[adr67]: ../../decisions/0067-dual-vm-execution-model.md
[adr68]: ../../decisions/0068-private-first-browser-execution.md
[adr69]: ../../decisions/0069-explicit-browser-media-persistence.md
[adr70]: ../../decisions/0070-browser-runtime-release-delivery.md
[adr71]: ../../decisions/0071-separate-technical-development-and-licensing.md
[adr73]: ../../decisions/0073-pcx86-machine-construction-definitions.md
[adr76]: ../../decisions/0076-generated-browser-hardware-and-firmware-library.md
[adr77]: ../../decisions/0077-generated-browser-hardware-revisions.md
[adr78]: ../../decisions/0078-target-bound-cumulative-deployment-bundles.md
[contract]: https://github.com/davidfriscia/emucat/blob/691ea0bdd88e24bac8843ea32cadb2138c378c0c/packages/contracts/src/browser-nvram.ts#L4-L228
[adapter]: https://github.com/davidfriscia/emucat/blob/691ea0bdd88e24bac8843ea32cadb2138c378c0c/apps/web/src/workbench/pcx86-abi3-adapter.ts#L355-L378
[session]: https://github.com/davidfriscia/emucat/blob/691ea0bdd88e24bac8843ea32cadb2138c378c0c/apps/web/src/workbench/session.ts#L184-L355
[sources]: ../../../apps/web/src/workbench/nvram.ts
[storage-ui]: ../../../apps/web/src/workbench/StorageTools.tsx
[opfs]: https://github.com/davidfriscia/emucat/blob/691ea0bdd88e24bac8843ea32cadb2138c378c0c/apps/web/src/workbench/local-media.ts#L16-L54
[server]: https://github.com/davidfriscia/emucat/blob/691ea0bdd88e24bac8843ea32cadb2138c378c0c/apps/api/src/browser-workbench/browser-nvram.ts#L25-L154
[sql33]: ../../../apps/api/migrations/0033_browser_nvram.sql
[sql39]: ../../../apps/api/migrations/0039_nvram_definition_identity.sql
[routes]: https://github.com/davidfriscia/emucat/blob/691ea0bdd88e24bac8843ea32cadb2138c378c0c/apps/api/src/routes/browser-workbench.ts#L419-L470
[revisions]: https://github.com/davidfriscia/emucat/blob/691ea0bdd88e24bac8843ea32cadb2138c378c0c/apps/api/src/browser-workbench/hardware-revisions.ts#L374-L459
[launch-storage]: https://github.com/davidfriscia/emucat/blob/691ea0bdd88e24bac8843ea32cadb2138c378c0c/apps/api/src/browser-workbench/generated-machine.ts#L407-L550
[v1-digest]: ../../../packages/contracts/src/pcx86-construction.ts#L364-L368
[v2-digest]: ../../../packages/contracts/src/hardware-configuration.ts#L88-L105
[contract-test]: ../../../packages/contracts/test/browser-nvram.test.ts
[session-test]: ../../../apps/web/test/workbench-media-session.test.tsx#L231-L305
[v1-e2e]: ../../../apps/api/e2e/browser-construction.e2e.test.ts#L1450-L1558
[v2-e2e]: ../../../apps/api/e2e/generated-machine.e2e.test.ts#L531-L709
[wire]: https://github.com/davidfriscia/pcjs/blob/f82ae534122c2be4c1d3dade1c226a439637cf80/tools/emucat-runtime/abi3/wire.md
[codec]: https://github.com/davidfriscia/pcjs/blob/f82ae534122c2be4c1d3dade1c226a439637cf80/tools/emucat-runtime/abi3/nvram.mjs#L3-L86
[codec-test]: https://github.com/davidfriscia/pcjs/blob/f82ae534122c2be4c1d3dade1c226a439637cf80/tools/emucat-runtime/abi3/nvram.test.mjs
[bridge-test]: https://github.com/davidfriscia/pcjs/blob/f82ae534122c2be4c1d3dade1c226a439637cf80/tools/emucat-runtime/abi3/browser.test.mjs#L381-L493
[models]: https://github.com/davidfriscia/pcjs/blob/f82ae534122c2be4c1d3dade1c226a439637cf80/machines/pcx86/modules/v2/chipset.js#L120-L162
[map]: https://github.com/davidfriscia/pcjs/blob/f82ae534122c2be4c1d3dade1c226a439637cf80/machines/pcx86/modules/v2/chipset.js#L974-L1087
[ports]: https://github.com/davidfriscia/pcjs/blob/f82ae534122c2be4c1d3dade1c226a439637cf80/machines/pcx86/modules/v2/chipset.js#L1400-L1424
[chip-init]: https://github.com/davidfriscia/pcjs/blob/f82ae534122c2be4c1d3dade1c226a439637cf80/machines/pcx86/modules/v2/chipset.js#L1317-L1366
[defaults]: https://github.com/davidfriscia/pcjs/blob/f82ae534122c2be4c1d3dade1c226a439637cf80/machines/pcx86/modules/v2/chipset.js#L2071-L2102
[writers]: https://github.com/davidfriscia/pcjs/blob/f82ae534122c2be4c1d3dade1c226a439637cf80/machines/pcx86/modules/v2/chipset.js#L2114-L2237
[rtc]: https://github.com/davidfriscia/pcjs/blob/f82ae534122c2be4c1d3dade1c226a439637cf80/machines/pcx86/modules/v2/chipset.js#L1694-L2057
[reset8042]: https://github.com/davidfriscia/pcjs/blob/f82ae534122c2be4c1d3dade1c226a439637cf80/machines/pcx86/modules/v2/chipset.js#L5898-L6016
[data-ports]: https://github.com/davidfriscia/pcjs/blob/f82ae534122c2be4c1d3dade1c226a439637cf80/machines/pcx86/modules/v2/chipset.js#L6170-L6259
[bus]: https://github.com/davidfriscia/pcjs/blob/f82ae534122c2be4c1d3dade1c226a439637cf80/machines/pcx86/modules/v2/bus.js#L1387-L1428
[ram]: https://github.com/davidfriscia/pcjs/blob/f82ae534122c2be4c1d3dade1c226a439637cf80/machines/pcx86/modules/v2/ram.js#L293-L328
[hdc-init]: https://github.com/davidfriscia/pcjs/blob/f82ae534122c2be4c1d3dade1c226a439637cf80/machines/pcx86/modules/v2/hdc.js#L870-L883
[hdc]: https://github.com/davidfriscia/pcjs/blob/f82ae534122c2be4c1d3dade1c226a439637cf80/machines/pcx86/modules/v2/hdc.js#L1267-L1279
[hdc-state]: https://github.com/davidfriscia/pcjs/blob/f82ae534122c2be4c1d3dade1c226a439637cf80/machines/pcx86/modules/v2/hdc.js#L925-L1031
[fdc]: https://github.com/davidfriscia/pcjs/blob/f82ae534122c2be4c1d3dade1c226a439637cf80/machines/pcx86/modules/v2/fdc.js#L1024-L1059
[power]: https://github.com/davidfriscia/pcjs/blob/f82ae534122c2be4c1d3dade1c226a439637cf80/machines/pcx86/modules/v2/computer.js#L872-L1050
[machine-reset]: https://github.com/davidfriscia/pcjs/blob/f82ae534122c2be4c1d3dade1c226a439637cf80/machines/pcx86/modules/v2/computer.js#L1306-L1320
[machine-snapshot]: https://github.com/davidfriscia/pcjs/blob/f82ae534122c2be4c1d3dade1c226a439637cf80/machines/pcx86/modules/v2/computer.js#L1188-L1249
[chip-snapshot]: https://github.com/davidfriscia/pcjs/blob/f82ae534122c2be4c1d3dade1c226a439637cf80/machines/pcx86/modules/v2/chipset.js#L2247-L2262
[chip-restore]: https://github.com/davidfriscia/pcjs/blob/f82ae534122c2be4c1d3dade1c226a439637cf80/machines/pcx86/modules/v2/chipset.js#L2324-L2343
[cpu-snapshot]: https://github.com/davidfriscia/pcjs/blob/f82ae534122c2be4c1d3dade1c226a439637cf80/machines/pcx86/modules/v2/cpux86.js#L1871-L1972
[registry]: https://github.com/davidfriscia/pcjs/blob/f82ae534122c2be4c1d3dade1c226a439637cf80/tools/emucat-runtime/construction/registry.js#L490-L618
[engine]: https://github.com/davidfriscia/pcjs/blob/f82ae534122c2be4c1d3dade1c226a439637cf80/tools/emucat-runtime/engine-hooks.js#L213-L257
[dispose]: https://github.com/davidfriscia/pcjs/blob/f82ae534122c2be4c1d3dade1c226a439637cf80/tools/emucat-runtime/construction/registry.js#L182-L219
[ibm-bios]: https://github.com/davidfriscia/pcjs/blob/f82ae534122c2be4c1d3dade1c226a439637cf80/machines/pcx86/ibm/5170/rom/README.md#L8-L17
[ibm-ega]: https://github.com/davidfriscia/pcjs/blob/f82ae534122c2be4c1d3dade1c226a439637cf80/machines/pcx86/ibm/5170/ega/1024kb/rev1/machine.xml#L7-L15
[ibm-cga]: https://github.com/davidfriscia/pcjs/blob/f82ae534122c2be4c1d3dade1c226a439637cf80/machines/pcx86/ibm/5170/cga/1024kb/rev3/machine.xml#L7-L15
[ibm-vga]: https://github.com/davidfriscia/pcjs/blob/f82ae534122c2be4c1d3dade1c226a439637cf80/machines/pcx86/ibm/5170/vga/4096kb/machine.xml#L7-L19
[cpq-rom]: https://github.com/davidfriscia/pcjs/blob/f82ae534122c2be4c1d3dade1c226a439637cf80/machines/pcx86/compaq/deskpro386/rom/README.md#L9-L52
[cpq-cga]: https://github.com/davidfriscia/pcjs/blob/f82ae534122c2be4c1d3dade1c226a439637cf80/machines/pcx86/compaq/deskpro386/cga/640kb/machine.xml#L7-L15
[cpq-tree]: https://github.com/davidfriscia/pcjs/tree/f82ae534122c2be4c1d3dade1c226a439637cf80/machines/pcx86/compaq/deskpro386
[lte-rom]: https://github.com/davidfriscia/pcjs/blob/f82ae534122c2be4c1d3dade1c226a439637cf80/machines/pcx86/compaq/lte286/rom/README.md
[lte-graph]: https://github.com/davidfriscia/pcjs/blob/f82ae534122c2be4c1d3dade1c226a439637cf80/machines/pcx86/compaq/lte286/cga/machine.xml#L7-L14
[pro-graph]: https://github.com/davidfriscia/pcjs/blob/f82ae534122c2be4c1d3dade1c226a439637cf80/machines/pcx86/progressive/pro386/ega/2048kb/machine.xml#L7-L15
[att-graph]: https://github.com/davidfriscia/pcjs/blob/f82ae534122c2be4c1d3dade1c226a439637cf80/machines/pcx86/att/6300/cga/640kb/machine.xml#L7-L16
[m24]: https://github.com/davidfriscia/pcjs/blob/f82ae534122c2be4c1d3dade1c226a439637cf80/machines/pcx86/olivetti/m24/rom/README.md
[jr-graph]: https://github.com/davidfriscia/pcjs/blob/f82ae534122c2be4c1d3dade1c226a439637cf80/machines/pcx86/ibm/4860/cga/64kb/debugger/machine.xml#L7-L15
[motorola]: https://www.scs.stanford.edu/22wi-cs212/pintos/specs/mc146818a.pdf
[ibm-tech]: https://archive.org/details/IBMPCATIBM5170TechnicalReference6280070SEP85
[att-manual]: https://www.manualslib.com/manual/1360348/AtAndt-Pc-6300.html
