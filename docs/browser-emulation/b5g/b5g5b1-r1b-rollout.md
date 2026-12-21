# B5g.5b.1-R1b — Rollout gates

**NO-GO until the delivery record supplies exact published identities and passing evidence.**
Do not use the prior qualification package with R1b, transfer private fixtures, or run these
steps on an intermediate candidate. Keep the previous app release, ABI 2 and ABI 3 archives,
runtime allowlist entries, and a matched SQL/Browser Media checkpoint for rollback.

## Windows PowerShell — verify and transfer

Before delivery, the developer must have verified the exact EmuCat commit with both
deployment Docker `verify` targets forced to execute, and must have replayed the historical
runtime scopes and proved populated rollback and subsequent re-upgrade. From a matching
schema-0041 host there should be no migration for this capability; reconcile any different
schema or catalog state before proceeding.

Set `$Approved`, `$Review`, and `$Mars` only from the verified delivery record and the
owner's trusted SSH destination. The delivery record must also name the exact PCjs commit
and immutable release, archive, manifest, and profile digests, and qualification package SHA-256.

```powershell
git fetch origin develop
if ($LASTEXITCODE -ne 0 -or (git rev-parse origin/develop) -cne $Approved) { throw 'Unexpected develop head' }
$Release = git show "${Approved}:deploy/release-qualification.json" | ConvertFrom-Json
if ($Release.release -ne 'B5g.5b.1-R1b') { throw 'Not the R1b release' }
if ((Get-FileHash -LiteralPath $Review -Algorithm SHA256).Hash -ine $Release.packageSha256) {
    throw 'Wrong qualification package'
}
scp.exe -o StrictHostKeyChecking=yes $Review "${Mars}:b5g5b1-r1b-qualification-review.json"
if ($LASTEXITCODE -ne 0) { throw 'Private transfer failed' }
```

## MARS Bash — one managed update

Set `APPROVED`, `PACKAGE_SHA256` and `ADMIN` from the exact delivery and a valid EmuCat admin.
Use the existing HTTPS tooling checkout. Do not overwrite local edits or use a different
tip. Check the installed release/origins and verify the matched backup/rehearsal disposition
before refreshing tooling or deploying.

For the test-only follow-up after the failed `web:verify` operation
`02f218cc-aa09-41ec-aba0-ea0cb865cf5a`, use the new exact `develop` SHA and start a
fresh update, not `--resume` for the old SHA. If the R1b tooling bootstrap was
already installed for that attempt, do not reinstall it: the deployment tooling
and runtime pins are unchanged. Reuse the package already on MARS if its checksum
matches; otherwise transfer the original R1b package from Windows. The failed
verify did not activate a new application release (`rollback: not_needed`).

```bash
set -euo pipefail
cd "$HOME/src/emucat-tooling"
[[ -z $(git status --porcelain) ]]
git fetch https://github.com/davidfriscia/emucat.git refs/heads/develop
[[ $(git rev-parse FETCH_HEAD) == "$APPROVED" ]]
git switch --detach "$APPROVED"
ctl=/opt/emucat/tooling/bin/emucatctl
sudo "$ctl" status --json
package="$HOME/b5g5b1-r1b-qualification-review.json"
printf '%s  %s\n' "$PACKAGE_SHA256" "$package" | sha256sum --check
chmod 600 "$package"
# Run install only if the R1b tooling bootstrap has not already been installed.
# sudo bash deploy/bin/emucatctl install
sudo "$ctl" update --expect "$APPROVED" --qualification-package "$package" --admin "$ADMIN"
sudo "$ctl" status --json
```

`--expect`, `--qualification-package` and `--admin` take a full commit, an absolute
file path and a username, respectively. Prefer the interactive confirmation and admin
password prompt; `--yes` skips confirmation and `--password-stdin` must be paired with
`--yes` when supplying the password via protected stdin. Do not put credentials in the
command line. Use `--restore-image mariadb:MAJOR.MINOR.PATCH` when a required restore
rehearsal needs the exact installed MariaDB version; do not assume MOON's inventory
from an old report. Use the recorded operation UUID and original arguments to resume
an interrupted update. No feature switch, new runtime origin or proxy limit change is
expected for a reconciled installation.

Verify health, ABI 3 manifest identity and isolated origin, and the unchanged ABI 2
origin. Check real Setup, cold restore, DOS, disk reads/writes, Local reload, Server
from an independent profile, Both, and saved Reset. Verify a legacy seed remains available
and an incompatible revision cannot save. Roll back rather than accepting a failed
mandatory check. For a schema-compatible rollback use
`sudo /opt/emucat/tooling/bin/emucatctl rollback-app --to "$PREVIOUS"` with the recorded
previous release; preserve the data and the earlier runtime. Use matched backup recovery
only when necessary; restoring a backup can replace successful saves made since it was taken.

## MOON Bash and doubu1 Bash — only after owner promotion

Only the owner promotes after MARS acceptance. On Windows PowerShell, set `$Approved` to
that exact accepted SHA and `$ExpectedMain` to the recorded pre-promotion remote head:

```powershell
git fetch origin main develop
if ($LASTEXITCODE -ne 0) { throw 'Fetch failed' }
if ((git rev-parse origin/main) -cne $ExpectedMain -or (git rev-parse origin/develop) -cne $Approved) {
    throw 'Remote refs do not match the approved promotion'
}
git merge-base --is-ancestor $ExpectedMain $Approved
if ($LASTEXITCODE -ne 0) { throw 'Not a fast-forward promotion' }
git push origin "${Approved}:refs/heads/main"
if ($LASTEXITCODE -ne 0) { throw 'Promotion not confirmed; inspect remote main' }
$MainLine = git ls-remote origin refs/heads/main
if ($LASTEXITCODE -ne 0 -or -not $MainLine -or $MainLine.Split()[0] -cne $Approved) {
    throw 'Unexpected remote main after promotion'
}
```

Verify the same qualification package hash, then repeat the private `scp.exe` with
the owner's MOON SSH destination instead of MARS. Do not transfer MARS guest inputs or
settings. On MOON Bash, enter its existing tooling checkout and validate its own
rehearsal, retained release and matched backup. Fetch `main` over HTTPS in place of
`develop`, verify `FETCH_HEAD` and detach at `$APPROVED`. Confirm the configured
deployment branch is `main` before running:

```bash
set -euo pipefail
[[ $(hostname -s) == moon && $(git rev-parse HEAD) == "$APPROVED" ]]
ctl=/opt/emucat/tooling/bin/emucatctl
package="$HOME/b5g5b1-r1b-qualification-review.json"
printf '%s  %s\n' "$PACKAGE_SHA256" "$package" | sha256sum --check
chmod 600 "$package"
sudo "$ctl" status --json
sudo bash deploy/bin/emucatctl install
sudo "$ctl" update --expect "$APPROVED" --qualification-package "$package" --admin "$ADMIN"
sudo "$ctl" status --json
```

On doubu1 only if the ABI 3 vhost explicitly allowlists digests, apply the
[existing edge procedure](../production-consolidation/03-production-infrastructure-changes.md#runtime-and-doubu1-nginx):
back up the effective vhost outside the include tree, add the new verified archive digest
to the existing alternatives, retain prior digests and the unchanged six-file match,
run `sudo nginx -t`, and reload only if valid. Verify the served manifest after the MOON
update and that a non-allowlisted path is rejected. No other Nginx or Cloudflare change.
