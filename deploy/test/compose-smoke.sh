#!/usr/bin/env bash
# Builds the production images and runs them with deploy/compose.yaml against a disposable MariaDB that
# stands in for the host's own server (it is NOT part of the Compose project). Then checks routing,
# caching, health, the container security settings and that media survives replacing the containers.
#
#   bash deploy/test/compose-smoke.sh            (pnpm test:compose)
#
# Everything it creates is named emucat-smoke-<random> and removed at the end. It never touches another
# container, image tag, volume or database.
set -Eeuo pipefail
export MSYS_NO_PATHCONV=1

if ! docker compose version >/dev/null 2>&1; then
  echo 'Docker Compose v2 is required for the Compose smoke test.' >&2
  exit 1
fi

# Windows paths for the Docker and Git CLIs when run from Git Bash; unchanged elsewhere.
host_path() { if command -v cygpath >/dev/null; then cygpath -m "$1"; else printf '%s' "$1"; fi; }
repo=$(host_path "$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)")
id=$(head -c 4 /dev/urandom | od -An -tx1 | tr -d ' \n')
project=emucat-smoke-$id
release=$(printf '%s' "$project" | git hash-object --stdin)
db_container=$project-db
work=$(mktemp -d)
pass=0
fail=0
check() {
  local label=$1
  shift
  if "$@"; then
    printf '  ok    %s\n' "$label"
    pass=$((pass + 1))
  else
    printf '  FAIL  %s\n' "$label"
    fail=$((fail + 1))
  fi
}

cleanup() {
  set +e
  [[ -n ${COMPOSE_READY:-} ]] && compose down --timeout 5 >/dev/null 2>&1
  # -v: the MariaDB image declares /var/lib/mysql a volume, which would otherwise outlive the container.
  docker rm -f -v "$db_container" >/dev/null 2>&1
  docker image rm "emucat-api:$release" "emucat-web:$release" >/dev/null 2>&1
  rm -rf "$work"
}
trap cleanup EXIT

commit=$(git -C "$repo" rev-parse HEAD)
built=$(date -u +%Y-%m-%dT%H:%M:%SZ)
# The build context as a server gets it: emucatctl extracts each release as the deployment account under
# umask 027 (files 0640, directories 0750). The working tree (tracked and new files) is extracted that
# way in a Linux container by a non-root user, and the result goes to docker build as a tar stream, which
# keeps those modes. A checkout on Windows would otherwise show Docker permissive modes.
echo "Exporting the build context as emucatctl does (non-root, umask 027)"
context=$work/context.tar
(cd "$repo" && git ls-files -z --cached --others --exclude-standard |
  while IFS= read -r -d '' file; do [[ -e $file ]] && printf '%s\0' "$file"; done |
  tar --null --files-from=- -cf -) |
  docker run --rm -i --user 4242:4242 --entrypoint sh node:22.22.3-bookworm-slim -c \
    'umask 027 && mkdir /tmp/c && tar -x -C /tmp/c && tar -c -C /tmp/c .' >"$context"
migration_mode=$(tar -tvf "$context" ./apps/api/migrations/0001_initial_schema.sql | cut -c1-10)
echo "Building images for $commit"
for component in api web; do
  docker build --quiet --file "deploy/docker/$component.Dockerfile" --target runtime \
    --tag "emucat-$component:$release" --build-arg "EMUCAT_COMMIT=$release" \
    --build-arg "EMUCAT_BUILD_TIME=$built" - <"$context" >/dev/null
done

echo "Starting a disposable MariaDB (outside Compose, as on a real host)"
root_password=$(head -c 18 /dev/urandom | od -An -tx1 | tr -d ' \n')
app_password=$(head -c 18 /dev/urandom | od -An -tx1 | tr -d ' \n')
db_port=$((20000 + RANDOM % 20000))
docker run --detach --name "$db_container" --env "MARIADB_ROOT_PASSWORD=$root_password" \
  --publish "${SMOKE_DB_BIND:-127.0.0.1}:$db_port:3306" mariadb:11.8 >/dev/null
until docker exec "$db_container" healthcheck.sh --connect --innodb_initialized >/dev/null 2>&1; do sleep 1; done
sed "s/CHANGE_ME/$app_password/" "$repo/deploy/sql/bootstrap.sql" |
  docker exec -i "$db_container" mariadb -uroot "-p$root_password"

