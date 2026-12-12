# Testing EmuCat

How the test suites are run, what each one needs, and the rules that keep them meaningful on both platforms EmuCat is
developed on: Windows, where the agent runs and where most development happens, and Linux, where the server runs in
production. The quick reference is in the [README](../README.md#testing-on-windows); this guide is the full one.

## The suites

| Command                                                      | What it runs                                                                                 | Needs                                      | Platform       |
| ------------------------------------------------------------ | -------------------------------------------------------------------------------------------- | ------------------------------------------ | -------------- |
| `pnpm test`                                                  | Contracts, API, web and deployer unit and integration tests                                  | MariaDB (`pnpm db:up`)                     | Windows, Linux |
| `cargo test --manifest-path agent/Cargo.toml --no-fail-fast` | The agent's unit and integration tests                                                       | Nothing                                    | Windows, Linux |
| `pnpm test:sftp`                                             | The agent's SFTP, packaging and restore tests against real OpenSSH, ZIP64                    | Docker, `ssh-keygen`                       | Windows, Linux |
| `pnpm test:e2e`                                              | The compiled agent, the API, a browser and a real OpenSSH server, end to end                 | MariaDB, Docker, `ssh-keygen`, Edge/Chrome | Windows        |
| `pnpm test:deploy`                                           | The deployment tooling on disposable hosts, in a Linux container                             | Docker                                     | Windows, Linux |
| `pnpm --filter @emucat/web test:browser`                     | Archive Explorer (disk images too) and Version History, production builds, in a real browser | Edge, Chrome or `EMUCAT_BROWSER_PATH`      | Windows, Linux |
| `pnpm test:compose`                                          | The production images under `deploy/compose.yaml`                                            | Docker                                     | Windows, Linux |

`pnpm test:e2e` also runs real QEMU and 86Box when they are installed, and skips only those tests otherwise.

Measured on the Windows workstation for M0.2 (14 cores, 16 GB, Docker Desktop), as a guide to what a run costs:

| Suite                                    | Tests (passed, skipped or ignored)                                                             | Wall time    |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------- | ------------ |
| `pnpm test` (all packages and agent)     | contracts 456; deployer 51; web 657; API 1,245 passed, 2 skipped; agent 619 passed, 27 ignored | about 27 min |
| Agent alone (`cargo test`)               | 619 passed, 27 ignored                                                                         | 1.5–2.5 min  |
| `pnpm test:e2e`                          | 100 passed, 1 skipped                                                                          | 6–10 min     |
| `pnpm --filter @emucat/web test:browser` | 28 passed                                                                                      | about 40 s   |

The full counts of every suite are in the M0.2 report (`docs/reports/emucat-m0-2-cross-platform-test-baseline-stabilization-report.md`).

Browser library qualification is tracked separately in the
[B3 report](browser-emulation/b3-completion-report.md). To exercise the full hardware import,
build the API and set `EMUCAT_HARDWARE_TEST_PACKAGE` to the private verified package described
in the [import guide](browser-emulation/b3-pcjs-library-import.md). The package-backed test uses a
disposable database; it is skipped without the variable. Never add the package to Git.

The API tests create uniquely named `emucat_test_<random>` databases with the root password from `.env` and drop them
when each test ends; they never open the development database. The e2e tests do the same, and use only temporary
directories and containers named `emucat-e2e-<suite>-<random>` that they remove. `pnpm test:compose` uses its own
Compose project, `emucat-smoke-<random>`. No suite deletes a volume, a database or a container it did not create.

## Prerequisites on Windows 11

| Tool                    | Version used for this guide | Notes                                                                              |
| ----------------------- | --------------------------- | ---------------------------------------------------------------------------------- |
| Node.js                 | 22.22.3                     | Through fnm; put its installation directory on `PATH` in each new shell            |
| pnpm                    | 12.10.1                     | Through Corepack, as `package.json` pins it                                        |
| Rust                    | 1.99.0                      | `cargo` on `PATH`                                                                  |
| Docker Desktop          | 29.9.3, Compose 5.7.0       | Linux containers, WSL 2 backend                                                    |
| Git for Windows         | Any recent                  | Provides Git Bash, which `pnpm test:deploy` and `pnpm test:compose` run in         |
| OpenSSH client          | Windows' own                | `ssh-keygen`, for the SFTP and e2e tests                                           |
| Microsoft Edge (Chrome) | Any recent                  | The e2e browser tests launch it headless                                           |
| QEMU, 86Box             | Optional                    | Their e2e tests are skipped, and say so, when they are not installed               |
| VirtualBox              | Optional                    | `virtualbox.e2e.test.ts` runs only with `EMUCAT_E2E_VBOXMANAGE` set; it only reads |

**Developer Mode is not needed.** Tests that need a link to a directory create a junction, which any account may
create; the one case that needs a file symbolic link runs on Linux only (see below).

```powershell
$env:PATH = "$env:APPDATA\fnm\node-versions\v22.22.3\installation;$env:PATH"
node -v; pnpm -v; cargo -V; docker version --format '{{.Server.Version}}'
pnpm install
pnpm env:init   # only once: writes .env with generated passwords
pnpm db:up
docker ps --filter name=emucat-mariadb --format '{{.Names}} {{.Status}}'
```

MariaDB must report `healthy` and listen on `127.0.0.1:3307`.

For B1 automated checks, use disposable MariaDB (development Compose uses **11.8**) and the instructions in the
[completion report](browser-emulation/b1-completion-report.md#22-local-windows-verification).
The targeted suites `test/migrations.test.ts` and `test/browser-catalog.test.ts` cover a fresh and a populated
schema upgrade, subtype integrity, native isolation and real session ownership. The web suite
`test/browser-catalog.test.tsx` uses the existing mocked API harness, not an actual emulator.
Manual owner acceptance is on MARS using the [B1-R1 runbook](browser-emulation/b1-r1-mars-fixture-runbook.md),
not a second Windows installation. This exception never applies to MOON and does not replace local or CI tests.

For B2, add the targeted `test/browser-workbench.test.ts` to the API migration and browser catalog tests,
using disposable MariaDB 11.4 (original B2 lane) and 11.8 (development).
For the MOON production release, the
[10.11.14 compatibility rehearsal](browser-emulation/production/mariadb-10-11-validation.md)
covers the populated upgrade, browser catalog, Server persistence and recovery.
The web tests
`test/workbench-focus.test.tsx` and `test/workbench-keyboard.test.tsx` cover physical make/break pairing,
virtual modifier latching, and special AT scan sequences. The real browser checks require Docker,
Chromium, and the normal test database. Set `EMUCAT_RUNTIME_ORIGIN_E2E=1` for the Nginx origin check, and
set `EMUCAT_B2_RUNTIME_ARCHIVE` and `EMUCAT_B2_RUNTIME_PIN` to absolute paths for the integrated test of a
locally verified runtime. Then run:

```powershell
pnpm --filter @emucat/api test:e2e e2e/browser-runtime-origin.e2e.test.ts e2e/browser-workbench.e2e.test.ts
```

The integrated test uses generated guest bytes, never proprietary assets. Neither loopback origin
is a deployed HTTPS endpoint. See the [B2 report](browser-emulation/b2-completion-report.md) for
actual results and the separate real DOS qualification.

With explicit permission to use the exact reference assets locally, rerun only
`e2e/browser-workbench.e2e.test.ts` with `EMUCAT_B2_LOCAL_DOS_E2E=1` and the absolute source paths in
`EMUCAT_B2_DOS_BIOS`, `EMUCAT_B2_DOS_CGA` and `EMUCAT_B2_DOS_FLOPPY`. This opt-in run verifies source
hashes and reads guest prompts from the live CGA canvas without adding debug access to the runtime.
It uses the same loopback-only application,
disposable database and static runtime. Do not use this setting in CI or as a substitute for the
separate authorization and controlled MARS import.

## API test workers

Each API test creates a database of its own and applies every migration to it: the isolation every test relies on.
That DDL serializes inside MariaDB, so running more test files at once mostly makes each test wait longer. On the
Windows workstation (Docker Desktop, WSL 2), the whole API suite on an otherwise idle MariaDB measured:

| `EMUCAT_API_TEST_WORKERS` | Wall time        | p95 per test   | p99 per test   | Tests over 15 s | Failures |
| ------------------------- | ---------------- | -------------- | -------------- | --------------- | -------- |
| 4 (two runs)              | 1,281 s, 1,286 s | 14.5 s, 14.1 s | 16.7 s, 16.1 s | 50, 44          | 0, 0     |
| 2                         | 1,380 s          | 8.2 s          | 10.1 s         | 2               | 0        |
| 1                         | 1,616 s          | 4.7 s          | 6.5 s          | 1               | 0        |

With 4 workers, dozens of tests run within a factor of two of the 30-second test timeout. In one run made under
slightly more load, 9 of them timed out. Two workers keep every test well inside the timeout for 7% more time, so they
are the Windows default; 4 stay the default elsewhere. Set `EMUCAT_API_TEST_WORKERS` to override it, and keep
workers × 12 well under MariaDB's `max_connections` (151).

## Rules for a test

**No sleep is a synchronization.** A test waits for the state it needs: a promise, an event, a polled condition with a
deadline (`waitFor`/`until` in the helpers), a URL, an element. A fixed delay is acceptable only where the subject is
time itself (a timeout the product applies), and the comment says so.

**Concurrency is made deterministic, not raced.** To test what happens during an operation, hold the operation at that
point, act, then release it. The SFTP test server can hold its replies: `holdReads(after)` lets `after` reads through,
holds every later one until the returned function is called, and `heldReads()` says how many are held. Archive Explorer's
cancellation tests (R2) use it to cancel at the first read, in the middle and at the last read, and to prove that one
requester leaving never stops the load others wait for.

**A test names the behaviour it proves.** When a decision changes behaviour, the tests that pinned the old behaviour are
rewritten to prove the new one, not deleted or loosened. Decision 0051, for example, made screenshots volatile media:
the e2e tests that expected a transfer to be blocked by a screenshot now prove that the transfer goes ahead, that no
screenshot is archived, and that pending screenshots still reach the server from the agent's spool.

**Browser tests find elements as a person does.** By role and accessible name (`getByRole('navigation', { name: 'VM' })`,
`getByRole('link', { name: 'Manage this VM' })`), never by position (`Screenshot 2 of`) or by a name another control may
share: a `Tags of …` button also contains a screenshot's file name, so the thumbnail is matched by its full label. They
follow the product's navigation (decision 0054): a public VM opens on its public page, **Manage this VM** leads to
General, and Version History, Local copies and restore, Notes and Screenshots are routes of their own, reached from the
VM's sidebar or opened directly.

**An effect is awaited, not assumed.** What a React component does in an effect (an event it dispatches, a request it
makes) runs after the render that shows its result is committed, and Testing Library's `findBy…` can return in
between when the machine is busy. Wait for the effect itself (`await waitFor(() => expect(spy).toHaveBeenCalled())`),
then assert how often it happened.

**A fixture follows the product's sequence.** A test that calls a step of a larger operation sets the world up the
way that operation leaves it. For example, `MediaSync::detach_pending` is called just before a VM directory is
deleted, so a test that calls it deletes the directory too; otherwise the running synchronizer may also find the
screenshot there.

**Each test cleans up what it made**, including when it fails: browser contexts are closed in `finally`, servers are
restarted if a test stopped them, and containers are removed in `afterAll`.

## Platform-specific filesystem semantics

The API runs in Linux containers in production; Windows is a development platform. Some filesystem features differ, and
the helpers in [`apps/api/test/platform.ts`](../apps/api/test/platform.ts) make the same check on each:

| Subject                 | Linux                                  | Windows                                                                          | Helper                       |
| ----------------------- | -------------------------------------- | -------------------------------------------------------------------------------- | ---------------------------- |
| A link to a directory   | Symbolic link                          | Junction: any account may make one, and `lstat` reports it as a symbolic link    | `linkDirectory`              |
| A link to a file        | Symbolic link, refused by `O_NOFOLLOW` | Needs Developer Mode, and Node has no `O_NOFOLLOW`: that case runs on POSIX only | `fileLinksRefusable`         |
| File permission bits    | Exact (`0o640`)                        | None (Node reports `0o666`); the check is "a regular, writable file"             | `expectFileMode`             |
| The temporary directory | `TMPDIR`                               | `TEMP`, then `TMP`                                                               | `redirectTemporaryDirectory` |

A case that cannot exist on a platform says so in a comment where it is skipped; nothing is skipped silently, and the
Linux assertions are unchanged. The agent's Rust tests follow the same rule with `#[cfg(unix)]` and `#[cfg(windows)]`
modules: on Windows, links among VM files are junctions (`mklink /J`), which the packaging tests create without
elevation. Decision 0051's media area is tested on both: a junction at or below an 86Box root `screenshots` directory is
set aside and never followed, and a junction anywhere else still fails the archive as unsafe.

**Compose on Windows.** `pnpm test:compose` checks that notes the API writes belong to UID/GID 1000. On Linux it reads
the owner on the host. On Windows the host's `stat` reports the Windows account, so the script reads the owner from
inside a replaced container, where Docker Desktop keeps a bind-mounted file's Linux owner: a file written as root
would show `0:0` there.

**The SFTP test image** ([`infra/docker/sftp-test`](../infra/docker/sftp-test)) disables OpenSSH's `PerSourcePenalties`.
Every connection from the host reaches the container from one address, the Docker gateway, and the e2e tests freeze
the server (`docker pause`) mid-transfer, which can crash a pre-authentication child. With penalties on, that one crash
refused every later connection in the file, the agent's and the API's alike, with `Disconnected`.

## Diagnosing a failed browser test

Set `EMUCAT_E2E_ARTIFACTS` to a directory before `pnpm test:e2e`, in PowerShell:

```powershell
$env:EMUCAT_E2E_ARTIFACTS = "$env:TEMP\emucat-e2e-artifacts"
pnpm test:e2e
```

For each failed test, every page still open is saved there as `<test>/<n>.png` (full page), `<n>.html` (the DOM) and
`<n>.txt` (the URL, the browser console, page errors, failed requests and 4xx/5xx responses), from
[`apps/api/e2e/artifacts.ts`](../apps/api/e2e/artifacts.ts). Without the variable nothing is recorded. To run one file or
one test:

```powershell
cd apps/api
npx vitest run --config e2e/vitest.config.ts e2e/restore.e2e.test.ts -t "interruptions"
```

The e2e tests in a file are one scenario around one running agent and run in order, so a filtered run still runs the
file's `beforeAll` setup.

## Browser tests of the web application

`pnpm --filter @emucat/web test:browser` builds Archive Explorer alone (`apps/web/e2e/harness`) with the
application's own Vite configuration, serves it the way the web container's nginx does (its MIME table, `nosniff`),
and drives it with Playwright against a stand-in for the archive routes of the API. It needs no database, Docker or
agent. It proves what jsdom cannot: the archive worker and PDF.js's worker load as module workers with nginx's types,
nested archives open, preview (canvas, PDF, legacy images) and download with exact bytes, no request leaves the
origin, no console error is logged, and the page stays responsive while the worker indexes archives of 1 to 64 MiB.

Each file builds what it serves first, with `runVite` from [`e2e/vite-build.ts`](../apps/web/e2e/vite-build.ts): the
Vite command line of this workspace's `node_modules`, run by the Node.js running the tests. No shell and no `npx` is
involved, so it starts the same way on Windows and Linux, nothing is downloaded, arguments keep their boundaries
(paths with spaces included), and a failed build fails the file. (`npx` is `npx.cmd` on Windows, which cannot be
started without a shell: the suite used to stop at `spawnSync npx ENOENT`.) `test/e2e-vite-build.test.ts`, part of
`pnpm test`, checks the launcher on both platforms.

The browser itself is not downloaded either: Playwright's `playwright-core` drives an installed one. No
`playwright install` is needed or used. It launches Edge, then Chrome. Elsewhere, name a Chromium binary:

```powershell
$env:EMUCAT_BROWSER_PATH = "C:\Program Files\Google\Chrome\Application\chrome.exe"
pnpm --filter @emucat/web test:browser
```

```bash
EMUCAT_BROWSER_PATH=/usr/bin/chromium pnpm --filter @emucat/web test:browser
```

`EMUCAT_BROWSER_SCREENSHOTS=<directory>` also saves screenshots and the measurements as `measurements.json`.

The header browser tests check Light, Dark and System across reloads, keyboard focus and dismissal, the account
menu, Admin readiness, and touch controls at 320 px. They save `header-*.png` when screenshots are enabled.
For the same sign-in and sign-out flow against the real API and a disposable MariaDB database, run
`pnpm --filter @emucat/api test:e2e e2e/header-auth.e2e.test.ts` after `pnpm build:contracts` and `pnpm db:up`.

The same command runs `e2e/version-history.browser.test.ts` (decision 0059). It builds the **whole** application into
`apps/web/e2e/dist-app` (ignored by Git), serves it with nginx's `try_files … /index.html` fallback, and answers only
the routes Version History reads, from the synthetic histories in `e2e/version-history-fixtures.ts`. It checks card
height and one toolbar row on a wide screen, tooltips on hover and keyboard focus, a disabled action's reason, the
Info panels inside the window and the focus returned on Escape, the dialogs each action opens, branch collapse, the
sidebar icons, both themes, no sideways scrolling at 390 px, Archive Explorer opening from **View contents**, no
request other than `GET`, and no console error. Its screenshots are named `version-history-*.png`, or with the prefix
in `EMUCAT_BROWSER_SCREENSHOT_PREFIX`, for before-and-after comparisons.

`e2e/operations.browser.test.ts` (decision 0060) uses the same build against a stand-in whose operations listing each
test sets: the spinner's animation (and 3 s under reduced motion), indicators within a card's one toolbar row, details
inside the window, several operations on a 390 px phone, both themes, endings with the tree read again, an unavailable
status and its recovery, and the General page. `EMUCAT_BROWSER_DIST=<built app> EMUCAT_BROWSER_CAPTURE_ONLY=1` captures
only General from another build, for before-and-after screenshots.

## Linux validation from Windows

The API runs on Linux in production, so the platform-specific assertions are also run there, from a Windows checkout,
with Docker. Both commands copy the checkout into the container, so that the Windows `node_modules` and `target` are
never used, and run the tests as an unprivileged user (UID 1000), since root would pass permission checks that a real
account fails. Run them from the repository root in Git Bash (Windows PowerShell 5.1 drops the double quotes inside
the `bash -c` script, so the container runs something else), with `pnpm db:up` done and nothing else using MariaDB:
a MariaDB shared with another test run is slowed by every database's migrations, and tests then time out in their
setup.

The whole API suite, on the development MariaDB's network (`emucat_default`, where it is `emucat-mariadb-1:3306`). The
root password comes from the copied `.env`, and nothing is printed:

```bash
MSYS_NO_PATHCONV=1 docker run --rm --network emucat_default -v "$(pwd -W):/src:ro" -e DB_HOST=emucat-mariadb-1 -e DB_PORT=3306 -e CI=true node:22.22.3-bookworm-slim bash -c 'set -e; corepack enable; mkdir /work; tar -C /src --exclude=node_modules --exclude=target --exclude=.git -cf - . | tar -C /work -xf -; chown -R node:node /work; su node -c "export COREPACK_ENABLE_DOWNLOAD_PROMPT=0; cd /work && pnpm install --frozen-lockfile && pnpm build:contracts && cd apps/api && npx vitest run"'
```

The whole agent suite. Its tests read the shared fixtures of `packages/contracts/fixtures` (`include_str!`), so
those are copied with `agent/`; `--cpus` keeps the build from starving anything else running:

```bash
MSYS_NO_PATHCONV=1 docker run --rm --cpus=4 --memory=6g -v "$(pwd -W):/src:ro" rust:1-bookworm bash -c 'set -e; useradd -m -u 1000 t; mkdir /work; tar -C /src --exclude=node_modules --exclude=target --exclude=.git -cf - agent packages/contracts/fixtures | tar -C /work -xf -; chown -R t:t /work; su t -c "export PATH=/usr/local/cargo/bin:\$PATH CARGO_HOME=/usr/local/cargo; cd /work/agent && cargo test --locked --no-fail-fast"'
```

Add `--test packaging` (for example) after `--no-fail-fast` to run one file; `cargo build --examples` first if that
file starts `fake_vboxmanage` or `fake_emulator`, since only a whole-suite `cargo test` builds the examples.

### Agent tests that do not apply on Linux

The agent is a Windows program. On Linux it builds, and nearly all of its tests run there too, but
these are ignored off Windows, with the reason in the attribute, so that `cargo test` lists them as `ignored` rather
than hiding them. Each runs on Windows, and in CI's Windows job:

| Tests                                                                                                                                                                                                                                       | Why they cannot run on Linux                                                                                                                                                                                                                                                                                                                                |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 6 in `tests/ova_import.rs` `command_line` (pairing, credentials, exit codes 4, 5, 6)                                                                                                                                                        | They run the real `emucat-agent import-ova`, which must first read the agent's credential. The agent stores it with DPAPI, on Windows only (decision 0009); elsewhere `platform_store` refuses everything, so these commands cannot be paired. `without_a_credential_store_the_command_says_so_and_exits_4` (Linux only) proves what happens there instead  |
| `tests/registration.rs`: `a_replaced_directory_is_not_the_one_that_was_archived`, `a_substituted_directory_with_the_same_screenshot_is_refused`; `tests/restore.rs`: `a_directory_that_is_not_this_restores_is_never_touched_after_a_crash` | They delete a directory and create another one with the same name, and expect the agent to see that it is not the same directory. On Linux its identity is (device, inode), and a new directory often gets the inode just freed (13 times in 20 in a container), so the check cannot tell them apart; NTFS file IDs change. Root or not makes no difference |

Everything else passes on Linux, as UID 1000 and as root alike. Run it as an unprivileged user anyway: it is the
account the agent's permission checks are written for.

**Cargo's build-directory layout.** From Cargo 1.100, test executables are no longer in `target/<profile>/deps` but in
`target/<profile>/build/emucat-agent/<hash>/out`, while examples stay in `target/<profile>/examples`. Tests that start
an example find it with `example()` in [`agent/tests/support/mod.rs`](../agent/tests/support/mod.rs), which works with
either layout; never derive its path from `current_exe()` by a fixed number of `parent()` calls.

**Fakes run concurrently.** The agent starts several `fake_vboxmanage` commands at once, and each appends to the same
call log. A line must be written with one `write_all` of the whole line: `writeln!` writes its pieces separately, and
two processes then interleave them into one unreadable line.

## ZIP64 archives

`apps/api/test/zip64.test.ts` covers the server's ZIP64 reading and rewriting ([decision 0061](decisions/0061-zip64-duplicate-records.md)),
including archives beyond 4 GiB and files of 3.75 GiB or more. Those archives are virtual: their zeros are produced
only when read (`buildZip64Layout` in `test/archive-sources.ts`), so the suite writes no large file. It takes about 17
seconds, mostly computing the CRC and SHA-256 of 4 GiB of zeros, once per length.

To check a real, large archive through the same code, which the normal suite never does, run on a copy you can read:

```powershell
pnpm --filter @emucat/api exec tsx test/tools/validate-zip-archive.ts C:\path\to\archive.zip
```

It prints the resolved central directory, inspects the archive against its own manifest, and hashes every file up to
64 MiB (`--hash-max <bytes>` changes that; larger files have their first 4 MiB read through the extraction path).
`--rewrite <target.zip> <new VM name>` also writes a server clone of it and checks that too: the target must not
exist, and needs as much free space as the archive. The archive itself is only read.

The browser-local reader of nested archives follows the same policy (decision 0061, "The browser-local reader").
`apps/web/test/archive-local/zip64.test.ts` mirrors the server's cases one for one, and adds the browser's own limits
on resolved values (a small archive declaring 5 GiB, a size that lies, the memory budget, the depth limit, nested
ZIP64 inside ZIP and ZIP64). `zip64Layout` in `apps/web/test/archive-local/fixtures.ts` builds those archives in
memory with exactly the ZIP64 records asked for (`agent`: the placeholder record, then the real one; `single`; `none`;
or raw records from `zip64Data`), so they are a few KiB each. `test/archive-nested.test.tsx` opens one through the
interface. Both run with the rest of the web suite:

```bash
pnpm --filter @emucat/web exec vitest run test/archive-local/zip64.test.ts test/archive-nested.test.tsx
```

## Disk images

Disk Image Explorer ([decision 0062](decisions/0062-disk-image-explorer.md)) is tested against images made by
independent tools, never by EmuCat:

| File (`apps/api/test/`)                 | What it covers                                                                                                                                                                                                                                                                                                                                                         | Needs                                                         |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| `disk-synthetic.test.ts`                | Every format, scheme and filesystem on the images of `fixtures/disk`, against `fixtures/disk/reference.txt`                                                                                                                                                                                                                                                            | Nothing (also in the image `verify`)                          |
| `disk-malformed.test.ts`                | Damaged headers, tables, chains and loops; every one a typed error within its budget, never a hang or a crash                                                                                                                                                                                                                                                          | Nothing (also in the image `verify`)                          |
| `disk-explorer.test.ts`                 | The routes through a real SFTP repository: sources, refusals, sessions, revalidation, cancellation, bytes read                                                                                                                                                                                                                                                         | MariaDB                                                       |
| `disk-fixtures.test.ts`                 | The seven real images of the acceptance set, read from files, against 7-Zip and libguestfs references                                                                                                                                                                                                                                                                  | `EMUCAT_DISK_FIXTURES=1`, the images                          |
| `disk-fixtures-archive.test.ts`         | The same seven through the API and SFTP, each inside a virtual stored ZIP64 archive                                                                                                                                                                                                                                                                                    | `EMUCAT_DISK_FIXTURES=1`, MariaDB                             |
| `deflate-index.test.ts`                 | The Deflate checkpoint engine against node:zlib: every block kind, unaligned checkpoints, refusals, beyond 4 GiB, seeded mutation fuzzing                                                                                                                                                                                                                              | Nothing (also in the image `verify`)                          |
| `deflate-preparations.test.ts`          | Preparations: shared builds, consumers, heartbeats, queue, deadline, cache budget and pins, invalidation                                                                                                                                                                                                                                                               | Nothing (also in the image `verify`)                          |
| `disk-preparation.test.ts`              | Large Deflated images through the API and SFTP: the extensionless disk, NTFS, who may see a preparation, cancel, refusals, a replaced archive                                                                                                                                                                                                                          | MariaDB                                                       |
| `disk-fixtures-deflate.test.ts`         | Real images Deflated in memory as the agent stores them, prepared and browsed through the API, integrity checked before and after                                                                                                                                                                                                                                      | `EMUCAT_DISK_FIXTURES=1`, MariaDB                             |
| `deflate-bench.test.ts`                 | Build throughput, event-loop delay, random-read latency, concurrent builds                                                                                                                                                                                                                                                                                             | `EMUCAT_DEFLATE_BENCH=1`                                      |
| `disk-head-hint.test.ts`                | The disk candidate hint of entry details: each verdict, unsupported formats, the head probe unchanged                                                                                                                                                                                                                                                                  | Nothing (also in the image `verify`)                          |
| `deflate-esi.test.ts`                   | ESI v1 rule by rule, the agent's bytes for a shared vector, the seekable source's segment checks, seeded mutation fuzzing of records and streams                                                                                                                                                                                                                       | Nothing (also in the image `verify`)                          |
| `disk-seekable.test.ts`                 | Seekable images through the API and SFTP: opened without preparation, unsupported index, a rejected index falling back once, a server clone keeping the index; concurrent reads across restart points, NTFS through the index, a connection lost mid-segment, cancellation, a replaced archive, nothing written (`EMUCAT_SEEKABLE_METRICS=<file>` for bytes and reads) | MariaDB                                                       |
| `disk-container-stress.test.ts`         | Combined load against the production API image in a Linux container, hardened as Compose runs it, at 1 GiB: memory accounting, event-loop delay, readiness, refusals, cleanup, nothing written                                                                                                                                                                         | `EMUCAT_CONTAINER_STRESS=1`, Docker, MariaDB                  |
| `disk-read-amplification.test.ts`       | Bytes read from the repository for one guest file, stored and through an index; a second read from memory                                                                                                                                                                                                                                                              | MariaDB; `EMUCAT_AMPLIFICATION_OUT=<file>` records them       |
| `disk-stress.test.ts`                   | Combined load: large preparations, stored and NTFS disks, previews, downloads, repeated; memory growth bounded                                                                                                                                                                                                                                                         | `EMUCAT_STRESS=1`, MariaDB                                    |
| `disk-real-archives.test.ts`            | The owner's real agent archives (DOS 6.22, NT 4.0) through the web app's request sequence, integrity checked                                                                                                                                                                                                                                                           | `EMUCAT_REAL_ARCHIVES=1`, the archives (below)                |
| `zip64-beyond-4gib.test.ts`             | A 9 GiB entry of a real agent ZIP64: the index over 4.9 GB, reads past 4 and 8 GiB; the API listing and preview past 4.9 GB                                                                                                                                                                                                                                            | `EMUCAT_BIG_ZIP64=<zip>`                                      |
| `disk-vmdk.test.ts`                     | VMDK (decision 0066): the three profiles made from the public RAW disk, every refusal, malformed structures, cancellation, budgets, and the tracked decoder memory of the real XP browse (a fixture-specific measurement under the 512 KiB guardrail, not a general bound); with `EMUCAT_VMDK_ASSESSMENT`, the owner's real VirtualBox images against QEMU and 7-Zip   |
| `disk-vmdk-archives.test.ts`            | Each VMDK profile through the API and SFTP as an OVA member, ZIP Stored, ZIP64 Stored, small Deflated, legacy-prepared and seekable, browsing exactly as the RAW disk in the same archive; an NTFS VMDK in an OVA                                                                                                                                                      |
| `disk-vmdk-real.test.ts`                | Opt-in (`EMUCAT_VMDK_ASSESSMENT`): the owner's Xenix and XP OVAs and DOS and XP VMDKs through the managed routes against independent references (representative guest files, not every file), and a second pass in the same open session reading nothing from the repository; `EMUCAT_VMDK_MANAGED_OUT` writes metrics                                                 |
| `../e2e/disk-vmdk.e2e.test.ts`          | An OVA's VMDK and Stored/Deflated VMDKs in a real browser: Disk overview facts and virtual capacity, browse, preview, information, download, switching disks, close and reopen, cleanup; Edge, then Chrome, or `EMUCAT_BROWSER_PATH` (Chromium on Linux: not yet run)                                                                                                  |
| `../e2e/disk.e2e.test.ts`               | Sign in, expand, browse, preview, download, refusals and cleanup in a real browser against a real OpenSSH server                                                                                                                                                                                                                                                       | As `pnpm test:e2e`                                            |
| `../e2e/disk-extensionless.e2e.test.ts` | The extensionless Deflated disk from its candidate card to its Disk overview and partitions, Hex on request, refusals, a `.qcow2.img`; optionally the real archive                                                                                                                                                                                                     | As `pnpm test:e2e`; `EMUCAT_REAL_ARCHIVES=1` for the real one |

The synthetic images are small and gzipped (`fixtures/disk/*.gz`). To make them again, with Docker:

```powershell
node apps/api/scripts/generate-disk-fixtures.mjs
```

It runs `fixtures/disk/generate.sh` in a Debian container that has qemu-utils, dosfstools, mtools, fdisk, gdisk,
genisoimage, ntfs-3g and libguestfs (an image name as its argument; the default, `emucat-assess-diskref:local`, is the
feasibility assessment's), and writes the images and `reference.txt`, whose values those tools read back.

The real images are private and large, so they are never committed. `disk-references.ts` names their paths (or set
`EMUCAT_DISK_FIXTURE_<1–7>`) and what 7-Zip and libguestfs read in them. The tests open them read-only and check each
image's size and modification time before and after. `EMUCAT_DISK_METRICS=<file>` makes the archive test write what
it measured (time, bytes read, reads) as JSON:

```powershell
$env:EMUCAT_DISK_FIXTURES = "1"; pnpm --filter @emucat/api exec vitest run test/disk-fixtures.test.ts test/disk-fixtures-archive.test.ts
```

**Real agent archives** (decision 0064). `disk-real-archives.test.ts` takes the first `.zip` of the local agent's
cache (`EMUCAT_AGENT_CACHE`, default the development PC's) as the DOS 6.22 archive, or `EMUCAT_REAL_ARCHIVE_DOS622`;
`EMUCAT_REAL_ARCHIVE_DOS622_VM` names the VM of a clone's archive, and `EMUCAT_REAL_ARCHIVE_NT40` the NT 4.0 one.
`EMUCAT_REAL_METRICS=<file>` writes what it measured. The archives are only read, and their size, modification time
and SHA-256 are compared before and after. `zip64-beyond-4gib.test.ts` reads the Seekable Deflate assessment's
`big9g-legacy.zip` in place (`EMUCAT_BIG_ZIP64_OUT=<file>` for the measurements). The e2e
`disk-extensionless.e2e.test.ts` saves screenshots to `EMUCAT_E2E_SCREENSHOTS=<directory>`; they may show private
guest names, so they are not committed.

```powershell
$env:EMUCAT_REAL_ARCHIVES = "1"; pnpm --filter @emucat/api exec vitest run test/disk-real-archives.test.ts
```

With archives written by an M4 agent, set `EMUCAT_REAL_ARCHIVES_SEEKABLE=1`: each large disk must then open at once
through its seek index, with `integrity: segments` and no preparation.

**Seekable packaging of real VMs** (decision 0065). Two opt-in agent tests, never run by the normal suite:

- `agent/tests/real_seekable_packaging.rs` packages real VM directories through `build_archive`
  (`EMUCAT_M4_VMS="86box=<dir>;qemu=<dir>"`, archives and `summary.json` into `EMUCAT_M4_OUT`), checks every file of
  every VM unchanged (size, modification time, SHA-256), and decodes every segment of every seekable entry alone against
  the manifest's SHA-256.
- `agent/tests/real_archive_restore.rs` restores archives as a restore does (`EMUCAT_RESTORE_ARCHIVES="86box=<vm>=<zip>;…"`,
  into `EMUCAT_RESTORE_DIR`). It uses only the extraction API of decision 0052, so the same file, copied into a
  worktree of an earlier commit, restores M4 archives with that earlier agent.

```powershell
cargo test --release --manifest-path agent/Cargo.toml --test real_seekable_packaging -- --ignored --nocapture
```

`pnpm test:sftp` also runs the agent's two ZIP64 packaging tests: a 4 GiB seekable entry (one ZIP64 record, an index
of 1,024 restart points, segments decoded alone) and an entry whose local header lies beyond 4 GiB
(`EMUCAT_ZIP64_OUT=<dir>` keeps that archive, for other readers).

**The Disk overview's layout** (M4). `apps/web/e2e/disk-overview-layout.browser.test.ts` measures the partition
table's box in a real browser (its `scrollWidth`/`scrollHeight` against its client size, and anything laid out
outside it) for five window sizes, both themes, one to twelve partitions, long labels, a resized tree and Hex and
back. `EMUCAT_BROWSER_SCREENSHOTS=<dir>` writes its screenshots there; they are not committed.

```powershell
$env:EMUCAT_STRESS = "1"; pnpm --filter @emucat/api exec vitest run test/disk-stress.test.ts
```

**The same load in the production container** (M4). `disk-container-stress.test.ts` runs the production API image
(`EMUCAT_CONTAINER_IMAGE`, default `emucat-api:m4-final`: build it first with
`docker build -f deploy/docker/api.Dockerfile --target runtime -t emucat-api:m4-final .`) with Compose's hardening and
its 1 GiB limit, against a test database and the SFTP test server of the other suites (reached as
`host.docker.internal`), and drives it over HTTP from the test process. A read-only probe loaded with `NODE_OPTIONS`
(`test/tools/container-probe.mjs`) reports event-loop delay, RSS and threads; the container's cgroup reports its
memory, peak and OOM events. Two phases of rounds are each followed by an idle wait past the sessions' idle time, so it
takes about 5 minutes. Optional real archives join it (`EMUCAT_CONTAINER_REAL_SEEKABLE`, `EMUCAT_CONTAINER_REAL_LEGACY`:
agent archives of `486-dos622ita`). It removes its container, database user and directories.

Since M5 the load includes VMDK disks (each profile Stored, an NTFS VMDK, a Deflated front-indexed VMDK, a seekable and
a legacy-prepared Monolithic Sparse, and two footer VMDKs in an OVA read in place). `EMUCAT_CONTAINER_STRESS_MINUTES`
keeps the first phase going for that many minutes (15 for M5 acceptance); `EMUCAT_CONTAINER_REAL_OVA`
(`<ova>::<member>;…`) adds the owner's real OVAs, read in place and left unchanged; `EMUCAT_CONTAINER_LOGS_OUT` keeps
the container's log and exit state, and `EMUCAT_CONTAINER_NODE_REPORT=1` adds Node's report of a fatal error or an
uncaught exception to it. The report's `harness` section records, for the in-process SFTP repository, every connection
accepted (with its peer address and port) and how long it took to become ready, and any stall of the harness's own
event loop over 1 s. Its `connections` section (M5.1) lists each repository connection attempt the API logged as not
completed (`Repository connection attempt did not complete`, with how long TCP and the SSH handshake took and the
attempt's source port), matched to the repository's record of the same TCP connection where the ports agree, and each
`502` request with its request id, start and end. On Docker Desktop the container reaches the repository through
address translation, so attempts and repository records do not match by port there; on a native Linux bridge they do.
The M5 run's fifteen `502 repository_unreachable` were observed in the Docker Desktop environment; their cause was not
established (M5.1 report).

An optional representative guest file can be hashed on each real OVA in the post-workload pass:
`<ova>::<member>::<partition>::<root file>::<sha256>`. `afterSummary` gives the disks reopened and the guest hashes
configured and executed; each configured hash is asserted when it runs.

**Native Linux network (M5.1).** By default the test repository listens on `127.0.0.1` and the container reaches it
and the database as `host.docker.internal`, which suits Docker Desktop. A native Linux host runs the container on a
dedicated bridge network instead, and the test repository listens only on that network's gateway address:

| Variable                     | Meaning                                                                                                              |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `EMUCAT_TEST_SFTP_HOST`      | The single address the in-process SFTP test server listens on (default `127.0.0.1`; `0.0.0.0` and `::` are refused)  |
| `EMUCAT_CONTAINER_NETWORK`   | The Docker network the API container joins (`docker run --network`); default Docker's own                            |
| `EMUCAT_CONTAINER_DB_HOST`   | The database host as the container reaches it (default `host.docker.internal`)                                       |
| `EMUCAT_CONTAINER_DB_PORT`   | The database port as the container reaches it (default `DB_PORT`, then `3307`)                                       |
| `EMUCAT_CONTAINER_SFTP_HOST` | The repository host as the container reaches it, also the name in its `known_hosts` (default `host.docker.internal`) |

Before the timed workload the harness checks, from inside the API container, `GET /api/v1/ready` (database and
migrations `ok`) and Test Server Connection on the test repository (every step, host key included); it stops there if
either fails, and the report's `preflight` section records both. The full procedure is
[the M5.1 native Linux runbook](runbook-m5-1-native-linux-acceptance.md).

```powershell
$env:EMUCAT_CONTAINER_STRESS = "1"; $env:EMUCAT_CONTAINER_STRESS_OUT = "$env:TEMP\container-stress.json"; pnpm --filter @emucat/api exec vitest run test/disk-container-stress.test.ts
```

**Fuzzing the Deflate engine.** `apps/api/deflate-wasm/fuzz` is a cargo-fuzz crate, outside the workspace, on Rust
nightly (its own `rust-toolchain.toml`). `build_extract` is differential: the engine's build, fed in fuzz-chosen chunks,
must agree with a one-shot zlib-rs inflate on validity, length and CRC-32, every checkpoint's window must be the
reference's bytes, and every checkpoint must extract them again (miniz_oxide cross-checks the output whenever it also
accepts). `extract_raw` drives the ABI and its state machine with arbitrary calls. It needs Linux (or WSL, or Docker)
and `cargo install cargo-fuzz`; run it from the engine crate (`apps/api/deflate-wasm`), where cargo-fuzz finds `fuzz/`:

```bash
cd apps/api/deflate-wasm && cargo +nightly fuzz run -O build_extract -- -max_total_time=1200 -max_len=65536
```

Its `corpus`, `artifacts`, `target` and `Cargo.lock` are ignored: a crash found is replayed with
`cargo +nightly fuzz run build_extract fuzz/artifacts/build_extract/<file>`, fixed, and kept as a test in `deflate-index.test.ts` if
it shows an engine defect. It is not in CI: a time-boxed run is part of a release's hardening, as in M3.

The NTFS reader is `apps/api/ntfs-wasm` compiled to `apps/api/wasm/ntfs-reader.wasm`, which is committed. After a
change to the crate, rebuild it with Rust 1.99.0 and the `wasm32-unknown-unknown` target, or in Docker when `cargo`
is not installed; `--check` rebuilds and fails if the committed module differs (the `ntfs-wasm` CI job runs it):

```powershell
pnpm --filter @emucat/api build:ntfs-wasm
```

```powershell
node apps/api/scripts/build-ntfs-wasm.mjs --check
```

## Troubleshooting

| Symptom                                                 | Cause and remedy                                                                                                                                                                                                                             |
| ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Database tests need MARIADB_ROOT_PASSWORD`             | No `.env`: run `pnpm env:init`, then `pnpm db:up`                                                                                                                                                                                            |
| `Cannot connect to MariaDB for tests`                   | MariaDB is not running: `pnpm db:up`                                                                                                                                                                                                         |
| API tests time out (`Test timed out in 30000ms`)        | MariaDB is shared or overloaded: run one suite at a time, and keep the default worker count (see "API test workers"). Each test applies every migration to a database of its own, and that DDL serializes                                    |
| `Too many connections`                                  | Too many API test workers: lower `EMUCAT_API_TEST_WORKERS` (default 2 on Windows, 4 elsewhere)                                                                                                                                               |
| e2e: `Cannot connect to 127.0.0.1:<port>: Disconnected` | An SFTP test image built before `PerSourcePenalties no`: remove `emucat-sftp-test:local` (`docker image rm emucat-sftp-test:local`); the tests build it again                                                                                |
| e2e: `Build the agent first`                            | Run the suite with `pnpm test:e2e`, which builds the agent, or `cargo build --manifest-path agent/Cargo.toml` first                                                                                                                          |
| e2e: a browser element times out                        | Run again with `EMUCAT_E2E_ARTIFACTS` set, and read the saved page, DOM and console for that test                                                                                                                                            |
| `pnpm test:compose` or `test:deploy` fails to start     | Docker Desktop is not running, or Git Bash is not installed, or `bash` is WSL's (`C:\Windows\system32\bash.exe`, error `failed to connect to the docker API at unix:///var/run/docker.sock`): put `C:\Program Files\Git\bin` first on `PATH` |

Interrupted runs can leave `emucat_test_*` databases behind. They hold no connections and no test reads them again.

## Targeted regression commands

Run from the repository root in PowerShell, with the fnm Node.js on `PATH`:

```powershell
# The ZIP64 regressions of decision 0061, server and browser
pnpm --filter @emucat/api exec vitest run test/zip64.test.ts test/archive-explorer.test.ts test/clones.test.ts
pnpm --filter @emucat/web exec vitest run test/archive-local/zip64.test.ts test/archive-nested.test.tsx
# Disk Image Explorer (decision 0062), server and browser; the real images need EMUCAT_DISK_FIXTURES=1
pnpm --filter @emucat/api exec vitest run test/disk-synthetic.test.ts test/disk-malformed.test.ts test/disk-explorer.test.ts
pnpm --filter @emucat/web exec vitest run test/disk-explorer.test.tsx test/archive-nested.test.tsx
# The browser launcher and the screenshot announcement
pnpm --filter @emucat/web exec vitest run test/e2e-vite-build.test.ts test/capture.test.tsx
# The agent tests made deterministic in M0.2
cargo test --manifest-path agent/Cargo.toml --lib qmp::
cargo test --manifest-path agent/Cargo.toml --test media a_spooled_screenshot_the_server_no_longer_accepts_is_given_up
cargo test --manifest-path agent/Cargo.toml --test virtualbox_management
# One e2e file (it runs the file's whole scenario)
cd apps/api; npx vitest run --config e2e/vitest.config.ts e2e/restore.e2e.test.ts -t "public cover"
```

The full regression, one suite at a time (the API and e2e suites must not share MariaDB):

```powershell
pnpm lint
pnpm check
pnpm test
pnpm test:e2e
pnpm --filter @emucat/web test:browser
pnpm test:sftp
pnpm test:deploy
pnpm test:compose
pnpm build
```

## Test resources left behind

A complete run leaves nothing of its own: databases, containers (`emucat-e2e-*`, `emucat-smoke-*`), temporary
directories and browser processes are removed by the tests. What may remain, and is safe to remove by hand once no
suite is running:

| Resource                                       | Left by                                | Remove with                                                  |
| ---------------------------------------------- | -------------------------------------- | ------------------------------------------------------------ |
| `emucat_test_*` databases                      | An interrupted API or e2e run          | `DROP DATABASE` each one, after checking no suite is running |
| `apps/web/e2e/dist`, `apps/web/e2e/dist-app`   | `test:browser` (ignored by Git)        | Nothing needed; the next run replaces them                   |
| `emucat-sftp-test:local`, `emucat-deploy-test` | `test:sftp`, `test:e2e`, `test:deploy` | Kept on purpose, as a build cache                            |

Never use `docker system prune` or `docker volume prune` on the workstation: they would also remove the development
MariaDB volume (`emucat_mariadb-data`) and unrelated containers.

## Known environment limitations

- The e2e suite runs on Windows only: it drives the Windows agent, with DPAPI and Windows paths.
- The agent tests listed under "Agent tests that do not apply on Linux" are ignored off Windows.
- On Linux, building the agent's library warns that `process::same_image` is never used (it serves the Windows
  launcher only). `cargo clippy --all-targets -- -D warnings`, as CI's Ubuntu job runs it, turns that warning into an
  error. Left as a follow-up: the fix is in agent source, outside a test-only change.
- On Windows, a file symbolic link cannot be created without Developer Mode, and Node has no `O_NOFOLLOW`, so the
  notes test that a file link is refused runs on Linux only.
- File permission bits do not exist on Windows; their exact values are checked on Linux only.
- The real-OVA tests (`archive-explorer-real-ova.test.ts`, and the real-OVA case of `tar-termination.test.ts`) run
  only when `EMUCAT_OVA_FIXTURE` names a local OVA file; no OVA is in the repository.
