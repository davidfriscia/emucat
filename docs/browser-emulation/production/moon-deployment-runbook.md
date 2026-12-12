# MOON deployment runbook — first integrated Browser Emulation release

**Product Owner only. Status: NO-GO until the gates below close.** This is for MOON
(`10.0.0.3`, LAN `192.168.1.203`), not MARS. No commands in Phases 2–11 have been
performed on production. Keep the existing Cloudflare → VPS Nginx/Let's Encrypt →
WireGuard → MOON web → private API architecture and host MariaDB. The NAS
(`192.168.1.201`) remains the repository for native archives. Do not seed MARS fixtures
on MOON, change PCjs pins, edit applied migrations, merge a moving branch tip, or run
this procedure against any SHA other than the one explicitly approved below.

Run shell blocks in Bash (Git Bash on the Windows Git workstation); use `vim` on
Linux. Commands are ordered, not a script to paste unattended. Stop at the first
unexpected result and record it without secrets. Use `set -o pipefail`, no `set -x`,
and keep backups, logs, raw package reports and configuration private. `sudo`
requires the local operator's authorization. No password, cookie, key, token, TLS
private key, full `app.env`/`deploy.env`, or unfiltered `docker inspect`/`wg showconf`
belongs in a shared report. Keep variables in the indicated host's shell or rederive
them from approved evidence after reconnecting.

## Phase 0 — Read-only assessment

**MOON, sudo-capable owner, `/opt/emucat`.** Use an ordinary Bash shell.
No fetch, backup, install, container recreation, reload or connection check that
writes application history in this phase.

```bash
set -o pipefail
ROOT=/opt/emucat
CTL=$ROOT/tooling/bin/emucatctl
MIRROR=$ROOT/repo.git
BASE=4a3e81ca26007e26cf95299eee73949fc8ba8c2f
test "$(hostname -s | tr '[:lower:]' '[:upper:]')" = MOON
hostname -f
grep -E '^(ID|VERSION_ID|PRETTY_NAME)=' /etc/os-release
uname -m
nproc
free -h
sudo docker version --format '{{.Server.Version}}'
sudo docker compose version
sudo docker buildx version
node --version
mariadb --version
sudo test -f "$ROOT/state/deploy.lock"  # Stop if missing: status opens the managed lock file.
sudo "$CTL" status --json
sudo "$CTL" help
sudo sha256sum "$CTL"
sudo systemctl show emucat-deployer.service \
  -p ActiveState -p SubState -p User -p Group -p FragmentPath
sudo stat -c '%F %a %U:%G %n' /run/emucat-deployer/deployer.sock
```

Read settings with an allowlist. If your connection identity differs, note it
locally; don't publish URLs that contain authentication. `select_env` never sources
or evaluates the files. Missing keys mean use the actual deployed value/default, not a
copy from MARS. Review repeated assignments before doing anything.

```bash
select_env() { sudo awk -F= -v re="$2" '$1 ~ re {sub(/\r$/, ""); print}' "$1"; }
env_value() { sudo awk -v k="$2" 'index($0,k "=")==1 {sub(/\r$/, ""); v=substr($0,length(k)+2)} END{print v}' "$1"; }
APP_ENV=$ROOT/config/app.env
DEPLOY_ENV=$ROOT/config/deploy.env
select_env "$DEPLOY_ENV" '^EMUCAT_(ENVIRONMENT|BRANCH|ROOT|PROJECT|PUBLIC_URL|ADMIN_UPDATES_ENABLED|BIND_ADDRESS|HTTP_PORT|TRUSTED_PROXIES|EDGE_SUBNET|INTERNAL_SUBNET|DATABASE_SUBNET|REPOSITORY_SUBNET|DB_HOST_GATEWAY|HOST_DB_HOST|BROWSER_RUNTIME_PORT|BROWSER_CONSTRUCTION_RUNTIME_PORT|API_MEMORY_LIMIT|DEPLOY_USER|APP_USER|APP_GROUP|SOCKET_GROUP|SOCKET_DIR|VERIFY|KEEP_RELEASES|BACKUP_RETENTION_COUNT|HEALTH_TIMEOUT_SECONDS)$'
select_env "$APP_ENV" '^(DB_HOST|DB_PORT|DB_NAME|PUBLIC_ORIGIN|COOKIE_SECURE|BROWSER_EMULATION_ENABLED|BROWSER_SERVER_PERSISTENCE_ENABLED|BROWSER_RUNTIME_ORIGIN|BROWSER_CONSTRUCTION_RUNTIME_ORIGIN|BROWSER_MEDIA_PATH)$'
PROJECT=$(env_value "$DEPLOY_ENV" EMUCAT_PROJECT); PROJECT=${PROJECT:-emucat}
APP_PORT=$(env_value "$DEPLOY_ENV" EMUCAT_HTTP_PORT); APP_PORT=${APP_PORT:-8080}
BIND=$(env_value "$DEPLOY_ENV" EMUCAT_BIND_ADDRESS); BIND=${BIND:-127.0.0.1}
INGRESS_HOST=$BIND
if [[ "$INGRESS_HOST" == 0.0.0.0 ]]; then INGRESS_HOST=127.0.0.1; fi
if [[ "$INGRESS_HOST" == *:* ]]; then INGRESS_HOST="[$INGRESS_HOST]"; fi
INGRESS="http://$INGRESS_HOST:$APP_PORT"
DB=$(env_value "$APP_ENV" DB_NAME)
[[ "$DB" =~ ^[A-Za-z0-9_-]+$ ]]
DB_PORT=$(env_value "$APP_ENV" DB_PORT); DB_PORT=${DB_PORT:-3306}
sudo docker ps -a --filter "label=com.docker.compose.project=$PROJECT" \
  --format '{{.ID}} {{.Label "com.docker.compose.service"}} {{.Image}} {{.Status}} {{.Ports}}'
running_id() { sudo docker ps -q --filter "label=com.docker.compose.project=$PROJECT" \
  --filter "label=com.docker.compose.service=$1"; }
API=$(running_id api)
WEB=$(running_id web)
for id in "$API" "$WEB"; do
  [[ "$id" =~ ^[0-9a-f]{12,64}$ ]] || break
  sudo docker inspect --format '{{.Name}} {{.Config.Image}} {{.Image}} {{index .Config.Labels "org.opencontainers.image.revision"}}' "$id"
  sudo docker inspect --format '{{range .Mounts}}{{println .Source .Destination .RW}}{{end}}' "$id"
done
sudo docker exec "$API" printenv EMUCAT_BUILD_COMMIT
for k in BROWSER_EMULATION_ENABLED BROWSER_SERVER_PERSISTENCE_ENABLED BROWSER_RUNTIME_URL \
  BROWSER_CONSTRUCTION_RUNTIME_URL; do
  sudo docker exec "$API" printenv "$k" || printf '%s not set\n' "$k"
done
sudo -u emucat-deploy git -C "$MIRROR" show "$BASE:deploy/bin/emucatctl" |
  sudo cmp -s -- "$CTL" - &&
  echo 'installed emucatctl matches baseline bytes'
curl -fsS --max-time 10 "$INGRESS/api/v1/ready"
curl -fsS --max-time 10 https://emucat.dfri.info/api/v1/ready
curl -fsS --max-time 10 https://emucat.dfri.info/api/v1/info
```

If `BIND` is `0.0.0.0`, use `127.0.0.1` for local HTTP and verify the existing
firewall confines VPS reachability. If IPv6 is used, bracket the literal in URLs.
Do not change the app bind/port merely because samples differ. `status --json`
must show `production`, `main`, `deployed` and `running` both `$BASE`, `healthy:true`
and `updateRunning:false`; compare both image revisions. Identify the installed tool
by hash/help and exact source if the comparison differs. The baseline has no managed
runtime overlays; inventory from container listings, saved releases and listeners rather
than assuming none exist.

For DB commands use the existing local MariaDB administrator via Unix socket. If
socket authentication is not the established method, substitute an already verified
root-only client option file as the first client option, without printing it. Use **only**
the confirmed MOON database. `--execute` statements below are reads.

```bash
db_admin() { sudo mariadb --protocol=socket --batch "$@"; }
db_admin -e 'SELECT VERSION();'
db_admin --database "$DB" -e 'SELECT version, checksum, finished_at FROM schema_migrations ORDER BY version;'
db_admin --database "$DB" -e "SELECT TABLE_NAME FROM information_schema.TABLES
  WHERE TABLE_SCHEMA=DATABASE() AND LEFT(TABLE_NAME,8)='browser_' ORDER BY TABLE_NAME;"
db_admin --database "$DB" -e 'SELECT emulator_type, COUNT(*) FROM virtual_machines GROUP BY emulator_type;'
db_admin --database "$DB" -e 'SELECT kind, enabled, COUNT(*) FROM repositories GROUP BY kind, enabled;'
sudo -u emucat-deploy git -C "$MIRROR" show-ref --verify refs/remotes/origin/main
sudo -u emucat-deploy git -C "$MIRROR" rev-parse --is-bare-repository
# Allowlisted remote output: do not print a URL if it is not the known SSH remote.
if sudo -u emucat-deploy git -C "$MIRROR" remote get-url origin |
    grep -qxF 'git@github.com:davidfriscia/emucat.git'; then
  echo 'mirror uses expected GitHub SSH remote'
else
  echo 'verify mirror/deploy remote settings privately before proceeding'
fi
sudo stat -c '%F %a %U:%G %n' "$ROOT" "$ROOT/data" "$ROOT/data/"* \
  "$ROOT/config" "$ROOT/config/app.env" "$ROOT/config/deploy.env" "$ROOT/config/known_hosts" \
  "$ROOT/config/repository-ssh" "$ROOT/releases/$BASE" "$ROOT/state" "$ROOT/backups"
sudo ls -l "$ROOT/releases/$BASE/"{compose.yaml,migrations.txt}
sudo find "$ROOT/releases/$BASE" -maxdepth 1 -name '*runtime*' -printf '%f\n'
sudo findmnt -T "$ROOT/data"
sudo docker info --format '{{.DockerRootDir}}'
df -h "$ROOT" "$ROOT/data" "$ROOT/backups"
df -i "$ROOT" "$ROOT/data" "$ROOT/backups"
sudo du -sh "$ROOT/data/"* "$ROOT/backups" "$ROOT/releases" "$ROOT/state"
sudo ss -ltn
ip -brief address
ip route get 10.0.0.1
ip route get 192.168.1.201
sudo wg show interfaces
ping -c 3 -W 2 10.0.0.1
```

