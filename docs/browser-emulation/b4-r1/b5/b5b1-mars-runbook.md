# B5b.1 MARS runbook: install tooling, reload B5b, then update

This is for the MARS owner only. Do not run it on MOON. No VPS changes are required.

## A. Preflight

Finish Workbench sessions (including saves), library imports and other transfers. Keep other
operators out of **Admin → Application Updates** until the host tooling install finishes. In a
Bash session on MARS, set `APPROVED_COMMIT` to the **full candidate SHA supplied in the delivery**,
not an inferred branch tip.

```bash
set -o pipefail
ROOT=/opt/emucat
CTL=$ROOT/tooling/bin/emucatctl
MIRROR=$ROOT/repo.git
APP_ENV=$ROOT/config/app.env
B5B=c1592b7df23fcd94a7a865ec93e9d2e41b06886a
test "$(hostname -s | tr '[:lower:]' '[:upper:]')" = MARS
[[ "$APPROVED_COMMIT" =~ ^[0-9a-f]{40}$ && "$APPROVED_COMMIT" != "$B5B" ]]
sudo "$CTL" status --json
sudo systemctl is-active emucat-deployer.service
sudo docker compose version
sudo docker ps --filter label=com.docker.compose.project=emucat \
  --format '{{.Names}} {{.Image}} {{.Status}}'
curl -fsS https://emucat-test.dfri.info/api/v1/ready
sudo grep -x 'BROWSER_SERVER_PERSISTENCE_ENABLED=true' "$APP_ENV"
test "$(sudo grep -c '^BROWSER_SERVER_PERSISTENCE_ENABLED=' "$APP_ENV")" -eq 1
sudo "$CTL" check-update --json
test "$(sudo -u emucat-deploy git -C "$MIRROR" rev-parse refs/remotes/origin/develop)" = "$APPROVED_COMMIT"
sudo -u emucat-deploy git -C "$MIRROR" merge-base --is-ancestor "$B5B" "$APPROVED_COMMIT"
```

Stop on an unexpected result: require environment `test`, branch `develop`, current and running
release `B5B`, healthy application, all four containers healthy, and no active operation. Inspect
the app environment using only the flag above; do not dump configuration secrets. `check-update`
fetches `develop` under the configured deployment identity/SSH key and takes the deployment lock.
Exit 75 means wait. It does not roll containers. If a configuration edit is needed, use `sudo vim`.

## B. Before touching host tooling

Keep the recovery directory private: the saved `app.env` contains secrets. Record its exact
path. Back up the currently running configuration and tooling unit before replacing anything.

```bash
RECOVERY=$(sudo mktemp -d "$ROOT/backups/b5b1-tooling.XXXXXX")
sudo cp -a -- "$APP_ENV" "$ROOT/config/deploy.env" "$RECOVERY/"
sudo cp -a -- "$ROOT/tooling" "$RECOVERY/tooling"
sudo cp -a -- /etc/systemd/system/emucat-deployer.service "$RECOVERY/emucat-deployer.service"
sudo "$CTL" status --json | sudo tee "$RECOVERY/status-before.json" >/dev/null
printf 'Keep this recovery directory: %s\n' "$RECOVERY"
```

The saved `app.env` already contains `true`; it is not a copy of the old effective container
environment. To reinstate previously disabled persistence, restore known-good file contents and
set the flag to `false` before reconciling, as in §F.

