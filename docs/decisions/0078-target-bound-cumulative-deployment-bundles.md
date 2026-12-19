# 0078 — Cumulative private deployment bundles are target-bound

**Status:** Accepted.

## Context

An approved production release may require several private, independently verified inputs that are
not present in Git: hardware imports, construction definitions, Firmware Library content and exact
runtime qualifications. Requiring intermediate application deployments to import those inputs
would expose production to partial catalog states. Copying an integration bundle made for MARS would
also weaken the production target boundary.

## Decision

- `emucatctl` supports one bounded cumulative deployment bundle for a single managed update. It binds
  the target environment and hostname, installed commit and schema baseline, release label, and the
  exact SHA-256 of every included private component.
- The release descriptor in the approved candidate commit binds the outer package and its component
  receipts. The owner separately approves the full candidate commit through `--expect`; the candidate
  SHA is not embedded in the package it approves.
- Hardware and construction inputs are optional, but the final catalog preflight must prove every
  qualification scope against the installed catalog or the supplied imports. Firmware reconciliation
  is optional only when no firmware input is needed. Qualification publication remains exact-runtime
  scoped and runs after catalog and firmware reconciliation.
- Build and read-only package verification precede the matched checkpoint and maintenance. Imports
  use existing idempotent APIs within the existing managed operation; they do not bypass the checkpoint,
  disposable restore gates, publication dry-run, operation state or recovery rules.
- The cumulative format is owner-CLI-only. It does not change database schema, Agent protocol, runtime
  delivery, Server persistence, or application-update service permissions. The existing MARS-only
  integration package remains test-only.
- Private firmware and package bytes remain outside Git. Technical release qualification does not
  grant or imply rights to third-party materials.

## Consequences

An owner can promote a candidate with one data-aware managed update without deploying intermediate
commits or manually replaying separate imports. A bundle is invalid on another host, environment,
release or baseline, and must be rebuilt if any approved component changes. Production readiness still
requires a populated disposable rehearsal and live owner census; the format itself does not establish
catalog compatibility or authorize a deployment.

This decision extends [0074](0074-approved-operator-deployments.md), [0076](0076-generated-browser-hardware-and-firmware-library.md),
and [0077](0077-generated-browser-hardware-revisions.md).
