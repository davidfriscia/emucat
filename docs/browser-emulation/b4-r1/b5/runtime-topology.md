# Runtime topology

Keep the [B4.2 separate-origin decision](../b42/runtime-origins.md). Legacy ABI 1/2 use
the existing runtime service and explicit legacy pin; ABI 3 has a separate optional service,
origin, and verified pin. Each service serves one immutable digest and a narrow allowlist.
This preserves existing URLs and gives the ABI 3 pin an independent activation/rollback
boundary. Existing sessions do not silently downgrade if their runtime is unavailable.

A digest path identifies bytes but does not isolate two documents on the same browser
origin. The frames need scripts and `allow-same-origin`, and the runtime Nginx policy permits
same-origin scripts. Co-hosting different bridges under one origin would give them shared
origin privileges; separate MessagePorts and exact digest URLs do not remove that coupling.
No shared-origin design was activated. Reconsider only with a separately evaluated
origin-isolation design and simultaneous-frame, cache, routing, and rollback evidence.

The local candidate ran through actual Nginx HTTPS with exact frame ancestry, digest
paths and immutable caching, via Chromium; a separate Workbench test used the authenticated
application flow with a loopback HTTP parent and HTTPS runtime. Managed dual-overlay
pairing is exercised by the deployment harness, not by a live MARS install. Do not assume
simultaneous production legacy pins, MARS TLS ingress, or matched rollback were verified.

MARS needs one additional owner-provisioned TLS hostname and distinct loopback ingress
for ABI 3. It must not serve application APIs, credentials or private media. Preserve the
legacy vhost and route; configure the exact app origin in `frame-ancestors` and only the
runtime origins in the app's `frame-src`. Verify exact digest HTML/manifest and missing
paths, and confirm that request cookies are not sent from Chromium. See the
[preflight runbook](mars-deployment-runbook.md).
