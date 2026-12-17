# 0072 — Separate browser hardware qualification from launch eligibility

**Status:** Accepted in the project owner's B4 brief. This decision is not evidence of implementation or qualification.

[0076](0076-generated-browser-hardware-and-firmware-library.md) partially supersedes the exact-review requirement for future generated configurations only. Historical tuple launch is unchanged.

## Decision

An explicit hardware tuple can be **Validated**, **Experimental**, **Inventoried** or
**Unsupported**. Validated and Experimental tuples can be eligible to create and run a private
browser VM. Experimental status must be visible before creation and on the VM; it is neither an
override nor a certification. Inventoried and Unsupported tuples cannot launch. A successful
boot alone does not change qualification; retain the evidence, its scope and whether it came
from a test or the project owner.

Check technical eligibility independently: an exact supported runtime and adapter, a
representable machine, verified firmware and valid controller, slot and media geometry.
Report structured reasons for rejection. The Creator can inspect unavailable published
configurations, but it cannot create from them. Retirement prevents new use of a revision
without silently changing the hardware bound to existing VMs. A withdrawn dependency or a
runtime incompatibility prevents launch, not by rebinding the VM but by explaining the block.

Create an owner-private catalog identity and its exact revision, tuple and logical slot
selection atomically. An empty slot is different from a selected blank disk template. Do not
reconfigure existing bindings in place. Blank disks have exact geometry and no partition or
filesystem. Their contents are volatile in B4, as are all guest changes.

## Relationship to earlier decisions

This supersedes the validated-only Creator rule in the
[B0.5 hardware design](../browser-emulation/architecture/05-hardware-firmware-and-disk-templates.md)
and the corresponding B4 launch restriction in the
[roadmap](../browser-emulation/architecture/12-implementation-roadmap.md).
[0067](0067-dual-vm-execution-model.md), [0068](0068-private-first-browser-execution.md),
[0069](0069-explicit-browser-media-persistence.md), [0070](0070-browser-runtime-release-delivery.md)
and [0071](0071-separate-technical-development-and-licensing.md) otherwise stand. Neither public
execution nor disk persistence is authorized by this decision.
