# B5.5 production deployment handoff

For a MARS deployment already on `f2454881aa20e839f904ca0f5d69f08d2ab20aad` with
the firmware-audit packaging failure, use the [packaging fix and resume
instructions](production-packaging-fix.md#owner-operated-mars-recovery-and-resume)
before returning to step 4. Do not repeat initial infrastructure setup.

**Owner-operated procedure; not executed on MARS or the VPS during B5.5.** This rollout
starts from MARS test `de2702fdcab576d79d9fb7656878eae610309f52`. Use the exact
`develop` deployment SHA from the delivery handoff. `update --expect` checks the live
branch tip and must not be retried with a different SHA merely because the branch moved.

| Public HTTPS origin                                      | Backend seen by the VPS |
| -------------------------------------------------------- | ----------------------- |
| `https://emucat-test.dfri.info`                          | `10.0.0.2:8095`         |
| `https://emucat-runtime-test.dfri.info` (legacy ABI 1/2) | `10.0.0.2:8094`         |
| `https://emucat-runtime-abi3-test.dfri.info`             | `10.0.0.2:8093`         |

## 1. Windows — verify and transfer only the two packages

Set `$Mars` to the existing verified SSH destination (`user@host` or SSH alias).
Use the existing host-key verification; do not bypass it.

```powershell
$PackageRoot = Join-Path $env:LOCALAPPDATA 'EmuCat\B5-MARS-Census\offline-reconciliation-1796900522'
$Construction = Join-Path $PackageRoot 'mars-construction-proposal.json'
$Qualification = Join-Path $PackageRoot 'mars-qualification-proposal.json'
if ((Get-FileHash $Construction).Hash -ne 'd167366b2b8955ff26527e77bf420668acf7b72721af5afb6d4a8995682c9d55') { throw 'Unexpected construction package' }
if ((Get-FileHash $Qualification).Hash -ne 'f58618a18181744b65a1fb509e402078b47beaf232e1550cd3f1f72861a2db13') { throw 'Unexpected qualification package' }
$RemoteStage = ssh $Mars 'umask 077; mktemp -d "$HOME/emucat-b55.XXXXXXXX"'
if ($LASTEXITCODE -or !$RemoteStage.StartsWith('/')) { throw 'Cannot create private staging directory' }
scp $Construction $Qualification "${Mars}:${RemoteStage}/"
if ($LASTEXITCODE) { throw 'Package transfer failed' }
$RemoteStage
```

Do not transfer the SQL backup, ROMs, media, credentials, local runtime cache or pin
override. The deployed commit contains the verified public ABI 3 pin.

## 2. MARS — preflight, backup, install and update

Set `STAGE` to the exact directory printed above, and `APPROVED_COMMIT` to the exact
delivered SHA. Run from the existing trusted EmuCat Git checkout, on MARS, as an
operator with sudo access. Keep the application, maintenance window and prior caches
under owner control.

```bash
CTL=/opt/emucat/tooling/bin/emucatctl
PREVIOUS_COMMIT=de2702fdcab576d79d9fb7656878eae610309f52
sudo "$CTL" status --json
sudo "$CTL" check
sudo "$CTL" check-update --json
git fetch origin develop
test "$(git rev-parse FETCH_HEAD)" = "$APPROVED_COMMIT"
test -z "$(git status --porcelain)"
(
  cd "$STAGE"
  sha256sum -c <<'SUMS'
d167366b2b8955ff26527e77bf420668acf7b72721af5afb6d4a8995682c9d55  mars-construction-proposal.json
f58618a18181744b65a1fb509e402078b47beaf232e1550cd3f1f72861a2db13  mars-qualification-proposal.json
SUMS
)
```

Require `deployed` and `running` both equal `PREVIOUS_COMMIT`, health true, update
running false, and branch `develop`. Stop on any refusal. Check that the previous
release images and runtime cache are retained and port `8093` is not already in use
(`sudo ss -ltn 'sport = :8093'`). From the VPS, check `sudo nginx -t` without changing
or reloading configuration. The owner previously confirmed DNS, certificate and
backend routing; a 502 for ABI 3 before it starts is expected, not acceptance.

Quiesce user writes. Run the **old** managed command before changing tooling/config
and record the precise pair it prints:

```bash
sudo "$CTL" backup
```

Keep the `*.sql.gz` and matching `*.browser-media.tar.gz` together. Verify both with
`sudo gzip -t "$SQL_BACKUP" "$MEDIA_BACKUP"` after setting those variables to the
printed paths. Preserve config and separate gallery/media/notes backups per the
[recovery guide](recovery-and-rollback.md). Do not proceed without the pre-0029 backup.

Check out the delivered commit and reinstall the tooling from it:

```bash
git switch --detach "$APPROVED_COMMIT"
test "$(git rev-parse HEAD)" = "$APPROVED_COMMIT"
sudo deploy/bin/emucatctl install
sudoedit /opt/emucat/config/app.env /opt/emucat/config/deploy.env
```

Set or retain these exact assignments (one occurrence per key, no quotes). Do not
change credentials, trusted proxies, `EMUCAT_GIT_URL`, deployment user or the legacy pin.

```dotenv
# app.env
BROWSER_EMULATION_ENABLED=true
PUBLIC_ORIGIN=https://emucat-test.dfri.info
BROWSER_RUNTIME_ORIGIN=https://emucat-runtime-test.dfri.info
BROWSER_CONSTRUCTION_RUNTIME_ORIGIN=https://emucat-runtime-abi3-test.dfri.info
```

```dotenv
# deploy.env
EMUCAT_ENVIRONMENT=test
EMUCAT_BRANCH=develop
EMUCAT_BIND_ADDRESS=10.0.0.2
EMUCAT_HTTP_PORT=8095
EMUCAT_BROWSER_RUNTIME_PORT=8094
EMUCAT_BROWSER_CONSTRUCTION_RUNTIME_PORT=8093
```

Do not set `BROWSER_CONSTRUCTION_RUNTIME_URL` or archive/pin paths manually. Check
that no server override is present; a stale override would take precedence. If one
exists, review and preserve it outside the configured path before proceeding.

```bash
sudo test ! -e /opt/emucat/config/browser-construction-runtime-pin.json
sudo test ! -L /opt/emucat/config/browser-construction-runtime-pin.json
sudo "$CTL" check
sudo "$CTL" update --expect "$APPROVED_COMMIT"
sudo "$CTL" status --json
curl -fsS http://10.0.0.2:8095/api/v1/ready
```

Require the new exact commit to be running and healthy. The managed update independently
acquires both pins, stages both runtimes, runs migrations `0029` and `0030` on this B4
baseline and performs host readiness checks. A healthy same-commit update is a no-op.

## 3. VPS and Windows — verify HTTPS, headers and reachability before approval

On the VPS, check the **direct** reverse proxy over TLS (no Cloudflare). If Nginx does
not listen on loopback, set `VPS_NGINX_IP` to its actual listening address instead.
On Windows do not use `--resolve`: repeat the checks through public DNS/Cloudflare.

```bash
VPS_NGINX_IP=127.0.0.1
APP=emucat-test.dfri.info
LEGACY=emucat-runtime-test.dfri.info
ABI3=emucat-runtime-abi3-test.dfri.info
LEGACY_DIGEST=39b1be28e305199178adb2235ac1fb57685e37687153ebddc53d31ffc895c535
ABI3_DIGEST=f31da9d0b3590088cca104ab41b07178b9064c8f8ab4cf71ea56944ba301e7ad
curl -fsS --resolve "$APP:443:$VPS_NGINX_IP" "https://$APP/api/v1/ready"
curl -fsSI --resolve "$APP:443:$VPS_NGINX_IP" "https://$APP/"
curl -fsSI --resolve "$LEGACY:443:$VPS_NGINX_IP" "https://$LEGACY/$LEGACY_DIGEST/runtime.html"
curl -fsSI --resolve "$ABI3:443:$VPS_NGINX_IP" "https://$ABI3/$ABI3_DIGEST/runtime.html"
curl -sS -o /dev/null -w '%{http_code}\n' --resolve "$ABI3:443:$VPS_NGINX_IP" "https://$ABI3/api/v1/ready"
curl -sS -o /dev/null -w '%{http_code}\n' --resolve "$ABI3:443:$VPS_NGINX_IP" "https://$ABI3/$LEGACY_DIGEST/runtime.html"
```

```powershell
curl.exe -fsS 'https://emucat-test.dfri.info/api/v1/ready'
curl.exe -fsSI 'https://emucat-test.dfri.info/'
curl.exe -fsSI 'https://emucat-runtime-test.dfri.info/39b1be28e305199178adb2235ac1fb57685e37687153ebddc53d31ffc895c535/runtime.html'
curl.exe -fsSI 'https://emucat-runtime-abi3-test.dfri.info/f31da9d0b3590088cca104ab41b07178b9064c8f8ab4cf71ea56944ba301e7ad/runtime.html'
curl.exe -sS -o NUL -w '%{http_code}\n' 'https://emucat-runtime-abi3-test.dfri.info/api/v1/ready'
curl.exe -sS -o NUL -w '%{http_code}\n' 'https://emucat-runtime-abi3-test.dfri.info/39b1be28e305199178adb2235ac1fb57685e37687153ebddc53d31ffc895c535/runtime.html'
```

Require HTTP 200 for intended pages, 404 for the API and wrong digest, the two exact
runtime origins in the app's `frame-src`, and `frame-ancestors https://emucat-test.dfri.info`
plus immutable cache on successful runtime HTML. A successful runtime response must
not set cookies or carry an `X-Frame-Options` header that blocks cross-origin framing.
The Cloudflare `SAMEORIGIN` on the pre-activation error page is not evidence about
the success response. If Cloudflare differs from direct Nginx on a successful URL,
stop before approval and have the owner resolve the edge policy.

## 4. MARS — compare live catalogue, verify local firmware, then import

```bash
umask 077
sudo "$CTL" export-browser-construction > "$STAGE/live-before.json"
node -e 'const s=require(process.argv[1]); if(s.snapshotSha256 !== process.argv[2]) process.exit(1)' \
  "$STAGE/live-before.json" 5659d7bd49998a4db429cd00f9f752925dfadd475a5cedf17696fe99b69f34fa
```

A different census is a stop condition: transfer only that snapshot privately to
Windows, re-run [reconciliation](inventory-reconciliation.md) and regenerate both
review packages. Do not override the digest or choose an ambiguous membership.

Identify the running application API using `sudo docker ps --filter
label=com.docker.compose.service=api`; set `API_CONTAINER` to the exact MARS API ID.
Check the identity and audit the real `/data/browser-media` before attempting import:

```bash
sudo docker exec "$API_CONTAINER" sh -eu -c 'test "$EMUCAT_BUILD_COMMIT" = "$1"' sh "$APPROVED_COMMIT"
sudo docker exec -i "$API_CONTAINER" sh -ec '
  file=$(mktemp)
  trap "rm -f -- \"$file\"" EXIT
  cat >"$file"
  node dist/browser-construction/cli.js audit-inventory-firmware "$file" /data/browser-media
' < "$STAGE/live-before.json" > "$STAGE/firmware-audit.json"
node -e '
  const audit = require(process.argv[1]), proposal = require(process.argv[2]);
  const selected = new Set(proposal.crosswalk.filter(r => r.attach).map(r => r.attach.tupleId));
  const uses = audit.uses.filter(r => selected.has(r.tupleId));
  if (selected.size !== 85 || uses.length !== 225 || uses.some(r => r.status !== "verified")) process.exit(1);
' "$STAGE/firmware-audit.json" "$STAGE/mars-construction-proposal.json"
sudo "$CTL" import-browser-construction \
  --expect b7b6032011415ab592b0ef7ec8cd1c5ee7e229fce6060a7e6cb207dab87c756b \
  < "$STAGE/mars-construction-proposal.json"
sudo "$CTL" export-browser-construction > "$STAGE/live-after.json"
```

On the accepted baseline expect 88 inserted/recorded definitions and 85 attachments;
an exact retry is a no-op. Check the exported membership digests against the package:

```bash
node -e '
  const before = require(process.argv[1]), after = require(process.argv[2]), p = require(process.argv[3]);
  const scope = r => [r.profileId, r.revision, r.tupleId].join("/");
  const expected = new Map(p.crosswalk.filter(r => r.attach).map(r => [scope(r.attach), r.definitionDigest]));
  const attached = after.memberships.filter(r => r.attachedDigest);
  if (before.tuples.length !== 130 || after.memberships.length !== before.memberships.length ||
      attached.length !== 85 || attached.some(r => expected.get(scope(r)) !== r.attachedDigest)) process.exit(1);
' "$STAGE/live-before.json" "$STAGE/live-after.json" "$STAGE/mars-construction-proposal.json"
```

## 5. Protected review and explicit publication

On B5.6 or later use [Qualification Management or `emucatctl`](qualification-management.md).
The PowerShell calls below are a diagnostic reference for the B5.5 low-level API. Do not
repeat import or publication on an already completed MARS B5.5 rollout.

From the same PowerShell as step 1 (or set `$Qualification` again):

```powershell
$AppOrigin = 'https://emucat-test.dfri.info'
$Admin = Get-Credential -Message 'EmuCat MARS administrator'
$LoginBody = @{username=$Admin.UserName; password=$Admin.GetNetworkCredential().Password} | ConvertTo-Json -Compress
try {
  $Login = Invoke-RestMethod "$AppOrigin/api/v1/auth/login" -Method Post -ContentType 'application/json' -Body $LoginBody -SessionVariable AdminSession
} finally {
  Remove-Variable LoginBody,Admin
}
$Headers = @{'X-CSRF-Token'=$Login.csrfToken; Origin=$AppOrigin}
$Hardware = "$AppOrigin/api/v1/admin/browser-library/hardware"
$Root = "$Hardware/construction-qualification"
$Evidence = Get-Content -Raw -LiteralPath $Qualification
$Dry = Invoke-RestMethod "$Root/dry-run" -Method Post -WebSession $AdminSession -Headers $Headers -ContentType 'application/json' -Body $Evidence
$Expected = 'f58618a18181744b65a1fb509e402078b47beaf232e1550cd3f1f72861a2db13'
if ($Dry.packageSha256 -ne $Expected -or @($Dry.entries).Count -ne 20 -or
    @($Dry.entries | Where-Object qualification -eq experimental).Count -ne 16 -or
    @($Dry.entries | Where-Object qualification -eq validated).Count -ne 4 -or
    @($Dry.entries | Where-Object { $_.action -notin 'ready-for-approval','unchanged' }).Count) { throw 'Unexpected dry-run result; stop' }
$Dry.entries | Format-Table scope,qualification,revisionState,action
```

Stop to review each exact scope, including the 11 reported draft profiles/revisions.
Do not publish a different digest or broaden the reviewed set. Only after approval:

```powershell
$Approved = Read-Host 'Enter the exact approved qualification digest'
if ($Approved -cne $Expected) { throw 'Approval does not match the verified dry run' }
$Body = '{"approveSha256":"' + $Approved + '","evidence":' + $Evidence + '}'
$Published = Invoke-RestMethod "$Root/publish" -Method Post -WebSession $AdminSession -Headers $Headers -ContentType 'application/json' -Body $Body
if (@($Published.entries).Count -ne 20 -or @($Published.entries | Where-Object { $_.action -notin 'published-review','unchanged' }).Count) { throw 'Review publication was not confirmed' }
$Revisions = @($Dry.entries | ForEach-Object { ($_.scope -split '/')[0..1] -join '/' } | Sort-Object -Unique)
if ($Revisions.Count -ne 11) { throw 'Unexpected revision count; stop' }
foreach ($Pair in $Revisions) {
  $Profile, $Revision = $Pair -split '/'
  Invoke-RestMethod "$Hardware/profiles/$Profile/revisions/$Revision/publish" `
    -Method Post -WebSession $AdminSession -Headers $Headers `
    -ContentType 'application/json' -Body '{}'
}
$Confirmed = Invoke-RestMethod "$Root/dry-run" -Method Post -WebSession $AdminSession -Headers $Headers -ContentType 'application/json' -Body $Evidence
if (@($Confirmed.entries | Where-Object { $_.action -eq 'unchanged' -and $_.revisionState -eq 'published' }).Count -ne 20) { throw 'Review and revision state not confirmed' }
```

Revision publication and batch review are separate operations, not a cross-endpoint
transaction. After any failure, stop, inspect the fresh dry run/current revision state
before resuming, and never assume an uncertain publication result was not applied.
Revision publication makes the whole revision visible to existing catalogue rules;
it does not grant ABI 3 qualification to its other tuples.

## 6. Windows — acceptance before reopening writes

- In the Hardware Library and Creator verify **16 Experimental and 4 Validated exact
  ABI 3 scopes**; compare to the package, not just a count. Unreviewed or ambiguous
  configurations stay unavailable as ABI 3. Do not treat existing legacy options as
  newly approved ABI 3 instances.
- Create owner-private representatives of an Experimental floppy-only scope and a
  Validated HDD scope. Confirm correct runtime origin/digest and read-only floppy
  boot/input, and for the scoped HDD check Stop, cold restart, marker and gallery
  where applicable; close the sessions. Check another account cannot read/provision
  the owner-private assets without authorization.
- Reopen both existing browser VMs without rebinding: the legacy reference and B4
  configuration remain usable through their original launch path. Check legacy boot,
  input and screenshot gallery. Check native VM list/detail and Windows Agent health;
  no Agent update is required.
- In browser DevTools verify the cross-origin frame actually runs (no CSP/framing
  error), with no application cookie or Authorization on either runtime origin.
  Delete only disposable acceptance VMs using the app if required. Follow the
  [owner checklist](mars-acceptance-checklist.md).

## 7. MARS — failure and recovery

An archive acquisition refusal before activation leaves the previous release unchanged.
If reviews must be withdrawn, use the existing Hardware Library admin flow for their
exact scope; already delivered bytes cannot be revoked. Do not change a VM's binding.

```bash
sudo "$CTL" status --json
sudo "$CTL" logs api --tail 100
sudo "$CTL" rollback-app --to "$PREVIOUS_COMMIT"
```

If `0029`/`0030` were applied, the B4 release is **not** schema compatible: expect the
rollback guard to refuse. Keep writes quiesced and use the **pre-update** matched pair,
not the backup taken by construction import. Identify and stop the exact MARS project
containers (`sudo docker ps --filter label=com.docker.compose.project=<checked-project>`,
then `sudo docker stop` those application/runtime IDs). Confirm the previous images/cache
still exist. An authorized DBA restores SQL to an empty, isolated recovery database,
keeps the old database, and sets the application account's existing permissions on the
replacement. Example using a DBA-provisioned client option file (0600) and empty
`RECOVERY_DB`, without a password on the command line:

```bash
set -o pipefail
sudo gzip -t "$SQL_BACKUP" "$MEDIA_BACKUP"
sudo gzip -dc "$SQL_BACKUP" | sudo mariadb --defaults-extra-file="$DBA_OPTIONS" "$RECOVERY_DB"
```

Restore the paired `firmware`/`library` tree to a staged directory with the existing
application ownership and keep the displaced tree:

```bash
BROWSER_MEDIA=/opt/emucat/data/browser-media
RECOVERY_MEDIA=$(sudo mktemp -d /opt/emucat/data/browser-media-recovery.XXXXXXXX)
sudo mkdir "$RECOVERY_MEDIA/restored"
sudo tar --no-same-owner -xzf "$MEDIA_BACKUP" -C "$RECOVERY_MEDIA/restored"
sudo chown -R --reference="$BROWSER_MEDIA" "$RECOVERY_MEDIA/restored"
sudo chmod --reference="$BROWSER_MEDIA" "$RECOVERY_MEDIA/restored"
sudo mv -- "$BROWSER_MEDIA" "$RECOVERY_MEDIA/displaced"
sudo mv -- "$RECOVERY_MEDIA/restored" "$BROWSER_MEDIA"
sudoedit /opt/emucat/config/app.env
```

Keep the app stopped if any restore or move fails. Restore separate gallery/notes
data as needed, per the [matched recovery procedure](recovery-and-rollback.md).
Point `DB_NAME` at the restored database, restore previous environment values
(including removing the ABI 3 origin), then run the same
`rollback-app --to "$PREVIOUS_COMMIT"` and `status --json`. If the tool already records
the prior commit but its containers are unhealthy, use the
[same-release repair procedure](../../../deployment.md#13-rolling-back-and-its-limits), not
a forced ref or direct downgrade. Verify old legacy health and binding identities before
reopening traffic. Do not delete the original DB, backup or displaced media during recovery.
