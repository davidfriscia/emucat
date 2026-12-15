# B5f.3-R1 — MARS deployment

## Scope and inputs

MARS only. Current baseline is `5ab24e7f3ec31b78aa2f5fecd642045bc02e122f`, active
B5c.2 runtime, schema 0034, and the published B5f.3 scopes. There is no tooling reinstall,
configuration change, runtime pin change, new service or migration. Do not touch MOON.

The exact fork source is `66bf9c592e9384d2c14482b197c2a63bd6c1d482` on
`b5f3-r1-deskpro-disks`. No fork checkout is required for deployment. The private
packages were prepared from that Git object; no runtime artifact is introduced.

On the workstation, download only the implementation Git ref (no private files through Git).
Resolve the implementation commit that introduced this runbook and verify that it remains the
approved remote tip. The full SHA is also included in the delivery handoff. A commit cannot
contain a literal copy of its own SHA.

```powershell
Set-Location 'C:\Users\david\src\emucat'
git fetch origin develop
if ($LASTEXITCODE) { throw 'Cannot verify origin/develop' }
$release = git log -1 --diff-filter=A --format=%H origin/develop -- docs/browser-emulation/b5f/b5f3-r1/deployment-runbook.md
if ($release -notmatch '^[0-9a-f]{40}$' -or (git rev-parse origin/develop) -ne $release) {
    throw 'The reviewed R1 release is not the current develop tip'
}
$release
```

The offline package directory is
`C:\Users\david\.copilot\session-state\642f47c2-f3b4-46f1-9857-b2ad0df70182\files\b5f3-r1`.

| File                          | File SHA-256                                                       | Canonical digest used by import                                    |
| ----------------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------ |
| `b5f3-r1-hardware.json`       | `bff4109785c09319c6fb5ac0458319ce10081b121eaef0535d81908e6a723439` | Same as file                                                       |
| `b5f3-reviewed.json`          | `dc5b096c84c86e9c7537f3086716c60a461569f2a9cdcbe06a239ea7e5fc2320` | `c55e695d7066e7e927c88bc2787411e3cc759d6ebf62f0938bf7374eca092a28` |
| `b5f3-r1-b5c2-l3-review.json` | `d08380bac40b838b349eb79cb3f017442c2cf6196d36ddaa273e147fb03dfbc9` | Same as file                                                       |

Do not substitute the B5f.3 file of the same name in the parent directory. The
`b5f3-r1-inventory.json` and `b5f3-crosswalk-report.json` in the R1 directory are offline
verification inputs, not deployed packages. Keep firmware originals and guest evidence private.

Use your existing verified MARS SSH destination when prompted:

```powershell
$lab = 'C:\Users\david\.copilot\session-state\642f47c2-f3b4-46f1-9857-b2ad0df70182\files\b5f3-r1'
$mars = Read-Host 'Verified MARS SSH destination'
ssh.exe -o StrictHostKeyChecking=yes $mars 'install -d -m 700 /home/david/b5f3-r1'
if ($LASTEXITCODE) { throw 'Cannot create the private MARS staging directory' }
scp.exe -o StrictHostKeyChecking=yes "$lab\b5f3-r1-hardware.json" "$lab\b5f3-reviewed.json" `
  "$lab\b5f3-r1-b5c2-l3-review.json" "${mars}:/home/david/b5f3-r1/"
if ($LASTEXITCODE) { throw 'Private transfer failed' }
```

## Update and attach

Run only in the verified MARS owner shell. Finish open Workbench sessions before the update.
Use the exact approved SHA printed above or the literal update command from the handoff.

```bash
set -Eeuo pipefail
test "$(hostname -s | tr '[:lower:]' '[:upper:]')" = MARS
cd /home/david/b5f3-r1
umask 077
CTL=/opt/emucat/tooling/bin/emucatctl
read -r -p 'Verified R1 EmuCat develop SHA: ' RELEASE
[[ $RELEASE =~ ^[0-9a-f]{40}$ ]]
sudo "$CTL" status --json > b5f3-r1-app-before.json
sudo "$CTL" update --expect "$RELEASE"
printf '%s  %s\n' \
  bff4109785c09319c6fb5ac0458319ce10081b121eaef0535d81908e6a723439 b5f3-r1-hardware.json \
  dc5b096c84c86e9c7537f3086716c60a461569f2a9cdcbe06a239ea7e5fc2320 b5f3-reviewed.json \
  | sha256sum -c
