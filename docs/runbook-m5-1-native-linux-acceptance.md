# Runbook: M5.1 Stage A — native Linux acceptance of the M5.1 candidate

Stage A decides whether the M5.1 candidate may go to MARS. It runs the production API image's container acceptance,
the Linux API regression and the Linux browser acceptance **on a native Linux Docker host**, from the exact candidate
source. It never touches a deployment. Stage B (updating MARS) is [runbook 0066](runbook-0066-mars.md), section 3, and
is run only after this stage has passed for the same commit.

Docker Desktop runs (Windows or macOS) are **not** Stage A evidence: they are useful smoke runs, nothing more.

Nothing below was run by the M5.1 implementation session. It is written to be run by the owner, or on the owner's
explicit authorization, on a host the owner chooses.

## A. Scope and decisions

| Stage A answers                                                                    | Where       |
| ---------------------------------------------------------------------------------- | ----------- |
| Does the production API image pass the container acceptance on native Linux?       | Section I   |
| Do the lint, type checks and full test suites pass on Linux from the exact source? | Section J.1 |
| Does the VMDK browser acceptance pass in Linux Chromium?                           | Section J.2 |

Stage A **passes** only if all three pass on the same candidate commit. The owner records the decision (section L).

Not part of Stage A: updating MARS or MOON, changing a deployment, a firewall, a reverse proxy, credentials or
application configuration, raising a limit, lowering a threshold, or the declined robustness gate (which stays open).

## B. Authorization and boundaries

