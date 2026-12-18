# One managed MARS rollout — B5g.1 through B5g.3

The expected installed release is B5f.5-R1 `ef20a6de351e03f07c48f04efdb311c0d250f286`, with its existing 44 reviewed scopes and catalog. Do not separately install B5g.1/2. This update adds migrations 0035–0037, the standalone firmware inbox and the v2 authoring/launch path. ABI 2 and the Windows Agent are unchanged. Only do this on MARS. No developer command in this procedure has been run against the live host.

For the first attempt's `EAGAIN` preflight failure, use the [B5g.3-R1 retry](b5g3-r1-correction-report.md#retry-on-mars). Reuse the transferred bundle, feature flags, and inbox. Start a new operation, not a resume.

## Prerequisites and single private transfer

Stop guest sessions and complete explicit media saves first. Proceed only once the delivery identifies the exact application SHA, immutable runtime and freshly reviewed 44 scopes, and provides the integrated private bundle. Never substitute the earlier B5f.5 review or the standalone 118-entry bundle. On Windows run at the repository root with `$Approved` set to the delivered full SHA and `$Mars` set to the owner's already trusted SSH destination (`user@host`).

The private integration bundle has **19,186,998 bytes** and SHA-256
`72a7ba73231e993a9d1792a9ca4be644878516e4070a63188d991eef003e1730`. The independent
[ABI 3 artifact](https://github.com/davidfriscia/pcjs/releases/tag/pcx86-emucat-abi3-b5g3)
is not transferred in this bundle.

```powershell
git fetch origin develop
if ($LASTEXITCODE -ne 0 -or (git rev-parse origin/develop) -cne $Approved) {
  throw 'The verified develop head is not the approved release'
}
$descriptor = git show "${Approved}:deploy/release-qualification.json" | ConvertFrom-Json
$Bundle = 'C:\Users\david\.copilot\session-state\bff92dd3-863b-4f3d-a06f-1b3c14e471e6\files\b5g3-private-deployment.json'
if ((Get-FileHash -LiteralPath $Bundle -Algorithm SHA256).Hash -ne $descriptor.integrationBundle.sha256) {
  throw 'The private B5g.3 integration bundle failed verification'
}
scp.exe -o StrictHostKeyChecking=yes $Bundle "${Mars}:b5g3-private-deployment.json"
if ($LASTEXITCODE -ne 0) { throw 'Private transfer failed' }
```

The bundle contains the exact new qualification package and the previously prepared firmware bundle; it is not an emulator artifact. Use the existing owner-controlled `app.env` editor to set `FIRMWARE_LIBRARY_ENABLED=true`, `HARDWARE_CONFIGURATION_ENABLED=true` and `GENERATED_BROWSER_EXECUTION_ENABLED=true`. Keep the existing browser, persistence and isolated-origin configuration. If the private `/opt/emucat/firmware-inbox` does not already exist, provision it with the same UID/GID as the managed browser media directory; it is a separate **read-only** container mount. For the default root:

```bash
inbox=/opt/emucat/firmware-inbox
test ! -L "$inbox"
if [[ ! -e $inbox ]]; then
  sudo install -d -m 0750 \
    -o "$(stat -c %u /opt/emucat/data/browser-media)" \
    -g "$(stat -c %g /opt/emucat/data/browser-media)" -- "$inbox"
fi
```

For a custom separately configured `EMUCAT_FIRMWARE_STAGING_DIR`, verify its canonical path, location under `EMUCAT_ROOT`, permissions and separation from managed/release data instead. Never stage the combined deployment bundle in the inbox.

## One update and approval

Set `APPROVED` to the delivered exact commit and `EXPECTED_BUNDLE_SHA256` to the delivered private bundle hash. Use the existing owner command on MARS; it refreshes its compatible approved CLI bundle rather than requiring a separately published runtime installer. The operator supplies the administrator login at the original prompt, not via a stored password.

```bash
set -Eeuo pipefail
test "$(hostname -s | tr '[:lower:]' '[:upper:]')" = MARS
[[ $APPROVED =~ ^[0-9a-f]{40}$ ]]
sudo /opt/emucat/tooling/bin/emucatctl status --json
bundle="$HOME/b5g3-private-deployment.json"
chmod 600 "$bundle"
printf '%s  %s\n' "$EXPECTED_BUNDLE_SHA256" "$bundle" | sha256sum -c
read -r -p 'EmuCat administrator username: ' ADMIN
sudo /opt/emucat/tooling/bin/emucatctl update --expect "$APPROVED" --allow-infrastructure \
  --restore-image mariadb:11.8.6 --qualification-package "$bundle" --admin "$ADMIN"
```

Inspect the printed baseline before allowing the update. MARS reports `11.8.6-MariaDB-5ubuntu0.1`; use `mariadb:11.8.6` for the isolated restore, or the exact matching patch image if MARS is later upgraded. The CLI authenticates and separates both private inputs, verifies the existing catalog and runtime before maintenance, creates and rehearses a matched checkpoint, applies additive migrations, reconciles firmware, and publishes only the fresh scope evidence to the exact new artifact. It starts normal ingress only after the managed checks; there are no separate manual import or qualification actions.

## Owner checks and recovery

- Confirm the candidate SHA, unchanged ABI 2, the expected dual-version ABI 3 manifest, 44 approved historical scopes and a healthy private catalog. Launch one existing ABI 2 and one existing ABI 3 VM.
- In Firmware Library inspect an original, an equivalent RAW representation and the unresolved PCjr path. Inspect and commit a compatible owner file, then associate it explicitly with a known route.
- Create an IBM AT reference using the historical selection; customize DeskPro with SB2, resolve the parallel conflict explicitly, and confirm the generated machine displays Experimental / Untested. Use a saved preset revision to create another machine and confirm no older VM changes.
- Write a guest marker on a disposable disk, save explicitly, cold-boot from the expected Local/Server copy, verify floppy and optional optical media, and stop.

If interrupted use the operation report and resume the exact SHA with the same bundle, administrator, and `--resume "$OPERATION"`. Do not replay partially applied DDL or attach new evidence to an old artifact. Disable generated authoring/execution via configuration if keeping the new binary while investigating. Rolling back to B5f.5-R1 after 0037 requires a matched database and managed-media restore into clean targets, then the existing approved rollback procedure. Hardware or code rollback does not roll back guest writes made since the checkpoint. Do not restore only SQL or automatically overwrite any newer master.
