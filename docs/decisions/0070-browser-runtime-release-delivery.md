# 0070 — Deliver pinned browser runtimes independently of EmuCat

**Status:** Accepted by the project owner in B1-R1. Delivery implementation is deferred to separately
authorized B2 work.

The private-import and readiness language below is partially superseded by
[0071](0071-separate-technical-development-and-licensing.md). The runtime delivery decision is unchanged.

## Context

EmuCat and the PCjs fork evolve independently. An application Git revision must not implicitly select
an emulator branch or require building the engine on the integration server. The B1 synthetic fixture
does not need an engine or media. The owner uses MARS, not a second Windows installation, for manual
integration and acceptance.

## Decision

- Keep independent Git repositories; version and automate PCjs builds and release packaging in the fork.
  EmuCat owns the Workbench, engine-independent contract, application-side adapter, authorization and deploy
  orchestration. The fork owns engine-specific compiled hooks and runtime-side bridge/bootstrap.
- Publish immutable, manifest-bearing artifacts as releases of the PCjs fork. Pin the explicit release,
  expected digest and compatibility in the EmuCat revision. EmuCat deployment acquires and validates the
  pinned artifact before activation. Never resolve `latest` or silently substitute another runtime.
- Keep firmware, guest software, persistent media and owner data outside application/engine source, software
  releases and images. Initially import only the rights-cleared B2 slice into managed storage; no Workbench
  SSH/SFTP dependency. Existing isolated-origin and explicit-save rules remain in force.
- Windows hosts development and automated checks, including disposable MariaDB. MARS is the primary
  manual integration and acceptance environment; it may contain only the specifically authorized B1-R1
  synthetic fixture under its [runbook](../browser-emulation/b1-r1-mars-fixture-runbook.md). This supersedes the
  earlier restriction to disposable-only B1 fixture acceptance for that one MARS record. MOON remains
  approved production only and is excluded from the exception.

## Consequences

Release readiness depends on verified build provenance, artifact access, compatibility, isolation and
explicit media rights. Retain the verified runtime for each supported app rollback target. Fail an update
before switching the previously valid runtime if artifact acquisition fails. The
[workflow](../browser-emulation/development-and-runtime-delivery-workflow.md) records the B2 implementation
proposal. [0067](0067-dual-vm-execution-model.md), [0068](0068-private-first-browser-execution.md) and
[0069](0069-explicit-browser-media-persistence.md) are unchanged.
