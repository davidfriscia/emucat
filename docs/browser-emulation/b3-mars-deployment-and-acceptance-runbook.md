# B3 — MARS deployment and acceptance

Do not run until the [completion report](b3-completion-report.md) records successful local
qualification and the published `develop` commit and verified package have been handed off.
Use that exact commit and package, not a moving branch tip or a rebuilt package.
Do not run this procedure on MOON.

## 1. Preconditions and one transfer

Keep the existing B2 application and runtime origins (`https://emucat-test.dfri.info` and
`https://emucat-runtime-test.dfri.info`), upstreams (`10.0.0.2:8095` and `10.0.0.2:8094`),
browser feature flag, and verified PCx86 2.30 pin. No proxy, Agent, NAS or VM change is required.
Use the normal [deployment prerequisites](../deployment.md#2-host-prerequisites), including MariaDB 11.4
or newer, and the existing MARS SSH entry. Reinstall `emucatctl` from the qualified revision
because it adds the paired-backup library import operation.

On Windows, set `$Mars` to the existing MARS SSH host entry.

The verified population package is
`C:\Users\david\.copilot\session-state\c061f800-9847-430a-94e5-52caed856286\files\b3-pcjs-hardware-7461b71-complete.json`
(format 1, 16,901,622 bytes, SHA-256
`84d5a66f55d34b58f03eeff946f68d636610b0d7740b7ee2db8220b17cbee080`).
Do not transfer it until the release gate above is satisfied.

Once qualified, run:

```powershell
$Package = 'C:\Users\david\.copilot\session-state\c061f800-9847-430a-94e5-52caed856286\files\b3-pcjs-hardware-7461b71-complete.json'
$ExpectedSha256 = '84d5a66f55d34b58f03eeff946f68d636610b0d7740b7ee2db8220b17cbee080'
$Actual = (Get-FileHash -LiteralPath $Package -Algorithm SHA256).Hash
if ($Actual -ne $ExpectedSha256) { throw 'Unexpected browser library package SHA-256' }
$RemotePackage = ssh $Mars 'umask 077; mktemp "$HOME/emucat-b3-library.XXXXXXXX.json"'
if ($LASTEXITCODE -ne 0 -or -not $RemotePackage) { throw 'Cannot create private MARS transfer file' }
scp $Package "${Mars}:$RemotePackage"
if ($LASTEXITCODE -ne 0) { throw 'Browser library package transfer failed' }
$RemotePackage
```

Do not upload the package to GitHub or serve it from either web origin.

## 2. Deploy and import once

On MARS, set `B3_COMMIT` and `PACKAGE_SHA256` from the qualified handoff and `PACKAGE` to the
absolute path returned by the transfer.

```bash
set -e -o pipefail
[[ $B3_COMMIT =~ ^[0-9a-f]{40}$ && $PACKAGE_SHA256 =~ ^[0-9a-f]{64}$ ]]
printf '%s  %s\n' "$PACKAGE_SHA256" "$PACKAGE" | sha256sum --check

ctl=/opt/emucat/tooling/bin/emucatctl
mirror=/opt/emucat/repo.git
sudo "$ctl" status
sudo "$ctl" check-update
latest=$(sudo -u emucat-deploy git -C "$mirror" rev-parse --verify refs/remotes/origin/develop)
[[ $B3_COMMIT == "$latest" ]]
tooling_src=$(mktemp -d)
sudo -u emucat-deploy git -C "$mirror" archive "$B3_COMMIT" | tar -xf - -C "$tooling_src"
(cd "$tooling_src" && sudo deploy/bin/emucatctl install)
rm -r -- "$tooling_src"
sudo "$ctl" check
sudo "$ctl" update --yes --expect "$B3_COMMIT"

curl -fsS https://emucat-test.dfri.info/api/v1/ready
curl -fsS https://emucat-runtime-test.dfri.info/55b2b662433ea7493ebee490b235663c4a657c04eaa5129414b1dd809b3d1bac/manifest.json
sudo "$ctl" import-browser-library --expect "$PACKAGE_SHA256" < "$PACKAGE"
sudo "$ctl" status
```

Retain the transfer file until acceptance. No SQL statements, individual firmware uploads or
recreation of the B2 reference machine are part of deployment.

## 3. Owner acceptance

1. In administration, confirm that the hardware and firmware libraries are populated. Inspect an IBM,
   a COMPAQ and another family, including firmware bindings, availability and exact disk geometry.
   Confirm that inventory alone did not make additional tuples validated or launchable.
2. As administrator, create or batch-import a software title with an ordered media set. Confirm image
   metadata, ordering and an unavailable/unsupported reason where applicable.
3. As the existing IBM AT owner, open the existing VM and Workbench. Confirm the IBM PC-DOS 3.30
   reference set and existing gallery, inspect Collections and Image List, insert/eject eligible
   media, and boot the guest from the original installation floppy. Follow the
   [B2 guest procedure](b2-mars-deployment-and-acceptance-runbook.md#4-guest-installation-and-acceptance)
   if checking installation and cold boot. Do not mount media intended only for cataloging.
4. Smoke-test one existing native VM through the usual catalog and Agent workflow. Record the
   deployed commit and any failed or unexecuted check.

## 4. Failure and recovery

Stop on an integrity, compatibility, backup or configuration error. Keep the original package and the
reported matching `.sql.gz` and `.browser-media.tar.gz` files. Never substitute an edited manifest
or a different firmware file for a safe retry. Use the import's pre-import pair to undo only
population, or the pre-update pair to undo the database upgrade as well. A rollback past a migration
requires an offline matched restore; `rollback-app` refuses an application that does not know the
current migration history. Follow [Backups and recovery](../deployment.md#12-backups-and-recovery) and
the [B2 recovery procedure](b2-mars-deployment-and-acceptance-runbook.md#5-failure-and-recovery).
Restore the matching private `firmware` and `library` content with API ownership and restrictive
permissions; do not restore staging. Keep separate gallery and notes backups as usual.
