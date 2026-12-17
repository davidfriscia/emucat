# PCx86 Machine Construction Definition v1

The wire-independent interchange form is [`schema.json`](../../../packages/contracts/fixtures/pcx86-construction/schema.json)
(JSON Schema 2020-12). The normative EmuCat projection and validation sources are
[`pcx86-construction.ts`](../../../packages/contracts/src/pcx86-construction.ts) and
[`pcx86-construction-validation.ts`](../../../packages/contracts/src/pcx86-construction-validation.ts).
The fork can port the rules below and use the JSON files directly without installing EmuCat or Zod.

## Identity and canonical bytes

- `schema` is `emucat.pcx86.machine-construction`, `version` is `1`. `engine` fixes `pcx86`, `2.30` and
  `3f4b8fb08c8552256623b9ab93916beda1fa375c`; no ranges or fallback. The compiler is `1.0.0`.
  Source revision is **independent** of engine revision; repository provenance is `davidfriscia/pcjs`.
- `source.root` and `source.closure` are case-sensitive repository-relative XML paths. Paths are not files to
  open at runtime. Each closure row hashes raw source bytes, including line endings and XML presentation.
  Root must be included, every component and diagnostic provenance path must be in the closure, and
  closure paths are unique and ascending ASCII. No dependencies are discovered at runtime.
- Canonicalize the object **without** its top-level `digest`. Recursively sort object keys ascending ASCII,
  emit compact JSON with no BOM, newline or whitespace outside strings, and encode UTF-8. Strings are printable
  ASCII only, never trimmed, case-folded or Unicode-normalized. Escape quotes and backslashes per JSON;
  never escape `/` or printable ASCII unnecessarily. Only safe integers, shortest decimal form,
  no exponent, fraction, leading zeros or negative zero. Booleans and null use JSON literals.
- Omit absent optional object fields; absence and `null` are different (e.g. absent video IRQ vs explicit
  disabled IRQ). Defaults used to construct hardware are materialized; `defaults` identifies
  `engine-default` and `engine-derived` fields. Unmarked values are projected source values or fixed
  v1 contract policy. `overrides` lists referring and target XML, tag and ordered names of applied
  attributes; effective values are in the component. `excluded` contains deduplicated `(path, directive)`
  pairs, not payloads. Unknown values remain in failed compiler reports, not executable definitions.
- Keep **all array order** at serialization: components follow expanded document order (video before its
  nested ROM); firmware follows use discovery; order of alias destinations, font offsets and physical slots
  is meaningful. Preserve override, default and exclusion discovery order. Override field names, closure
  paths and the exact required capability set are pre-sorted by the compiler as defined by their semantics.
- `digest` is lowercase SHA-256 of those canonical body bytes. Shape/digest/schema checks are not signature
  or publisher authentication. Mappings, defaults, source bytes and metadata changes may all change the
  digest. Older validators refuse unknown versions, engine pins and compiler versions; version changes must
  ship new vectors and require a separately matched runtime/profile.

## Components, assets and relationships

