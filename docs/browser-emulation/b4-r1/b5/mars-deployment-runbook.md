# MARS deployment runbook

For the published B5.5 release, use the [final owner production handoff](production-handoff.md).
This document retains the B5.4 pre-publication census and rehearsal procedure.

**B5.4 status (historical): hold pending live preflight and final artifact acquisition.** The populated local
update and matched rollback passed with the B5.2 verifier-image fix. The actual
[MARS backup census](mars-offline-reconciliation.md) matches all 20 proposed scopes;
it is not current live eligibility. Confirm current inventory, actual firmware and all
three HTTPS origins before operational publication. No final release download is verified.
Use the [acceptance gates](acceptance-matrix.md) before any explicitly authorized deployment.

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

The B4 baseline `de2702f` and B4.2 baseline `117a96b` contain neither the managed export
command nor the API exporter. Both first appear in `2e1d431`. If the probe fails, do not
copy tools into the running container or substitute the individual admin API pages. Use
an **existing** MARS SQL backup; no new remote backup is needed for this step.

### Offline fallback for B4

Run the following in Bash on an **offline workstation with local Docker**, not on MARS.
Set `BACKUP` to the absolute path of the existing `emucat-db-*.sql.gz` and `WORK` to a
private existing writable directory. Set `IMAGE` to the locally built, fixed EmuCat API
image and `MARIADB_IMAGE` to the locally available matching MariaDB series (B4 rehearsal:
`mariadb:11.8`). If the API image is not available, build it from the verified local
EmuCat checkout before isolating the network:

```bash
IMAGE=emucat-api:b53-census
docker build --file deploy/docker/api.Dockerfile --target runtime --tag "$IMAGE" .
```

```bash
(
  set -euo pipefail
  umask 077
  docker image inspect "$IMAGE" "$MARIADB_IMAGE" >/dev/null
  test -s "$BACKUP"
  network="emucat-census-$$"
  db="${network}-db"
  export MARIADB_ROOT_PASSWORD="$(openssl rand -hex 24)"
  export DB_PASSWORD="$MARIADB_ROOT_PASSWORD"
  docker network create --internal "$network" >/dev/null
  trap 'docker rm -fv "$db" >/dev/null 2>&1 || true; docker network rm "$network" >/dev/null' EXIT
  docker run -d --name "$db" --network "$network" --env MARIADB_ROOT_PASSWORD \
    --env MARIADB_DATABASE=emucat_offline "$MARIADB_IMAGE" >/dev/null
  for ((i=0; i<90; i++)); do
    docker exec "$db" healthcheck.sh --connect --innodb_initialized >/dev/null 2>&1 && break
    sleep 1
  done
  docker exec "$db" healthcheck.sh --connect --innodb_initialized
  docker cp "$BACKUP" "$db:/tmp/mars.sql.gz"
  docker exec "$db" bash -ec \
    'set -o pipefail; gzip -t /tmp/mars.sql.gz; gzip -dc /tmp/mars.sql.gz | MYSQL_PWD=$MARIADB_ROOT_PASSWORD mariadb -uroot "$MARIADB_DATABASE"'
  run_api() {
    docker run --rm --network "$network" --env DB_HOST="$db" --env DB_PORT=3306 \
      --env DB_NAME=emucat_offline --env DB_USER=root --env DB_PASSWORD "$IMAGE" node "$@"
  }
  run_api dist/db/migrate-cli.js
  partial=$(mktemp "$WORK/mars-construction-census.XXXXXXXX")
  run_api dist/browser-construction/inventory-export-cli.js > "$partial" || { rm -f -- "$partial"; exit 1; }
  test -s "$partial"
  mv -- "$partial" "$WORK/mars-construction-census.json"
  sha256sum "$WORK/mars-construction-census.json"
)
```

Use a fresh private `WORK`. The database is temporary, has no published port, and is
the only place where the existing migrations are applied. The exporter needs the SQL
backup, not the paired media archive; retain the pair privately because later firmware
integrity and disaster recovery still require it. Share only the successful census
and checksum. Do not send the SQL backup, media, configuration or credentials. Report
the originating backup's date; a backup snapshot is not the current MARS census.

## Final sequence after the release gates

4. Reconcile the read-only target census or offline snapshot before making changes.
   The [B5.4 report](mars-offline-reconciliation.md#private-output-and-readiness) lists
   the prepared private packages and checksums for the 20 backup-confirmed scopes.
   They are an upper bound for the rollout, not already published reviews.
5. After the owner approves the verified subset and target TLS plan, enable immutable
   releases in the PCjs repository, publish the staged runtime and download-verify it
   in a fresh cache ([release instructions](runtime-release.md)). Obtain the approved
   EmuCat commit on `develop`; it must include `8839bdc`.
6. Before changing the deployment, quiesce writes and take the matched `emucatctl backup`
   pair. From the approved checkout run `sudo deploy/bin/emucatctl install`. Install the
   verified pin in `/opt/emucat/config/browser-construction-runtime-pin.json`, readable by
   the deployment account. Configure `BROWSER_CONSTRUCTION_RUNTIME_ORIGIN` in `app.env`
   and the distinct `EMUCAT_BROWSER_CONSTRUCTION_RUNTIME_PORT` in `deploy.env` (default
   `8082`). Keep `PUBLIC_ORIGIN`, `BROWSER_EMULATION_ENABLED=true` and the existing
   `BROWSER_RUNTIME_ORIGIN`. Only the app origin serves the API or receives credentials.
   Use one approved release transition; a healthy same-commit update is a no-op.

```bash
sudo "$CTL" check
sudo "$CTL" update --expect "$APPROVED_COMMIT"
sudo "$CTL" status --json
umask 077
sudo "$CTL" export-browser-construction > snapshot.json
```

7. Verify host HTTP and app HTTPS readiness, both exact HTTPS runtime digest URLs,
   CSP, cookies and wrong-digest refusal. Compare the fresh current catalogue with the
   earlier snapshot and regenerate the target proposal if anything changed. Transfer
   only the resulting reviewed package privately and verify its transport checksum.
   The `--expect` value below is its **canonical package digest**:

```bash
sudo "$CTL" import-browser-construction --expect "$REVIEWED_PACKAGE_SHA256" < reviewed.json
sudo "$CTL" export-browser-construction > after-import.json
```

8. Confirm the receipt, unchanged old bindings, exact attachments and firmware. Dry-run
   the reviewed qualification package on the same-origin admin API, inspect the exact
   review digest, and explicitly publish only the approved reviews and eligible revisions.
   The live construction import checks the actual firmware bytes for its attachments;
   the B5.4 historical fixture check cannot substitute for it. At backup time all 20
   matched scopes were in draft memberships across 11 profile/revision pairs.
   Verify both Experimental and Validated behavior with the
   [owner checklist](mars-acceptance-checklist.md); confirm all other new scopes stay
   unavailable. No new migration or Agent upgrade is required by B5.3: a B4 target may
   apply existing forward migrations `0029` and `0030`.

On backup, migration, import, qualification or readiness failure, stop before opening
to users. For a schema-compatible rollback use `sudo "$CTL" rollback-app --to "$PREVIOUS_COMMIT"`.
If the previous release cannot read the migrated schema, do not override the guard;
restore the matching SQL/media pair before running the exact prior release as described
in [recovery](recovery-and-rollback.md). Never downgrade a binding or run repair SQL.
