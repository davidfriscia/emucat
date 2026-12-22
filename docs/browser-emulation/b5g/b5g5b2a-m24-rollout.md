# B5g.5b.2a-B — Native M24/6300 rollout and recovery

Only use this procedure with an exact approved delivery record and passing publication
gates. A local candidate or a passed DOS boot is not authorization to update either host.
The [implementation](b5g5b2a-m24-implementation.md) records the two exact firmware uses.

## Windows preparation

The delivery record supplies the full candidate EmuCat commit, the runtime source and
artifact identities, the private review file path and checksum, and the private original
GO380 path. Do not copy the technical fixture corpus or OEM disks as part of deployment.
Set `$Approved`, `$Review`, `$Font`, `$PackageSha`, and `$Mars` from that record and the
trusted SSH configuration. The GO380 original and normalized SHA-256 are both
`2e0388c9e5c53432679a4a87fbe7705f55585420a55d2004ad2c1ea78119fda8`.

```powershell
git fetch origin develop
if (!$? -or (git rev-parse origin/develop) -cne $Approved) { throw 'Unexpected develop head' }
if ((Get-FileHash -LiteralPath $Review -Algorithm SHA256).Hash -ine $PackageSha) {
    throw 'Qualification package checksum mismatch'
}
$FontSha = '2e0388c9e5c53432679a4a87fbe7705f55585420a55d2004ad2c1ea78119fda8'
if ((Get-Item -LiteralPath $Font).Length -ne 4096 -or
    (Get-FileHash -LiteralPath $Font -Algorithm SHA256).Hash -ine $FontSha) {
    throw 'Incorrect GO380 source'
}
scp.exe -o StrictHostKeyChecking=yes $Review "${Mars}:b5g5b2a-qualification-review.json"
if (!$?) { throw 'Qualification package transfer failed' }
scp.exe -o StrictHostKeyChecking=yes $Font "${Mars}:olivetti-go380-258-pqbq.bin"
if (!$?) { throw 'GO380 transfer failed' }
```

The already managed, shared normalized BIOS 1.43 is required in the Firmware Library,
with its existing AT&T and Olivetti sources. Do not replace it or import the 1.44 halves.

## MARS update

Check `sudo /opt/emucat/tooling/bin/emucatctl status --json` first. The intended
starting pair is the reconciled schema-0041 B5g.5b.1-R1b application and
`pcx86-emucat-abi3-b5g5b1-r1b` archive
`f2e4ad715eb6986062b351a08a08fc06995ab2130e2a933aa39ec7593a2edd35`;
the exact predecessor rehearsed locally is application
`8ae97315a56b7c49995d82d02d62af3333e70805`.
Keep the exact installed app commit from the status as `PREVIOUS`. Stop if the
running baseline or backup/operation history differs from the delivery record. This
change does not introduce a migration or a feature flag. Existing browser emulation,
Firmware Library, Machine Configurator and generated execution flags must already be
enabled for acceptance. Do not copy environment configuration from another host.

Before the managed update, put the verified GO380 file into the existing private read-only
API inbox. Use the actual configured inbox path if it differs from the default here;
do not create a replacement storage directory. Use **Firmware Library → Scan inbox →
Inspect inbox → Commit** for this one file after checking the bytes, SHA-256 and
decoded identity displayed by inspection. Label it as the Olivetti GO380 character ROM.
The native recipe's reviewed route finds this exact representation; do not approve a
same-size substitute. The old app can import the generic character-ROM asset before the
new app exposes the native recipe.

```bash
set -euo pipefail
ctl=/opt/emucat/tooling/bin/emucatctl
package="$HOME/b5g5b2a-qualification-review.json"
font="$HOME/olivetti-go380-258-pqbq.bin"
inbox=/opt/emucat/firmware-inbox
chmod 600 "$package" "$font"
printf '%s  %s\n' "$PACKAGE_SHA256" "$package" | sha256sum --check
printf '%s  %s\n' '2e0388c9e5c53432679a4a87fbe7705f55585420a55d2004ad2c1ea78119fda8' "$font" | sha256sum --check
[[ $(stat -c %s "$font") == 4096 ]]
sudo test ! -e "$inbox/olivetti-go380-258-pqbq.bin"
sudo install -m 0640 -o "$(stat -c %u "$inbox")" -g "$(stat -c %g "$inbox")" \
  "$font" "$inbox/olivetti-go380-258-pqbq.bin"

# After committing the verified firmware in the Firmware Library:
cd "$HOME/src/emucat-tooling"
[[ -z $(git status --porcelain) ]]
git fetch https://github.com/davidfriscia/emucat.git refs/heads/develop
[[ $(git rev-parse FETCH_HEAD) == "$APPROVED" ]]
git switch --detach "$APPROVED"
sudo bash deploy/bin/emucatctl install
sudo "$ctl" update --expect "$APPROVED" --qualification-package "$package" --admin david
sudo "$ctl" status --json
```