Additionally check actual filesystems for the Docker data root and MariaDB
`SELECT @@datadir`, Docker `stats --no-stream` for current load, and confirmed NAS
access mode (Agent direct, server SFTP/relay, or both). Read presence/modes, not
the bytes, of the deployment key, server repository key and `known_hosts`. Cross-check
configured proxy trust against the active web configuration; Docker packet filtering
must also restrict published ports. Count 21 finished migrations, newest
`0021_server_repository_access`. Compare SQL names/checksums with the baseline files
using LF-normalized bytes (Linux example if the baseline tree is in the mirror):

```bash
diff -u \
  <(sudo -u emucat-deploy git -C "$MIRROR" ls-tree --name-only "$BASE:apps/api/migrations" |
    while IFS= read -r f; do
      hash=$(sudo -u emucat-deploy git -C "$MIRROR" show "$BASE:apps/api/migrations/$f" |
        sha256sum | cut -d' ' -f1) || exit
      printf '%s\t%s\n' "${f%.sql}" "$hash"
    done) \
  <(db_admin --skip-column-names --database "$DB" \
    -e 'SELECT version, checksum FROM schema_migrations WHERE finished_at IS NOT NULL ORDER BY version;')
test "$(db_admin --skip-column-names --database "$DB" \
  -e 'SELECT COUNT(*) FROM schema_migrations WHERE finished_at IS NULL;')" = 0
```

**VPS, sudo-capable owner; Cloudflare dashboard, zone owner.** Read loaded
vhosts/includes and applicable location overrides locally. `nginx -T` can expose
private configuration; print only these selected lines in the local terminal.
Restrict the shared report to the EmuCat sites and effective values. The tested
MARS values are comparators, not inferred MOON settings.

```bash
sudo nginx -t
sudo nginx -T 2>&1 | grep -nE 'configuration file|server_name .*emucat|location |proxy_pass |client_max_body_size|client_body_timeout|proxy_(request_buffering|buffering|connect_timeout|read_timeout|send_timeout)|send_timeout|ssl_certificate '
sudo ss -ltn 'sport = :443 or sport = :80'
ip route get 10.0.0.3
sudo wg show all latest-handshakes | awk '{print $1, $3}'
ping -c 3 -W 2 10.0.0.3
curl -fsS --max-time 10 http://10.0.0.2:8095/api/v1/ready
read -r -p 'Confirmed MOON application port from the live vhost: ' APP_PORT
[[ "$APP_PORT" =~ ^[0-9]+$ ]] && (( APP_PORT > 0 && APP_PORT <= 65535 ))
curl -fsS --max-time 10 "http://10.0.0.3:$APP_PORT/api/v1/ready"
```

On Windows, `Resolve-DnsName` for `emucat.dfri.info`,
`emucat-runtime.dfri.info`, `emucat-runtime-abi3.dfri.info`; verify the live
Cloudflare records and proxied flags in the dashboard (edge IPs alone are not
record contents). Inspect SSL mode/coverage, zone **Maximum Upload Size**, WAF,
cache bypass for app API/session/media, runtime header transforms, and whether
the VPS gets real client IPs only from explicitly trusted Cloudflare hops. Verify
WireGuard/firewall allows only the intended VPS to the published MOON ports;
an ICMP failure alone is not decisive if TCP succeeds and the route is correct.

**MARS, owner, `/opt/emucat`.** Repeat the safe `status`, service, Compose,
selected env and migration checks with its confirmed values, not the MOON
assertions. Known candidate endpoints to verify are application
`emucat-test.dfri.info` → `10.0.0.2:8095`, ABI 2
`emucat-runtime-test.dfri.info` → `10.0.0.2:8094`, ABI 3
`emucat-runtime-abi3-test.dfri.info` → `10.0.0.2:8093`; HTTPS on all three.
Do not transfer MARS data. Record dated B5b.1 owner evidence, or mark it outstanding.
**Stop:** any SHA/schema drift, unknown storage/mount, unsupported version, unsafe
proxy or unexpected listener. Resolve and reassess, not `init`.

## Phase 1 — Release approval

**Owner, clean EmuCat Git checkout, and MARS owner controls.** Verify exact refs:

```bash
BASE=4a3e81ca26007e26cf95299eee73949fc8ba8c2f
BEHAVIOR=740f309d70a8362909c7782dbc0eefe8313a170d
CAND=$(git log --diff-filter=A --format='%H' refs/remotes/origin/develop -- \
  docs/browser-emulation/production/ci-validation.md)
[[ "$CAND" =~ ^[0-9a-f]{40}$ ]]
test "$(git rev-parse "$CAND^")" = "$BEHAVIOR"
test -z "$(git diff --name-only "$BEHAVIOR" "$CAND" -- . \
  ':(exclude)docs/**' ':(exclude)apps/api/test/browser-construction-import.test.ts')"
git ls-remote origin refs/heads/main refs/heads/develop
test "$(git ls-remote --exit-code origin refs/heads/main | cut -f1)" = "$BASE"
test "$(git ls-remote --exit-code origin refs/heads/develop | cut -f1)" = "$CAND"
git merge-base --is-ancestor "$BASE" "$CAND"
git rev-list --left-right --count "$BASE...$CAND"
printf 'Candidate to approve and record: %s\n' "$CAND"
```

Expect `main=$BASE`, `develop=$CAND`, `0 45`; record the full candidate SHA in
the owner's release record, not in the file that introduced it. If objects or
remote-tracking refs are missing, fetch `main` and `develop` on the workstation
and repeat. Review the [assessment](README.md), [CI validation record](ci-validation.md),
exact package/qualification scope and Phase 0 inventory. Stop on a failed
required CI gate or a moving/diverged tip; do not bypass deployment verification.
MARS B5b.1 requires only the already defined checks that affect promotion:
same-release reload with the effective flag and unchanged SHA/schema, and successful
normal B5b.1 update at `$BEHAVIOR`/`0032` with all four services healthy and Server
visible in a fresh private Workbench. This test/docs-only candidate does not need
a repeat MARS release deployment after that behavior is accepted. Accept dated
equivalent evidence if available. If still on B5b
and evidence is missing, follow the [B5b.1 MARS runbook](../b4-r1/b5/b5b1-mars-runbook.md)
as owner; if already on B5b.1, verify reload there without a downgrade. Do not repeat
guest campaigns, redesign or subjective UX review. Explicitly approve window, downtime,
rollback data-loss boundary, MOON media manifest, and required ABI 2 and ABI 3 scopes.
No live change if any stop gate remains unowned or not actionable.

## Phase 2 — Infrastructure preparation

**VPS Nginx, Cloudflare zone and MOON owner.** Stage only reviewed edits, preserving
existing vhost, headers, forwarding, WebSocket, ACME and firewall policy. Use the
Phase 0 confirmed application port. Proposed runtime ports `8094`/`8093` are
MOON-specific choices after inspection, not required numbers; stop if either is occupied
or equals the app port and agree two free alternatives before changing anything.

| Public HTTPS origin             | Cloudflare record                                                                                                                         | WireGuard target from VPS     |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- |
| `emucat.dfri.info`              | Preserve existing Proxied record and managed TLS; no DNS re-point.                                                                        | Existing `10.0.0.3:$APP_PORT` |
| `emucat-runtime.dfri.info`      | Proxied A to the same approved VPS public IPv4; AAAA only if existing VPS has working public IPv6 listen/TLS and the zone design uses it. | `10.0.0.3:8094`               |
| `emucat-runtime-abi3.dfri.info` | Same policy, independent name/certificate coverage.                                                                                       | `10.0.0.3:8093`               |

Get the VPS address from the existing application's actual Cloudflare origin
record and confirm it in DigitalOcean. Record previous records/rules privately
before editing. Verify edge certificate is active for all hostnames. Use Full
(strict) with valid Let's Encrypt coverage on VPS. Reuse the VPS's established
certificate issuance and renewal method; don't weaken protected access or
switch the app record to DNS-only. Inspect:

```bash
sudo certbot certificates
sudo ss -ltn 'sport = :80 or sport = :443'
```

If existing SAN coverage is absent, issue distinct certificates using the existing
approved challenge. For an established webroot setup, obtain the exact existing
`/.well-known/acme-challenge/` webroot and prove the challenge path for both names
before issuance; use the `--webroot -w "$ACME_ROOT"` form below. If the VPS uses
DNS-01 instead, use its existing DNS authenticator and protected configuration
with `certonly` and the same hostnames; don't copy or reset its DNS credential.
Avoid the Nginx installer rewriting the vhosts. Verify the issued paths with
`certbot certificates` and the renewal configuration. Do not run below absent
the verified webroot and both public challenge routes.

```bash
read -r -p 'Verified existing ACME webroot: ' ACME_ROOT
sudo test -d "$ACME_ROOT"
sudo certbot certonly --webroot -w "$ACME_ROOT" \
  --cert-name emucat-runtime.dfri.info -d emucat-runtime.dfri.info
sudo certbot certonly --webroot -w "$ACME_ROOT" \
  --cert-name emucat-runtime-abi3.dfri.info -d emucat-runtime-abi3.dfri.info
sudo certbot certificates
```

Back up the configuration before using `vim`. Identify the actual application
file via the `nginx -T` comment and resolve symlinks. Below uses the established
`sites-available`/`sites-enabled` convention for _new_ runtime files; if the host
uses `conf.d` instead, use the existing loaded include directory once (do not add
an include or duplicate server name). Keep the backup outside the loaded includes.

