# Architecture

This guide describes the implemented native architecture. The
[B1 browser foundation](browser-emulation/b1-completion-report.md) adds an opt-in, owner-only PCjs catalog and detail
projection in the same application, not a browser execution path. [ADR 0067](decisions/0067-dual-vm-execution-model.md)
preserves the native Agent boundary. No runtime, guest media or browser saves are shipped in B1.

EmuCat keeps a catalog of emulated virtual machines on a server and runs them on users' own
computers through a local agent.

```
 Browser ──HTTP──▶ API (Fastify) ──▶ MariaDB
                     │      │
                     │      └──────▶ Media files (server filesystem)
                     ▲
        outbound WebSocket and HTTP
                     │
                 Agent (Rust) ──▶ Local VM directories, emulators
                     │
                     └──────────────▶ SSH/SFTP archive repository, directly (preferred)

  API ──SFTP, its own key (optional)──▶ the same repository: clones, Archive Explorer, the relay
```

The API is the control plane. Archive bytes normally go straight between agent and repository, and the API records
what the agent verified ([decision 0012](decisions/0012-direct-agent-repository.md)). Since
[decision 0055](decisions/0055-server-repository-access.md) the server may also have **its own SFTP connection** to a
repository, with a dedicated key and strict `known_hosts` checks. It uses it for three things only:

- **Server-side clones.** The server copies one version's archive into a new VM itself; no agent takes part.
- **Archive Explorer** ([decision 0056](decisions/0056-archive-explorer.md)). It reads an archive's central directory and
  manifest to list it, then one file's own bytes to preview or stream it, without downloading the archive, writing
  anything to disk, using staging or changing anything. A disk image in it (RAW, VHD, QCOW2, VDI, VMDK, ISO) is read in place
  too: its partitions and FAT, NTFS or ISO 9660 filesystems are browsed by the server, which reads only the blocks
  it needs ([decision 0062](decisions/0062-disk-image-explorer.md)). An archive inside it (ZIP, TAR, OVA, GZIP) is downloaded once through the same single-file
  download and opened in the browser, by a web worker, with everything deeper
  ([decision 0058](decisions/0058-browser-local-nested-archives.md)); the server is not asked anything more.
- **The HTTPS relay**, for an agent that cannot reach a repository at all: the agent sends or fetches the archive in
  resumable, hashed chunks over its authenticated HTTPS connection, the server stages it under `data/transfers`, and
  moves it to or from the repository over its own connection, with the same staging keys, verification and
  no-overwrite publication. An agent prefers its own SFTP connection and never falls back on an authentication,
  host-key, permission or integrity failure.

Screenshots take another path, from the agent over authenticated HTTP(S) to the API and server media storage, and
never through the archive repository ([the media guide](media.md)).

## Components

**Web (`apps/web`).** A React single-page app. It only talks to the API, with same-origin `/api`
requests. In development, Vite proxies them to the API; a production deployment needs a reverse proxy
that does the same, so the API has no CORS configuration.

The web app's navigation is described [below](#navigation).

**API (`apps/api`).** A Fastify server with a versioned REST API under `/api/v1` and the agent
WebSocket endpoint.

