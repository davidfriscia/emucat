# Hardware, firmware and disk templates (WS04)

The original B0.5 design follows. For B4 eligibility, including Experimental tuples, use
[ADR 0072](../../decisions/0072-browser-hardware-launch-eligibility.md). For private technical
development and ingest, use [ADR 0071](../../decisions/0071-separate-technical-development-and-licensing.md).

**S/R [I1–I3].** B0.3 provides joinable CSV and JSON: 130 configurations, 81 normalized groupings (45 Candidate, 33 Extension Required, one each Validated, Investigation Required and Out of Scope), 104 local firmware files (~10.15 MiB original; 69 unique payloads), 72 controller/type rows, 54 distinct geometries, 5,326,848–284,934,144 bytes. XT and AT families differ; COMPAQ has a distinct table, not a third implementation in the inventory. Unresolved/external references are not available inputs. These counts are from inventory summaries, not B0.5 re-inventory or validation.

**Hardware Library.** Admin imports a batch into draft, previews joins/errors, selects source-derived explicit tuples and attaches evidence before enabling. Stable profile ID identifies engine/manufacturer/model; immutable revision stores CPU, allowed clock, RAM (conventional/extended), video, controllers, bay/slot definitions, CHS compatibility, optional devices, firmware requirements, engine ABI/runtime qualification and provenance. Materialize options as tuples or equivalent allowlisted choices, never a Cartesian product. `inventoried`, `experimental`, `validated`, `unsupported` are qualification states; `available` is a separate computed predicate (local verified firmware, rights, runtime compatibility, enabled revision). Creator exposes only validated + available. Retire from selection without altering pinned VMs; if rights/runtime revoked block execution with reason. First exact seed is IBM AT 5170 Rev 3, PCx86 2.30, 80286/8 MHz, 640+384 KiB, CGA, qualified BIOS/font, two 1.2 MiB bays, AT type 2, 615/4/17/512, 21,411,840 bytes. Qualify the full deployment tuple again, including rights.

```mermaid
erDiagram
  RUNTIME_RELEASE ||--o{ HARDWARE_REVISION : qualifies
  HARDWARE_PROFILE ||--|{ HARDWARE_REVISION : has
  HARDWARE_REVISION ||--|{ HARDWARE_TUPLE : permits
  HARDWARE_TUPLE ||--o{ FIRMWARE_BINDING : needs
  FIRMWARE_ASSET ||--o{ FIRMWARE_BINDING : supplies
  HARDWARE_TUPLE ||--o{ SLOT_COMPATIBILITY : offers
  DISK_TEMPLATE ||--o{ SLOT_COMPATIBILITY : constrains
```

**Firmware Library.** Stable asset ID/revision, purpose (BIOS/BASIC/video/font/option/other), source repo/commit/path, original format/length/SHA-256 and optional decoded length/digest as evidence; binding records role, addresses, endianness, composition, load order, aliases, requiredness. Preserve original compatible formats and separate application runtime code from licensed bytes. At ~10 MiB no compression, format migration or advanced dedup is justified. Manual upload: validate filename as metadata, body limits, safe format parser, exact hash, decoded length if supported, provenance and explicit rights status; create immutable replacement and repin tuple, never overwrite. Missing/unknown rights remains staged/unavailable; private access still requires rights for browser delivery. Do not inherit PCjs MIT coverage to ROMs or guest data.

**Disk Template Library.** Immutable template key/version with controller family, explicit geometry table and drive type, all CHS fields, bytes/sector, exact logical length, validation/constraint set and slot binding. Use checked arithmetic; reject unavailable controller/type and exact-tuple mismatches. Equal lengths do not imply compatible geometry (AT type 2 and type 10). No filesystem, partition or OS. No permanent blank file per template: GET baseline streams bounded logical zeros; a short-lived sparse RAW can serve repeated reads if filesystem/tooling proves correct, else zero-stream/dense temporary under a cap. No baseline generated when source is unavailable rather than genuinely absent. Once changed, revisions are full RAW; sparse holes are optional only where read-back SHA-256 and restore behavior match.