# The installed layout, in miniature: EMUCAT_ROOT/config, EMUCAT_ROOT/data/media, EMUCAT_ROOT/data/notes,
# EMUCAT_ROOT/data/transfers and EMUCAT_ROOT/config/repository-ssh (empty: no server repository key).
root=$work/opt/emucat
mkdir -p "$root/config" "$root/config/repository-ssh" "$root/data/media" "$root/data/notes" "$root/data/browser-media" \
  "$root/data/transfers" "$root/software-library" "$root/firmware-inbox" "$work/socket"
printf 'emucat-software-library-v1\n' >"$root/software-library/.emucat-software-library"
printf 'smoke-test-deployer-token-0123456789abcdef\n' >"$root/config/deployer.token"
setup_token=smoke-setup-token-$(head -c 16 /dev/urandom | od -An -tx1 | tr -d ' \n')
public_origin=https://emucat-smoke.example.test
cat >"$root/config/app.env" <<EOF
DB_HOST=host.docker.internal
DB_PORT=$db_port
DB_NAME=emucat-db
DB_USER=emucat-usr
DB_PASSWORD=$app_password
COOKIE_SECURE=false
SETUP_TOKEN=$setup_token
LOG_LEVEL=warn
PUBLIC_ORIGIN=$public_origin
BROWSER_EMULATION_ENABLED=true
BROWSER_RUNTIME_URL=https://runtime-smoke.example.test/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/runtime.html
BROWSER_SERVER_PERSISTENCE_ENABLED=false
EOF

http_port=$((40000 + RANDOM % 10000))
export EMUCAT_PROJECT=$project EMUCAT_RELEASE=$release EMUCAT_ENVIRONMENT=test
export EMUCAT_APP_ENV_FILE EMUCAT_MEDIA_DIR EMUCAT_NOTES_DIR EMUCAT_BROWSER_MEDIA_DIR EMUCAT_SOCKET_DIR EMUCAT_DEPLOYER_TOKEN_FILE \
  EMUCAT_TRANSFERS_DIR EMUCAT_REPOSITORY_SSH_DIR EMUCAT_SOFTWARE_LIBRARY_DIR EMUCAT_FIRMWARE_STAGING_DIR
EMUCAT_TRANSFERS_DIR=$(host_path "$root/data/transfers")
EMUCAT_REPOSITORY_SSH_DIR=$(host_path "$root/config/repository-ssh")
EMUCAT_APP_ENV_FILE=$(host_path "$root/config/app.env")
EMUCAT_MEDIA_DIR=$(host_path "$root/data/media")
EMUCAT_NOTES_DIR=$(host_path "$root/data/notes")
EMUCAT_BROWSER_MEDIA_DIR=$(host_path "$root/data/browser-media")
EMUCAT_SOFTWARE_LIBRARY_DIR=$(host_path "$root/software-library")
EMUCAT_FIRMWARE_STAGING_DIR=$(host_path "$root/firmware-inbox")
EMUCAT_SOCKET_DIR=$(host_path "$work/socket")
EMUCAT_DEPLOYER_TOKEN_FILE=$(host_path "$root/config/deployer.token")
# The socket group (any GID other than the application's) and the application account, david:david on the
# homelab servers, as emucatctl resolves them.
export EMUCAT_SOCKET_GID=990 EMUCAT_APP_UID=1000 EMUCAT_APP_GID=1000
export EMUCAT_HTTP_PORT=$http_port EMUCAT_BIND_ADDRESS=127.0.0.1
# Test-only networks, so as not to collide with a real installation on this machine.
export EMUCAT_EDGE_SUBNET=172.31.243.0/24 EMUCAT_INTERNAL_SUBNET=172.31.244.0/24
export EMUCAT_DATABASE_SUBNET=172.31.245.0/24 EMUCAT_REPOSITORY_SUBNET=172.31.246.0/24
compose() { docker compose --file "$repo/deploy/compose.yaml" "$@"; }
COMPOSE_READY=1

echo "Applying migrations as a controlled step"
if ! migrate=$(compose run --rm --no-deps -T api node dist/db/migrate-cli.js 2>&1); then
  echo "$migrate" | sed 's/^/  /'
  echo "  FAIL  the migration runner failed (as UID/GID 1000:1000)"
  exit 1
fi
echo "$migrate" | sed 's/^/  /'
echo "Starting the application"
compose up --detach --wait --wait-timeout 120 >/dev/null

base=http://127.0.0.1:$http_port
discard=$(host_path "$work/http-discard")
http() { curl --silent --show-error --noproxy '*' --connect-timeout 3 --max-time 10 "$@"; }
headers() { http --output "$discard" --dump-header - "$base$1" | tr -d '\r'; }
body() { http "$base$1"; }
has() { grep -qi -- "$2" <<<"$1"; }
lacks() { ! grep -qi -- "$2" <<<"$1"; }

