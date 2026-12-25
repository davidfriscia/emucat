# C1d — Validation report

**NO-GO for publication and owner acceptance pending remaining qualification.** The local and
live `origin/develop` baseline was `f39bf3b3cc756ea5da4fe924ad2447a0e4e4db34`.
C1d includes normal volatile execution, version clones, Dry Run and the three completion actions.
The architectural correction removes AppContainer. The old candidate
`ff4eec72038ab827ee44b730f2af5d4da49defd9` and its exact-SHA gates do not qualify the
corrected candidate. Exact commands, results, artifact identity and any unresolved cases for
the corrected SHA are recorded in the separate candidate receipt to avoid a self-reference.
No operational MARS, MOON, NAS or VPS was accessed.

## Fixtures and evidence

- Local read-only package inspection used `emucat-agent.exe emulator-package inspect-source`
  with `--directory <local-source>`. It reported 86Box 4.2.1, 1,003 files, exact Package ID
  `1d9ca3fc8167d21bcfe8ad102b754fa721482337608029120cdb579585c85857`, and 5.3.0, 1,249 files,
  exact Package ID `88aa0bc7f98d811132d8179a15330800013731a98bc16eb30fa3fd1e293b88a2`.
  Inventory is not startup, boot or compatibility evidence.
- The tests use isolated Windows directories, a disposable loopback MariaDB 11.8.6 instance
  and either the test SFTP server or a dedicated OpenSSH container. The real case copies a
  DOS fixture with an initially absent `EMUVER.TXT`: a usable emulator window and the guest's
  `VER` receipt are checked separately. No original VM is used as a working copy and no private
  source, runtime, disk, ROM, credential or configuration is included in Git.
- In the successful real run, Chromium submitted the 4.2.1 master clone with the exact 5.3.0
  package ID. The server published the clone over OpenSSH before the Agent installed the target.
  Launch then resolved to the target's exact installed executable and presented the managed
  window. The copied guest wrote its previously absent DOS `VER` receipt, and both package
  source inventories, the guest template, and the registered source working copy still matched
  their pre-run fingerprints. The earlier fixture without matching machine NVRAM opened an
  emulator window but did not produce the guest receipt. Neither result is a Dry Run, a general
  compatibility guarantee or evidence of owner LAN access.
- The extended direct SFTP campaign exercised the four VM and package placement combinations.
  With no installed target, a temporary start did not create an installed copy; with the target
  installed, the volatile process again used a distinct session-owned image and the installed
  inventory was unchanged. The volatile process survived replacing the Agent, was stopped by
  the replacement and the session package disappeared. A separate local Windows Job test
  verified that the primary can exit while a descendant keeps the Job active. Remote Snapshot
  with a volatile emulator stopped normally, published its snapshot and cleaned up independently.
- The same campaign passed with direct Agent SFTP deliberately unreachable and the application
  relay serving the Windows Agent. The API still reached an isolated OpenSSH repository.
  The harness uses loopback HTTP, not TLS, so this is not production HTTPS or ingress evidence.
- The corrected suite checks that Agent and emulator have the same user SID, neither token
  is elevated, and the emulator runs in the ordinary user process context. The available host
  account is an administrator with a medium-integrity, deny-only Administrators SID. That
  is not a standard account; the [MARS runbook](c1d-mars-rollout.md) specifies the remaining
  test with an existing standard account.
- The workspace path tests assert contained absolutes become relative, and external writable
  paths, hard links and reparse points cannot pass preflight. The corrected native fixture
  compares source and installed package fingerprints, uses a fresh guest-written receipt
  rather than a window alone, and preserves the previous receipt under a second name to
  measure a boot after tested-clone relaunch. The memory setting is changed in the stopped
  copy, not through the 86Box GUI. These are functional and persistence checks, not a claim
  that the emulator cannot open user-selected external files.
- Working-tree logs, where available, are the `c1d-*.log` files in the local development session's
  `files` directory. These identify their run, not a published revision.

## Acceptance criteria

“Partial” identifies the evidence and the uncleared portion. “Not qualified” is not a pass.
The matrix is a coverage map for the milestone; exact-SHA results and amended Q01–Q07 are
in the candidate receipt. Earlier run commands retained below are diagnostic history, not
evidence carried over to the corrected SHA.