```bash
VPS_BACKUP=$(sudo mktemp -d /var/backups/emucat-moon-edge.XXXXXX)
read -r -p 'Live EmuCat app vhost file (from nginx -T): ' APP_VHOST
APP_VHOST=$(sudo readlink -f -- "$APP_VHOST")
sudo test -f "$APP_VHOST"
sudo cp -a -- "$APP_VHOST" "$VPS_BACKUP/app.conf"
sudo nginx -T 2>&1 | sudo tee "$VPS_BACKUP/nginx-before.txt" >/dev/null
RUNTIME_VHOST=/etc/nginx/sites-available/emucat-moon-runtimes
# For an existing runtime file, back it up before editing.
if sudo test -f "$RUNTIME_VHOST"; then sudo cp -a "$RUNTIME_VHOST" "$VPS_BACKUP/runtimes.conf"; fi
sudo vim "$APP_VHOST" "$RUNTIME_VHOST"
```

Use the following **complete application reference**, adapting `APP_PORT_FROM_PHASE_0`
and certificate paths, retaining effective real-IP/TLS/ACME directives and any
additional safe existing locations. If an equivalent upgrade `map` already exists
in `http`, reuse it instead of defining a second one. Preserve the verified native
Agent timeout rather than shortening a long-lived WebSocket to 120 seconds. Do not
apply these settings globally to other vhosts. The file test allows maintenance
without routing production writes while keeping the local MOON deployment smoke path.

```nginx
map $http_upgrade $moon_upgrade_connection {
    default upgrade;
    '' close;
}

upstream emucat_moon_app {
    server 10.0.0.3:APP_PORT_FROM_PHASE_0;
    keepalive 16;
}

server {
    listen 80;
    listen [::]:80;
    server_name emucat.dfri.info;
    location / { return 301 https://$host$request_uri; }
}

server {
    listen 443 ssl;
    listen [::]:443 ssl;
    http2 on;
    server_name emucat.dfri.info;
    ssl_certificate /etc/letsencrypt/live/emucat.dfri.info/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/emucat.dfri.info/privkey.pem;
    add_header Strict-Transport-Security "max-age=31536000" always;
    if (-f /run/emucat-moon-maintenance) { return 503; }
    client_max_body_size 80m;
    client_body_timeout 120s;
    send_timeout 120s;

    location / {
        proxy_pass http://emucat_moon_app;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto https;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $moon_upgrade_connection;
        proxy_request_buffering off;
        proxy_buffering off;
        proxy_connect_timeout 10s;
        proxy_read_timeout 1h;
        proxy_send_timeout 1h;
    }

    # Only the B5b private byte-transfer surfaces. Preserve any applicable
    # existing agent/native /api locations and proxy semantics.
    location ~ ^/api/v1/browser/(vms/[^/]+/[^/]+/server-media/|personal-media/) {
        proxy_pass http://emucat_moon_app;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto https;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header Connection "";
        proxy_request_buffering off;
        proxy_buffering off;
        proxy_connect_timeout 10s;
        proxy_read_timeout 120s;
        proxy_send_timeout 120s;
    }
}
```

`^~` or other location overrides in the existing app config can short-circuit the
regex: confirm the effective path. If the VPS version uses `listen ... http2` rather
than `http2 on`, keep its working syntax. Keep the approved ACME route(s) for
webroot renewals in the HTTP blocks; do not accidentally redirect challenge requests.
The following runtime configuration adds two **static-only** paths, preserves
the generated upstream CSP, strips credentials and cookies, and never proxies any
request to the application from a runtime vhost. Do not add CORS or conflicting
X-Frame-Options. Adapt verified certificate paths/ports only.

```nginx
server {
    listen 80;
    listen [::]:80;
    server_name emucat-runtime.dfri.info emucat-runtime-abi3.dfri.info;
    location / { return 301 https://$host$request_uri; }
}

server {
    listen 443 ssl;
    listen [::]:443 ssl;
    http2 on;
    server_name emucat-runtime.dfri.info;
    ssl_certificate /etc/letsencrypt/live/emucat-runtime.dfri.info/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/emucat-runtime.dfri.info/privkey.pem;
    add_header Strict-Transport-Security "max-age=31536000" always;
    location ~ ^/39b1be28e305199178adb2235ac1fb57685e37687153ebddc53d31ffc895c535/(LICENSE\.txt|NOTICE\.txt|manifest\.json|pcx86\.js|runtime\.css|runtime\.html|runtime\.mjs)$ {
        limit_except GET { deny all; }
        proxy_pass http://10.0.0.3:8094;
        proxy_pass_request_headers off;
        proxy_pass_request_body off;
        proxy_set_header Host $host;
        proxy_set_header Content-Length "";
        proxy_set_header If-Modified-Since $http_if_modified_since;
        proxy_set_header If-None-Match $http_if_none_match;
        proxy_hide_header Set-Cookie;
        proxy_connect_timeout 10s;
        proxy_read_timeout 120s;
    }
    location / { return 404; }
}

server {
    listen 443 ssl;
    listen [::]:443 ssl;
    http2 on;
    server_name emucat-runtime-abi3.dfri.info;
    ssl_certificate /etc/letsencrypt/live/emucat-runtime-abi3.dfri.info/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/emucat-runtime-abi3.dfri.info/privkey.pem;
    add_header Strict-Transport-Security "max-age=31536000" always;
    location ~ ^/f31da9d0b3590088cca104ab41b07178b9064c8f8ab4cf71ea56944ba301e7ad/(LICENSE\.txt|NOTICE\.txt|manifest\.json|pcx86\.js|runtime\.css|runtime\.html)$ {
        limit_except GET { deny all; }
        proxy_pass http://10.0.0.3:8093;
        proxy_pass_request_headers off;
        proxy_pass_request_body off;
        proxy_set_header Host $host;
        proxy_set_header Content-Length "";
        proxy_set_header If-Modified-Since $http_if_modified_since;
        proxy_set_header If-None-Match $http_if_none_match;
        proxy_hide_header Set-Cookie;
        proxy_connect_timeout 10s;
        proxy_read_timeout 120s;
    }
    location / { return 404; }
}
```

Check whether the runtime paths are already loaded before enabling. If new under
`sites-available`, add the link once, then validate and reload:

```bash
RUNTIME_LINK=/etc/nginx/sites-enabled/emucat-moon-runtimes
if ! sudo test -e "$RUNTIME_LINK" && ! sudo test -L "$RUNTIME_LINK"; then
  sudo ln -s -- "$RUNTIME_VHOST" "$RUNTIME_LINK"
fi
sudo nginx -t && sudo systemctl reload nginx
sudo systemctl is-active nginx
curl -fsS --max-time 10 https://emucat.dfri.info/api/v1/ready
```

Before MOON deployment the exact runtime URLs can legitimately return 502; DNS,
TLS and refusal of unrelated paths must already work. Require distinct unused
listeners on MOON and trusted VPS-only routes before app activation. Restore the
saved app and existing runtime files (or unlink only the link created above, or move
only the new `conf.d` file out of includes) if validation/reachability fails. Recheck
`sudo nginx -t && sudo systemctl reload nginx`, and undo only new/changed Cloudflare
records/rules using the recorded values. Do not revoke the certificate or touch MARS.

