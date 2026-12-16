# B5f.4 — MARS runbook

## 1. Verify source and prepare the private transfer

Use MARS with the healthy B5f.3-R1 catalog, the Creator correction
`da130820ba09df985d8a0230dafbaa513010c095`, schema 0034, and the B5c.2 runtime.
The 40 prior scoped reviews must be published, and the ANSI101 and ISO102 revisions
must still be drafts. Complete active Workbench saves. The managed update retains the
independent ABI 2 pin. No tooling reinstall, environment edits, migration, hardware import,
firmware transfer, or reset is required. Do not override the tracked ABI 3 pin on the host.

The exact private artifacts are outside Git:

| File in the workstation's B5f.4 directory | File SHA-256                                                       | Canonical approval or import digest                                |
| ----------------------------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------ |
| `b5f4-iso102-construction.json`           | `8fe4cf2f29da239ee526dce03bddc9f7e640c46d8a048f82d7c2ce407c43fa2c` | `b87e02ba1c652d73b0b8585c036330fed2c6b12763e54fc3a325abc8aac569c7` |
| `b5f4-qualification-review.json`          | `37185e87d634efd146367506c5732b9fbfe6478ce01da5fbaad5036c4e53c0fc` | Same as file                                                       |

Do not substitute the single-scope B5c.2 ANSI evidence file: this rollout expects both
enhanced revisions to be draft and publishes them in the consolidated batch.

On the workstation:

```powershell
$repo = 'C:\Users\david\src\emucat'
$lab = 'C:\Users\david\.copilot\session-state\642f47c2-f3b4-46f1-9857-b2ad0df70182\files\b5f4'
Set-Location $repo
if ((git symbolic-ref --short HEAD) -ne 'develop') { throw 'Use the develop checkout' }
git fetch origin develop
if ($LASTEXITCODE) { throw 'Cannot verify origin/develop' }
$release = git log -1 --diff-filter=A --format=%H origin/develop -- docs/browser-emulation/b5f/b5f4/mars-runbook.md
if ($release -notmatch '^[0-9a-f]{40}$' -or (git rev-parse origin/develop) -ne $release) {
    throw 'The reviewed update is not the current develop tip'
}
git pull --ff-only origin develop
if ($LASTEXITCODE -or (git rev-parse HEAD) -ne $release) { throw 'Workstation checkout is not the approved update' }
gh release verify pcx86-emucat-abi3-b5f4 -R davidfriscia/pcjs
if ($LASTEXITCODE) { throw 'Runtime release verification failed' }
$mars = Read-Host 'Verified MARS SSH destination'
ssh.exe -o StrictHostKeyChecking=yes $mars 'install -d -m 700 /home/david/b5f4'
if ($LASTEXITCODE) { throw 'Cannot create the private staging directory' }
scp.exe -o StrictHostKeyChecking=yes "$lab\b5f4-iso102-construction.json" `
  "$lab\b5f4-qualification-review.json" "${mars}:/home/david/b5f4/"
if ($LASTEXITCODE) { throw 'Private transfer failed' }
$release
```

## 2. Attach the ISO definition without changing availability

In the owner shell on MARS:

```bash
set -Eeuo pipefail
test "$(hostname -s | tr '[:lower:]' '[:upper:]')" = MARS
cd /home/david/b5f4
umask 077
CTL=/opt/emucat/tooling/bin/emucatctl
sudo "$CTL" status --json > app-before.json
printf '%s  %s\n' \
  8fe4cf2f29da239ee526dce03bddc9f7e640c46d8a048f82d7c2ce407c43fa2c b5f4-iso102-construction.json \
  37185e87d634efd146367506c5732b9fbfe6478ce01da5fbaad5036c4e53c0fc b5f4-qualification-review.json \
  | sha256sum -c
sudo "$CTL" export-browser-construction > before-iso.json
sudo "$CTL" import-browser-construction \
  --expect b87e02ba1c652d73b0b8585c036330fed2c6b12763e54fc3a325abc8aac569c7 \
  < b5f4-iso102-construction.json
sudo "$CTL" export-browser-construction > after-iso.json
jq -e 'any(.memberships[];
  .profileId == "profile-a62c82a9687f47525c55" and .revision == 1 and
  .tupleId == "config-78932b0cc9b38a949776" and .state == "draft" and
  .attachedDigest == "1032edf598816c4144dbe2ca8faba5260be305a5d6a08074360e57cf8b3112a0"
)' after-iso.json
jq -e 'any(.memberships[];
  .profileId == "profile-9ca2f8ef45bb51cc5358" and .revision == 1 and
  .tupleId == "config-b45ca793cb6eeed2eaa3" and .state == "draft" and
  .attachedDigest == "232bba58d6ada01f92871b622ebdd728e83465663a6b7e61b2c1603b96752946"
)' after-iso.json
```

Expect one definition in scope and one new attachment, no other replacements. The ISO
definition already exists from B5f.3, so it need not be inserted again. An exact retry
has no new attachment. The operation verifies the actual private firmware and takes a
paired SQL/media checkpoint. Merely attaching a draft does not enable ISO on B5c.2.

Before the update, reconcile the actual census on the workstation, using the same `$mars`,
`$lab` and `$repo`. The verifier must exit successfully:

```powershell
scp.exe -o StrictHostKeyChecking=yes "${mars}:/home/david/b5f4/after-iso.json" "$lab\mars-after-iso.json"
if ($LASTEXITCODE) { throw 'Could not retrieve the MARS census' }
$node = 'C:\Users\david\portable\node-v22.18.0-win-x64\node.exe'
Set-Location $repo
& $node .\deploy\bin\deployment.mjs catalog .\deploy\release-qualification.json `
  "$lab\b5f4-qualification-review.json" .\deploy\browser-construction-runtime-pin.json `
  "$lab\mars-after-iso.json"
