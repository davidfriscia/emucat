#!/usr/bin/env bash
# Opt-in, real-Docker rehearsal of a target-bound cumulative managed update and matched rollback.
# Run only in a disposable controller with the Docker socket, repository and private inputs mounted.
set -Eeuo pipefail
umask 077

root=$1
baseline=$2
target=$3
environment=$4
host=$5
project=${6:?unique disposable compose project required}
[[ $root == /var/lib/docker/volumes/emucat-cumulative-*/_data &&
  $baseline =~ ^[0-9a-f]{40}$ && $target =~ ^[0-9a-f]{40}$ &&
  $environment =~ ^[a-z0-9-]+$ && $host =~ ^[a-z0-9-]+$ &&
  $project =~ ^emucat-cumulative-[a-z0-9-]+$ && ! -e $root/source.git ]]
for input in baseline-hardware.json baseline-construction.json cumulative-bundle.json moon-census.txt; do
  [[ -r /inputs/$input ]] || { echo "Missing /inputs/$input" >&2; exit 1; }
done
[[ $(hostname -s) == "$host" ]] || { echo "Expected disposable hostname $host" >&2; exit 1; }

db=$project-db
dbhost=$(ip -4 addr show docker0 | awk '/inet / {split($2,a,"/"); print a[1]; exit}')
[[ $dbhost =~ ^172\.[0-9.]+$ ]] || { echo "Cannot identify Docker bridge gateway" >&2; exit 1; }
dbport=35635
for port in 35625 35626 35627 "$dbport" 4443; do
  [[ -z $(ss -H -ltn "sport = :$port") ]] ||
    { echo "Disposable rehearsal port $port is already in use" >&2; exit 1; }
done
proxy_pid=''
cleanup() {
  local id
  [[ -z $proxy_pid ]] || kill "$proxy_pid" 2>/dev/null || true
  systemctl stop emucat-deployer.service >/dev/null 2>&1 || true
  for id in $(docker ps -aq --filter "label=com.docker.compose.project=$project"); do
    docker rm -fv "$id" >/dev/null 2>&1 || true
  done
  docker rm -fv "$db" >/dev/null 2>&1 || true
  for id in $(docker network ls -q --filter "label=com.docker.compose.project=$project"); do
    docker network rm "$id" >/dev/null 2>&1 || true
  done
}
trap cleanup EXIT

socket_gid=$(stat -c %g /var/run/docker.sock)
socket_group=$(getent group "$socket_gid" | cut -d: -f1)
if [[ -z $socket_group ]]; then
  groupadd --gid "$socket_gid" disposable-docker
  socket_group=disposable-docker
fi
groupadd --gid 1412 emucat-socket
usermod --append --groups emucat-socket,"$socket_group" node
groupadd --gid 1413 browserowner
useradd --uid 1413 --gid browserowner --no-create-home --shell /usr/sbin/nologin browserowner

real_docker=$(command -v docker)
mv "$real_docker" "${real_docker}.real"
cat >"$real_docker" <<EOF
#!/usr/bin/env bash
if [[ \${1:-} == image && \${2:-} == ls ]]; then exit 0; fi
exec "${real_docker}.real" "\$@"
EOF
chmod 0755 "$real_docker"
for command in mariadb mariadb-dump; do
  executable=$(command -v "$command")
  mv "$executable" "${executable}.real"
  cat >"$executable" <<EOF
#!/usr/bin/env bash
if [[ \${1:-} == --defaults-extra-file=* ]]; then
  option=\$1
  shift
  exec "${executable}.real" "\$option" --skip-ssl "\$@"
fi
exec "${executable}.real" "\$@"
EOF
  chmod 0755 "$executable"
done

mkdir -p "$root"/{config/repository-ssh,state/{builds,browser-runtimes,operations,home},backups,data/{media,notes,transfers,browser-media},tooling/bin,releases,run}
chmod 0755 "$root" "$root"/{tooling,tooling/bin,data,run}
chown -R root:root "$root/config"
chmod 0750 "$root/config"
chown -R node:node "$root/state" "$root/backups" "$root/releases"
chown -R 1413:1413 "$root/data"

