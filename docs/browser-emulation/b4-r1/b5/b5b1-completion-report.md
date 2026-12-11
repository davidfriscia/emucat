# B5b.1 — Deployment Tooling & Configuration Reload

## Status and scope

B5b.1 is an operator-tooling release candidate for owner acceptance on MARS. No deployment or
remote environment inspection was performed as part of this work. The accepted starting release
is `c1592b7df23fcd94a7a865ec93e9d2e41b06886a`. The release candidate is the commit that adds
this report; resolve it with `git log -1 --format=%H -- docs/browser-emulation/b4-r1/b5/b5b1-completion-report.md`
and verify it against the delivered SHA and `refs/heads/develop`.

The root cause is that Compose reads `env_file` while creating a container. `docker restart`
reuses the old container configuration; an already-healthy `update` at the same commit also
does not reconcile settings. `rollback-app` intentionally refuses the current release.
Application updates use the existing root-owned installed `emucatctl` through the deployment
service and do not install new tooling. The B5b commit already contains `gc-browser-media`.
No changes to EmuCat API or web behavior, migrations, runtime pins, private data/OPFS, native
archives, or Agent compatibility are part of B5b.1. The root README links to configuration
reload so the ordinary update presents a new commit without a dummy runtime feature.

## Implementation and failure behavior

`emucatctl reconfigure [api] [--yes]` uses the recorded installed commit, the same exclusive
lock as update and maintenance, the saved Compose definition/overlays, and local images/runtime
artifacts. It validates the effective API environment with the installed image's config parser
in a one-off container, without starting the API or touching MariaDB. Compose compares service
configuration and only recreates containers when its normal reconciliation calls for it.
`api` reconciles only that service; when its container changes, the existing web Nginx reloads
so its upstream resolves to the current API. The command checks all declared service health
results, Smoke/SPA/API/WebSocket ingress, running image revisions, and the installed runtime paths.

It does not fetch, build, pull images, back up, migrate, change runtime overlays, remove orphans,
or record a release transition. Failures before Compose reconciliation leave regular services
alone. Lock contention returns 75; missing release, invalid configuration/images/runtimes and
verification failures return nonzero. After reconciliation starts, a failure may leave services
using the new settings. No configuration rollback is attempted; restore the known previous file
and re-run the command. Compose/config diagnostics are not printed because they can contain
operator-supplied values. `status` and service logs are available for local troubleshooting.

The existing root install path remains the supported upgrade. It preserves current settings and
data, replaces the compiled service and `emucatctl`, refreshes the systemd unit and waits for the
socket. No privileged self-update or new browser action is introduced. There is no reliable upgrade
detector in old tooling; the runbook requires checking the installed help and comparing the
installed command to the verified release export. The normal application update follows only
after tooling installation.

## Validation and operator handoff

| Command                                                                                               | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ----------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm --filter @emucat/deployer test`                                                                 | 51 unit tests passed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `bash deploy/test/integration.sh`                                                                     | 61 passed; one skipped because it requires a root host running systemd. The Linux harness uses real Git and flock, a compiled deployment service, and fake Docker/curl/MariaDB clients. It covers the installed-release lock, preflight refusals, failure recovery, both pinned runtime overlays, install/reinstall preservation, status, update, backup and rollback.                                                                                                                                                                                                                                                                                                           |
| `bash deploy/test/compose-smoke.sh`                                                                   | 63 passed with real production API/web images, Docker Compose 5.7.0 and disposable MariaDB on Windows. The harness executes the real `cmd_reconfigure` and `compose_for` with fixture host settings (Git Bash lacks `flock`, covered by the Linux harness). Invalid API configuration kept the previous API. The flag transitioned `false → true → false`; the authenticated Server endpoint transitioned `404 → 200 → 404`. `reconfigure api` replaced only API, unchanged config replaced neither container, the image revision stayed fixed and persistent data survived. Both pinned runtime overlays are exercised in the Linux harness, not this two-container smoke test. |
| `pnpm -r check`, `pnpm -r build`, ESLint on changed tests, Prettier, and `bash -n` on changed scripts | Passed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |

See the [ordered MARS runbook](b5b1-mars-runbook.md) for protected backups, exact tooling export
and installation on the current B5b system, `reconfigure api`, frontend/CLI update, and distinct
config/tooling/application recovery. This changes neither the existing B5b paired backup layout
nor the schema; a normal application update still takes its required backup.
The installed four-container MARS reconfigure and subsequent normal update remain Product Owner
acceptance. This report does not certify MARS state or authorize a production deployment.