migrate_again=$(compose run --rm --no-deps -T api node dist/db/migrate-cli.js 2>&1)

echo "Checks"
check "the build context had the server's modes (migration file 0640)" test "$migration_mode" = '-rw-r-----'
check "migrations ran against the external database, as UID/GID 1000:1000" has "$migrate" 'Applied [1-9]'
check "no EACCES reading the migrations" lacks "$migrate$migrate_again" 'EACCES'
check "a second migration run is a no-op (retrying is safe)" has "$migrate_again" 'Database is up to date'
check "the migration container runs as 1000:1000" \
  test "$(compose run --rm --no-deps -T api sh -c 'echo $(id -u):$(id -g)' 2>/dev/null | tr -d '\r')" = 1000:1000
for variable in EMUCAT_APP_ENV_FILE EMUCAT_MEDIA_DIR EMUCAT_NOTES_DIR EMUCAT_BROWSER_MEDIA_DIR EMUCAT_DEPLOYER_TOKEN_FILE \
  EMUCAT_TRANSFERS_DIR EMUCAT_REPOSITORY_SSH_DIR EMUCAT_SOFTWARE_LIBRARY_DIR EMUCAT_FIRMWARE_STAGING_DIR; do
  check "Compose has no default for $variable (no fallback outside EMUCAT_ROOT)" bash -c \
    "! env -u $variable docker compose --file '$repo/deploy/compose.yaml' config --quiet 2>/dev/null"
done
check "no MariaDB service in the Compose project" bash -c "! docker compose --file '$repo/deploy/compose.yaml' config --services | grep -qi maria"
check "the API container is healthy (ready = database and schema)" \
  test "$(docker inspect --format '{{.State.Health.Status}}' "$(compose ps -q api)")" = healthy
check "the web container is healthy" \
  test "$(docker inspect --format '{{.State.Health.Status}}' "$(compose ps -q web)")" = healthy
if ! http --fail --output "$discard" "$base/"; then
  printf '  FAIL  the host cannot serve the app shell at %s; host HTTP and later checks were not run\n' "$base" >&2
  compose port web 8080 >&2 || true
  exit 1
fi
check "GET / serves the app shell" has "$(body /)" 'id="root"'
check "the app shell is revalidated, not cached" has "$(headers /)" 'cache-control: no-cache'
check "a VM detail route falls back to the app (SPA)" has "$(body /vms/qemu/Win98)" 'id="root"'
asset=$(body / | grep -o '/assets/[^"]*\.js' | head -n 1)
check "hashed assets are cached immutably" has "$(headers "$asset")" 'immutable'
check "a missing asset is a 404, not the app" has "$(headers /assets/missing.js)" 'HTTP/1.1 404'
check "/api/v1/ready reaches the API and is ready" has "$(body /api/v1/ready)" '"status":"ready"'
check "/api/v1/info is the API" has "$(body /api/v1/info)" '"name":"EmuCat"'
check "unknown API routes answer from the API" has "$(body /api/v1/nope)" '"code":"not_found"'
ws=$(http --output "$discard" --write-out '%{http_code}' --http1.1 -H 'Connection: Upgrade' \
  -H 'Upgrade: websocket' -H 'Sec-WebSocket-Version: 13' -H 'Sec-WebSocket-Key: c21va2UtdGVzdC1rZXk=' \
  "$base/api/v1/agent/ws" || true)
echo "  (handshake answered $ws)"
check "the agent WebSocket handshake reaches the API (401 without a credential)" test "$ws" = 401

api=$(compose ps -q api)
web=$(compose ps -q web)
inspect() { docker inspect --format "$2" "$1"; }
check "API runs as UID/GID 1000:1000, not root" test "$(inspect "$api" '{{.Config.User}}')" = 1000:1000
check "the API process is UID 1000, GID 1000, and joins only the socket group" \
  test "$(docker exec "$api" id -u):$(docker exec "$api" id -g):$(docker exec "$api" id -G)" = "1000:1000:1000 990"
check "the API can read the deployment token (a Compose secret)" \
  docker exec "$api" node -e "require('fs').readFileSync('/run/secrets/deployer_token')"
check "every file and directory of the API is readable by its UID (1000)" \
  test -z "$(docker exec "$api" find /app ! -readable -print -quit)"