| Component                     | Effective v1 values and checks                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cpu`, `bus`                  | Exactly one each. Explicit model and rate in Hz; 8086/8088/80188 use 20 address bits, 286 uses 24, 386 uses 32. No CPU autostart field.                                                                                                                                                                                                                                                                                                                                             |
| `chipset`                     | Exactly one. Model, optional exact DIP strings, effective board monitor and speaker enablement. DIP text is engine order/sense, not a binary number; AT&T uses its second bank for display and floppy count.                                                                                                                                                                                                                                                                        |
| `ram`                         | One conventional region at zero, up to `A0000`; additional extended, sparse and COMPAQ high regions are individually addressed. Fixed or reviewed chipset-switch allocation, plus BIOS-test/warm-boot semantics.                                                                                                                                                                                                                                                                    |
| `rom`                         | Address, length, role, ordered exact aliases, one firmware use and optional bounded video notification. One system BIOS must cover reset at `FFFF0`, `FFFFF0` or `FFFFFFF0`. XT DMA also requires a disk option ROM.                                                                                                                                                                                                                                                                |
| `video`                       | One adapter or a reviewed pair (MDA with CGA/EGA/VGA); model, VRAM bytes, canvas size, EGA switch text, optional IRQ, explicit character ROM layout or linked option ROM. VGA/EGA offsets are fixed reviewed routes, not expressions.                                                                                                                                                                                                                                               |
| `keyboard`                    | One model (`us62`, `us83`, `us84`, `us101`). Do not substitute B4's AT realization for native XML US84.                                                                                                                                                                                                                                                                                                                                                                             |
| `fdc`                         | One `pcx86-fdc`; ordered A–D slots with nominal 360/1200/1440 KiB hardware. These have native 40/80/80 cylinders, two heads and nominal 9/15/18 sectors. Native mount ceilings for cylinders/heads do not constitute allowlisted EmuCat media or qualification. Slots are initially empty.                                                                                                                                                                                          |
| `hdc`                         | Absent means no controller. One primary XT DMA or AT PIO, exactly positions 0 and 1. AT PIO with `deskpro386` uses COMPAQ table, not COMPAQ ports. Slots admit exact `{type, chs}`, or `null` when that position has no reviewed disk selection. An allowed selection remains optional and no medium means no bytes. CHS is `[cylinders, heads, sectorsPerTrack, bytesPerSector]`; type and all dimensions must match the reviewed `driveinfo.js` table, even for equal capacities. |
| `serial`, `parallel`, `mouse` | Admit unique adapter positions, and one mouse referencing an existing serial ID. No terminal, network or external binding.                                                                                                                                                                                                                                                                                                                                                          |

Admitted hard-disk type numbers are XT `0–3`, AT `1,2,4,5,10`, and COMPAQ `1,2,4,5,10,25,35`.
For these types use `DRIVE_TYPES` in pinned `driveinfo.js`, filling an omitted sectors value with 17
and bytes per sector with 512. In particular AT type 4 is `940/8/17/512`, COMPAQ type 4 is
`1023/8/17/512`, and COMPAQ type 35 is `966/8/34/512`. AT/COMPAQ type 0 is optical, not a disk.
Use at most eight RAM regions, twelve ROMs, two serial adapters (1–2), three parallel adapters (1–3)
and one mouse. IDs are unique within the component namespace, matched case-sensitively; firmware use
IDs have their own unique namespace. MDA admits 4 KiB VRAM, CGA 16 KiB, EGA 64/128/256 KiB,
VGA 256 KiB and VDU 4 or 16 KiB. EGA switch text is legal only on EGA; explicit IRQ or explicit
disabling is legal only on EGA/VGA. An 8 KiB character layout is usable by MDA/CGA/VDU; the 2 KiB
layout is CGA only. Option-ROM routes must be reciprocal, fit complete font payloads in the mapped
ROM, and preserve offset order (EGA `[3160,2230]`, VGA `[378D,3F8D,4EBA]`, hex).

RAM and ROM spans are half-open, in bytes and at least 1 KiB aligned. Different mapping types cannot
share a 4 KiB paging block. Aliased ROM spans must be 4 KiB aligned, map the same bytes and may not
overlap another initial span or each other; no arbitrary overlap exception. Explicit memory cannot intersect
an adapter's aperture. In a reviewed dual-video pair, configurable EGA/VGA apertures can share legacy I/O with
MDA under native control, not through arbitrary duplicate memory declarations. `compaq-high` requires the
32-bit DeskPro chipset, `ramCPQ` role and reviewed `FA0000/60000` region. Reserve an engine block at
`80C00000` for its registers. After reset the engine can intentionally replace `E0000..FFFFF` BIOS blocks
with `FE0000..FFFFFF` high RAM; this is native switchable shadowing, not an initial conflicting map.
The B5f.5a offline extension admits one `soundblaster` component (`sb2`, port `0x220`, IRQ 7,
DMA 1), separate from the chipset's PC speaker. Parallel adapters 1 and 2 conflict with its
IRQ. It adds `audio.soundblaster.sb2` to the exact required capability set, not to an existing
runtime profile. Older verifiers still reject new components rather than silently dropping them.
The B5f.5b offline extension admits a secondary PIO `atapi` controller with one
empty type-0 CD-ROM drive at position 0. It is not a hard disk, does not take a CHS
constraint, and may coexist with a primary AT PIO HDD controller and the FDC.
`optical.atapi.secondary-pio` is required independently of the HDD and FDC capabilities.
Other optical interfaces, overlays, FPU and test-controller topology are not supported.

Firmware entries are **uses**, not library assets. The parent source repository/revision plus exact relative
path, role and original format identify the source. A source may supply expected `originalSha256` and
decoded `{bytes, sha256}`; neither proves current library bytes. A use is consumed once by a specific component,
in component mapping order; aliases reuse the same bytes. All observed admitted firmware is required.
Optional ROMs are represented by omitting the corresponding component in a distinct source recipe, not by
running with missing bytes for an active mapping. The separate crosswalk identifies existing immutable library assets.

## Validation and bounds

Perform shape, then semantic, then digest validation. Reject unknown keys/types, invalid IDs and links,
missing required uses, overlaps, incompatible models/slots and inaccurate capabilities. Capability IDs are a
closed enum derived from all effective components, not negotiable hints. This derivation is defined by
`pcx86RequiredCapabilities`: `pcx86.v2`; model tokens for CPU, bus, chipset, video and keyboard; `chipset.speaker`
when enabled; per RAM role plus switch allocation; mapped ROMs, alias and notify flags; per-character-layout
asset font and multi-video flags; `fdc.pcx86`; exact HDC interface and disk table; and each peripheral kind.

Maximum canonical definition is 128 KiB including digest. v1 also rejects non-plain data, depth over 12,
more than 16,384 values, object width over 24, arrays over 128, non-ASCII strings and overlong fields.
Specific limits include 48 components, 64 closure paths, eight aliases per ROM and 16 firmware uses.
Use bounded JSON/structured data before validation. No XML, expressions, HTML, URLs, OS paths or class/module
names are accepted parameters. Diagnostics have a category, stable code, safe message and affected component
and source path when available. Diagnostic text is not a programmatic discriminator.
