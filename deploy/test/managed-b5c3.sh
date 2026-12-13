#!/usr/bin/env bash
# Opt-in Docker Desktop rehearsal. Run inside the existing Docker CLI controller image,
# with --network host, a disposable named volume at its real Docker mount path, Docker socket,
# /repo (read-only Git checkout), and /inputs (read-only private fixture files; see the completion report).
set -Eeuo pipefail
umask 077

root=$1
target=$2
filesystem_target=${3:-}
base=e36d9aab8f4295adae8197fb276f468a7b540a6f
[[ $root == /var/lib/docker/volumes/emucat-b5c3-rehearsal-*/_data &&
  $target =~ ^[0-9a-f]{40}$ && ! -e $root/repo.git ]]
[[ -z $filesystem_target || ( $target == 84272f3478fde757bb2ddb118f147e1d81ac0ce7 &&
  $filesystem_target =~ ^[0-9a-f]{40}$ ) ]]
for input in baseline.sql.gz baseline.browser-media.tar.gz b5c1.json b5c2.json; do
  [[ -r /inputs/$input ]]
done

project="emucat-b5c3-${root%/_data}"
project=${project##*-}
project=emucat-b5c3-$project
db=$project-db
dbhost=$(ip -4 addr show docker0 | awk '/inet / {split($2,a,"/"); print a[1]; exit}')
[[ $dbhost =~ ^172\.[0-9.]+$ ]]
port=35428
db_name=disposable
proxy=''
cleanup() {
  if [[ -n $proxy ]]; then kill "$proxy" 2>/dev/null || true; fi
  local id
  for id in $(docker ps -aq --filter "label=com.docker.compose.project=$project"); do docker rm -fv "$id" >/dev/null; done
  for id in $(docker network ls -q --filter "label=com.docker.compose.project=$project"); do docker network rm "$id" >/dev/null; done
  docker rm -fv "$db" >/dev/null 2>&1 || true
}
trap cleanup EXIT

tools=$(mktemp -d)
chmod 755 "$tools"
for command in mariadb mariadb-dump; do
  executable=$(command -v "$command")
  cat >"$tools/$command" <<EOF
#!/usr/bin/env bash
# The Alpine client defaults to required TLS while this private disposable database does not.
if [[ \${1:-} == --defaults-extra-file=* ]]; then
  option=\$1
  shift
  exec "$executable" "\$option" --skip-ssl "\$@"
fi
exec "$executable" "\$@"
EOF
  chmod 755 "$tools/$command"
done
docker_path=$(command -v docker)
cat >"$tools/docker" <<EOF
#!/usr/bin/env bash
# The baseline prunes all EmuCat tags on a dedicated host; this engine is shared.
if [[ \${1:-} == image && \${2:-} == ls ]]; then exit 0; fi
exec "$docker_path" "\$@"
EOF
chmod 755 "$tools/docker"
export PATH="$tools:$PATH"

mkdir -p "$root"/{config/repository-ssh,state/{builds,browser-runtimes,operations,home},backups,data/{media,notes,transfers,browser-media},tooling/bin,releases,run}
chmod 755 "$root" "$root"/{tooling,tooling/bin,data,run}
chgrp 1412 "$root/config"
chmod 750 "$root/config"
addgroup b52app b52socket
socket_gid=$(stat -c %g /var/run/docker.sock)
socket_group=$(getent group "$socket_gid" | cut -d: -f1)
if [[ -z $socket_group ]]; then
  addgroup -g "$socket_gid" disposable-docker
  socket_group=disposable-docker
fi
addgroup b52app "$socket_group"
chown -R 1411:1411 "$root/data"
for dir in state backups releases; do chown -R 1411:1412 "$root/$dir"; done
git -c safe.directory=/repo clone --bare --no-hardlinks /repo "$root/source.git"
git --git-dir="$root/source.git" update-ref refs/heads/develop "$base"
chown -R 1411:1412 "$root/source.git"
install -d -o 1411 -g 1412 "$root/repo.git"
runuser -u b52app -- git clone --bare --no-hardlinks -b develop "$root/source.git" "$root/repo.git"
git --git-dir="$root/source.git" archive "$base:deploy/bin" | tar -xf - -C "$root/tooling/bin"
if [[ -d /inputs/deployer ]]; then cp -R -- /inputs/deployer "$root/tooling/deployer"; fi
chmod -R a+rX "$root/tooling"

random_hex() { node -e 'process.stdout.write(require("node:crypto").randomBytes(24).toString("hex"))'; }
export MARIADB_ROOT_PASSWORD=$(random_hex) MARIADB_PASSWORD=$(random_hex)
docker run -d --name "$db" --network host --tmpfs /var/lib/mysql \
  --env MARIADB_ROOT_PASSWORD --env MARIADB_PASSWORD --env "MARIADB_DATABASE=$db_name" \
  --env MARIADB_USER=b5c3_client mariadb:10.11.14 --bind-address="$dbhost" --port="$port" >/dev/null
for ((i=0;i<65;i++)); do
  docker exec "$db" healthcheck.sh --connect --innodb_initialized >/dev/null 2>&1 && break
  sleep 1
done
docker exec "$db" healthcheck.sh --connect --innodb_initialized
db_sql() {
  MYSQL_PWD=$MARIADB_ROOT_PASSWORD docker exec -i --env MYSQL_PWD "$db" mariadb -uroot "$db_name" "$@"
}
gzip -dc /inputs/baseline.sql.gz | db_sql
tar -xzf /inputs/baseline.browser-media.tar.gz -C "$root/data/browser-media"
chown -R 1411:1411 "$root/data/browser-media"
chmod 755 "$root/data/browser-media"

cat >"$root/config/deploy.env" <<EOF
EMUCAT_ROOT=$root
EMUCAT_ENVIRONMENT=test
EMUCAT_BRANCH=develop
EMUCAT_GIT_URL=$root/source.git
EMUCAT_PROJECT=$project
EMUCAT_DEPLOY_USER=b52app
EMUCAT_APP_USER=browserowner
EMUCAT_APP_GROUP=b52app
EMUCAT_SOCKET_GROUP=b52socket
EMUCAT_SOCKET_DIR=$root/run
EMUCAT_HTTP_PORT=35425
EMUCAT_BROWSER_RUNTIME_PORT=35426
EMUCAT_BROWSER_CONSTRUCTION_RUNTIME_PORT=35427
EMUCAT_HOST_DB_HOST=$dbhost
EMUCAT_DB_HOST_GATEWAY=$dbhost
EMUCAT_EDGE_SUBNET=172.28.241.0/24
EMUCAT_INTERNAL_SUBNET=172.28.242.0/24
EMUCAT_DATABASE_SUBNET=172.28.243.0/24
EMUCAT_REPOSITORY_SUBNET=172.28.244.0/24
EMUCAT_VERIFY=false
EOF
adduser -D -H -u 1413 -G b52app browserowner
chown -R 1413:1411 "$root/data"
if [[ -n $filesystem_target ]]; then
  seed="$root/software-library/Filesystem fixture/1.0/Standard/Installation Disks"
  install -d -o 1413 -g 1411 -m 0750 "$root/software-library"
  runuser -u browserowner -- bash -c 'umask 027; printf "emucat-software-library-v1\n" >"$1"' bash "$root/software-library/.emucat-software-library"
  runuser -u browserowner -- mkdir -p -- "$seed"
  runuser -u browserowner -- dd if=/dev/zero of="$seed/Disk 1.img" bs=1024 count=360 status=none
fi
setup_token=$(random_hex)
cat >"$root/config/app.env" <<EOF
DB_HOST=host.docker.internal
DB_PORT=$port
DB_NAME=$db_name
DB_USER=b5c3_client
DB_PASSWORD=$MARIADB_PASSWORD
BROWSER_EMULATION_ENABLED=true
BROWSER_SERVER_PERSISTENCE_ENABLED=true
PUBLIC_ORIGIN=https://app.b5c3.invalid
BROWSER_RUNTIME_ORIGIN=https://abi2.b5c3.invalid
BROWSER_CONSTRUCTION_RUNTIME_ORIGIN=https://abi3.b5c3.invalid
SETUP_TOKEN=$setup_token
EOF
random_hex >"$root/config/deployer.token"
chgrp 1412 "$root/config/"*.env
chmod 640 "$root/config/"*.env
chmod 644 "$root/config/deployer.token"
printf '\n127.0.0.1 app.b5c3.invalid abi2.b5c3.invalid abi3.b5c3.invalid\n' >>/etc/hosts
export CURL_CA_BUNDLE=/inputs/tls-cert.pem
export NO_PROXY=app.b5c3.invalid,abi2.b5c3.invalid,abi3.b5c3.invalid,127.0.0.1
node /repo/deploy/test/managed-b5c3-proxy.mjs /inputs/tls-cert.pem /inputs/tls-key.pem &
proxy=$!

export EMUCAT_DEPLOY_CONFIG=$root/config/deploy.env
ctl=$root/tooling/bin/emucatctl
for arg in api web; do docker image inspect "emucat-$arg:$base" >/dev/null; done
# Exercise an actual baseline install and migration; Docker reuses the prebuilt layers.
"$ctl" update --yes --expect "$base"
test "$(db_sql -BN -e 'SELECT version FROM schema_migrations WHERE finished_at IS NOT NULL ORDER BY version DESC LIMIT 1')" = 0033_browser_nvram

# Optionally apply the exact construction import if the older private backup predates it.
if [[ -r /inputs/proposal.json ]]; then
  proposal_sha=$(node -p 'require("/inputs/proposal.json").packageSha256')
  "$ctl" import-browser-construction --expect "$proposal_sha" </inputs/proposal.json
fi
admin_password=$(random_hex)
floppy_sha=$(ADMIN_PASSWORD=$admin_password SETUP_TOKEN=$setup_token node --input-type=module -e '
  import { createHash, randomUUID } from "node:crypto";
  const origin = "https://app.b5c3.invalid";
  const base = "http://127.0.0.1:35425/api/v1";
  const res = await fetch(`${base}/setup`, {
    method: "POST",
    headers: {origin, "content-type": "application/json"},
    body: JSON.stringify({username:"owner", displayName:"Disposable owner", password:process.env.ADMIN_PASSWORD,
      setupToken:process.env.SETUP_TOKEN}),
  });
  if (res.status !== 201) throw Error(`Disposable setup failed: ${res.status}`);
  const cookie = res.headers.getSetCookie()[0].split(";", 1)[0];
  const { csrfToken } = await res.json();
  const bytes = Buffer.alloc(368640);
  bytes.write("B5c.3 persistent floppy fixture");
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const id = randomUUID();
  const save = {media: {kind:"personal-floppy", id, label:"B5c.3 fixture", chs:[40,2,9,512],
    provenance:{kind:"blank"}}, sha256, expected:null, attempt:randomUUID()};
  const put = await fetch(`${base}/browser/personal-media/${id}`, {
    method:"PUT", headers:{origin, cookie, "x-csrf-token":csrfToken, "content-type":"application/octet-stream",
      "x-emucat-media-save":Buffer.from(JSON.stringify(save)).toString("base64url")}, body:bytes,
  });
  if (!put.ok) throw Error(`Disposable floppy save failed: ${put.status}`);
  console.log(sha256);
')
unset setup_token
prior=$( (printf '%s\n' "$admin_password"; cat /inputs/b5c1.json) |
  "$ctl" qualify-browser-construction dry-run owner)
impact=$(node -p 'JSON.parse(process.argv[1]).revisionImpactSha256' "$prior")
prior_sha=$(sha256sum /inputs/b5c1.json | cut -d' ' -f1)
(printf '%s\n' "$admin_password"; cat /inputs/b5c1.json) |
  "$ctl" qualify-browser-construction publish owner --approve "$prior_sha" --impact "$impact" >/dev/null
prior_digest=$(node -p 'require(process.argv[1]).archiveSha256' /inputs/b5c1.json)
test "$(db_sql -BN -e "SELECT COUNT(*) FROM browser_construction_qualification_reviews WHERE archive_digest=UNHEX('$prior_digest')")" = 20
printf 'gallery fixture\n' >"$root/data/media/b5c3.txt"
printf 'notes fixture\n' >"$root/data/notes/b5c3.txt"
chown 1413:1411 "$root/data/media/b5c3.txt" "$root/data/notes/b5c3.txt"
cfg=$(sha256sum "$root/config/app.env")
sed -i 's/^EMUCAT_VERIFY=false$/EMUCAT_VERIFY=true/' "$root/config/deploy.env"

runuser -u b52app -- git --git-dir="$root/source.git" update-ref refs/heads/develop "$target" "$base"
stage=$(mktemp -d)
"$ctl" check-update >/dev/null
test "$(runuser -u b52app -- git -C "$root/repo.git" rev-parse refs/remotes/origin/develop)" = "$target"
runuser -u b52app -- git -C "$root/repo.git" archive "$target" deploy/bin | tar -xf - -C "$stage"
printf '%s\n' "$admin_password" |
  SUDO_USER=browserowner "$stage/deploy/bin/emucatctl" update --yes --expect "$target" --admin owner --password-stdin \
    --qualification-package /inputs/b5c2.json --restore-image mariadb:10.11.14

test "$(sha256sum "$root/config/app.env")" = "$cfg"
grep -qx 'gallery fixture' "$root/data/media/b5c3.txt"
grep -qx 'notes fixture' "$root/data/notes/b5c3.txt"
test "$(db_sql -BN -e 'SELECT version FROM schema_migrations WHERE finished_at IS NOT NULL ORDER BY version DESC LIMIT 1')" = 0033_browser_nvram
test "$(db_sql -BN -e "SELECT COUNT(*) FROM browser_construction_qualification_reviews WHERE archive_digest=UNHEX('$prior_digest')")" = 20
new_digest=$(node -p 'require(process.argv[1]).archiveSha256' /inputs/b5c2.json)
test "$(db_sql -BN -e "SELECT COUNT(*) FROM browser_construction_qualification_reviews WHERE archive_digest=UNHEX('$new_digest')")" = 24
test "$(db_sql -BN -e "SELECT COUNT(*) FROM browser_construction_qualification_reviews WHERE archive_digest=UNHEX('$new_digest') AND qualification='validated'")" = 8
test "$(find "$root/data/browser-media/persistent/committed" -name '*.raw' -exec sha256sum {} \; | cut -d' ' -f1)" = "$floppy_sha"
"$ctl" status
test -L "$ctl"
operation=$(node -p 'require(process.argv[1]).operationId' "$root/state/current-release.json")
"$ctl" deployment-report "$operation" | node -e '
  const r = JSON.parse(require("fs").readFileSync(0, "utf8"));
  if (r.overallStatus !== "completed" || r.from !== process.argv[1] ||
    r.target !== process.argv[2] || r.installedCommit !== r.target || r.runningCommit !== r.target ||
    r.schemaBefore !== "0033_browser_nvram" || r.schemaAfter !== r.schemaBefore ||
    r.qualifications !== "24" || r.featureFlags !== "true/true" || r.services !== "4/4" ||
    r.restoreVerified !== "true" || !r.backup || r.errors.length) process.exit(1);
  console.log(JSON.stringify(r, null, 2));
' "$base" "$target"
"$ctl" update --yes --expect "$target"
if [[ -n $filesystem_target ]]; then
  export ADMIN_PASSWORD=$admin_password
  node /repo/deploy/test/managed-b5de-library.mjs seed
  preserved=$(db_sql -BN -e 'SELECT CONCAT_WS(":", (SELECT COUNT(*) FROM virtual_machines), (SELECT COUNT(*) FROM users), (SELECT COUNT(*) FROM browser_server_media), (SELECT COUNT(*) FROM browser_nvram), (SELECT COUNT(*) FROM browser_construction_qualification_reviews))')
  runuser -u b52app -- git --git-dir="$root/source.git" update-ref refs/heads/develop "$filesystem_target" "$target"
  SUDO_USER=browserowner "$ctl" update --yes --expect "$filesystem_target" --allow-infrastructure --restore-image mariadb:10.11.14
  operation=$(node -p 'require(process.argv[1]).operationId' "$root/state/current-release.json")
  "$ctl" deployment-report "$operation" | node -e '
    const r = JSON.parse(require("fs").readFileSync(0, "utf8"));
    if (r.overallStatus !== "completed" || r.target !== process.argv[1] ||
        r.runningCommit !== r.target || r.softwareLibraryReset !== "yes" ||
        r.schemaBefore !== "0033_browser_nvram" || r.schemaAfter !== "0034_browser_software_filesystem" ||
        r.restoreVerified !== "true" || !r.backup || r.errors.length) process.exit(1);
    console.log(JSON.stringify(r, null, 2));
  ' "$filesystem_target"
  test "$(db_sql -BN -e "SELECT COUNT(*) FROM browser_software_records WHERE name='Legacy fixture'")" = 0
  test "$(db_sql -BN -e 'SELECT CONCAT_WS(":", (SELECT COUNT(*) FROM virtual_machines), (SELECT COUNT(*) FROM users), (SELECT COUNT(*) FROM browser_server_media), (SELECT COUNT(*) FROM browser_nvram), (SELECT COUNT(*) FROM browser_construction_qualification_reviews))')" = "$preserved"
  test "$(sha256sum "$root/config/app.env")" = "$cfg"
  grep -qx 'gallery fixture' "$root/data/media/b5c3.txt"
  grep -qx 'notes fixture' "$root/data/notes/b5c3.txt"
  node /repo/deploy/test/managed-b5de-library.mjs verify
  test -f "$seed/Disk 2.img"
  test "$(stat -c %s "$seed/Disk 1.img")" = 368640
  "$ctl" backup
  application_backup=$(find "$root/backups" -name '*-manual.browser-media.tar.gz' | sort | tail -1)
  test -n "$application_backup"
  ! tar -tzf "$application_backup" | grep -E 'Software Library|software-library|Disk [12]\.img'
  "$ctl" update --yes --expect "$filesystem_target"
  node /repo/deploy/test/managed-b5de-library.mjs idempotent
  unset ADMIN_PASSWORD
  echo 'B5c.3 to B5d/B5e managed deployment, legacy reset, scan and upload passed'
  exit
fi
"$ctl" rollback-app --yes --to "$base"
test "$(node -p 'require(process.argv[1]).commit' "$root/state/current-release.json")" = "$base"
echo 'B5c.1 to B5c.2/B5c.3 disposable deployment passed'
