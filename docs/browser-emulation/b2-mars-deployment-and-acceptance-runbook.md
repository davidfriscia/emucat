# B2 — MARS deployment and acceptance

**B2 package v1 compatibility:** the released importer requires the recorded reference, approver
and date as manifest fields. Reuse the original package or the existing recorded values for
this same fixture; do not solicit a new declaration or treat these fields as a license check.
An importer with migration `0024_browser_reference_optional_declaration` can also verify legacy
v1 packages and prepare a declaration-free v2 package. Do not prepare v2 for an existing v1 binding:
only an exact retry of the original is accepted. An importer from the B2 release cannot read v2.
See [ADR 0071](../decisions/0071-separate-technical-development-and-licensing.md) for current
governance and the proposed follow-up. Use the qualified EmuCat commit from the implementation
handoff and the published runtime in the [B2 completion report](b2-completion-report.md).
Do not run this on MOON.

## 1. Preconditions and runtime HTTPS origin

Use the existing MARS SSH entry, `test` / `develop`, `/opt/emucat`, the existing private IBM AT VM,
and its existing owner. Check `emucatctl status` rather than assuming the workstation revision is
deployed. The B2 path accepts only the exact three reference assets and keeps their bytes private.
Do not recreate the VM or repeat B1 acceptance.

Choose a dedicated, owner-controlled runtime DNS name, distinct from `emucat-test.dfri.info`.
Point it at the existing TLS reverse proxy. Provision a certificate for that exact name using the
site's normal TLS workflow. On the **external** proxy, add a dedicated HTTPS vhost; do not add runtime
locations to the EmuCat application host. For Nginx, adapt this to the verified proxy and certificate
addresses (no MARS runtime hostname or certificate path is assumed):

```nginx
server {
    listen 443 ssl;
    server_name <runtime-hostname>;
    ssl_certificate <runtime-certificate>;
    ssl_certificate_key <runtime-private-key>;
    location / {
        proxy_pass http://<verified-EmuCat-bind-address>:8081;
        proxy_set_header Host $host;
        proxy_set_header Cookie "";
        proxy_set_header Authorization "";
        proxy_hide_header Set-Cookie;
    }
}
```

Run `nginx -t` before the site's usual proxy reload. Forward the runtime host unchanged and do not add
an `X-Frame-Options` header or replace the runtime's restrictive CSP on that vhost. The runtime service
binds to the existing `EMUCAT_BIND_ADDRESS`; expose its upstream port only to the trusted proxy.
Use `EMUCAT_BROWSER_RUNTIME_PORT` in `deploy.env` if the default `8081` is already reserved, and use
the same port in the proxy. No token is required for the public PCjs release asset. The runtime origin
has no API, application session, or browser media mount.

In `/opt/emucat/config/app.env`, preserve the existing `PUBLIC_ORIGIN` and set:

```dotenv
BROWSER_RUNTIME_ORIGIN=https://<runtime-hostname>
BROWSER_EMULATION_ENABLED=true
```

## 2. Prepare and transfer the package from Windows

If the verified original package is available, set `$Package` to its local path and skip to
transfer. To rebuild, use the qualified `develop` checkout with Node 22 and its locked pnpm
dependencies. No local API, web server or database is needed. Run from the EmuCat root in
PowerShell, with pnpm available:

```powershell
$Pcjs = 'C:\Users\david\src\pcjs'
$Assessment = 'C:\Users\david\emucat-assessments\browser-emulation\pcjs'
$Bios = Join-Path $Pcjs 'machines\pcx86\ibm\5170\rom\bios\1985-11-15\ATBIOS-REV3.json5'
$Cga = Join-Path $Pcjs 'machines\pcx86\ibm\video\cga\IBM-CGA.json5'
$Floppy = Join-Path $Assessment 'test-media\IBM PC-DOS\3.30\Ibm330_1.img'
$Approver = Read-Host 'Approver as recorded for the existing B2 v1 package'
$ApprovalDate = Read-Host 'Date as recorded for the existing B2 v1 package (YYYY-MM-DD)'
$Rights = Read-Host 'Existing B2 v1 declaration reference'
$Package = Join-Path ([IO.Path]::GetTempPath()) ("emucat-b2-reference-" + [Guid]::NewGuid().ToString('N') + '.json')
pnpm.cmd install --frozen-lockfile
if ($LASTEXITCODE -ne 0) { throw 'Cannot install the qualified checkout dependencies' }
pnpm.cmd build:contracts
if ($LASTEXITCODE -ne 0) { throw 'Cannot build EmuCat contracts' }
pnpm.cmd --filter @emucat/api exec tsx src/browser-workbench/reference-cli.ts prepare $Bios $Cga $Floppy $Approver $ApprovalDate $Rights $Package
if ($LASTEXITCODE -ne 0) { throw 'Reference media preparation failed' }
```

