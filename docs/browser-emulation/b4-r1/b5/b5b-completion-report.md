# B5b Server Persistence and Save Both — implementation and evidence

For an already installed B5b release whose API has not picked up an `app.env` change, use the
[B5b.1 MARS tooling and configuration-reload runbook](b5b1-mars-runbook.md).

## A. Executive summary

**B5b release candidate; MARS owner acceptance and production release are pending.** B5b adds private
current Server masters, independent source choice, revision CAS, Save Server, Save Both, personal floppy
Server storage and paired backup tooling without updating PCjs or the native Agent. Server persistence is
off by default. This report separates demonstrated behavior from pending integrated gates. No MARS or
MOON operation, runtime release, qualification publication, or B6 work was performed.

## B. HDD capacity

The [dedicated assessment](b5b-hdd-capacity-assessment.md) locates the 21,411,840-byte limit in the B5a
application policy seeded by the IBM AT type 2 geometry. The pinned ABI 3 wire profile separately admits
up to 134,529,024 bytes; actual launch also requires an approved exact immutable binding. The initial
Local and Server persistence envelope is now **49,090,560 RAW bytes (46.82 MiB)**. The exact
approved COMPAQ type 5 (`940/6/17/512`) passed real guest Local, Server, Both and paired restore.
IBM AT type 2 (`615/4/17/512`) remains supported at 21,411,840 bytes. The effective public Cloudflare zone
and VPS limits are owner checks, not evidence from disposable tests.

## C. Repository status

| Item                          | Result                                                                                                                                                                                                                                                      |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Starting revision             | `43c623ff2dc4f0df85bed46b91031f831404a6ba` (accepted B5a)                                                                                                                                                                                                   |
| Prior B5.6                    | `bcc5a0a5340689dbea0b4e6fe2a6bd50db65767f`                                                                                                                                                                                                                  |
| Branch and fetch              | Clean `develop` at start; `git fetch origin --prune` found `develop` and `origin/develop` at B5a (0 ahead, 0 behind); no fast-forward or later commit required                                                                                              |
| Author and committer          | Both Git identities verified as `david <davidfriscia@gmail.com>`                                                                                                                                                                                            |
| Candidate revision / delivery | The commit that adds this report is the release candidate. Use `git log -1 --format=%H -- docs/browser-emulation/b4-r1/b5/b5b-completion-report.md` and match its full SHA to the delivery and `refs/heads/develop`; never select a later tip by inference. |

## D. Architecture and implementation

See [the implementation guide](b5b-server-persistence.md) for identity, authenticated transfer, current
pointer and receipt, integrity checks, concurrency, destination outcomes, recovery, and deployment
boundaries. [ADR 0069](../../../decisions/0069-explicit-browser-media-persistence.md) is unchanged.
[ADR 0035](../../../decisions/0035-self-contained-opt-emucat.md) governs host paths; ADRs 0067–0073 and
[D11/D1–D10](../../workbench-design/README.md) still govern the isolated runtime and UI. Private fixture
handling follows [ADR 0071](../../../decisions/0071-separate-technical-development-and-licensing.md).

## E. Functional coverage

