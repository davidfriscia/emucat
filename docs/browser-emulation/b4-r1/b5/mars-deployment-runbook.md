# MARS deployment runbook

**Hold pending target evidence and final artifact acquisition.** The populated local
update and matched rollback passed with the B5.2 verifier-image fix; the 12 existing
exact qualification scopes are candidates for a controlled rollout, not approved
target eligibility. No final production download or current MARS census has been verified.
Use the [B5.2 decision](strategy-continuation-report.md) and [acceptance gates](acceptance-matrix.md)
before any explicitly authorized deployment.

## Preflight and matched backup

1. Establish the exact approved EmuCat commit (`develop`), verified PCjs production release
   URL/tag, archive and profile digests, and approved target-specific review package.
   Confirm that the final candidate has not changed since the qualifying run. Keep candidate
   and historical inputs as specified in [release](runtime-release.md) and
   [reconciliation](inventory-reconciliation.md); never publish private packages or evidence.
2. On MARS confirm the deployment layout and current release using the installed tooling.
   Historical, **not live-verified**: `/opt/emucat`, app `https://emucat-test.dfri.info` on
   ingress `8095`, legacy runtime `https://emucat-runtime-test.dfri.info` on `8094`. Confirm
   the database version, branch, storage, proxy Host routing and TLS, free space, previous
   images, and both runtime pin identities. The owner must select a free additional loopback
   port and separate TLS hostname for ABI 3. Do not change the legacy pin, proxy, or credentials.
3. Schedule a maintenance window and quiesce writes. Securely store the `status --json`
   output, protected configuration, exact released app/pins and matching
   SQL/browser-media backups. Follow [recovery](recovery-and-rollback.md) and verify restore
   to a disposable target before proceeding. Keep the legacy assets and old release images.

```bash
CTL=/opt/emucat/tooling/bin/emucatctl
sudo "$CTL" check
sudo "$CTL" status --json
sudo "$CTL" check-update --json
sudo "$CTL" backup
```

### Obtain the census without deploying

Before the maintenance window, the owner can check the **installed** CLI without
changing the host:

```bash
CTL=/opt/emucat/tooling/bin/emucatctl
sudo "$CTL" status --json
sudo "$CTL" help | grep -F export-browser-construction
umask 077
sudo "$CTL" export-browser-construction > mars-construction-census.json
test -s mars-construction-census.json && sha256sum mars-construction-census.json
```

Run the export only if help lists the command and `status` identifies a healthy,
matching deployed/running release. Discard output on any nonzero export status; transfer
only the successful census and its transport checksum through the existing private
channel. Do not send the environment, credentials, firmware or SQL dump.

If the installed wrapper is older but the **running, healthy MARS API image** already
contains the exporter, the wrapper's existing read-only operation can be run directly.
Use `sudo docker ps --filter label=com.docker.compose.service=api` to identify the correct
MARS Compose project and set `API_CONTAINER` to its exact container ID. Set `RUNNING_COMMIT`
from the matching managed status above, not from an image tag guess:

```bash
sudo docker exec "$API_CONTAINER" sh -eu -c \
  'test "$EMUCAT_BUILD_COMMIT" = "$1"; test -f dist/browser-construction/inventory-export-cli.js' \
  sh "$RUNNING_COMMIT"
umask 077
sudo docker exec "$API_CONTAINER" node dist/browser-construction/inventory-export-cli.js \
  > mars-construction-census.json
test -s mars-construction-census.json && sha256sum mars-construction-census.json
```

If the probe fails, stop; do not copy tools into the running container or substitute
the individual admin profile/API pages for a consistent census. A **pre-existing**
matched MARS backup may instead be restored by the owner to an isolated offline copy and
exported there using the already reviewed CLI, as in [recovery](recovery-and-rollback.md).
An offline backup snapshot is only as current as its backup; the actual deployment
still re-exports and dry-runs against the current target. No installed MARS version was
assumed or contacted during this work.

