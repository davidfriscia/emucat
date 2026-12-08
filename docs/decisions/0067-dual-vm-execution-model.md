# 0067: One catalog, two execution models

**Status:** Accepted (B0.5 closeout, OD-1 / AD-01). This is approved future architecture, not released functionality or authorization to implement B1.

## Context

The current system runs 86Box, QEMU and VirtualBox through the Windows Agent. Browser emulation needs a different execution path, not another catalog or a change to the Agent protocol.

## Decision

Keep one catalog, immutable VM identities, existing authentication and the shared screenshot gallery. Extend the catalog identity with a browser execution discriminator and a browser-specific configuration record; do not widen native contracts. Native VMs keep the existing identity, registration, execution, archive, restore, synchronization and authorization semantics. The agent alone runs native emulators and builds native command lines. Neither server nor browser supplies native commands, executable paths or arguments.

Browser VMs run entirely inside the EmuCat Workbench using a dedicated runtime origin (PCjs first; v86 is future). The API serves definitions and authorized data; it never launches an emulator. Browser execution never uses the Windows Agent, native archive/SFTP repository, relay or native session/version workflows.

## Rationale and consequences

A common catalog and gallery avoid duplicate identity and publication logic. A separate browser subtype and typed boundary make native regressions testable. B1 verifies native isolation and catalog identity compatibility, B2 adds the isolated PCjs adapter, and B7/B8 separately qualify v86. See the [roadmap](../browser-emulation/architecture/12-implementation-roadmap.md).

This supersedes only the blanket browser-execution prohibition in [handbook §22](../emucat-project-handbook.md#22-architectural-guardrails). [0012](0012-direct-agent-repository.md), [0028](0028-launcher-architecture.md), [0033](0033-remote-execution-modes.md), [0045](0045-virtualbox-masters-and-local-execution.md) and [0055](0055-server-repository-access.md) remain in force for native execution and repositories. [0004](0004-schema-invariants.md) and [0048](0048-master-and-snapshot-lifecycle.md) continue to govern native versions.