git -c safe.directory=/repo clone --bare --no-hardlinks /repo "$root/source.git"
git --git-dir="$root/source.git" update-ref "refs/heads/main" "$baseline"
git --git-dir="$root/source.git" symbolic-ref HEAD refs/heads/main
chown -R 1000:1000 "$root/source.git"

random_hex() { node -e 'process.stdout.write(require("node:crypto").randomBytes(24).toString("hex"))'; }
random_uuid() { node -e 'process.stdout.write(require("node:crypto").randomUUID())'; }
export MARIADB_ROOT_PASSWORD=$(random_hex) MARIADB_PASSWORD=$(random_hex)
docker run --detach --name "$db" --network host --tmpfs /var/lib/mysql \
  --env MARIADB_ROOT_PASSWORD --env MARIADB_PASSWORD --env MARIADB_DATABASE=emucat \
  --env MARIADB_USER=emucat --env MARIADB_PASSWORD mariadb:10.11.14 \
  --bind-address=0.0.0.0 --port="$dbport" >/dev/null
for ((i=0;i<90;i++)); do
  docker exec "$db" healthcheck.sh --connect --innodb_initialized >/dev/null 2>&1 && break
  sleep 1
done
docker exec "$db" healthcheck.sh --connect --innodb_initialized
db_sql() {
  MYSQL_PWD=$MARIADB_ROOT_PASSWORD docker exec -i --env MYSQL_PWD "$db" mariadb -uroot emucat "$@"
}
db_root() {
  MYSQL_PWD=$MARIADB_ROOT_PASSWORD docker exec -i --env MYSQL_PWD "$db" mariadb -uroot "$@"
}
verify_migration_checksums() {
  local directory=$1 expected actual
  expected=$(node --input-type=module -e '
    import { readdir, readFile } from "node:fs/promises";
    import { createHash } from "node:crypto";
    import { join } from "node:path";
    const directory=process.argv[1];
    for (const file of (await readdir(directory)).filter(x=>x.endsWith(".sql")).sort()) {
      const sql=(await readFile(join(directory,file),"utf8")).replaceAll("\r\n","\n");
      console.log(`${file.slice(0,4)}\t${createHash("sha256").update(sql).digest("hex")}`);
    }
  ' "$directory")
  actual=$(db_sql -BN -e 'SELECT version, checksum FROM schema_migrations WHERE finished_at IS NOT NULL ORDER BY version')
  [[ $actual == "$expected" ]] || {
    diff -u <(printf '%s\n' "$expected") <(printf '%s\n' "$actual") >&2
    return 1
  }
}

setup_token=$(random_hex)
cat >"$root/config/deploy.env" <<EOF
EMUCAT_ROOT=$root
EMUCAT_ENVIRONMENT=$environment
EMUCAT_BRANCH=main
EMUCAT_GIT_URL=$root/source.git
EMUCAT_PROJECT=$project
EMUCAT_DEPLOY_USER=node
EMUCAT_APP_USER=browserowner
EMUCAT_APP_GROUP=browserowner
EMUCAT_SOCKET_GROUP=emucat-socket
EMUCAT_SOCKET_DIR=$root/run
EMUCAT_HTTP_PORT=35625
EMUCAT_BROWSER_RUNTIME_PORT=35626
EMUCAT_BROWSER_CONSTRUCTION_RUNTIME_PORT=35627
EMUCAT_HOST_DB_HOST=$dbhost
EMUCAT_DB_HOST_GATEWAY=$dbhost
EMUCAT_EDGE_SUBNET=172.28.241.0/24
EMUCAT_INTERNAL_SUBNET=172.28.242.0/24
EMUCAT_DATABASE_SUBNET=172.28.243.0/24
EMUCAT_REPOSITORY_SUBNET=172.28.244.0/24
EMUCAT_VERIFY=true
EOF
cat >"$root/config/app.env" <<EOF
DB_HOST=host.docker.internal
DB_PORT=$dbport
DB_NAME=emucat
DB_USER=emucat
DB_PASSWORD=$MARIADB_PASSWORD
BROWSER_EMULATION_ENABLED=true
BROWSER_SERVER_PERSISTENCE_ENABLED=true
FIRMWARE_LIBRARY_ENABLED=true
HARDWARE_CONFIGURATION_ENABLED=true
GENERATED_BROWSER_EXECUTION_ENABLED=true
PUBLIC_ORIGIN=https://app.cumulative.invalid:4443
BROWSER_RUNTIME_ORIGIN=https://abi2.cumulative.invalid:4443
BROWSER_CONSTRUCTION_RUNTIME_ORIGIN=https://abi3.cumulative.invalid:4443
SETUP_TOKEN=$setup_token
EOF
random_hex >"$root/config/deployer.token"
chown root:emucat-socket "$root/config/"*.env "$root/config/deployer.token"
chmod 0640 "$root/config/"*.env "$root/config/deployer.token"
install -d -o 1413 -g 1413 -m 0750 "$root/data/notes/qemu"
printf 'Synthetic deployment fixture\n' >"$root/data/media/cumulative-fixture.txt"
printf 'Synthetic note fixture\n' >"$root/data/notes/qemu/cumulative-fixture.md"
chown 1413:1413 "$root/data/media/cumulative-fixture.txt" "$root/data/notes/qemu/cumulative-fixture.md"

openssl req -x509 -newkey rsa:2048 -nodes -days 2 -keyout "$root/state/tls.key" \
  -out "$root/state/tls.crt" -subj '/CN=app.cumulative.invalid' \
  -addext 'subjectAltName=DNS:app.cumulative.invalid,DNS:abi2.cumulative.invalid,DNS:abi3.cumulative.invalid' >/dev/null 2>&1
cat >"$root/state/proxy.mjs" <<'EOF'
import { createServer } from 'node:https';
import { request } from 'node:http';
import { readFileSync } from 'node:fs';
const ports = new Map([
  ['app.cumulative.invalid', 35625],
  ['abi2.cumulative.invalid', 35626],
  ['abi3.cumulative.invalid', 35627],
]);
createServer({ cert: readFileSync(process.argv[2]), key: readFileSync(process.argv[3]) }, (req, res) => {
  const host = (req.headers.host || '').split(':')[0];
  const port = ports.get(host);
  if (!port) return res.writeHead(404).end();
  const upstream = request({ hostname: '127.0.0.1', port, path: req.url, method: req.method, headers: req.headers },
    (response) => { res.writeHead(response.statusCode, response.headers); response.pipe(res); });
  upstream.on('error', () => res.writeHead(502).end());
  req.pipe(upstream);
}).listen(4443, '127.0.0.1');
EOF
printf '\n127.0.0.1 app.cumulative.invalid abi2.cumulative.invalid abi3.cumulative.invalid\n' >>/etc/hosts
export CURL_CA_BUNDLE=$root/state/tls.crt
export NO_PROXY=app.cumulative.invalid,abi2.cumulative.invalid,abi3.cumulative.invalid,127.0.0.1
node "$root/state/proxy.mjs" "$root/state/tls.crt" "$root/state/tls.key" &
proxy_pid=$!

stage=$(mktemp -d)
git --git-dir="$root/source.git" archive "$baseline" | tar -xf - -C "$stage"
EMUCAT_DEPLOY_CONFIG=$root/config/deploy.env "$stage/deploy/bin/emucatctl" install
ctl=$root/tooling/bin/emucatctl
[[ -x $ctl ]]
"$ctl" update --yes --expect "$baseline"
test "$(db_sql -BN -e 'SELECT version FROM schema_migrations WHERE finished_at IS NOT NULL ORDER BY version DESC LIMIT 1')" = 0032_browser_server_media
verify_migration_checksums "$stage/apps/api/migrations"

hardware_sha=$(sha256sum /inputs/baseline-hardware.json | cut -d' ' -f1)
construction_sha=$(node -p 'require("/inputs/baseline-construction.json").packageSha256')
"$ctl" import-browser-library --expect "$hardware_sha" </inputs/baseline-hardware.json
"$ctl" import-browser-construction --expect "$construction_sha" </inputs/baseline-construction.json

admin_password=$(random_hex)
setup_response=$(ADMIN_PASSWORD=$admin_password SETUP_TOKEN=$setup_token node --input-type=module -e '
  const origin="https://app.cumulative.invalid:4443";
  const res=await fetch("http://127.0.0.1:35625/api/v1/setup",{method:"POST",
    headers:{origin,"content-type":"application/json"},
    body:JSON.stringify({username:"owner",displayName:"Disposable owner",password:process.env.ADMIN_PASSWORD,
      setupToken:process.env.SETUP_TOKEN})});
  if(res.status!==201)throw Error(`Setup failed: ${res.status}`);
  const cookie=res.headers.getSetCookie()[0].split(";",1)[0];
  const {csrfToken}=await res.json();
  process.stdout.write(JSON.stringify({cookie,csrfToken}));
')
export ADMIN_PASSWORD=$admin_password
owner_id=$(db_sql -BN -e "SELECT id FROM users WHERE username='owner'")
repo_id=$(random_uuid)
agent_id=$(random_uuid)
db_sql -e "INSERT INTO repositories (id,name,kind) VALUES ('$repo_id','Synthetic repository','sftp');
  INSERT INTO agents (id,name) VALUES ('$agent_id','Synthetic agent');
  INSERT INTO virtual_machines (emulator_type,vm_name) VALUES
    ('86box','Synthetic 86Box'),('qemu','Synthetic QEMU'),('virtualbox','Synthetic VirtualBox');"

OWNER_ID="$owner_id" node --input-type=module -e '
  import { readFileSync } from "node:fs";
  const t=readFileSync("/inputs/moon-census.txt","utf8");
  const m="## Read-only database census\n", a=t.indexOf(m)+m.length, b=t.indexOf("\n## Filesystem metadata",a);
  const d=JSON.parse(t.slice(a,b)), rows=d.constructionQualifications.rows;
  const owner=process.env.OWNER_ID;
  if(rows.length!==20)throw Error("Expected the census 20 historical qualification scopes");
  let sql="INSERT INTO browser_construction_qualification_reviews "+
    "(profile_id,revision,tuple_id,definition_digest,archive_digest,capability_digest,qualification,evidence_kind,evidence,reviewed_by) VALUES\n";
  sql+=rows.map((r)=>`(${JSON.stringify(r.profileId)},${r.revision},${JSON.stringify(r.tupleId)},`+
    `UNHEX(${JSON.stringify(r.definitionDigest)}),UNHEX(${JSON.stringify(r.archiveDigest)}),`+
    `UNHEX(${JSON.stringify(r.capabilityDigest)}),${JSON.stringify(r.qualification)},`+
    `${JSON.stringify(r.evidenceKind)},"synthetic historical qualification fixture",${JSON.stringify(owner)})`).join(",\n")+";\n";
  const first=rows[0];
  sql+=`INSERT INTO virtual_machines (emulator_type,vm_name,execution_model,visibility,display_name,description,registered_by_user_id) `+
    `VALUES ("pcjs","Synthetic legacy browser VM","browser","private","Synthetic legacy browser VM",`+
    `"Metadata-only preservation fixture",${JSON.stringify(owner)});\n`;
  sql+=`INSERT INTO browser_vms (emulator_type,vm_name,owner_user_id) VALUES `+
    `("pcjs","Synthetic legacy browser VM",${JSON.stringify(owner)});\n`;
  sql+=`INSERT INTO browser_vm_hardware (emulator_type,vm_name,profile_id,revision,tuple_id,disk_template_id,creation_sha256) `+
    `VALUES ("pcjs","Synthetic legacy browser VM",${JSON.stringify(first.profileId)},${first.revision},`+
    `${JSON.stringify(first.tupleId)},NULL,REPEAT("a",64));\n`;
  sql+=`INSERT INTO browser_vm_construction_binding (emulator_type,vm_name,profile_id,revision,tuple_id,definition_digest) `+
    `VALUES ("pcjs","Synthetic legacy browser VM",${JSON.stringify(first.profileId)},${first.revision},`+
    `${JSON.stringify(first.tupleId)},UNHEX(${JSON.stringify(first.definitionDigest)}));\n`;
  process.stdout.write(sql);
' >"$root/state/seed.sql"
db_sql <"$root/state/seed.sql"

media_id=$(random_uuid)
floppy_sha=$(ADMIN_PASSWORD=$admin_password SETUP_RESPONSE=$setup_response MEDIA_ID=$media_id node --input-type=module -e '
  import { createHash } from "node:crypto";
  const {cookie,csrfToken}=JSON.parse(process.env.SETUP_RESPONSE);
  const bytes=Buffer.alloc(368640);bytes.write("Synthetic MOON persistent floppy");
  const sha=createHash("sha256").update(bytes).digest("hex");
  const save={media:{kind:"personal-floppy",id:process.env.MEDIA_ID,label:"Synthetic floppy",
    chs:[40,2,9,512],provenance:{kind:"blank"}},sha256:sha,expected:null,attempt:crypto.randomUUID()};
  const res=await fetch(`http://127.0.0.1:35625/api/v1/browser/personal-media/${process.env.MEDIA_ID}`,
    {method:"PUT",headers:{origin:"https://app.cumulative.invalid:4443",cookie,"x-csrf-token":csrfToken,
      "content-type":"application/octet-stream","x-emucat-media-save":Buffer.from(JSON.stringify(save)).toString("base64url")},
      body:bytes});
  if(!res.ok)throw Error(`Floppy save failed: ${res.status}`);
  process.stdout.write(sha);
')
unset setup_token setup_response
test "$(db_sql -BN -e 'SELECT COUNT(*) FROM browser_construction_qualification_reviews')" = 20
test "$(db_sql -BN -e 'SELECT COUNT(*) FROM browser_vm_construction_binding')" = 1

candidate_stage=$(mktemp -d)
git --git-dir="$root/source.git" update-ref refs/heads/main "$target" "$baseline"
git --git-dir="$root/source.git" archive "$target" | tar -xf - -C "$candidate_stage"
EMUCAT_DEPLOY_CONFIG=$root/config/deploy.env "$candidate_stage/deploy/bin/emucatctl" install
ctl=$root/tooling/bin/emucatctl
grep -q -- '--cumulative-bundle' "$ctl"
printf '%s\n' "$admin_password" |
  SUDO_USER=owner "$ctl" update --yes --expect "$target" --admin owner --password-stdin \
    --cumulative-bundle /inputs/cumulative-bundle.json --restore-image mariadb:10.11.14 \
    --allow-infrastructure --persistent-storage-change

test "$(db_sql -BN -e 'SELECT version FROM schema_migrations WHERE finished_at IS NOT NULL ORDER BY version DESC LIMIT 1')" = 0040_generated_hardware_revisions
verify_migration_checksums "$candidate_stage/apps/api/migrations"
test "$(db_sql -BN -e 'SELECT COUNT(*) FROM browser_construction_qualification_reviews')" = 64
test "$(db_sql -BN -e "SELECT COUNT(*) FROM browser_construction_qualification_reviews WHERE archive_digest=UNHEX('c0786cc3333b10fbb2d10d599cd952272dafcf67c5f786386fa01310d830048c')")" = 44
test "$(db_sql -BN -e 'SELECT COUNT(*) FROM browser_vm_construction_binding')" = 1
test "$(db_sql -BN -e "SELECT COUNT(*) FROM virtual_machines WHERE vm_name LIKE 'Synthetic %'")" = 4
test "$(db_sql -BN -e 'SELECT COUNT(*) FROM firmware_library_assets')" -gt 0
test "$(find "$root/data/browser-media/persistent/committed" -name '*.raw' -exec sha256sum {} \; | cut -d' ' -f1)" = "$floppy_sha"
grep -qx 'Synthetic deployment fixture' "$root/data/media/cumulative-fixture.txt"
grep -qx 'Synthetic note fixture' "$root/data/notes/qemu/cumulative-fixture.md"

operation=$(node -p 'require(process.argv[1]).operationId' "$root/state/current-release.json")
"$ctl" deployment-report "$operation" | node -e '
  const r=JSON.parse(require("node:fs").readFileSync(0,"utf8"));
  if(r.overallStatus!=="completed"||r.from!==process.argv[1]||r.target!==process.argv[2]||
     r.installedCommit!==r.target||r.runningCommit!==r.target||
     r.schemaBefore!=="0032_browser_server_media"||r.schemaAfter!=="0040_generated_hardware_revisions"||
     r.qualifications!=="44"||r.restoreVerified!=="true"||!r.backup||r.errors.length)process.exit(1);
  console.log(JSON.stringify(r,null,2));
' "$baseline" "$target"

report="$root/state/operations/$operation.report.json"
backup=$(node -p 'require(process.argv[1]).backup' "$report")
backup_base=${backup%.sql.gz}
for file in "$root/backups/$backup" "$root/backups/$backup_base.browser-media.tar.gz" "$root/backups/$backup_base.app-media.tar.gz"; do
  [[ -s $file ]] || { echo "Missing matched backup member: $file" >&2; exit 1; }
done
[[ -s $root/backups/$backup_base.browser-media.ndjson &&
   -s $root/backups/$backup_base.sha256 ]]
(cd "$root/backups" && sha256sum --check --strict -- "$backup_base.sha256")
gzip -t -- "$root/backups/$backup" "$root/backups/$backup_base.browser-media.tar.gz" \
  "$root/backups/$backup_base.app-media.tar.gz"
docker stop $(docker ps -q --filter "label=com.docker.compose.project=$project") >/dev/null
db_root -e "DROP DATABASE emucat; CREATE DATABASE emucat; GRANT ALL PRIVILEGES ON emucat.* TO 'emucat'@'%'"
gzip -dc "$root/backups/$backup" | db_sql
mv "$root/data/browser-media" "$root/state/browser-media-after"
mkdir -m 0755 "$root/data/browser-media"
tar -xzf "$root/backups/$backup_base.browser-media.tar.gz" -C "$root/data/browser-media"
for path in storage notes; do
  if [[ -e $root/data/$path ]]; then mv "$root/data/$path" "$root/state/$path-after"; fi
done
tar -xzf "$root/backups/$backup_base.app-media.tar.gz" -C "$root/data"
chown -R 1413:1413 "$root/data"
verify_migration_checksums "$stage/apps/api/migrations"
"$ctl" rollback-app --to "$baseline" --yes
test "$(db_sql -BN -e 'SELECT version FROM schema_migrations WHERE finished_at IS NOT NULL ORDER BY version DESC LIMIT 1')" = 0032_browser_server_media
test "$(db_sql -BN -e 'SELECT COUNT(*) FROM browser_construction_qualification_reviews')" = 20
test "$(db_sql -BN -e 'SELECT COUNT(*) FROM browser_vm_construction_binding')" = 1
test "$(db_sql -BN -e "SELECT COUNT(*) FROM virtual_machines WHERE vm_name LIKE 'Synthetic %'")" = 4
test "$(find "$root/data/browser-media/persistent/committed" -name '*.raw' -exec sha256sum {} \; | cut -d' ' -f1)" = "$floppy_sha"
grep -qx 'Synthetic deployment fixture' "$root/data/media/cumulative-fixture.txt"
grep -qx 'Synthetic note fixture' "$root/data/notes/qemu/cumulative-fixture.md"
"$ctl" status
printf 'Managed cumulative update, exact 44-scope publication, matched restore and 0032 rollback passed.\n'