## Update and reconcile before publication

4. From a checkout of the approved EmuCat commit, run `sudo deploy/bin/emucatctl install`
   to install the matching managed tooling, then `sudo "$CTL" check`. Deploy the application
   and its existing forward-only migrations through `sudo "$CTL" update --expect "$APPROVED_COMMIT"`.
   The update runs its own backup and verified readiness. No B5 migration or Agent update
   is required; earlier migrations 0029/0030 apply only if not already present.
   The approved commit must include the root-owned verifier-directory permission fix
   `8839bdc`: an otherwise valid ABI 3 artifact cannot start with the older API image.
5. In a restricted directory create a fresh census `sudo "$CTL" export-browser-construction > snapshot.json`
   with `umask 077`. Transfer it privately. Dry-run with the actual target census (not local
   fixture data); review classifications, verify every to-be-attached asset and record the
   canonical `packageSha256`. Keep a fresh snapshot if another writer changes the census.
6. Transfer only the reviewed package through a trusted SSH/SCP channel with known host
   verification, private permissions and separate file SHA-256 validation. File SHA-256
   protects transport; `--expect` checks the **canonical package digest**. No B3 import
   is necessary when its receipt already matches. Import is transactional and repeatable:

```bash
sudo "$CTL" import-browser-construction --expect "$REVIEWED_PACKAGE_SHA256" < reviewed.json
sudo "$CTL" export-browser-construction > after-import.json
```

7. Verify the output census, import receipt, immutable old bindings, and media. Compare
   with the proposal; where snapshots diverge, regenerate and review instead of forcing
   an update. The importer does not persist L2/L3 evidence or enable launch. Prepare and
   inspect the [exact-scope review package](qualification-batch.md). Leave ABI 3 unavailable
   until evidence, explicit publication and eligibility approval are complete.

## Enable the released runtime, then approve exact scopes

8. Plan runtime activation as part of an approved release transition: a healthy update
   on the same commit is a no-op. If separating the import-only deployment from runtime
   activation, use a subsequent approved release with the intended configuration, or
   rehearse the documented matched release deployment strategy before the maintenance
   window. Do not improvise a force option.
9. Save the approved production pin in `/opt/emucat/config/browser-construction-runtime-pin.json`
   and set `BROWSER_CONSTRUCTION_RUNTIME_ORIGIN` to the owner-provisioned HTTPS hostname in
   `app.env`, with `BROWSER_EMULATION_ENABLED=true`. Set
   `EMUCAT_BROWSER_CONSTRUCTION_RUNTIME_PORT` in `deploy.env` if the default `8082` is
   unsuitable. It must differ from app/legacy ports. Configure the separate ingress
   following [the topology decision](runtime-topology.md). Pin acquisition and verification
   occur during `emucatctl update`; do not manually point at a preview or arbitrary tar.
   This is a three-origin deployment: `PUBLIC_ORIGIN`, existing `BROWSER_RUNTIME_ORIGIN`,
   and distinct `BROWSER_CONSTRUCTION_RUNTIME_ORIGIN`. Only the application origin serves API
   or credentials. Keep the two runtime vhosts on independent exact-digest routes.
10. Use `check`, then `update --expect` for the approved activation release. Verify
    `status`, app `/ready` through host HTTP and HTTPS, both exact runtime digest URLs,
    CSP, cookies, and a wrong digest refusal. Run the [owner checklist](mars-acceptance-checklist.md).
    Dry-run and explicitly approve the reviewed qualification batch on the same-origin admin API.
    Publish only the individually reviewed Hardware Library revisions and inspect exact eligibility,
    respecting Experimental vs Validated and the legacy bindings. Do not qualify a whole family.

On backup, migration, import, qualification or readiness failure, stop before opening
to users. Do not substitute a pin, downgrade a binding or edit the database manually.
Follow [the recovery guardrails](recovery-and-rollback.md).
