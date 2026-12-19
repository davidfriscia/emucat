# Merge and Release Promotion Runbook

**Owner-only action.** This is a prepared fast-forward procedure, not authorization to change `main`. Do not run until all release gates are closed, the owner has accepted the exact candidate on MARS, and the final candidate SHA is unchanged.

## Current identities

The fetched values are:

```text
main baseline: 48b5590cadd23375e7c94631b277669144c8b98e
develop candidate: d48fa952093aedef44cec7a1c3bf9ffe8da1deb4
merge-base: 48b5590cadd23375e7c94631b277669144c8b98e
origin/main...origin/develop: 0 60
```

These are verified remote Git refs, not a live MOON release attestation. Main is an ancestor of develop, so promotion requires no merge commit. If additional application/tooling changes are made, install and owner-verify the new exact develop SHA on MARS before promoting it; then replace `$Candidate` below and rerun all gates.

## Owner promotion commands

Run in the EmuCat checkout from PowerShell after the owner has recorded MARS acceptance and approved promotion:

```powershell
$Baseline = '48b5590cadd23375e7c94631b277669144c8b98e'
$Candidate = 'd48fa952093aedef44cec7a1c3bf9ffe8da1deb4'

git fetch origin main develop
if ($LASTEXITCODE -ne 0) { throw 'Fetch failed; do not promote' }
if ((git rev-parse origin/main).Trim() -cne $Baseline) { throw 'main moved; reassess before promotion' }
if ((git rev-parse origin/develop).Trim() -cne $Candidate) { throw 'develop changed; rerun validation on its exact tip' }
git merge-base --is-ancestor $Baseline $Candidate
if ($LASTEXITCODE -ne 0) { throw 'Candidate is not a fast-forward of main' }
$RemoteMain = (git ls-remote origin refs/heads/main).Split()[0]
if ($RemoteMain -cne $Baseline) { throw 'Remote main moved; stop and reassess' }

# Owner-approved fast-forward only. No force option; server rejects a concurrent non-fast-forward.
git push origin "${Candidate}:refs/heads/main"
if ($LASTEXITCODE -ne 0) { throw 'Promotion push failed; inspect refs before retrying' }
git fetch origin main
if ($LASTEXITCODE -ne 0 -or (git rev-parse origin/main).Trim() -cne $Candidate) {
  throw 'Remote main does not equal the approved candidate'
}
```

Do not use `git merge`, force-push, reset, rebase or a mutable `develop` name in the push command. The exact candidate SHA is the ref being promoted. A failed or uncertain push is not permission to retry blindly; inspect `git ls-remote` and stop if main is no longer the baseline or exact candidate.

## Release order

1. Owner runs the read-only census script on MOON and doubu1 and resolves the blocking data/package questions.
2. Build and verify the single target-correct MOON package; record its exact byte length and SHA-256. Complete the populated `0032`→`0040` MariaDB 10.11.14 managed update/restore rehearsal using the exact candidate.
3. If any code/tooling changes are required, publish them on develop, rerun affected checks and request owner installation/acceptance of that exact SHA on MARS.
4. Record owner approval; execute the guarded fast-forward commands above.
5. Confirm remote `main` equals the candidate SHA, then use the exact same SHA/package pair for MOON deployment. Do not select `main` tip again by branch name after approval.
6. Preserve prior releases and both runtime artifacts through production acceptance and the agreed recovery period.

## Stop conditions

Stop without pushing if main/develop moved, MARS does not run the exact candidate, the live migration ledger differs from expected, a package digest or target does not match, catalog reconciliation is incomplete, a required test failed/skipped without disposition, or a software-library data decision is outstanding.