| File                                | Responsibility                                                  |
| ----------------------------------- | --------------------------------------------------------------- |
| `src/server.ts`                     | Entry point: configuration, listening, graceful shutdown        |
| `src/app.ts`                        | Builds the app from injected dependencies, for tests            |
| `src/config.ts`                     | Validated, environment-based configuration                      |
| `src/errors.ts`                     | One error response shape for every failure                      |
| `src/validation.ts`                 | Zod schemas as Fastify route validators                         |
| `src/readiness.ts`                  | Database and migration checks                                   |
| `src/routes/system.ts`              | `health`, `ready`, `info`                                       |
| `src/routes/browser.ts`             | Wires up the routes the web app uses                            |
| `src/routes/auth.ts`                | Setup, sign-in, sign-out, account and sessions                  |
| `src/routes/public-catalog.ts`      | Public listing, detail and public VMs' images                   |
| `src/routes/admin-catalog.ts`       | Administration of existing VMs and media                        |
| `src/auth/`                         | Passwords, sessions, setup, guards, agent tokens, rate limiting |
| `src/catalog/repository.ts`         | All catalog SQL                                                 |
| `src/storage/`                      | Reads, publishes and removes media files, safely                |
| `src/media/`                        | Decodes and converts screenshots, and stores an upload          |
| `src/routes/agent-media.ts`         | What an agent uses to synchronize screenshots                   |
| `src/routes/agent-ws.ts`            | Authenticates agents, and hands sockets to the hub              |
| `src/routes/agent-pairing.ts`       | What an agent uses before it has a credential                   |
| `src/routes/admin-agents.ts`        | Agents, pairing decisions, revocation, starting discovery       |
| `src/agents/hub.ts`                 | Every connected agent, protocol handling, presence              |
| `src/agents/discovery.ts`           | Tracks scans in memory, and decides which answers count         |
| `src/agents/pairing.ts`             | The pairing state machine and all its SQL                       |
| `src/agents/repository.ts`          | SQL for agents, and presence in the database                    |
| `src/routes/admin-registrations.ts` | Registrations and repositories, for administrators              |
| `src/registration/coordinator.ts`   | The registration state machine and all its SQL                  |
| `src/registration/repositories.ts`  | SQL for repositories and which agents may use them              |
| `src/clones/`                       | Cloning a version into a new VM: validation, dispatch, commit   |
| `src/routes/admin-clones.ts`        | The clone routes                                                |
| `src/notes/storage.ts`              | Per-VM Markdown notes on disk, safely and atomically            |
| `src/routes/admin-notes.ts`         | The notes routes                                                |
| `src/workspaces/coordinator.ts`     | Drives remote sessions: prepare, run, publish, clean up         |
| `src/routes/admin-system.ts`        | Version, and application updates relayed to the deployer        |
| `src/deployment/client.ts`          | The deployment service client, over its Unix socket             |
| `src/db/`                           | Connection pool and migration runner                            |
| `migrations/`                       | Forward-only SQL migrations                                     |

The web application's routes are optional dependencies of `buildApp`, so tests of the system routes and the agent
endpoint need no database. See the [API reference](api.md) and [authentication](authentication.md).

**Web structure.** `src/api.ts` is the only file that talks to the API, and it validates each response against the
contracts. `src/auth.tsx` holds the signed-in state, `components/Guards.tsx` protects routes, and catalog filters
live in the URL. Brand artwork is in `src/assets/brand`, described in the [brand guidelines](brand.md).

**Deployment (`apps/deployer`, `deploy/`).** Production Dockerfiles for the API and the web app, one Compose
file without a database, the `emucatctl` tool and a small deployment service that runs outside Docker, on a Unix
socket, and performs updates the API asks for. The API itself holds no deployment privilege. See the
[deployment guide](deployment.md) and [decision 0034](decisions/0034-deployment-and-admin-updates.md).

**Contracts (`packages/contracts`).** The shared vocabulary: Zod schemas, types and pure domain rules,
with no I/O. Both API and web depend on it. `fixtures/` holds language-neutral test vectors, which the
Rust tests read too.

**Agent (`agent`).** A native headless executable using Tokio. Windows x64 comes first. Platform
specifics are limited to `platform.rs`, `shutdown.rs` and default paths in `config.rs`, and CI also
builds and tests on Linux so that portability stays honest.

