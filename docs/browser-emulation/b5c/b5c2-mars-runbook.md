# B5c.2 — MARS deployment, acceptance and recovery

**Owner only. Do not use on MOON.** This procedure starts from the B5c.1 application
`e36d9aab8f4295adae8197fb276f468a7b540a6f`, schema head `0033_browser_nvram`,
and its 20 published qualifications. It is not authorization to deploy a local candidate.
Proceed only after the [B5c.2 report](b5c2-deskpro-expansion-report.md) identifies a published
immutable runtime, a verified qualification package and the delivery message identifies the
approved full `develop` SHA. Do not pre-publish reviews using the B5c.1 API.

## 1. Verify and stage

On Windows, in a clean EmuCat checkout, set `$ApprovedCommit`,
`$Package`, `$Mars` (existing verified `emucat-deploy` SSH destination) and `$RemoteStage`
from the final handoff and the MARS preflight below. The Windows fixture inputs and TLS key
are not deployment artifacts.

```powershell
$ExpectedPackageHash = 'd37631fe97a6f82fd030d9d1d5178d9b4875bd95f3bd13427caafcd2f0482232'
git fetch origin develop
if ($LASTEXITCODE -ne 0 -or (git rev-parse origin/develop) -ne $ApprovedCommit) {
  throw 'Unexpected develop head'
}
git switch develop
if ($LASTEXITCODE -ne 0) { throw 'Cannot select develop' }
git merge --ff-only origin/develop
if ($LASTEXITCODE -ne 0 -or (git rev-parse HEAD) -ne $ApprovedCommit) { throw 'Unexpected checkout' }
$Pin = Get-Content -Raw deploy\browser-construction-runtime-pin.json | ConvertFrom-Json
if ($Pin.release -ne 'pcx86-emucat-abi3-b5c2') { throw 'Missing approved ABI 3 pin' }
if ((Get-FileHash -LiteralPath $Package).Hash -ne $ExpectedPackageHash) { throw 'Package changed' }
$Cache = Join-Path $env:LOCALAPPDATA ('EmuCat\B5c2-runtime-check-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $Cache -ErrorAction Stop | Out-Null
fnm exec --using=22.22.3 node deploy\bin\browser-runtime.mjs acquire deploy\browser-construction-runtime-pin.json $Cache
if ($LASTEXITCODE) { throw 'Runtime acquisition failed' }
fnm exec --using=22.22.3 node deploy\bin\browser-runtime.mjs verify deploy\browser-construction-runtime-pin.json $Cache
if ($LASTEXITCODE) { throw 'Runtime verification failed' }
scp.exe -o StrictHostKeyChecking=yes $Package "${Mars}:$RemoteStage/b5c2-qualification-review.json"
if ($LASTEXITCODE) { throw 'Private qualification transfer failed' }
```

On MARS before transfer, with a protected Bash shell and existing deployment and administrator
access, set `APPROVED_COMMIT` and `ADMIN_USER` from the approved handoff.
Do not put credentials in this shell script or enable shell tracing. Use the stage path printed
below as `$RemoteStage`. Require four healthy application/runtime services, an unchanged ABI 2
pin, and the recorded B5c.1 revision before proceeding.

```bash
set -Eeuo pipefail
umask 077
test "$(hostname -s | tr '[:lower:]' '[:upper:]')" = MARS
ROOT=/opt/emucat
CTL=$ROOT/tooling/bin/emucatctl
MIRROR=$ROOT/repo.git
BASE=e36d9aab8f4295adae8197fb276f468a7b540a6f
PACKAGE_SHA=d37631fe97a6f82fd030d9d1d5178d9b4875bd95f3bd13427caafcd2f0482232
STAGE=$(mktemp -d "$HOME/emucat-b5c2.XXXXXXXX")
printf '%s\n' "$STAGE"
sudo "$CTL" status --json | tee "$STAGE/status-before.json"
jq -e --arg commit "$BASE" \
  '.environment == "test" and .branch == "develop" and .deployed == $commit and .healthy == true' \
  "$STAGE/status-before.json"
sudo "$CTL" check
sudo "$CTL" check-update --json | tee "$STAGE/check-update.json"
sudo -u emucat-deploy git -C "$MIRROR" fetch origin develop
test "$(sudo -u emucat-deploy git -C "$MIRROR" rev-parse refs/remotes/origin/develop)" = "$APPROVED_COMMIT"
sudo -u emucat-deploy git -C "$MIRROR" merge-base --is-ancestor "$BASE" "$APPROVED_COMMIT"
sudo "$CTL" export-browser-construction >"$STAGE/catalog-before.json"
```

