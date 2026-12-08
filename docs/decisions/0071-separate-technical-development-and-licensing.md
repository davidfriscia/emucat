# 0071 — Separate technical development and licensing responsibilities

**Status:** Accepted by the project owner on 2026-12-08. Applies to all EmuCat contributors and coding agents.

## Decision

EmuCat is a general-purpose platform for cataloging, managing and running emulated machines.
Technical development includes designing features and integrating engines; handling firmware, ROM,
BIOS, operating systems and disk images; importing, exporting, storing and transferring user content;
checking format, integrity, compatibility and security; and configuring, deploying, testing and
documenting the system. Project-owner instructions and agent work in this area are technical.

The applicable terms and law, not EmuCat, govern the use, reproduction and distribution of
third-party content. A technical instruction, implementation, milestone approval or owner
declaration neither grants nor verifies or certifies a license. Refer to the relevant rights
holders' applicable terms; do not infer or assign undocumented rights or a license. Flag concrete
conflicts with known terms, applicable obligations or documented restrictions without turning
ordinary technical work into legal certification.

Do not independently introduce legal approvals, ownership declarations or rights attestations as
routine prerequisites for development, private import or testing with user-supplied content. Do not
ask the owner to repeat declarations for that work. Keep existing declarations and historical evidence
as records of what was stated or done, not as license evidence. This decision does not authorize
public serving, redistribution or inclusion of user media in project artifacts.

Authentication, application authorization (including owner, resource and environment checks),
visibility, isolation, format and safety limits, integrity, and separation of application code,
runtime, firmware and user content remain in force. An explicit product restriction on access or
distribution is distinct from an assertion of legal rights. Preserve the approved trust boundaries,
immutable assets and separate media delivery. Continue to comply with applicable obligations for
the code and artifacts EmuCat actually distributes, including license and notice requirements.

## Relationship to earlier decisions

Partially supersedes [0068](0068-private-first-browser-execution.md) and
[0070](0070-browser-runtime-release-delivery.md): an API “rights check,” “rights-cleared” private
import or “explicit media rights” readiness gate must not be read as a duty for EmuCat or its
agents to collect or certify legal claims for ordinary private technical use. Enforce documented
product restrictions and application permissions at the API; retain the owner-only policy,
runtime pinning, separate managed storage, MARS scope and exclusion of MOON from the fixture
exception. [0067](0067-dual-vm-execution-model.md) and
[0069](0069-explicit-browser-media-persistence.md) are unchanged. Public browser execution remains
out of scope absent its own decision; private access never implies permission to redistribute.

The B0.5 design for [runtime delivery](../browser-emulation/architecture/04-runtime-and-adapter-architecture.md),
[hardware and firmware](../browser-emulation/architecture/05-hardware-firmware-and-disk-templates.md),
[software and media](../browser-emulation/architecture/06-software-and-media-catalog.md),
[API access](../browser-emulation/architecture/08-api-identity-and-security.md) and
[qualification](../browser-emulation/architecture/14-open-decisions-and-risks.md) (including the
[roadmap](../browser-emulation/architecture/12-implementation-roadmap.md) and
[decision register](../browser-emulation/architecture/13-architecture-decisions.md)), and the
[delivery workflow](../browser-emulation/development-and-runtime-delivery-workflow.md), proposed
rights status, approval, or rights-based availability alongside provenance and technical access
controls. Preserve that design evidence. Do not carry generic rights attestations or mandatory
rights-status gates forward as ordinary private-ingest or launch requirements. Provenance can be
recorded without a declaration; known, documented restrictions can still be enforced as such.

## B2 implementation gap and recommended follow-up

The bullets below describe the B2 baseline. Migration `0024_browser_reference_optional_declaration`
and the reference CLI's v2 format implement the versioned follow-up: new preparation requires only
the three pinned input files and an output path. Verification still accepts v1 explicitly; package
digests and stored v1 declaration references remain unchanged. The import command and MARS scope
are unchanged.

- `apps/api/src/browser-workbench/reference-cli.ts` requires approver, date and reference in
  `prepare`. `reference-package.ts` requires a nonempty `rights` record and the
  `private-browser-serving` purpose when preparing or verifying package v1. These check input
  shape and presence, not whether any right exists. The B2 runbook takes the same fields for v1.
- `apps/api/migrations/0023_browser_reference_workbench.sql` requires `rights_reference`.
  `reference-store.ts` stores it, checks it for an exact retry, and selects it on lookup.
  `routes/browser-workbench.ts` enforces session, private VM ownership, binding and media integrity;
  it does not make a license determination from that reference.
- In a separately authorized change, make new attestation-free packages possible with a versioned
  format and retain explicit v1 verification for existing packages. Make declaration metadata
  optional for new bindings through a forward-only migration; retain existing values and
  avoid silently rewriting historical packages or their digests. Preserve deterministic retries
  and prohibit replacement by a different binding. Align CLI, tests, runbook, backups and deployment
  compatibility as part of that change; avoid adding a replacement mandatory “provenance” field
  that serves only as a legal gate.
- Retain the exact supported inventory, shape/geometry and digest checks, MARS-only import,
  schema and runtime pairing, private ownership, feature flag, safe storage, and backup semantics.
  Qualify new imports and v1 retries, populated upgrades, rejection of tampered or out-of-scope
  inputs, and unchanged anonymous/non-owner/feature-off behavior before retiring the old procedure.

This record changes governance only. It does not change the deployed v1 package contract, edit
an applied migration, or authorize implementation of a later milestone.