| Module         | Now                                                                     | Later                    |
| -------------- | ----------------------------------------------------------------------- | ------------------------ |
| `config`       | File, environment, validation                                           |                          |
| `protocol`     | Envelope and message types                                              | More messages            |
| `connectivity` | The WebSocket, heartbeats, reconnection                                 | More commands            |
| `pairing`      | Device-style pairing                                                    | Credential rotation      |
| `credentials`  | The credential store interface, and DPAPI                               | Keychain, Secret Service |
| `discovery`    | Read-only scanning of the base paths                                    |                          |
| `emulators`    | Types, names, identity, root markers                                    | Launching                |
| `filesystem`   | Safe paths                                                              | Directory operations     |
| `archives`     | Version rules, exclusions                                               |                          |
| `repository`   | Provider-independent store interface, safe keys                         | HTTPS provider           |
| `sftp`         | The SSH/SFTP provider, with host-key checks                             |                          |
| `packaging`    | Standalone ZIP, manifest, source consistency                            | Extraction               |
| `registration` | Durable operations, journals, recovery                                  | Snapshots                |
| `removal`      | Conservative local removal after a transfer                             |                          |
| `media`        | Watched paths, safe scanning and reading                                | The watcher              |
| `media_queue`  | The durable record of what has to reach the server, and the media spool | Uploading                |
| `media_sync`   | Watcher, reconciliation, upload to the API                              | Archive transfers        |
| `vm_clone`     | Clones a version's archive into a new VM's, verified, and publishes it  |                          |
| `state`        | State types, local source version                                       | Fuller persistence       |

## Navigation

The web app has two coordinated navigation levels ([decision 0054](decisions/0054-navigation.md)), all defined in
`apps/web/src/navigation.ts`:

1. **The header** (`components/Layout.tsx`) shows the global areas, **Catalog** and, to administrators only,
   **Admin**, beside the brand. The right edge holds the GitHub repository link, theme chooser and account avatar,
   even when the primary navigation is collapsed. The account menu offers Sign in to visitors; signed-in users can
   open their existing account page via their name or Sign out. An area is highlighted (`aria-current="page"`)
   anywhere inside it; a VM's management belongs to Catalog.
2. **A contextual sidebar** (`components/SidebarLayout.tsx`) leads through the open area. The Admin layout
   (`pages/admin/AdminLayout.tsx`) lists Agents, Registrations, Repositories, Appearance and Application Updates. The
   VM Manage layout (`pages/admin/vm/VmManageLayout.tsx`) lists General, Version History, Local copies and restore,
   Notes and Screenshots, under the VM's name and a **Back to Catalog** link. The two are never shown together. The
   catalog and the public pages have no sidebar.

The main content is each layout's `<Outlet />`.

The theme chooser and Appearance/Settings share one browser-local preference (`emucat.theme`): Light, Dark or
System (stored as the existing `auto` value). System is the default, follows OS changes while the page is open,
and is resolved before the first paint. Existing explicit preferences are unchanged.

The Admin landing page (**Agents**) shows **System status** for the EmuCat API. It uses the existing readiness
check, polling while that page is visible, and distinguishes checking, online, degraded and offline.

**The catalog is the only way into a VM's management.** An administrator's catalog (`pages/admin/AdminCatalog.tsx`,
shown by `pages/CatalogPage.tsx`) lists every registered VM with its visibility, and the VM and media counts. A public
VM's card opens its public page, whose **Manage this VM** leads to the VM's management; a private VM's card opens the
management directly. No menu leads there.

