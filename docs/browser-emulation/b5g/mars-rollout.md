# B5g.1 + B5g.2 — Single MARS owner rollout

This is the one approved application update for both foundations, not a reconstruction/requalification of any existing VM. The two migrations are forward-only `0035_firmware_library` and `0036_hardware_configuration`. ABI 2 and ABI 3 artifact pins, origins, existing Workbench, Software Library and HDD/floppy/NVRAM stores are unchanged. No Agent update. Never use these instructions for MOON or a VPS.

## Preparation

1. Use the exact full `develop` commit and developer verification result from the delivery message. The installed B5f.5-R1 application is the expected starting baseline, with the matching managed qualification receipt. If not on that baseline or receipt is missing, use the existing exact B5f.5 recovery/runbook; don't bypass its catalog guards.
2. Obtain the private `b5g-pcx86-firmware-mars.json` (14,343,695 bytes, SHA-256 `ef62268cf288891cfce1e050f99eb78d55fe989348327a18c695cf93b67521c9`) on MARS in an owner-readable, private directory. The descriptor only is in Git. For an independent regeneration on Windows:

   ```powershell
   py -3.10 scripts\prepare-pcx86-firmware-bundle.py `
     --pcjs C:\Users\david\src\pcjs --output $privateBundle
   ```

3. Use the existing exact-commit [`emucatctl install` tooling bootstrap](../../deployment.md) from the reviewed commit. It provisions the staging directory `/opt/emucat/firmware-inbox`, mounted read-only by the API at `/data/firmware-inbox`. An alternate `EMUCAT_FIRMWARE_STAGING_DIR` in `deploy.env` must be a canonical separate directory under `EMUCAT_ROOT`, readable by the API identity and disjoint from managed storage, Software Library and release/configuration directories. Do not copy the bundle into the inbox. File-by-file maintenance uses the inbox only after rollout; it is not backed up as managed firmware.
4. In `app.env` enable `FIRMWARE_LIBRARY_ENABLED=true` and `HARDWARE_CONFIGURATION_ENABLED=true` for MARS. Keep the existing browser, runtime and persistence settings unchanged. There are no additional frontend or Agent deployments.

## Update and acceptance

```bash
sudo emucatctl update --expect "$APPROVED_COMMIT" --allow-infrastructure \
  --restore-image mariadb:10.11.14 \
  --firmware-bundle "$HOME/b5g-pcx86-firmware-mars.json"
```

Use the exact compatible MariaDB image for the installed MARS server if it differs; `--restore-image` rehearses recovery in a disposable container, not a production database replacement. `--allow-infrastructure` acknowledges the private read-only mount and Docker verification selector changes. The deployment lock, source and runtime verification, checks and matched DB/media backup remain mandatory. The tool stages and authenticates the exact private byte stream as the invoking owner, runs the target firmware decoder before maintenance, migrates, imports idempotently and starts services. The import is denied on the production environment. An interrupted update must resume with the same commit, operation ID and same bundle; the tool checks the original planned digest. Do not manually rerun an already applied migration or reroute private bytes through the runtime.

Verify health/current schema, a sample existing ABI 2 and ABI 3 VM, and expected historical reviews. As administrator, check the Firmware Library listing and a sample exact original, an equivalent normalized representation, the PCjr missing path, and an archival descriptor. Preview IBM AT and DeskPro, inspect SB2 and ATAPI names, save a test preset revision, and confirm no generated Launch control exists. Use the [handover](frontend-integration-handover.md) endpoint examples if the final UI has not yet been integrated.

## Restore and rollback

On failure read the recorded operation and keep its paired checkpoint together. If maintenance never started, fix the preflight problem and retry. If migration or import happened before activation, follow the managed recovery/resume output, never restore only SQL or only firmware. If withdrawing a healthy release, first disable the two new flags with the established configuration procedure. An old binary rejects a newer schema; **rollback to the previous release uses the matched database and managed-media restore**, not a down migration. The old application can then use its unchanged VM/qualification bindings and original artifacts. Files in the inbox are independent of this backup; retain any needed staging inputs separately. The owner performs all live steps.
