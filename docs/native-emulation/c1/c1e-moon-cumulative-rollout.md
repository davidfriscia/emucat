# C1e cumulative rollout on MOON

**NO-GO on MOON until the exact C1e candidate is accepted on MARS.**
This guide does not authorize publication or deployment. No live state was inspected.
The observed GitHub `main` baseline is `720311bfcc03f25e4e696692f60c8431592fe0be`,
whose schema ends at `0041_browser_vm_publication`. Confirm these values on MOON before
using this procedure; GitHub `main` does not prove what is installed. The final
candidate must be identified by its full SHA in the exact-candidate receipt. Do not
substitute the accepted C1d-R1 baseline, a partial C1e checkout, or a moving branch tip.

## Configuration to verify

| Host and file                               | Value or change                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Requirement                                                                                          |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| MOON `/opt/emucat/config/app.env`           | `EMULATOR_LIBRARY_ENABLED=true` to use managed 86Box. Otherwise keep it disabled. Retain live secrets and settings.                                                                                                                                                                                                                                                                                                                                                                     | Mandatory for managed 86Box, optional for external-only operation.                                   |
| MOON `/opt/emucat/config/app.env`           | Preserve `TRANSFER_RELAY_ENABLED` (set `true` only if enabling the relay) and the installed Browser flags. For already approved Browser production operation retain `BROWSER_EMULATION_ENABLED=true` and the existing `BROWSER_SERVER_PERSISTENCE_ENABLED` value. Keep `BROWSER_RUNTIME_ORIGIN=https://emucat-runtime.dfri.info` and `BROWSER_CONSTRUCTION_RUNTIME_ORIGIN=https://emucat-runtime-abi3.dfri.info` where those origins are in use. Do not copy the MARS environment file. | Already satisfied on an approved Browser deployment; C1e does not require enabling Browser features. |
| MOON deployment wiring                      | Preserve existing app data mounts, notes, transfers, repository SSH, Browser media and firmware inbox/staging. Verify deployed mount paths and service ownership using `emucatctl check`; a ready installation from the expected baseline should already provision these.                                                                                                                                                                                                               | Already present at the expected deployment; verify, do not invent replacement mounts.                |
| Repositories and Agent PCs                  | Preserve NAS roots and SSH grants. To pilot managed 86Box set `mode = "managed"` in `[emulators.86box]` on that Agent's TOML, use only verified private package sources, and bind an eligible VM explicitly. Keep external Agents external.                                                                                                                                                                                                                                             | Mandatory only where managed operation is enabled.                                                   |
| Agent PCs, existing TOML                    | Existing `[transport].mode` and `sftp_connect_timeout_seconds` remain supported. Do not add overrides solely for C1e; relay-only Agents still need a server-side repository grant and a working relay.                                                                                                                                                                                                                                                                                  | Optional tuning, no required TOML migration.                                                         |
| MOON tooling checkout                       | Install tooling from the approved SHA before updating. Since the expected `main`, the ABI 3 runtime verifier and profile schema changed.                                                                                                                                                                                                                                                                                                                                                | Mandatory when these cumulative Browser changes are included.                                        |
| Runtime origin / Nginx or VPS configuration | The cumulative diff already pins ABI 3 `pcx86-emucat-abi3-b5g5b2a`, not a new C1e pin. Keep the ABI 2 pin. An explicit proxy allowlist for immutable ABI 3 digests must include the new digest **alongside** the old one before activation.                                                                                                                                                                                                                                             | Conditional; no ingress rewrite or VPS update otherwise.                                             |
| MOON private catalog                        | Confirm the matching reviewed qualification package and exact firmware references for the cumulative Browser change. Validate them against the candidate's `deploy/release-qualification.json`, not a historical `main` bundle.                                                                                                                                                                                                                                                         | Mandatory if that Browser scope is in production; missing required inputs are a stop.                |

## Private inputs and ingress (manual)

Keep the existing approved `FIRMWARE_LIBRARY_ENABLED`,
`HARDWARE_CONFIGURATION_ENABLED` and `GENERATED_BROWSER_EXECUTION_ENABLED`
values in `/opt/emucat/config/app.env`. Where the previously approved generated
Browser scope is active, its flags remain `true`; do not enable them just for C1e.