check "the API's files are root-owned" test -z "$(docker exec "$api" find /app ! -user 0 -print -quit)"
check "API root filesystem is read-only" test "$(inspect "$api" '{{.HostConfig.ReadonlyRootfs}}')" = true
check "web root filesystem is read-only" test "$(inspect "$web" '{{.HostConfig.ReadonlyRootfs}}')" = true
check "no container is privileged" test "$(inspect "$api" '{{.HostConfig.Privileged}}')$(inspect "$web" '{{.HostConfig.Privileged}}')" = falsefalse
check "all capabilities dropped" has "$(inspect "$api" '{{.HostConfig.CapDrop}}')" 'ALL'
mounts=$(inspect "$api" '{{range .Mounts}}{{.Destination}}:{{.RW}} {{end}}')
check "no Docker socket in the API" bash -c "! grep -q docker.sock <<<'$mounts'"
check "API mounts only approved private data, the read-only firmware inbox and operational secrets" \
  test "$(tr ' ' '\n' <<<"$mounts" | grep -v '^$' | sort | tr '\n' ' ')" = \
  "/data/browser-media:true /data/firmware-inbox:false /data/notes:true /data/software-library:true /data/storage:true /data/transfers:true /run/emucat-deployer:false /run/secrets/deployer_token:false /run/secrets/repository-ssh:false "
check "the API port is not published" test -z "$(inspect "$api" '{{range $p, $b := .NetworkSettings.Ports}}{{if $b}}{{$p}}{{end}}{{end}}')"
check "the ingress is bound to the configured address only" \
  has "$(docker port "$web")" "127.0.0.1:$http_port"
check "the API reports its build commit" has "$(inspect "$api" '{{range .Config.Env}}{{println .}}{{end}}')" "EMUCAT_BUILD_COMMIT=$release"

echo "Checking browser construction entry points in the final API container"
check "construction compiler, firmware audit, export and import run with production dependencies" \
  docker exec -i "$api" node --input-type=module - <"$repo/deploy/test/browser-construction-smoke.mjs"

echo "Signing in as the first administrator, through the proxy"
jar=$(host_path "$work/cookies")
setup=$(http --cookie-jar "$jar" -H 'content-type: application/json' -H "origin: $public_origin" \
  -d "{\"setupToken\":\"$setup_token\",\"username\":\"admin\",\"displayName\":\"Smoke\",\"password\":\"smoke test password 1\"}" \
  "$base/api/v1/setup")
check "setup and sign-in work behind the proxy" has "$setup" '"csrfToken"'
check "Linux persistent-media publication and inventory run in the final API image" \
  docker exec -i "$api" node --input-type=module - <"$repo/deploy/test/browser-persistence-smoke.mjs"
version=$(http --cookie "$jar" "$base/api/v1/admin/system/version")
check "the version endpoint reports the build commit" has "$version" "\"buildCommit\":\"$release\""
updates=$(http --cookie "$jar" "$base/api/v1/admin/system/updates")
check "with no deployment service running, updates say so" has "$updates" '"service":"unavailable"'
check "anonymous update requests are refused" test \
  "$(http --output "$discard" --write-out '%{http_code}' -X POST -H "origin: $public_origin" "$base/api/v1/admin/system/updates")" = 401

echo "Reapplying app.env to the same installed release"
mkdir -p "$work/releases/$release" "$work/state"
cp -- "$repo/deploy/compose.yaml" "$work/releases/$release/compose.yaml"
printf '{"commit":"%s"}\n' "$release" >"$work/state/current-release.json"
reconfigure() (
  # Use the real command and Compose helper, with this smoke project's isolated host settings.
  # The host account/config loader is tested separately in the Linux deployment harness.
  source "$repo/deploy/bin/emucatctl"
  RELEASES=$(host_path "$work/releases")
  STATE="$work/state"
  LOCK_FILE="$STATE/deploy.lock"
  CURRENT_FILE="$STATE/current-release.json"
  INGRESS=$base
  EMUCAT_HEALTH_TIMEOUT_SECONDS=120
  if ! command -v flock >/dev/null && command -v cygpath >/dev/null; then
    # Git Bash does not ship flock. This isolated project is exercised sequentially;
    # the Linux deployment harness separately tests the real host lock.
    acquire_lock() { :; }
  fi
  cmd_reconfigure "$@" --yes
)
storage_status() {
  http --output "$discard" --write-out '%{http_code}' --cookie "$jar" \
    "$base/api/v1/browser/personal-media"
}
app_env="$root/config/app.env"
check "Server persistence is initially off" test "$(storage_status)" = 404
docker exec "$api" node -e "require('fs').writeFileSync('/data/storage/survives.txt','kept')"
sed -i 's/^BROWSER_SERVER_PERSISTENCE_ENABLED=false$/BROWSER_SERVER_PERSISTENCE_ENABLED=invalid/' "$app_env"
if reconfigure api >"$work/reconfigure-invalid" 2>&1; then
  check "invalid API configuration is rejected before replacement" false