| Route                                          | Guard         | Layout    | Page                                                                  |
| ---------------------------------------------- | ------------- | --------- | --------------------------------------------------------------------- |
| `/`                                            | None          | Header    | Catalog: public, or every VM for an administrator                     |
| `/vms/:emulatorType/:vmName`                   | None          | Header    | Public VM page; an administrator also gets Manage this VM             |
| `/login`, `/setup`                             | None          | Header    | Sign in, first-run setup                                              |
| `/account`, `/settings`                        | Signed in     | Header    | Password and sessions; theme and server facts (administrators: below) |
| `/admin`                                       | Administrator | Admin     | Leads to `/admin/agents`                                              |
| `/admin/agents`, `/admin/agents/:agentId`      | Administrator | Admin     | Agents and pairing; one agent, discovery, registration                |
| `/admin/registrations`                         | Administrator | Admin     | Registration history                                                  |
| `/admin/repositories`                          | Administrator | Admin     | Repositories and connectivity tests                                   |
| `/admin/appearance`                            | Administrator | Admin     | Theme                                                                 |
| `/admin/updates`                               | Administrator | Admin     | Application updates and server facts                                  |
| `/admin/vms/:emulatorType/:vmName`             | Administrator | VM Manage | General: visibility, metadata, tags, VM information, Run and verify   |
| `/admin/vms/:emulatorType/:vmName/versions`    | Administrator | VM Manage | Version History, including restore of a version and Clone VM          |
| `/admin/vms/:emulatorType/:vmName/copies`      | Administrator | VM Manage | Local copies and restore; a VirtualBox VM's linked machine            |
| `/admin/vms/:emulatorType/:vmName/notes`       | Administrator | VM Manage | Notes                                                                 |
| `/admin/vms/:emulatorType/:vmName/screenshots` | Administrator | VM Manage | Screenshots: gallery, cover, order, tags, deletion, synchronization   |

Earlier addresses still work: `/admin/catalog` leads to `/` with its query, `/settings` to `/admin/appearance` for an
administrator, `/admin/vms/…/media` to `…/screenshots`, and `/admin/vms/…#version-<id>` to `…/versions#version-<id>`.
Anything else is "Page not found", inside the VM's layout for an unknown section.

**Authorization boundaries.** The guards (`components/Guards.tsx`) only decide what a page shows: `RequireSession`
sends anyone signed out to sign in and back, and `RequireAdmin` shows "Administrators only" to other users before any
Admin or VM Manage layout renders, so no administrative request is made. The API checks every request on its own, so
neither hiding Admin nor a guard is what protects anything. The public VM page and the VM's management stay separate
pages with separate endpoints.

**State.** Navigation is URL-driven: the address decides the area, the sidebar's highlighted entry and the section,
so refresh, bookmarks, back and forward agree. The VM Manage layout reads the VM once and shares it, and the version
history's run choice, with its sections through context; it is remounted for another VM, so nothing of one VM shows on
another's page. The application runs under a data router (`createBrowserRouter` in `main.tsx`, one splat route that
renders `App`'s declarative routes) so that the notes editor can ask before navigation discards unsaved changes.

**Responsive behavior.** From 992 px wide the header is expanded and the sidebar is a column to the left of the
content, sticky while the page scrolls. Narrower, the header collapses behind its toggle, and the sidebar becomes a
button above the content that names the menu and the current destination (`aria-expanded`, `aria-controls`). It opens
the full list, and closes when a destination is chosen, on Escape (returning focus to the button), and on back or
forward. On a narrow screen the VM's name is shown once, as the page heading.

## Principles

- **Agents connect out.** An agent opens outbound connections only and has no listener, so it works
  behind NAT and exposes nothing on the user's machine.
- **The archive is authoritative.** A VM's ZIP archive defines its contents. The database has no
  hardware configuration, disk inventory or emulator settings.
- **Explicit native entry to the catalog.** A native VM appears only through agent discovery followed by user
  registration, an OVA import, or an administrator's clone of an existing version. Nothing is registered
  automatically. A clone keeps only informational provenance of its source ([decision 0052](decisions/0052-vm-clones.md)).
- **Don't trust a cached copy.** A local VM can change while its agent is offline, so a verification
  only counts if it happened after the latest connection.
- **Private by default.** VMs are private until explicitly made public, and their media are public
  exactly while they are. The public catalog reads through a view that only ever exposes a public VM's
  main image. See [decision 0008](decisions/0008-public-reads-and-media-lifecycle.md) and
  [decision 0036](decisions/0036-vm-level-publication.md).
- **The database enforces invariants.** Identity, version shape, one master and one main image are
  constraints, not just application code. See [decision 0004](decisions/0004-schema-invariants.md).