Review the census before assuming the package applies. Run the following exact attachment check.
If any attachment changed or qualifying reviews were added after B5c.1, stop and reconcile the
catalog and review ledger on disposable resources; do not replay a broad historical import.

```bash
jq -e '
  .memberships as $m |
  [
    ["config-0a9c22d99c887f08c521","c1000f818e7e34de3edd2b9d5ed916e247cf170f58e8d3150aab5d26d8ecdcd5"],
    ["config-9a0ae2bc1b7e47cab38d","78f3b62d7b56ed28c5a7c0aeff60cab37ecbb1b9618e9360e0e109ddc9553c9d"],
    ["config-b2d8fe534dbf274e52ee","c59cfba5209e0eed94033b85d96aa9a5206cb7342bd3c406f0a6e14bdeb5ce26"],
    ["config-c76dc7fc3c82e2871e39","6941f2ccaf62252c2e571d6f73350b06f78dc149b9aa00ef0e3359394ef20af8"]
  ] | all(. as $expected | any($m[]; .revision == 1 and .tupleId == $expected[0] and .attachedDigest == $expected[1]))
' "$STAGE/catalog-before.json"
PACKAGE="$STAGE/b5c2-qualification-review.json"
printf '%s  %s\n' "$PACKAGE_SHA" "$PACKAGE" | sha256sum --check
```

## 2. Checkpoint, tooling and application update

Start the owner maintenance window. Quiesce all app writers (including agent and browser sessions)
and keep public writes closed until verification succeeds. Preserve the old runtime cache, prior
images and existing runtime proxy configuration. Keep the three existing origins/ports:
application `emucat-test.dfri.info:8095`, ABI 2 `emucat-runtime-test.dfri.info:8094`, ABI 3
`emucat-runtime-abi3-test.dfri.info:8093` (ports shown for the internal upstreams).

Use the managed checkpoint. It quiesces the API for a matching SQL dump, browser media, gallery
and notes, plus inventory and checksums. There is no manual TAR creation. Preserve an independently
verified copy of the entire set outside the tool's retention directory before proceeding.

```bash
sudo "$CTL" backup | tee "$STAGE/backup-before.log"
SQL_BACKUP=$(sed -n 's/^Backup written to //p' "$STAGE/backup-before.log")
test -n "$SQL_BACKUP"
SET="${SQL_BACKUP%.sql.gz}"
(cd "$(dirname "$SET")" && sudo sha256sum --check "$(basename "$SET").sha256")
sudo gzip -t -- "$SQL_BACKUP" "$SET.browser-media.tar.gz" "$SET.app-media.tar.gz"
```

Verify the checkpoint by restoring it into separate disposable database and file storage
as below before relying on it. Preserve `BROWSER_EMULATION_ENABLED=true`. Temporarily set
`BROWSER_SERVER_PERSISTENCE_ENABLED=false` via `sudoedit "$ROOT/config/app.env"`, then use
`sudo "$CTL" reconfigure api --yes`. Do not alter `PUBLIC_ORIGIN`, `BROWSER_RUNTIME_ORIGIN`,
`BROWSER_CONSTRUCTION_RUNTIME_ORIGIN`, deploy ports, or install an override pin.

```bash
INSTALL_ROOT=$(sudo mktemp -d /var/tmp/emucat-b5c2-install.XXXXXX)
sudo -u emucat-deploy git -C "$MIRROR" archive "$APPROVED_COMMIT" | sudo tar -xf - -C "$INSTALL_ROOT"
sudo bash "$INSTALL_ROOT/deploy/bin/emucatctl" install
sudo "$CTL" check
sudo test ! -e "$ROOT/config/browser-construction-runtime-pin.json"
sudo test ! -L "$ROOT/config/browser-construction-runtime-pin.json"
sudo "$CTL" update --expect "$APPROVED_COMMIT"
sudo "$CTL" status --json | tee "$STAGE/status-after.json"
```