The package verifies the three allowlisted source lengths and hashes and the approved data formats.
It contains no reference XML, prebuilt hard disk, or runtime JavaScript. The v1 manifest participates
in the package digest: if rebuilding, keep its recorded values exact and verify the resulting digest
against the original before a retry. Keep the package and any separate historical declaration private;
the package includes the firmware and installation floppy and is not a Git or GitHub release artifact.

On a checkout with v2 support, for an **unbound** fixture and only after deploying the matching API,
use the same `prepare` command without `$Approver`, `$ApprovalDate` or `$Rights`. Use
`pnpm --filter @emucat/api exec tsx src/browser-workbench/reference-cli.ts verify $Package` to verify
either version and report its digest without importing it. The MARS-only restriction still applies.

Transfer the verified package:

```powershell
$Mars = Read-Host 'Existing MARS SSH host entry'
$RemotePackage = ssh $Mars 'umask 077; mktemp "$HOME/emucat-b2-reference.XXXXXXXX.json"'
if ($LASTEXITCODE -ne 0 -or -not $RemotePackage) { throw 'Cannot create temporary package path on MARS' }
scp $Package "${Mars}:$RemotePackage"
if ($LASTEXITCODE -ne 0) { throw 'Reference media transfer failed' }
$RemotePackage
```

## 3. Update tooling, deploy, and import on MARS

From a dedicated MARS Bash session, capture the previous deployed commit and use the **published full
EmuCat commit** given by the implementation handoff. Fetch with the installed tool and install the **new**
tooling from that exact revision in the existing Git mirror:

```bash
set -e -o pipefail
ctl=/opt/emucat/tooling/bin/emucatctl
sudo "$ctl" status
sudo "$ctl" check-update
read -r -p 'Published and qualified B2 EmuCat commit: ' B2_COMMIT
[[ $B2_COMMIT =~ ^[0-9a-f]{40}$ ]] || exit 1
mirror=/opt/emucat/repo.git
latest=$(sudo -u emucat-deploy git -C "$mirror" rev-parse --verify refs/remotes/origin/develop)
[[ $B2_COMMIT == "$latest" ]] || exit 1
tooling_src=$(mktemp -d)
sudo -u emucat-deploy git -C "$mirror" archive "$B2_COMMIT" | tar -xf - -C "$tooling_src" || exit 1
(cd "$tooling_src" && sudo deploy/bin/emucatctl install) || exit 1
sudo "$ctl" check
sudo "$ctl" update --yes --expect "$B2_COMMIT"
```

`update` verifies the pinned runtime before backup, migration, or activation. It does not build the
runtime. Stop on any error. After a successful update, verify the application readiness and public
runtime manifest over **HTTPS**, using the published digest from the report:

```bash
curl -fsS https://emucat-test.dfri.info/api/v1/ready
read -r -p 'Configured runtime HTTPS origin: ' RUNTIME_ORIGIN
read -r -p 'Published runtime SHA-256: ' RUNTIME_SHA256
[[ $RUNTIME_SHA256 =~ ^[0-9a-f]{64}$ ]] || exit 1
curl -fsS "$RUNTIME_ORIGIN/$RUNTIME_SHA256/manifest.json"

read -r -p 'Exact package path printed by the Windows preparation step: ' REFERENCE_PACKAGE
sudo "$ctl" import-browser-reference < "$REFERENCE_PACKAGE"
```

