# C1c-R1 — MARS Agent-only rollout and rollback

Server baseline: `205db326d71ce7a151a6299c69281e2b163cdcec` (C1c). This is an owner procedure,
not a deployment performed by the coding session. Use it only with a qualified release artifact
and its exact source commit and SHA-256 from the handoff. No server update, migration, tooling
installation, or new pairing is required. The existing server relay and repository permissions
remain in effect. Previous owner-direct LAN SFTP checks are still pending.

1. Finish any native jobs and stop test VMs. Verify the SHA-256 of the new binary using
   `Get-FileHash -Algorithm SHA256 -LiteralPath $newAgent`; compare the full digest with the handoff.
   Record the path and startup method of the current Agent. Stop only that Agent, then save its
   executable and `C:\Users\david\emulation\emucat-test\lib\agent.test.toml` to separate backup files
   before replacing the executable. Do not copy the state directory or move the pairing credential.
2. Keep the existing `[emulators.86box]` managed mode, base path, Agent state, and other emulators.
   Merge these settings into any existing sections; do not duplicate a TOML table. Start in `auto`
   for acceptance, or omit `mode` to retain each repository's configured choice:

   ```toml
   [transport]
   sftp_connect_timeout_seconds = 5
   mode = "auto"

   [execution]
   bring_to_foreground = true
   ```

3. Validate and start as the same Windows account. `$agent` is the installed executable's absolute
   path. Leave the existing agent service or scheduled startup unchanged if it already runs as
   that user in the interactive desktop session.

   ```powershell
   $cfg = 'C:\Users\david\emulation\emucat-test\lib\agent.test.toml'
   & $agent --config $cfg check-config
   & $agent --config $cfg run
   ```

4. On an external network, use a disposable VM to register and restore, and record the time from
   `Selected repository transport configuration` to the fallback log (which also includes
   `duration_ms`). Confirm the relay was actually used. Do not expect exactly five seconds if the
   TCP failure is immediate or if a preflight error precludes fallback. On LAN, verify direct SFTP
   separately and confirm the UI shows the actual transport.
5. To persist relay-only behavior, set `mode = "relay"` under `[transport]` and restart. To test a
   one-off override, leave the file in `auto`, stop the Agent, and run:

   ```powershell
   & $agent --config $cfg --transport relay run
   ```

   The log should report source `cli` and effective mode `Relay` for the one-off case, or source
   `agent_toml` for the persistent case. Check that there is no direct attempt or fallback message.
   A disabled or unauthorized relay must fail; do not bypass the restriction.

6. With the browser in front, start a disposable native VM. Check which real VM window comes to the
   front, or whether the exact VM's taskbar icon flashes if Windows denies focus. Test both 86Box
   modes with suitable test VMs and a separate external-mode Agent configuration where needed.
   Also check graphical QEMU, VirtualBox, two simultaneous windows, and headless or failed starts.
   Repeat with `bring_to_foreground = false` and an Agent restart; there must be no Agent focus
   attempt. Stop each test VM normally. A window that appears naturally is not proof of Agent
   activation: correlate with the Agent's foreground log and the actual foreground window.
7. Rollback: quiesce jobs, stop the C1c-R1 Agent, restore the saved C1c executable **and** TOML,
   and restart under the same Windows account and state directory. Drop any temporary
   `--transport` argument. Confirm the Agent returns online and review stopped/running sessions
   before retrying jobs. Do not re-pair, clear bindings, remove packages, or roll back the server.
