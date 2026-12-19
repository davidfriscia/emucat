# MOON Production Acceptance Checklist

Complete with the owner immediately after a separately approved deployment. Record only SHA/digests, test results, timings and non-sensitive metadata. Do not copy credentials, private media or unredacted logs into Git.

## Before opening production ingress

- [ ] Installed commit equals the approved immutable candidate SHA; API, web and deployer report the same release; branch/ref was not re-resolved to a different tip.
- [ ] Matched SQL + Browser Media checkpoint and any separate Software Library backup have valid checksums and a verified MariaDB 10.11.14 restore.
- [ ] Migration ledger contains checksummed, finished migrations `0001`–`0040`, with no unknown or unfinished version.
- [ ] Exact target-correct cumulative package checksum matches the approved record; imported hardware/construction definitions are immutable and all required dependencies resolve.
- [ ] Final ABI 3 artifact, manifest and profile hashes match the B5g.4-R2 pin. Exactly the 44 reviews for that archive/profile are present (16 Experimental, 28 Validated); no old-runtime reviews were inherited or republished.
- [ ] Firmware IDs and representation digests reconcile with existing MOON records; no existing firmware was overwritten. `0038` vendor revisions are limited to eligible unedited records.
- [ ] ABI 2 pin, cache, qualification bindings and origin remain available. ABI 3 origin is separate; effective Nginx allowlist includes only approved immutable digest routes, with original CSP, no-store/error behavior, and no application cookies/API access.
- [ ] Feature flags equal the approved MOON settings only. Browser execution, Firmware Library, Hardware Configuration, generated execution and Server persistence are enabled only if the corresponding runtime/catalog/package gates pass.
- [ ] Software Library path is the reviewed real directory with expected owner, mode and marker. The census found 0 legacy records/assets/bytes; owner explicitly acknowledges the 0034 reset. Firmware inbox is correctly mounted read-only.
- [ ] API and web health are healthy; API is not publicly published; authenticated private readiness works; no new startup, migration, catalog or runtime errors.

## Preserve existing production functionality

- [ ] Existing admin/user accounts, roles and private/public boundaries remain intact.
- [ ] Existing 86Box, QEMU and VirtualBox VM IDs, definitions, repository links, paths, configurations, snapshots and ownership remain unchanged.
- [ ] Existing screenshots/media and notes are readable and remain associated with the same VM identities.
- [ ] Browser VM identities/bindings and persistent Server media match the pre-update inventory (the census found none on MOON); no MARS browser data was copied.
- [ ] Existing NVRAM/CMOS bytes remain attached to their exact definition digest/codec. Cold boot the agreed existing browser VM and confirm its prior state.
- [ ] Existing Windows Agents reconnect without repackaging, re-pairing, native assignment changes or Agent update.
- [ ] Start and stop one agreed native VM per emulator type already present in the production inventory; do not add a test VM just for acceptance.

## B5g.4 browser features

- [ ] Firmware Library lists expected owner-approved assets and exact original representation hashes; Firmware Inbox remains private.
- [ ] Hardware Configuration lists exact reviewed tuples, disk/floppy variants, ANSI101/ISO102, Sound Blaster and ATAPI CD-ROM where approved. Display names alone do not count as identity verification.
- [ ] Existing qualified ABI 2 VM launches on its existing isolated origin.
- [ ] Existing qualified ABI 3 VM and one newly generated machine cold-boot on the exact B5g.4-R2 artifact/profile.
- [ ] System preset creates only the approved definition; custom preset ownership/revisions remain unchanged.
- [ ] Generated VM NVRAM survives a stopped/reopened cold boot with exact expected bytes.
- [ ] Reconfigure an agreed stopped generated VM (e.g. keyboard or RAM); verify a new immutable hardware revision, unchanged disk identity/content, and ability to restore the previous hardware revision without rolling back disk writes.
- [ ] Personal floppy library source remains unchanged; a disposable user copy can write, explicitly save to the intended destination and reopen with its unique marker.
- [ ] Local and Server HDD saves remain separate. Verify a unique HDD marker after cold boot from each selected source; verify failed/partial save is reported as partial and never presented as success.
- [ ] Exercise the exact maximum supported persistent RAW HDD size `49,090,560` bytes through the real public HTTPS path, upload and download, and cold boot the marker. Confirm no 413/524, timeout, OOM, incomplete receipt or private caching; the existing 80 MiB Nginx limit is already larger than this payload, so do not enlarge it without measured evidence.

## Close

- [ ] Confirm Nginx route/cookie/CSP isolation and immutable digest responses; wrong digest/path is 404.
- [ ] Confirm no unexpected data reset, mounts, ownership changes, extra packages, firmware modifications or native Agent changes.
- [ ] Record maintenance duration, exact deployed SHA, schema, runtime hashes, package hashes, backup names/checksums and owner acceptance.
- [ ] Keep old release images, ABI 2/ABI 3 prior artifacts, matched checkpoints and any changed Nginx backup through the owner-approved recovery window.
- [ ] Owner approves reopening normal access. A failed required check keeps the deployment gated and follows [recovery](08-recovery-and-rollback.md).
