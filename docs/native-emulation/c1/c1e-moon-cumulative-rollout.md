# C1e cumulative rollout on MOON

**NO-GO until the complete C1e candidate is qualified and accepted on MARS.**
This guide does not authorize publication or deployment. No live state was inspected.
The observed GitHub `main` baseline is `720311bfcc03f25e4e696692f60c8431592fe0be`,
whose schema ends at `0041_browser_vm_publication`. Confirm these values on MOON before
using this procedure; GitHub `main` does not prove what is installed. The final
candidate must be identified by its full SHA in the exact-candidate receipt. Do not
substitute the accepted C1d-R1 baseline, a partial C1e checkout, or a moving branch tip.

## Configuration to verify

| Host and file                               | Value or change                                                                                                                                                                                                                                                           | Requirement                                                                           |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| MOON `/opt/emucat/config/app.env`           | `EMULATOR_LIBRARY_ENABLED=true` to use managed 86Box. Otherwise keep it disabled. Retain live secrets and settings.                                                                                                                                                       | Mandatory for managed 86Box, optional for external-only operation.                    |
| MOON `/opt/emucat/config/app.env`           | Preserve `TRANSFER_RELAY_ENABLED` and the approved Browser, server persistence and generated VM flags. Do not copy the MARS environment file or enable unaccepted capabilities.                                                                                           | Verify; change only for an approved feature.                                          |
| MOON deployment wiring                      | Preserve existing app data mounts, notes, transfers, repository SSH, Browser media and firmware inbox/staging. Verify deployed mount paths and service ownership using `emucatctl check`; a ready installation from the expected baseline should already provision these. | Already present at the expected deployment; verify, do not invent replacement mounts. |
| Repositories and Agent PCs                  | Preserve NAS roots and SSH grants. To pilot managed 86Box set `mode = "managed"` in `[emulators.86box]` on that Agent's TOML, use only verified private package sources, and bind an eligible VM explicitly. Keep external Agents external.                               | Mandatory only where managed operation is enabled.                                    |
| Agent PCs, existing TOML                    | Existing `[transport].mode` and `sftp_connect_timeout_seconds` remain supported. Do not add overrides solely for C1e; relay-only Agents still need a server-side repository grant and a working relay.                                                                    | Optional tuning, no required TOML migration.                                          |
| MOON tooling checkout                       | Install tooling from the approved SHA before updating. Since the expected `main`, the ABI 3 runtime verifier and profile schema changed.                                                                                                                                  | Mandatory when these cumulative Browser changes are included.                         |
| Runtime origin / Nginx or VPS configuration | The cumulative diff already pins ABI 3 `pcx86-emucat-abi3-b5g5b2a`, not a new C1e pin. Keep the ABI 2 pin. An explicit proxy allowlist for immutable ABI 3 digests must include the new digest **alongside** the old one before activation.                               | Conditional; no ingress rewrite or VPS update otherwise.                              |
| MOON private catalog                        | Confirm the matching reviewed qualification package and exact firmware references for the cumulative Browser change. Validate them against the candidate's `deploy/release-qualification.json`, not a historical `main` bundle.                                           | Mandatory if that Browser scope is in production; missing required inputs are a stop. |

See [the existing M24 rollout](../../browser-emulation/b5g/b5g5b2a-m24-rollout.md) for the
exact firmware/qualification and runtime verification requirements, and the
[production baseline procedure](../../browser-emulation/production-consolidation/06-moon-deployment-runbook.md)
for differences in live inventory. Do not assume that MARS firmware, media, or validation
data exist on MOON or that MARS's fixture exception authorizes their production use.

## Owner procedure

1. Record `emucatctl status --json`, installed app/schema/runtime and repository health.
   Confirm MARS acceptance of the exact candidate and the matching production inputs above.
   Quiesce writers and verify a restorable matched checkpoint: MariaDB, application media
   (including notes and Browser data), native archives, and emulator packages. Verify
   the backup destination and restore receipt; an operational NAS backup is **not** assumed.
2. Promote the accepted revision to `main` by fast-forward only, after checking both
   remote refs and the expected baseline. Set `APPROVED` to the full SHA from the
   receipt. On MOON fetch `main` in the tooling checkout, verify `FETCH_HEAD = "$APPROVED"`,
   and check out that reviewed tree. Do not use a C1e feature branch or `develop` on MOON.
3. Run `sudo bash deploy/bin/emucatctl install` from that checkout. Use the
   managed `sudo /opt/emucat/tooling/bin/emucatctl update --expect "$APPROVED"` command,
   with `--qualification-package "$REVIEW" --admin "$ADMIN"` where required by the
   cumulative Browser release. Supply the admin credential at the normal prompt. The
   managed update applies the forward-only schema from 0041; the accepted native work
   requires 0042–0051 and the notes publication slice adds 0052. Use the full final
   candidate migration inventory to identify any later migrations.
4. Confirm exact app/schema/readiness, runtime digest where applicable, private and
   public catalog and notes policy, repository reachability, native launch and safe
   restore. Update supported Agents only after the server is ready. Keep existing
   state, pairing and configuration. Verify a known VM still uses its exact bound package.
5. If recovery is necessary, keep writers quiesced and preserve post-checkpoint data.
   Use the [managed coordinated recovery procedure](../../deployment.md) with the
   matching previous app/runtime and database/storage checkpoint for a schema rollback.
   Do not swap old images over a newer schema without an explicit compatibility result.
   An application-only recovery is appropriate only where schema and catalog inputs match.
