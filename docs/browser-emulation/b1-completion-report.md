# B1 completion report — Private Production Foundation

**Later operating decision:** The original B1 results below are unchanged. For owner fixture acceptance,
use the [B1-R1 MARS runbook](b1-r1-mars-fixture-runbook.md); it supersedes the disposable-only restriction
for the one approved synthetic fixture on MARS, not on MOON.

## 1. Executive summary

B1 adds a private, owner-only PCjs **catalog definition**, not browser execution. Existing native identities,
registered VMs, agent protocol, archives, and public API shapes are preserved. The server flag is off by default.

## 2. Recommendation

**Conditional GO for owner acceptance on `develop`.** Run the disposable fixture acceptance and MARS native
checks below before considering any `main` merge. This report is not owner acceptance, authorization for B2, or
evidence of a deployment. Keep the flag off on MOON.

## 3. Starting baseline

Repository `C:\Users\david\src\emucat`, clean index/worktree on `develop`, `HEAD` and live `origin/develop` both
`3e9bb010fc0e165e768bc72741f14698cf1c3dea`. That published B0.5 closeout immediately follows the assessed
application baseline `4a3e81ca26007e26cf95299eee73949fc8ba8c2f`. The intervening change contained only docs
and repository instructions, so application sources and migrations were identical to the assessed baseline.

## 4. Approved scope

The [B1 handoff](b1-implementation-handoff.md) and ADRs [0067](../decisions/0067-dual-vm-execution-model.md),
[0068](../decisions/0068-private-first-browser-execution.md), and
[0069](../decisions/0069-explicit-browser-media-persistence.md) govern this change.

## 5. Implementation summary

The Fastify API and React app maintain their existing catalog. The public catalog has an explicit compatibility
projection; signed-in users can see their own PCjs cards alongside the unchanged native projection. The same
detail URL dispatches to a separate browser shell before any native component mounts.

## 6. Architecture compliance

PCjs can only be a browser identity. The release adds no agent code, protocol, native archive format, repository
access, infrastructure, storage directories, or runtime. Native operations are independent of the flag.

## 7. Database

[`0022_browser_vm_foundation.sql`](../../apps/api/migrations/0022_browser_vm_foundation.sql) applies the native
backstops first, adds the discriminator with default `native`, and admits PCjs only after the private-only
constraint and `browser_vms` subtype exist. The subtype references the original pair plus the discriminator and
a required `users.id`; the pair remains its PK. An owner index supports scoped reads. The parent PK, name
collation, existing FK relationships, metadata, and native media are unchanged. No historical migration changed.
[`databaseReadiness`](../../apps/api/src/readiness.ts) detects a committed browser parent missing its subtype; the
test seeder inserts both rows in one transaction. MariaDB DDL is not transactional across the migration.

## 8. Contracts

[`catalog.ts`](../../packages/contracts/src/catalog.ts) defines `CatalogVmIdentity`, `BrowserVmIdentity`,
`CatalogEmulatorType`, and discriminated catalog cards and details. `EmulatorType`, `VmIdentity` and
[`protocol.ts`](../../packages/contracts/src/protocol.ts) remain native; protocol version stays `1`, with no
changes to the Rust mirrors. Legacy projections do not gain discriminators just because the flag is on.

## 9. Native workflow isolation matrix

**Identity** means validated native `VmIdentity`/filesystem or VirtualBox schema at request or wire parsing, not
a frontend check. **Version/session FK** refers to the existing relationships plus the new native-only CHECKs
on their parent tables. UUID-only routes read a typed native operation or constrained row, not the common catalog.
API test file names below are under [`apps/api/test`](../../apps/api/test).

