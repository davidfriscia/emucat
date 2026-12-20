# Merge and Release Promotion Runbook

**Owner-only action.** The current task prepares and publishes a verified candidate to `develop`; it does not merge or push `main`. Promotion must remain a fast-forward and must use the exact candidate SHA after owner acceptance on MARS.

## Verified branch and deployment baseline

At the initial remote comparison, `origin/main` was `48b5590cadd23375e7c94631b277669144c8b98e`; `origin/develop` was `d48fa952093aedef44cec7a1c3bf9ffe8da1deb4`; merge-base was the main SHA; `git rev-list --left-right --count origin/main...origin/develop` returned `0 60`. The current local candidate includes this consolidation work and is validated separately in the [cumulative validation report](04-cumulative-upgrade-validation.md).

MOON's actual installed release is older: `b8961a58b64de734e4868b9a0b0b90353682af09`, schema `0032_browser_server_media`, MariaDB `10.11.14-MariaDB-0ubuntu0.24.04.1`. The private package binds to this installed SHA, not to the current main SHA. The candidate must remain a descendant of the current remote main and target exact candidate SHA when the package is applied.

## Publish the validated candidate to develop

Run after every code/documentation change is committed and all final gates pass. This publishes only `develop`; it does not change `main`:

```powershell
$Candidate = (git rev-parse HEAD).Trim()
if ($Candidate -notmatch '^[0-9a-f]{40}$') { throw 'HEAD is not a full commit SHA' }
git fetch origin main develop
if ($LASTEXITCODE -ne 0) { throw 'Fetch failed; do not publish' }
$Main = (git rev-parse origin/main).Trim()
$Develop = (git rev-parse origin/develop).Trim()
git merge-base --is-ancestor $Main $Candidate
if ($LASTEXITCODE -ne 0) { throw 'Candidate is not a fast-forward descendant of main' }
git merge-base --is-ancestor $Develop $Candidate
if ($LASTEXITCODE -ne 0) { throw 'Remote develop is not an ancestor; inspect before publishing' }
$RemoteDevelop = (git ls-remote origin refs/heads/develop).Split()[0]
if ($RemoteDevelop -cne $Develop) { throw 'Remote develop moved; fetch and reassess' }
git push origin "${Candidate}:refs/heads/develop"
if ($LASTEXITCODE -ne 0) { throw 'Develop publication failed; inspect refs before retrying' }
git fetch origin develop
if ($LASTEXITCODE -ne 0 -or (git rev-parse origin/develop).Trim() -cne $Candidate) {
  throw 'Remote develop does not equal the validated candidate'
}
Write-Output "Validated develop candidate: $Candidate"
```

Do not force-push, reset, rebase or rewrite published history. If the remote branch moved or a push result is uncertain, inspect `git ls-remote` and stop; do not retry blindly.

## Owner-only main promotion

After publication, the owner must install and functionally accept the exact candidate on MARS. Only then may the owner promote it. The command block below is deliberately separate and is not authorized by this assessment:

```powershell
$Baseline = '48b5590cadd23375e7c94631b277669144c8b98e'
$Candidate = '<exact validated SHA printed by the develop publication step>'
git fetch origin main develop
if ($LASTEXITCODE -ne 0) { throw 'Fetch failed; do not promote' }
if ((git rev-parse origin/main).Trim() -cne $Baseline) { throw 'main moved; reassess before promotion' }
if ((git rev-parse origin/develop).Trim() -cne $Candidate) { throw 'develop changed; rerun validation on its exact tip' }
git merge-base --is-ancestor $Baseline $Candidate
if ($LASTEXITCODE -ne 0) { throw 'Candidate is not a fast-forward of main' }
$RemoteMain = (git ls-remote origin refs/heads/main).Split()[0]
if ($RemoteMain -cne $Baseline) { throw 'Remote main moved; stop and reassess' }

# Requires the owner's explicit approval; no merge commit or force option.
git push origin "${Candidate}:refs/heads/main"
if ($LASTEXITCODE -ne 0) { throw 'Promotion push failed; inspect refs before retrying' }
git fetch origin main
if ($LASTEXITCODE -ne 0 -or (git rev-parse origin/main).Trim() -cne $Candidate) {
  throw 'Remote main does not equal the approved candidate'
}
```

## Release order and stop conditions

1. Complete final candidate gates and publish the exact SHA to `develop`.
2. Owner installs that SHA on MARS and records functional acceptance. If MARS already has the verified B5g.4 qualification receipt and identical runtime pin, the production-only bundle does not invalidate that receipt. Use `sudo /opt/emucat/tooling/bin/emucatctl update --yes --expect "$Candidate" --allow-infrastructure` (where `Candidate` is the validated SHA). The override acknowledges the reviewed API Docker verify-stage change; it does not require a separate deployment or any MOON inputs.
3. Owner acknowledges migration `0034` will reset an empty legacy MOON Software Library (0 records/assets/bytes) and approves the maintenance window.
4. Owner performs the guarded fast-forward promotion above.
5. Confirm remote `main` equals the approved candidate and follow the single MOON cumulative update in [the deployment runbook](06-moon-deployment-runbook.md), with the fixed private bundle checksum and installed baseline.
6. Preserve previous application/runtime artifacts and the matched checkpoint through owner production acceptance and the agreed recovery period.

Do not promote if main/develop moved, MARS does not run the exact candidate, a required final-candidate gate failed or was skipped without disposition, the census/preflight baseline differs, a package digest/target is wrong, catalog reconciliation is incomplete, or the owner has not acknowledged the empty legacy library reset. No main promotion or MOON deployment has been performed by this work.
