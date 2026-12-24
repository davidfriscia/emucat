# Deploying EmuCat on a Linux server

For the [C1b-R1 Emulator Library update](native-emulation/c1/c1b-r1-mars-rollout.md), the existing SSH key,
`known_hosts`, transfer staging budget and relay ingress apply. Backups scoped to `archives/` will not cover
`emulator-packages/`; retain a matched database and repository checkpoint for both namespaces.

This guide prepares a Linux server to run EmuCat in Docker, with the server's existing MariaDB, and to
update it on demand from a fixed Git branch. Two servers use the same mechanism:

| Host     | Role       | Branch    | Address                         | Updates from Admin     |
| -------- | ---------- | --------- | ------------------------------- | ---------------------- |
| **MARS** | test       | `develop` | `https://emucat-test.dfri.info` | enabled                |
| **MOON** | production | `main`    | `https://emucat.dfri.info`      | enabled (owner policy) |

Everything EmuCat keeps on a server lives under **`/opt/emucat`**, with the same layout on every host.
Nothing in the configuration depends on a host's name: the MARS and MOON values are examples, all of them
configurable.

Nothing here has been run on MARS or MOON yet. The steps were exercised against disposable hosts and
containers only (see [Testing](#testing-this-tooling)).

For optional browser construction on MARS, see the [B5 release and acceptance gates](browser-emulation/b4-r1/b5/mars-deployment-runbook.md).
`emucatctl export-browser-construction` writes a private, read-only reconciliation census from the
running API. Import and runtime availability do not qualify a VM.

**The GitHub side is set up by hand.** This repository contains no workflow, runner or webhook, and the
tooling never creates a repository, a branch or a remote. Before installing, create the GitHub repository,
push `main`, create `develop`, and add a **read-only deploy key** for each server. There is no GitHub
Actions, no container registry and no push-triggered deployment: images are built on the server itself.

## Contents

1. [Architecture](#1-architecture)
2. [Host prerequisites](#2-host-prerequisites)
3. [External MariaDB](#3-external-mariadb)
4. [Database bootstrap](#4-database-bootstrap)
5. [Configuration files and environment variables](#5-configuration-files-and-environment-variables)
6. [Docker images](#6-docker-images)
7. [Docker Compose](#7-docker-compose)
8. [First installation](#8-first-installation)
9. [The deployment service](#9-the-deployment-service)
10. [Updating from the command line](#10-updating-from-the-command-line)
11. [Updating from Admin › Application Updates](#11-updating-from-admin--application-updates)
12. [Backups and recovery](#12-backups-and-recovery)
13. [Rolling back, and its limits](#13-rolling-back-and-its-limits)
14. [The external reverse proxy](#14-the-external-reverse-proxy)
15. [WebSocket](#15-websocket)
16. [MARS](#16-mars)
17. [MOON](#17-moon)
18. [Disabling updates in production](#18-disabling-updates-in-production)
19. [Security boundaries](#19-security-boundaries)
20. [Troubleshooting](#20-troubleshooting)

## 1. Architecture

```
 browser / agents ──HTTPS──▶ external reverse proxy (TLS, not in this repository)
                                   │ HTTP, EMUCAT_BIND_ADDRESS:EMUCAT_HTTP_PORT
                                   ▼
  ┌────────────── Docker (deploy/compose.yaml, no MariaDB) ───────────────┐
  │  web  (nginx, UID 101)  ── edge network (published port) ─────────────│
  │    │  /            the single-page app                                │
  │    │  /api/        REST and the agent WebSocket                       │
  │    ▼  internal network (no outside access)                            │
  │  api  (Fastify, UID 1000)  ── database network ──▶ host.docker.internal│
  └────┬───────────────────────────────┬──────────────────────────────────┘
       │ bind: media directory         │ bind (read-only): /run/emucat-deployer
       ▼                               ▼  deployer.sock, HTTP + bearer token
  /opt/emucat/data/media         emucat-deployer.service (systemd, emucat-deploy)
                                       │ runs the root-owned emucatctl
                                       ▼
                         git mirror · docker build · migrate · compose up
                         MariaDB on the host (127.0.0.1:3306): emucat-db
```

- **Two application containers,** `api` and `web`, from images built on the server and tagged by commit
  (`emucat-api:<commit>`, `emucat-web:<commit>`). The API port is never published; only the web
  container listens, on the address the external proxy uses.
- **MariaDB stays on the host.** The API reaches it through `host.docker.internal`, mapped to Docker's host
  gateway. Compose has no database service.
- **`emucatctl`** is the one deployment tool, used by people on the command line and by the deployment
  service. It deploys only the configured branch.
- **The deployment service** (`apps/deployer`) is a small Node.js process run by systemd, outside Docker,
  listening on a Unix socket only. The API asks it, over that socket, for status and to start an update.
  It accepts nothing but fixed operations, and it keeps the state of every update on disk.

Host layout after installation. `emucatctl init` and `install` create all of it with these owners and
modes, and every `install` puts those of the directories and of `config/` back:

```
/opt/emucat/                 root:root                    0755
├── tooling/                 root:root                    0755  bin/emucatctl, systemd/ (the unit template) and
│                                                               deployer/: the deployment service, compiled to JavaScript
├── repo.git/                emucat-deploy:emucat-deploy  0750  bare mirror of the one configured branch
├── releases/                emucat-deploy:emucat-deploy  0750  each release's compose.yaml and migration list
├── config/                  root:emucat-deploy           0750
│   ├── deploy.env           root:emucat-deploy           0640  how this host deploys (branch, address, port)
│   ├── app.env              root:emucat-deploy           0640  the API's environment, including DB_PASSWORD
│   ├── deployer.token       root:emucat-socket           0640  shared secret of the API and the deployment service
│   ├── deploy_key           emucat-deploy:emucat-deploy  0600  read-only GitHub deploy key (and deploy_key.pub)
│   ├── known_hosts          root:emucat-deploy           0640  the verified host key of github.com
│   └── repository-ssh/      david:david (1000:1000)      0711  the server's own repository key (decision 0055):
│                                                               id_ed25519 (0600), known_hosts, optional passphrase;
│                                                               mounted read-only at /run/secrets/repository-ssh
├── state/                   emucat-deploy:emucat-deploy  0750  current release, operations and logs, lock
│   ├── operations/                                       0750  one .events and one .log file per update
│   ├── builds/                                           0750  temporary source exports during an update
│   └── home/                                             0700  the deployment account's home (Docker, Git)
├── data/                    root:root                    0755
│   ├── media/               david:david (1000:1000)      0750  screenshots and other media (persistent)
│   ├── notes/               david:david (1000:1000)      0750  per-VM Markdown notes (persistent)
│   └── transfers/           david:david (1000:1000)      0750  relay and clone staging (decision 0055); temporary
└── backups/                 emucat-deploy:emucat-deploy  0750  database dumps, 0640 each
```

Only two things are outside `/opt/emucat`, both deliberately:

| Path                                          | Owner                              | Why there                                     |
| --------------------------------------------- | ---------------------------------- | --------------------------------------------- |
| `/etc/systemd/system/emucat-deployer.service` | `root` 0644                        | systemd only loads units from its search path |
| `/run/emucat-deployer/`                       | `emucat-deploy:emucat-socket` 0750 | The socket (0660); transient, made by systemd |

The unit is a real file written by `install` (not a link), and what it runs is in
`/opt/emucat/tooling`. There are no EmuCat files in `/etc/emucat`, `/srv` or `/var/backups`, and nothing
needs to exist outside `/opt/emucat` before installing.

## 2. Host prerequisites

- A 64-bit Linux distribution with systemd (Debian 12 or Ubuntu 24.04 are the reference).
- **Docker Engine 24 or later** with the Compose v2 plugin (`docker compose version`) and BuildKit
  (`docker buildx version`, package `docker-buildx-plugin`).
- **Node.js 22** on the host, for the deployment service. Any build of it will do, the distribution's own
  `nodejs` package included: `install` compiles the service to plain JavaScript in a container, so the host
  needs no TypeScript support, no global npm packages and no `node_modules`. The containers bring their
  own Node.js.
- `git`, `flock` and `runuser` (util-linux), `curl`, `gzip`, and the MariaDB client tools `mariadb` and
  `mariadb-dump` (package `mariadb-client`).
- Host MariaDB already running. MOON retains its Ubuntu **10.11.14** installation;
  [release compatibility](browser-emulation/production/mariadb-10-11-validation.md)
  was exercised on 10.11.14, with earlier disposable results on 11.4.14 and 11.8.9.
  This is not blanket qualification of earlier patches or newer major versions.
- An external reverse proxy terminating TLS, on the host or on another machine.
- About 4 GB of free disk for images and build cache, plus the media and backups.

Accounts, created once by root:

```bash
groupadd --system emucat-socket
useradd --system --user-group --no-create-home --home-dir /opt/emucat/state/home \
  --groups docker,emucat-socket --shell /usr/sbin/nologin emucat-deploy
```

`emucat-deploy` is in the `docker` group, **which is equivalent to root on this host**. No person logs in
as it. Its home is inside the layout and is created by `emucatctl init`, so `useradd` creates no directory.
`emucat-socket` exists only so that the API container (by GID) and the deployment service share the
socket.

**The application account** is an existing unprivileged host account, `david:david` (UID/GID 1000:1000)
on the homelab servers, set by `EMUCAT_APP_USER` and `EMUCAT_APP_GROUP`. The API container runs with its
IDs and it owns `data/media`; there is no separate EmuCat application account. It needs no group
membership and must **not** be added to `emucat-socket` or made `emucat-deploy`: the container joins the
socket group by GID on its own (`group_add`), so on the host only the deployment account and that one
container can use the socket and read the token. `emucatctl check` verifies this.

## 3. External MariaDB

The API container connects to MariaDB on the host through Docker's host gateway. MariaDB must listen on an
address the containers can reach **without being exposed to the network**:

- In the server configuration (for example `/etc/mysql/mariadb.conf.d/60-emucat.cnf`):

  ```ini
  [mysqld]
  # Loopback for the host itself, and the Docker host gateway for the containers.
  bind-address = 0.0.0.0
  ```

  then restrict it with the firewall: allow TCP 3306 from `127.0.0.1` and from the database network
  (`EMUCAT_DATABASE_SUBNET`, `172.31.252.0/24` by default), and drop it from everything else. For example,
  with nftables:

  ```
  table inet filter {
    chain input {
      tcp dport 3306 iifname "lo" accept
      tcp dport 3306 ip saddr 172.31.252.0/24 accept
      tcp dport 3306 drop
    }
  }
  ```

  Docker's own iptables rules do not apply to connections to the host itself, so this rule is what keeps
  MariaDB private. Check from another machine that port 3306 is closed.

- `emucatctl` (backups, checks) connects from the host to `EMUCAT_HOST_DB_HOST` (`127.0.0.1`).
- The character set is `utf8mb4` with `utf8mb4_uca1400_ai_ci`, set by the bootstrap below.

Other databases on the server are never touched: the application account can only see `emucat-db`.

## 4. Database bootstrap

Once per server, as a MariaDB administrator (already done on MARS and MOON; skip this there):

```bash
openssl rand -base64 33          # the new DB_PASSWORD; it goes into /opt/emucat/config/app.env
sed "s/CHANGE_ME/<password>/" deploy/sql/bootstrap.sql | sudo mariadb
```

[`deploy/sql/bootstrap.sql`](../deploy/sql/bootstrap.sql) creates database `emucat-db` and account
`'emucat-usr'@'%'` with all privileges **on that database only** (no `*.*`, no `GRANT OPTION`, no `FILE`,
no `SUPER`). It uses `IF NOT EXISTS` and drops nothing, so running it again is harmless. It creates no
tables: the schema comes from the migrations, applied by `emucatctl update` as a controlled step.

The application never uses the root account, and nothing in this tooling resets, drops or recreates the
database.

## 5. Configuration files and environment variables

Two files in `/opt/emucat/config`, never committed. `emucatctl init` creates both from the examples
when they are missing and never overwrites them. Both are literal `KEY=VALUE` lines: no quotes, no
variables. They are parsed as data, never sourced by a shell.

**`deploy.env`**: how the host deploys. Starts from
[`deploy/config/deploy.env.example`](../deploy/config/deploy.env.example) (test server, MARS values) or,
with `init --template`, [`moon.deploy.env.example`](../deploy/config/moon.deploy.env.example) (production).

Managed paths default to `EMUCAT_ROOT`, with the
layout in section 1. `deploy.env` must be `EMUCAT_ROOT/config/deploy.env`; for a root other than
`/opt/emucat`, set `EMUCAT_DEPLOY_CONFIG=<root>/config/deploy.env` when running `emucatctl`. The owner can
put the private Software Library on a separate mounted volume with `EMUCAT_SOFTWARE_LIBRARY_DIR`.
See the [B5d/B5e rollout](browser-emulation/b5d-b5e/rollout.md) for provisioning and recovery. The settings of
the earlier layout (`EMUCAT_APP_ENV_FILE`, `EMUCAT_DEPLOYER_TOKEN_FILE`, `EMUCAT_MEDIA_DIR`,
`EMUCAT_BACKUP_DIR`) are refused, so a stale file cannot point anywhere else.

| Variable                                        | Meaning                                                                        |
| ----------------------------------------------- | ------------------------------------------------------------------------------ |
| `EMUCAT_ENVIRONMENT`                            | Label shown in Application Updates: `test`, `production`                       |
| `EMUCAT_BRANCH`                                 | The only branch this host deploys                                              |
| `EMUCAT_GIT_URL`                                | Repository URL, read-only (SSH with a deploy key recommended). Never a token   |
| `EMUCAT_GIT_SSH_KEY`                            | `/opt/emucat/config/deploy_key` (created by `init`), or empty for public HTTPS |
| `EMUCAT_PUBLIC_URL`                             | Informational                                                                  |
| `EMUCAT_ADMIN_UPDATES_ENABLED`                  | Exactly `true` enables the Install button; anything else disables it           |
| `EMUCAT_ROOT`                                   | `/opt/emucat`; everything persistent is under it                               |
| `EMUCAT_BACKUP_RETENTION_COUNT`                 | `0` keeps every dump; `N` keeps the newest N                                   |
| `EMUCAT_DEPLOY_USER`, `EMUCAT_SOCKET_GROUP`     | The accounts from section 2                                                    |
| `EMUCAT_APP_USER`, `EMUCAT_APP_GROUP`           | Account the API runs as and that owns the media; `david`, `david` by default   |
| `EMUCAT_SOCKET_DIR`                             | `/run/emucat-deployer`; must match the unit's `RuntimeDirectory`               |
| `EMUCAT_BIND_ADDRESS`, `EMUCAT_HTTP_PORT`       | Where the web container listens for the proxy (MARS: `10.0.0.2`, `8095`)       |
| `EMUCAT_TRUSTED_PROXIES`                        | Addresses whose `X-Forwarded-For` is believed, as the web container sees them  |
| `EMUCAT_*_SUBNET`                               | The four Docker networks; change only on a collision                           |
| `EMUCAT_REPOSITORY_SUBNET`                      | The API's outbound network to repositories, `172.31.251.0/24` by default       |
| `EMUCAT_DB_HOST_GATEWAY`, `EMUCAT_HOST_DB_HOST` | How containers and the host reach MariaDB                                      |
| `EMUCAT_VERIFY`                                 | Run type checks and database-free tests while building                         |
| `EMUCAT_KEEP_RELEASES`                          | Images of this many releases are kept for `rollback-app`                       |
| `EMUCAT_HEALTH_TIMEOUT_SECONDS`                 | How long a new release has to become healthy                                   |

**`app.env`**: the API container's environment. Start from
[`deploy/config/app.env.example`](../deploy/config/app.env.example):

`BROWSER_EMULATION_ENABLED` defaults to `false`. Set `true` only for an explicitly authorized B1 metadata check;
this does not enable execution. The API reads it on startup, and the frontend learns the effective setting from
the same-origin session response. Locally restart the API; in a deployed installation the API **container must be
recreated** to load updated `app.env` (a container restart alone is insufficient). There is no frontend rebuild for
flag changes. See the [B1 runbook and rollback constraints](browser-emulation/b1-completion-report.md#23-mars-integration).

```ini
DB_HOST=host.docker.internal
DB_PORT=3306
DB_NAME=emucat-db
DB_USER=emucat-usr
DB_PASSWORD=<32+ random characters>
PUBLIC_ORIGIN=https://emucat-test.dfri.info
COOKIE_SECURE=true
SETUP_TOKEN=
LOG_LEVEL=info
```

`NODE_ENV`, `API_HOST`, `API_PORT`, `STORAGE_PATH`, `TRUST_PROXY`, `EMUCAT_ENVIRONMENT` and the
deployment-service settings are fixed by `compose.yaml` and override anything in `app.env`.

Variables the API gained in this milestone (all optional outside Docker):

| Variable                                   | Meaning                                                                            |
| ------------------------------------------ | ---------------------------------------------------------------------------------- |
| `EMUCAT_ENVIRONMENT`                       | Environment label (default `development`)                                          |
| `EMUCAT_BUILD_COMMIT`, `EMUCAT_BUILD_TIME` | Baked into the image at build time                                                 |
| `DEPLOYER_SOCKET`, `DEPLOYER_TOKEN_FILE`   | The deployment service. Both or neither; without them updates are "not configured" |

The server's own repository connection and the relay ([decision 0055](decisions/0055-server-repository-access.md)).
The first four are set by `compose.yaml` from `EMUCAT_ROOT/config/repository-ssh` and `data/transfers`; the
`REPOSITORY_SSH_*` paths only when `id_ed25519` exists there when the containers start. The rest go in
`app.env`, optional. Both are read when the API container is created, so provision the key and edit `app.env`
**before** `update`. A change made afterwards takes effect at the next update; to apply it at once, stop the API
(`sudo docker stop emucat-api-1`) and run `update` again: with the API not running it does a complete update of the
same commit (build from cache, backup, no migration, new containers).

| Variable                                 | Default                  | Meaning                                                                     |
| ---------------------------------------- | ------------------------ | --------------------------------------------------------------------------- |
| `REPOSITORY_SSH_PRIVATE_KEY_PATH`        | unset                    | The server's key. Unset: no server connection, no clones, no relay          |
| `REPOSITORY_SSH_KNOWN_HOSTS_PATH`        | unset                    | OpenSSH `known_hosts` with the repositories' host keys. Required with a key |
| `REPOSITORY_SSH_PASSPHRASE_FILE`         | unset                    | A file holding the key's passphrase, if it has one                          |
| `TRANSFER_STAGING_PATH`                  | `var/transfers`          | Staging; `/data/transfers` in the container                                 |
| `REPOSITORY_SSH_CONNECT_TIMEOUT_SECONDS` | `15`                     | TCP and SSH handshake                                                       |
| `REPOSITORY_SSH_REQUEST_TIMEOUT_SECONDS` | `60`                     | One SFTP request without progress                                           |
| `TRANSFER_RELAY_ENABLED`                 | `true`                   | Whether agents may send and fetch archives through the server               |
| `TRANSFER_CHUNK_BYTES`                   | `8388608` (8 MiB)        | One upload request. 256 KiB to 64 MiB; below the proxies' body limits       |
| `TRANSFER_MAX_STAGING_BYTES`             | `107374182400` (100 GiB) | What staging may hold in all                                                |
| `TRANSFER_MIN_FREE_BYTES`                | `2147483648` (2 GiB)     | Free space staging must leave on its file system                            |
| `TRANSFER_MAX_CONCURRENT`                | `4`                      | Relayed transfers and clones at once                                        |
| `TRANSFER_INACTIVITY_TIMEOUT_SECONDS`    | `86400`                  | An idle unfinished transfer is discarded after this                         |
| `TRANSFER_RETENTION_SECONDS`             | `3600`                   | How long a finished transfer's bytes stay, for repeated reads               |

Archive inspection and Archive Explorer ([decision 0056](decisions/0056-archive-explorer.md)). All optional, in
`app.env`; the defaults suit the default 1 GiB API container and need no change. They are read when the API container
is created. Archive Explorer writes nothing to disk and uses neither staging nor `/tmp`.

| Variable                                            | Default               | Meaning                                                                        |
| --------------------------------------------------- | --------------------- | ------------------------------------------------------------------------------ |
| `ARCHIVE_INSPECTION_MAX_ENTRIES`                    | `200000`              | Entries of an archive the server indexes (1 000–500 000)                       |
| `ARCHIVE_INSPECTION_MAX_DIRECTORY_BYTES`            | `67108864` (64 MiB)   | A ZIP central directory read into memory (1–128 MiB)                           |
| `ARCHIVE_INSPECTION_MAX_MANIFEST_BYTES`             | `67108864` (64 MiB)   | The manifest inflated and parsed (1–128 MiB)                                   |
| `ARCHIVE_INSPECTION_MAX_CONCURRENT`                 | `2`                   | Archives indexed at once; more are refused with `inspection_busy`              |
| `ARCHIVE_INSPECTION_TIMEOUT_SECONDS`                | `120`                 | Indexing one archive                                                           |
| `ARCHIVE_CACHE_MAX_INDEXES`                         | `8`                   | Indexes kept in memory (0 keeps none)                                          |
| `ARCHIVE_CACHE_TTL_SECONDS`                         | `600`                 | How long an index is kept                                                      |
| `ARCHIVE_CACHE_MAX_BYTES`                           | `67108864` (64 MiB)   | Estimated weight of the indexes kept; a larger index is used once and not kept |
| `ARCHIVE_PREVIEW_TEXT_BYTES`                        | `262144` (256 KiB)    | Text shown; longer files are shown truncated                                   |
| `ARCHIVE_PREVIEW_HEX_BYTES`                         | `65536` (64 KiB)      | One hex window                                                                 |
| `ARCHIVE_PREVIEW_IMAGE_BYTES`                       | `20971520` (20 MiB)   | An image file previewed                                                        |
| `ARCHIVE_PREVIEW_IMAGE_PIXELS`                      | `16777216`            | Pixels of an image previewed                                                   |
| `ARCHIVE_PREVIEW_PDF_BYTES`                         | `26214400` (25 MiB)   | A PDF previewed                                                                |
| `ARCHIVE_PREVIEW_SEEK_BYTES`                        | `16777216` (16 MiB)   | How far into a deflated (compressed) entry a hex window may start              |
| `ARCHIVE_PREVIEW_MAX_CONCURRENT`                    | `2`                   | Details and previews at once                                                   |
| `ARCHIVE_PREVIEW_MAX_QUEUED`                        | `8`                   | Previews that may wait up to 10 s for a slot; beyond, `preview_busy`           |
| `ARCHIVE_PREVIEW_TIMEOUT_SECONDS`                   | `60`                  | One preview, connection included                                               |
| `ARCHIVE_DOWNLOAD_MAX_BYTES`                        | `104857600` (100 MiB) | One file downloaded on its own; `0` turns single-file downloads off            |
| `ARCHIVE_DOWNLOAD_MAX_CONCURRENT`                   | `2`                   | Single-file downloads at once                                                  |
| `ARCHIVE_DOWNLOAD_MAX_QUEUED`                       | `2`                   | Downloads that may wait up to 10 s for a slot; beyond, `download_busy`         |
| `ARCHIVE_DOWNLOAD_TIMEOUT_SECONDS`                  | `1800`                | One download                                                                   |
| `ARCHIVE_DEFLATE_INDEX_SPACING_MIB`                 | `4`                   | Output between two checkpoints of a large Deflated disk image's index (1–64)   |
| `ARCHIVE_DEFLATE_INDEX_MAX_BYTES`                   | `33554432` (32 MiB)   | One index; a larger one is refused with `disk_index_too_large`                 |
| `ARCHIVE_DEFLATE_INDEX_CACHE_BYTES`                 | `67108864` (64 MiB)   | All indexes kept in memory; at least `ARCHIVE_DEFLATE_INDEX_MAX_BYTES`         |
| `ARCHIVE_DEFLATE_AUTO_PREPARE_MAX_COMPRESSED_BYTES` | `67108864` (64 MiB)   | Images prepared as soon as they are explored; larger ones need Prepare         |

An invalid value (out of its range, not a whole number) stops the API at start with the variable's name in the log;
an empty value means the default. Raising the image, PDF or concurrency limits raises the API's peak memory: keep
`EMUCAT_API_MEMORY_LIMIT` (`deploy.env`, default `1g`) above about four times the largest preview limit times its
concurrency.

Upgrading an existing installation to this release needs `emucatctl install` from the new checkout **before**
`update`: the installed tooling of earlier releases neither creates `data/transfers` and `config/repository-ssh`
nor passes them to Compose. The complete procedure is the [MARS runbook](runbook-0055-mars.md).

## 6. Docker images

Built on the server by `emucatctl update`, from a `git archive` of the exact commit (never a working
tree), and by hand with:

```bash
docker build -f deploy/docker/api.Dockerfile --target runtime \
  --build-arg EMUCAT_COMMIT=$(git rev-parse HEAD) --build-arg EMUCAT_BUILD_TIME=$(date -u +%FT%TZ) \
  -t emucat-api:dev .
docker build -f deploy/docker/web.Dockerfile --target runtime -t emucat-web:dev .
```

- **API** ([`api.Dockerfile`](../deploy/docker/api.Dockerfile)): `deps` (pnpm, frozen lockfile) → `build`
  → `verify` (type checks and database-free tests) → `prod` (`pnpm deploy --prod`, production
  dependencies only) → `runtime` on `node:22-bookworm-slim`, as UID/GID 1000 (Compose sets the IDs
  of `EMUCAT_APP_USER`), with application files owned by root and a health check on
  `/api/v1/ready` and `EMUCAT_BUILD_COMMIT` and OCI revision labels.
- **Web** ([`web.Dockerfile`](../deploy/docker/web.Dockerfile)): Vite build → `verify` → `runtime` on
  `nginxinc/nginx-unprivileged` (UID 101, port 8080). Hashed `/assets/` are cached for a year; the app
  shell is `no-cache`, so a new release reaches browsers on their next load.

`emucatctl` builds the `verify` target first when `EMUCAT_VERIFY=true`, so a release whose checks fail is
never started.

File modes in the images do not depend on the build context. `emucatctl` extracts each release as
`emucat-deploy` under umask 027, so its files arrive as 0640 and its directories as 0750, and `COPY`
keeps those modes. Both Dockerfiles therefore set them: everything under `/app` (migrations included) and
the site and nginx configuration are root-owned, readable and traversable by all, and writable by root
only. `pnpm test:compose` builds from a context exported the same way.

## 7. Docker Compose

[`deploy/compose.yaml`](../deploy/compose.yaml) is the same file on every host; everything that differs is
an environment variable that `emucatctl` passes. It is copied into each release, so a rollback runs the
Compose file it was tested with.

- Services `api` and `web` only. **No MariaDB.**
- Networks: `edge` (the published port), `internal` (`internal: true`, web ↔ api only) and `database` (api
  → host).
- Both containers: read-only root file system, `cap_drop: ALL`, `no-new-privileges`, an init process,
  `tmpfs` for `/tmp`, memory and PID limits. Not privileged.
- The API mounts exactly: `/opt/emucat/data/media` (read-write), `/opt/emucat/data/notes` (read-write, the
  per-VM Markdown notes of [decision 0053](decisions/0053-vm-notes.md)), the socket directory (read-only) and
  `/opt/emucat/config/deployer.token` (a Compose secret). **No Docker socket, no host root, nothing else
  from `config/`.** These paths have no defaults in `compose.yaml`: `emucatctl` always passes them.
- The web container publishes `EMUCAT_BIND_ADDRESS:EMUCAT_HTTP_PORT` and waits for a healthy API.

Do not run `docker compose` by hand against it; use `emucatctl`, which sets the variables and the release.

## 8. First installation

Prerequisites: sections 2 to 4 (packages, the two accounts, MariaDB with the `emucat-db` database and
`emucat-usr` account). Nothing else needs to exist, in `/opt/emucat` or anywhere else.

`init` and `install` run as root **from a copy of the repository** (they install the tooling from it).
Any temporary copy of the branch being installed works; delete it afterwards. From a workstation that can
read the repository:

```bash
git archive --format=tar --prefix=emucat-src/ origin/develop | ssh <server> 'rm -rf ~/emucat-src && tar -x -C ~'
```

Then, on the server:

```bash
cd ~/emucat-src
sudo deploy/bin/emucatctl init        # layout, deploy.env, app.env, token, deploy key; lists what is left
```

`init` creates the whole layout of section 1, writes `config/deploy.env` from
`deploy/config/deploy.env.example` (or `--template <file>`), `config/app.env` from `app.env.example`,
generates `config/deployer.token`, and, when `ssh-keygen` is available and `EMUCAT_GIT_SSH_KEY` is
missing, a new ed25519 deploy key whose public half it prints. It never overwrites an existing file, so it
is safe to run again; it ends with the list of what still has to be filled in:

```bash
sudoedit /opt/emucat/config/deploy.env     # EMUCAT_GIT_URL; review branch, address, port, proxies
sudoedit /opt/emucat/config/app.env        # DB_PASSWORD (section 4); check DB_NAME, DB_USER, PUBLIC_ORIGIN
# GitHub > repository > Settings > Deploy keys: add the printed public key, write access OFF.
ssh-keyscan -t ed25519 github.com | sudo tee /opt/emucat/config/known_hosts >/dev/null
sudo ssh-keygen -lf /opt/emucat/config/known_hosts
#   must print SHA256:+DiY3wvvV6TuJJhbpZisF/zLDA0zPMSvHdkr4UvCOqU; compare with GitHub's published
#   fingerprints (docs.github.com, "GitHub's SSH key fingerprints") before going on.

sudo deploy/bin/emucatctl install     # tooling, mirror, systemd unit; refuses while anything is missing
sudo /opt/emucat/tooling/bin/emucatctl check
sudo /opt/emucat/tooling/bin/emucatctl update --expect "$APPROVED"    # full approved branch tip
rm -rf ~/emucat-src
```

To use an existing deploy key instead, put it at `/opt/emucat/config/deploy_key` before `init` (or
before `install`); its owner and mode are set for you.

`install` is repeatable. It checks the configuration and prerequisites, re-creates any missing
directory and puts owners and modes back. It never changes existing media: a `data/media` not owned by
the application account is handed over only while it is empty, otherwise it just warns. It builds the
deployment service from `deploy/docker/deployer.Dockerfile` (TypeScript compiled to JavaScript with the
lockfile's toolchain, then loaded once with Node's TypeScript support switched off), and only then
replaces `/opt/emucat/tooling` with `emucatctl`, that build and the unit template, owned by root. A failed
build leaves the installed tooling and the running service as they were. It clones the bare mirror of the
configured branch into `repo.git`, writes `/etc/systemd/system/emucat-deployer.service` from the
template, restarts the service (clearing an earlier failed state) and waits up to 30 seconds for it to
answer an authenticated request on its socket; if it does not, `install` fails and points at the journal.

The first `update` builds, backs up the (empty) database, applies all migrations and starts the
containers. Then create the first administrator at the public address: the setup token is `SETUP_TOKEN`
or, when empty, printed by `emucatctl logs api`.

Moving existing media: copy it into `/opt/emucat/data/media` and `chown -R david:david` it (the `EMUCAT_APP_USER:EMUCAT_APP_GROUP` account), while the
application is stopped.

## 9. The deployment service

`emucat-deployer.service` runs `node /opt/emucat/tooling/deployer/main.js` (the compiled service: plain
ES modules with no dependencies besides Node.js) as `emucat-deploy`, group
`emucat-socket` (plus the account's own group, which can read `config/`), with
`HOME=/opt/emucat/state/home`. systemd makes the whole file system read-only to it except `state/`,
`releases/`, `repo.git/` and `backups/`; `config/` and `tooling/` are read-only even to its account. It:

- listens on `/run/emucat-deployer/deployer.sock` only (mode 0660, no TCP port) and requires
  `Authorization: Bearer <deployer.token>` on every request;
- answers `GET /v1/status`, `POST /v1/check`, `POST /v1/updates {expectedCommit, requestedBy}`,
  `GET /v1/operations/:id` and `GET /v1/operations/:id/log`, and nothing else. There is no way to pass a
  command, a branch, a repository or a script;
- starts `emucatctl update --expect <commit>` as a detached process with a fixed environment, so a restart
  of the service never kills an update (`KillMode=process`);
- derives each operation's state from the files `emucatctl` writes under `state/operations/`, so the
  state survives restarts of the API, the service and the browser. An update whose process vanished
  without finishing is reported as **interrupted**, never as successful.

**Sandbox.** The unit keeps systemd's hardening: `NoNewPrivileges`, `PrivateTmp`, `ProtectSystem=strict`
(writable only where `ReadWritePaths` says), `ProtectHome`, `ProtectKernelTunables`,
`ProtectKernelModules`, `ProtectControlGroups`, `RestrictSUIDSGID`, `LockPersonality`,
`RestrictAddressFamilies` and `SystemCallArchitectures=native`. They do not limit what the service can do
through Docker, which is root-equivalent anyway (section 19). They keep the service process itself from
writing outside its directories, changing kernel settings, or creating set-user-ID and set-group-ID files
that could outlive it. `RestrictSUIDSGID=yes` is a seccomp filter that also makes **every** `openat2()`
fail with `ENOSYS`, because a filter cannot read the mode inside `openat2()`'s arguments. GNU tar builds
hardened against CVE-2025-45582 open directories with `openat2()`, and those that do not fall back to
`openat()` then fail with `Cannot open: Function not implemented`. That stopped the deployment of
`198adf9` on MARS. So `emucatctl` exports each release with Git (`read-tree` and `checkout-index` into
`state/builds/<commit>`, with a throwaway index), not with `git archive | tar -x`. It writes the same
files with the same modes (0640 and 0750 under its umask 027). Keep `RestrictSUIDSGID=yes`. Programs that
`emucatctl` runs on the host under this unit must not depend on `openat2()`. What `docker build` runs is
not affected: it runs in the Docker daemon, outside this unit.

After the [B5c.3 bootstrap](browser-emulation/b5c/b5c3-mars-runbook.md), root CLI updates select
the exact approved release's CLI bundle automatically. The program and unit for the deployment
service still use `emucatctl install` from an export of an exact, trusted commit when they change.
Tooling remains root-owned so that the deployment account cannot change what it runs.
The root-operated install keeps existing `app.env`, `deploy.env`, mirror, credentials, data, backups
and release state. It builds and replaces the compiled service and its unit, restarts the unit and
waits for the socket. It does not roll the application containers. Keep a maintenance window free
of deployment operations during install. The application-updates page cannot update host tooling
and older installed tooling cannot reliably advertise whether it is current; check `emucatctl help`
against the release instructions. Do not run `init` again on an existing host.

## 10. Updating from the command line

Use the **full approved tip** of this host's configured branch. The only ordinary deployment command is:

```bash
sudo /opt/emucat/tooling/bin/emucatctl update --expect "$APPROVED"
```

The root launcher refreshes a changed CLI from that approved Git tree, without reinstalling the service.
It fetches and exports only as `emucat-deploy`. The deployment itself runs as that account with
the existing exclusive lock. Read the plan and confirm once. `--yes` is an explicit non-interactive
approval; `check-update` remains available for discovery if the SHA has not yet been selected. On a
release with an unapplied private qualification descriptor, add `--admin USER` and enter the
application password once. Package bytes are read as the invoking user. Existing qualification and
catalog-bundle releases use their existing `--qualification-package ABSOLUTE_PATH` input.
An approved target-bound cumulative release uses `--cumulative-bundle ABSOLUTE_PATH` instead; it
cannot be combined with standalone qualification or firmware options. The CLI verifies the target,
installed commit/schema baseline, component hashes, runtime scopes and package contents before
maintenance; it verifies component formats using the target API image, then imports only included
hardware/construction data, reconciles firmware, and publishes qualifications in that one managed
operation. Resume with the identical bundle; each existing importer is idempotent. See
[ADR 0078](decisions/0078-target-bound-cumulative-deployment-bundles.md) and the
[cumulative format](browser-emulation/production-consolidation/10-cumulative-deployment-bundle-format.md).
`--password-stdin` is for explicit `--yes` automation; send just the password line from a protected
source, never put it in shell history, the environment, a file or an argument.

1. **checking_repository**: take the deployment lock (`flock`); a second update is refused with exit code 75.
2. **fetching_source**: refuse if the branch moved away from `--expect`; compare release, schema and pins.
3. **building/testing**: verify pinned runtimes, build both exact images and run the configured verify stages.
4. **backing_up_database**: quiesce the public API and verify the matched checkpoint (section 12).
5. **applying_migrations**: run the existing migration command. If declared, perform verified
   private catalog imports. If needed, publish and verify qualification with a temporary
   loopback-only API before starting regular ingress.
6. **starting_services**: `docker compose up --wait` using the new release.
7. **health_checking**: process revision, database and public/internal ingress, valid runtime routing,
   application/runtime security headers and final effective browser flags.
8. **completed**: the release is recorded in `state/current-release.json`. Old images beyond
   `EMUCAT_KEEP_RELEASES` are removed only now.

JSON summaries are in `state/operations/<id>.report.json`; `emucatctl deployment-report <id>`
reconstructs the report from events, including interrupted work. Admin-initiated output and
sanitized owner image-build diagnostics are in `state/operations/<id>.log`; Compose service logs
remain available locally. The machine-readable
summary does not carry private evidence or credentials. The
[test/production policy](browser-emulation/b5c/b5c3-deployment-policy.md) describes additional restore,
persistent-layout and infrastructure flags. Do not infer owner functional acceptance from the report.

On a verification failure, the report names the failed target and available log. If web tests ran
and produced a structured result, it also includes passed/failed test counts and the first failed
test's file, name and error category. Exception messages and assertion values are not copied into
the report. Failure reports identify the running commit only when both live image revisions agree;
otherwise `runningCommit` is `null` and its status is `unknown`.

### Reapplying application configuration

| Command                              | Purpose                                                                                                                                              |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `install`                            | Install or replace root-owned host tooling and the deployment service; retains the application release.                                              |
| `update --expect COMMIT [--yes]`     | Deploy the approved tip; add `--resume OPERATION` for an incomplete deployment. Does not reload `app.env` on a healthy same-commit check.            |
| `reconfigure [api] [--yes]`          | Reapply current application configuration to the installed release. No Git fetch, image build or pull, backup, migration, or release-history change. |
| `rollback-app [--to COMMIT] [--yes]` | Switch to a retained, schema-compatible application release. It does not restore `app.env` or old tooling.                                           |

Finish Workbench sessions, saves and transfers before proceeding. Save a protected copy of the
previous configuration, edit `/opt/emucat/config/app.env` with `sudo vim` and run:

```bash
sudo /opt/emucat/tooling/bin/emucatctl reconfigure api
sudo /opt/emucat/tooling/bin/emucatctl status --json
```

Omit `api` to let Compose reconcile all services declared for the installed release. For an
`app.env`-only edit, prefer `api`: if Compose replaces the API, the web proxy reloads its upstream
without recreating the web container. No service is force-recreated. `--yes` suppresses the confirmation,
not the checks. The command uses the shared deployment lock and exits 75 when occupied. It validates
the release's Compose model, local images, runtime pins and effective API configuration before
reconciling. It checks every configured service's health and runs the normal ingress, runtime
and image-revision smoke checks. It does not regenerate release-local runtime overlays; changes to
runtime origins or pins require the separate release procedure. Do not edit configuration again
during reconciliation or use this command to change the Compose project identity.

Nonzero means the operation did not succeed. A validation refusal before service reconciliation
leaves the running containers alone; a later error may leave a partially applied configuration.
No automatic configuration rollback is attempted. Check `status` and service logs locally (do not
share secrets), restore the previous settings if needed, and run `reconfigure` again. The
[B5b.1 MARS runbook](browser-emulation/b4-r1/b5/b5b1-mars-runbook.md) gives the ordered rollout.

## 11. Updating from Admin › Application Updates

Administrators open **Admin › Application Updates** (`/admin/updates`; other users never see Admin, are turned away
from the page, and the API refuses them). It shows the environment, branch, deployed commit and time, the newest commit of the branch,
whether an update is available, the last success and failure, and whether the deployment service is
reachable.

- **Check for updates** fetches the branch (no deployment).
- **Install update** asks for confirmation, then asks the deployment service to deploy exactly the commit
  that was shown. If the branch moved in the meantime, it is refused: check again.
- Progress is shown by stage. While the API restarts the page says so and keeps polling, and after a
  browser refresh it finds the operation again. The result is only shown as succeeded once the
  deployment service has verified the running commit and its health.
- **View update log** shows the update's log with secrets removed (database password, tokens, URL
  credentials, private keys).

There is nothing to type: no command, branch, repository or script can be given from the browser.
Releases requiring a changed CLI bundle, private qualification input or a risk override are refused
before downtime in the managed update path. Use the owner CLI for those releases. On pre-B5c.3
tooling, bootstrap from the approved owner handoff rather than invoking the older web update.

## 12. Backups and recovery

For managed deployments, the pre-update set is the only required checkpoint. The report records the
previous release and schema, set basename, release/configuration metadata, checksum/archive checks,
and whether a real disposable restore ran. Keep the `.deployment.json` association with all members
of the set. Back up the protected host configuration, repository credentials and original mounts
separately through the normal owner process; the metadata does not copy those secrets.

`--restore-image mariadb:MAJOR.MINOR.PATCH` compares version to the actual server, imports into a
temporary network-isolated container with no published ports and extracts the matching media into
private staging. It never restores over the live DB or media. Production schema or declared
persistent-layout changes require this option; ordinary updates and MARS do not. An integrity-only
PASS is not evidence of a successful restore.

On a managed failure after quiescence, `status` identifies the incomplete operation. Run the same
`update --expect COMMIT --resume OPERATION` with the original qualification/risk options. Resume
rechecks prepared resources and the original checkpoint, verifies uncertain publication before
retrying, and only skips a previously attempted migration when all target migrations finished.
If a prior migration is incomplete or incompatible, do not run the previous image or start
writers: recover the database and its matched browser/application media into clean targets first.
Use `rollback-app --to PREVIOUS_COMMIT` for schema-compatible application/runtime recovery only.
It will not undo qualifications or restore media. If the CLI selector itself needs recovery,
use the approved root-owned bundle or the documented exact-commit bootstrap. Do not bypass
pending-operation state by substituting a pre-B5c.3 CLI.

Before every update `emucatctl` dumps `emucat-db` with `mariadb-dump --single-transaction --routines
--triggers --events`, using the application account through a temporary option file (the password never
appears in a process list). The dump is written to `.partial`, checked with `gzip -t` and for the
"Dump completed" trailer, and only then renamed to
`/opt/emucat/backups/emucat-db-<time>-<label>.sql.gz` (mode 0640). A failed backup stops the update.

```bash
sudo /opt/emucat/tooling/bin/emucatctl backup            # a manual dump, same checks
```

Retention: `EMUCAT_BACKUP_RETENTION_COUNT=0` (default) keeps everything. A positive value keeps the newest
N dumps written by `emucatctl`; nothing else in the directory is ever deleted.

Restoring a dump is deliberately manual, with the application stopped:

```bash
docker stop emucat-web-1 emucat-api-1
sudo gunzip -c /opt/emucat/backups/<dump>.sql.gz | mariadb -u emucat-usr -p emucat-db
sudo /opt/emucat/tooling/bin/emucatctl rollback-app --to <the commit that matches the dump>
```

Media and notes are not in the dumps. Back up `/opt/emucat/data/media`, `/opt/emucat/data/notes` and
`/opt/emucat/backups` (and, separately and securely, `/opt/emucat/config`) with the host's usual file backups. A notes
file is plain Markdown at `data/notes/<emulator>/<vm name>/<vm name> - notes.md`, and is the only copy of those notes.

For releases mounting `/data/browser-media`, `emucatctl` also writes a matching
`.browser-media.tar.gz` with the verified SQL backup. Keep the two together. Before `0032` it includes only the immutable
firmware and software library bytes (including the reference assets), not staging, guest session disks, or
gallery images. B3's `import-browser-library` takes its own matched backup before writing, independent
of code deployment. The software library commits metadata only after placing immutable bytes and never
deletes blobs on retirement, so the database-first backup can contain additional unreferenced bytes but
cannot omit committed library bytes on account of concurrent uploads. Restore the matched pair offline as
described in the [MARS runbook](browser-emulation/b3-mars-deployment-and-acceptance-runbook.md#4-failure-and-recovery).

For a B5b `0032` release, matching `emucatctl` tooling stops the API under the deployment lock for a
paired SQL, browser-media and gallery/notes backup. Only DB-reachable guest media enter the archive.
The final `.sha256` sidecar identifies the complete set; the browser inventory records release,
schema, revision and image digest. Never restore only the SQL half. `gc-browser-media` uses the same
stop barrier and verifies current masters before removing orphaned candidates. See the
[B5b MARS prerequisites and recovery runbook](browser-emulation/b4-r1/b5/b5b-completion-report.md#h-mars-deployment-runbook).
Before enabling persistence, verify that every application ingress accepts a 49,090,560-byte RAW
request and gives uninterrupted transfers room under the application deadline. The repository Nginx
example is not evidence of the effective VPS or Cloudflare configuration.

### Upgrading to the release with VM notes

That release adds `data/notes` and a Compose variable for it (`EMUCAT_NOTES_DIR`), and the installed tooling is
what exports it. An `update` run by older tooling stops before changing anything, with `set EMUCAT_NOTES_DIR`. Run
`install` once from a checkout of the new release, then update as usual:

```bash
sudo deploy/bin/emucatctl install                 # from the new checkout: creates data/notes, owned by the app account
sudo /opt/emucat/tooling/bin/emucatctl check      # "notes directory ... owned by ..." passes
sudo /opt/emucat/tooling/bin/emucatctl update --expect "$APPROVED"
```

### Upgrading to the release with Archive Explorer

That release ([decision 0056](decisions/0056-archive-explorer.md)) changes neither `deploy/`, the deployment service,
the database schema nor the agent: a host that already runs the release with the server's repository connection
([0055](decisions/0055-server-repository-access.md), with its `install`) updates with `emucatctl update` alone, and
needs no configuration change. The step-by-step procedure, with its checks, is the
[Archive Explorer runbook](runbook-0056-mars.md).

### Upgrading to the release with the compact Archive Explorer and nested archives

That release ([decision 0058](decisions/0058-browser-local-nested-archives.md)) changes the web application only: no
`deploy/`, deployment service, configuration, schema, nginx or agent change. A host on the tooling of decision 0055
or later updates with `emucatctl update` alone. Nested archives are opened in the browser, so the API's memory and
the server's disk are unaffected. Procedure and checks: the [runbook](runbook-0058-mars.md).

## 13. Rolling back, and its limits

- **Automatic:** if an update fails after the containers were replaced, and **no migration was applied**,
  `emucatctl` starts the previous release again and verifies it. The result says `restored_previous`, or `failed`
  if the previous release did not come back healthy.
- **No automatic rollback across migrations.** Migrations are forward-only (see
  [decision 0005](decisions/0005-migrations.md)). If one was applied, the result is `unsafe`: the new
  schema stays, and the operator decides between fixing forward and restoring the dump taken by that
  update.
- **Manual:** `emucatctl rollback-app [--to <commit>]` runs a release whose images are still present. It
  refuses (exit code 3) if the database has migrations the target release does not know.

## 14. The external reverse proxy

TLS is terminated by a proxy outside this repository. [`deploy/nginx/emucat.example.conf`](../deploy/nginx/emucat.example.conf)
is an nginx example for MARS. The proxy must:

- send everything (`/` and `/api/`) to `EMUCAT_BIND_ADDRESS:EMUCAT_HTTP_PORT`;
- pass the browser's `Host` and set `X-Forwarded-Proto https`;
- **overwrite** `X-Forwarded-For` with the client address (`$remote_addr`), not append to it;
- allow request bodies of at least 80 MB (screenshot uploads, and relay chunks of `TRANSFER_CHUNK_BYTES`);
- pass WebSocket upgrades (next section).

The web container believes `X-Forwarded-For` only from `EMUCAT_TRUSTED_PROXIES`. A proxy on the same host
arrives from the edge network's gateway, `172.31.253.1` by default (Docker's userland proxy); a proxy on
another machine usually arrives with its own address, which must then be added. The API in turn trusts
only the web container's network. Forwarded headers from anyone else are ignored.

`PUBLIC_ORIGIN` must be the exact public address (`https://emucat-test.dfri.info`): state-changing
requests whose `Origin` differs are refused.

## 15. WebSocket

Agents keep one WebSocket open on `/api/v1/agent/ws` for hours, with a heartbeat every 30 s. Both proxies
must forward `Upgrade` and `Connection` and use read and send timeouts above a minute (one hour in the
examples). The web container already does; the external proxy must too. Agents connecting to a remote
server must use `https://` (the agent enforces it), so they connect with `wss://`.

`emucatctl` checks after each update that the handshake reaches the API (it answers 401 without a
credential).

## 16. MARS

For the single approved B1 browser acceptance record, use the
[B1-R1 fixture runbook](browser-emulation/b1-r1-mars-fixture-runbook.md) with the existing MARS database.
This is not a deployment prerequisite and never applies to MOON. For B2, follow the
[MARS Workbench runbook](browser-emulation/b2-mars-deployment-and-acceptance-runbook.md) for the
separate runtime origin, tooling install, verified release pin and rights-gated import. Do not seed or
import the reference on MOON.

Test server, branch `develop`, `https://emucat-test.dfri.info`, updates from Admin › Application Updates enabled. The
default [`deploy.env.example`](../deploy/config/deploy.env.example) has the MARS values: the web container
listens on `10.0.0.2:8095` for the reverse proxy, and `app.env.example` has
`PUBLIC_ORIGIN=https://emucat-test.dfri.info`. Only `EMUCAT_GIT_URL` and `DB_PASSWORD` must be filled in.

Before installing, on MARS: `10.0.0.2` is an address of the host, port 8095 on it is reachable from the
reverse proxy only, and MariaDB accepts `emucat-usr` from `127.0.0.1` and the database network (section 3).

```bash
# On the workstation (after the tooling is on origin/develop):
git fetch origin
git archive --format=tar --prefix=emucat-src/ origin/develop | ssh mars 'rm -rf ~/emucat-src && tar -x -C ~'

# On MARS:
sudo groupadd --system emucat-socket
sudo useradd --system --user-group --no-create-home --home-dir /opt/emucat/state/home \
  --groups docker,emucat-socket --shell /usr/sbin/nologin emucat-deploy
cd ~/emucat-src
sudo deploy/bin/emucatctl init
sudo sed -i 's#^EMUCAT_GIT_URL=.*#EMUCAT_GIT_URL=git@github.com:davidfriscia/emucat.git#' /opt/emucat/config/deploy.env
sudoedit /opt/emucat/config/app.env      # DB_PASSWORD of emucat-usr
# Add the public key printed by init as a read-only deploy key of the GitHub repository.
ssh-keyscan -t ed25519 github.com | sudo tee /opt/emucat/config/known_hosts >/dev/null
sudo ssh-keygen -lf /opt/emucat/config/known_hosts   # verify the fingerprint (section 8)
sudo deploy/bin/emucatctl install
sudo /opt/emucat/tooling/bin/emucatctl check
sudo /opt/emucat/tooling/bin/emucatctl update --expect "$APPROVED"
cd ~ && rm -rf ~/emucat-src
```

**If `init` stopped halfway** (as the first MARS attempt did, at `install: invalid user: '10001'`, before
the application account was configurable): copy a newer `origin/develop` the same way and run
`sudo deploy/bin/emucatctl init` again. It keeps the existing `deploy.env` (one without
`EMUCAT_APP_USER`/`EMUCAT_APP_GROUP` means `david:david`), and any deploy key, `app.env` or token already
there; it creates only what is missing, and gives an empty `data/media` to `david:david`. Then continue
with the steps after `init`.

**If the deployment service keeps restarting** with `TypeError [ERR_UNKNOWN_FILE_EXTENSION]: Unknown file
extension ".ts" for /opt/emucat/tooling/deployer/src/main.ts` in `journalctl -u emucat-deployer`, and
`check` fails only at `deployment service socket` (the first MARS installation): that tooling ran the
TypeScript sources directly, which needs a Node.js with TypeScript support, and Ubuntu's `nodejs` package
is built without it. Copy a newer `origin/develop` the same way and run `sudo deploy/bin/emucatctl install`
again. It builds the compiled service, replaces the tooling, rewrites the unit, restarts the service and
waits for its socket. Configuration, deploy key, token, mirror, releases, backups, media and the database
are left as they are; `init` is not needed again.

**If the first `update` failed with** `Error: EACCES: permission denied, open
'/app/migrations/0001_initial_schema.sql'` (the first MARS update): the API image kept the 0640 modes of
the exported release, which UID 1000 cannot read. The migration runner reads every file before it
connects, so nothing reached the database, and no release was recorded. Once a `develop` with fixed
images is pushed, run `update` again (from Admin › Application Updates or `sudo /opt/emucat/tooling/bin/emucatctl update`):
it is again a first deployment on an empty database, builds new images and applies all migrations.
The failure message's "Restore before retrying" does not apply: there was no backup to restore and
nothing to undo. Nothing on the host needs a permission change.

**If an update failed at "fetching source" with** `Cannot export commit` and, in its log, `tar:
./subdir/...: Cannot open: Function not implemented` (the deployment of `198adf9` on MARS): the installed
`emucatctl` extracts with GNU tar, and this host's tar cannot do that under the unit's
`RestrictSUIDSGID=yes` (section 9). Nothing was built, backed up, migrated or restarted, and the previous
release is still running. The failed attempt left at most a partial copy in `state/builds/<commit>`. Only
an update of that same commit removes it, so once `develop` has moved on, remove it by hand while no
update runs: `sudo rm -rf -- /opt/emucat/state/builds/<commit>`. Updates from Admin › Application Updates run the
_installed_ tooling, so deploying a fixed `develop` does not fix this by itself. Copy a newer
`origin/develop` the same way as above and run `sudo deploy/bin/emucatctl install` again. It replaces
`emucatctl`, rewrites the unit (with `RestrictSUIDSGID=yes` still in it) and restarts the service. Then
run `update` again, from Admin › Application Updates or with `sudo /opt/emucat/tooling/bin/emucatctl update`. Configuration,
mirror, releases, backups, media and the database are left as they are.

## 17. MOON

Production is already initialized. Use the
[MOON owner runbook](browser-emulation/production/moon-deployment-runbook.md)
for the exact release, maintenance backup/recovery, and the isolated runtime
origins. Keep the `/opt/emucat` layout, branch `main`, MariaDB 10.11.14,
`EMUCAT_BIND_ADDRESS=10.0.0.3`, `EMUCAT_HTTP_PORT=4005`, and frontend updates
enabled. Do not rerun `init` or use MARS settings on this host.

For a separate **new** installation only, the production template uses:

```bash
sudo deploy/bin/emucatctl init --template deploy/config/moon.deploy.env.example
```

[`moon.deploy.env.example`](../deploy/config/moon.deploy.env.example) has
`EMUCAT_ENVIRONMENT=production`, `EMUCAT_BRANCH=main`, `EMUCAT_ADMIN_UPDATES_ENABLED=false`, and a loopback
binding until the production proxy is known. Set `EMUCAT_PUBLIC_URL`, `PUBLIC_ORIGIN`,
`EMUCAT_BIND_ADDRESS` and `EMUCAT_HTTP_PORT` to the production values. `init` generates a separate deploy
key on each host.

## 18. Disabling updates in production

`EMUCAT_ADMIN_UPDATES_ENABLED` must be exactly `true` for the Install button to work; any other value,
including a missing one, disables it. Application Updates then shows that updates are disabled on this host, and
the deployment service refuses a start request with `403 updates_disabled` whatever the browser sends.
Status and "Check for updates" still work. Updates remain possible from the command line.

MOON already enables them. For a host where the owner elects to enable them
later, set the value and restart the service:

```bash
sudo systemctl restart emucat-deployer
```

Nothing ever updates by itself: there is no timer, schedule, webhook or reaction to a push, on either
host.

## 19. Security boundaries

| Component          | Can                                                                                                                              | Cannot                                                      |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| Browser (admin)    | Ask for status, a check, an update to the commit it was shown, logs                                                              | Choose a branch, ref, repository, command or script         |
| API container      | Talk to the socket with the token; read/write media; reach MariaDB; read its own repository key; write `data/transfers`; SSH out | Use Docker, a host shell, host files, Git credentials, sudo |
| Web container      | Serve files, proxy to the API                                                                                                    | Reach MariaDB or the socket                                 |
| Deployment service | Run `emucatctl update/check-update` for the configured branch                                                                    | Accept arbitrary commands; listen on the network            |
| `emucat-deploy`    | Docker (root-equivalent), its state, backups, the mirror                                                                         | Change the root-owned tooling or the configuration files    |

- The privilege to deploy lives only in the deployment service and `emucatctl`, which is why that
  account must be guarded like root. The application containers run unprivileged, as non-root users, with
  read-only file systems and no capabilities.
- The token is compared in constant time; the socket is reachable only by `emucat-socket` members.
- Values from the browser are validated twice (API and service) and never reach a shell: processes are
  started with argument arrays, and commit IDs must be 40 lowercase hex digits.
- Logs shown in Application Updates are sanitized; `/opt/emucat/config` is never mounted into or readable by the
  application, except the one token file, passed as a Compose secret.
- Authentication, sessions, roles and agent pairing are unchanged. There is no OAuth or external
  identity provider.

## 20. Troubleshooting

| Symptom                                                 | Look at                                                                                                                                |
| ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Application Updates: "deployment service unavailable"   | `systemctl status emucat-deployer`, `journalctl -u emucat-deployer`; socket and token permissions; the API's GID (`EMUCAT_SOCKET_GID`) |
| Application Updates: "not configured"                   | The API runs without `DEPLOYER_SOCKET` (not under `deploy/compose.yaml`)                                                               |
| `update` exits 75                                       | Another update holds the lock; `emucatctl status`                                                                                      |
| "target_changed"                                        | The branch moved after the check; check again                                                                                          |
| Build or test stage fails                               | `state/operations/<id>.log`; the running release is untouched                                                                          |
| Backup fails                                            | MariaDB reachable from the host as `emucat-usr`? Disk space in `/opt/emucat/backups`                                                   |
| API unhealthy after start                               | `emucatctl logs api`: database address, firewall, `bind-address`, migrations                                                           |
| `cross_origin_rejected` at sign-in                      | `PUBLIC_ORIGIN` must equal the browser's address; the proxy must pass `Host`                                                           |
| Client addresses are the proxy's                        | `EMUCAT_TRUSTED_PROXIES` must contain the address the proxy connects from                                                              |
| Agents disconnect every minute                          | Proxy WebSocket timeouts (section 15)                                                                                                  |
| Service restarts, `ERR_UNKNOWN_FILE_EXTENSION` `.ts`    | Tooling from before the compiled service; run `install` again from a current checkout (section 16)                                     |
| Update: `Cannot open: Function not implemented`         | Tooling from before the Git export (section 9); run `install` again from a current checkout (section 16)                               |
| `install`: "did not answer on its socket"               | `journalctl -u emucat-deployer -n 50`; `check`; is `node` on root's `PATH` the one in the unit's `ExecStart`?                          |
| Media permission errors                                 | `/opt/emucat/data/media` must be owned by `EMUCAT_APP_USER:EMUCAT_APP_GROUP` (david:david, 1000:1000)                                  |
| An update shows "interrupted"                           | The update process died (reboot, OOM). Check `status`; run `update` again                                                              |
| `rollback-app` exits 3                                  | The database is newer than that release; restore a dump or fix forward                                                                 |
| `update`: "transfer staging directory … does not exist" | Tooling from before decision 0055; run `install` again from a current checkout ([runbook](runbook-0055-mars.md))                       |
| Test Server Connection fails at "host key"              | `config/repository-ssh/known_hosts` lacks the address the server uses (with `[host]:port` for a port other than 22)                    |
| Relay or clone: `transfer_staging_full`                 | `df -h /opt/emucat/data`, `du -sh /opt/emucat/data/transfers`; `TRANSFER_MAX_STAGING_BYTES`, `TRANSFER_MIN_FREE_BYTES`                 |

`sudo /opt/emucat/tooling/bin/emucatctl check` verifies the configuration, tools, Docker, MariaDB, the
mirror, the installed service program and that the service answers an authenticated request on its
socket, without changing anything.

## Testing this tooling

| Command             | What it runs                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm test`         | Includes the deployment service's unit tests and the API's update routes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `pnpm test:deploy`  | `emucatctl` and the real deployment service against disposable hosts, in a Linux container with fake `docker`, `curl` and MariaDB clients; then, as root in a fresh container, `init`, `install`, `check`, `update`, `backup` and `rollback-app` into the real `/opt/emucat`, checking every owner and mode. That installation builds the service with the real `deployer.Dockerfile`, and a stand-in `systemctl` starts it from the installed unit with the unit's identity and Node's TypeScript support off; the test checks its socket, an authenticated request, a failed build and the repair of a pre-compiled installation. `sandbox.test.ts` checks the unit's hardening, runs updates with a `tar` that fails as on MARS and with an export that fails halfway, and runs the export and a whole update under `restrict-suid-sgid` (built into the test image from `deploy/test/restrict-suid-sgid.c`), which installs the seccomp rules of `RestrictSUIDSGID=yes`. Run as root on a host booted with systemd, it also runs the export and GNU tar under `systemd-run` with the unit's hardening; anywhere else, that test is skipped |
| `pnpm test:compose` | Builds both images from a context exported as `emucatctl` exports it (umask 027), runs migrations as UID/GID 1000:1000, runs `deploy/compose.yaml` against a disposable MariaDB outside Compose, and checks routing, caching, health, container security and media persistence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |

The Compose smoke also runs the compiled browser construction exporter, audit, package
verifier, importer and snapshot compiler in the final unprivileged API container. The
audit fixture checks both matching original and decoded bytes and altered-byte detection;
passing build-stage checks alone does not verify production dependency packaging.

Both Docker-based tests create only resources named `emucat-smoke-*` or `emucat-deploy-test`, and remove
them.