| Surface and source                                                                                                                                | Selection, validation and B1 guard                                                                                                                                                                        | Evidence                                                                                              |
| ------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Agent registration and discovery — `registration/coordinator.ts`, `agents/discovery.ts`, `agents/repository.ts`                                   | Native discovery/registration schemas; `registeredVmKeys` and registration collision query select `native`. Default model and operation CHECK reject PCjs writes.                                         | `registration.test.ts`, `registration-history.test.ts`, `agent-ws.test.ts`, `browser-catalog.test.ts` |
| Agent inventory and sync — `agents/hub.ts`, `agents/repository.ts`                                                                                | Native wire models, registered native keys and `agent_vm_state` native CHECK. Browser definitions cannot enter hello/reconciliation or local-copy updates.                                                | `agent-ws.test.ts`, `agent-connectivity.test.ts`, migration and protocol tests                        |
| Execution, start, stop, verify, inventory — `routes/admin-execution.ts`, `execution/coordinator.ts`                                               | Identity or native session UUID; direct lookup selects `native`. `vm_sessions` CHECK and version/session relations isolate UUID paths.                                                                    | `execution.test.ts`, `browser-catalog.test.ts`, migration/protocol tests                              |
| Restore and workspace — `routes/admin-restores.ts`, `restore/coordinator.ts`, `workspaces/coordinator.ts`                                         | Validated native identity plus an existing native version, or tracked operation ID. All filesystem/repository work proceeds from those records; version/session FK boundary.                              | `restore.test.ts`, `execution.test.ts`                                                                |
| Archive / Disk Explorer and repository — `routes/admin-archives.ts`, `admin-disks.ts`, `archives/inspection.ts`                                   | Native identity and version ID resolve against `vm_versions`; ZIP/OVA reads and SFTP settings never derive from a common browser row.                                                                     | `archives.test.ts`, `archive-inspection.test.ts`                                                      |
| Relay and native archive sync — `routes/agent-repository-relay.ts`, `transfers/service.ts`, `registration/coordinator.ts`                         | Authenticated agent and assigned native operation/transfer IDs or parsed native wire records; no lookup of unconstrained catalog rows.                                                                    | `relay.test.ts`, `registration.test.ts`, `agent-ws.test.ts`                                           |
| Local/archive cleanup and background sweeps — `cleanup/local-removals.ts`, `cleanup/version-deletions.ts`                                         | Native identity/operation/child version; local-copy lookup selects `native`; local removals CHECK and version FK protect background queues.                                                               | `storage-cleanup.test.ts`, migration tests                                                            |
| Versions, snapshots, clones, remaster — `routes/admin-versions.ts`, `versions`, `clones`                                                          | Native identity plus version ID; clone and remaster lookup selects `native`; versions, provenance and remaster operation CHECKs.                                                                          | `registration.test.ts`, `clones.test.ts`, `browser-catalog.test.ts`, migration tests                  |
| Agent screenshots and media — `routes/agent-media.ts`, `media/uploads.ts`, `execution/captures.ts`                                                | Native upload identity and attribution lookup selects `native`; capture uses native session/config. Shared media is not a native capability grant.                                                        | `media-uploads.test.ts`, `media-order-tags.test.ts`, `execution.test.ts`                              |
| VirtualBox — `routes/admin-virtualbox.ts`, `virtualbox/management.ts`, `registration/ova-imports.ts`                                              | Fixed `virtualbox` identity checks in paths, queries and DB; PCjs cannot be a link, management operation or OVA import.                                                                                   | `virtualbox.test.ts`, `virtualbox-management.test.ts`                                                 |
| Native administration, notes, tags, counts, publication — `routes/admin-catalog.ts`, `admin-notes.ts`, `catalog/repository.ts`, `catalog/tags.ts` | Native route schemas; common-row searches, detail, summary, publication/mutations and public-media authorization filter `native`. Browser tag associations do not contribute to native tag usage ranking. | `admin-catalog.test.ts`, `browser-catalog.test.ts`, `media-order-tags.test.ts`                        |

## 10. API