| Requirement                                              | Implementation reference                                                                                  | Evidence and remaining gate                                                                                                                                         |
| -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Stable identity, private current masters, exact geometry | `0032_browser_server_media.sql`, `persistent-media.ts`, `browser-workbench.ts`                            | Real MariaDB tests: HDD identity, CRC-independent SHA-256, length, exact scope, corruption and owner checks. No changes to `0031` UUIDs.                            |
| Source resolution and Workbench                          | `server-media.ts`, `session.ts`, `StorageTools.tsx`, `Workbench.tsx`                                      | Source matrix unit tests; no automatic baseline when unavailable. MARS visual and proxy tests remain separate.                                                      |
| Save Server/Both, partial saves and retries              | `session.ts`, `server-media.ts`, `api.ts`; unchanged OPFS commit protocol                                 | Independent destination responses, same capture, retry reconciliation and exact-revision CAS. See executed evidence below; fault-injection is not power-loss proof. |
| Personal Server library                                  | `StorageTools.tsx`, `browser-persistence.ts`                                                              | Real MariaDB covers account isolation, content CAS, rename and stale deletion; guest and cross-VM cases are listed separately.                                      |
| Recovery and GC                                          | `persistent-media-maintenance.ts`, `persistent-media-cli.ts`, `emucatctl`                                 | Test injects failure after candidate placement, verifies previous master, rejects corruption, and tests offline inventory/GC.                                       |
| Backup                                                   | `emucatctl backup`, `browser-persistence-restore.ts`                                                      | Production procedure packages SQL, exact browser media, gallery and notes; disposable guest restore is an independent gate.                                         |
| Security and isolation                                   | Same-origin/session/CSRF guards, immutable private paths, stub-free DB API test, unchanged pinned runtime | Auth and origin refusals tested. No guest disk static route or arbitrary remote fetch is introduced.                                                                |

## F. Test evidence

Windows, Git 2.56.1, Node 22.22.3, pnpm 12.10.1, Docker Engine 29.9.3/Compose 5.7.0,
Chromium/Edge 158.0.4370.61 and disposable MariaDB 11.8.9. Node and pnpm were run via the installed
fnm payload and `corepack.cmd pnpm`. The Rust tools were 1.99.0; no Agent code was built or changed.

