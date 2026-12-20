# B5g.4-R3 / B5g.5b — Owner rollout and rollback

This is an application-only managed update from
`720311bfcc03f25e4e696692f60c8431592fe0be` with schema `0041_browser_vm_publication`.
Use only the full candidate SHA in the release verification report, after confirming the
exact revision passed the publication gates. No new runtime package, migration, Agent,
environment variable, deployment tooling install, or infrastructure change. Retain the
installed ABI 2 and ABI 3 pins, the existing reviewed 44-scope receipt, and the managed
Firmware Library. Do not reimport the corpus or copy a target-bound MOON package to MARS.
The Configurator needs the already enabled browser, firmware, hardware configuration and
generated execution features, and the existing originals listed in the [hardware report](b5g5b-hardware-expansion.md).
An `inventory-only` result with missing firmware is a prerequisite failure, not a reason to
approve a replacement by name or size.

## MARS owner acceptance

Use the existing test host configured to follow `develop`. In the first command, paste the exact
verified SHA from the release report. Before applying, read `status` and confirm the installed
SHA and schema above, the runtime and feature flags, the qualification receipt, and no incomplete
operation. If the host is on a different baseline, stop and reconcile that installation separately.

```bash
set -euo pipefail
[[ $(hostname -s) == mars ]]
read -r -p 'Verified candidate SHA: ' Candidate
[[ $Candidate =~ ^[0-9a-f]{40}$ ]]
Ctl=/opt/emucat/tooling/bin/emucatctl
sudo "$Ctl" status --json
sudo "$Ctl" update --expect "$Candidate"
sudo "$Ctl" status --json
```

Confirm the running SHA is `$Candidate`, the schema and runtime/receipt are unchanged, and run
the [owner acceptance checklist](b5g5b-hardware-expansion.md#persistence-and-owner-acceptance).

## Windows PowerShell promotion after owner acceptance

Only the owner promotes. Abort if either ref moved. Do not force-push or merge another head.

```powershell
$Candidate = Read-Host 'Accepted full candidate SHA'
if ($Candidate -cnotmatch '^[0-9a-f]{40}$') { throw 'Expected a full SHA' }
$ExpectedMain = '720311bfcc03f25e4e696692f60c8431592fe0be'
git fetch origin main develop
if ($LASTEXITCODE -ne 0) { throw 'Fetch failed' }
if ((git rev-parse origin/main).Trim() -cne $ExpectedMain) { throw 'main moved' }
if ((git rev-parse origin/develop).Trim() -cne $Candidate) { throw 'develop changed' }
git merge-base --is-ancestor $ExpectedMain $Candidate
if ($LASTEXITCODE -ne 0) { throw 'Not a fast-forward candidate' }
$MainLine = git ls-remote origin refs/heads/main
if ($LASTEXITCODE -ne 0 -or -not $MainLine -or $MainLine.Split()[0] -cne $ExpectedMain) {
    throw 'Remote main moved or could not be read'
}
git push origin "${Candidate}:refs/heads/main"
if ($LASTEXITCODE -ne 0) { throw 'Promotion not confirmed; inspect remote main' }
$MainLine = git ls-remote origin refs/heads/main
if ($LASTEXITCODE -ne 0 -or -not $MainLine -or $MainLine.Split()[0] -cne $Candidate) {
    throw 'Wrong remote main'
}
```

## MOON

After promotion, if MOON is already on `720311bf…` and `0041_browser_vm_publication`, the frontend
**Apply update** action may execute this ordinary managed update. Verify that the offered SHA
is the exact accepted SHA. The equivalent CLI is:

```bash
set -euo pipefail
[[ $(hostname -s) == moon ]]
read -r -p 'Accepted candidate SHA: ' Candidate
[[ $Candidate =~ ^[0-9a-f]{40}$ ]]
Ctl=/opt/emucat/tooling/bin/emucatctl
sudo "$Ctl" status --json
sudo "$Ctl" update --expect "$Candidate"
sudo "$Ctl" status --json
```

If MOON still precedes 0041, **do not use the frontend**. Reconcile R2 first using its
[MOON CLI runbook](b5g4-r2-public-browser-catalog.md#owner-deployment-and-rollback); the gate
enforced by `deploy/bin/deployment.sh` requires a disposable restore against the exact
installed MariaDB patch version. For the documented MOON MariaDB 10.11.14 baseline, use:

```bash
sudo /opt/emucat/tooling/bin/emucatctl update --expect "$Candidate" --restore-image mariadb:10.11.14
```

Use that command with the actual approved target and a reconciled baseline; do not skip a
required private catalog/qualification transition from an older release. An incomplete
operation must be resumed with its original flags and inputs, not rerun from the frontend.
Verify installed SHA, schema, runtime/receipt and public/private smoke checks. No action on `doubu1`.

## Rollback

On either host, when the pre-update release is the R2 baseline and schema is still 0041,
the normal schema-compatible rollback is:

```bash
sudo /opt/emucat/tooling/bin/emucatctl rollback-app --to 720311bfcc03f25e4e696692f60c8431592fe0be
sudo /opt/emucat/tooling/bin/emucatctl status --json
```

This requires retained images. It does not undo VM creations, revisions, media writes or
qualification records; generated VM bindings remain stored independently of the recipe
picker. Do not apply this rollback command to an installation with an unresolved migration.
For recovery across schema versions, use the matching protected checkpoint and
[managed recovery](../../deployment.md#12-backups-and-recovery), not a schema downgrade or
manual deletion of the migration record.
