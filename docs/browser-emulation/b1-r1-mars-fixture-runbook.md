# B1-R1: private browser fixture on MARS

This owner-approved exception covers one synthetic fixture in the **existing MARS integration database**.
It is not a general creator or seeder. Never run it on MOON. No guest bytes, runtime, Agent, archive or
new deployment is needed to create or accept the fixture. The optional flag toggle can require API recreation.

## 1. Verify the target and deployed revision

Use the existing trusted SSH host entry for MARS, as an operator with sudo, MariaDB client access and an
existing EmuCat test account. Coordinate a maintenance window with other operators: no deployments,
migrations, concurrent fixture operations or manual DB writes during these steps. Do not infer the
deployed revision from the workstation. Run from a dedicated Bash SSH session:

```bash
hostname -f
sudo grep -E '^(EMUCAT_(ENVIRONMENT|BRANCH|PUBLIC_URL|HOST_DB_HOST|ROOT))=' /opt/emucat/config/deploy.env
sudo grep -E '^(PUBLIC_ORIGIN|DB_HOST|DB_PORT|DB_NAME|DB_USER|BROWSER_EMULATION_ENABLED)=' /opt/emucat/config/app.env
sudo /opt/emucat/tooling/bin/emucatctl status
sudo /opt/emucat/tooling/bin/emucatctl check
sudo docker inspect -f '{{.Name}} {{index .Config.Labels "org.opencontainers.image.revision"}}' \
  emucat-api-1 emucat-web-1
sudo docker exec emucat-api-1 printenv BROWSER_EMULATION_ENABLED
sudo docker exec emucat-api-1 printenv DB_HOST DB_PORT DB_NAME DB_USER
curl -fsS https://emucat-test.dfri.info/api/v1/ready
```

