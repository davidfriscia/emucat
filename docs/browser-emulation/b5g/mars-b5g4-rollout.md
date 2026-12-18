# MARS: one update from B5g.3-R1 to B5g.4

Expected installed SHA: `45c026cf712d7712f31e336f8a91a27d01e54e20`, schema
`0037_generated_browser_machines`. Keep the existing firmware inbox, feature
flags and separated runtime origins. No Windows Agent or ABI 2 update is needed.
Stop Workbenches and complete explicit media saves first. Obtain the exact
approved application SHA and private bundle identified in the delivery; do not
deploy an unqualified local candidate or reuse the B5g.3 private bundle as the
new qualification package.

The exact B5g.4 private package is **19,186,999 bytes**, SHA-256
`6ead81f095ed9eb6885d46c37012ab3656bf697e25c06798fd034c99df857cbe`.
Use the approved application SHA from the delivery and the package at:

```text
C:\Users\david\.copilot\session-state\bff92dd3-863b-4f3d-a06f-1b3c14e471e6\files\b5g4-private-deployment.json
```

On Windows, with `$Approved` set to the delivered commit, `$Bundle` set to the
delivered absolute private bundle path, and `$Mars` set to the trusted SSH
destination:

```powershell
git fetch origin develop
if ($LASTEXITCODE -ne 0 -or (git rev-parse origin/develop) -cne $Approved) {
  throw 'The verified develop head is not the approved release'
}
$descriptor = git show "${Approved}:deploy/release-qualification.json" | ConvertFrom-Json
if ((Get-FileHash -LiteralPath $Bundle -Algorithm SHA256).Hash -ne $descriptor.integrationBundle.sha256) {
  throw 'The private B5g.4 integration bundle failed verification'
}
scp.exe -o StrictHostKeyChecking=yes $Bundle "${Mars}:b5g4-private-deployment.json"
if ($LASTEXITCODE -ne 0) { throw 'Private transfer failed' }
```

On MARS set `APPROVED` to the delivered exact commit and `ADMIN` to the existing
administrator username. Use the already-installed owner entry point:

```bash
sudo /opt/emucat/tooling/bin/emucatctl update --expect "$APPROVED" --allow-infrastructure \
  --restore-image mariadb:11.8.6 --qualification-package "$HOME/b5g4-private-deployment.json" \
  --admin "$ADMIN"
```

Review the computed baseline and qualification counts before approving. The CLI
performs a matched checkpoint and isolated MariaDB 11.8.6 restore, applies
0038–0040, reconciles the already imported private firmware without replacing
its content, and publishes 44 exact reviews only for the new ABI 3 artifact.

Owner acceptance: check representative Vendor/firmware selections; start an
existing reviewed guest; mount and export 180 KiB on a compatible 5150; check
CMOS after cold boot; apply a keyboard or RAM edit to a stopped generated DOS VM
and verify the existing disk; then review and restore its previous hardware
without expecting disk rollback.

If interrupted, use `deployment-report` and `--resume` with the exact commit
and same bundle only for the documented in-progress operation. If the upgrade
has not attempted migrations, inspect the report's rollback outcome. After any
0038–0040 migration attempt, do not point the old application at migrated data:
preserve the current data, restore the matching pre-upgrade SQL and all media
archives into clean targets, verify checksums and inventory, then use the
approved rollback procedure for `45c026cf712d7712f31e336f8a91a27d01e54e20`.
Do not roll back guest writes or Server/Local copies implicitly. See the
[operator deployment and recovery guide](../../deployment.md).