The tooling reinstall supplies the changed ABI 3 profile verifier; it does not deploy the
application, change flags or provision a new runtime origin. Supply the admin password
at the normal prompt, not in shell history. Keep the matched prior app/runtime and
qualification records. Verify readiness and the reported active app and runtime against
the delivery record. On the existing ABI 3 runtime origin, fetch
`$RUNTIME_ORIGIN/$ARCHIVE_SHA256/manifest.json` and compare `sha256sum` to
`$MANIFEST_SHA256`. With the default deployment root, verify both the private cache and
the public static manifest without acquiring a new artifact:

```bash
cache=/opt/emucat/state/browser-runtimes
sudo node /opt/emucat/tooling/bin/browser-runtime.mjs verify \
  "$PWD/deploy/browser-construction-runtime-pin.json" "$cache"
printf '%s  %s\n' "$ARCHIVE_SHA256" "$cache/$ARCHIVE_SHA256/artifact.tar" | sudo sha256sum --check
curl --silent --show-error --fail --max-time 15 \
  "$RUNTIME_ORIGIN/$ARCHIVE_SHA256/manifest.json" |
  sha256sum | grep -Fx "$MANIFEST_SHA256  -"
```

Keep the ABI 2 pin unchanged. If and only if a reverse proxy has an
explicit ABI 3 digest allowlist, follow the
[existing additive edge procedure](../production-consolidation/03-production-infrastructure-changes.md#runtime-and-doubu1-nginx):
add the exact new digest alongside the old, keep the same six-file match, run `nginx -t`,
then reload. Verify the previous manifest before activation and the new one afterward;
the previous path becomes active again upon rollback. No other proxy change is needed.

## Owner acceptance on MARS

1. Boot the existing M24 CGA VM unchanged and an unrelated VM.
2. Select the distinct **Native Olivetti Graphics Controller** M24 preset, then boot
   the OEM DOS working copy. Check ordinary typing, the original glyphs, and both
   native text widths.
3. Use the delivered `M24DIAG.img` in B: and run `B:\M24DIAG.COM`. Advance through the
   phases with Enter: wide and narrow text, two CGA graphics modes, BIOS mode `40h`,
   direct programming with blanking and start-address changes, then page selection.
   Expect `M24 OGC DIAGNOSTIC PASS` and a return to DOS. `M24BOOT.img` is a quicker
   BIOS-driven visual probe that runs directly from drive A:.
4. Check Raw Pixels and Historical aspect, scaling and fullscreen. Capture native
   graphics, save it to Gallery, and inspect its thumbnail and full-size image.
5. Write/read only on a personal floppy working copy, persist it using the configured
   destination, then check Machine Reset and cold restart.
6. With a stopped generated v2 CGA machine, explicitly revise its adapter to OGC;
   verify the same VM and media. Use **Restore previous hardware** to return to CGA
   and confirm the Gallery and floppy identities did not change.

## Promotion and recovery

Only the owner promotes the exact MARS-accepted `develop` SHA to `main`. Verify both
remote refs and require a fast-forward promotion. On MOON use the same checksum-verified
review and privately imported GO380 representation, obtain the approved SHA from `main`
instead of `develop`, verify MOON's own starting state, refresh tooling, and run the
same managed update. Do not use MARS guest state or its configuration on MOON. Consult
the [MOON baseline and promotion procedure](../production-consolidation/06-moon-deployment-runbook.md)
if MOON is not already on the reconciled predecessor.

For application rollback, close active Workbenches and, if needed, restore prior CGA
hardware explicitly while the new app is still active. Otherwise keep native definitions
unchanged: the old app/runtime will not launch them. Keep aliases, firmware associations,
media and Gallery intact so the exact native definition is usable again after re-upgrade.
Do not roll back schema 0041 or restore an old SQL/Browser Media backup over newer saves.

```bash
sudo /opt/emucat/tooling/bin/emucatctl rollback-app --to "$PREVIOUS"
sudo /opt/emucat/tooling/bin/emucatctl status --json
```

Confirm the matched prior runtime digest and qualification state. A later re-upgrade
uses the original reviewed app commit, exact runtime and checksum-verified qualification
package; verify the retained native VM and media again. Recover from backup only when
needed, using the existing matched-media recovery procedure.