`install` and `reconfigure` do not change schema, master pointers, files or OPFS; neither requires a
new full-data backup just to reload a feature flag. Retain the last verified paired application
backup. The subsequent **normal application update** still takes a fresh verified paired backup
under its B5b write barrier; do not bypass it. If policy requires a fresh checkpoint before enabling
writes, take it with the updated `emucatctl backup` after installing the tooling and before §D.
Follow the [B5b backup procedure](b5b-completion-report.md#h-mars-deployment-runbook).

## C. Install the exact host tooling as root

Use the commit already fetched in §A. Recheck the mirror ref if the operation was paused. There
is no application checkout on MARS and no need to run `init`.

```bash
test "$(sudo -u emucat-deploy git -C "$MIRROR" rev-parse refs/remotes/origin/develop)" = "$APPROVED_COMMIT"
INSTALL_ROOT=$(sudo mktemp -d /var/tmp/emucat-b5b1-install.XXXXXX)
sudo -u emucat-deploy git -C "$MIRROR" archive --format=tar "$APPROVED_COMMIT" |
  sudo tar -xf - -C "$INSTALL_ROOT"
sudo bash "$INSTALL_ROOT/deploy/bin/emucatctl" install
sudo cmp -s -- "$INSTALL_ROOT/deploy/bin/emucatctl" "$CTL"
sudo cmp -s -- "$APP_ENV" "$RECOVERY/app.env"
sudo cmp -s -- "$ROOT/config/deploy.env" "$RECOVERY/deploy.env"
sudo systemctl is-active emucat-deployer.service
sudo "$CTL" help | grep -F 'reconfigure [api] [--yes]'
sudo "$CTL" help | grep -F 'gc-browser-media'
sudo "$CTL" check
sudo "$CTL" status --json
```

Check each exit code. The install builds and installs the compiled service, refreshes the systemd
unit, restarts it and waits for its socket; do not restart it again after a successful install.
The installed application should still be `B5B`. `gc-browser-media` was already in B5b source;
its absence from installed help indicates older tooling, not a missing B5b application image.

## D. Apply the configuration to the current B5b release

B5b already contains the API feature flag and its config parser. The new tool operates against
B5b's saved Compose files, cached runtime artifacts and local images, so no application update is
necessary to test reload. Allow brief API interruption and open a **fresh** Workbench after recovery.

```bash
sudo "$CTL" reconfigure api
sudo docker exec emucat-api-1 printenv BROWSER_SERVER_PERSISTENCE_ENABLED
sudo "$CTL" status --json
sudo docker ps --filter label=com.docker.compose.project=emucat \
  --format '{{.Names}} {{.Image}} {{.Status}}'
curl -fsS http://10.0.0.2:8095/api/v1/ready
curl -fsS https://emucat-test.dfri.info/api/v1/ready
```

Require `true`, `B5B` still installed and running, and all four containers healthy. In a fresh
authenticated Workbench use a disposable supported VM and inspect **Storage Manager**: **Save
Server** and **Save Both** are shown; the normal Stop/capture and media selection rules govern
button availability. This test is not a new release deployment. `--yes` is optional for unattended
execution; it does not skip locks or validation.

## E. Deploy B5b.1 normally

Finish the §D Workbench session and all saves/transfers. The frontend is supported **after** §C:
in **Admin → Application Updates**, check for updates, verify the displayed full SHA against
`APPROVED_COMMIT`, then install. Do not deploy a later branch tip by inference. The alternative CLI
path is:

```bash
sudo "$CTL" update --expect "$APPROVED_COMMIT"
sudo "$CTL" status --json
sudo docker exec emucat-api-1 printenv BROWSER_SERVER_PERSISTENCE_ENABLED
sudo docker ps --filter label=com.docker.compose.project=emucat \
  --format '{{.Names}} {{.Image}} {{.Status}}'
curl -fsS http://10.0.0.2:8095/api/v1/ready
curl -fsS https://emucat-test.dfri.info/api/v1/ready
curl -fsS https://emucat-test.dfri.info/api/v1/info
```

Both installed and running application revisions must equal `APPROVED_COMMIT`; require all services
healthy and the flag still `true`. Inspect the update log for **Database is up to date** (no new
migrations; `0032_browser_server_media` remains the newest). Verify the fresh paired backup from
the update output, and repeat the Workbench check. Runtime pins, origins, Agent and proxy config are
unchanged. The README change is informational and does not change application behavior.

## F. Recovery paths

**Configuration only / failed reconfigure.** An invalid preflight leaves the running containers
alone. A Compose, health or smoke failure is not success and may leave an attempted configuration
applied. Run `sudo "$CTL" status --json` and inspect `sudo "$CTL" logs api --tail 100` and
`sudo "$CTL" logs web --tail 100` locally. While no competing operation runs, use:

```bash
sudo cp -a -- "$RECOVERY/app.env" "$APP_ENV"
sudo vim "$APP_ENV"  # Set BROWSER_SERVER_PERSISTENCE_ENABLED=false to restore disabled behavior.
sudo "$CTL" reconfigure api
sudo docker exec emucat-api-1 printenv BROWSER_SERVER_PERSISTENCE_ENABLED
sudo "$CTL" status --json
curl -fsS https://emucat-test.dfri.info/api/v1/ready
```

If a broader application configuration edit affected other Compose services, run `reconfigure`
without `api`. No automatic backout is possible for edited settings. Do not use `docker restart`
to reload env, clear OPFS, or change the runtime pins.

**Tooling only.** Prefer reinstalling the trusted tool build from §C if a build/unit issue can
be corrected. If restoring the old tooling is necessary, first ensure no deployment/maintenance
operation is active. Only restore an older build verified compatible with the **current** release
and schema. In particular do not run old B5a backup/GC/update tooling on a B5b `0032` deployment:
it can omit Server masters. Leave the compatible B5b.1 tooling in place for application rollback.
For a compatible saved tool tree/unit, with the same `RECOVERY`:

```bash
sudo test -x "$RECOVERY/tooling/bin/emucatctl"
sudo test -f "$RECOVERY/emucat-deployer.service"
sudo test ! -e "$RECOVERY/tooling.failed"
sudo systemctl stop emucat-deployer.service
sudo mv -- "$ROOT/tooling" "$RECOVERY/tooling.failed"
sudo cp -a -- "$RECOVERY/tooling" "$ROOT/tooling"
sudo cp -a -- "$RECOVERY/emucat-deployer.service" /etc/systemd/system/emucat-deployer.service
sudo systemctl daemon-reload
sudo systemctl start emucat-deployer.service
sudo "$CTL" check
sudo "$CTL" status --json
```

If restoration fails, keep operations paused and reinstall the known compatible export. Do not
restore the environment files or application data as part of a tooling-only repair.

**Application rollback from B5b.1 to B5b.** Both releases use the same schema; retain the new
tooling and verified B5b images and runtime artifacts. Shut down active Workbench sessions and
transfers. If B5b.1 is recorded as installed, run:

```bash
sudo "$CTL" rollback-app --to "$B5B"
sudo "$CTL" status --json
sudo docker exec emucat-api-1 printenv BROWSER_SERVER_PERSISTENCE_ENABLED
curl -fsS https://emucat-test.dfri.info/api/v1/ready
```

Require `B5B` installed and running, health, and the intended flag. This app rollback does not
restore configuration, host tooling, or prior guest data. It requires no DB restore when migration
history is unchanged. If update failed before recording B5b.1 and B5b is already recorded, inspect
the update result and actual running revision; do not use `rollback-app` against the same recorded
release. For an attempted configuration change on B5b use the configuration recovery procedure.