| AC  | Result        | Evidence or residual requirement                                                                  |
| --- | ------------- | ------------------------------------------------------------------------------------------------- |
| 01  | Partial       | Real managed clone used its exact binding; full existing-VM acceptance remains open.              |
| 02  | Partial       | Real first Start installed exact bytes; later persistent starts used that path.                   |
| 03  | Pass          | Real temporary start with the target absent; no persistent installation was added.                |
| 04  | Pass          | Real temporary start with the target present used a distinct executable and root.                 |
| 05  | Pass          | All four combinations ran with 86Box 5.3.0 and independent VM/package paths.                      |
| 06  | Pass          | Real normal and forced stops removed temporary packages; child lifetime tested.                   |
| 07  | Pass          | Before-and-after fingerprints matched for the installed package after temporary use.              |
| 08  | Partial       | Real local restore and Remote Snapshot publication passed; Save Master and sync open.             |
| 09  | Pass          | Master clone published with a different Package ID in API tests and Chromium.                     |
| 10  | Pass          | Selected snapshot created a single new master containing the snapshot's disk bytes.               |
| 11  | Pass          | The source binding was unchanged; MariaDB rejected rebinding the clones.                          |
| 12  | Pass          | API and web distinguished different digests for the same commercial version.                      |
| 13  | Pass          | Verified new identity, copied display name/description, privacy and empty Gallery.                |
| 14  | Pass          | Verified distinct keys, selected disk content, unchanged source archive and copy.                 |
| 15  | Pass          | Both the API and Chromium cloned the source without a prior Dry Run.                              |
| 16  | Pass          | Dry Run from the existing verified 5.3.0 install, with a reuse receipt and no transport.          |
| 17  | Pass          | The other run acquired 5.3.0 temporarily, without an installed copy afterward.                    |
| 18  | Pass          | Exact 5.3.0 executable and independent guest-written MS-DOS 6.22 receipt observed.                |
| 19  | Partial       | Source and installed package fingerprints; full interactive GUI/NVRAM matrix open.                |
| 20  | See receipt   | Corrected launch rejects external attachments, linked files and reparse points.                   |
| 21  | Partial       | Normal Start rejects package overrides; full adversarial reconnect/relay matrix open.             |
| 22  | Partial       | Server refused a Dry Run workspace snapshot; the Agent's purpose check is fail closed.            |
| 23  | Not qualified | No gallery upload path is used; captured screenshot suppression not tested end to end.            |
| 24  | Pass          | Explicit discard removed the retained copy without publishing it or changing the source.          |
| 25  | Pass          | Clone Original restored the exact selected archive without guest or hardware changes.             |
| 26  | See receipt   | Corrected campaign requires a fresh DOS boot after publication, restore and normal Start.         |
| 27  | See receipt   | Replacing bytes at the original archive key must not silently clone another archive.              |
| 28  | See receipt   | Corrected campaign injects an actual repository write failure before retry.                       |
| 29  | See receipt   | Corrected campaign drops a tested commit acknowledgement, then checks reconciliation.             |
| 30  | See receipt   | Corrected campaign restarts Agent during Dry Run and while a working copy is retained.            |
| 31  | Partial       | Installer interruption test preserved the library and removed its own temporary root.             |
| 32  | Partial       | Windows execution regression covers startup failures, not held test state.                        |
| 33  | Partial       | Corrected campaign pairs a normal VM and Dry Run on the same package; more than one Dry Run open. |
| 34  | See receipt   | Corrected campaign attempts target deletion while only a Dry Run pins the package.                |
| 35  | Partial       | Isolated OpenSSH served normal package acquisition and clone/snapshot publication.                |
| 36  | Partial       | Loopback HTTP and HTTPS/TLS are separate; see actual corrected-SHA transport results.             |
| 37  | Partial       | Windows and API relay regressions passed; no C1d transport/CLI/TOML campaign.                     |
| 38  | Not qualified | No foreground behavior change, and no new physical Windows acceptance evidence.                   |
| 39  | Partial       | Separate capability-gated launches/publication; older Agent normal/volatile checks passed.        |
| 40  | Partial       | Rust lifecycle and clone regressions passed; no complete real emulator matrix.                    |
| 41  | Partial       | Browser catalog and persistence API suites passed. Full Browser E2E not run.                      |
| 42  | Partial       | Real Chromium passed Clone to Emulator Version. Other C1d workflows were not run.                 |
| 43  | Partial       | Populated 0044 → 0050 migrated and preserved bindings/receipts; no coordinated restore.           |
| 44  | See receipt   | Exact-commit gate results and Release artifact provenance are recorded outside the SHA.           |

