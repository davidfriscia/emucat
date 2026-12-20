# B5g.4-R2 — Public Browser VM catalog

## Model and boundaries

The owner may publish or revoke the VM from **Catalog visibility** on its existing owner page.
Publication updates only `virtual_machines.visibility` for the owner and stable PCjs identity. It
does not create another VM or rebind its hardware. New and existing private VMs stay private until
the owner acts. Administrators do not inherit another owner's publication or Workbench permission.

The existing catalog's `view=unified` includes public Browser VMs when browser emulation is enabled;
the legacy native API view is unchanged. The public PCjs detail URL is
`/catalog/vms/pcjs/:vmName`; `/vms/pcjs/:vmName` remains the owner page. The detail shows only
catalog text and tags, public screenshot metadata, and selected
configured hardware facts. ABI 2 uses exact curated hardware when bound, construction v1 uses
the bound definition, and construction v2 uses the current hardware revision. A reference VM
without a hardware binding is shown without a fabricated hardware summary. A public detail is
not a claim that the system can boot or is qualified.

Only stored JPEG full-size and thumbnail derivatives are served publicly. PCjs images must have
a Browser upload actor and no suppression. The Browser cover follows the owner Gallery convention
(selected main, otherwise the first eligible image by gallery order); native covers are unchanged.
Active public galleries include up to 200 images. The original, filename, integrity metadata,
storage keys, firmware and disk bytes, NVRAM, runtime descriptors, execution authorizations and
management operations are not part of this public projection. Owner Gallery, capture, Workbench
and reconfiguration continue to use owner authorization and the same VM identity after publication.
Subsequent screenshots saved on a published VM are also public. Publication is not selective per
screenshot; revoke visibility before capturing material that should not be shared. Revocation
revalidates listing, detail and derivative requests (`Cache-Control: no-cache`). It does not recall
bytes previously delivered or remove already displayed copies.

**B5g.4-R3:** The public listing already projected the selected cover, but `/browser/vms`
declared and returned `mainImage: null`, and the owner card always rendered a placeholder.
The owner listing now returns its eligible Gallery cover and uses the existing authenticated
thumbnail route. Both listings choose the selected eligible image, otherwise the first eligible
image in Gallery order. Browser suppression is honored by both projections; the owner still
uses the owner Gallery URL after revocation. No migration or runtime change is required for R3.

This follows ADRs [0036](../../decisions/0036-vm-level-publication.md),
[0067](../../decisions/0067-dual-vm-execution-model.md),
[0068](../../decisions/0068-private-first-browser-execution.md) and
[0071](../../decisions/0071-separate-technical-development-and-licensing.md). Migration
`0041_browser_vm_publication` removes the private-only part of the engine/model check, retaining
the engine/model and visibility domain checks. It changes no rows. No Windows Agent, runtime
pin, qualification, archive, proxy, infrastructure, deployment tooling or private corpus change.

## Validation scope

- `browser-catalog.test.ts`: real API and MariaDB; anonymous/owner/other user/non-owner admin,
  CSRF, state transitions, public/owner detail, suppression, cover/derivative URLs, feature-off
  and original refusal. `public-catalog.test.ts` checks the native API and cover behavior.
- `browser-vm-creator.test.ts`: actual ABI 2 Creator bindings and private launch assets on
  MariaDB, with public hardware/cover assertions; the pinned ABI 2 Chromium lane separately
  exercises guest display continuity. `browser-construction.e2e.test.ts` and
  `generated-machine.e2e.test.ts` cover construction v1/v2 publication in Windows Chromium.
  The generated VM test checks reconfiguration and private access, and uses an independent
  anonymous context to open a rendered derivative and reuse the same URL after revocation.
- Migration and release gate results belong to the exact candidate's publication report, not to
  a prior release or the owner acceptance checklist below.

## Owner deployment and rollback