Proceed only after confirming the known MARS host, `test`/`develop`, test URL and database settings. Both
containers must match the **owner-approved deployed B1-compatible revision**, normally
`6300a6061de376ac9b99e85cb1e5cebb1f85b865`, and the recorded `Deployed:` revision. For a different
revision, inspect its application/migration diff from B1, and stop if it changes this fixture's assumptions.
Readiness must report database and migrations `ok`. The running flag must be `true`; in the signed-in
browser, `/api/v1/auth/session` should show `browserEmulationEnabled: true`. Do not share the full response.
If off, use [section 5](#5-test-disable-and-re-enable) before creating the fixture.

Copy only the reviewed [SQL file](b1-r1-mars-fixture.sql) from the published EmuCat checkout, using
the same SSH host entry. From Windows PowerShell at the checkout:

```powershell
$Mars = Read-Host 'Confirmed MARS SSH host entry'
$RemoteSql = ssh $Mars 'umask 077; mktemp "$HOME/emucat-b1r1.XXXXXXXX.sql"'
if ($LASTEXITCODE -ne 0 -or -not $RemoteSql) { throw 'Cannot create temporary SQL path on MARS' }
scp .\docs\browser-emulation\b1-r1-mars-fixture.sql "${Mars}:$RemoteSql"
if ($LASTEXITCODE -ne 0) { throw 'SQL transfer failed' }
Get-FileHash .\docs\browser-emulation\b1-r1-mars-fixture.sql -Algorithm SHA256
$RemoteSql
```

Back in the MARS SSH session:

```bash
read -r -p 'Exact temporary SQL path printed by the workstation: ' FIXTURE_SQL
sha256sum -- "$FIXTURE_SQL"
```

Compare hashes (case-insensitive). Stop if they differ.

## 2. Verify database identity, choose owner and back up

MARS uses host MariaDB, not a MariaDB container. Use the confirmed app DB name/user/port from `app.env`
and the **host-side** `EMUCAT_HOST_DB_HOST` from `deploy.env` (default `127.0.0.1`; do not use the Docker
gateway name). The documented host port default is `3306`. Use the existing authorized app DB password at
the client prompt, never in a command argument, shell variable or log. Obtain it using your usual secret
access; do not print `app.env` in full. The EmuCat owner is a separate application account.

```bash
read -r -p 'Verified host-side MariaDB host: ' DB_HOST
read -r -p 'Verified MariaDB port: ' DB_PORT
read -r -p 'Verified application database name: ' DB_NAME
read -r -p 'Verified application MariaDB login: ' DB_USER
db() {
  mariadb --no-defaults --protocol=TCP --host="$DB_HOST" --port="$DB_PORT" \
    --user="$DB_USER" --password --database="$DB_NAME" --batch "$@"
}
db <<'SQL'
SELECT DATABASE() AS db, @@hostname AS db_server, @@port AS db_server_port, CURRENT_USER() AS db_grant;
SELECT COUNT(*) AS applied_rows, SUM(finished_at IS NULL) AS unfinished FROM schema_migrations;
SELECT version, finished_at FROM schema_migrations WHERE version = '0022_browser_vm_foundation';
SELECT id, username, display_name, role, disabled_at IS NULL AS active FROM users ORDER BY username;
SELECT v.emulator_type, v.vm_name, v.execution_model, v.visibility, b.owner_user_id
  FROM virtual_machines v LEFT JOIN browser_vms b USING (emulator_type, vm_name, execution_model)
  WHERE v.emulator_type = 'pcjs' AND v.vm_name = 'IBM AT - Reference Machine';
SQL
```

Confirm the expected database endpoint, application login/grant, 22 completed rows and finished `0022`.
Choose an **active** existing owner explicitly; record its UUID privately. An existing identity does not
authorize adoption: the SQL refuses differently owned, edited, case-variant or incomplete records.

```bash
read -r -p 'Selected EmuCat user UUID: ' OWNER_UUID
sudo /opt/emucat/tooling/bin/emucatctl backup
read -r -p 'Exact backup path just printed: ' BACKUP
sudo gzip -t -- "$BACKUP"
```

Do not proceed if backup failed or the printed archive is not the new verified pre-operation dump under
`/opt/emucat/backups`. Preserve it under the site's backup policy and record its matched release privately.

## 3. Create and verify

Define this function in the same shell. The SQL runs in a fresh client session using the MariaDB delimiter,
never `--force`. It inserts the parent and subtype in one transaction and rolls back on errors. The DB name
check is a second guard, not a substitute for checking the host. If the configured DB name does not meet the
conservative pattern below, stop and have the DBA review the exact invocation.

```bash
fixture() (
  set -o pipefail
  local action=$1
  [[ $action == create || $action == verify || $action == remove ]] || return 2
  [[ $DB_NAME =~ ^[A-Za-z0-9_-]+$ ]] || { echo 'Invalid DB name' >&2; return 2; }
  [[ $OWNER_UUID =~ ^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$ ]] ||
    { echo 'Invalid owner UUID' >&2; return 2; }
  [[ -r $FIXTURE_SQL ]] || { echo 'SQL file missing' >&2; return 2; }
  {
    printf "SET @fixture_action='%s', @fixture_owner='%s', @fixture_db='%s';\n" \
      "$action" "$OWNER_UUID" "$DB_NAME"
    cat -- "$FIXTURE_SQL"
  } | db
)

fixture create &&
  fixture verify &&
  curl -fsS https://emucat-test.dfri.info/api/v1/ready
```

`create` returns `created` or `already present; unchanged`. `verify` must return `verified`, the exact
`pcjs` identity, `browser`, `private`, the expected owner UUID, `owner_active=1`, and
`has_unexpected_dependencies=0`. The dependency query checks native versions (hence no archive association),
sessions, Agent state, media/suppressions, tags and other B1 VM-keyed tables. The parent has no registering
user, discovering Agent or display-name override. B1 has no browser runtime/media tables.

## 4. Browser acceptance

Sign in as the chosen owner and open the [catalog](https://emucat-test.dfri.info/) and the
[direct detail URL](https://emucat-test.dfri.info/vms/pcjs/IBM%20AT%20-%20Reference%20Machine).
Record actual results and revision; do not change user roles or create permanent accounts just to complete a row.

| Principal                                | Check                                                                                                                                                                                                                                                              |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Owner                                    | 1. Native cards remain visible. 2. Private fixture appears in the authenticated catalog. 3. It is labeled Browser/PCjs. 4. PCjs filtering returns it. 5. Each native emulator filter excludes it.                                                                  |
| Owner                                    | 6. Detail opens. 7. Direct URL and refresh work. 8. Visibility is private. 9. Open Workbench is disabled with “Browser runtime integration is not yet available.” 10. No native actions. 11. No Agent is needed; do not take Agents offline solely for this check. |
| Anonymous, in a separate browser session | 12. No fixture in public catalog, including `/api/v1/catalog/vms?view=unified`. 13. Direct detail does not expose it.                                                                                                                                              |
| Existing other user, if available        | 14. No owner listing or direct access. Otherwise pending on MARS, covered by the B1 real-DB test.                                                                                                                                                                  |
| Existing non-owner admin, if available   | 15. Same refusal; no override. Otherwise pending on MARS, covered by the B1 real-DB test.                                                                                                                                                                          |
| Owner / authorized native operator       | 16. Native catalog and existing execution remain functional (use established MARS test VMs; record prior owner checks separately).                                                                                                                                 |
| Owner                                    | 17. Flag off hides the fixture. 18. Its direct URL is unavailable. 19. Flag on restores the same fixture without reseeding.                                                                                                                                        |
| Owner                                    | 20. No runtime, firmware, disks or persistence controls are exposed.                                                                                                                                                                                               |

## 5. Test disable and re-enable

Run only in an owner-approved maintenance window. Follow the
[deployment flag procedure](../deployment.md#5-configuration-files-and-environment-variables).
To reload `app.env` the API container must be recreated; `docker restart` alone is insufficient.

```bash
sudo /opt/emucat/tooling/bin/emucatctl check-update
```

If `Latest:` and `Deployed:` differ (including a docs-only B1-R1 commit), **do not stop the API or run an
unpinned update**. Either defer the toggle or explicitly approve deployment of a reviewed, B1-compatible
branch tip and run `sudo /opt/emucat/tooling/bin/emucatctl update --expect "$EXPECTED"` with the verified
full tip SHA and normal backup/checks, without stopping the API first. Fixture
creation and checks 1–16 and 20 do not require that deployment. Before either approved update path, set
`BROWSER_EMULATION_ENABLED=false` with `sudoedit /opt/emucat/config/app.env`. If the branch tip and deployed
release match:

```bash
read -r -p 'Full checked and approved develop commit: ' EXPECTED
[[ $EXPECTED =~ ^[0-9a-f]{40}$ ]] &&
  sudo docker stop emucat-api-1 &&
  sudo /opt/emucat/tooling/bin/emucatctl update --expect "$EXPECTED"
curl -fsS https://emucat-test.dfri.info/api/v1/ready
sudo docker exec emucat-api-1 printenv BROWSER_EMULATION_ENABLED
```

Perform checks 17–18 and verify native access. Repeat with `BROWSER_EMULATION_ENABLED=true` for check 19,
rechecking the branch tip first. If deferring the toggle, restore the prior on-disk flag value. If the branch
moved after stopping the API and `update` refused before replacing containers, inspect the retained API
revision and restart that verified prior container with `sudo docker start emucat-api-1`. For any other
failure use the [deployment recovery procedure](../deployment.md#12-backups-and-recovery).

## 6. Optional removal and recovery

Keep the fixture if desired. Remove only if your creation record establishes provenance, the selected owner is
unchanged, and no later milestone, test or out-of-band operation has attached data or files. Confirm there is
no PCjs fixture notes directory under the configured notes root (MARS default `/opt/emucat/data/notes`).
With that default, `sudo test ! -e '/opt/emucat/data/notes/pcjs/IBM AT - Reference Machine'` must succeed;
also check for an out-of-band case variant or symlink if the directory was ever manually managed.
The SQL never inspects or deletes files. Do not remove if any extension, notes, media or unknown association
exists. The marker alone cannot identify an independently created identical record.

Repeat preflight and take a **new** checked backup as in section 2. After `fixture verify` succeeds:

```bash
fixture verify && fixture remove &&
  db <<'SQL'
SELECT
  (SELECT COUNT(*) FROM virtual_machines WHERE emulator_type='pcjs' AND vm_name='IBM AT - Reference Machine') AS common_rows,
  (SELECT COUNT(*) FROM browser_vms WHERE emulator_type='pcjs' AND vm_name='IBM AT - Reference Machine') AS subtype_rows;
SQL
curl -fsS https://emucat-test.dfri.info/api/v1/ready
```

Expect `removed`, `0/0`, ready and no owner detail after refresh. The subtype is deleted before its parent;
FK checks remain enabled. User/native rows are untouched. Remove only the reviewed temporary SQL copy with
`rm -i -- "$FIXTURE_SQL"` when finished, not any media or backup.

On a SQL error, stop. For connection loss, rerun **verify** to tell a committed operation from a rollback;
do not retry a destructive operation blindly. Never fix conflicts by editing rows to satisfy the guards.
For undo of a successful removal on unchanged B1, audited re-creation restores the equivalent definition
with new timestamps. If exact recovery is required, arrange owner/DBA recovery from the verified
pre-removal backup and matched release. Prefer restoring into a separate verified schema and recovering only
the intended rows; a full matched restore requires explicit downtime and an intervening-write recovery plan.
Do not restore a full DB merely because the transaction refused an operation.