if ($LASTEXITCODE) { throw 'MARS catalog does not match the qualified release; stop' }
```

## 3. Activate the application, runtime and qualification as one managed update

The handoff contains the literal published SHA and update command. Do not run a standalone
B5f.4 qualification dry run while B5c.2 is active: the archive/profile will not match.
The managed update stages and verifies the new hash-pinned runtime, shows the proposed
plan, takes a quiescent backup, performs the dry run against the staged runtime, checks the
exact approved revision impact and only then publishes. Enter the existing MARS EmuCat
administrator username and password when asked. No guest media are fetched from GitHub.

```bash
read -r -p 'EmuCat administrator username: ' ADMIN
read -r -p 'Verified B5f.4 EmuCat develop SHA: ' RELEASE
[[ $RELEASE =~ ^[0-9a-f]{40}$ ]]
sudo "$CTL" update --expect "$RELEASE" \
  --qualification-package /home/david/b5f4/b5f4-qualification-review.json --admin "$ADMIN"
```

Expect schema 0034, no ABI 2 change, archive
`dccc9c4951f77e75f5b9985a1cf634d6a008216431f3b243a01e1e73e51a7ab4`, profile
`8afbed0d1bccc1284b5a4b5e0de68d658bb53b0b54bcc50bcf18df47e8040c31`,
and 42 confirmed scopes: 16 Experimental, 26 Validated, with only two new draft
revisions becoming published. The approved revision impact is
`b71d5e4d96119c463c0a6400e566bcbdc4a0912ef6ec174b99a2e884dca613b2`.
Retain the managed operation ID and both package files.

## 4. Verify and accept

```bash
sudo "$CTL" status --json > app-after.json
sudo "$CTL" export-browser-construction > catalog-after.json
sudo -v
qualification_input() {
  local password
  IFS= read -r -s -p 'EmuCat administrator password: ' password </dev/tty || return 1
  printf '\n' >/dev/tty
  printf '%s\n' "$password"
  unset password
  cat -- /home/david/b5f4/b5f4-qualification-review.json
}
qualification_input | sudo -n "$CTL" qualify-browser-construction dry-run "$ADMIN" \
  > qualification-verified.json
jq -e '
  .verified and (.canPublish | not) and .conflicts == [] and
  .packageSha256 == "37185e87d634efd146367506c5732b9fbfe6478ce01da5fbaad5036c4e53c0fc" and
  .revisionImpactSha256 == "b71d5e4d96119c463c0a6400e566bcbdc4a0912ef6ec174b99a2e884dca613b2" and
  (.entries | length == 42 and all(.action == "unchanged" and .revisionState == "published"))
' qualification-verified.json
```

Do not run a second publication. Check old ABI 2 and ABI 3 VMs, a mixed-floppy VM,
HDD cold boot and selective NVRAM, and complete the [keyboard acceptance](owner-acceptance.md).
An unrecognized Italian national-layout character is not evidence of a lost controller scan;
record both physical and guest evidence. MOON remains out of scope.

## 5. Recover or roll back

If the managed update is interrupted, inspect `emucatctl status` and the recorded operation
report before retrying. Resume the same approved SHA, operation ID and unchanged package
using `emucatctl update --expect "$RELEASE" --resume "$OPERATION"
--qualification-package /home/david/b5f4/b5f4-qualification-review.json --admin "$ADMIN"`;
set `OPERATION` to the exact ID printed for that interrupted update. Do not use SQL or rerun
an uncertain publication. The [paired recovery guide](../../../deployment.md#12-backups-and-recovery)
governs separate restoration of checkpoint data.

To roll back only application/runtime to the retained B5c.2 baseline:

```bash
sudo /opt/emucat/tooling/bin/emucatctl rollback-app \
  --to da130820ba09df985d8a0230dafbaa513010c095
```

The prior 40 B5c.2 qualifications are retained. Application rollback does not undo the
ISO attachment, new review rows, published revisions, or guest saves. New B5f.4-only reviews
do not authorize B5c.2 launches. Revert before creating production ISO VMs if its physical
acceptance is not satisfactory, rather than rebinding or deleting such VMs afterward.