For the existing ABI 3 Browser production scope, obtain the privately reviewed
`b5g5b2a-qualification-review.json` and verify SHA-256
`6d28b5998134cde89618a10343648fdcddaf8ae1a96cccbfa6ede2cb7bbda702`.
The qualification inventory has 28 validated and 16 experimental entries; its
revision-impact SHA-256 is `edbd550661a3bf66d50e16b4b67e58e44c5e805c8350f18e63cf2ff6f4eeb1e3`.
If the exact required 4096-byte Olivetti GO380 character ROM is not already in
the private library, the owner checks SHA-256
`2e0388c9e5c53432679a4a87fbe7705f55585420a55d2004ad2c1ea78119fda8`,
places it under the configured inbox (default
`/opt/emucat/firmware-inbox/olivetti-go380-258-pqbq.bin`, mode `0640`, same
owner/group as the inbox), and imports it through **Firmware Library → Scan
inbox → Inspect inbox → Commit** before the update. Do not add unrelated
assets, substitute bytes, or reuse the historical production bundle.

Only if the ABI 3 proxy on `doubu1` has a fixed digest allowlist: locate the
effective source file with `sudo nginx -T` (use the file shown above the
`emucat-runtime-abi3.dfri.info` location, not a guessed filename). Back it up
outside the include tree; add
`e7a1cb937dc02205035f6f0eb8204b06c5104a2d753593b72d9945131867852d` alongside
`c0786cc3333b10fbb2d10d599cd952272dafcf67c5f786386fa01310d830048c` and any
installed rollback digest. Preserve allowed paths, methods and headers.
Run `sudo nginx -t` before `sudo systemctl reload nginx`. Do not alter the
ABI 2 origin or share the runtime origin with the app.

## Owner procedure

1. Record `emucatctl status --json`, installed app/schema/runtime and repository health.
   Confirm MARS acceptance of the exact candidate and the matching production inputs above.
   Quiesce writers and verify a restorable matched checkpoint: MariaDB, application media
   (including notes and Browser data), native archives, and emulator packages. Verify
   the backup destination and restore receipt; an operational NAS backup is **not** assumed.
2. Promote the accepted revision from the release operator's checkout, not from
   MOON. Use the full commit SHA in the receipt as `APPROVED`; stop if either
   remote comparison fails.

   ```bash
   git fetch origin main develop
   test "$(git rev-parse origin/main)" = 720311bfcc03f25e4e696692f60c8431592fe0be
   test "$(git rev-parse origin/develop)" = "$APPROVED"
   git merge-base --is-ancestor origin/main "$APPROVED"
   git push origin "$APPROVED:refs/heads/main"
   test "$(git ls-remote origin refs/heads/main | cut -f1)" = "$APPROVED"
   ```

   On MOON, in the tooling checkout:

   ```bash
   test -z "$(git status --porcelain)"
   git fetch origin main
   test "$(git rev-parse FETCH_HEAD)" = "$APPROVED"
   git switch --detach "$APPROVED"
   ```

3. Run `sudo bash deploy/bin/emucatctl install` from that checkout. Use the
   managed `sudo /opt/emucat/tooling/bin/emucatctl update --expect "$APPROVED"` command,
   with `--qualification-package "$REVIEW" --admin "$ADMIN"` where required by the
   cumulative Browser release. Supply the admin credential at the normal prompt. The
   managed update applies the forward-only schema from 0041; the accepted native work
   requires 0042–0051. C1e's current local inventory adds 0052 for notes and
   0053 for VM deletion reservations. `emucatctl` selects and verifies the
   pinned runtime, runs the migrations and required qualification import, and
   checks service readiness. It does not provision the private qualification
   inputs, edit the VPS allowlist, or replace Windows Agents.
4. Confirm exact app/schema/readiness, runtime digest where applicable, private and
   public catalog and notes policy, repository reachability, native launch and safe
   restore. Update supported Agents only after the server is ready. Keep existing
   state, pairing and configuration. Verify a known VM still uses its exact bound package.
   Agents without the negotiated whole-VM cleanup capabilities remain eligible for their
   existing workflows, but do not confirm cleanup of their local copies or workspaces.
   For ABI 3, compare the active manifest with SHA-256
   `c68b0663fa9e8de313d6ba18d4036dd61b7db5fd14f67c01416d2f504ccd253c`:

   ```bash
   sudo /opt/emucat/tooling/bin/emucatctl status --json
   curl -fsS --max-time 15 \
     https://emucat-runtime-abi3.dfri.info/e7a1cb937dc02205035f6f0eb8204b06c5104a2d753593b72d9945131867852d/manifest.json |
     sha256sum | grep -Fx 'c68b0663fa9e8de313d6ba18d4036dd61b7db5fd14f67c01416d2f504ccd253c  -'
   ```

5. If recovery is necessary, keep writers quiesced and preserve post-checkpoint data.
   Use the [managed coordinated recovery procedure](../../deployment.md) with the
   matching previous app/runtime and database/storage checkpoint for a schema rollback.
   Do not swap old images over a newer schema without an explicit compatibility result.
   An application-only recovery is appropriate only where schema and catalog inputs match.
