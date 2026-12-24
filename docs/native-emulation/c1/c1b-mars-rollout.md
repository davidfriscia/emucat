# C1b — MARS rollout and owner acceptance

Owner-operated procedure only. C1b does not authorize changing MOON, installing emulator packages on disk, binding a VM or enabling managed launch. See [ADR 0080](../../decisions/0080-native-86box-emulator-packages.md), the [implementation](c1b-implementation.md), and the [managed deployment guide](../../deployment.md).

## Before deployment

1. Select the full published `develop` commit and confirm its recorded Windows/MariaDB/SFTP and no-cache Docker verification. Record the Windows Agent release checksum and keep the prior executable/TOML. Do not copy the 86Box installation into the application or Agent release.
2. Confirm MARS's configured repository UUID, SFTP username, host key and root. Keep the existing `[repositories."<UUID>"]` stanza and credentials on Windows. The authorized Agent needs **direct** SFTP (`sftp` or `auto` with a working direct connection); no relay fallback. Confirm the repository supports `hardlink@openssh.com` and the existing no-replace health check; both subtrees must be on the same filesystem beneath the configured root. Give the existing Agent identity access to create/use `emulator-packages/.staging` and `emulator-packages/86box`; do not share another environment's credentials. The provisioner need not pre-create those subdirectories when the repository root is writable by the Agent. Do not repoint an associated repository during package operations.
3. Check actual backup scope: the remote SFTP root is not necessarily in a MARS application-volume backup. Jobs selecting only `archives/` will **miss** `emulator-packages/`. Record the owner-verified backup location, run, repository identity and hashes. Include **both** subtrees and the paired MariaDB checkpoint, application storage/media and protected configuration. Quiesce all writes (including claimed package CLI operations) across the checkpoint. Rehearse restoring matching database and package ZIPs into separate accessible scratch targets; `sha256sum` each restored ZIP against the catalog and run the Agent's `inspect-archive`. Staging may be excluded only for a quiescent checkpoint with no unresolved operations. Never restore a newer catalog over an older repository snapshot. Isolated test results do not prove that the homelab job covers its paths.

## Deploy and activate

On MARS run the ordinary approved owner command with the full exact commit:

```bash
sudo /opt/emucat/tooling/bin/emucatctl update --expect "$APPROVED_C1B_SHA"
```

The update applies forward-only migration `0042_emulator_packages`; it does not bind or modify any VM. C1b changes no installed deployment service or host layout, so it does not require `emucatctl install`. Leave the feature off while checking readiness and existing native/Browser catalog behavior. When ready, edit the existing `/opt/emucat/config/app.env`, set `EMULATOR_LIBRARY_ENABLED=true`, and apply:

```bash
sudoedit /opt/emucat/config/app.env
sudo /opt/emucat/tooling/bin/emucatctl reconfigure api --yes
```

If installed tooling does not have `reconfigure`, use the approved managed tooling/update procedure for that installed release; do not hot-edit a container. Verify the API is healthy and Emulator Library is visible only to an administrator. Server precedes Agent update. On Windows, verify `Get-FileHash -Algorithm SHA256 -LiteralPath <release.exe>` against the handoff, stop only the intended Agent process using the usual service/terminal control, save the old exe, replace it with the verified new one, and restart using the existing config and paired state. Check `emucat-agent --config <agent.toml> check-config` and existing connection/discovery. Do not change `[emulators.86box]`, QEMU or VirtualBox settings. The package CLI can run alongside the daemon and does not start an emulator.

## Register the first 4.2.1 package

On the Windows Agent, where the owner has placed the private source:

```powershell
& $agent --config $config emulator-package inspect-source --directory 'C:\Users\david\emulation\86Box'
```

Review the version, x64, manifest ID and the inventory: executable, both adjacent DLLs, complete ROM collection, resources and notices. Do not use any exclusion to optimize the baseline. The dry run makes no API or SFTP calls. In **Admin → Emulator Library**, choose the associated Agent and repository, enter a label such as `Owner 4.2.1 baseline`, and authorize the import. Copy the operation UUID and reviewed `packageId` into:

```powershell
& $agent --config $config emulator-package register --operation $operationId `
  --directory 'C:\Users\david\emulation\86Box' --confirm-package $manifestId
```

Check `Completed` and `Integrity verified` on the detail page, with Windows x64, version `4.2.1`, the expected package ID, file/size counts and repository. Use a separate **Authorize verification** operation and run `emulator-package operate --operation $verificationId` from the same Agent. Do not delete the baseline as a demonstration; use a scratch/synthetic variant for deletion exercises. Confirm package bytes exist only in the authorized storage namespace, without serving them from the API, and test that VM versions and browser availability remain unchanged. Record the receipt, archive hash and exact repository. This accepts the library and transport, not managed launch or device compatibility.

## Failures and rollback

- Pending authorization may be cancelled in the UI. Once claimed, check package and operation status before attempting another command. Run the exact same `emulator-package operate --operation $operationId` on its assigned Agent. When an import has lost its local ZIP and the final object was not published, rebuild from the **same reviewed directory** with `register` and the same operation/manifest ID; prepared retries must reproduce the verified ZIP digest. An already-published matching object is re-verified, not replaced. Do not delete a final object to clear a conflict.
- If an enabled repository or Agent is unavailable, restore the same authorized access rather than bypassing host-key checks or enabling relay for packages. If the assigned Agent is lost or object bytes disagree, stop; preserve the task/ZIP/checkpoint evidence and reconcile the exact key from the matched backup. No automatic reassignment, orphan adoption, or cleanup. For deletion, retry the same authorization; a mismatched object must not be deleted to force completion.
- To disable C1b without rolling data back, first drain or record active operations, set `EMULATOR_LIBRARY_ENABLED=false` and reconfigure API. Keep the two DB tables and valid package objects. The previous Windows Agent can still handle existing VM workflows, but cannot reconcile a C1b operation. Switching the API image back is subject to `emucatctl` schema gating; do not force an old image over a new schema. If a data rollback is unavoidable, the owner restores a verified matched set into clean targets and deliberately cuts over. Never edit or remove the applied migration.