## Commands

PowerShell invoked the locally installed default Node and pnpm as
`fnm exec --using=default pnpm.CMD`; below, `pnpm` denotes that prefix.

- `pnpm build:contracts`; `pnpm --filter @emucat/contracts test`; `pnpm --filter @emucat/contracts check`:
  passed, including 493 contract tests.
- `cargo test --manifest-path agent\Cargo.toml --locked --test contract_fixtures`:
  36 passed after the additive execution fields.
- `pnpm --filter @emucat/web exec vitest run test/notes-clone.test.tsx test/emulator-library.test.tsx --maxWorkers=2`:
  20 passed.
- `pnpm --filter @emucat/web exec vitest run test/execution.test.tsx test/notes-clone.test.tsx --maxWorkers=2`:
  41 passed, including independent placement and old Agent behavior.
- `pnpm --filter @emucat/api exec vitest run test/clones.test.ts --maxWorkers=1`:
  17 passed, one database connection timed out. The affected case passed on a targeted rerun with
  `-t 'publishes only the selected archive'` (17 skipped). This is not one clean sweep.
- `pnpm --filter @emucat/api exec vitest run test/migrations.test.ts -t 'upgrades a populated C1c schema' --maxWorkers=1`:
  passed (62 skipped).
- `pnpm --filter @emucat/api exec vitest run test/execution.test.ts -t 'requires a volatile emulator capability' --maxWorkers=1`:
  passed (27 skipped).
- `pnpm --filter @emucat/api exec vitest run test/execution.test.ts test/remote-sessions.test.ts test/relay.test.ts test/browser-catalog.test.ts test/browser-persistence.test.ts --maxWorkers=1`:
  73 passed on the disposable database.
- `pnpm --filter @emucat/api test:e2e registration.e2e.test.ts -t 'C1d clones'`:
  passed (22 skipped) with both real package sources and the isolated DOS fixture with matching
  machine NVRAM. See `c1d-windows-ssh-chromium-with-nvram.log` for the clone-only checkpoint and
  `c1d-volatile-final-direct.log` for all placements, final allocation IDs, snapshot publication,
  and Agent restart on the latest working tree.
- The same E2E command with `EMUCAT_R1_RELAY=1` passed (22 skipped) over the application's loopback
  HTTP relay. See `c1d-volatile-loopback-relay.log`. This run predates the final allocation-ID
  hardening and is not exact-candidate evidence.
- The integrated direct run of the same E2E command passed (22 skipped), including all
  three Dry Run completion actions. See `c1d-integrated-direct.log`.
- `pnpm --filter @emucat/web exec vitest run test/execution.test.tsx test/notes-clone.test.tsx test/emulator-library.test.tsx --maxWorkers=2`:
  43 passed. See `c1d-integrated-web.log`.
- `cargo test --manifest-path agent\Cargo.toml --locked --lib --test emulator_package --test execution --test registration --test contract_fixtures --test relay`:
  203 passed; one canary-only entry ignored in the parent suite and invoked by its isolation test.
  See `c1d-integrated-rust.log`.
- `pnpm -r check` and `pnpm exec eslint .`: passed on the recorded working-tree run.
- `pnpm exec prettier --check <changed-files>`: passed on the recorded working-tree run.
  `pnpm exec prettier --check 'docs/browser-emulation/**/*.md'` reported exactly the two known
  `b5g5b2a-m24-{hardware-assessment,implementation-proposal}.md` files. Neither was changed.
- `cargo test --manifest-path agent\Cargo.toml --locked --test execution --test clone --test relay`:
  32 passed on the clone-only checkpoint.
- `cargo test --manifest-path agent\Cargo.toml --locked --test emulator_package --test execution --test relay`:
  28 passed. `cargo test --manifest-path agent\Cargo.toml --locked --lib volatile_job_survives_agent_handle_loss_and_waits_for_descendants`:
  passed. `cargo clippy --manifest-path agent\Cargo.toml --locked --all-targets -- -D warnings` passed.
- Deployer-specific tests, full native/Browser E2E, coordinated restore, TLS relay, Windows reboot,
  physical foreground and owner LAN acceptance did not run in these working-tree campaigns.