else
  check "invalid API configuration is rejected before replacement" \
    grep -q 'API configuration validation failed' "$work/reconfigure-invalid"
fi
check "invalid reconfigure leaves API container in place" test "$(compose ps -q api)" = "$api"
sed -i 's/^BROWSER_SERVER_PERSISTENCE_ENABLED=invalid$/BROWSER_SERVER_PERSISTENCE_ENABLED=true/' "$app_env"
if ! reconfigure api; then exit 1; fi
new_api=$(compose ps -q api)
check "reconfigure api recreates the API with the edited flag" test "$new_api" != "$api"
check "reconfigure api loads true into the new API environment" test \
  "$(docker exec "$new_api" printenv BROWSER_SERVER_PERSISTENCE_ENABLED | tr -d '\r')" = true
check "reconfigure api leaves the web container in place" test "$(compose ps -q web)" = "$web"
check "Server persistence is available through the same authenticated ingress" test "$(storage_status)" = 200
check "reconfigure preserves installed API and web build revisions" has \
  "$(http --cookie "$jar" "$base/api/v1/admin/system/version")" "\"buildCommit\":\"$release\""
check "reconfigure preserves application media" test "$(cat "$root/data/media/survives.txt")" = kept
if ! reconfigure; then exit 1; fi
check "unchanged configuration does not recreate either container" test \
  "$(compose ps -q api):$(compose ps -q web)" = "$new_api:$web"
sed -i 's/^BROWSER_SERVER_PERSISTENCE_ENABLED=true$/BROWSER_SERVER_PERSISTENCE_ENABLED=false/' "$app_env"
if ! reconfigure; then exit 1; fi
check "reconfigure loads false into the API environment" test \
  "$(docker exec "$(compose ps -q api)" printenv BROWSER_SERVER_PERSISTENCE_ENABLED | tr -d '\r')" = false
check "Server persistence is disabled again" test "$(storage_status)" = 404

echo "Replacing the containers"
compose up --detach --wait --wait-timeout 120 --force-recreate >/dev/null
check "media written by the API is on the host" test "$(cat "$root/data/media/survives.txt")" = kept
check "media files the API writes belong to UID/GID 1000" \
  test "$(docker exec "$(compose ps -q api)" stat -c %u:%g /data/storage/survives.txt)" = 1000:1000
check "media survives replacing the containers" \
  test "$(docker exec "$(compose ps -q api)" node -e "process.stdout.write(require('fs').readFileSync('/data/storage/survives.txt','utf8'))")" = kept
docker exec "$(compose ps -q api)" node -e "require('fs').mkdirSync('/data/notes/qemu/Win98',{recursive:true});require('fs').writeFileSync('/data/notes/qemu/Win98/Win98 - notes.md','# kept')"
compose up --detach --wait --wait-timeout 120 --force-recreate >/dev/null
check "notes written by the API are on the host, under data/notes" \
  test "$(cat "$root/data/notes/qemu/Win98/Win98 - notes.md")" = '# kept'
if command -v cygpath >/dev/null; then
  # Windows (Git Bash): the host's stat reports the Windows account, never a container's UID. Docker Desktop
  # keeps a bind-mounted file's Linux owner as metadata, so the owner is read where it is kept, by the
  # replaced container: a file written as root would read 0:0 there.
  check "notes files the API writes belong to UID/GID 1000 (read through the bind mount)" \
    test "$(docker exec "$(compose ps -q api)" stat -c %u:%g '/data/notes/qemu/Win98/Win98 - notes.md')" = 1000:1000
else
  check "notes files the API writes belong to UID/GID 1000" \
    test "$(stat -c %u:%g "$root/data/notes/qemu/Win98/Win98 - notes.md")" = 1000:1000
fi
check "notes survive replacing the containers" \
  test "$(docker exec "$(compose ps -q api)" cat '/data/notes/qemu/Win98/Win98 - notes.md')" = '# kept'
check "the API cannot write outside its mounts" \
  bash -c "! docker exec '$(compose ps -q api)' node -e \"require('fs').writeFileSync('/app/x','x')\" 2>/dev/null"

echo
echo "$pass passed, $fail failed"
((fail == 0))