There is no B5c.2 migration; the managed update should leave the schema head at `0033`.
If the external Nginx runtime vhost allowlists specific digest paths, permit the exact new
digest while keeping the old digest ready for rollback. Reuse the current isolated origin,
headers, path match and upstream; no broad location or extra origin is needed. On that host use
`sudo nginx -t` before `sudo systemctl reload nginx`. The managed runtime container renders
its own routes from the tracked pin. No agent install or update is needed.

## 3. Publish and verify during the maintenance window

Use the one exact package for B5c.2, which must include the retained B5c.1 coverage
as well as the verified new scopes (16 Experimental, eight Validated). Review both digests
and revision impacts.

```bash
sudo -v
qualification_input() {
  local password
  IFS= read -r -s -p 'EmuCat administrator password: ' password </dev/tty || return 1
  printf '\n' >/dev/tty
  printf '%s\n' "$password"
  unset password
  cat -- "$PACKAGE"
}
qualification_input | sudo -n "$CTL" qualify-browser-construction dry-run "$ADMIN_USER" \
  >"$STAGE/dry-run.json"
jq '{packageSha256,revisionImpactSha256,verified,canPublish,conflicts,entries,revisions}' \
  "$STAGE/dry-run.json"
jq -e --arg package "$PACKAGE_SHA" '
  .packageSha256 == $package and (.conflicts | length) == 0 and
  ([.entries[] | select(.qualification == "experimental")] | length) == 16 and
  ([.entries[] | select(.qualification == "validated")] | length) == 8
' "$STAGE/dry-run.json"
```

If already verified, skip publication. If blocked, keep writers quiesced and resolve the mismatch
in the exact package and catalog, not the SQL ledger. After reviewing a publishable result,
set `APPROVED_SHA` and `IMPACT_SHA` to the reviewed output:

```bash
qualification_input | sudo -n "$CTL" qualify-browser-construction publish "$ADMIN_USER" \
  --approve "$APPROVED_SHA" --impact "$IMPACT_SHA" >"$STAGE/publication.json"
jq -e '.verified == true and .canPublish == false' "$STAGE/publication.json"
qualification_input | sudo -n "$CTL" qualify-browser-construction dry-run "$ADMIN_USER" \
  >"$STAGE/verification.json"
jq -e '.verified == true and .canPublish == false' "$STAGE/verification.json"
```

If transport is interrupted, confirm through the same dry run before deciding whether anything
remains to publish. Then verify the public runtime against the verified pin and the original ABI 2
origin. Check the same ABI 3 route through the internal origin using the existing vhost.

```bash
APP=https://emucat-test.dfri.info
ABI2=https://emucat-runtime-test.dfri.info
ABI3=https://emucat-runtime-abi3-test.dfri.info
OLD=39b1be28e305199178adb2235ac1fb57685e37687153ebddc53d31ffc895c535
NEW=9003a56cad009466cd80141c388a3580ac8a3d3779463b958b1dfc04b8ebcbd6
sudo "$CTL" check
curl -fsS "$APP/api/v1/ready"
curl -fsS "$APP/api/v1/info" | tee "$STAGE/info-after.json"
curl -fsSI "$APP/" | grep -i '^content-security-policy:'
curl -fsSI "$ABI2/$OLD/runtime.html"
curl -fsSI "$ABI3/$NEW/runtime.html" | tee "$STAGE/abi3-headers.txt"
curl -fsS "$ABI3/$NEW/manifest.json" >"$STAGE/abi3-manifest.json"
printf '%s  %s\n' b90d357aa43e7759a472ddb24b1487e1b50c8d23aefabe7d0ba1796791e1d3b2 \
  "$STAGE/abi3-manifest.json" | sha256sum --check
test "$(curl -sS -o /dev/null -w '%{http_code}' "$ABI3/api/v1/ready")" = 404
test "$(curl -sS -o /dev/null -w '%{http_code}' "$ABI3/$NEW/not-an-asset")" = 404
```

Verify both app `frame-src` origins; the ABI 3 response must be immutable, have the expected
app-only `frame-ancestors` and no `Set-Cookie`. Restore the baseline Server flag
`BROWSER_SERVER_PERSISTENCE_ENABLED=true` through `sudoedit "$ROOT/config/app.env"` and
`sudo "$CTL" reconfigure api --yes` only after the dry-run/verification and origin checks pass.
Repeat readiness, perform the owner checks, and take a new matched backup:

