# B0.5 closeout — Approved production architecture

**B0.5 is approved and closed.** The owner approved the design package and the B1–B8 roadmap, including B5a and B5b. This is a documentation change, not implementation acceptance. B1 is ready for a separate authorization and can be started by Claude Code Web from this repository alone once this change is published and B1 is authorized.

## Approved decisions and reconciliation

| Decision     | Accepted record                                                 | Closeout treatment                                                                                                                                                                             |
| ------------ | --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| OD-1 / AD-01 | [0067](../decisions/0067-dual-vm-execution-model.md)            | One catalog, separate Native/Browser execution; scoped supersession of handbook §22. No change to native execution, registration, archive, restore, synchronization or security.               |
| OD-2 / AD-08 | [0068](../decisions/0068-private-first-browser-execution.md)    | Owner-only initial browser release. Public visibility never grants runtime, Workbench, private bytes or master writes. Public player awaits distinct B6 approvals; rights stay asset-specific. |
| OD-3 / AD-09 | [0069](../decisions/0069-explicit-browser-media-persistence.md) | Replaces original bounded-history proposal: one current master for each server machine disk and personal medium; historical recovery by backup/restore.                                        |

Reconciled executive/target architecture, API, storage, schema, diagrams, operations, roadmap, decision/risk register and traceability. No historical master table, download route, user-facing history/rollback, configurable retention policy/history quota or snapshot implementation is part of this baseline. Keep strong revision/ETag/digest, CAS and bounded receipts; a reader may finish on the admitted file; never remove the old valid file before commit. Superseded files are temporary dependencies, not history. B5b finalizes and proves cleanup, crash handling and backup-based recovery. B6 may assess optional disk snapshots but does not authorize implementation. Other approved design choices are retained in the package, not duplicated as ADRs.

## Baseline and provenance

Initial `develop`, `HEAD`, local `origin/develop` and the live `refs/heads/develop` agreed at `4a3e81ca26007e26cf95299eee73949fc8ba8c2f`. Initial worktree and index were clean; there were no intervening commits since B0.5. The [source map](architecture/17-source-reference-map.md) gives original locations; the [historical manifest](architecture/source-baseline.json) records assessed source and external artifact hashes. External originals were only read. The external baseline manifest SHA-256 is `f1b71ee2d051e621e08f5220997c81710044af52f362c4cbdc2ce8cc77a647ae`.

## Documentation change set

- **Added:** [browser index](README.md), consolidated [architecture package](architecture/00-executive-summary.md), source map and manifest; [Workbench design](workbench-design/README.md) normative Markdown and JSON with ADD-01–12; single [roadmap](architecture/12-implementation-roadmap.md) and single [qualification register](qualification/outstanding-qualification-register.md); this report and the [B1 handoff](b1-implementation-handoff.md); ADRs 0067–0069.
- **Updated:** `docs/emucat-project-handbook.md` (planned browser path, native-only boundaries, guardrails and navigation to milestones), `docs/architecture.md` and `docs/domain-model.md` (scope the implemented guides), `docs/decisions/README.md` (index only), `.github/copilot-instructions.md` (discovery, native boundaries, explicit persistence/current-only and milestone authorization). No `AGENTS.md`, `CLAUDE.md` or redundant instructions added; none existed in scope.
- **Excluded:** proprietary content, personal/persistent media, compiled runtime, PoC trees, caches, credentials and diagnostic outputs. D11 Markdown and JSON are sufficient for B1 and preserve normative provenance. The two historical keyboard formats and demo/mockup assets remain external because redistribution provenance was not established; obtain clearance before B2 visual fidelity review. EmuCat's official source logo is already in Git.

## Qualification, validation and B1 readiness

The qualification register preserves unresolved 360 KiB writable cloning, full floppy qualification, silent baseline fallback, MS-DOS 6.22 Upgrade prerequisites, guest formatting guidance, browser/runtime robustness, authorization, durability and capacity gates. The owner confirmed creation and explicit DOS 5.0 formatting of the 360 and 1200 KiB blank images. Independent B0.4.4-R1 provenance remains missing; B0.4.4-R2 was not executed. No guest or application tests were represented as run or passed during closeout. See the validation record below for documentation-only checks.

B1 may use a private synthetic fixture without external source/evidence, runtime or third-party assets. Architecture approval removes the former OD blockers, not the requirement for explicit B1 authorization. Public execution and real asset clearance are pending for their own later milestones, not B1.

### Documentation validation

- Repository Prettier 3.9.10 `--check` passed on the 39 added or modified documents; `git diff --check` passed.
- Checked 701 local Markdown links/anchors and parsed all 19 architecture diagrams with Mermaid 11.12.2. Reviewed the current-master diagram, contracts and recovery flow against ADR 0069.
- Verified ADR numbering `0001`–`0069`, one authoritative roadmap and qualification register, the documentation allowlist and the empty index. No application code, executable migrations, deployment configuration, binaries or embedded credential material in the change set.
- The external manifest and 85 pinned assessment artifact hashes matched. This verifies provenance, not runtime behavior. Application builds, guest checks and deployment tests were not run in this documentation-only closeout.

## Review and publication (owner only)

Proposed commit: `docs: approve browser emulation production architecture`. Diff summary: **34 additions** (31 browser documents and three ADRs), **five documentation updates** listed above. The change set is unstaged/uncommitted on `develop`; there was no push, merge or host deployment. Review first, then run the staging/commit/push commands only when satisfied. Do not force push. If the live branch has moved, stop and reconcile the new source baseline before publication.

```powershell
Set-Location 'C:\Users\david\src\emucat'
if ((git branch --show-current) -ne 'develop') { throw 'Expected develop' }
if ((git rev-parse HEAD) -ne '4a3e81ca26007e26cf95299eee73949fc8ba8c2f') { throw 'HEAD moved; review before publication' }
$live = git ls-remote --exit-code origin refs/heads/develop
if ($LASTEXITCODE -ne 0 -or ($live -split '\s+')[0] -ne (git rev-parse HEAD)) { throw 'origin/develop differs; stop' }
git status --short --branch --untracked-files=all
git diff --check
if ($LASTEXITCODE -ne 0) { throw 'Fix whitespace before staging' }
git --no-pager diff --stat
git --no-pager diff
Get-ChildItem docs\browser-emulation -Recurse -File | Select-Object FullName
```

```powershell
git add -- .github/copilot-instructions.md docs/architecture.md docs/domain-model.md docs/emucat-project-handbook.md docs/browser-emulation docs/decisions/README.md docs/decisions/0067-dual-vm-execution-model.md docs/decisions/0068-private-first-browser-execution.md docs/decisions/0069-explicit-browser-media-persistence.md
if ($LASTEXITCODE -ne 0) { throw 'Staging failed' }
git diff --cached --check
if ($LASTEXITCODE -ne 0) { throw 'Fix staged whitespace before committing' }
git --no-pager diff --cached --stat
git --no-pager diff --cached
# Stop here to review the complete index, including all newly added files.
```

```powershell
# After reviewing the staged diff:
git commit -m 'docs: approve browser emulation production architecture' -m 'Co-authored-by: Copilot App <223556219+Copilot@users.noreply.github.com>'
if ($LASTEXITCODE -ne 0) { throw 'Commit failed; do not push' }
git push origin develop
if ($LASTEXITCODE -ne 0) { throw 'Push did not succeed; inspect before retrying' }
```
