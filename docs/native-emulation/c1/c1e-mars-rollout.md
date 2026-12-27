# C1e MARS rollout and owner acceptance

**Do not deploy a checkpoint.** Use only the full SHA and the matching Windows
Agent from a final validation receipt after the owner authorizes publication.
The accepted MARS baseline is `fbdbbe9fd6746599ce3e4f993ae13de7bb71e7fc` with
schema `0051_dry_run_version_migration`. `DEP-DEF-01` is outside this rollout.

## Update

1. Check the installed revision, schema, and readiness with the existing
   `emucatctl` tooling. If the installed revision is not the accepted baseline,
   reconcile it before proceeding. Stop VM workloads and confirm there are no
   active or uncertain processes, in-progress writes, or pending deletion jobs.
2. Preserve the available matched database and server-storage checkpoints,
   including notes, Gallery and Browser persistent media. The owner-approved
   MARS-only exception permits rollout without an operational NAS backup;
   it does not establish repository recoverability. Use only disposable VMs
   and archives for destructive tests. The exception does not apply to MOON.
3. Fetch `origin/develop` in the MARS tooling checkout and compare the full
   candidate SHA to the approved receipt. C1e does not require a proxy,
   PCjs-runtime, qualification-scope, or Agent TOML change for this baseline.
   Preserve the existing Emulator Library feature flag and repository settings.

   ```bash
   git fetch origin develop
   test "$(git rev-parse FETCH_HEAD)" = "$APPROVED"
   sudo /opt/emucat/tooling/bin/emucatctl update --expect "$APPROVED"
   sudo /opt/emucat/tooling/bin/emucatctl status --json
   ```

   The current C1e migration inventory is `0052_vm_notes_publication` and
   `0053_vm_deletion_reservations`; the updater applies these forward-only.

4. Confirm API and Web readiness on the approved SHA, then update the Windows
   Agents used for acceptance. Stop the current Agent, verify the portable
   executable SHA-256, replace the executable, run `check-config`, and start it
   in the same Windows account. Retain the TOML and paired state. Agents that
   do not negotiate strict deletion capabilities cannot confirm their part of a
   whole-VM cleanup.

## Owner acceptance

- In light and dark mode, check Info, Run & Verify, exact managed package links,
  and the four action icons. From Version History, Run Volatile must request the
  selected version once without a second Start; verify a fresh guest boot.
- Run Start, Stop, Verify, Restore, Sync, Dry Run and version migration on
  disposable fixtures. Check pending, active, reconnect and SFTP/relay feedback.
  Check package registration and verification in the Emulator Library.
- Publish a saved note, then revoke the note and the VM independently. Confirm
  anonymous reads are refused after either revocation.
- Delete a disposable native VM with a master, snapshot and Gallery, with one
  Agent offline. Check that the catalog immediately hides the VM, status
  survives reload, cleanup resumes at reconnect, and a neighboring VM and
  shared assets survive. Do not retire a live Agent just to complete the test.
- For a disposable Browser VM, close the Workbench before deletion, check the
  server receipt, and explicitly delete the current browser's saved disk and
  NVRAM. An offline browser profile cannot be erased remotely. For VirtualBox,
  verify that an exclusive supported disk is removed and unsupported or shared
  attachments are refused without deleting files.

## Recovery

Keep writers quiesced and use the [matched recovery procedure](../../deployment.md).
A rollback across C1e migrations requires the matching application and database
checkpoint; restoring a database alone does not bring deleted archives,
Gallery, disks or Agent directories back. Restore or verify each affected
storage location before reopening. Do not edit migration history or clear
deletion receipts by hand. Do not promote to MOON without explicit owner
acceptance and the [cumulative MOON checks](c1e-moon-cumulative-rollout.md).