**Transfer gate.** Effective caps must accept 49,090,560 RAW bytes end-to-end;
`80m` = 83,886,080 bytes at both Nginx hops. If MOON VPS still uses `16m`,
fix it in this phase. Check actual Cloudflare zone maximum (plan default isn't
proof), request/response streaming without buffered private payload spooling,
the 60-second API lifetime and the proxy timeouts above. Cloudflare's origin
proxy write/read limits can be stricter; check current plan/docs
([413](https://developers.cloudflare.com/support/troubleshooting/http-status-codes/4xx-client-error/error-413/),
[connection limits](https://developers.cloudflare.com/fundamentals/reference/connection-limits/)).
About 0.82 MB/s is only the theoretical minimum for 60 seconds; require margin for
hashing, disk and client stalls and test both directions in Phase 9. Do not raise
app limits, introduce chunking, ignore 413/524, or bypass Cloudflare. Confirm
free disk/inodes on the actual browser media volume and backpressure headroom;
watch API memory and kernel/Docker OOM status in Phase 9.

## Phase 3 — Maintenance window

**Owner, browsers/Windows Agents, VPS and MOON.** Announce the window and
rollback cutoff. Finish, save intentionally, stop and close Workbench sessions
and guest VMs; cancel or finish registrations, local copy removals, clones,
restores, archive/version/snapshot transfers, repository checks, imports, saves
and GC. Confirm terminal states in the app/Agents; do not kill active workloads
to satisfy a deadline. Record baseline counts and selected known native
records locally, not passwords or contents. Disable competing admin/automation
operations and verify no other DB or filesystem writer. A deployment-service
restart does not cancel detached operations.

```bash
# MOON: supplemental read-only counters before stopping containers.
db_admin --database "$DB" -e '
  SELECT execution_state, COUNT(*) FROM vm_sessions WHERE ended_at IS NULL GROUP BY execution_state;
  SELECT direction, state, COUNT(*) FROM repository_transfers
    WHERE active_marker=1 GROUP BY direction, state;
  SELECT COUNT(*) AS pending_registrations FROM registration_operations WHERE active_marker=1;
  SELECT COUNT(*) AS pending_restores FROM restore_operations WHERE active_marker=1;'
```

Investigate each nonzero counter; a `ready` cached download may outlast a completed
operation. Confirm its clients are gone and capture its staging data rather than
manually deleting its record. Also inspect other native/Agent jobs in the UI.

```bash
# VPS: activate the tested Nginx file gate, no reload needed.
sudo install -m 0644 /dev/null /run/emucat-moon-maintenance
curl -sS -o /dev/null -w '%{http_code}\n' https://emucat.dfri.info/api/v1/ready
```

Require 503 through Cloudflare and on the VPS app vhost. Old WebSockets can
persist until web/API stop; wait for drain. Gate other approved network paths
and keep them restricted until Phase 9. On MOON, after confirming exact project,
one running `api`/`web` each and no lock holder:

```bash
sudo "$CTL" status --json
API=$(running_id api)
WEB=$(running_id web)
[[ "$API" =~ ^[0-9a-f]{12,64}$ && "$WEB" =~ ^[0-9a-f]{12,64}$ ]]
sudo docker stop -t 75 "$WEB" "$API"
test -z "$(running_id api)$(running_id web)"
```

Keep the container identities and metadata for recovery; do not bring them back
before migration or abort recovery. If the perimeter gate or quiesce fails,
stop the rollout. If aborting before any application changes, resume the retained
baseline with Phase 11, validate and remove only the maintenance marker you added.

## Phase 4 — Verified backup

**MOON, sudo-capable owner, `/opt/emucat`, writers stopped.** The baseline
`emucatctl backup` saves **SQL only**. Its dump uses single transaction, fresh
client option file, views/triggers/routines/events, compression check and completion
marker. Add the related host files while still quiesced. No active transfer journal
may depend on unrecorded NAS or Agent state. Keep NAS archive bytes in the existing
repository backup/retention process, not this set. Check free space/inodes for an
uncompressed comparison copy, new images/builds, recovery quarantine and an
off-host copy. Identify external `config` links, external keys or nested mounts at
preflight; capture their targets separately and securely or stop. Do not blindly
follow arbitrary symlinks. `/run` sockets and state locks are recreated, not durable.

```bash
df -h "$ROOT/backups" "$ROOT/data"
df -i "$ROOT/backups" "$ROOT/data"
sudo du -sh "$ROOT/config" "$ROOT/tooling" "$ROOT/data" "$ROOT/releases"
sudo docker image inspect "emucat-api:$BASE" "emucat-web:$BASE" --format '{{.Id}} {{.RepoTags}}'
RECOVERY=$(sudo mktemp -d "$ROOT/backups/moon-pre-${BASE:0:12}.XXXXXX")
sudo chmod 0700 "$RECOVERY"
printf 'Record the exact recovery set: %s\n' "$RECOVERY"
BACKUP_OUTPUT=$(sudo "$CTL" backup)
printf '%s\n' "$BACKUP_OUTPUT"
SQL=$(printf '%s\n' "$BACKUP_OUTPUT" | sed -n 's/^Backup written to //p')
[[ "$SQL" =~ ^/opt/emucat/backups/emucat-db-[0-9TZ]+-manual\.sql\.gz$ ]]
sudo test -s "$SQL"
sudo cp -a -- "$SQL" "$RECOVERY/database.sql.gz"
sudo tar --acls --xattrs --numeric-owner -czf "$RECOVERY/data.tar.gz" -C "$ROOT" data
sudo tar --acls --xattrs --numeric-owner -czf "$RECOVERY/config-tooling.tar.gz" -C "$ROOT" config tooling
sudo tar --numeric-owner -czf "$RECOVERY/installed-release.tar.gz" -C "$ROOT" \
  "releases/$BASE" releases/history.tsv state/current-release.json
sudo cp -a -- /etc/systemd/system/emucat-deployer.service "$RECOVERY/emucat-deployer.service"
db_admin --skip-column-names --database "$DB" \
  -e 'SELECT version, checksum FROM schema_migrations ORDER BY version;' |
  sudo tee "$RECOVERY/schema.tsv" >/dev/null
db_admin --skip-column-names -e 'SELECT VERSION();' | sudo tee "$RECOVERY/mariadb-version.txt" >/dev/null
db_admin --skip-column-names --database "$DB" \
  -e "SELECT DEFAULT_CHARACTER_SET_NAME, DEFAULT_COLLATION_NAME FROM information_schema.SCHEMATA WHERE SCHEMA_NAME=DATABASE();" |
  sudo tee "$RECOVERY/database-defaults.tsv" >/dev/null
sudo docker image save "emucat-api:$BASE" "emucat-web:$BASE" | gzip -c |
  sudo tee "$RECOVERY/images.tar.gz" >/dev/null
sudo bash -e -o pipefail -c '
  cd "$1"
  gzip -t -- *.gz
  gzip -dc database.sql.gz | tail -n 1 | grep -q "^-- Dump completed"
  for t in data config-tooling installed-release images; do tar -tzf "$t.tar.gz" >/dev/null; done
  sha256sum -- *.gz emucat-deployer.service schema.tsv mariadb-version.txt database-defaults.tsv > SHA256SUMS
  sha256sum -c SHA256SUMS
' bash "$RECOVERY"
```

If `history.tsv` or the systemd unit path differ, verify and record the actual
trusted paths before proceeding. Verify baseline image IDs match the running IDs
recorded in Phase 0. Save mirror ref/commit and VPS recovery path on the private
release record. If relying on re-fetch is unacceptable, save the baseline object
history as a separate verified Git bundle from `refs/remotes/origin/main` while
it still equals `$BASE`; do not bundle credentials or transplant the mirror to
production. Back up only actual configured repository/deploy credentials (the
config tar already includes regular files under `config`) and DB account/grant
recovery through the existing secrets/admin backup procedure. The application
SQL dump does **not** contain MariaDB server users/grants. No command here needs
to dump the MariaDB system database.

Copy the **exact set** to the owner's existing protected off-host backup storage.
Verify `SHA256SUMS` there. Rehearse restore in an isolated disposable Linux workspace
and MariaDB ≥11.4 with egress to production denied, using synthetic data by default.
Only use this live backup in a separately authorized private recovery rehearsal.
Create an empty schema using the recorded charset/collation, use the existing
disposable admin profile, then import as shown (set `DISPOSABLE_DB` to the fresh,
approved test schema and `SAFE_COPY` to the matched set there):

```bash
test "$DISPOSABLE_DB" = emucat_moon_restore_rehearsal
(cd "$SAFE_COPY" && sha256sum -c SHA256SUMS)
read -r CHARSET COLLATION < "$SAFE_COPY/database-defaults.tsv"
[[ "$CHARSET" =~ ^[A-Za-z0-9_]+$ && "$COLLATION" =~ ^[A-Za-z0-9_]+$ ]]
mariadb --defaults-extra-file="$DISPOSABLE_OPTIONS" \
  -e "CREATE DATABASE \`$DISPOSABLE_DB\` CHARACTER SET $CHARSET COLLATE $COLLATION;"
mkdir -m 0700 "$SAFE_COPY/restore-stage"
tar -xzf "$SAFE_COPY/data.tar.gz" -C "$SAFE_COPY/restore-stage"
gzip -dc "$SAFE_COPY/database.sql.gz" | mariadb --defaults-extra-file="$DISPOSABLE_OPTIONS" \
  --database "$DISPOSABLE_DB"
mariadb --defaults-extra-file="$DISPOSABLE_OPTIONS" --batch --skip-column-names \
  --database "$DISPOSABLE_DB" -e 'SELECT version, checksum FROM schema_migrations ORDER BY version;' |
  diff -u "$SAFE_COPY/schema.tsv" -
```

Validate gallery/notes byte reads and owner IDs from the staged data. Restore into a
fresh destination only, with no connection to MOON, MARS, the NAS or production
Agents. Record whether the rehearsal used synthetic vs separately authorized live
data and any restore timing/storage gap. Missing, corrupt or unreadable backups,
unfinished operations, inadequate free space or inability to recover are stops.

## Phase 5 — Release promotion

**Owner, Git workstation, clean EmuCat checkout.** Fetch explicit refs, compare
against Phase 1, and fast-forward only the approved commit; branch protection must
allow the owner-approved promotion. A remote update between verification and push
must be handled by normal non-force Git safeguards and by checking the final exact
remote SHA. Never make unrelated changes to satisfy a branch requirement.

```bash
BASE=4a3e81ca26007e26cf95299eee73949fc8ba8c2f
read -r -p 'Full candidate SHA approved and recorded in Phase 1: ' CAND
[[ "$CAND" =~ ^[0-9a-f]{40}$ ]]
test -z "$(git status --porcelain)"
git fetch origin main develop
test "$(git rev-parse refs/remotes/origin/main)" = "$BASE"
test "$(git rev-parse refs/remotes/origin/develop)" = "$CAND"
git merge-base --is-ancestor "$BASE" "$CAND"
git switch main
test "$(git rev-parse HEAD)" = "$BASE"
git merge --ff-only "$CAND"
test "$(git rev-parse HEAD)" = "$CAND"
git push origin HEAD:refs/heads/main
PUBLISHED=$(git ls-remote --exit-code origin refs/heads/main | cut -f1)
test "$PUBLISHED" = "$CAND"
printf 'Published main: %s\n' "$PUBLISHED"
```

If a later `develop` tip is strictly documentation-only, review its entire diff
and ancestry; with explicit owner approval keep deploying the pinned `$CAND`, not
that tip. If `main` diverged, inspect `git log --left-right --oneline
"$CAND...origin/main"` and `git merge-tree --write-tree origin/main "$CAND"`
on the workstation for evidence; do not merge on MOON. A real merge needs
separate approval and verification of the merge result SHA, full diff vs production
and vs candidate, conflicts and repeatability before changing `--expect`. If a
branch protection workflow mandates a merge commit, the same stop applies.
Never force-push or reset `main`. A Git promotion alone changes no MOON data;
if in doubt, stop the owner update and leave `main` history intact.

## Phase 6 — Install tooling and configure MOON

**MOON, owner with sudo, `/opt/emucat`.** The old command can fetch configured
`main` with the deliberate SSH identity and `known_hosts`. This is why promotion
precedes ordinary tooling acquisition. `check-update` fetches and writes remote
state; unlike `status`, it is not Phase 0. Both run as the deployment account
internally. Do not switch MOON to `develop`. If inspection of the candidate before
promotion is needed, use the Git workstation; if genuinely needed in the mirror,
use the explicitly verified SSH procedure below. The candidate validates the legacy
runtime port even during `install`. If its current/default `8081` equals the
confirmed app port, set only `EMUCAT_BROWSER_RUNTIME_PORT` to the approved free
runtime port in `deploy.env` using `sudo vim` **before** installing. The baseline
does not use that key. Record this deliberate exception to the env byte comparison.

```bash
read -r -p 'Full approved candidate SHA published to main in Phase 5: ' CAND
[[ "$CAND" =~ ^[0-9a-f]{40}$ ]]
sudo "$CTL" check-update --json
test "$(sudo -u emucat-deploy git -C "$MIRROR" rev-parse refs/remotes/origin/main)" = "$CAND"
sudo -u emucat-deploy git -C "$MIRROR" merge-base --is-ancestor "$BASE" "$CAND"
INSTALL_ROOT=$(sudo mktemp -d /var/tmp/emucat-moon-install.XXXXXX)
sudo -u emucat-deploy git -C "$MIRROR" archive --format=tar "$CAND" |
  sudo tar -xf - -C "$INSTALL_ROOT"
sudo bash "$INSTALL_ROOT/deploy/bin/emucatctl" install
sudo cmp -s -- "$INSTALL_ROOT/deploy/bin/emucatctl" "$CTL"
sudo systemctl is-active emucat-deployer.service
sudo "$CTL" check
sudo "$CTL" status --json
for cmd in 'reconfigure [api] [--yes]' import-browser-reference import-browser-library \
    import-browser-construction qualify-browser-construction export-browser-construction gc-browser-media; do
  sudo "$CTL" help | grep -F -- "$cmd" || break
done
```

Require branch `main`, recorded release `$BASE`, no running API (intentional
Phase 3), checked socket/DB/git, unchanged config contents and correct permissions.
`install` does not start the application, fetch guest data or run migrations;
it creates browser directories/cache, stages tooling and compiled service, and restarts
the unit. `check` must pass even while the application ingress is stopped; investigate
any failure. Compare protected env bytes to the backup inventory
without printing them: `sudo tar -xOzf "$RECOVERY/config-tooling.tar.gz" config/app.env
| sudo cmp -s - "$APP_ENV"`; repeat for `config/deploy.env`. Do not run
`reconfigure` just to verify the installed tool: it can restart the quiesced/API
baseline. If acquiring `develop` ahead of promotion is indispensable, in a closed
maintenance window with no other deployment commands, use the same `git_repo`
SSH pattern and lock as the baseline (no remote config changes, no key replacements):

```bash
KEY=$(env_value "$DEPLOY_ENV" EMUCAT_GIT_SSH_KEY)
[[ "$KEY" =~ ^/[A-Za-z0-9._/@+-]+$ && "$KEY" != *..* ]]
sudo -u emucat-deploy test -r "$KEY"
sudo -u emucat-deploy test -r "$ROOT/config/known_hosts"
sudo -u emucat-deploy git -C "$MIRROR" remote get-url origin |
  grep -qxF 'git@github.com:davidfriscia/emucat.git'
sudo -u emucat-deploy flock -n "$ROOT/state/deploy.lock" \
  env GIT_TERMINAL_PROMPT=0 \
  "GIT_SSH_COMMAND=ssh -i $KEY -o IdentitiesOnly=yes -o BatchMode=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile=$ROOT/config/known_hosts" \
  git -C "$MIRROR" fetch --no-tags origin refs/heads/develop
test "$(sudo -u emucat-deploy git -C "$MIRROR" rev-parse FETCH_HEAD)" = "$CAND"
```

The optional acquisition verifies objects, **not** authorization to deploy.
Never use a plain remote fetch as `emucat-deploy`, or disable host key checks.
Exit 75 from managed tooling means wait; nonzero SSH/lock/file errors are stops.

Edit only existing/new reviewed keys (`sudo vim "$APP_ENV" "$DEPLOY_ENV"`).
Values below are literal, with each key appearing at most once. `PUBLIC_ORIGIN`
must remain the production app origin for session/OPFS. Do not copy templates
or paste a MARS value. Defaults are from candidate code/tooling; "existing"
requires Phase 0 evidence where not known.

| Parameter / file                                                                                                                                            | Existing                                     | Required production value                                                                                                                            | Default / required?                                                              | Why and validation                                                                                                   |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `BROWSER_EMULATION_ENABLED` / app                                                                                                                           | Not in baseline code                         | `true`                                                                                                                                               | `false`; required for requested launch/ABI 3                                     | Verify effective `printenv`, auth and Creator.                                                                       |
| `BROWSER_SERVER_PERSISTENCE_ENABLED` / app                                                                                                                  | Not in baseline code                         | `false` initially; `true` after verified 0032 backup                                                                                                 | `false`; required for Server/Both acceptance                                     | Use Phase 9 `reconfigure api`; verify endpoint and live env.                                                         |
| `PUBLIC_ORIGIN` / app                                                                                                                                       | Expected `https://emucat.dfri.info`; verify  | `https://emucat.dfri.info`                                                                                                                           | Unset in parser; required here                                                   | Same-origin CSRF, HTTPS, immutable OPFS namespace.                                                                   |
| `COOKIE_SECURE` / app                                                                                                                                       | Verify                                       | Preserve secure `true`                                                                                                                               | `true` by default; required here                                                 | Require secure host-only session, not domain-wide on `.dfri.info`.                                                   |
| `BROWSER_RUNTIME_ORIGIN`, `BROWSER_CONSTRUCTION_RUNTIME_ORIGIN` / app                                                                                       | Not part of baseline                         | `https://emucat-runtime.dfri.info`, `https://emucat-runtime-abi3.dfri.info`                                                                          | Unset; both required here                                                        | Distinct HTTPS origins; Phase 2 and 7 tests.                                                                         |
| `BROWSER_RUNTIME_URL`, `BROWSER_RUNTIME_PROTOCOL`, `BROWSER_CONSTRUCTION_RUNTIME_URL`, `BROWSER_CONSTRUCTION_PIN_PATH`, `BROWSER_CONSTRUCTION_ARCHIVE_PATH` | Absent                                       | **Do not set in app.env**; managed release overlays supply exact URL, ABI 2 and ABI 3 file paths                                                     | URL/paths unset; standalone legacy protocol `1`, active pin supplies `2`         | Verify generated digests and overlays; do not leave a host override.                                                 |
| `EMUCAT_BROWSER_RUNTIME_PORT`, `EMUCAT_BROWSER_CONSTRUCTION_RUNTIME_PORT` / deploy                                                                          | Absent                                       | `8094`, `8093` if verified free and matching VPS                                                                                                     | `8081`, `8082`; required this topology                                           | Check `ss`, WG and all three distinct ports. Legacy default must differ from web even before runtime activation.     |
| `BROWSER_MEDIA_PATH`, `EMUCAT_BROWSER_MEDIA_DIR`                                                                                                            | Absent                                       | No manual setting: container `/data/browser-media`; derived MOON `/opt/emucat/data/browser-media`                                                    | API standalone `var/browser-media`; Compose derived/mount required               | `install` creates `0750`, effective UID/GID from `EMUCAT_APP_USER/GROUP`; verify private bind and hard-link support. |
| `EMUCAT_BIND_ADDRESS`, `EMUCAT_HTTP_PORT` / deploy                                                                                                          | Discover                                     | Preserve verified WireGuard-reachable app address/port                                                                                               | `127.0.0.1`, `8080`; required effective values                                   | All three overlays use that bind. Do not widen to LAN/WAN or expose API.                                             |
| `EMUCAT_TRUSTED_PROXIES` / deploy, `TRUST_PROXY` / API                                                                                                      | Discover                                     | Preserve verified edge trust; API Compose derives internal subnet                                                                                    | Empty deploy default; trust only real trusted hops                               | Validate web source IP behavior; never set broad trust or pass user-controlled XFF.                                  |
| `EMUCAT_API_MEMORY_LIMIT` / deploy                                                                                                                          | Discover                                     | Keep verified limit; observe usage, `1g` if unset                                                                                                    | `1g`; existing cap                                                               | API container memory limit; web `256m`, each runtime `64m`; verify Docker and OOM.                                   |
| `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD` / app                                                                                             | Discover privately                           | Preserve host DB and same schema/account with scoped privileges                                                                                      | Port `3306`; production connection mandatory                                     | API readiness; no password output; check DDL/dump privileges and MariaDB ≥11.4.                                      |
| `EMUCAT_HOST_DB_HOST`, `EMUCAT_DB_HOST_GATEWAY`, `EMUCAT_*_SUBNET` / deploy                                                                                 | Discover                                     | Preserve validated MariaDB client/host-gateway and existing edge/internal/database/repository subnets                                                | `127.0.0.1`, `host-gateway`; defaults `172.31.253/254/252/251.0/24` respectively | Verify routing, network separation, no collisions; `check` and readiness.                                            |
| `EMUCAT_GIT_URL`, `EMUCAT_GIT_SSH_KEY`, `config/known_hosts`; `config/repository-ssh/*`                                                                     | Discover privately                           | Preserve GitHub deployment SSH and separately configured NAS access, including secure credentials and pins                                           | SSH key optional to tool; required for existing MOON SSH; no NAS secret default  | `check-update`, `test -r` and owner native smoke; no key generation.                                                 |
| `EMUCAT_ENVIRONMENT`, `EMUCAT_BRANCH`, `EMUCAT_ROOT`, `EMUCAT_PROJECT`, deploy/app accounts                                                                 | `production`, `main` expected; verify others | `production`, `main`, `/opt/emucat`, same project and identities (`emucat-deploy`, normally `david:david`)                                           | Root/project/account defaults as shown; environment/branch required              | Status, mounts, socket and existing data ownership.                                                                  |
| `EMUCAT_PUBLIC_URL`, `EMUCAT_ADMIN_UPDATES_ENABLED`, `EMUCAT_SOCKET_*` / deploy                                                                             | Discover                                     | Preserve approved prod policy; `false` for unattended UI updates unless existing documented policy says otherwise; same approval and socket boundary | URL empty, updates `false`, `/run/emucat-deployer`, `emucat-socket`              | Service/CLI check; API never gets Docker access.                                                                     |
| `EMUCAT_VERIFY`, `EMUCAT_KEEP_RELEASES`, `EMUCAT_BACKUP_RETENTION_COUNT`, `EMUCAT_HEALTH_TIMEOUT_SECONDS`                                                   | Discover                                     | Verify `true`; preserve sufficient images/backups independently                                                                                      | `true`, `5` (min 2), `0` (keep), `180` sec                                       | Don't skip verify for time; protect manual set from rotation.                                                        |
| Other app settings                                                                                                                                          | Private owner inventory                      | Preserve unchanged (including existing setup, session, upload/transfer, logging and secret settings)                                                 | Baseline operational policy                                                      | Reselect only allowed keys; no bulk env replacement.                                                                 |

Check regular directories/ownership, no `config/browser-construction-runtime-pin.json`
override (including symlink), and no competing lock. If an override exists, stop and
verify its provenance; the candidate pin takes effect only with that override absent.
Do not replace it with another runtime. Keep Phase 3 gate active. Correct host path/
permissions deliberately; never recursively chown existing media. If install fails,
use the tooling-only recovery in Phase 11 before running any update.

```bash
sudo test ! -e "$ROOT/config/browser-construction-runtime-pin.json"
sudo test ! -L "$ROOT/config/browser-construction-runtime-pin.json"
DATA_USER=$(env_value "$DEPLOY_ENV" EMUCAT_APP_USER); DATA_USER=${DATA_USER:-david}
DATA_GROUP=$(env_value "$DEPLOY_ENV" EMUCAT_APP_GROUP); DATA_GROUP=${DATA_GROUP:-$DATA_USER}
sudo stat -c '%a %U:%G %n' "$ROOT/data/browser-media"
sudo -u "$DATA_USER" -g "$DATA_GROUP" bash -Eeuo pipefail -c '
  probe=$(mktemp -d "$1/.preflight.XXXXXX")
  trap '\''rm -f -- "$probe/original" "$probe/link"; rmdir -- "$probe"'\'' EXIT
  : >"$probe/original"
  ln -- "$probe/original" "$probe/link"
  test "$probe/original" -ef "$probe/link"
' bash "$ROOT/data/browser-media"
sudo ss -ltn 'sport = :8093 or sport = :8094'
```

Expect the configured owner/group, private `0750` directory, same-inode link and
no conflicting runtime listeners. This probe writes only its own temporary files.

## Phase 7 — Deploy application and verify private paths

**MOON, same sudo operator; VPS for TLS probes.** Keep general ingress gated.
The stopped baseline only needs a SQL backup inside `update`; do not mistake that
automatic dump for Phase 4. New runtime/pin verification and build precede DDL.

```bash
sudo "$CTL" check-update --json
test "$(sudo -u emucat-deploy git -C "$MIRROR" rev-parse refs/remotes/origin/main)" = "$CAND"
sudo "$CTL" update --expect "$CAND"
sudo "$CTL" status --json
sudo docker ps --filter "label=com.docker.compose.project=$PROJECT" \
  --format '{{.Label "com.docker.compose.service"}} {{.Image}} {{.Status}} {{.Ports}}'
curl -fsS --max-time 10 "$INGRESS/api/v1/ready"
API=$(running_id api)
sudo docker exec "$API" printenv EMUCAT_BUILD_COMMIT BROWSER_EMULATION_ENABLED BROWSER_SERVER_PERSISTENCE_ENABLED
db_admin --skip-column-names --database "$DB" \
  -e 'SELECT version FROM schema_migrations WHERE finished_at IS NOT NULL ORDER BY version;' |
  sudo diff -u "$ROOT/releases/$CAND/migrations.txt" -
test "$(db_admin --skip-column-names --database "$DB" \
  -e 'SELECT COUNT(*) FROM schema_migrations WHERE finished_at IS NULL;')" = 0
```

Require exactly 11 migrations applied, newest `0032_browser_server_media`, both
installed/running SHAs `$CAND`, four services healthy, API unpublished and flags
`true`/`false` in order. Reuse Phase 0 checksum comparison at `$CAND` for all
32 rows. If `update` refused after a migration started, keep public ingress
closed and classify the failure using Phase 11; no second update on an
uncertain/partly applied schema.

From MOON, verify local artifact SHA/cache and from VPS check exact Host headers
via WireGuard. On VPS use the actual Nginx local listen address for the deliberate
**read-only** TLS probe (this does not reroute any production user or transfer);
if `127.0.0.1` isn't a listen address, use the one verified in Phase 0.

```bash
# MOON
L=39b1be28e305199178adb2235ac1fb57685e37687153ebddc53d31ffc895c535
C=f31da9d0b3590088cca104ab41b07178b9064c8f8ab4cf71ea56944ba301e7ad
for pair in "browser-runtime $L" "browser-construction-runtime $C"; do
  read -r svc digest <<<"$pair"
  test "$(sudo cat "$ROOT/releases/$CAND/$svc.digest")" = "$digest"
  sudo -u emucat-deploy node "$ROOT/tooling/bin/browser-runtime.mjs" verify \
    "$ROOT/releases/$CAND/$svc-pin.json" "$ROOT/state/browser-runtimes"
done
curl -fsSI "$INGRESS/"
# VPS (set L and C to the same pinned digests in this shell)
L=39b1be28e305199178adb2235ac1fb57685e37687153ebddc53d31ffc895c535
C=f31da9d0b3590088cca104ab41b07178b9064c8f8ab4cf71ea56944ba301e7ad
curl -fsSI -H 'Host: emucat-runtime.dfri.info' "http://10.0.0.3:8094/$L/runtime.html"
curl -fsSI -H 'Host: emucat-runtime-abi3.dfri.info' "http://10.0.0.3:8093/$C/runtime.html"
(
  set -Eeuo pipefail
  for pair in "emucat-runtime.dfri.info $L $C" "emucat-runtime-abi3.dfri.info $C $L"; do
    read -r host digest wrong_digest <<<"$pair"
    curl -fsSI --resolve "$host:443:127.0.0.1" "https://$host/$digest/runtime.html"
    curl -fsSI "https://$host/$digest/runtime.html"
    for path in "/$wrong_digest/runtime.html" '/api/v1/ready' '/data/browser-media/anything'; do
      code=$(curl -sS -o /dev/null -w '%{http_code}' "https://$host$path")
      printf '%s %s %s\n' "$host" "$path" "$code"
      test "$code" = 404
    done
  done
)
```

Require `200` for correct digest; `404` for wrong digest (cross-check legacy
digest on ABI 3 and vice versa), sensitive/unlisted paths and app API. The runtime
response must have `frame-ancestors https://emucat.dfri.info`, `default-src 'none'`,
immutable caching for successful digest content, no `Set-Cookie`/private asset,
and no header preventing authorized framing. The app shell must allow just the
intended runtime origins in `frame-src` under the generated policy. If edge alters
behavior, keep rollout closed; fix external settings, not the pin/ABI.

## Phase 8 — Provision browser catalog

**MOON owner, private staging directory, with Windows offline reconciliation
if needed.** Keep user writes blocked. Use approved source packages and SHA/size
manifest from the [assessment](README.md#catalog-qualification-and-provenance).
Transport only those private files to owner-only staging over the established
host-key-checked SSH route. `umask 077; STAGE=$(mktemp -d "$HOME/emucat-moon-packages.XXXXXX")`
on MOON; record that path. Do not copy MARS SQL, test account, test VM, personal
floppy, OPFS, runtime/cache or bare `export-browser-construction` as an import.
Acquire the owner-approved software assets, metadata/order and exact bootable
scopes before promotion; the bin files are not in the app or PCjs runtime.

```bash
cd "$STAGE"
printf '%s  %s\n' \
  84d5a66f55d34b58f03eeff946f68d636610b0d7740b7ee2db8220b17cbee080 \
  b3-pcjs-hardware-7461b71-complete.json | sha256sum -c -
sudo "$CTL" import-browser-library \
  --expect 84d5a66f55d34b58f03eeff946f68d636610b0d7740b7ee2db8220b17cbee080 \
  < b3-pcjs-hardware-7461b71-complete.json
sudo "$CTL" export-browser-construction > moon-before-construction.json
node -e 'const s=require(process.argv[1]); console.log(s.snapshotSha256)' "$STAGE/moon-before-construction.json"
```

Require `imported` or exact `already_imported`; expected baseline inventory is
130 observed tuples/81 profiles and original digest-checked firmware. The command
takes a 0032 paired checkpoint. Compare the target census with the accepted
proposal input; on any difference privately transfer only the metadata snapshot
to Windows. Use the same approved pinned PCjs sources, ABI 3 capability profile,
original B3 package and existing definitions. Resolve ambiguities by exact
evidence, not recency; exclude any that are out of scope. Require profile SHA
`d93512f30266fdce4af71865965d63ad5b8f09251d9d79be9e8e26915575bbed`.
When replaying the exact documented MARS bytes, first require matching snapshot
`5659d7bd49998a4db429cd00f9f752925dfadd475a5cedf17696fe99b69f34fa`
and file SHA `d167366b2b8955ff26527e77bf420668acf7b72721af5afb6d4a8995682c9d55`;
canonical `--expect` then is
`b7b6032011415ab592b0ef7ec8cd1c5ee7e229fce6060a7e6cb207dab87c756b`.
For a data-derived new proposal, use the digest from its offline verifier and
review, not from an unreviewed dry run.

If reconciliation is necessary, run this **only on the Windows owner workspace**,
at the exact candidate checkout with Node 22/pnpm and existing build
dependencies. Set `$Pcjs` to the trusted fork object database from the audited
inventory, `$Historical` to the original B3 v1 file checked above, `$Snapshot` to
the exact privately transferred MOON snapshot, and `$Offline` to a new private
output directory outside both repos. Verify the snapshot transfer checksum
against its source. The original compiler input is the candidate's tracked
inventory report; do not point at an arbitrary PCjs working tree version.

```powershell
$Inventory = Join-Path $Offline 'moon-definitions.json'
$Proposal = Join-Path $Offline 'moon-construction-proposal.json'
$Profile = Join-Path $Offline 'abi3-profile.json'
$Cache = Join-Path $Offline 'runtime-cache'
$ArchiveSha = 'f31da9d0b3590088cca104ab41b07178b9064c8f8ab4cf71ea56944ba301e7ad'
$ProfileSha = 'd93512f30266fdce4af71865965d63ad5b8f09251d9d79be9e8e26915575bbed'
New-Item -ItemType Directory -Path $Cache
node deploy/bin/browser-runtime.mjs acquire deploy/browser-construction-runtime-pin.json $Cache
if ($LASTEXITCODE) { throw 'Cannot acquire the approved ABI 3 artifact' }
$Manifest = Join-Path $Cache "$ArchiveSha\static\manifest.json"
node -e 'const fs=require("node:fs"); const m=JSON.parse(fs.readFileSync(process.argv[1],"utf8")); fs.writeFileSync(process.argv[2],JSON.stringify(m.constructionProfile),{flag:"wx"})' $Manifest $Profile
if ($LASTEXITCODE) { throw 'Cannot extract the pinned capability profile' }
corepack.cmd pnpm build:contracts
corepack.cmd pnpm --filter @emucat/api pcx86:construction prepare-package $Pcjs (Resolve-Path docs\browser-emulation\b4-r1\inventory-results.json).Path $Inventory
corepack.cmd pnpm --filter @emucat/api pcx86:construction reconcile-inventory $Pcjs $Inventory $Historical $Snapshot $Profile $ProfileSha $Proposal
corepack.cmd pnpm --filter @emucat/api pcx86:construction verify-package $Proposal
Get-FileHash -Algorithm SHA256 -LiteralPath $Proposal
```

Run one command at a time; stop on any nonzero exit. Verify, review and stage
the new proposal privately. See [exact reconciliation](../b4-r1/b5/inventory-reconciliation.md)
for the known excluded ambiguous memberships, not to assume this live census
is identical to the previous one.

```bash
API=$(running_id api)
test "$(sudo docker exec "$API" printenv EMUCAT_BUILD_COMMIT)" = "$CAND"
sudo docker exec -i "$API" sh -eu -c '
  f=$(mktemp)
  trap "rm -f -- \"$f\"" EXIT
  cat >"$f"
  node dist/browser-construction/cli.js audit-inventory-firmware "$f" /data/browser-media
' < moon-before-construction.json > moon-firmware-audit.json
read -r -p 'Verified private construction proposal path: ' CONSTRUCTION
read -r -p 'Approved canonical construction digest: ' CONSTRUCTION_SHA
[[ "$CONSTRUCTION_SHA" =~ ^[a-f0-9]{64}$ ]] && test -r "$CONSTRUCTION"
# After reviewing every selected membership, disk and firmware-use status:
sudo "$CTL" import-browser-construction --expect "$CONSTRUCTION_SHA" < "$CONSTRUCTION"
sudo "$CTL" export-browser-construction > moon-after-construction.json
```

Require verified selected original and decoded firmware bytes, exact import
counts/attachment digests vs reviewed manifest, and no change to other tuples.
Historical result was 88 definitions/85 attachments, not an authorization to force
those numbers on a differing MOON census. If `--expect`, digest, firmware or scope
fails, stop; re-audit rather than mapping/overwriting firmware. The CLI export is a
bounded consistent inventory, not importable or a recovery dump.

Use existing approved passing evidence, not new qualification campaigns. If the
same target scopes, firmware, profile, exact archive and expected previous reviews
match, reuse the exact approval package (historical file SHA
`f58618a18181744b65a1fb509e402078b47beaf232e1550cd3f1f72861a2db13`).
Otherwise use [prepare-qualification](../b4-r1/b5/qualification-batch.md) with the
verified MOON proposal and original passing records/screenshots. On the Windows
checkout used for the proposal, set `$PassingRecords` to the explicit list of
original passing record paths (not a glob), `$Proposal` to the verified target
proposal and `$ReviewPackage` to a fresh private output file:

```powershell
corepack.cmd pnpm --filter @emucat/api pcx86:construction prepare-qualification $Proposal $ReviewPackage @PassingRecords
if ($LASTEXITCODE) { throw 'The selected qualification evidence was refused' }
Get-FileHash -Algorithm SHA256 -LiteralPath $ReviewPackage
```

For the existing explicitly reviewed bootstrap scopes, append
`--reviewed-bootstrap $ReviewedBootstrap` and include the exact original records
the manifest names. Keep the audit evidence private. Don't conflate
technical eligibility, Experimental or Validated, or revision publication. Verify
the selected COMPAQ `940/6/17/512` scope includes the approved exact primary disk,
not an apparently similar configuration: profile `profile-27f08fa4880680c89bbc`,
revision `1`, tuple `config-9079d37a7a78cdae6827`, definition
`b9dab88ea3768d788dbac6feaa95b29f1610291742b0fc7e8fdcab99cdb46b2f`. Use CLI
for publication without exposing operator creds; run it in one interactive Bash
session:

```bash
umask 077
sudo -v
read -r -p 'Existing EmuCat administrator username: ' ADMIN_USER
read -r -p 'Verified private qualification JSON path: ' QUALIFICATION
test -r "$QUALIFICATION"
qualification_input() {
  local password
  IFS= read -r -s -p 'EmuCat administrator password: ' password </dev/tty || return 1
  printf '\n' >/dev/tty
  printf '%s\n' "$password"
  unset password
  cat -- "$QUALIFICATION"
}
qualification_input | sudo -n "$CTL" qualify-browser-construction dry-run "$ADMIN_USER" \
  > moon-qualification-dry-run.json
jq '{packageSha256,revisionImpactSha256,verified,canPublish,conflicts,entries,revisions}' \
  moon-qualification-dry-run.json
```

If `verified:true`, no mutation. If blocked/changed, stop and review. Check revision
impact including unreviewed siblings and exact dispositions. After explicit
approval, use the two digests from the reviewed report:

```bash
read -r -p 'Approved qualification package digest: ' APPROVE
read -r -p 'Approved revision impact digest: ' IMPACT
[[ "$APPROVE" =~ ^[a-f0-9]{64}$ && "$IMPACT" =~ ^[a-f0-9]{64}$ ]]
qualification_input | sudo -n "$CTL" qualify-browser-construction publish "$ADMIN_USER" \
  --approve "$APPROVE" --impact "$IMPACT" > moon-qualification-published.json
jq -e '.verified == true and .canPublish == false' moon-qualification-published.json
```

Do not blindly retry an interrupted/uncertain publication; exact same package fresh
dry run, review remaining operations, require verified. `import-browser-reference`
is **not run**: it refuses `production/main` by design and the B1 fixture is banned.
Use ABI 2 Creator instead. Software import uses the authenticated UI, so do
this final provisioning substep at the start of Phase 9 under operator-only
HTTPS access. Open **Admin → Software Library**
(`https://emucat.dfri.info/admin/browser-software`), import the privately supplied
exact images in batches (≤8 files, ≤2 MiB per decoded floppy, ≤8 MiB decoded total; accepted RAW
or supported PCjs JSON), create the title/release/distribution/media set, order
and publish only the reviewed records, then verify bytes and attachment as
read-only library media in an authorized Workbench. No bulk copy, network fetch,
semiautomatic test catalog transfer or license attestation. The files stay in
private browser media; entries/relationships stay in MariaDB.

## Phase 9 — Production smoke tests

**MOON operator, VPS/Cloudflare owner, and Windows owner test browser/Agents.**
Keep ordinary users out until tests finish. If the window needs public HTTPS
operator-only access, first apply the existing approved Cloudflare access
controls (or a temporary host-scoped WAF block for requests whose `ip.src` is
not in the verified owner/Agent egress IP allowlist). Verify IPs including IPv6
and prove allowed/denied from separate clients; keep direct origin locked to its
existing approved sources. Do not allow by spoofable HTTP header, bypass Cloudflare
or send prod credentials to runtime origins. Preserve and record the new rule
identifier for removal; if this cannot be done safely, stop rather than open
write access during acceptance. In the operator window, restore only the necessary
app route by removing the marker on VPS after the edge gate is verified:

```bash
sudo rm -- /run/emucat-moon-maintenance
curl -fsS https://emucat.dfri.info/api/v1/ready
curl -fsSI https://emucat.dfri.info/
```

Import and publish selected software as in Phase 8. Close/stop any Workbench and
other operations before taking a **paired** pre-Server checkpoint on MOON:

```bash
sudo "$CTL" backup
# Set PAIRED to the exact printed SQL path with .sql.gz removed.
read -r -p 'Exact paired base path under /opt/emucat/backups: ' PAIRED
[[ "$PAIRED" =~ ^/opt/emucat/backups/emucat-db-[A-Za-z0-9-]+$ ]]
sudo gzip -t "$PAIRED.sql.gz" "$PAIRED.browser-media.tar.gz" "$PAIRED.app-media.tar.gz"
sudo test -s "$PAIRED.browser-media.ndjson"
sudo bash -ec 'cd -- "$(dirname "$1")"; sha256sum -c -- "$(basename "$1").sha256"' bash "$PAIRED"
sudo vim "$APP_ENV"  # Replace only BROWSER_SERVER_PERSISTENCE_ENABLED=false with true.
sudo "$CTL" reconfigure api
sudo "$CTL" status --json
API=$(running_id api)
test "$(sudo docker exec "$API" printenv BROWSER_SERVER_PERSISTENCE_ENABLED)" = true
curl -fsS https://emucat.dfri.info/api/v1/ready
```

Fresh Workbench only, require unchanged SHA/schema/overlays, no changes to
existing storage. If reload fails, restore known flag `false` and retry reload once
after diagnosing; any partial startup stays gated. `docker restart` does not apply
`app.env`. Do not change the origin via `reconfigure` or clear any site's OPFS.

Run the [production acceptance checklist](production-acceptance-checklist.md).
For the public 49,090,560-byte path, use the approved COMPAQ exact tuple and a
disposable owner-private VM. Capture save duration, RAW request length, response
status, GET payload length/digest indication and cold-boot marker, not cookies
or private traffic exports. Inspect DevTools and scoped VPS/API access/error
logs; validate both PUT and GET under real edge policy, deliberately interrupt a
new transfer from the disposable VM, reconcile receipt/revision with the client
and confirm the last acknowledged good master is readable. An interrupted reply
doesn't prove the PUT did not commit. Test instability by aborting early before
complete body, then test retry independently; no fault injection on other users.
Require both paths inside the applicable deadlines with headroom, no 413/502/504/524,
unexpected 507, OOM or private caching. Use `sudo docker stats --no-stream "$API"`,
`sudo docker inspect --format '{{.State.OOMKilled}} {{.RestartCount}}' "$API"`, and
`df -h`/`df -i` on real mounts. Do not increase limits or add bypasses ad hoc.
Reapply VPS gate immediately if any native/data/privacy/capacity acceptance fails.

## Phase 10 — Final acceptance

**Product Owner, MOON/VPS/Cloudflare.** Sign the checklist and record UTC timestamp,
actual candidate and running image revisions, 32 migration checksums/completion,
selected production qualification digests/scopes, pins, four-service health,
successful 46.82 MiB upload/download, writer policy, and exact recovery set and
backup location. Take a fresh 0032 paired checkpoint after closing acceptance
sessions; verify checksums and keep it separately from the baseline set. Remove
only temporary gates added for the release (if the marker was reinstated, remove
it last after recovery is no longer needed; remove just the recorded temporary
Cloudflare owner-only rule). Check normal public ready, login, Agent reconnect and
both runtime origins from normal authorized clients. Monitor errors/space and
announce end of maintenance. Do not claim accepted if a required check is unknown.

## Phase 11 — Recovery and rollback

**Owner, VPS and MOON.** Re-enable the VPS marker from Phase 3, keep other peers
out, stop all workloads and inspect `sudo "$CTL" status --json`, project
containers, protected update result and `schema_migrations`. Wait for the
deployment lock/detached operation to finish; don't re-run a command blindly.
Preserve fault evidence and the latest data before writing anything.

| Failure point                                     | Recovery                                                                                                                                                                                                                                              |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Edge only, before update                          | Restore the VPS vhost(s) and previous Cloudflare records/policies from Phase 2. Verify `nginx -t`, reload, normal baseline readiness. If maintenance stopped containers, start the retained baseline below.                                           |
| Tooling/config only                               | Keep old SHA and schema. If nothing changed in application state, restore known config and old root tooling/service **only** once compatible with schema/current release. Verify socket/status. No DB restore needed.                                 |
| Build/config/pin failure, before DDL              | If schema/checksums still match Phase 4, no DB restore. Restore stopped baseline or fix forward before reattempting the same approved SHA. Never swap pins.                                                                                           |
| Any migration started/failed or schema advanced   | Do not start baseline with the newer/partial DB. Use the matched pre-deployment SQL + data + prior config/images below, or owner-approved fix-forward on the newer schema. `rollback-app` alone refuses later migrations, and DDL cannot be reversed. |
| Config reload on healthy 0032                     | Restore the last approved app settings, `reconfigure api`, verify exact SHA and health. This disables writes if the flag is turned off but does not erase current masters. Keep compatible tooling.                                                   |
| Catalog import or qualification uncertain on 0032 | Preserve matching 0032 SQL/media and use census/dry-run to confirm or safely resume exact command. Restore a paired same-release checkpoint only if necessary; no SQL-only rewind of linked browser files.                                            |

**First capture a separate failure set** if DDL or post-upgrade writes occurred.
If healthy on 0032, take a paired backup before stopping; otherwise take a
protected operator SQL/data snapshot of the failed state while quiesced, including
all actual browser media. Not the same as a verified baseline. Verify the Phase 4
set, never reuse files from different timestamps. Native NAS changes after the
cutoff remain physically on NAS; reintroduce references only by supported workflows
after manual reconciliation. A restore loses SQL/file state created or changed
after its checkpoint (users/sessions, metadata, files, browser VMs, qualifications,
Server masters). OPFS remains in client profiles but post-upgrade identities may
not be discoverable on restored baseline; preserve profiles and explicitly exported
copies. Do not automatically upload or replay post-cutoff bytes.

**Destructive restore, authorized separately, only from Phase 4**. Reconfirm host,
database name, default charset/collation, exact recovery path and no running app
container or other writer. Set `RECOVERY` to the recorded timestamped set if
reconnecting. Use the verified MOON socket admin credential; only the EmuCat DB,
not users/grants or other schema. Check nesting/mounts (`findmnt -R` and
`mountpoint`); if `data` or its children are independent mounts, do not rename
them. Stage archives and restore them to their verified original mount roots
under the explicit mount-specific recovery plan instead. No wildcard deletion.

```bash
(
  set -Eeuo pipefail
  test "$(hostname -s | tr '[:lower:]' '[:upper:]')" = MOON
  test "$ROOT" = /opt/emucat
  [[ "$DB" =~ ^[A-Za-z0-9_-]+$ && "$RECOVERY" =~ ^/opt/emucat/backups/moon-pre-4a3e81ca2600\.[A-Za-z0-9]+$ ]]
  test "$DB" = "$(env_value "$APP_ENV" DB_NAME)"
  test "$PROJECT" = "$(p=$(env_value "$DEPLOY_ENV" EMUCAT_PROJECT); printf '%s' "${p:-emucat}")"
  sudo bash -ec 'cd -- "$1"; sha256sum -c SHA256SUMS' bash "$RECOVERY"
  MOUNTS=$(findmnt -rn -o TARGET)
  if grep -Eq '^/opt/emucat/data(/|$)' <<<"$MOUNTS"; then
    echo 'Separate data mount detected; stop and follow its recovery plan.' >&2
    exit 1
  fi
  sudo test -d "$ROOT/data"
  sudo test ! -L "$ROOT/data"
  sudo docker ps --filter "label=com.docker.compose.project=$PROJECT" \
    --format '{{.ID}} {{.Label "com.docker.compose.service"}} {{.Image}}'
  # The operator must have already stopped every listed project container.
  RUNNING=$(sudo docker ps -q --filter "label=com.docker.compose.project=$PROJECT")
  test -z "$RUNNING"
  read -r CHARSET COLLATION < <(sudo cat "$RECOVERY/database-defaults.tsv")
  [[ "$CHARSET" =~ ^[a-zA-Z0-9_]+$ && "$COLLATION" =~ ^[a-zA-Z0-9_]+$ ]]
  FAILED_DATA="$ROOT/data.failed.$(date -u +%Y%m%dT%H%M%SZ)"
  sudo test ! -e "$FAILED_DATA"
  read -r -p 'Type the verified DB name to authorize replacing its contents: ' CONFIRM_DB
  test "$CONFIRM_DB" = "$DB"
  db_admin -e "DROP DATABASE \`$DB\`; CREATE DATABASE \`$DB\` CHARACTER SET $CHARSET COLLATE $COLLATION;"
  sudo gzip -dc "$RECOVERY/database.sql.gz" | db_admin --database "$DB"
  db_admin --skip-column-names --database "$DB" \
    -e 'SELECT version, checksum FROM schema_migrations WHERE finished_at IS NOT NULL ORDER BY version;' |
    sudo diff -u "$RECOVERY/schema.tsv" -
  sudo mv -T -- "$ROOT/data" "$FAILED_DATA"
  sudo tar --acls --xattrs --numeric-owner -xzf "$RECOVERY/data.tar.gz" -C "$ROOT"
  sudo tar --acls --xattrs --numeric-owner -xzf "$RECOVERY/config-tooling.tar.gz" \
    -C "$ROOT" config/app.env config/deploy.env
  sudo gzip -dc "$RECOVERY/images.tar.gz" | sudo docker image load
)
```

Run the restore block only after passing its interlocks; do not paste it past a
failed comparison. Preserve or separately restore remaining backed-up credentials
if changed, validating current ownership and legitimate credential rotations.
Keep the **new** tool during the baseline application restart; do not overwrite
release history or `current-release.json` to fake rollback. Inspect images and
saved baseline Compose definition, and verify `$ROOT/data/browser-media` exists
with the candidate tool's expected UID/GID (restoring pre-browser data may remove
it). If absent, re-run Phase 6 trusted candidate `install` against restored config
to create the expected empty directory without touching app data; or have the
owner create the empty directory with the verified configured owner and `0750`.

If you stopped only the verified baseline containers in Phase 3 and neither
tooling, schema, files nor containers changed, use
`sudo docker start "$API" "$WEB"` with the captured baseline IDs. Verify baseline
readiness and stop this recovery path there. Otherwise, after the checks above:

```bash
sudo "$CTL" status --json
# If candidate recorded (or another compatible managed release is recorded):
sudo "$CTL" rollback-app --to "$BASE"
# Instead, ONLY if BASE is already recorded and old services need reconciling:
sudo "$CTL" reconfigure
sudo "$CTL" status --json
curl -fsS "$INGRESS/api/v1/ready"
```

Use exactly one restart branch above. On the BASE-already-recorded path,
`reconfigure` deliberately doesn't remove orphans. Leave failed runtime containers
stopped; if needed remove only the confirmed stopped candidate overlay containers
by exact ID after preserving evidence. When `rollback-app` is applicable it changes
containers and deployment record, not DB or config. If old tooling alone needs
restoring, **after** baseline is healthy and the deployment lock clear:

```bash
OLD_TOOL_STAGING=$(sudo mktemp -d /var/tmp/emucat-moon-old-tooling.XXXXXX)
sudo tar --acls --xattrs --numeric-owner -xzf "$RECOVERY/config-tooling.tar.gz" \
  -C "$OLD_TOOL_STAGING" tooling
sudo test -x "$OLD_TOOL_STAGING/tooling/bin/emucatctl"
sudo systemctl stop emucat-deployer.service
TOOL_QUARANTINE="$ROOT/tooling.failed.$(date -u +%Y%m%dT%H%M%SZ)"
sudo test ! -e "$TOOL_QUARANTINE"
sudo mv -T -- "$ROOT/tooling" "$TOOL_QUARANTINE"
sudo cp -a -- "$OLD_TOOL_STAGING/tooling" "$ROOT/tooling"
sudo cp -a -- "$RECOVERY/emucat-deployer.service" /etc/systemd/system/emucat-deployer.service
sudo systemctl daemon-reload
sudo systemctl start emucat-deployer.service
sudo "$CTL" check
sudo "$CTL" status --json
```

No old-tool backup/maintenance on live `0032`. If old service never lost
compatibility, reinstall trusted current tooling rather than copying unverified
binaries. Confirm baseline login, catalog, native Agents, archive references,
gallery and notes, DB `0021` and no active browser runtime ingress before lifting
maintenance. Revert external changes as appropriate and announce recovery.
**Important:** after rollback `main` can still point at the candidate. Keep the
browser Admin Update policy closed and do not invoke `update` again without a new
owner decision. Retain the named quarantines/private checkpoint until the release
owner closes incident recovery; clean up only the specific audited staging paths.
