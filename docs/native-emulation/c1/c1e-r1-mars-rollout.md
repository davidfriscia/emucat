# C1e-R1 — MARS update

From C1e `610a48b6b6c4422255bb8eb10996cddf0f40df57`, schema
`0053_vm_deletion_reservations`, use the published commit from the exact-candidate
receipt. Confirm that MARS is on C1e and its data can be recovered. The managed
update handles its checkpoint, migrations and readiness checks.

On MARS (Bash):

```bash
sudo /opt/emucat/tooling/bin/emucatctl update --yes --expect '<C1e-R1 published commit SHA>'
```

Expected schema: `0054_agent_archive_cache_cleanup`. **No changes** to `app.env`,
Agent TOML, Nginx or tooling. **No private qualification inputs:** the runtime pin
and descriptor are unchanged, so the existing verified C1e qualification receipt
is reused. If the deployer refuses that baseline, resolve the reported issue
rather than bypassing preflight.

After the server update, stop the Windows Agent, check the portable Release
executable against the receipt with `Get-FileHash -Algorithm SHA256`, replace
the installed executable and start it again. Keep its configuration, pairing
and state.

**Owner smoke test**

1. Restore a disposable native VM; repeat once to check the cache hit and
   **Cache usage at restore**. In Agent details, request a fresh cache measurement.
2. With one relevant Agent offline, delete a disposable VM with a cached master
   and snapshot. Reconnect and confirm the exact ZIPs disappear, an unrelated ZIP
   remains, and deletion completes. Check a normal managed 86Box launch.
3. If both transports are used, cover LAN SFTP and real HTTPS relay in these
   checks before promoting to MOON.

If recovery is required after migration, use the [managed recovery procedure](../../deployment.md)
and the matched prior app/database/storage checkpoint; do not roll back only the app.
