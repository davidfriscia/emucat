# B5c.3 — Deployment assessment and policy

The [B5c.2 runbook](b5c2-mars-runbook.md) was designed to deliver an exact immutable release, not
to define the permanent operating model. [B5b.1](../b4-r1/b5/b5b1-completion-report.md) added
configuration reconciliation; [B5c.1](b5c1-non-volatile-state-persistence-completion-report.md)
introduced schema `0033_browser_nvram` and a second ABI 3 release. On those baselines, the host
already had an exclusive deployment lock, an approved-commit guard, runtime verification, paired
backup, schema-gated rollback and the separately authenticated qualification APIs. The automation
uses those components rather than introducing a second deployer.

| Activity                   | Purpose and earlier implementation                                                                      | Disposition in a managed update                                                                                                                                                                                         |
| -------------------------- | ------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Fetch and confirm revision | Windows clean checkout plus MARS check/fetch and manually compared SHAs                                 | **Mandatory, automated.** One configured remote/branch, exact approved tip, installed release ancestry. Windows checkout eliminated.                                                                                    |
| Tooling update             | Temporary full `git archive`, root install, rebuilt/restarted systemd service and manually checked help | **Conditional, automated** for a changed CLI Git tree. **Explicit** for systemd, host layout or service-program changes.                                                                                                |
| Build                      | On-host production images under the approved revision                                                   | **Mandatory, retained.** Compiled ahead of downtime; available completed images can be reused on resume.                                                                                                                |
| Tests                      | Docker verify targets if enabled by the host; development testing separate                              | **Mandatory when host verification is enabled.** Report the configured skip; owner acceptance remains separate.                                                                                                         |
| Runtime                    | Windows and MARS acquisition, then manually compared hashes and headers                                 | **Conditional, automated.** No duplicate Windows acquisition. Use existing immutable pin verifier and verified cache; check served manifest independently.                                                              |
| Backup                     | Manual checkpoint plus another inside `update`, final checkpoint, required off-host copy                | **Mandatory, automated:** one quiescent managed checkpoint. **Redundant** duplicate and final baseline copies. **Optional** off-host copy or post-change checkpoint, especially before a data recovery cutover.         |
| Backup integrity           | Owner parsed file names, ran checksums and inspected TAR/GZIP                                           | **Mandatory, automated.** Verify exact set, inventory, release association, checksums and archive integrity. This is not restorability.                                                                                 |
| Disposable restore         | Restore a second database and separate media directories on each rollout                                | **Conditional.** Optional in MARS; mandatory for production schema or declared persistent-layout change. Explicit `--restore-image mariadb:MAJOR.MINOR.PATCH`.                                                          |
| Migration                  | Forward-only production runner inside an application image                                              | **Conditional execution.** Run the existing migration command; it does not apply anything when current. Refuse uncertain or incomplete prior migrations on resume.                                                      |
| Configuration and writers  | Owner coordinated VPS maintenance and switched Server persistence off/on with `reconfigure`             | **Mandatory local quiescence, automated.** Stop API, which holds all regular application writers. Keep configuration unchanged; no VPS or Server flag toggles. Finish active Workbench saves/transfers first.           |
| Container replacement      | `docker compose up --wait`, existing image checks                                                       | **Mandatory, automated.** Only after the checkpoint, migration and requested publication.                                                                                                                               |
| Qualification              | Manual census, checksum, dry run, publish and repeat verification (each login)                          | **Conditional, automated.** Raw artifact identity plus exact package, attachment, revision and evidence checks. One temporary authenticated session; no repeated approval or SQL writes outside the existing publisher. |
| Health and ingress         | Manual `curl`, `jq`, CSP interpretation, plus existing health and WebSocket smoke                       | **Mandatory, automated** for enabled origins. Verify readiness, schema, image revisions, active services, CSP, immutable cache, origin isolation, method/route rejection and no runtime cookies.                        |
| Recovery and rollback      | Existing release and data restore procedures                                                            | **Conditional and explicit.** Resume an interrupted operation or use `rollback-app` for a compatible schema; never automatically undo publication, overlay data or clear OPFS.                                          |
| Admin update               | Confirm shown commit; same host CLI through the protected socket                                        | **Optional, retained** for normal application-only updates when no CLI bootstrap, private input, or risk override is needed.                                                                                            |

## Test and production

| Change                 | MARS (`test` / `develop`)                                                                               | MOON (`production` / `main`)                                                               |
| ---------------------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Application only       | Approved exact commit; verified checkpoint and postflight                                               | Same, no routine restore requirement                                                       |
| Runtime pin            | Verified acquisition/cache and separate internal/public origin checks; pinned previous runtime retained | Same; the existing VPS digest policy may need an explicit one-time or per-pin owner action |
| Qualification          | Descriptor, private package when applicable, exact dry run/publication and verification                 | Same; no authorization to reuse a MARS-only fixture                                        |
| Database schema        | Forward-only; checkpoint and optional disposable restore                                                | Forward-only; matching disposable restore before migration                                 |
| Persistent data layout | Declare via `--persistent-storage-change`; matched checkpoint and optional restore                      | Declare via `--persistent-storage-change`; matching disposable restore before cutover      |
| Infrastructure         | Changes to Compose/Nginx/container definitions require `--allow-infrastructure` after review            | Same; external modifications and destructive actions are separate owner operations         |

The policy uses Git, the migration directory and installed metadata, not a rules engine. Review
persistent formats even when they change without migrations or a new mount. `--yes` is an explicit
non-interactive approval, not the default. Do not override a detected risk just to make a run pass.
Host configuration and access stay owner-managed. Windows Agent deployment is a separate decision.

## VPS reverse proxy

Keep the dedicated vhosts and fixed upstream per ABI. The [container template](../../../deploy/nginx/browser-runtime.conf.template)
matches exactly one verified archive digest plus the fixed filename list, permits GET/HEAD only
for those files, has no API upstream, sets immutable successful responses and no-store on other
responses, and emits app-only `frame-ancestors`. The application origin separately permits only the
two configured runtime origins in `frame-src`. Keep `Cookie` and `Authorization` cleared at the
runtime proxy and do not copy application cookies to runtime vhosts. Health is not exposed by
the public host. Never substitute an application fallback for an unknown asset or `/api/`.

MARS can retain its stable proxy if that isolation remains in force. MOON's digest allowlist is
defense in depth: removing it makes allowed bytes depend on the correct fixed runtime upstream and
its exact-match template rather than on two separate lists. Prefer a stable MOON vhost only after
the owner independently verifies isolated upstreams, stripped headers, blocked methods/negative
paths, immutable cache and both the new and rollback pins. Do not drop the existing list based solely
on a disposable proxy rehearsal; no VPS configuration is modified by the tool. If retaining MOON's
list, add the next pinned digest explicitly, keep the rollback digest, edit with `sudo vim`, then
run `sudo nginx -t` before reloading. Runtime readiness and rollback are verified on the host;
an external proxy or CDN change is never inferred from container success.