Import takes its own matched backup and verifies the deployed application/runtime, the package and
schema before binding the existing VM. A retry of the same verified package preserves the owner and
does not replace already bound bytes. Retain the transfer file until the import and the owner launch
have been verified. Never retry with edited manifest fields or a changed asset.

## 4. Guest installation and acceptance

This sequence passed on the pinned PCx86 2.30 reference configuration in the local B2 integrated
Workbench. Repeat it on MARS only after the deployment and import checks above. It uses the single write-protected
360 KiB PC-DOS 3.30 installation floppy, not the floppy referenced by the upstream XML or the
supplemental utilities disk.

1. Sign in as the existing owner and open the [reference VM detail](https://emucat-test.dfri.info/vms/pcjs/IBM%20AT%20-%20Reference%20Machine).
   Open [Workbench](https://emucat-test.dfri.info/vms/pcjs/IBM%20AT%20-%20Reference%20Machine/workbench)
   and check the approved D11 presentation and tool layout at 1440 × 900.
2. Insert the installation floppy in A and start with the blank session hard disk. At the date and time
   prompts press Enter to retain the defaults. Run `VER` and `DIR A:`. Expect IBM PC-DOS 3.30 and a
   readable system disk.
3. Run `FDISK`. On fixed disk 1 create a maximum-sized **primary DOS partition** and confirm it is
   active. On the blank disk the qualified sequence accepted the defaults with Enter in **FDISK
   Options**, **Create DOS Partition**, and at the question about making the partition active.
   Verify each prompt before pressing Enter. Press Enter once more at **System will now restart**.
   Leave the installation floppy in drive A.
4. Boot from A again and run `FORMAT C: /S`. **This erases C:**; use it only on the new volatile
   reference disk. At the confirmation type `y`, wait for the echo, and press Enter. Wait for system
   transfer and press Enter if prompted for a volume label. Wait for the DOS prompt. There is no
   separate `SYS C:` step.
5. Run `COPY A:\FDISK.COM C:\FDISK.COM`. At a clean DOS prompt, after writes have finished, eject A,
   then **Stop** and **Start** without closing the Workbench. If the controller refuses an operation
   as busy, let it finish and retry explicitly. A successful Stop is not proof of guest filesystem
   consistency. Expect a cold boot to `C:`; run `VER`, `DIR C:\`, `ECHO EMUCAT-B2>C:\B2.TXT`, and
   `TYPE C:\B2.TXT` to verify the installed system and a guest write.
6. Use both keyboards and check guest input, display mode and scaling, and insert/eject of the qualified
   floppy. Stop and start again in the same session and verify `TYPE C:\B2.TXT` still succeeds.
7. Select **Capture Screenshot** and then **Save to Gallery**; find the image in the VM's private
   gallery. Close Workbench after its warning.
   Reopen and verify the hard disk starts blank again; the screenshot should still be in the gallery.
8. Check one existing native VM through the usual catalog and agent workflow. Record the deployed
   revision, browser/version and any failed or unexecuted check; do not certify them as passed.

## 5. Failure and recovery

- For download, digest, compatibility or staging errors, correct the exact cause and retry `update`.
  Never switch to a different asset/tag without a reviewed EmuCat pin. For import failures, retain the
  package; safe retry with identical bytes cannot overwrite a different binding.
- For a schema-compatible application rollback, run
  `sudo /opt/emucat/tooling/bin/emucatctl rollback-app --to <previous-full-commit>`. The tool checks the
  applied migration history and uses the verified runtime cached for that commit. Do not replace cached
  bundles to repair an update manually.
- A rollback across migration `0023` requires an offline, matching restore; no down migration exists.
  Follow [Backups and recovery](../deployment.md#12-backups-and-recovery). For a B2 backup keep the
  adjacent `.browser-media.tar.gz` with its `.sql.gz`; restore the matching immutable `firmware` and
  `library` directories to `/opt/emucat/data/browser-media/` offline, with the configured API ownership
  and restrictive permissions. Never restore staging. Keep the existing screenshot/notes file backups
  separately as usual. Verify the restored runtime, private binding and gallery before reopening.