sudo "$CTL" export-browser-construction > b5f3-r1-before-hardware.json
sudo "$CTL" import-browser-library \
  --expect bff4109785c09319c6fb5ac0458319ce10081b121eaef0535d81908e6a723439 < b5f3-r1-hardware.json
sudo "$CTL" export-browser-construction > b5f3-r1-before-attachment.json
```

With the documented B5f.3 baseline and no unrelated catalog additions, expect 3 hardware
receipts, 148 tuples, 151 memberships, 393 firmware bindings and 114 disk bindings.
The source-scoped additions are 12 draft memberships in six revision-2 profiles.
Check the census and the offline crosswalk before importing construction definitions. Stop
on a conflicting membership, firmware use or disk association; do not repair with SQL.

Reconcile it on the workstation using the exact checked-in B5c.2 profile digest and the
original private package. Use the same verified `$mars` and `$lab` PowerShell values:

```powershell
scp.exe -o StrictHostKeyChecking=yes "${mars}:/home/david/b5f3-r1/b5f3-r1-before-attachment.json" $lab
if ($LASTEXITCODE) { throw 'Cannot retrieve the MARS census' }
$profile = Join-Path (Split-Path $lab -Parent) 'b5f3-b5c2-profile.json'
Set-Location 'C:\Users\david\src\emucat'
$node = 'C:\Users\david\portable\node-v22.18.0-win-x64'
$env:Path = "$node;$env:Path"
& "$node\corepack.cmd" pnpm --filter '@emucat/api' pcx86:construction reconcile-inventory `
  'C:\Users\david\src\pcjs' "$lab\b5f3-r1-inventory.json" "$lab\b5f3-r1-hardware.json" `
  "$lab\b5f3-r1-before-attachment.json" $profile `
  '5a1a7589578f3c9777eb158fcd683287773b4d4a2a0e8d53687e2c1004df9da0' `
  "$lab\b5f3-r1-mars-reconciled.json"