- **Fail closed.** Without a live credential that a person approved, the agent endpoint opens no socket. See
  [decision 0009](decisions/0009-agent-pairing-and-credentials.md).
- **One API process.** Agent presence and discovery results are in memory, as rate limits are. See
  [decision 0010](decisions/0010-agent-connections-and-discovery.md). Registration is not: it lives in the database.
- **Durable, idempotent operations.** Agents repeat their reports until they are answered, which covers a restart of either
  side. See [decision 0015](decisions/0015-registration-state-machine.md).
- **Source preservation comes first.** Only a positive, matching confirmation of a verified master can lead to a deletion,
  and only for a confirmed transfer.
- **Screenshots are media, not VM state.** VM lifecycle (archives, verification, transfers, removals) and the media lifecycle
  (ingestion, reconciliation, deduplication, suppression, deletion) are independent. A directory being removed hands its pending
  screenshots to the agent's media spool; screenshots never decide anything about the VM. See
  [decision 0051](decisions/0051-screenshots-are-not-vm-state.md).
- **No default credentials.** The first administrator comes from an explicit, one-time setup. See
  [decision 0007](decisions/0007-local-authentication.md).

## Configuration

Everything comes from the environment, and nothing developer-specific is built in.

| Setting                                  | Where                                                                     |
| ---------------------------------------- | ------------------------------------------------------------------------- |
| Database, API address, logging           | `.env` ([`.env.example`](../.env.example))                                |
| Media storage path                       | `STORAGE_PATH` in `.env`                                                  |
| VM notes directory                       | `NOTES_PATH` in `.env` ([decision 0053](decisions/0053-vm-notes.md))      |
| Sessions, cookies, setup token, proxies  | `.env`. See [authentication](authentication.md)                           |
| Repository metadata                      | MariaDB, through the Repositories page                                    |
| Repository access, private key location  | Each agent's configuration. See the [repository guide](repositories.md)   |
| API URL, emulator paths, state directory | Agent configuration ([`agent.example.toml`](../agent/agent.example.toml)) |

Precedence for the agent is command line, then environment, then file. Unknown settings in the file
are errors, so a typo cannot silently disable something. The API refuses to start without a database
password. There are no default credentials anywhere.

## Restoring

A master comes back the way it went out: directly between the agent and the repository, through `ArchiveRepository`, with the API coordinating and never touching a byte.

```
Browser ─► API ─► MariaDB          who may restore what, operation state, what the agent verified
            ▲
            │ WebSocket            immutable identities, progress, results
            ▼
          Agent ◄──────────────── SSH repository    the ZIP, directly
            │
            ├─► staging, then archive cache         the download, outside every VM
            └─► base path/.emucat-restoring-{id}    verified as it is extracted
                     │ one rename, never replacing
                     ▼
                base path/{vm_name}
```

A restore onto an agent that already holds the VM is an explicit replacement. The new version is extracted exactly as above; then the current directory is renamed to `base path/.emucat-replaced-{id}`, the new one renamed into place, and only then is the old one removed. Every rename refuses to replace anything, and each step is journaled, so a restart finishes the swap or puts the old copy back.