This is a normal managed update from an R1 installation with the existing runtime and verified
qualification receipt. The managed update takes its normal pre-migration backup and applies 0041. Confirm the installed state, runtime, browser feature flag and receipt with `status --json`
before the update. If the host is not on the expected R1 baseline, reconcile it separately; do
not reuse an old cumulative bundle with this update. No extra import, runtime staging, Agent
update, bootstrap, environment or Nginx change is required.

On **MARS**, set `Candidate` to the full verified `develop` SHA in the delivery report:

```bash
set -euo pipefail
[[ $(hostname -s) == mars ]]
sudo /opt/emucat/tooling/bin/emucatctl status --json
sudo /opt/emucat/tooling/bin/emucatctl update --expect "$Candidate"
sudo /opt/emucat/tooling/bin/emucatctl status --json
```

Confirm the exact SHA and schema `0041_browser_vm_publication`. With a non-sensitive Browser VM:

1. Check that the private VM is absent from a separate signed-out profile.
2. Publish from the owner page. In the signed-out profile, filter by PCjs, open the detail,
   compare the hardware summary and verify the cover, Gallery thumbnails and full image.
   Record one derivative URL; check that no launch or management actions are offered.
3. Make the VM private. Reload the signed-out detail and the recorded media URL; both must
   cease serving the VM or bytes. Confirm it no longer appears in the listing.
4. As owner, relaunch Workbench, save a screenshot, and verify private Gallery and existing
   Local/Server media access. If using a disposable generated VM, stop, reconfigure and check
   that its Gallery remains on the same VM. Spot-check a native VM and its cover.

On **Windows PowerShell**, after acceptance, use the exact candidate from the delivery report.
`$ExpectedMain` is the remote `main` recorded before publication; abort if either ref moved.

```powershell
git fetch origin main develop
if ($LASTEXITCODE -ne 0) { throw 'Fetch failed' }
if ((git rev-parse origin/main).Trim() -cne $ExpectedMain) { throw 'main moved' }
if ((git rev-parse origin/develop).Trim() -cne $Candidate) { throw 'develop changed' }
git merge-base --is-ancestor $ExpectedMain $Candidate
if ($LASTEXITCODE -ne 0) { throw 'Not a fast-forward candidate' }
$MainTip = (git ls-remote origin refs/heads/main).Split()[0]
if ($MainTip -cne $ExpectedMain) { throw 'Remote main moved' }
git push origin "${Candidate}:refs/heads/main"
if ($LASTEXITCODE -ne 0) { throw 'Promotion not confirmed; inspect remote refs' }
if ((git ls-remote origin refs/heads/main).Split()[0] -cne $Candidate) { throw 'Wrong remote main' }
```

On **MOON**, only after that promotion, check the installed schema and use the same full SHA.
If migration 0041 is pending, the frontend updater cannot apply it: the production migration
gate requires CLI restore rehearsal with an image matching the installed MariaDB patch version.
For the documented MOON baseline (MariaDB 10.11.14), run:

```bash
set -euo pipefail
[[ $(hostname -s) == moon ]]
sudo /opt/emucat/tooling/bin/emucatctl status --json
sudo /opt/emucat/tooling/bin/emucatctl update --expect "$Candidate" --restore-image mariadb:10.11.14
sudo /opt/emucat/tooling/bin/emucatctl status --json
```

If 0041 is already installed and the candidate has no schema or storage migration, use the normal
managed update without the restore flag. Verify SHA, schema, runtime/receipt, and repeat the
public/private smoke checks. `doubu1` has no release action.

**Rollback:** If necessary, unpublish affected VMs first while 0041 is healthy, or fix forward.
If the update failed before applying any migration, the previous schema-compatible release can
be restored by the normal managed recovery. After 0041, `rollback-app` alone cannot run R1
against the newer schema. Stop writers, use the pre-0041 backup for that host and exact installed
SHA, and follow the [managed recovery procedure](../../deployment.md#12-backups-and-recovery). Restore into
clean targets and reconcile matched application/browser media before restarting; do not remove
the migration record or run ad hoc down SQL. Restoring resets database state to the backup and
can lose intervening writes. Preserve the operation report and backup through owner acceptance.
