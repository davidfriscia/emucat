# B5f.5 — One managed update on MARS

Use this procedure only with the full approved `develop` SHA in the delivery
message. That commit contains the B5f.5 runtime pin and release qualification
descriptor. The [immutable ABI 3 artifact](https://github.com/davidfriscia/pcjs/releases/tag/pcx86-emucat-abi3-b5f5)
is separate from the private bundle. Do not execute on MOON or the VPS.

The expected baseline is the owner's accepted B5f.4-R1 installation. Confirm
that with live `emucatctl status --json` rather than inferring it from a report.
Finish Workbench saves and close active sessions. Keep the existing app flags,
ABI 2 pin and private library setup. This release adds no SQL migration,
Windows Agent change, host service, proxy change, or separate `emucatctl install`
step. The approved update selects its existing compatible CLI bundle itself.

## Private transfer from Windows

Use the full approved application SHA from the release handoff as `$Approved`
and the existing verified owner SSH destination, including the owner account,
as `$Mars`. Use an owner-only MARS home for the transfer. Run from the EmuCat
checkout. Verify the SHA and local bundle digest before the one transfer:

```powershell
git fetch origin develop
if ($LASTEXITCODE -ne 0) { throw 'Could not verify the remote develop revision' }
if ((git rev-parse origin/develop).Trim() -ne $Approved) {
  throw 'The approved develop revision does not match the remote'
}
$Bundle = 'C:\Users\david\.copilot\session-state\66886ae0-c084-4c37-8162-2e62990bb6d4\files\catalog-private-v2\b5f5-private-deployment.json'
$BundleSha256 = '0a1d13b93073e2679c97f3e27af11b6691ab0c87964dfb1e359d32a7b66af5b9'
if ((Get-FileHash -LiteralPath $Bundle -Algorithm SHA256).Hash -ne $BundleSha256) {
  throw 'The B5f.5 private bundle does not match the approved checksum'
}
scp.exe -o StrictHostKeyChecking=yes $Bundle "${Mars}:b5f5-private-deployment.json"
```

The bundle checksum is `catalogImports.bundleSha256` in the approved release
descriptor. Its hardware, construction and qualification SHA-256 values are
also pinned there. Transfer only the bundle, not the component packages,
disposable DOS fixtures or test ISO. The bundle stays out of Git and the
runtime release.

## One update and one approval

In the existing owner shell on MARS, set `APPROVED` to the same full SHA.
The application administrator password is requested by the managed tool; do
not put it in a shell variable or file.

```bash
set -Eeuo pipefail
test "$(hostname -s | tr '[:lower:]' '[:upper:]')" = MARS
[[ $APPROVED =~ ^[0-9a-f]{40}$ ]]
sudo /opt/emucat/tooling/bin/emucatctl status --json
bundle="$HOME/b5f5-private-deployment.json"
chmod 600 "$bundle"
printf '%s  %s\n' 0a1d13b93073e2679c97f3e27af11b6691ab0c87964dfb1e359d32a7b66af5b9 "$bundle" | sha256sum -c
read -r -p 'EmuCat administrator username: ' ADMIN
sudo /opt/emucat/tooling/bin/emucatctl update --expect "$APPROVED" \
  --qualification-package "$bundle" --admin "$ADMIN"
sudo /opt/emucat/tooling/bin/emucatctl status --json
```

The [managed B5c.3 update](../../b5c/b5c3-mars-runbook.md) checks the retained
catalog and pinned inputs before maintenance. After one approval and a verified
matched checkpoint, it imports the two hardware definitions and attaches their
constructions. It then verifies the complete catalog and publishes only the
exact qualifying scopes, before bringing normal ingress back. The report
records the import, qualification and readiness results and is saved under
`/opt/emucat/state/operations/`.

Verify the approved app SHA, unchanged ABI 2, the B5f.5 ABI 3 archive
`178bcba9caaf38221edd1fda8dad76c5a87e1765229d37a4a3d9e13edf76f97f`,
and 44 verified scopes (16 Experimental, 28 Validated), with two new verified
catalog associations. There is no separate hardware import,
manual attachment, or qualification wizard in the happy path. Publication is
not the owner's functional acceptance.

## Owner checks and recovery

- Start an existing ABI 2 VM and a previously qualified ABI 3 VM. Confirm the
  existing bindings, keyboard, floppy and storage actions.
- In the COMPAQ DeskPro 386 family, create a disposable Sound Blaster VM.
  Listen for a known DOS PCM and FM test; check Mute/Volume, Pause, Resume,
  Reset and Stop. Windows 95 setup and drivers remain a separate owner check.
- In the IBM 5170 family, create the ATAPI VM. Upload or scan a private data
  ISO, browse via CD-ROM, and verify directory, file read, eject and replacement.
  Copy a marker to HDD, save to Server, cold-boot and verify the copy. Neither
  the Save commands nor the writable floppy library should show the ISO.

If interrupted, use the status report and resume the exact operation with
the same verified package:

```bash
sudo /opt/emucat/tooling/bin/emucatctl update --expect "$APPROVED" --resume "$OPERATION" \
  --qualification-package "$bundle" --admin "$ADMIN"
```

Do not manually replay the imports or edit qualification rows. For an
application/runtime rollback, first confirm the previous SHA and retention in
the operation report and use `sudo /opt/emucat/tooling/bin/emucatctl rollback-app
--to "$PREVIOUS"`. This preserves the new catalog rows and does not restore
the database or guest media. For a deliberate data rollback use the matched
checkpoint into clean targets under the [backup and recovery procedure](../../../deployment.md#12-backups-and-recovery).
Do not overwrite data modified since the checkpoint.
