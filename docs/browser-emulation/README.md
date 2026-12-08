# Browser emulation

**B0.5 is approved and closed. B1 is implemented, pending owner acceptance.** See the
[B1 completion report](b1-completion-report.md) for historical implementation evidence and disposable tests.
Use the [B1-R1 MARS runbook](b1-r1-mars-fixture-runbook.md) for the remaining owner fixture acceptance and the
[B1-R1 report](b1-r1-completion-report.md) for validation. The
[development and runtime delivery workflow](development-and-runtime-delivery-workflow.md) records the
approved environment split and future independent fork releases ([ADR 0070](../decisions/0070-browser-runtime-release-delivery.md)).
Browser execution is not implemented. No deployment is asserted and the qualification register is unchanged.

1. Start with the [executive summary](architecture/00-executive-summary.md), [approved decisions and engineering gates](architecture/14-open-decisions-and-risks.md), and [closeout report](b0-5-closeout-report.md).
2. For design: [existing architecture](architecture/01-existing-architecture-assessment.md), [target](architecture/02-target-architecture.md), [unified VM](architecture/03-unified-vm-domain-model.md), [runtime](architecture/04-runtime-and-adapter-architecture.md), [hardware/firmware/templates](architecture/05-hardware-firmware-and-disk-templates.md), [software/media](architecture/06-software-and-media-catalog.md), [storage](architecture/07-browser-storage-and-persistence.md), [API/security](architecture/08-api-identity-and-security.md), [frontend](architecture/09-frontend-and-workbench-integration.md), [operations](architecture/10-deployment-and-operations.md), [data model](architecture/11-data-model-and-migration-strategy.md).
3. For implementation: the [authoritative roadmap](architecture/12-implementation-roadmap.md), [B1 handoff](b1-implementation-handoff.md), [Workbench D1–D11 and addendum](workbench-design/README.md), and [authoritative qualification register](qualification/outstanding-qualification-register.md).
4. For audit: [decision register](architecture/13-architecture-decisions.md), [requirements traceability](architecture/15-requirements-traceability.md), [source map](architecture/17-source-reference-map.md) and [historical source baseline](architecture/source-baseline.json).

Accepted ADRs: [0067 dual execution](../decisions/0067-dual-vm-execution-model.md), [0068 private first](../decisions/0068-private-first-browser-execution.md), [0069 explicit persistence](../decisions/0069-explicit-browser-media-persistence.md). **S** inspected source/artifact; **R** prior report/test (not rerun); **O** owner-verified; **P** approved design direction or proposed implementation detail, not an implemented result; **A** assumption; **U** unverified or missing. Historical paths are provenance, not runtime dependencies.
