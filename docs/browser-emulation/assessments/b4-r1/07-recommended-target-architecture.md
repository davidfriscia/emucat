# 07 — Recommended target architecture

**P — subject to separate authorization.** Use a PCx86-v2-specific, inert construction definition derived from immutable source. Keep B3 catalog identity and native/browser separation; don't replace the hardware library with an engine website.

```mermaid
flowchart LR
    Source["Pinned PCjs definition and fragments"] --> Import["Offline reviewed projection"]
    Import --> Library["EmuCat hardware library: exact membership and definition digest"]
    Vault["Private immutable asset store"] --> API["Owner-authorized launch API"]
    Library --> API
    Creator["Creator: exact revision and tuple"] --> API
    API --> Host["Workbench and typed adapter"]
    Host -->|Verified data on MessagePort| Runtime["Pinned isolated runtime and validated constructor registry"]
    Runtime --> Core["PCx86 v2 bus, readiness and power"]
```

## Responsibilities and contract

| Boundary                   | Proposed responsibility                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Source/import tooling      | Pin repository/revision, root definition and referenced closure hashes. Separate hardware from UI, demo mounts/state, scripts and network hooks. Resolve with bounded, data-only parsing; record explicit defaults, resolved overrides and excluded directives, not a mutable upstream URL. Produce canonical artifact, exact crosswalk and provenance with reviewable diffs.                                                                                                                                                                                                       |
| EmuCat library             | Keep B3 profiles, tuples, exact membership, firmware records and disk templates. Associate a definition digest with an exact published membership via an immutable revision attachment; publish a new revision for changed construction semantics. Do not add a graph editor or implicit tuple synthesis.                                                                                                                                                                                                                                                                           |
| Construction definition    | Versioned schema with bounded component cardinalities and lengths: CPU/clock, bus width, chipset switches/monitor/options, RAM location/length/default semantic role, ROM regions/alias sets and typed font route, video/VRAM/monitor, keyboard and qualified optional peripherals. Use a stable local namespace; preserve semantic IDs through a controlled role mapping. Validate address spans, aliases, reset vector, conflicts, dependencies, allowed topology and capability combinations. Initialization phases belong to the engine, not user input.                        |
| Media and assets           | Private bindings connect stable consumer IDs/typed purpose to immutable original/decoded metadata and hashes, sized/ranged mapping and approved decoder. A slot ID identifies interface/controller table/type, CHS, presence and allowed media. Distinguish no controller, empty bay and exact installed medium. Do not ship demo state or firmware/media with code or pass URLs across the port.                                                                                                                                                                                   |
| Release capability profile | Verify exact release digest, engine revision/version, schema/ABI pairing and supported closed feature set. Examples: optional addressed RAM role `compaq-high`, ROM alias list, VGA option-ROM font offsets, MDA/CGA/EGA/VGA modes, COMPAQ table on AT ports, readable vs writable vs stable capture per slot. The verified pin/manifest is authoritative, handshake confirms pairing; neither an engine version label nor a guest runtime claim grants authorization.                                                                                                              |
| Eligibility and launch API | Require owner context, exact immutable membership and definition, a published revision for new VMs, approved qualification, matched verified runtime, satisfied graph requirements, authorized verified bindings and exact storage for selected slots. Distinguish definition gaps from absent/incompatible/corrupt assets and unqualified operations. Launch rechecks live gates and uses the bound definition even when the revision is retired; never silently rebind. Apply consistent typed reason codes to listing, create, launch and admin; keep integrity details private. |
| Adapter / bridge           | Adapter fetches bounded bytes with app identity, verifies digest and shape, sends only closed request/schema with nonce and caps; validates bounded responses and disposes on faults. Fork bridge independently validates graph/asset relationships, constructs only approved PCx86 classes, invokes native readiness and power lifecycle and reports effective state. Fail clearly on nominal versus actual geometry mismatch. No dynamic import, scripting, resource callbacks, arbitrary external endpoints or unrelated web features.                                           |
| Workbench                  | Maintain lifecycle, keyboard, display and screenshot UX using reported logical/framebuffer sizes, card/aspect and slot capabilities instead of CGA assumptions. Keep screenshots on existing gallery path and changes volatile; Stop succeeds only under the declared safe capture contract. Developer initialization harness is not normal Creator eligibility.                                                                                                                                                                                                                    |
| Evidence                   | Record definition/source/asset/runtime digests, capability set, exact storage choice, stage, environment, observed result and reviewer. Carry historical records as historical, never turn initialization into a status change. Reviews explicitly apply to new scope under ADR 0072.                                                                                                                                                                                                                                                                                               |

```mermaid
sequenceDiagram
    participant I as Reviewed importer
    participant L as Hardware library
    participant C as Creator and app API
    participant W as Workbench adapter
    participant R as Isolated PCx86 bridge
    I->>L: Add reviewed definition and exact membership attachment
    C->>L: Resolve availability and explicit selection
    C->>L: Store private VM with immutable binding
    W->>C: Request owner launch for bound VM
    C->>L: Recheck graph, policy, pin and asset metadata
    C-->>W: Typed descriptor and expected digests
    W->>C: Fetch only authorized bound asset bytes
    W->>R: Verify paired session then send bounded graph and buffers
    R->>R: Validate, construct, wire bus, map assets and await readiness
    R-->>W: Ready or typed stage failure
    W->>R: Start explicitly
    R-->>W: Report effective runtime state
```

## Data compatibility and extension

Do not alter applied migrations, B3 IDs, firmware content/rights metadata, software library, gallery, historical evidence or existing VM bindings. Add a forward-only definition/attachment schema only if needed; metadata-only supplement reuses existing blobs by verified immutable ID and digest. Write an idempotent dry-run with exact/unresolved/conflicting crosswalk results and atomic publication. Generate legacy-equivalent artifacts for parity testing, not automatic migration of B2 or B4 VMs. Retain their selectors and launch behavior, including AT US101 and B2 reference/install reconciliation. A new app should serve the existing runtime path before the new release is enabled; a missing matching runtime must leave a new binding unavailable, not downgrade it to a different graph. Roll back release selection for compatible legacy VMs; preserve additive data and report new-ABI-only VMs unavailable while their runtime is inactive.

- **New exact variant within existing capabilities:** review source closure and immutable metadata/bindings, validate L1/L2 and publish a revision; no bridge code change.
- **New parameter or firmware mapping:** data-only if already in schema and limits; otherwise version the specific bounded field/route or decoder and prove phase/overlap correctness.
- **New card/controller:** add capability on both sides (constructor and state/capture semantics), release and qualify explicitly; even an existing native class is not an integrated feature.
- **New family:** first prove its graph fits known behaviors; add a narrowly scoped semantic role only when it differs (e.g. PCjr port wiring versus changing a CPU clock). **New engine version:** separate manifest compatibility and semantic regression review; no transparent upgrade by version string.

Preserve [ADRs 0067–0072](../../../decisions/README.md). No changes to the Windows Agent, native archives, software publication, persistence or tool installation are part of this assessment.