- Run only with the owner's authorization for this host and this candidate.
- **On the MARS host** (allowed, subject to section C's isolation checks): use only the names, network and ports
  below. Never use the Compose project `emucat`, its containers (`emucat-api-1`, `emucat-web-1`), its networks, its
  volumes, `/opt/emucat`, `emucatctl` or the production database. Never stop, restart or update anything that runs
  there. If an isolation check fails, stop: do not work around it.
- The test SFTP server listens on **one** address (the acceptance network's gateway). It refuses `0.0.0.0` and `::`.
- No firewall rule is changed. If the host's firewall drops traffic from the acceptance network to its gateway, the
  preflight fails: stop and report; a rule for this host is the owner's decision, outside this runbook.
- Private fixtures (the owner's OVAs) are placed on the host by the owner, as read-only copies, never the only copy.
  They are never committed, uploaded elsewhere or modified.
- Logs never contain keys, passwords or guest-file contents; do not add any.

## C. Host prerequisites and isolation checks

Required: Linux x86-64 with Docker Engine 24+ (BuildKit, `--add-host …:host-gateway`), Git, Node.js 22.22.x with
Corepack (pnpm 12.10.1 from `packageManager`), Rust stable with `cargo` (for the agent's tests), `ssh-keygen`,
Chromium (for J.2), `jq`, `sha256sum`. Free: at least 4 GiB of memory beyond what already runs, and 20 GB of disk.

```bash
docker version --format '{{.Server.Version}}'
docker info --format '{{.OperatingSystem}} {{.KernelVersion}} cgroup v{{.CgroupVersion}}'
node --version && corepack --version && cargo --version && chromium --version && jq --version
free -m && df -h "$HOME"
```

`OperatingSystem` must not be "Docker Desktop". cgroup v2 is expected (the harness reads `memory.peak`).

Isolation (on MARS, and anywhere else something else runs):

```bash
docker ps --format '{{.Names}}' | grep -E '^emucat-m51-' && echo "STOP: names in use" || echo "names free"
docker network ls --format '{{.Name}}' | grep -x emucat-m51 && echo "STOP: network exists" || echo "network free"
ip -4 route | grep -F 172.31.251. && echo "STOP: subnet in use" || echo "subnet free"
ss -ltn | grep -E ':(33351)\b' && echo "STOP: port in use" || echo "port free"
```

If the subnet is taken, choose another private `/24` that no route uses and use it everywhere below.

## D. Variables

Set once per shell. `CANDIDATE` is the full 40-character commit the owner names (the M5.1 completion report gives the
candidate pushed to `develop`).

```bash
export CANDIDATE=<full 40-character commit>
export WORK="$HOME/emucat-m51-stage-a"
export RUN="$(date -u +%Y%m%dT%H%M%SZ)"
export EVIDENCE="$WORK/evidence/$RUN"           # one directory per run: never reuse or overwrite
export NET=emucat-m51 SUBNET=172.31.251.0/24 GATEWAY=172.31.251.1
export DBC=emucat-m51-db DB_PORT=33351          # the disposable test database, published on loopback only
export IMAGE="emucat-api:m51-${CANDIDATE:0:12}"
mkdir -p "$WORK" "$EVIDENCE"
```

## E. Exact source

```bash
git clone --no-checkout https://github.com/<owner>/emucat.git "$WORK/src"   # or: git -C "$WORK/src" fetch origin
cd "$WORK/src"
git fetch origin develop
git checkout --detach "$CANDIDATE"
test "$(git rev-parse HEAD)" = "$CANDIDATE" && test -z "$(git status --porcelain)" && echo "exact source"
git log -1 --format='%H %cI %s' | tee "$EVIDENCE/source.txt"
corepack enable && pnpm install --frozen-lockfile
```

Any difference from `CANDIDATE`, or any local change, stops Stage A.

## F. Production image from the exact source

The build context is `git archive` of the candidate: nothing untracked can enter it.

```bash
export BUILD_TIME="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
git archive --format=tar "$CANDIDATE" | docker build -f deploy/docker/api.Dockerfile --target verify - \
  2>&1 | tee "$EVIDENCE/image-verify.log"
git archive --format=tar "$CANDIDATE" | docker build -f deploy/docker/api.Dockerfile --target runtime \
  --build-arg EMUCAT_COMMIT="$CANDIDATE" --build-arg EMUCAT_BUILD_TIME="$BUILD_TIME" -t "$IMAGE" - \
  2>&1 | tee "$EVIDENCE/image-runtime.log"
docker image inspect "$IMAGE" --format \
  'id={{.Id}} rev={{index .Config.Labels "org.opencontainers.image.revision"}} created={{index .Config.Labels "org.opencontainers.image.created"}}' \
  | tee "$EVIDENCE/image.txt"
```

The `verify` build must finish; `rev=` must equal `CANDIDATE`.

## G. Acceptance network and disposable database

A dedicated bridge network. The database is reachable from the API container by name on that network, and from the
test process on the host on loopback only.

```bash
docker network create --driver bridge --subnet "$SUBNET" --gateway "$GATEWAY" "$NET"
umask 077; openssl rand -hex 24 > "$WORK/db-root-password"
docker run -d --name "$DBC" --network "$NET" -p "127.0.0.1:${DB_PORT}:3306" \
  -e MARIADB_ROOT_PASSWORD_FILE=/run/secrets/root --tmpfs /var/lib/mysql \
  -v "$WORK/db-root-password:/run/secrets/root:ro" \
  mariadb:11.8 --character-set-server=utf8mb4 --collation-server=utf8mb4_uca1400_ai_ci \
  --default-time-zone=+00:00 --max-connections=400
until docker exec "$DBC" healthcheck.sh --connect --innodb_initialized; do sleep 2; done
export MARIADB_ROOT_PASSWORD="$(cat "$WORK/db-root-password")"   # never echo it
```

## H. Environment for the harness, and preflight

```bash
export EMUCAT_TEST_SFTP_HOST="$GATEWAY"        # the test repository listens only here
export EMUCAT_CONTAINER_NETWORK="$NET"
export EMUCAT_CONTAINER_DB_HOST="$DBC" EMUCAT_CONTAINER_DB_PORT=3306
export EMUCAT_CONTAINER_SFTP_HOST="$GATEWAY"   # also the name in the container's known_hosts
export EMUCAT_CONTAINER_IMAGE="$IMAGE"
```

The harness's own preflight runs before any load, from inside the API container: `GET /api/v1/ready` must report
`database: ok` and `migrations: ok`, and Test Server Connection on the test repository must pass every step,
including the SSH host-key check against `known_hosts`. Its record is the `preflight` section of the result, and the
line `PREFLIGHT …` in the test output. If it fails, the run stops before the timed workload: keep the evidence, fix
nothing in the product, and report (most often: the host firewall drops `NET` → `GATEWAY`, section B).

A quick manual check of the same paths, before the long run, is allowed:

```bash
docker run --rm --network "$NET" --entrypoint sh "$IMAGE" -c \
  "node -e \"require('net').connect(3306,'$DBC').on('connect',()=>{console.log('db tcp ok');process.exit(0)}).on('error',e=>{console.log('db',e.code);process.exit(1)})\""
```

## I. Container acceptance

Real OVAs (optional but expected for M5): the owner's read-only copies, with a representative guest file each. Record
their SHA-256 before and after.

```bash
export XENIX_OVA=/path/to/copy/Xenix_386.ova XP_OVA="/path/to/copy/Windows XP ITA SP3 (x86).ova"
sha256sum "$XENIX_OVA" "$XP_OVA" | tee "$EVIDENCE/ova-before.sha256"
export EMUCAT_CONTAINER_REAL_OVA="$XENIX_OVA::Xenix 386-disk001.vmdk::p1::IO.SYS::<IO.SYS sha256>;$XP_OVA::Windows XP ITA SP3 (x86)-disk001.vmdk::p1::ntldr::<ntldr sha256>"
```

The guest-file hashes are those of the assessment's independent references (`xenix-independent-fat.json`,
`xp-7zip-ntfs.json`); without the last three fields an OVA is reopen-only. Then the run:

```bash
cd "$WORK/src"
EMUCAT_CONTAINER_STRESS=1 EMUCAT_CONTAINER_STRESS_MINUTES=15 \
EMUCAT_CONTAINER_STRESS_OUT="$EVIDENCE/container-stress.json" \
EMUCAT_CONTAINER_LOGS_OUT="$EVIDENCE/container-logs.txt" EMUCAT_CONTAINER_NODE_REPORT=1 \
pnpm --filter @emucat/api exec vitest run test/disk-container-stress.test.ts 2>&1 | tee "$EVIDENCE/container-stress.txt"
sha256sum "$XENIX_OVA" "$XP_OVA" | tee "$EVIDENCE/ova-after.sha256"
diff "$EVIDENCE/ova-before.sha256" "$EVIDENCE/ova-after.sha256" && echo "OVAs unchanged"
```

It takes about 25 minutes. It runs the image with Compose's hardening and its **1 GiB** limit, unchanged.

**Pass**, all of (the test asserts them; the JSON records them even when it fails):

| Criterion                         | Where in `container-stress.json`                                             |
| --------------------------------- | ---------------------------------------------------------------------------- |
| Preflight passed                  | `preflight.database`, `preflight.repository.ok`                              |
| Zero unexpected outcomes          | `requests.unexpected` = 0                                                    |
| Mostly served: `ok > 4 × refused` | `requests.ok`, `requests.refused` (strictly greater; the threshold is fixed) |
| No OOM, no restart, ready always  | `container`, readiness probes failed = 0                                     |
| Every disk reopened, hashes match | `afterSummary`: `reopened` = disks; `guestHashesExecuted` = `…Configured`    |
| Nothing written                   | `diskless` (samples and `docker diff`; see the note below)                   |
| OVAs unchanged                    | `ova-before.sha256` equals `ova-after.sha256`                                |

`requests.ok` counts every successful request the harness made, control-plane calls included (catalog, preparation
start and polls, the post-workload summaries and downloads), not only disk reads; `refused` counts `503 *_busy`.

On failure, `connections.failedAttempts` lists each repository connection the API logged as not completed, with how
far it got and, where the source port matches, the test repository's own record of it; `connections.failedRequests`
lists each `502` with its request id. On a native bridge the ports match; report both lists.

The diskless check samples `/tmp` every second and takes `docker diff` at the end: it shows what was written and kept,
not a file written and removed between samples.

**Repeat rule.** If it passes with `requests.ok / requests.refused` below 4.4, or with any other measure within 10 %
of its limit, run section I again (a new `RUN`, section D) and keep both. Stage A needs every repeated run to pass.
Keep every run, failed or passed; never delete or overwrite one.

## J. Linux regression and browser acceptance

### J.1 Full regression from the exact source

```bash
cd "$WORK/src"
export DB_HOST=127.0.0.1 EMUCAT_TEST_SFTP_HOST=127.0.0.1
pnpm lint 2>&1 | tee "$EVIDENCE/lint.txt"
pnpm check 2>&1 | tee "$EVIDENCE/check.txt"
pnpm build:contracts
for p in contracts deployer web api; do pnpm --filter "@emucat/$p" test 2>&1 | tee "$EVIDENCE/test-$p.txt"; done
cargo test --manifest-path agent/Cargo.toml 2>&1 | tee "$EVIDENCE/test-agent.txt"
```

Known on Linux: clippy `-D warnings` reports `process::same_image` as unused
([testing](testing.md#known-environment-limitations)); record it, it is not an M5.1 regression. Run the suites one at
a time: running them together on one machine has caused UI tests to time out (M5.1 report, section 7).

### J.2 Browser acceptance in Linux Chromium

```bash
export EMUCAT_BROWSER_PATH="$(command -v chromium || command -v chromium-browser)"
pnpm --filter @emucat/api exec vitest run --config e2e/vitest.config.ts e2e/disk-vmdk.e2e.test.ts \
  2>&1 | tee "$EVIDENCE/browser-vmdk-chromium.txt"
pnpm --filter @emucat/web test:browser 2>&1 | tee "$EVIDENCE/browser-web-chromium.txt"
```

`disk-vmdk.e2e.test.ts` must pass 5 of 5, including the virtual capacity on every Disk overview.

## K. Evidence

Keep `$EVIDENCE` whole: `source.txt`, `image*.log`, `image.txt`, `container-stress.{json,txt}`, `container-logs.txt`,
`ova-*.sha256`, `lint.txt`, `check.txt`, `test-*.txt`, `browser-*.txt`. Add `host.txt`:

```bash
{ uname -a; docker version --format '{{.Server.Version}}'; docker info --format '{{.OperatingSystem}}'; nproc; free -m; } > "$EVIDENCE/host.txt"
```

The evidence contains no password and no guest file. Do not commit it to the repository.

## L. Cleanup and decision

Remove only what this runbook created:

```bash
docker rm -f "$DBC"
docker network rm "$NET"
shred -u "$WORK/db-root-password" 2>/dev/null || rm -f "$WORK/db-root-password"
docker image rm "$IMAGE"    # optional: keep it if Stage B will follow, to compare image IDs
```

The harness removes its own API container, database user and directories. Then the owner records, in the evidence
directory and the M5.1 follow-up:

| Decision                       | Value                                                   |
| ------------------------------ | ------------------------------------------------------- |
| Candidate                      | `CANDIDATE`, image ID and OCI revision                  |
| Container acceptance (I)       | Pass / fail, with every run listed                      |
| Linux regression (J.1)         | Pass / fail, with counts                                |
| Linux browser acceptance (J.2) | Pass / fail                                             |
| Stage A                        | **Pass** only if all three pass; otherwise **fail**     |
| Stage B authorized             | Owner's decision, only after a pass, for this candidate |