See [API contracts and routes](../api.md#private-browser-catalog-b1). Legacy public list/detail are unchanged
by default; `view=unified` adds the discriminators and never includes private records. The owner-only reads
are `GET /api/v1/browser/vms` and `GET /api/v1/browser/vms/pcjs/:vmName`. Neither is registered when disabled.

## 11. Authorization

[`registerBrowserCatalogRoutes`](../../apps/api/src/routes/browser-catalog.ts) requires and revalidates the existing
session cookie, sets `no-store`, and passes only the session's user ID to `listOwnedBrowserVms`/`getOwnedBrowserVm`.
SQL scopes both list rows and totals by owner and requires private visibility. Non-owners and non-owner admins
get identical missing-object errors; anonymous, expired and invalid sessions cannot read. No browser mutation
routes, alternate credentials, or auth persistence were added.

## 12. Feature flag

`BROWSER_EMULATION_ENABLED=true` (unset/empty defaults to `false`). Source: process environment or root `.env`
locally; deployed API `app.env` via Compose. Restart the local API or recreate its deployed container to apply it,
then reload the page. No frontend rebuild. Off blocks both opt-in API views and browser routes and hides the
private UI; native data and operations remain available. The UI uses the existing `/auth/session` bootstrap,
not an independent Vite switch.

## 13. Frontend

[`CatalogPage`](../../apps/web/src/pages/CatalogPage.tsx), `VmCard` and `CatalogControls` reuse existing filters,
pagination, cards, placeholders and badges. The PCjs filter and owner section appear only when allowed by the
session and flag. [`VmDetailPage`](../../apps/web/src/pages/VmDetailPage.tsx) renders PCjs identity, private
visibility, execution model, description and tags, plus a disabled **Open Workbench** with an explanation.
No native controls or fetches mount there. Loading, auth/absence, error/retry and direct navigation use the current
shell, theme and status components.

## 14. Synthetic fixture

[`seedBrowserVm`](../../apps/api/test/browser-vm-fixture.ts) creates `pcjs / IBM AT - Reference Machine` with a
dedicated, explicit test owner and synthetic description. No seed is shipped in the migration or API. The fixture
has no versions, sessions, agent, screenshots, archive, firmware, external refs or disk bytes. Use only the
disposable test process in §22; never seed a deployed database.

## 15. Shared gallery

The native card view and ordered gallery, main selection, derivative authorization, and storage are unchanged.
Public and admin-native media totals exclude browser rows; even an independently injected browser screenshot
association cannot be read by the legacy public endpoint. B1 presents the existing no-image placeholder and does
not expose browser gallery bytes or references. There is no parallel gallery or screenshot acquisition.

## 16–20. Verification, migration, native regression, rollback, quality gates

Toolchain: Windows PowerShell 5.1, Git 2.56.1.windows.1, Node 22.22.3, pnpm 12.10.1, Rust 1.99.0, Vitest 5.1.0,
Docker 29.9.3/Compose 5.7.0 and isolated `mariadb:11.8` (`11.8.9-MariaDB-ubu2404`) and `mariadb:11.4`
(`11.4.14-MariaDB-ubu2404`), bound to loopback. The installed Windows MariaDB service and the development
DB were not used.

| Status         | Gate and exact command/evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PASS           | `pnpm install --frozen-lockfile` with the configured registry and unchanged lockfile. The offline attempt could not obtain required cached supply-chain metadata; no validation policy bypass was used.                                                                                                                                                                                                                                                                                             |
| PASS           | `pnpm --filter @emucat/contracts test` — 459 tests, including the shared version-1 Agent examples and PCjs rejection.                                                                                                                                                                                                                                                                                                                                                                               |
| PASS           | `cargo test --manifest-path agent/Cargo.toml --test contract_fixtures` — 36 tests against the existing Rust wire mirrors.                                                                                                                                                                                                                                                                                                                                                                           |
| PASS           | `pnpm --filter @emucat/api test test/migrations.test.ts test/browser-catalog.test.ts test/public-catalog.test.ts test/admin-catalog.test.ts test/media-order-tags.test.ts` — 253 tests on real MariaDB, with Fastify injection.                                                                                                                                                                                                                                                                     |
| PASS           | `pnpm --filter @emucat/api test test/migrations.test.ts test/browser-catalog.test.ts` — 62 tests on real MariaDB 11.4.14, the minimum supported series.                                                                                                                                                                                                                                                                                                                                             |
| PASS           | Serial native regressions (command below) — 468 tests across 18 suites, with real MariaDB 11.8.9 and simulated Agent messages where applicable.                                                                                                                                                                                                                                                                                                                                                     |
| PASS           | `pnpm --filter @emucat/web test test/browser-catalog.test.tsx test/catalog.test.tsx test/vm-detail.test.tsx test/auth.test.tsx test/media.test.tsx test/navigation.test.tsx test/App.test.tsx test/execution.test.tsx test/restore.test.tsx` — 229 tests; React Testing Library and mocked API.                                                                                                                                                                                                     |
| PASS           | `pnpm check` (workspace TS and Rust all-target check); `pnpm -r build` (production JS packages).                                                                                                                                                                                                                                                                                                                                                                                                    |
| PASS           | `pnpm lint` (ESLint, repository formatting, `cargo fmt` and `cargo clippy`).                                                                                                                                                                                                                                                                                                                                                                                                                        |
| PASS           | Real MariaDB upgrade from 0021 with native VM, version, repository, agent state and screenshot data and unchanged FK metadata; fresh install, case-insensitive identity, subtype/owner restrictions, failed-readiness guard and repeatability.                                                                                                                                                                                                                                                      |
| PASS           | Disposable rollback rehearsal: `mariadb-dump --single-transaction --routines --triggers --events`, checked trailer and `gzip -t`, restored into clean schemas and compared populated native rows, related records and public card projection. Old migration runner refused 0022; old pending/readiness alone did not detect the new history. Induced interrupted DDL blocked a blind retry; restoring a clean matched 0021 schema allowed unchanged 0021 data and then a successful forward replay. |
| PASS           | Built app smoke in Edge 158.0.4370.61 against the real local API and disposable MariaDB: native and owner cards, direct URL/refresh, disabled Workbench with no native launch action, dark theme, anonymous masking, and API flag-off restart preserving native discovery.                                                                                                                                                                                                                          |
| NOT EXECUTED   | Live 86Box, QEMU and VirtualBox guest execution; full Docker/SFTP end-to-end stack and MARS/MOON. Native API integration uses real MariaDB and simulated Agent messages, not guest execution.                                                                                                                                                                                                                                                                                                       |
| NOT APPLICABLE | PCjs runtime, browser media, deployment/agent upgrade, or storage validation: outside B1.                                                                                                                                                                                                                                                                                                                                                                                                           |

The existing `emucatctl rollback-app` refuses a target that does not know an applied migration. Do not infer
backwards application compatibility from additive DDL or an old readiness response. Flag-off is the first
mitigation; if the database is unhealthy or DDL failed, flag-off is not a repair.

The initial parallel native regression attempt had four VirtualBox timeouts while two test runs shared the
disposable database. Both runs were stopped. The serial rerun passed without changing the repository's
timeouts or skipping tests:

```powershell
pnpm --filter @emucat/api test test/registration.test.ts test/registration-history.test.ts `
  test/execution.test.ts test/restore.test.ts test/storage-cleanup.test.ts test/virtualbox.test.ts `
  test/virtualbox-management.test.ts test/agent-ws.test.ts test/agent-connectivity.test.ts `
  test/media-uploads.test.ts test/archives.test.ts test/archive-inspection.test.ts test/relay.test.ts `
  test/clones.test.ts test/config.test.ts test/snapshots.test.ts test/snapshot-schema.test.ts `
  test/remaster.test.ts --maxWorkers=1
```

## 21. Owner manual acceptance checklist (pending)

| #     | Check                                                                                                                                                                                                                                | Where                       |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------- |
| 1–2   | Flag off: native catalog and native detail/actions unchanged, with no PCjs filter.                                                                                                                                                   | Local and MARS              |
| 3–5   | Verify existing 86Box, QEMU and VirtualBox launch/stop; exercise the established restore/copy and version flows with approved test VMs.                                                                                              | MARS and existing Agent PCs |
| 6–7   | Check existing native gallery order/cover and publication behavior, including anonymous visibility.                                                                                                                                  | MARS                        |
| 8–10  | Enable explicitly; owner sees the private PCjs fixture and its correct emulator/model.                                                                                                                                               | Local disposable            |
| 11–13 | No native actions, disabled Workbench with explanation, works with no Agent online.                                                                                                                                                  | Local disposable            |
| 14–17 | Absent from public catalog/search/counts; copied detail URL is unavailable to anonymous, another user and a non-owner admin. Use the automated real-DB test for separate test principals if only setup admin exists in the local UI. | Local disposable            |
| 18–19 | Disable and restart API; reload catalog and old browser URL. No PCjs presentation; native paths still work.                                                                                                                          | Local and MARS              |
| 20    | No runtime, firmware, disk persistence, mutation or byte action.                                                                                                                                                                     | Local and MARS              |

## 22. Local Windows verification

Use `develop` at the B1 commit containing this report, not the B0.5 documentation commit alone. Use Node 22.22.3
and pinned pnpm 12.10.1, Docker Desktop Linux containers, and an unused loopback port for each service. Do not use
the default development Compose project, the installed host MariaDB service or a deployed database.
Check that the root `.env`, if present, does not configure repository SSH or a deployer socket/token. If it
does, use an isolated local checkout of the same commit without that file for acceptance. On Windows PowerShell
5.1 assigning an empty string can remove an environment variable; it does not reliably override `.env`.

From `C:\Users\david\src\emucat` in PowerShell, with Docker Desktop running:

```powershell
$env:PATH = "$env:APPDATA\fnm\node-versions\v22.22.3\installation;$env:PATH"
node -v; pnpm -v
git branch --show-current
git rev-parse HEAD
pnpm install --frozen-lockfile
$project = "emucat-b1-$([guid]::NewGuid().ToString('N').Substring(0, 8))"
$env:DB_HOST = '127.0.0.1'
$env:DB_PORT = '33372'
$env:DB_NAME = 'emucat_b1_disposable'
$env:DB_USER = 'emucat_b1'
$env:DB_PASSWORD = [guid]::NewGuid().ToString('N')
$env:MARIADB_ROOT_PASSWORD = [guid]::NewGuid().ToString('N')
$env:API_PORT = '43472'
$env:API_HOST = '127.0.0.1'
$env:PUBLIC_ORIGIN = 'http://127.0.0.1:43572'
$env:VITE_API_PROXY_TARGET = 'http://127.0.0.1:43472'
$env:COOKIE_SECURE = 'false'
$env:BROWSER_EMULATION_ENABLED = 'true'
$env:SETUP_TOKEN = [guid]::NewGuid().ToString('N') + [guid]::NewGuid().ToString('N')
$scratch = Join-Path $env:TEMP $project
New-Item -ItemType Directory -Path $scratch
$env:STORAGE_PATH = Join-Path $scratch 'media'
$env:NOTES_PATH = Join-Path $scratch 'notes'
$env:TRANSFER_STAGING_PATH = Join-Path $scratch 'transfers'
docker compose -p $project up --detach --wait mariadb
pnpm db:migrate
```

From a shell inheriting the values above, run `pnpm --filter @emucat/api dev`; in another with the same
`VITE_API_PROXY_TARGET`, run `pnpm --filter @emucat/web dev --port 43572`. Use two shells launched from the
configured shell or set the non-secret web target in the web shell. Verify
`curl.exe -fsS http://127.0.0.1:43472/api/v1/ready`, then create the dedicated
`b1-owner` via normal setup at `http://127.0.0.1:43572/setup`. Retrieve the freshly generated setup token only in
your local shell (`$env:SETUP_TOKEN`); do not paste it into logs or issues.

Use `docker compose -p $project exec mariadb mariadb -uroot -p emucat_b1_disposable` and enter that disposable root
password when prompted. Confirm the DB and that the owner exists, then enter the following matching fixture SQL.
On any SQL error `ROLLBACK;`, stop and investigate; only commit after both inserts succeed.

```sql
SELECT DATABASE();
SELECT id FROM users WHERE username = 'b1-owner' AND disabled_at IS NULL;
START TRANSACTION;
INSERT INTO virtual_machines (emulator_type, vm_name, execution_model, description)
VALUES ('pcjs', 'IBM AT - Reference Machine', 'browser',
        'Synthetic private browser catalog fixture (no guest media).');
INSERT INTO browser_vms (emulator_type, vm_name, owner_user_id)
VALUES ('pcjs', 'IBM AT - Reference Machine',
        (SELECT id FROM users WHERE username = 'b1-owner' AND disabled_at IS NULL));
COMMIT;
```

Use the catalog or `/vms/pcjs/IBM%20AT%20-%20Reference%20Machine`. Run the test commands in §16–20 from the
configured shell; the API harness creates/drops its own randomly named databases inside this disposable instance.
Repeat with `BROWSER_EMULATION_ENABLED=false` after restarting only the API. Stop the two local processes with
Ctrl+C. Use `docker compose -p $project down --volumes` **only** with the generated project name above; remove
only the generated `$scratch` directory and close the configured shell to discard credentials.

## 23. MARS integration

**For the owner; not executed.** Confirm MARS uses the layout, ingress and Compose names from
[runbook 0066](../runbook-0066-mars.md) and `EMUCAT_BRANCH=develop`. Confirm native Linux prerequisites, supported
MariaDB, backup space, earlier tooling prerequisites and no active agent operations. If the prior version
predates required tooling, follow its prior runbook first. B1 itself does **not** require `emucatctl install`.

1. On the workstation `git fetch origin develop` and `git rev-parse refs/remotes/origin/develop`. Set `B1_COMMIT`
   to the approved full 40-character hash. On MARS `emucatctl check-update` below fetches the configured mirror;
   do not deploy a working tree or assume a moved branch is equivalent.
2. Set `BROWSER_EMULATION_ENABLED=false` in `/opt/emucat/config/app.env` or leave it unset. Verify health, record
   the currently deployed full hash (`PREVIOUS`), and retain the named, verified pre-0022 backup. Then deploy.

```bash
sudo /opt/emucat/tooling/bin/emucatctl status
sudo /opt/emucat/tooling/bin/emucatctl check-update
sudo -u emucat-deploy git --git-dir=/opt/emucat/repo.git rev-parse refs/remotes/origin/develop
sudo /opt/emucat/tooling/bin/emucatctl check
curl -fsS https://emucat-test.dfri.info/api/v1/ready
sudo /opt/emucat/tooling/bin/emucatctl backup
sudo /opt/emucat/tooling/bin/emucatctl update --expect "$B1_COMMIT"
sudo /opt/emucat/tooling/bin/emucatctl status
sudo /opt/emucat/tooling/bin/emucatctl logs api --tail 300
curl -fsS https://emucat-test.dfri.info/api/v1/ready
sudo docker inspect -f '{{.Name}} {{index .Config.Labels "org.opencontainers.image.revision"}}' \
  emucat-api-1 emucat-web-1
```

Expect one pending migration if MARS is on 0021, both images at the expected revision and `database` and
`migrations` ready. `emucatctl update` takes its own verified backup before migration and checks ingress/API/WS
and image labels. Verify checklist items 1–7. For an authorized flag test, set `true` in `app.env` before the first
activation, or use the same-commit recreation below. Verify native publication, the public unified view, the
authorized empty browser list and unauthorized/direct-URL behavior. No fixture goes into the deployed MARS DB.
If a fixture must be shown on MARS hardware, propose a **separate**, loopback-only disposable app/DB deployment
with distinct project, ports, credentials and temporary storage, and obtain owner approval first.

**Flag reconfiguration / first mitigation:** set `false` (or `true` for the authorized test) with
`sudoedit /opt/emucat/config/app.env`. The healthy same-commit `update` short-circuits. In an agreed maintenance
window, verify the branch tip still equals the deployed B1 commit, then stop only `emucat-api-1` and re-run
`update --expect` to recreate the API and reread its environment. Do not use `docker restart` alone. Recheck
readiness and repeat checklist 18–19.

```bash
sudo /opt/emucat/tooling/bin/emucatctl check-update
sudo -u emucat-deploy git --git-dir=/opt/emucat/repo.git rev-parse refs/remotes/origin/develop
sudo docker stop emucat-api-1
sudo /opt/emucat/tooling/bin/emucatctl update --expect "$B1_COMMIT"
curl -fsS https://emucat-test.dfri.info/api/v1/ready
sudo /opt/emucat/tooling/bin/emucatctl logs api --tail 300
```

**If DDL fails or compatibility requires reverting:** do not rerun a partial migration or edit history. Prefer
reviewed forward repair if the state warrants it; otherwise arrange a matched restore with the DBA using
[deployment §12–13](../deployment.md#12-backups-and-recovery). Stop `emucat-web-1` and `emucat-api-1`, preserve a
separate post-failure backup, check the exact pre-0022 dump with `sudo gzip -t "$BACKUP"`, and restore it to a
**clean** schema with the original DB name, verified grants and collation. Do not overlay an old dump on an
existing 0022 schema: new tables/constraints may survive. With the confirmed MARS defaults:

```bash
set -o pipefail
sudo gunzip -c "$BACKUP" | mariadb -u emucat-usr -p emucat-db
sudo /opt/emucat/tooling/bin/emucatctl status
sudo docker inspect -f '{{.Name}} {{index .Config.Labels "org.opencontainers.image.revision"}}' \
  emucat-api-1 emucat-web-1
```

If B1 was recorded as deployed, run `sudo /opt/emucat/tooling/bin/emucatctl rollback-app --to "$PREVIOUS"`.
If migration failed before activation and both stopped containers already match `$PREVIOUS`, bring them back
with `sudo docker start emucat-api-1 emucat-web-1` instead: `rollback-app` refuses a target already recorded as
deployed. If the recorded revision and stopped containers disagree after partial activation, leave them stopped
and recover the retained matched release in an owner-approved maintenance step; do not start unknown images.
After recovery run `sudo /opt/emucat/tooling/bin/emucatctl status` and
`curl -fsS https://emucat-test.dfri.info/api/v1/ready`. Restore media/notes from their matching backups if they
also changed; native archive storage was not migrated. Never run an unapproved destructive restore.

## 24. MOON

After separate owner approval and owner-controlled merge only: use the existing MOON `main` update workflow and
pre-migration backups. Leave `BROWSER_EMULATION_ENABLED` unset/false; no fixture. No new proxy rules, origin,
volumes, runtime storage, host tooling, or Windows Agent updates for B1.

## 25–30. Limitations, decisions, Git, risks, B2 and exclusions

- **Limitations (25):** no production browser creation, browser gallery delivery, or browser execution. The native
  runtime was not requalified by the B1 disposable checks.
- **Decisions/deviations (26):** no new or superseding ADR. The existing paged catalog convention is retained;
  B1's browser objects use only the approved minimal subtype and have no runtime/profile references.
- **Changed files/Git (27):** migration and readiness; API `catalog`, config/auth and route registration; native
  query guards; shared contracts; web API/auth/navigation/catalog/detail; disposable API/migration, contract and
  web tests; configuration examples and this documentation. Use `git show --stat HEAD` and `git status --short`
  on the B1 commit. No build products, database contents, fixtures with guest assets, or credentials belong in Git.
- **Risks (28):** apply DDL in an agreed maintenance window; DB restore must match its application release.
  No live MARS/MOON environment assumptions were verified. The [qualification register](qualification/outstanding-qualification-register.md)
  stays unchanged, including all outstanding B0.x items.
- **B2 readiness (29):** B1 supplies identity, ownership, routing and schema boundaries only. B2 needs separate
  authorization, rights-cleared assets, runtime origin/bridge design and its own qualification.
- **Explicit exclusions (30):** runtime/adapter/Workbench, iframe/runtime origin, hardware/firmware/disk-template/
  software/personal-media libraries, Creator, browser disks, OPFS/server persistence and all save actions,
  browser screenshot capture, Public Player, browser snapshots, v86 and Windows Agent changes.
