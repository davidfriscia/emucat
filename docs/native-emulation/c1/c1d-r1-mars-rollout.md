# C1d-R1 — MARS rollout and rollback

**Hold until a separate owner GO.** A local exact-candidate receipt is not publication or
deployment authorization. There is no MOON authorization. Local checkpoint tests do not
establish that the NAS backup works.

## Preflight and update

1. On the MARS deployment host, record `sudo /opt/emucat/tooling/bin/emucatctl status`
   and verify the live server against the expected C1d baseline
   `a5f9cb95eaf517517adc6bee1a1dfc4cbe9791fd` with schema through `0050_c1d_session_receipts`.
   Stop if the installed baseline differs or readiness, repository health or active operations
   are not accounted for. Do not infer the Windows Agent's build from the server revision.
2. Obtain the exact-candidate receipt. It records the full approved SHA, API/Web verification
   logs, Windows x64 MSVC Release artifact path and its SHA-256. Record the approved SHA in
   `APPROVED_C1DR1_SHA` on MARS and check that publication has separately been authorized.
   The build command is `cargo build --locked --release --target x86_64-pc-windows-msvc
--manifest-path agent/Cargo.toml`.
3. Quiesce Agent and server writers. Record any Dry Run and other outstanding operation IDs,
   and preserve their Agent state directories and working copies. Take one matched database
   and storage checkpoint: MariaDB including migration metadata and pending receipts,
   application media and derivatives, native archives, and every referenced emulator package.
   Check the checkpoint against the actual repository and storage roots. Follow the
   [deployment recovery procedure](../../deployment.md). If the owner uses the documented MARS
   backup exception, record the assets at risk. The exception never authorizes MOON.
4. Update the server before Agents. No tooling reinstall, TOML, pairing, transport, ingress,
   network or infrastructure changes are part of C1d-R1.

   ```bash
   sudo /opt/emucat/tooling/bin/emucatctl update --expect "$APPROVED_C1DR1_SHA"
   sudo /opt/emucat/tooling/bin/emucatctl status
   ```

   Verify the live SHA and `/api/v1/ready`, including `database: ok` and `migrations: ok`. The
   only new schema migration after C1d is `0051_dry_run_version_migration`. Verify catalog and
   Repository/Emulator Library health and basic operation with the previous Agent before
   changing Agents. Do not execute SQL by hand. If the update is interrupted, inspect
   `emucatctl status` and the recorded deployment job, compare schema/readiness, and follow the
   managed recovery procedure rather than rerunning a possibly active update.

5. On the Windows Agent PC, copy the exact Release binary from the candidate receipt. Verify
   `Get-FileHash -Algorithm SHA256 -LiteralPath $newAgent` against the full receipt hash. Stop
   only the existing Agent, back up its executable at the established test Agent path and
   `C:\Users\david\emulation\emucat-test\lib\agent.test.toml`, then replace the executable. Keep
   the existing account, state, pairing and startup configuration.

   ```powershell
   $cfg = 'C:\Users\david\emulation\emucat-test\lib\agent.test.toml'
   & $agent --config $cfg check-config
   & $agent --config $cfg run
   ```

   `$agent` is the existing test Agent executable path verified in step 1, not a new install
   directory. If the Agent is normally started through an existing task, keep that mechanism.

## Owner acceptance

- Use disposable VM copies and approved exact packages. Verify normal persistent and volatile
  starts, actual direct SFTP and configured HTTPS relay separately, plus the outstanding
  physical LAN and foreground cases. For a standard-user result use an existing unelevated
  account that is not an Administrators member; a filtered administrator is not equivalent.
- Verify same-boot recovery with the emulator still active and with a verified offline exit.
  If evidence remains uncertain, Recover Session must not kill or remove anything. Abandoning
  must fence publication without lifting the uncertain execution lock. On a disposable host
  only, verify real reboot recovery and retained Dry Run decisions.
- Check Ordinary Clone, version clone, and both Dry Run clone actions with a public source and
  dated screenshots. Verify the new VM and Gallery are private, historical filtering and main
  selection are correct, and deleting an inherited image does not damage the source.
- Try Change from a snapshot and Apply from a master. Check displayed exact package identity,
  immutable retained snapshots and Gallery, the prior archive receipt, positive guest boot and
  disk/config changes. A test of one archive is not evidence that all snapshots boot. During
  Apply keep another Agent offline; on reconnect the old copy must remain intact and must not
  start or save until explicitly synced. Repeat failure, retry, and refresh/reconnect checks.
- Any unconfirmed rollback checkpoint, unexpected replacement or deletion, uncertain migration,
  unsafe local copy, failed mandatory gate, or unresolved deployment readiness is a NO-GO.

## Rollback

Do not roll back binaries during an active migration. Quiesce writers and retain
post-checkpoint data and Agent-owned working copies. To roll back only an Agent, restore the
backed-up executable and matching TOML in its existing account, then check configuration and
session state; do not discard unverified sessions. An older Agent does not perform R1
migrations. To roll back a server across `0051`, use a compatible application and the matching
database, media, archives and package checkpoint restored to clean targets. Do not run an old
server on an unverified newer schema, rewrite binding rows by hand, delete retained archives,
or roll back a package as though it reversed guest changes.
