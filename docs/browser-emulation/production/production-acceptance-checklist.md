# MOON production acceptance checklist

**Product Owner signs after controlled smoke, before reopening MOON.** Use the
[runbook](moon-deployment-runbook.md) and an owner-private disposable acceptance
VM/media set. Record date, operator, scope, timing/status and outcome only.
Do not copy or expose credentialed traffic, raw media, keys or private screenshots.
For a failed required item, maintain or reapply the ingress gate and follow
[recovery](moon-deployment-runbook.md#phase-11--recovery-and-rollback).

**Release record:** approved and running revision resolved and recorded in the
[release approval phase](moon-deployment-runbook.md#phase-1--release-approval);
schema `0032_browser_server_media`; baseline rollback SHA
`4a3e81ca26007e26cf95299eee73949fc8ba8c2f`. Record the
exact Phase 4 checkpoint path, separate post-activation checkpoint, both runtime
digests, accepted scope/package digests and the owner approval date.

## Already confirmed before deployment

- [x] Owner confirmed healthy exact baseline, production tool checks, 21 completed migrations and matching checksums, and all three readiness paths.
- [x] Owner confirmed MariaDB 10.11.14, current topology, existing app certificate/limits, and no listener on 8094/8093. Different runtime DNS records/certificates are still to be provisioned.
- [x] B5b.1 is the accepted functional anchor. Reuse existing MARS evidence; no repeated deployment or configuration change.
- [x] Disposable MariaDB 10.11.14 passed the [upgrade, catalog, persistence and recovery workload](mariadb-10-11-validation.md); this is not production backup verification.
- [ ] Owner records exact final SHA and disposition of the two pre-existing Linux CI failures, approves the catalog/qualification scope and the recovery window.

## Existing production functionality

- [ ] Existing admin and regular-user login work; role and private/public boundaries are unchanged.
- [ ] Existing 5 86Box and 6 VirtualBox entries, metadata/tags and VM details are consistent with the baseline sample. No QEMU entries were present before deployment.
- [ ] Existing screenshots and selected main images read correctly; Notes open with correct access and expected content.
- [ ] Repository connection succeeds on the deployed access path(s): Agent SFTP and server SFTP/relay where configured. Existing archive keys/digests remain intact on NAS.
- [ ] Existing Windows Agents reconnect without repacking, updating or re-pairing; heartbeat and native assignments remain correct.
- [ ] Start and stop one agreed 86Box VM and one VirtualBox VM. Discovery alone does not count as a launch. Record QEMU as not applicable to this live inventory; do not add a production test VM just for the checklist.
- [ ] Verify a representative retained native version/archive and snapshot reference, and perform a safe restore/storage operation on an agreed scratch VM/target. Do not overwrite a production master or remove a user archive for a test.

## Private Browser Emulation

- [ ] Browser VM Creator offers the approved exact Legacy and ABI 3 configurations, not merely similarly named profiles; create owner-private acceptance VMs. Unauthorized users cannot list/launch them.
- [ ] Hardware and Firmware Libraries show the expected imported inventory, source digests and exact immutable attachments/templates. Published qualification revision and `Experimental`/`Validated` status match reviewed scopes, including the approved COMPAQ type 5 disk.
- [ ] Software Library shows the selected production title, release, distribution and ordered media; an attached install floppy is read-only and user content is not on the runtime origin.
- [ ] ABI 2 and ABI 3 each cold-boot on their pinned distinct origins; Workbench render, focus/keyboard, required input and screenshot-to-gallery capture work.
- [ ] **Local:** write an HDD marker, stop and Save Local, close/reload in the same app origin/profile/account, explicitly choose Local and cold-boot to read that exact marker.
- [ ] **Server:** write a different HDD marker, stop and Save Server; in a new browser profile choose Server, cold-boot and read that marker. Verify the previous Local marker survives independently.
- [ ] **Save Both:** capture once, stop and save both destinations. Verify both target outcomes and exact HDD marker by separate source selection and cold boot. Do not treat partial success as both saved; reconcile/retry only the failed destination.
- [ ] **Personal Floppy Library:** clone a read-only library floppy or create a personal floppy, write a unique marker, stop, save to the intended Local/Server destinations, reopen on the same or another authorized private VM and read the exact floppy marker; original media remains unchanged. Other account cannot read the Server copy.
- [ ] **Public HTTPS capacity:** actual 49,090,560 RAW bytes (46.82 MiB), COMPAQ type 5 `940/6/17/512`, upload **and** download through Cloudflare/VPS/WireGuard/web/API/storage. Record sizes, timings, result and cold-boot marker. Verify an interrupted disposable transfer retains a usable acknowledged master and retry reconciles; no 413/524, OOM or private caching.
- [ ] **Runtime boundaries:** runtime URLs publish only verified digest-addressed assets, no app cookies/credentials or private API/media access. Wrong digest/path is 404; `frame-ancestors` authorizes only MOON's application origin; unrelated sites cannot frame it, while app `frame-src` enables the two approved runtimes. No public VM or cross-account leakage.

## Operations

- [ ] Matching `emucatctl` installed, service socket answers, correct production branch and approved SHA/migration checksums. Four services are healthy; API is not published; frontend updates remain enabled and the maintenance freeze was respected.
- [ ] MOON `reconfigure api` applied the flag without changing release/schema or user data.
- [ ] Pre-deployment SQL/data/config/images set is verified/off-host, using the installed MariaDB 10.11.14 and matching client, with a known data-loss cutoff. 0032 paired checkpoint separately verified; file archives match SQL/inventory.
- [ ] Readiness works privately and publicly; no obvious storage, auth, native, app or proxy regression; scope/risks and temporary access gate removal documented.

**Non-blocking:** subjective Media Manager/Media Browser learnability is tracked
[separately](deferred-media-ux-backlog.md#media-management-ux-backlog). A workflow unable to complete safely,
data ambiguity that prevents recovery, privacy failure, native regression, or
failed required public transfer remains a stop.
