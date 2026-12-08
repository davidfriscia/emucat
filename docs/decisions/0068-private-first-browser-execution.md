# 0068: Browser execution is owner-only in the first release

**Status:** Accepted (B0.5 closeout, OD-2 / AD-08). This policy is not a release or blanket asset distribution clearance.

[0071](0071-separate-technical-development-and-licensing.md) partially supersedes the rights-check
language below for ordinary private technical use. Owner-only execution and the public access
boundary are unchanged.

## Context

A catalog card or screenshot can be public without exposing a disk, ROM or installation medium. A browser can extract any bytes delivered to it.

## Decision

Use existing EmuCat user sessions. Initially only the VM owner may open its Workbench, execute it or retrieve private VM bytes. Library permissions and asset rights still apply; an admin role alone confers no other owner's private execution or byte access. The owner may explicitly publish an authorized new master according to [0069](0069-explicit-browser-media-persistence.md); public visibility never grants that permission. Public catalog and screenshot rules remain unchanged.

Public visibility does not grant Workbench access, execution, private disk/firmware bytes, installation media or master publication. Do not deliver third-party assets without separately established permission for the exact use and recipients. Public execution is deferred to B6 and requires separate product, security and asset distribution approval.

## Rationale and consequences

Enforce owner, resource and rights checks at the API, not in the router alone. Keep credentials and the authenticated API out of the runtime origin. B1 verifies owner/other-user/admin/anonymous behavior on synthetic metadata; B2/B3 qualify isolation and authorized assets; B6 is a separate decision gate. [0007](0007-local-authentication.md), [0008](0008-public-reads-and-media-lifecycle.md) and [0036](0036-vm-level-publication.md) are not superseded; their public catalog and image rules do not apply to execution or media bytes. See [handbook §22](../emucat-project-handbook.md#22-architectural-guardrails).