| Command / environment                                                                                                                                                                                                                              | Result                                                                                                                                                                                                                                                                                                                                                  |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm --filter @emucat/api test test/browser-persistence.test.ts test/browser-workbench.test.ts test/browser-vm-creator.test.ts test/qualification-package.test.ts test/browser-catalog.test.ts test/migrations.test.ts --maxWorkers=1`            | 77 passed on real MariaDB 11.8.9 with the verified private B3 fixture, including actual TCP disconnect during upload and download and injected database rollback after durable file placement.                                                                                                                                                          |
| `pnpm --filter @emucat/web test test/workbench-source-resolution.test.ts test/workbench-media-session.test.tsx test/workbench-focus.test.tsx test/workbench-media-browser.test.tsx test/workbench-keyboard.test.tsx test/browser-catalog.test.tsx` | 31 passed. Includes the source-state table, unknown-response reconciliation, both asymmetrical partial failures, and retry without saving the successful side again. Faults are injected.                                                                                                                                                               |
| `pnpm --filter @emucat/contracts test test/browser-construction-launch.test.ts test/pcx86-abi3-wire.test.ts test/pcx86-construction.test.ts`                                                                                                       | 18 passed.                                                                                                                                                                                                                                                                                                                                              |
| `bash deploy/test/compose-smoke.sh`                                                                                                                                                                                                                | 51 passed. Both production images, 32 migrations, final image dependencies, Linux persistent publication, packaged inventory CLI, and real ENOSPC/retry on a private bounded Docker tmpfs. The app store returned the typed HTTP 507 error, kept the old master and removed incomplete staging. This does not test proxy error rendering or power loss. |
| `bash deploy/test/integration.sh`                                                                                                                                                                                                                  | 56 passed, 1 skipped (the systemd-run probe requires root), no failures after preserving the deployment source-export invariant. Includes the managed frontend/deployment-service path in the existing harness.                                                                                                                                         |
| `pnpm --filter @emucat/web test:browser e2e/browser-local-media.browser.test.ts`                                                                                                                                                                   | 5 passed in real Chromium: OPFS, Web Locks, interruption, profile/account separation and the Local library workflow.                                                                                                                                                                                                                                    |
| `pnpm --filter @emucat/api test:e2e e2e/execution.e2e.test.ts e2e/virtualbox.e2e.test.ts -t 'launches real QEMU\|launches real 86Box\|reports every machine VirtualBox' --maxWorkers=1`                                                            | 3 passed, 16 skipped by selection. Real QEMU and 86Box launches; VirtualBox read-only discovery, not a guest launch.                                                                                                                                                                                                                                    |
| `pnpm --filter @emucat/api test:e2e e2e/browser-construction.e2e.test.ts -t 'installs real DOS' --maxWorkers=1`                                                                                                                                    | IBM AT: 1 passed, 1 not selected. Real pinned ABI 3, PC-DOS HDD Server save and marker after reload; formatted and modified personal 360/1,200 KiB floppies; selective Save Both of the ejected floppy; paired MariaDB/RAW restore and new-profile cold boot with both restored markers.                                                                |
| `pnpm -r check`, `pnpm -r build`, changed-source `pnpm exec eslint`, changed-file Prettier and `bash -n deploy/bin/emucatctl`                                                                                                                      | Passed.                                                                                                                                                                                                                                                                                                                                                 |

The ABI 2 command `pnpm --filter @emucat/api test:e2e e2e/browser-workbench.e2e.test.ts --maxWorkers=1`
passed with `EMUCAT_B4_LOCAL_DOS_E2E=1`, `EMUCAT_B5A_ABI2_AT_ONLY=1` and `EMUCAT_B5B_SERVER_E2E=1`:
the pinned ABI 2 IBM AT installed PC-DOS, saved the HDD to Server, reloaded, cold booted and read
the exact guest marker. Use the pinned runtime archive/digest and original source fixtures documented
in the [qualification framework](qualification-framework.md).

The ABI 3 command with `EMUCAT_B5_DOS_MACHINE=deskpro`, `EMUCAT_B5B_HYBRID_HDD_E2E=1`,
`EMUCAT_B5B_SERVER_E2E=1` and `EMUCAT_B5B_APPROVED_REVIEW` pointing to the existing approved
qualification package passed twice (one other test not selected per run) for the real COMPAQ
disk at 49,090,560 bytes. The full test did
FDISK/FORMAT, terminal capture, Local save and marker after reload, a changed marker on Server and
explicit divergent-source selection, then new guest bytes written by Save Both. The test proved Local
readback after another reload, Server-only marker readback in a fresh profile, and cold marker
readback from matched disposable backup/restore. See the [capacity assessment](b5b-hdd-capacity-assessment.md)
for measurements and exact immutable binding.

Additional opt-in runs of the same ABI 3 command:

- **IBM AT hybrid comparison:** `EMUCAT_B5B_HYBRID_HDD_E2E=1` with the approved IBM AT scope;
  one passed, one not selected. Same workload as COMPAQ, including verified Local, Server, Both,
  fresh profile and matched restore. The original ABI 2 result is separate.
- **Personal floppy across VMs:** `EMUCAT_B5A_PERSONAL_E2E=1` and `EMUCAT_B5B_CROSS_VM_E2E=1`;
  one passed, one not selected. Real DOS on VM 1 formatted and wrote a Server-only floppy, then saved
  and closed. A second distinct `storage_id` mounted it, read and changed the marker, and saved.
  The personal UUID and metadata stayed identical; revision and digest advanced. The first VM
  read the new marker, an unrelated account got 404 for the exact revision, and a matched restore
  retained the final floppy marker. The immutable install floppy remained write-protected.
- **Local continuity:** `EMUCAT_B5B_UPGRADE_B5A_ROOT` selects a production build from a disposable
  export of `43c623ff2dc4f0df85bed46b91031f831404a6ba`. The fixture uses the same browser
  origin, profile and account through all three phases; it never removes OPFS. Real MariaDB and
  compiled B5a served the first marker at schema 0031. Upgrading applies only 0032, keeps the
  storage identity, enables Server, and rereads the B5a marker from Local. B5a's migration guard
  refuses the newer schema. The recovery phase starts the actual B5a build on the matched
  pre-0032 SQL/file checkpoint and rereads the original OPFS marker without reverse SQL.
  One passed, one not selected using both compiled release builds. The test switches releases
  in a loopback HTTP fixture; the separately tested `emucatctl` rollback
  guard and MARS/systemd activation are not simulated as a successful live deployment.

The ABI 3 Server scenario is enabled with `EMUCAT_B5_REAL_DOS_WORKBENCH=1`,
`EMUCAT_B5B_SERVER_E2E=1` and `EMUCAT_B5A_PERSONAL_E2E=1` for IBM AT. To include the paired restore,
set `EMUCAT_B5B_BACKUP_CONTAINER` to the same dedicated MariaDB container
(`emucat-b5b-…-disposable`) used by the test database harness. Supply the verified B3 hardware package,
historical proposal, unchanged production pin/archive, approved original DOS fixture and loopback TLS
as documented in the qualification framework. No live database credentials or guest image are required
outside the private fixture environment.

Local results do not certify the active Cloudflare/VPS limits, WireGuard transfer time, full process
peak memory or sudden power-loss durability. The restore campaigns used private databases and
profiles, not MARS. The public transfer checks, 1440 × 900 visual review and final integrated
acceptance are owner gates after delivery. The feature defaults off. No B5.6 production qualification
was created or republished; the disposable harness applies only existing approval evidence for the selected scopes.

## G. Deployment impact

- **Required:** install matching `emucatctl` tooling before enabling Server. `0032_browser_server_media`
  is a forward-only migration. Its previously unreleased candidate CHECK was adjusted to 49,090,560
  bytes before delivery; no applied migration, VM storage UUID, or deployment UUID is changed. Keep the
  feature off until a fresh, verified recovery checkpoint and MARS acceptance window are ready.
- **Configuration:** set `BROWSER_SERVER_PERSISTENCE_ENABLED=true` in `/opt/emucat/config/app.env`
  only when intentionally enabling. Keep the three existing origins, all runtime pins, ports, WireGuard,
  and app UID/GID. No dependency, toolchain-version, Agent, native-archive, firmware or runtime update.
- **Proxy:** no shipped change. Check actual 49,090,560-byte requests on the owner path; repository
  sample limits are not the running VPS configuration, and Cloudflare's active zone value is not assumed.
- **Storage:** existing `data/browser-media` bind, same volume for staging/committed, plus free space
  for prior files, in-flight candidates and retained backups. Observe inode/free space; run
  `emucatctl gc-browser-media` during a maintenance window after verifying a paired backup.
- **Backup:** `0032` releases require matching SQL, browser-media archive, app-media archive, browser
  inventory and checksum sidecar. Preserve the pre-0032 SQL/immutable-media pair and gallery/notes.
  No effect on Local OPFS; its namespace still depends on exact origin, account and `0031` IDs.

## H. MARS deployment runbook

### Non-destructive transfer preflight

On the **DigitalOcean VPS**, inspect the loaded configuration (including inherited and included
settings). Do not reload Nginx or send writes as part of this preflight.

```bash
sudo nginx -t
sudo nginx -T 2>&1 | grep -nE 'configuration file|server_name|location |proxy_pass|client_max_body_size|client_body_timeout|proxy_(request_buffering|buffering|connect_timeout|send_timeout|read_timeout)|send_timeout'
sudo wg show
curl -fsS --max-time 10 http://10.0.0.2:8095/api/v1/ready
curl -fsS --max-time 10 https://emucat-test.dfri.info/api/v1/ready
```

For the `emucat-test.dfri.info` TLS vhost and the `/api/` location handling disk media, resolve
inheritance from `http` → `server` → `location` and applicable includes; locate the upstream
`10.0.0.2:8095`. Require a request body limit of at least **49,090,560 bytes** at both Nginx layers
(`80m` in the repository example), unbuffered forwarding (`proxy_request_buffering off`) and
adequate body/forwarding/read/response-idle timeouts. Check the effective `proxy_buffering`
setting for the download path. Inspect the Cloudflare zone's **Network → Maximum Upload Size**,
the zone plan, relevant Rules and Proxied DNS for the existing app origin. Require its effective
limit to allow the same request. If the value or inheritance is unknown, do not infer it from 200
on a health probe. If a limit is incompatible, retain the previous release/disable Server for
rollout; review supported policy changes or a separately approved bounded resumable upload. Do
not disable Cloudflare Proxy or add origins.

On **MARS**, inspect the current release and the inner Web Nginx rather than a source checkout:

```bash
CTL=/opt/emucat/tooling/bin/emucatctl
sudo "$CTL" status --json
sudo docker ps --filter label=com.docker.compose.service=web --format '{{.ID}} {{.Names}} {{.Image}}'
# Set WEB to the one running container ID matching the release from status.
sudo docker exec "$WEB" nginx -T 2>&1 | grep -nE 'location |proxy_pass|client_max_body_size|client_body_timeout|proxy_(request_buffering|buffering|send_timeout|read_timeout)|send_timeout'
sudo wg show
curl -fsS --max-time 10 http://10.0.0.2:8095/api/v1/ready
```

After the authorized MARS update, use DevTools Network with an authenticated, disposable COMPAQ VM:
flush a guest marker, Stop, Save Server, and require an application `PUT` of exactly 49,090,560
bytes with a verified receipt. On a fresh profile cold-start the same VM and confirm the distinct
revision `GET` has the same length/ETag, followed by the exact in-guest marker. Record request and
cold-start elapsed times without exporting credentials or guest content. Repeat with controlled
upload/download throttling (for example, 20 Mbit/s in both directions, then 4 Mbit/s to exercise
deadline handling) and one mid-transfer interruption (Cancel Save, or go temporarily offline in the
disposable browser). Confirm no invalid master or false success, use Reconcile Server Save when
needed, and verify the previous or confirmed revision from a fresh profile. The server starts a
60-second transfer deadline at endpoint admission and the browser bounds the save/reconciliation
attempt to 90 seconds. First HDD source discovery and acquisition share a 45-second browser budget
with the required launch assets, before bridge initialization. Cloudflare origin timeouts are
not promises of an end-to-end transfer duration. Check the configured values and the actual path;
do not change topology to pass the test.

### Owner rollout and backout

**Do not start this runbook until a separately confirmed release SHA is delivered and the outstanding
gates are closed.** Only the Product Owner operates MARS. Never apply these commands to MOON.

1. Set the confirmed `APPROVED_COMMIT`. Verify the host, deployment, running images, update target,
   production config and storage. Retain the previous runtime bundles and release images.

   ```bash
   CTL=/opt/emucat/tooling/bin/emucatctl
   MIRROR=/opt/emucat/repo.git
   PREVIOUS_COMMIT=43c623ff2dc4f0df85bed46b91031f831404a6ba
   test "$(hostname -s | tr '[:lower:]' '[:upper:]')" = MARS
   [[ "$APPROVED_COMMIT" =~ ^[0-9a-f]{40}$ ]]
   sudo "$CTL" check
   sudo "$CTL" status --json
   sudo "$CTL" check-update --json
   test "$(sudo -u emucat-deploy git -C "$MIRROR" rev-parse refs/remotes/origin/develop)" = "$APPROVED_COMMIT"
   sudo -u emucat-deploy git -C "$MIRROR" merge-base --is-ancestor "$PREVIOUS_COMMIT" "$APPROVED_COMMIT"
   df -h /opt/emucat/data/browser-media /opt/emucat/backups
   df -i /opt/emucat/data/browser-media /opt/emucat/backups
   ```

   Stop if current/running SHA is not `PREVIOUS_COMMIT`, the branch is not `develop`, environment
   is not `test`, the health check fails, an update is active, or the effective app-origin proxy cap
   is below the initial envelope. Use the VPS's active `nginx -T` and the Cloudflare zone's Network
   setting via the owner, without altering the three origins. Do not assume the mirror is a checkout.

2. Quiesce all application and Agent writes, including screenshots, notes, imports and browser saves.
   Take the B5a matched pre-migration backup while the API is reachable (`exec` is used on B5a); keep
   the write freeze in place and archive the existing gallery/notes. Retain a protected copy of config.
   Assign the **printed exact path** to `SQL_BACKUP`, verify the media sibling and record checksums.

   ```bash
   sudo "$CTL" backup
   B5A_BROWSER_BACKUP="${SQL_BACKUP%.sql.gz}.browser-media.tar.gz"
   B5A_APP_BACKUP="${SQL_BACKUP%.sql.gz}.app-media.tar.gz"
   sudo sh -c 'umask 077; tar -czf "$1" -C /opt/emucat/data media notes' sh "$B5A_APP_BACKUP"
   sudo gzip -t -- "$SQL_BACKUP" "$B5A_BROWSER_BACKUP" "$B5A_APP_BACKUP"
   sudo tar -tzf "$B5A_BROWSER_BACKUP" >/dev/null
   sudo tar -tzf "$B5A_APP_BACKUP" >/dev/null
   sudo sh -c 'umask 077; sha256sum -- "$1" "$2" "$3" > "$4"' sh \
     "$SQL_BACKUP" "$B5A_BROWSER_BACKUP" "$B5A_APP_BACKUP" "${SQL_BACKUP%.sql.gz}.sha256"
   sudo sha256sum --check "${SQL_BACKUP%.sql.gz}.sha256"
   ```

   Verify in a disposable restore that the SQL ends at `0031_browser_local_storage_identity` and
   that the pre-update UUIDs and media match. Keep this checkpoint together with the configuration.

3. Install tooling from the **exact** verified revision, exported from the existing bare mirror.
   No working checkout on MARS is required. Use `vim` to edit configuration and leave all other
   settings and secrets intact.

   ```bash
   INSTALL_ROOT=$(sudo mktemp -d /var/tmp/emucat-b5b-install.XXXXXX)
   set -o pipefail
   sudo -u emucat-deploy git -C "$MIRROR" archive "$APPROVED_COMMIT" | \
     sudo tar -xf - -C "$INSTALL_ROOT"
   sudo bash "$INSTALL_ROOT/deploy/bin/emucatctl" install
   sudo "$CTL" check
   sudo vim /opt/emucat/config/app.env
   ```

   For the authorized Server acceptance window set `BROWSER_SERVER_PERSISTENCE_ENABLED=true`.
   Do not run manual migration SQL. The writable feature must not be enabled under old tooling.

4. **CLI path (recommended for first activation):** run `sudo "$CTL" update --expect "$APPROVED_COMMIT"`.
   This pins the live remote target, builds the release, applies migrations and checks readiness.
   **Managed frontend path:** after steps 1–3, use **Admin → Application Updates** on MARS, check for
   updates, and proceed only if the displayed target equals `APPROVED_COMMIT`. The systemd service
   invokes the installed `emucatctl`, which applies `0032`. **The entire B5b update cannot be done
   from the frontend**: initial matching tooling install, verified B5a recovery checkpoint, proxy
   and storage checks, and configuration require the operator. CLI provides an explicit `--expect`
   guard and direct recovery output during the first activation. Keep other writers quiesced.

5. Verify deployed/running SHAs match `APPROVED_COMMIT`, schema ends at
   `0032_browser_server_media`, and health is true. Check local ingress and public HTTPS:

   ```bash
   sudo "$CTL" status --json
   curl -fsS http://10.0.0.2:8095/api/v1/ready
   curl -fsS https://emucat-test.dfri.info/api/v1/ready
   curl -fsS https://emucat-test.dfri.info/api/v1/info
   # DBA_OPTIONS is a permission-restricted client option file; APP_DB is DB_NAME from app.env.
   sudo mariadb --defaults-extra-file="$DBA_OPTIONS" --database="$APP_DB" \
     --batch --skip-column-names -e 'SELECT version FROM schema_migrations ORDER BY version DESC LIMIT 1'
   ABI2=https://emucat-runtime-test.dfri.info/39b1be28e305199178adb2235ac1fb57685e37687153ebddc53d31ffc895c535
   ABI3=https://emucat-runtime-abi3-test.dfri.info/f31da9d0b3590088cca104ab41b07178b9064c8f8ab4cf71ea56944ba301e7ad
   for base in "$ABI2" "$ABI3"; do
     curl -fsS -D - -o /dev/null "$base/runtime.html"
     curl -fsS "$base/manifest.json"
     curl -sS -o /dev/null -w '%{http_code}\n' "${base%/*}/api/v1/auth/session"
   done
   ```

   Require static pinned assets on both runtime URLs, the expected `frame-ancestors`/CSP, no
   application cookies on runtime requests, and `404` for runtime API probes. At 49,090,560 bytes verify a
   real authenticated save via public app HTTPS without adding routes on the runtime hosts.

6. Run the owner checklist. Close acceptance VMs and create a fresh B5b paired backup with
   `sudo "$CTL" backup`. In `/opt/emucat/backups`, run `sudo sha256sum --check <exact-basename>.sha256`.
   Retain the paired files as a set. Reject any set without a verified `.sha256` and matching inventory.

## I. Owner acceptance checklist

Use disposable media. Owner steps complement, not replace, the agent evidence in §F.

1. On the exact authorized test fixture, write an HDD marker, flush the guest, Stop and Save
   Server. Reload and cold boot. Expect the marker inside the guest and the exact current revision.
2. Repeat on a clean browser profile; expect Server-only discovery/boot, no inherited OPFS. Try a
   separate account; expect no private discovery or access. Repeat on ABI 2 if its VM supports the media.
3. Create two different verified source contents. Start must require an explicit choice; choosing one
   must not authorize overwriting the other. Make Server unreachable: verified Local requires explicit
   choice; Save Local still works. If neither source is verifiable, no runtime may start.
4. Modify a mounted and an ejected floppy, select only one and Save Both. Check two independent
   verified receipts, no writes to excluded or unmodified rows, and correct reinserted guest bytes.
5. Induce each destination failure in a disposable profile/account. Expect both asymmetrical partial
   outcomes and retry of only the failed side. Drop a committed Server response in a controlled test,
   reconcile the same attempt and verify no additional revision. Exercise cancel and preserve capture.
6. Race profiles against the same revision. Expect one winner and a conflict; separately confirm an
   overwrite only after reviewing the new destination revision/digest. Stale deletion cannot resurrect
   a floppy; rename preserves UUID. Test personal Server-only creation, guest formatting, eject/reinsert,
   export and reuse in a compatible second VM without changing the original library image.
7. Verify at 1440 × 900: click-to-focus, stable iframe during docking/focus/minimize/scale/theme,
   upward Tools menu, keyboard fallback, dual display and usable scroll regions. Screenshot/gallery,
   Software Library, Creator, hardware inventory and eligible counts must not regress.
8. Confirm approved HDD capacity and public path; record timing and headroom. Do not add or retarget
   qualification to gain larger sizes. Take a backup, restore the exact release and both metadata/file
   archives in disposable infrastructure, and read both the HDD and floppy markers from the guest.
9. Check the native VM catalog and a representative native run/discovery on available Agent PCs.
   No Agent rollout is part of B5b; retain the B5.6 qualification set unchanged.

## J. Rollback and recovery

If `0032` has **not** applied and recovery requires reverting an activated release, the retained
compatible target is `43c623ff2dc4f0df85bed46b91031f831404a6ba`:

```bash
sudo /opt/emucat/tooling/bin/emucatctl rollback-app \
  --to 43c623ff2dc4f0df85bed46b91031f831404a6ba
