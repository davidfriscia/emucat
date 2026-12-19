# MOON Cumulative Deployment Runbook

**No live deployment is authorized or performed by this runbook.** It is the single-update owner procedure after the final candidate is published to `main`, verified on MARS, and the owner explicitly acknowledges the empty legacy Software Library reset. Exact MOON census baseline: release `b8961a58b64de734e4868b9a0b0b90353682af09`, schema `0032_browser_server_media`, MariaDB `10.11.14-MariaDB-0ubuntu0.24.04.1`.

## Approved private package

The MOON-only cumulative bundle is:

```text
Local file: C:\Users\david\.emucat-census\moon-b5g4\cumulative-bundle-moon-final.json
Bytes:      18,246,998
SHA-256:    4727b3d3887356ae2c2836c9f8c74672b466b58b1ff4e3e9a24c0ca702043a11
Target:     production / moon
Baseline:   b8961a58b64de734e4868b9a0b0b90353682af09 / 0032_browser_server_media
```

It includes the exact final 44 ABI 3 qualification scopes, three missing hardware packages, three construction packages, and 19 target-bound firmware entries. The standalone firmware package hash is `e8400d2b38e7dc75af6d05d031e0e252890aacae005af68e2d481039d67abfd9`. Do not copy the bundle, its firmware bytes, database, census or user data into Git or MARS.

## Preconditions and one-time changes

1. Confirm the final develop candidate SHA from the promotion record, owner functional acceptance on MARS, fast-forward promotion to `main`, and `origin/main` equal to that exact SHA. MOON is expected to remain at the censused baseline until its one update.
2. Owner acknowledges that MOON's DB-backed Software Library currently has 0 records, 0 assets and 0 bytes and explicitly accepts migration `0034`. This remains owner-controlled even though no legacy contents were found.
3. Use the effective `nginx -T` source comments to identify the doubu1 file containing the old ABI 3 digest location. Back up that one file locally and add only the B5g.4-R2 digest `c0786cc3333b10fbb2d10d599cd952272dafcf67c5f786386fa01310d830048c` beside old digest `f31da9d0b3590088cca104ab41b07178b9064c8f8ab4cf71ea56944ba301e7ad`. Run `nginx -t`, reload, then verify both old runtime routes and the new manifest; wrong digest/path must remain 404. See [infrastructure changes](03-production-infrastructure-changes.md) and [recovery](08-recovery-and-rollback.md).
4. Back up `/opt/emucat/config/app.env`, then set only `FIRMWARE_LIBRARY_ENABLED=true`, `HARDWARE_CONFIGURATION_ENABLED=true` and `GENERATED_BROWSER_EXECUTION_ENABLED=true`. Keep the existing browser, Server persistence, application and two runtime-origin settings unchanged. Do not copy MARS `app.env`.
5. After promotion, fetch the exact candidate from `main` on MOON's configured repository mirror. Create a private `git archive` work directory for that SHA and run `sudo <workdir>/deploy/bin/emucatctl install` from it. This refreshes candidate tooling and provisions the missing empty `/opt/emucat/software-library` marker directory and `/opt/emucat/firmware-inbox`; confirm it leaves existing bindings and data directories unchanged. This tooling install is not an application deployment.
6. Confirm `emucatctl check`, migration ledger/checksums, `status --json`, disk headroom, origins, flags and mount ownership match the census. Stop if anything differs. The old ABI 2 and ABI 3 runtime artifacts remain available.

## Prepare flags and candidate tooling

Back up only the current protected app.env, then idempotently set the three approved flags. This does not restart the currently running API:

```bash
set -Eeuo pipefail
STAMP=$(date -u +%Y%m%dT%H%M%SZ)
APP_ENV=/opt/emucat/config/app.env
BACKUP=/opt/emucat/backups/app.env-pre-b5g4-$STAMP
sudo install -o root -g emucat-deploy -m 0640 -- "$APP_ENV" "$BACKUP"
for key in FIRMWARE_LIBRARY_ENABLED HARDWARE_CONFIGURATION_ENABLED GENERATED_BROWSER_EXECUTION_ENABLED; do
  count=$(sudo awk -v key="$key" 'index($0,key"=")==1 { n++ } END { print n+0 }' "$APP_ENV")
  if [[ $count -gt 1 ]]; then echo "Duplicate $key in app.env" >&2; exit 1; fi
  if [[ $count -eq 1 ]]; then
    sudo sed -i "s/^$key=.*/$key=true/" "$APP_ENV"
  else
    printf '%s=true\n' "$key" | sudo tee -a "$APP_ENV" >/dev/null
  fi
done
sudo chown --reference="$BACKUP" "$APP_ENV"
sudo chmod --reference="$BACKUP" "$APP_ENV"
for key in FIRMWARE_LIBRARY_ENABLED HARDWARE_CONFIGURATION_ENABLED GENERATED_BROWSER_EXECUTION_ENABLED; do
  sudo grep -Fx "$key=true" "$APP_ENV" >/dev/null
done
```

After the owner promotes and verifies `$Candidate`, install the candidate tooling without deploying the application:

```bash
set -Eeuo pipefail
Candidate='<40-character-final-candidate-SHA>'
REPO=/opt/emucat/repo.git
sudo -u emucat-deploy git --git-dir="$REPO" fetch --no-tags origin \
  +refs/heads/main:refs/remotes/origin/main
Observed=$(sudo -u emucat-deploy git --git-dir="$REPO" rev-parse refs/remotes/origin/main)
[[ $Observed == "$Candidate" ]] || { echo 'main is not the approved candidate' >&2; exit 1; }
Work=$(sudo mktemp -d /opt/emucat/state/tooling-bootstrap.XXXXXXXX)
trap 'sudo rm -rf -- "$Work"' EXIT
sudo -u emucat-deploy git --git-dir="$REPO" archive "$Candidate" |
  sudo tar -xf - -C "$Work"
sudo "$Work/deploy/bin/emucatctl" install
sudo rm -rf -- "$Work"
trap - EXIT
sudo /opt/emucat/tooling/bin/emucatctl check
```

