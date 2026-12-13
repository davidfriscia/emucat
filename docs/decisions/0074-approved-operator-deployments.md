# 0074 — Approved operator deployments reuse the host tooling

**Status:** Accepted for B5c.3. Partially supersedes [0034](0034-deployment-and-admin-updates.md):
the ordinary owner CLI can refresh its CLI bundle, and managed deployments with an incomplete
activation do not automatically roll back. The independent deployment service and browser trust
boundary remain unchanged.

## Decision

- `sudo emucatctl update --expect FULL_SHA` may replace the CLI bundle with that exact configured
  branch tip. The root-owned selection is atomic; complete older bundles remain available for
  tooling recovery. The deployment account fetches and exports; no Git hook, arbitrary ref or
  executable from a mutable checkout becomes root tooling. `install` remains explicit for the
  systemd unit, deployed service program and host-layout changes.
- Use the common lock and the existing update stages. Build and verify before downtime. Stop the
  public API from the paired checkpoint through migrations and optional qualification. A temporary
  Compose run serves qualification only on its own loopback and reuses existing administrator
  authentication, transactional publication and audit. Neither `app.env` nor the Server persistence
  switch is changed. Ingress starts for postflight only after those writes finish.
- Make one pre-update checkpoint, verify its integrity and keep the release association. A
  disposable restore is optional in test and for ordinary production changes, required for
  production schema or declared persistent-layout changes. An integrity check is not a restore.
- A release can declare a private artifact SHA-256 and the expected revision impact and new
  scopes without storing the evidence. The owner approves the commit and plan once; the exact
  authoritative dry run controls publication. An ambiguous response is resolved by verification,
  not a second blind publish. An unchanged descriptor and pin with an installed receipt do not
  require replaying an old private package.
- Track unfinished maintenance in the same state directory as the operation events. Resume the
  same target and preserve its checkpoint. Never automatically undo database, media or
  qualification state. Owner application rollback remains schema-gated; full data recovery
  restores a matched set into clean targets before a deliberate cutover.

## Consequences

There is no new service, deployment API permission, persistent container, data model, runtime
format or Agent protocol. The web update keeps its fixed expected-commit interface for ordinary
updates; tooling changes, private packages and explicit high-risk approvals use the owner CLI.
Owners remain responsible for finishing active work, significant infrastructure changes, protected
configuration backup and functional acceptance. The existing immutable runtime and catalog
eligibility decisions ([0070](0070-browser-runtime-release-delivery.md),
[0072](0072-browser-hardware-launch-eligibility.md)) still govern.
