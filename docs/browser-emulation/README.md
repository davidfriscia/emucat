# Browser emulation

**B0.5 is closed. B1 and B1-R1 are complete for purposes of proceeding to B2.** The
[B1](b1-completion-report.md) and [B1-R1](b1-r1-completion-report.md) reports retain their historical
evidence and outstanding checks. For the isolated PCjs Workbench, use the [B2 status and evidence](b2-completion-report.md)
and [MARS deployment and acceptance runbook](b2-mars-deployment-and-acceptance-runbook.md).
Local implementation or synthetic evidence does not imply a published runtime or a completed MARS deployment.
For the B3 libraries, see the [qualification status](b3-completion-report.md),
[PCjs package and import](b3-pcjs-library-import.md), and
[MARS runbook](b3-mars-deployment-and-acceptance-runbook.md).
The [development and runtime delivery workflow](development-and-runtime-delivery-workflow.md) records the
approved environment split and independent fork releases ([ADR 0070](../decisions/0070-browser-runtime-release-delivery.md)).
Read the B0.5 design and legacy B2 import procedure in light of
[ADR 0071](../decisions/0071-separate-technical-development-and-licensing.md); the original
qualification evidence and the current v1 package requirements are not changed by that record.

1. Start with the [executive summary](architecture/00-executive-summary.md), [approved decisions and engineering gates](architecture/14-open-decisions-and-risks.md), and [closeout report](b0-5-closeout-report.md).
2. For design: [existing architecture](architecture/01-existing-architecture-assessment.md), [target](architecture/02-target-architecture.md), [unified VM](architecture/03-unified-vm-domain-model.md), [runtime](architecture/04-runtime-and-adapter-architecture.md), [hardware/firmware/templates](architecture/05-hardware-firmware-and-disk-templates.md), [software/media](architecture/06-software-and-media-catalog.md), [storage](architecture/07-browser-storage-and-persistence.md), [API/security](architecture/08-api-identity-and-security.md), [frontend](architecture/09-frontend-and-workbench-integration.md), [operations](architecture/10-deployment-and-operations.md), [data model](architecture/11-data-model-and-migration-strategy.md).
3. For implementation: the [authoritative roadmap](architecture/12-implementation-roadmap.md), [B1 handoff](b1-implementation-handoff.md), [Workbench D1–D11 and addendum](workbench-design/README.md), and [authoritative qualification register](qualification/outstanding-qualification-register.md).
4. For release: start with the [B5g.4 production-consolidation assessment](production-consolidation/README.md), including the owner census handoff and target-bound cumulative deployment format. The [prior MOON readiness handoff](production/README.md) is historical and has older release baselines.
5. For audit: [decision register](architecture/13-architecture-decisions.md), [requirements traceability](architecture/15-requirements-traceability.md), [source map](architecture/17-source-reference-map.md) and [historical source baseline](architecture/source-baseline.json).

## B4 guides

- **Users:** [Create a private browser VM](b4/vm-creation.md) and [troubleshoot a launch](b4/troubleshooting.md).
- **Administrators:** [Manage profiles, firmware and reviews](b4/profile-administration.md) using the [compatibility matrix](b4/compatibility-matrix.md).
- **Developers and coding agents:** [Hardware model](b4/hardware-model.md) and [dynamic runtime architecture](b4/runtime-configuration.md).
- **Release and operations:** [qualification evidence](b4-completion-report.md) and [MARS deployment and acceptance](b4-mars-deployment-and-acceptance-runbook.md).
- **Assessment:** [B4-R1-A PCx86 native construction and hardware enablement](assessments/b4-r1/README.md) compares the pinned repositories and proposes a follow-on architecture; it does not describe shipped capabilities.
- **Offline construction:** [B4-R1-B1 completion and handoff](b4-r1/completion-report.md) links the PCx86 v2 contract, compiler, test vectors, inventory projection and dry-run crosswalk. It does not change runtime launch or qualification.
- **Generic ABI 3 application integration:** [Implementation, import, and optional activation](b4-r1/b42/implementation.md), [runtime origin decision](b4-r1/b42/runtime-origins.md), [acceptance matrix](b4-r1/b42/acceptance-matrix.md), [verification report](b4-r1/b42/completion-report.md), [coverage data](b4-r1/b42/coverage.json), and [B5 Windows/MARS handoff](b4-r1/b42/reconciliation-handoff.md). Production activation and qualification are separate from integration evidence.
- **ABI 3 B5 qualification and readiness:** [Candidate build, historical reconciliation, real-media evidence, and MARS gates](b4-r1/b5/README.md). This is a partial delivery, not production availability.
- **B5b persistence:** [Storage model](b4-r1/b5/b5b-server-persistence.md),
  [HDD capacity](b4-r1/b5/b5b-hdd-capacity-assessment.md), and
  [verification and MARS runbook](b4-r1/b5/b5b-completion-report.md).
- **B5c.1 NVRAM:** [Selective CMOS evidence, immutable runtime, and owner rollout](b5c/b5c1-non-volatile-state-persistence-completion-report.md).
  The existing b41 runtime remains disk-only.