if ($LASTEXITCODE) { throw 'MARS reconciliation refused' }
if ((Get-Content -Raw -LiteralPath "$lab\b5f3-r1-mars-reconciled.json" | ConvertFrom-Json).packageSha256 `
    -ne 'c55e695d7066e7e927c88bc2787411e3cc759d6ebf62f0938bf7374eca092a28') {
    throw 'MARS does not match the rehearsed crosswalk; stop before attachment'
}
```

Back on MARS:

```bash
jq -e '(.imports | length == 3) and (.tuples | length == 148) and
       (.memberships | length == 151) and (.firmware | length == 393) and (.disks | length == 114)' \
  b5f3-r1-before-attachment.json
sudo "$CTL" import-browser-construction \
  --expect c55e695d7066e7e927c88bc2787411e3cc759d6ebf62f0938bf7374eca092a28 < b5f3-reviewed.json
sudo "$CTL" export-browser-construction > b5f3-r1-after-attachment.json
jq -e --slurpfile before b5f3-r1-before-attachment.json '
  .imports == $before[0].imports and .tuples == $before[0].tuples and
  .firmware == $before[0].firmware and .disks == $before[0].disks and
  ([.memberships[] | select(.attachedDigest != null)] | length) ==
  (([$before[0].memberships[] | select(.attachedDigest != null)] | length) + 12)
' b5f3-r1-after-attachment.json
```

First import: `definitions=12`, `inserted=12`, `recorded=12`, `attached=12`; a completed
exact retry makes no new writes. Attachment does not make a scope selectable without a
published revision and an exact runtime-scoped review.

## Qualification dry run and publication

Review the original evidence locally and confirm all twelve attached tuples. The expected
ready dry run has twelve `ready-for-approval` entries with `qualification: validated`, six
draft revisions to publish with exactly two reviewed configurations each (no other members),
no conflicts and impact SHA-256 `e784a622371e7c9c20308bc8232acd5a3d82a82269235af0f03d2a9254712658`.
If the dry run already reports `verified: true`, do not publish again. If either digest, state,
or membership differs, stop and inspect rather than approving a newly returned digest blindly.

```bash
PACKAGE=/home/david/b5f3-r1/b5f3-r1-b5c2-l3-review.json
APPROVE=d08380bac40b838b349eb79cb3f017442c2cf6196d36ddaa273e147fb03dfbc9
IMPACT=e784a622371e7c9c20308bc8232acd5a3d82a82269235af0f03d2a9254712658
printf '%s  %s\n' "$APPROVE" "$PACKAGE" | sha256sum -c
read -r -p 'EmuCat administrator username: ' ADMIN
sudo -v
qualification_input() {
  local password
  IFS= read -r -s -p 'EmuCat administrator password: ' password </dev/tty || return 1
  printf '\n' >/dev/tty
  printf '%s\n' "$password"
  unset password
  cat -- "$PACKAGE"
}
qualification_input | sudo -n "$CTL" qualify-browser-construction dry-run "$ADMIN" \
  > b5f3-r1-qualification-dry-run.json
jq '{packageSha256,revisionImpactSha256,verified,canPublish,entries,revisions,conflicts}' \
  b5f3-r1-qualification-dry-run.json
```

After reviewing and approving the dry run, execute:

```bash
jq -e --arg approve "$APPROVE" --arg impact "$IMPACT" '
  .packageSha256 == $approve and .revisionImpactSha256 == $impact and
  .canPublish and (.verified | not) and .conflicts == [] and
  (.entries | length == 12 and all(.action == "ready-for-approval" and .qualification == "validated")) and
  (.revisions | length == 6 and all(.action == "publish" and .approvedConfigurations == 2 and .otherConfigurations == 0))
' b5f3-r1-qualification-dry-run.json
sudo -v
qualification_input | sudo -n "$CTL" qualify-browser-construction publish "$ADMIN" \
  --approve "$APPROVE" --impact "$IMPACT" > b5f3-r1-qualification-publication.json
jq -e '
  .verified and (.canPublish | not) and .conflicts == [] and
  (.entries | length == 12 and all(.action == "published-review" and .qualification == "validated")) and
  (.revisions | length == 6 and all(.state == "published"))
' b5f3-r1-qualification-publication.json
sudo "$CTL" export-browser-construction > b5f3-r1-after-qualification.json
```

The dry run does not mutate qualifications. The publishing transaction verifies the exact
archive/profile, firmware uses, primary templates, previous reviews and revision impact
again. It adds twelve reviews and publishes six new revisions, without rewriting old reviews
or VM bindings. If the response is ambiguous, use the same package for a new dry run.

## Owner acceptance and rollback

- Check both ABI 2 and ABI 3 creation and launch with the unchanged pins. For the seven
  DeskPro topologies, confirm Family → Configuration, with no profile selector or disk
  variants duplicated at that level. Check search and **Show unavailable configurations**.
- For each qualified geometry, confirm exact CHS and byte length, unchanged non-HDD
  summary, **Leave empty**, and ownership and binding on the new VM. Exercise both
  mixed bays, explicit saves, cold readback, and Gallery. Verify existing VM and NVRAM
  state separately, without transferring NVRAM between definitions.
- Keep the private backup made by update and the paired database/media checkpoint made
  by construction import. Only after verifying the previous release still exists:

```bash
sudo /opt/emucat/tooling/bin/emucatctl rollback-app \
  --to 5ab24e7f3ec31b78aa2f5fecd642045bc02e122f
```

Application rollback does not undo hardware imports, immutable attachments, qualification
reviews, disk masters, or OPFS. Use the [paired recovery procedure](../../../deployment.md#12-backups-and-recovery)
if a data rollback is required. Do not reset the catalog, delete associations or modify
the database manually. Stop on an uncertain result and re-export or repeat the same dry run
before attempting another mutation.