```

If `0032` **has** applied, that command must refuse the newer schema. Prefer a fix-forward on the
matching DB/filesystem. Disable Server writes during recovery and take/preserve a verified **post-0032**
set before discarding any database. To revert to B5a, keep all writers offline, choose the verified
pre-0032 set from §H, and restore into a newly provisioned empty recovery database and staging folder.
Use a DBA-provisioned, permission-restricted `DBA_OPTIONS` file; do not put the password in the shell.

```bash
sudo sha256sum --check "${SQL_BACKUP%.sql.gz}.sha256"
sudo gzip -dc -- "$SQL_BACKUP" | \
  sudo mariadb --defaults-extra-file="$DBA_OPTIONS" --database="$RECOVERY_DB"
sudo tar -xzf "$B5A_BROWSER_BACKUP" -C "$RECOVERY_BROWSER_MEDIA"
sudo tar -xzf "$B5A_APP_BACKUP" -C "$RECOVERY_APP_MEDIA"
```

Validate exact migration list, original account/VM/deployment UUIDs, asset digests, gallery and
notes from the recovery DB and staging directories before switching. Preserve the old `data/browser-media`,
`data/media` and `data/notes` as separate recovery copies, not by overlaying extracted files. While the
API is stopped, place the checked directories into their respective existing mounts, preserve the
configured app UID/GID and edit `DB_NAME` / Server enablement in `/opt/emucat/config/app.env` with
`sudo vim`. Run the exact `rollback-app --to` command above against the restored DB. Check local/public
health, previous runtime isolation and Local marker recovery as in §H. Never run reverse migration SQL
or clear the browser origin's data. Keep the post-0032 set: work published after the baseline checkpoint
is not present in the restored B5a application. OPFS files stay in the original profile and can be
found again if origin, account and `0031` identity match.

The rollback command assumes `status` still records a different deployed SHA. If failed activation
left B5a as the recorded release, `rollback-app --to` will report that it is already deployed. After
restoring the matched B5a checkpoint, only restart retained containers if `docker inspect` confirms
their B5a image revision, matching configured mounts and the restored database in their existing
configuration. `docker start` does not apply an edited `app.env`. If the containers or configuration
need replacing, keep ingress/writers
offline and recover the retained B5a Compose definition and pinned runtime overrides; do not relabel
containers, edit deployer state manually, or update to the remote tip as a substitute for backout.

For same-release recovery, restore the selected B5b matched SQL, `.browser-media.tar.gz` and
`.app-media.tar.gz` (archive entries `storage` → `data/media`, `notes` → `data/notes`). Recompute
all current SHA-256 values against the manifest while the API is stopped, verify cold guest markers on
a disposable copy, and only then reopen writes. Never adopt an unreferenced candidate as current.

## K. Integrated readiness

**Implementation complete. Disposable agent verification complete. MARS deployment ready after
operator preflight. Owner acceptance pending. Production release pending.** Do not promote to MOON.
A candidate published to `develop` is not MARS acceptance or activation. Keep Server disabled until
the runbook's preflight, verified backup, matching tooling and controlled activation are ready.

The final passes above supersede failed intermediate runs: native JSON decoding on MariaDB and scoped
download parameters were corrected in the API; the two-browser restore exposed missing mounted-state
text for a Server-only floppy, now corrected. The real-runtime harness initially used decoded ROMs
instead of the digest-pinned originals and later encountered a live Vite reload during source editing.
The final guest runs used the exact originals and a stable frontend. No test was left failing among
the final listed selections. An intermediate COMPAQ repetition reached the old 240-second test
budget during concurrent runs; the final repeat passed with the extended E2E budget and no change
to application deadlines. Not rerun: the full historical ABI 1 real-runtime matrix, the full native
integration suite, and every PCx86 qualification tuple; scope was selected as shown above.