Screenshots are not in archives, and are not restored: they stay on the server, and keep arriving through the API from a VM once it is held locally.
See decisions [0021](decisions/0021-restore-lifecycle.md) to [0024](decisions/0024-local-archive-cache.md), and [0040](decisions/0040-temporary-remote-sessions.md#replacing-a-persistent-local-copy).

## Cloning

A clone moves archive bytes between agent and repository only, like a registration or a restore:

```
Browser ─► API ─► MariaDB          validates, reserves the new name (registration_operations, mode 'clone')
            ▲
            │ WebSocket            server.clone_request: source version + new identities; reports back
            ▼
          Agent ◄──────────────── repository: source archive downloaded, verified against its registered hash
            │  staging/clone-{op}/  ZIP rewritten with a manifest naming the new VM, every file re-hashed
            └────────────────────► repository: published at archives/<type>/<new name>/<new version>
```

The commit creates the VM, its master and its provenance in one transaction. See [decision 0052](decisions/0052-vm-clones.md).

## Following operations

A VM's management pages follow its snapshots, remasters and the clones made from it through one read-only route,
`GET /api/v1/admin/vms/:type/:name/operations`, over the registration rows that already record every state and
progress report ([decision 0060](decisions/0060-operation-visibility.md)). The web app polls it once per open VM
(`VmOperationsProvider` in the VM Manage layout): every 2 s while one runs, every 15 s otherwise, never while the tab is
hidden. Nothing is tracked in the browser, so an operation is found again after navigation, a refresh or a restart of
the browser or the API.

## VM notes

Notes are Markdown files under `NOTES_PATH`, read and written only by the API, through paths derived from catalog
identities, without following links, and replaced atomically with an `ETag` check. The browser edits them with Vditor,
whose own files are served from this origin. See [decision 0053](decisions/0053-vm-notes.md).

## Running VMs

```
Browser ─► API ─► MariaDB          vm_sessions, vm_verifications: names, states, results
            ▲
            │ WebSocket            launch, stop, verify: identities only
            ▼
          Agent ─► journal          written before the process starts
            │
            └─► 86Box / qemu-system-*   argument vector built and checked by the agent, no shell,
                   tracked by PID + creation time + image; QMP over stdio for QEMU
```

The API never runs an emulator, and the browser never supplies a native command or path. Native execution conflicts are checked by the API, so it can explain, and again by the agent, whose check counts. See [the launcher guide](launcher.md) and decisions [0028](decisions/0028-launcher-architecture.md) to [0033](decisions/0033-remote-execution-modes.md).

### Remote sessions

Remote Volatile and Remote Snapshot reuse the pieces above rather than adding new ones. A `vm_workspaces` row ties them together, and the workspace coordinator advances it whenever one of them changes, and on a periodic sweep:

```
request ─► restore into state dir/workspaces/{id}   same cache, checks and safe extraction
           │ restore committed
           ▼
          session of that copy                    same launcher, journal and stop rules
           │ emulator ended, accounted for
           ├─ volatile ─────────────────────────► workspace discard (repeated until confirmed)
           └─ snapshot ─► snapshot registration ─► workspace discard
                          parent = chosen version
                          request ID derived from (workspace, attempt), so a retry never duplicates
```

Each step is guarded by the row's state and serialized per working copy, so a repeated report, a lost answer or a restart of either side advances it once. Nothing is removed while the emulator may run, and a failed publication keeps the copy. See [decision 0040](decisions/0040-temporary-remote-sessions.md).

## Reliability behavior

- `GET /api/v1/health` means the process is running. It does not touch the database.
- `GET /api/v1/ready` returns 503 unless MariaDB answers within two seconds and every migration in
  this build has been applied. The API never applies migrations by itself.
- On `SIGINT`, `SIGTERM` or `SIGBREAK` the API stops accepting work, closes WebSockets and the
  database pool, and exits. It forces an exit after ten seconds.
- The agent handles Ctrl+C, Ctrl+Break, console close, logoff and shutdown on Windows, and `SIGINT`
  and `SIGTERM` on Unix.

## Reproducing a full verification

Follow the [README quick start](../README.md#quick-start). A complete verification is:

```powershell
pnpm install --frozen-lockfile
pnpm env:init
pnpm db:reset
pnpm db:up
pnpm db:migrate
pnpm lint
pnpm check
pnpm test
pnpm build
.\agent\target\release\emucat-agent.exe --version
.\agent\target\release\emucat-agent.exe --help
pnpm test:sftp                 # the SFTP provider against a real OpenSSH server, needs Docker
pnpm test:e2e                  # the real agent, API, SFTP server and a real browser, on Windows
```
