# B5a Local Persistence & Personal Media — implementation and evidence

## A. Status

**Validated candidate for MARS owner acceptance.** B5a adds explicit Local storage to the authenticated
Workbench. Real PC-DOS guests on the pinned ABI 3 and ABI 2 runtimes wrote markers to their system disks
and read them after Stop, Save Local, a full browser reload and a cold boot. On ABI 3, PC-DOS also
formatted 360 and 1,200 KiB personal images, reread an ejected and reinserted floppy, and reread the
selectively saved ejected floppy in another bay after reload. This is not owner acceptance.
The [verification matrix](#e-test-evidence) distinguishes the observed results from remaining checks.
No server disk upload, server master, Save Server, Save Both, or new qualification was implemented or
published. No live MARS or MOON operation was performed.

## B. Repository

| Item                | Value                                                                                                                                                                                                                                                                                            |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Starting revision   | `bcc5a0a5340689dbea0b4e6fe2a6bd50db65767f` (accepted B5.6)                                                                                                                                                                                                                                       |
| Branch              | `develop`; local and `origin/develop` matched after the initial fetch                                                                                                                                                                                                                            |
| Author / committer  | `david <davidfriscia@gmail.com>`                                                                                                                                                                                                                                                                 |
| Release commit/push | The commit adding this report is the immutable B5a candidate. Resolve its full SHA with `git log -1 --format=%H -- docs/browser-emulation/b4-r1/b5/b5a-completion-report.md` and verify publication against `refs/heads/develop`; use the SHA confirmed in the delivery, not a later branch tip. |
| Working tree        | Release content is the committed candidate, not any local test artifacts.                                                                                                                                                                                                                        |

## C. Architecture and implementation

- Migration `0031_browser_local_storage_identity` assigns a non-reusable storage UUID to every browser
  VM and a singleton UUID to the database instance. Deleting and recreating a VM at the same catalog
  URL cannot alias the previous disk. The private launch API exposes only these UUIDs. The app combines
  them with the authenticated account and application origin. Neither the identifiers nor authentication
  credentials are sent to the runtime. No native tables or guest bytes are written by this feature.
- `apps/web/src/workbench/local-media.ts` owns OPFS. The primary HDD key is the VM UUID and position 0,
  with exact CHS and a hash of the authorized immutable binding checked on load. A personal floppy uses
  its own UUID, explicit CHS and immutable provenance; a rename does not change its UUID. Duplicate labels
  are allowed and disambiguated by ID. RAW media are validated against the declared geometry, not inferred
  solely from file size. Blank images are unformatted; the guest formats them.
- Web Locks serialize account ledger operations. An exclusive, session-lifetime lock on each acquired
  personal floppy also prevents another tab from acquiring or deleting its active backing image.
  The ledger stores intended revisions and hashes, not guest bytes. A write stages bytes in the inactive
  slot, closes and rereads the file, then writes and rereads the manifest. The prior committed slot stays
  valid until the new commit is verified. Capacity is currently bounded to a 21,411,840-byte fixed disk,
  supported 360/1,200/1,440 KiB floppy geometries, 16 personal copies per session, and 256 ledger entries
  per account. The selected hardware, capacity and exact runtime budget still gate each mount.
- Discovery keeps `Absent`, `Available` and `Unavailable` distinct. Missing OPFS with a surviving ledger,
  digest/metadata/CHS failures, unsupported capabilities and an unverified pending revision are not a
  blank disk. A matching verified pending revision can be reconciled; otherwise the operator can retry
  the same attempt, confirm an earlier verified image, or discard a first unverified attempt. With a
  blocked HDD, starting from the initial image requires explicit confirmation and cannot overwrite the
  unavailable source. If the browser clears both the ledger and OPFS, there is no remaining local evidence
  to distinguish that from first use.
- `session.ts` retains writable copies in memory independently of bays. Exchange checks and keeps the
  outgoing bytes in the session pool, and reinsertion uses that pool. Stop validates terminal captures
  before replacing the bundle and retires the frame. Pause, eject, Stop, navigation and reload do not
  persist guest writes. A stopped bundle supports per-image Save Local with per-image outcomes; an
  unselected or failed image stays dirty. The session warning and route blocking are not a backup, and
  the browser controls whether to display `beforeunload`.
- The isolated ABI 2 and ABI 3 adapters use the existing writable-media wire shapes. ABI 1 keeps
  historical launch and read-only floppy behavior; writable personal mounting is not enabled on ABI 1.
  No runtime build, pin, nonce, MessagePort topology, CSP or qualification rules changed. Stable controller
  capture is not guest filesystem consistency: flush or exit guest applications before Stop.
- Workbench adds the Personal Floppy Library, Session Media Pool, Storage Manager and dirty status without
  replacing the Display iframe. Verified Software Library assets remain read-only; a clone has a new
  UUID and provenance. Persistent export is the library default; working image export requires Stopped.

These are implementations of [ADR 0069](../../../decisions/0069-explicit-browser-media-persistence.md),
the [storage design](../../architecture/07-browser-storage-and-persistence.md) and [D11](../../workbench-design/README.md).
[ADR 0071](../../../decisions/0071-separate-technical-development-and-licensing.md) governs private technical testing;
no firmware, guest image, credential or local evidence package belongs in Git.

## D. Functional coverage

| Requirement                       | Implementation reference                            | Evidence and limitations                                                                                                                                                       |
| --------------------------------- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Local HDD and source resolution   | `local-media.ts`, `personal-media.ts`, `session.ts` | Real ABI 3 and ABI 2 PC-DOS cold boot; real Chromium integrity and absence checks. Larger HDDs remain volatile.                                                                |
| Personal library and RAW geometry | `StorageTools.tsx`, `personal-media.ts`             | Chromium UI round trip, immutable clone digest, stable rename, rejection of a disguised container, deletion and mount in a different VM/drive with a synthetic library source. |
| Ejected and mounted working media | `session.ts`, both PCx86 adapters                   | Mixed media and incomplete capture in unit tests; real ABI 3 PC-DOS verified formatting, ejection, reinsertion, selective save and reread from another bay after reload.       |
| Explicit, selective Local save    | `StorageManager`, `session.ts`, `local-media.ts`    | HDD real guest; mixed selection, retained dirty state and fail-closed behavior also tested with a mock adapter.                                                                |
| Recovery and concurrency          | `LocalMediaRepository`                              | Real OPFS, profile/account isolation, competing tabs and injected write faults. No power-loss durability claim.                                                                |
| Existing runtime and native paths | Existing browser and native E2E suites              | Historical ABI 1 and pinned ABI 3, real 86Box/QEMU launches, and real read-only VirtualBox discovery.                                                                          |
| Design and operational acceptance | D11, existing Workbench, this runbook               | Owner visual review at 1440 × 900, supported-drive and destructive/recovery cases are separate gates.                                                                          |

## E. Test evidence

Windows, Git 2.56.1, Node 22.22.3 via `fnm`, pnpm 12.10.1, Chrome 158.0.8127.108,
MariaDB 11.8.9 disposable Docker databases, Docker Engine 29.9.3 / Compose 5.7.0. `pnpm` commands below
were run through `fnm exec --using=22.22.3 corepack.cmd`. The ABI 3 bundle is
`pcx86-emucat-abi3-b41`, profile `pcx86-2.30-construction-abi3`; the historical ABI 1 and ABI 2 release
archives were independently matched to their published pins.

| Command (after setting the documented fixture variables)                                                                                                                                                  | Confirmed result                                                                                                                                                                                                                                                                                                                         |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm --filter @emucat/web test test/workbench-focus.test.tsx test/workbench-media-browser.test.tsx test/workbench-media-session.test.tsx test/workbench-keyboard.test.tsx test/browser-catalog.test.tsx` | 16 passed, including mixed media via a mocked adapter.                                                                                                                                                                                                                                                                                   |
| `pnpm --filter @emucat/web test:browser e2e/browser-local-media.browser.test.ts`                                                                                                                          | 5 passed. Real OPFS, reload, Web Locks, competing tabs, exclusive personal lease, account/profile isolation and actual renderer termination, plus the synthetic-source Workbench library round trip. Injected quota and lost confirmation; altered/removed disposable OPFS files. No browser-process-wide kill or power-loss experiment. |
| `pnpm --filter @emucat/api test test/migrations.test.ts test/browser-workbench.test.ts test/browser-vm-creator.test.ts test/qualification-package.test.ts test/browser-catalog.test.ts --maxWorkers=1`    | 73 passed with the verified B3 fixture, no skips. Populated migration, stable identity under rename and a new identity on same-name recreation were verified.                                                                                                                                                                            |
| `pnpm --filter @emucat/contracts test test/browser-construction-launch.test.ts test/pcx86-abi3-wire.test.ts test/pcx86-construction.test.ts`                                                              | 18 passed.                                                                                                                                                                                                                                                                                                                               |
| `pnpm --filter @emucat/api test test/browser-construction-import.test.ts -t 'reconciles and rehearses' --maxWorkers=1`                                                                                    | 1 passed, 4 skipped by selection. Disposable reconstruction produced the identical historical proposal digest and 88 definitions / 85 attachments. No target import or publication.                                                                                                                                                      |
| `pnpm --filter @emucat/api test:e2e e2e/browser-construction.e2e.test.ts e2e/browser-runtime-origin.e2e.test.ts --maxWorkers=1`                                                                           | 4 passed using the pinned production ABI 3 bundle, synthetic firmware, Nginx origin isolation and loopback TLS.                                                                                                                                                                                                                          |
| `pnpm --filter @emucat/api test:e2e e2e/browser-construction.e2e.test.ts -t 'installs real DOS' --maxWorkers=1`                                                                                           | 1 passed, 1 not selected. Exact IBM AT ABI 3 binding, real PC-DOS 3.30, marker read inside the guest after Stop, Save Local, full page reload and cold boot.                                                                                                                                                                             |
| Same command with `EMUCAT_B5A_PERSONAL_E2E=1`                                                                                                                                                             | 1 passed, 1 not selected. At 1440 × 900: formatted 360 KiB in A and 1,200 KiB in B, reread a fresh marker after eject/reinsert, selected only the ejected image at Stop with modified HDD and mounted B still dirty, then reloaded and reread the selected marker in B. Frame identity held during ordinary media interactions.          |
| `pnpm --filter @emucat/api test:e2e e2e/browser-workbench.e2e.test.ts --maxWorkers=1`                                                                                                                     | ABI 1: 1 passed with original B2 pin. ABI 2: 1 passed with real IBM AT PC-DOS, Local save and cold-boot marker readback. The representative test explicitly ejects the preselected reference floppy after reload. The broader PC/XT/AT guest matrix was not fully rerun after isolating the AT case.                                     |
| `pnpm --filter @emucat/api test:e2e e2e/execution.e2e.test.ts e2e/virtualbox.e2e.test.ts -t 'launches real QEMU\|launches real 86Box\|reports every machine VirtualBox' --maxWorkers=1`                   | 2 passed (QEMU and 86Box); 17 skipped in that run.                                                                                                                                                                                                                                                                                       |
| `pnpm --filter @emucat/api test:e2e e2e/virtualbox.e2e.test.ts -t 'reports every machine VirtualBox' --maxWorkers=1`                                                                                      | 1 passed after setting `EMUCAT_E2E_VBOXMANAGE` to the installed VirtualBox 7.1.10 executable; read-only enumeration, not a VM launch.                                                                                                                                                                                                    |
| `pnpm -r check`, `pnpm -r build`, ESLint and Prettier on changed sources                                                                                                                                  | Passed.                                                                                                                                                                                                                                                                                                                                  |
| `bash deploy/test/compose-smoke.sh`                                                                                                                                                                       | 50 passed. API and web production image targets, 31 migrations, readiness, authorization, security, and actual production XML compiler/import dependencies (including `saxes`).                                                                                                                                                          |

Private DOS/B3 inputs were read from existing local fixtures with digest verification, not copied into
Git. Use the existing [qualification harness](qualification-framework.md)
for `EMUCAT_B5_REAL_DOS_WORKBENCH=1`, `EMUCAT_B5_DOS_MACHINE=at`, the verified historical proposal
(`EMUCAT_B5_QUALIFICATION_PACKAGE`), the exact production pin/archive, the three **original** DOS
reference sources, the hardware package, and loopback TLS. `EMUCAT_B5A_PERSONAL_E2E=1` adds the real
mixed-floppy procedure. For the representative ABI 2 run, use `EMUCAT_B4_LOCAL_DOS_E2E=1` and
`EMUCAT_B5A_ABI2_AT_ONLY=1` with the B4 archive and pin. No evidence is claimed for a test just because
its opt-in code exists. Owner checks below remain necessary.

## F. Deployment impact

| Area                   | Required change                                                                                                                                                                   |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Toolchain/dependencies | None. The existing browser APIs and existing packages are used.                                                                                                                   |
| Tooling reinstall      | No `emucatctl install` is required when coming from accepted B5.6.                                                                                                                |
| Configuration/env      | None. Keep the existing browser flags, runtime origins, ports, pins and deployment branch. Test-only variables are not deployment configuration.                                  |
| Database               | Forward-only migration `0031`, required for stable deployment and VM identities. Managed update applies it.                                                                       |
| Runtime/proxy          | No change to either runtime pin, release, bridge, ports, origin, WireGuard or Nginx/Cloudflare configuration.                                                                     |
| Native/Agent/archives  | No Agent update, native storage change or native protocol change.                                                                                                                 |
| Backups                | Existing paired SQL/browser-library-media backup plus existing gallery/notes protection. The SQL half now contains browser storage UUIDs. No browser OPFS data is included.       |
| Browser scope          | Local to the origin, account, profile and device. Closing the browser or a deployment update is not a synchronization mechanism. A B5.6 tab must reload to load the new frontend. |

## G. Conditional MARS runbook

Run only after the release gate is cleared and the exact B5a SHA is published and explicitly approved.
Never substitute the newest branch tip on your own. No MOON deployment is authorized. Use a MARS owner
maintenance window and an operator with sudo.

1. Set `APPROVED_COMMIT` to the delivered full SHA and verify the host and current release:

   ```bash
   CTL=/opt/emucat/tooling/bin/emucatctl
   MIRROR=/opt/emucat/repo.git
   PREVIOUS_COMMIT=bcc5a0a5340689dbea0b4e6fe2a6bd50db65767f
   test "$(hostname -s | tr '[:lower:]' '[:upper:]')" = MARS
   [[ "$APPROVED_COMMIT" =~ ^[0-9a-f]{40}$ ]]
   sudo "$CTL" check
   sudo "$CTL" status --json
   sudo "$CTL" check-update --json
   sudo -u emucat-deploy git -C "$MIRROR" cat-file -e "$APPROVED_COMMIT^{commit}"
   test "$(sudo -u emucat-deploy git -C "$MIRROR" rev-parse refs/remotes/origin/develop)" = "$APPROVED_COMMIT"
   sudo -u emucat-deploy git -C "$MIRROR" merge-base --is-ancestor "$PREVIOUS_COMMIT" "$APPROVED_COMMIT"
   curl -fsS http://10.0.0.2:8095/api/v1/ready
   ```

   Stop if any command fails, either deployed/running revision is not the previous SHA, `environment`
   is not `test`, `branch` is not `develop`, health is false, or an update is active. The managed check
   fetches the configured branch under `emucat-deploy`; MARS does not need a working checkout. Verify
   sufficient disk space for the prior images and backups, and retain the prior runtime caches.

2. Quiesce writes before backup, including administrative changes, browser sessions and native
   Agent-driven writes. Run `sudo "$CTL" backup`. Set `SQL_BACKUP` and `MEDIA_BACKUP` to the **exact**
   printed absolute paths in `/opt/emucat/backups`; require the matching timestamp/label.

   ```bash
   test "$MEDIA_BACKUP" = "${SQL_BACKUP%.sql.gz}.browser-media.tar.gz"
   sudo gzip -t -- "$SQL_BACKUP" "$MEDIA_BACKUP"
   sudo tar -tzf "$MEDIA_BACKUP" >/dev/null
   CHECKSUMS="/opt/emucat/backups/b5a-${APPROVED_COMMIT}.sha256"
   sudo sh -c 'umask 077; sha256sum -- "$1" "$2" > "$3"' sh "$SQL_BACKUP" "$MEDIA_BACKUP" "$CHECKSUMS"
   sudo sha256sum --check "$CHECKSUMS"
   ```

   Retain the matched pair, manifest, current configuration, previous image/runtime caches, and
   existing separate gallery and notes backups. Confirm the pre-update schema ends at `0030` and
   that the DBA can restore into a fresh recovery database. Do not edit configuration, reinstall
   tooling, or run SQL by hand for the update.

3. Use managed update; it builds both images, checks the exact target and applies `0031`.

   ```bash
   sudo "$CTL" update --expect "$APPROVED_COMMIT"
   sudo "$CTL" status --json
   curl -fsS http://10.0.0.2:8095/api/v1/ready
   curl -fsS https://emucat-test.dfri.info/api/v1/ready
   curl -fsS https://emucat-test.dfri.info/api/v1/info
   ```

   Require both deployed and running SHAs to equal `APPROVED_COMMIT` and health to be true. Confirm
   `0031_browser_local_storage_identity` was applied by the managed update. Keep other writes
   quiesced until the owner acceptance decision.

4. On MARS, probe actual pinned assets through public HTTPS; repeat via the VPS ingress with the
   existing TLS procedure in [B5.6 deployment guidance](b56-completion-report.md#owner-deployment-on-mars).

   ```bash
   ABI2=https://emucat-runtime-test.dfri.info/39b1be28e305199178adb2235ac1fb57685e37687153ebddc53d31ffc895c535
   ABI3=https://emucat-runtime-abi3-test.dfri.info/f31da9d0b3590088cca104ab41b07178b9064c8f8ab4cf71ea56944ba301e7ad
   for base in "$ABI2" "$ABI3"; do
     curl -fsS -D - -o /dev/null "$base/runtime.html"
     curl -fsS "$base/manifest.json"
     curl -fsS -o /dev/null "$base/pcx86.js"
     curl -sS -o /dev/null -w '%{http_code}\n' "${base%/*}/api/v1/auth/session"
   done
   ```

   Require HTTP 200 on known assets, valid pinned manifests, the expected `frame-ancestors` and
   runtime CSP, `nosniff`, no application cookie in runtime browser requests, and 404 for the runtime
   API path. Do not use the runtime origin root as a readiness signal. In DevTools verify the same
   isolated iframe stays live while manipulating Workbench windows, displays and media. Check the
   route/asset origin and authorized on-screen identity, not just HTTP status.

## H. MARS owner acceptance checklist

Use disposable personal media and supported test VMs, not the owner's only copies. Record browser
version, VM/storage IDs and runtime release. Keep screenshots and result digests private.

1. **HDD:** On an exact ABI 3 IBM AT scope write a unique guest marker, Stop, save only the HDD,
   reload the whole page, Start and read the marker. Verify the frame nonce changes and a baseline
   disk GET is not substituted. Repeat on a representative authorized ABI 2 configuration.
2. **Floppies:** Create a 360 KiB blank and format it within the guest. Write a marker, eject while
   powered, inspect the ejected working copy, reinsert and read the marker. Repeat with an approved
   higher capacity and compatible drive. Have one changed floppy mounted, another ejected, a changed
   HDD and an unchanged medium at Stop. They must appear under the correct identity/dirty state.
3. **Selection and reuse:** Save only the ejected floppy, check that the other changed rows stay
   dirty and pre-existing committed images unchanged. Close/reload after the warning, cold boot,
   and read the saved marker in a different compatible VM and drive. Attempt simultaneous writable
   acquisition or backing deletion from another tab: neither is allowed while the session retains it.
4. **Library:** Clone a known read-only Software Library floppy, modify the clone in the guest and
   compare the original digest. Export a verified personal floppy, import it under a new UUID and
   compare digest/geometry. Rename and verify the same ID. Check invalid length/container/geometry,
   duplicate labels, confirmed delete and failed/stale CAS.
5. **Storage fault and warnings:** In a spare profile verify unsupported write controls, absence in
   a new profile, and explicit unavailable/recovery if only OPFS is removed. Try route navigation
   and reload with unsaved changes; record browser decisions rather than expecting an unconditionally
   shown unload dialog. Use the fault-injection test for quota and uncertain results; do not
   intentionally corrupt the primary acceptance profile.
6. **Regression:** Check the Creator's complete eligible inventory and Legacy/Experimental/Validated
   distinctions; compare the read-only qualification dry run to B5.6 without publishing. At 1440 × 900
   check upward Tools launcher, focus/stacking, close/minimize/reopen, maximum/fullscreen, dual display,
   keyboard fallback, gallery and Software Library previous/next/direct selection. Verify relevant
   QEMU, 86Box and VirtualBox catalog/Agent flows on the actual owner PCs.

## I. Rollback and recovery

B5.6 is `bcc5a0a5340689dbea0b4e6fe2a6bd50db65767f`. If `0031` did not apply, the managed compatibility
guard permits the ordinary rollback to the retained image. If `0031` applied, the old release lacks
this migration and the guard **must** refuse a direct downgrade. Keep writes quiesced and preserve the
new database/media before any destructive recovery; prefer a verified fix forward where practical.
Do not delete the migration row or run reverse DDL.

For matched recovery, identify the exact MARS Compose project by inspecting labels, then stop only its
application and runtime containers. Have the authorized DBA provision an empty database `RECOVERY_DB`,
the existing application grants and a restricted MariaDB `DBA_OPTIONS` file. Validate the pre-0031
checksums again. Restore SQL and stage media, preserving the displaced store:

```bash
set -o pipefail
sudo sha256sum --check "$CHECKSUMS"
sudo gzip -dc "$SQL_BACKUP" | sudo mariadb --defaults-extra-file="$DBA_OPTIONS" "$RECOVERY_DB"
BROWSER_MEDIA=/opt/emucat/data/browser-media
STAGE=$(sudo mktemp -d /opt/emucat/data/browser-media-recovery.XXXXXXXX)
sudo mkdir "$STAGE/restored"
sudo tar --no-same-owner -xzf "$MEDIA_BACKUP" -C "$STAGE/restored"
sudo chown -R --reference="$BROWSER_MEDIA" "$STAGE/restored"
sudo chmod --reference="$BROWSER_MEDIA" "$STAGE/restored"
sudo mv -- "$BROWSER_MEDIA" "$STAGE/displaced"
sudo mv -- "$STAGE/restored" "$BROWSER_MEDIA"
SUDO_EDITOR=vim sudoedit /opt/emucat/config/app.env
sudo "$CTL" check
sudo "$CTL" rollback-app --to "$PREVIOUS_COMMIT"
sudo "$CTL" status --json
curl -fsS http://10.0.0.2:8095/api/v1/ready
curl -fsS https://emucat-test.dfri.info/api/v1/ready
```

In `vim`, change only `DB_NAME` to the DBA-provisioned database (restore any separately changed
configuration to its matching saved state first). Verify the restored database ends at `0030`,
firmware/library content matches the original digests, the old SHAs are running and private launch
and native access work. If the CLI already records the previous SHA but it is unhealthy, use the
existing [same-release repair procedure](../../../deployment.md#13-rolling-back-and-its-limits).
Consult the [paired recovery guide](recovery-and-rollback.md) for additional media and notes recovery.
Keep the original databases and displaced media untouched until accepted.

Rollback does not clear site data. B5.6 ignores OPFS. A later B5a-compatible release using the same
post-0031 database identities can rediscover existing local images. Reapplying `0031` to an isolated
pre-0031 restore generates different IDs and does **not** reattach those files. Preserve a matching
post-0031 SQL/media pair for fix-forward recovery; export important verified local images before
rollback where possible. Retaining OPFS alone is not a data recovery or migration guarantee.

## J. B5b boundary

Local discovery, source identity, revision/digest, expected base, working images and per-image outcomes
are separate. The stopped coordinator may later add another independent destination without changing
what Local means. Server storage, revision management, server CAS, receipts, divergence between Local
and Server, and dual-destination recovery are expressly deferred to a separately approved B5b.