- **B5c.2 DeskPro 386:** [exact hardware, floppy and battery-state evidence](b5c/b5c2-deskpro-expansion-report.md)
  and the [MARS deployment and recovery runbook](b5c/b5c2-mars-runbook.md).
- **B5d/B5e Software Library:** [filesystem and recovery model](b5d-b5e/filesystem-library.md),
  [B5d report](b5d-b5e/b5d-report.md), [B5e report](b5d-b5e/b5e-report.md),
  [integrated validation](b5d-b5e/integrated-validation.md) and [owner rollout](b5d-b5e/rollout.md).
- **B5e.1:** [Media Browser, iconography, validation and owner acceptance](b5d-b5e/b5e1-media-browser.md).
- **B5e.2:** [Classic Motif fidelity, verification and owner rollout](b5d-b5e/b5e2-completion-report.md)
  and [D11-R1 shared chrome and before/after comparison](workbench-design/d11-r1-classic-motif.md).
- **B5e.3:** [Taskbar polish, comparison, and owner rollout](b5d-b5e/b5e3-completion-report.md).
- **B5f:** [Floppy capability assessment, exact COMPAQ case, and full hardware census](b5f/b5f-completion-report.md). No deployment or capability change.
- **B5f.3:** [DeskPro hardware and enhanced keyboard implementation](b5f/b5f3/b5f3-completion-report.md), including exact catalog scopes and activation gates.
- **B5f.3-R1:** [Two-level Creator and DeskPro HDD parity](b5f/b5f3-r1/completion-report.md), with [hardware scope](b5f/b5f3-r1/hdd-compatibility.md) and [MARS deployment](b5f/b5f3-r1/deployment-runbook.md).
- **B5f.4:** [Enhanced keyboard and ABI 3 consolidation](b5f/b5f4/completion-report.md), with [owner acceptance](b5f/b5f4/owner-acceptance.md) and [MARS update](b5f/b5f4/mars-runbook.md).
- **B5f.4-R1:** [Hardware-specific Virtual Keyboard](b5f/b5f4-r1/completion-report.md), including capability boundaries, Chromium comparison, and the MARS app-only update.
- **B5f.5:** [Sound Blaster](b5f/b5f5/audio-report.md), [ATAPI and ISO catalog](b5f/b5f5/optical-report.md), [integrated validation](b5f/b5f5/integrated-validation.md), and the [single MARS update](b5f/b5f5/mars-handoff.md).
- **B5g.0:** [Extensible hardware assessment](b5g/README.md), including the fork-wide firmware census, ABI 3 probes, binding revision design, and Motif UX handover. This is not a deployment candidate.
- **B5g.1/B5g.2:** [Firmware Library](b5g/b5g1-completion-report.md), [construction foundation](b5g/b5g2-completion-report.md), [frontend API handover](b5g/frontend-integration-handover.md), [integrated evidence](b5g/integrated-validation-report.md) and [MARS rollout](b5g/mars-rollout.md). Generated VM execution is not enabled.
- **B5g.4-R2:** [Public Browser VM catalog and owner rollout](b5g/b5g4-r2-public-browser-catalog.md). Public viewing does not grant execution.
- **B5g.5a:** [Differential catalog assessment](b5g/b5g5a-differential-hardware-catalog.md), [structured source matrix](b5g/inventory/b5g5a-differential.json), and [NVRAM compatibility assessment](b5g/b5g5a-nvram-compatibility.md).
- **B5g.4-R3 / B5g.5b:** [Owner covers, hardware families, BIOS and video evidence](b5g/b5g5b-hardware-expansion.md) and [managed owner rollout](b5g/b5g5b-rollout.md). Storage, PCjr, additional peripherals and NVRAM expansion remain separate.
- **B5g.5b.1:** [Selective NVRAM candidate, evidence, and release boundary](b5g/b5g5b1-nvram-compatibility.md).
- **B5g.5b.1-R1b:** [Device-level NVRAM design and status](b5g/b5g5b1-r1b-device-nvram-implementation.md),
  [validation](b5g/b5g5b1-r1b-validation.md), and [rollout gates](b5g/b5g5b1-r1b-rollout.md).
- **B5g.5b.2a-B:** [Native Olivetti M24 / AT&T PC 6300 display](b5g/b5g5b2a-m24-implementation.md),
  [validation](b5g/b5g5b2a-m24-validation.md) and [rollout](b5g/b5g5b2a-m24-rollout.md).
  The existing CGA configurations are unchanged.

Accepted ADRs: [0067 dual execution](../decisions/0067-dual-vm-execution-model.md), [0068 private first](../decisions/0068-private-first-browser-execution.md), [0069 explicit persistence](../decisions/0069-explicit-browser-media-persistence.md). **S** inspected source/artifact; **R** prior report/test (not rerun); **O** owner-verified; **P** approved design direction or proposed implementation detail, not an implemented result; **A** assumption; **U** unverified or missing. Historical paths are provenance, not runtime dependencies.
