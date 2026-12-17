# 0073 — Separate PCx86 construction from hardware catalog identity

**Status:** Accepted for B4-R1-B1. Runtime and persistence integration require separate authorization.

[0076](0076-generated-browser-hardware-and-firmware-library.md) adds a generated v2 path with explicit board recipe provenance. The v1 schema, digests and imported-source path remain unchanged.

## Decision

Use a PCx86 2.30-specific, versioned, content-addressed Machine Construction Definition. Compile exact PCjs
source offline, using the embedded reference semantics where verified, and validate the result independently
of compiler and source availability. It contains data only; no XML, JavaScript, markup, URLs, release selectors,
or media bytes travel with it. Do not expose a graph editor or arbitrary combinations.

| Boundary                     | Responsibility                                                                                                                                                                      |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Hardware catalog             | Preserve B3 families, profiles, revisions, exact membership, firmware records/bindings, templates and historical evidence.                                                          |
| Native semantics             | PCjs owns constructors, buses, ports, register behavior, reset, readiness and power. XML is provenance, not a launch input.                                                         |
| Construction definition      | Describe one reviewed topology, exact source closure and required uses; semantic validation and digest are separate from runtime support.                                           |
| Runtime capability model     | A future verified release must admit the exact engine, schema and closed features; a feature name, engine version or handshake alone does not authorize launch.                     |
| Technical launch eligibility | Check owner context, bound membership, verified runtime, verified assets and selected media against the exact definition. Keep existing B2/B4 selectors and behavior.               |
| Execution qualification      | Maintain separately scoped and reviewed evidence under ADR 0072. Parsing, projection and even successful initialization do not promote qualification.                               |
| VM-specific storage          | A slot declaration is not a disk. Explicitly select an eligible immutable template or leave an empty slot; no controller is a different topology. No demo media or new persistence. |

A future additive attachment may reuse existing metadata and bytes only after an exact dry-run. Changes in
construction semantics require a new revision attachment; VMs already created never implicitly change recipes.
Source existence does not verify assets or govern third-party rights. Apply [0071](0071-separate-technical-development-and-licensing.md)
and [0072](0072-browser-hardware-launch-eligibility.md).

## Consequences

Independent implementations can share the [schema, semantics and vectors](../browser-emulation/b4-r1/machine-construction-definition.md).
An unknown value stops projection or validation instead of collapsing to a generic recipe. No release, ABI,
migration, launch route, availability, policy or data is changed in B1. See the
[runtime handoff](../browser-emulation/b4-r1/runtime-interoperability.md) and
[future attachment design](../browser-emulation/b4-r1/b3-crosswalk-and-migration.md).