```bash
sudo "$CTL" backup | tee "$STAGE/backup-after.log"
FINAL_SQL=$(sed -n 's/^Backup written to //p' "$STAGE/backup-after.log")
test -n "$FINAL_SQL"
FINAL_SET="${FINAL_SQL%.sql.gz}"
(cd "$(dirname "$FINAL_SET")" && sudo sha256sum --check "$(basename "$FINAL_SET").sha256")
```

## Owner functional acceptance

- Check the prior four Validated scopes and the new scopes listed in the verified package
  in Creator. Use scratch VMs and the exact Type 5 option; check that other unreviewed variants
  have not become eligible. Confirm a baseline ABI 2 VM still launches.
- Use authorized private Diagnostics 5.08, SETUP 5.05 and both exact 720 KiB DOS 3.31D
  disks. Insert in the intended drive rather than expecting original PCjs auto-mount; check
  POST, guest keyboard, Setup, FASTART on Disk 1, reading the companion, gallery capture,
  and file marker on HDD after Stop, Save and cold Start.
- Check the immutability of library media, personal copy import/export (737,280 bytes),
  eject/reinsert, Local and Server selection in independent browser profiles, and Both.
  Check conflict, partial save and retry; never overwrite a production personal disk.
- Check CGA NVRAM separately from disk and floppy saves. Stop, Save NVRAM and cold boot;
  check independent reset leaves disk data intact. For all EGA/VGA scopes expect no
  NVRAM save/reset controls. Do not report Windows support from a DOS run.

## Rollback and paired recovery

Keep access maintenance active. Take and verify a post-change checkpoint if any writes occurred.
When the database still has exactly the B5c.1 schema, the supported app/runtime rollback is:

```bash
sudo "$CTL" rollback-app --to e36d9aab8f4295adae8197fb276f468a7b540a6f
sudo "$CTL" check
curl -fsS "$APP/api/v1/ready"
curl -fsSI "$ABI3/eda3bb73d91203de6abce0e4c991950342d720b3622b71acd11d4432292ba721/runtime.html"
```

Reinstate the former external allowlist only if it changed, with `nginx -t` before reload.
Application rollback does not undo publications or remove B5c.2 personal media. The previous
artifact will use its own exact reviews; a VM created only under a new scope can be unavailable
again. Do not delete ledger rows or clear browser storage. Reapply the original Server flag only
after readiness and the intended runtime/eligibility are confirmed.

If the schema has advanced beyond B5c.1, simple `rollback-app` must refuse; migrations are
forward-only. If the owner must also recover database/media or revert revision publication,
use the recorded pre-update set. Never overlay live data. Provision an empty isolated database,
owner-only staging directories and a permission-restricted `DBA_OPTIONS` file for that database.
Set `RECOVERY_DB`, `RECOVERY_BROWSER_MEDIA` and `RECOVERY_APP_MEDIA` to those exact separate
targets. Restore and inspect all parts before any owner cutover:

```bash
(cd "$(dirname "$SET")" && sudo sha256sum --check "$(basename "$SET").sha256")
sudo gzip -dc -- "$SQL_BACKUP" |
  sudo mariadb --defaults-extra-file="$DBA_OPTIONS" --database="$RECOVERY_DB"
sudo tar -xzf "$SET.browser-media.tar.gz" -C "$RECOVERY_BROWSER_MEDIA"
sudo tar -xzf "$SET.app-media.tar.gz" -C "$RECOVERY_APP_MEDIA"
sudo mariadb --defaults-extra-file="$DBA_OPTIONS" --database="$RECOVERY_DB" \
  -e 'SELECT version FROM schema_migrations WHERE finished_at IS NOT NULL ORDER BY version DESC LIMIT 1'
```

Require schema `0033_browser_nvram`, original deployment/account/VM identities and the matching
browser-media inventory, storage and notes. Use the [paired recovery procedure](../b4-r1/b5/b5b-completion-report.md#j-rollback-and-recovery)
to switch mounts and DB configuration while the API is stopped, retaining the displaced DB and
directories as evidence. Do not extract app media into the live root or recreate the archive:
its `storage` and `notes` paths are the in-container mount names. Restore original credentials
and ownership from protected configuration. For a same-origin recovery leave OPFS in place.
