# Recovery and Rollback Runbook

Use the exact MOON-local matched checkpoint named by the managed operation report. Never restore MARS database or test fixtures to production. Never make the NAS a required backup target. Keep the operation report, SQL dump, Browser Media archive, application-storage archive, checksum sidecar, configuration backup and previous release/runtime artifacts together.

## Before migration

The managed `emucatctl update` uses `--restore-image mariadb:10.11.14`; it creates and validates one matched SQL/Browser Media/application-storage checkpoint in a disposable restore before maintenance. The validation report records the rehearsal command and outcome. A standalone `emucatctl backup` produces a SQL dump and is not a substitute for this matched checkpoint.

The census found the DB-backed Software Library empty: 0 records, 0 assets, 0 bytes. The new filesystem Software Library is currently absent; candidate `emucatctl install` creates its empty marker path. The path is not a member of the managed media checkpoint. Preserve any owner-created filesystem content separately before migration if the live preflight differs from the census.

Before any one-time Nginx or app.env change, preserve only the exact affected item locally:

```bash
set -Eeuo pipefail
STAMP=$(date -u +%Y%m%dT%H%M%SZ)
sudo install -o root -g emucat-deploy -m 0640 /opt/emucat/config/app.env \
  "/opt/emucat/backups/app.env-pre-b5g4-$STAMP"
# On doubu1, set VHOST to the exact source file identified by nginx -T for the old ABI 3 digest:
VHOST='<owner-verified ABI 3 vhost file>'
sudo cp --preserve=mode,ownership,timestamps -- "$VHOST" "$VHOST.pre-b5g4-$STAMP"
sudo sha256sum -- "$VHOST" "$VHOST.pre-b5g4-$STAMP"
```

Keep `/opt/emucat/config` protected; do not print or commit it. The Software Library path is currently missing; if it is later populated before rollout, separately archive it under `/opt/emucat/backups` and verify its checksum. Never overwrite an existing filesystem collection with an empty mount.

## Failure before any migration begins

If the operation report confirms no migration was attempted and the live schema is still exactly `0032_browser_server_media`, `rollback-app` may return the application to the exact censused prior SHA:

```bash
set -Eeuo pipefail
sudo /opt/emucat/tooling/bin/emucatctl status --json
sudo /opt/emucat/tooling/bin/emucatctl rollback-app \
  --to b8961a58b64de734e4868b9a0b0b90353682af09 --yes
sudo /opt/emucat/tooling/bin/emucatctl status --json
```

Use that SHA only if the preflight still confirms it as the actual installed release and its images/runtime artifacts are retained. `rollback-app` switches application/runtime only; it does not restore data, reverse schema changes, restore `app.env`, or change Nginx. If the operation report or schema state is uncertain, preserve state and stop.

## After a migration or catalog publication was attempted

Do not start old application writers over an advanced schema. Do not treat `rollback-app` as a database rollback. Do not repeat imports/publication solely because a shell command returned an error.

1. Keep the doubu1 maintenance marker in place and preserve the operation report/logs. Stop only the EmuCat API/web services through the installed managed tooling; do not stop MariaDB or modify unrelated services.
2. Select the exact backup names from the report and verify every file against the matched checksum sidecar. Confirm the SQL archive and both media archives pass `gzip -t`; list archives before extraction.
3. Restore the SQL dump into a clean MOON database, then restore the paired Browser Media archive into a clean `/opt/emucat/data/browser-media` tree. Extract the application-storage archive into a private staging directory: its `storage/` and `notes/` members are container paths and must replace host `/opt/emucat/data/media` and `/opt/emucat/data/notes`, respectively. Keep the failed trees separate for diagnosis. Preserve the checkpoint ownership and permissions. Do not merge a 0032 dump into a partially migrated 0040 schema.
4. Verify the restored migration ledger and checksums match the archived pre-update release, all pre-update native VM/repository identities and screenshot/note inventory match the owner census, and Browser Media bytes/NVRAM metadata match the matched inventory.
5. Restore only the exact prior application SHA and corresponding runtime pins. Keep ABI 2 and the prior ABI 3 artifact available; do not remove the B5g.4-R2 artifact until recovery is closed.
6. If the failure requires reverting the ABI 3 allowlist, copy back the exact timestamped vhost backup, run `sudo nginx -t`, reload Nginx, and verify old ABI 3 plus ABI 2 paths. Revert app.env only from its exact pre-update backup after confirming which flags were changed.
7. Verify private readiness and the native VM, repository, archive, screenshot/note and browser metadata inventory before removing the maintenance gate. Owner acceptance is required before reopening normal ingress.

Migration `0034` deletes the old DB-backed Software Library rows/assets from the active database. The matched pre-update SQL dump is the recovery source for those DB bytes. This census found none. The migration does not delete personal floppy media, persistent VM disks, reference bindings, screenshots or notes. Do not infer that the MARS library reset authorizes deletion of MOON's collection.

## Nginx rollback

Only the old-digest allowlist is changed. Preserve the existing ABI 3 digest, ABI 2 virtual host and application virtual host. To roll back, restore the single backed-up vhost file, validate and reload:

```bash
set -Eeuo pipefail
VHOST='<same owner-verified ABI 3 vhost file>'
BACKUP='<exact timestamped .pre-b5g4 file>'
sudo test -s "$BACKUP"
sudo cp --preserve=mode,ownership,timestamps -- "$BACKUP" "$VHOST"
sudo nginx -t
sudo systemctl reload nginx
```

Keep the matched checkpoint, previous app image, ABI 2 and old ABI 3 artifacts, protected app.env backup, and any Nginx backup through the owner-approved recovery window. Forward-only migrations and immutable catalog definitions make application downgrade alone an incomplete recovery.