`install` creates the missing empty software-library directory/marker and firmware-inbox path. It must not alter existing media, notes, browser-media or repository bindings. Confirm the paths and ownership with `emucatctl check` and the read-only filesystem census fields before proceeding.

## Transfer the single private bundle

From PowerShell on the owner workstation, replace `$Moon` only if using the already-approved WireGuard destination. SSH must use the existing owner key and strict host-key checking; no credentials are collected by this procedure.

```powershell
$ErrorActionPreference = 'Stop'
$Bundle = 'C:\Users\david\.emucat-census\moon-b5g4\cumulative-bundle-moon-final.json'
$Expected = '4727b3d3887356ae2c2836c9f8c74672b466b58b1ff4e3e9a24c0ca702043a11'
$Moon = 'david@192.168.1.203'
$Actual = (Get-FileHash -LiteralPath $Bundle -Algorithm SHA256).Hash.ToLowerInvariant()
if ($Actual -cne $Expected) { throw 'Private MOON bundle checksum mismatch' }
& ssh.exe -o BatchMode=yes -o StrictHostKeyChecking=yes $Moon 'umask 077; install -d -m 700 ~/.emucat-census'
if ($LASTEXITCODE -ne 0) { throw 'Could not prepare private MOON staging directory' }
& scp.exe -o BatchMode=yes -o StrictHostKeyChecking=yes -- $Bundle `
  "${Moon}:.emucat-census/cumulative-bundle-moon-final.json"
if ($LASTEXITCODE -ne 0) { throw 'Bundle transfer failed; do not retry before checking the remote file' }
```

On MOON, verify the staged copy before installing it in the root-protected config directory:

```bash
set -Eeuo pipefail
cd "$HOME/.emucat-census"
printf '%s  %s\n' \
  '4727b3d3887356ae2c2836c9f8c74672b466b58b1ff4e3e9a24c0ca702043a11' \
  cumulative-bundle-moon-final.json | sha256sum --check --status
sudo install -o root -g emucat-deploy -m 0640 -- cumulative-bundle-moon-final.json \
  /opt/emucat/config/cumulative-bundle-moon-final.json
printf '%s  %s\n' \
  '4727b3d3887356ae2c2836c9f8c74672b466b58b1ff4e3e9a24c0ca702043a11' \
  /opt/emucat/config/cumulative-bundle-moon-final.json | sudo sha256sum --check --status
```

## One managed application update

Take a timestamped MOON-local copy of the protected `app.env` before editing the three feature flags. Use the existing local backup directory; do not use the NAS. The managed update itself produces and validates the matched SQL/Browser Media/application-storage checkpoint and performs its MariaDB 10.11.14 disposable restore.

Set `$Candidate` to the exact full SHA accepted on MARS and promoted to `main`. Set `$Admin` to the existing EmuCat administrator username. The password is read silently and sent only through standard input:

```bash
set -Eeuo pipefail
Candidate='<40-character-final-candidate-SHA>'
Admin='<existing-EmuCat-admin-username>'
sudo -v
read -r -s -p 'EmuCat admin password: ' AdminPassword
printf '\n'
printf '%s\n' "$AdminPassword" |
  sudo /opt/emucat/tooling/bin/emucatctl update --yes --expect "$Candidate" \
    --admin "$Admin" --password-stdin \
    --cumulative-bundle /opt/emucat/config/cumulative-bundle-moon-final.json \
    --restore-image mariadb:10.11.14 --allow-infrastructure
unset AdminPassword
```

Do not add `--persistent-storage-change`: migration `0034` already makes the plan identify the one-time legacy Software Library reset as storage-impacting, while the Server persistence feature remains enabled and unchanged. That option is not a substitute for the owner acknowledgment in the preconditions. The production plan requires the matching MariaDB restore image; `--allow-infrastructure` acknowledges only the reviewed candidate infrastructure/mount changes. The CLI must confirm the bundle target, baseline, schema, package hashes, catalog dependencies, firmware identities and exact qualification scopes before maintenance. Run the command once. On interruption or uncertain output, inspect `status`, the operation report and checkpoint first; resume only with the same operation ID, candidate and bundle as instructed by `emucatctl`.

After success, verify the report's installed/running SHA equals `$Candidate`, schema is `0040_generated_hardware_revisions`, all 44 R2 scopes are verified (16 Experimental, 28 Validated), firmware/catalog imports succeeded, restore verification is true, and API/web/runtime health is green. Confirm ABI 2, native VM IDs/data, screenshots, notes, repositories and storage remain intact. Then complete the concise [production acceptance checklist](07-production-acceptance-checklist.md). Keep the matched checkpoint, previous app release and both prior runtime artifacts until the owner closes recovery.

## Rollback and maintenance estimate

Use the operation report to select its exact matched SQL, Browser Media and application-storage backup set. Restore it to clean targets and verify checksums/migration history before starting the exact prior application release. `rollback-app` alone does not reverse database migrations. Restore the Nginx file only if its separately approved allowlist edit must be reverted. Follow [recovery and rollback](08-recovery-and-rollback.md); never restore MARS data.

Reserve **two hours** for the first consolidated MOON maintenance window. This is a conservative planning allowance, not a measured live duration. No live maintenance has been performed or timed.
