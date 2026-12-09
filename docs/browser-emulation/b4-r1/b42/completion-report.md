# B4-R1-B4.2 Completion Report

**Application integration verified with the pinned Linux preview and synthetic assets.**
The existing Hardware Library, Creator, private Browser VM binding, launch API and Workbench
now support a generic ABI 3 path. No production runtime, hardware or private media has been
qualified or activated. B5 reconciliation remains separate.

## Revisions and inputs

| Identity                                 | Revision                                   |
| ---------------------------------------- | ------------------------------------------ |
| EmuCat `develop` at start                | `261d266311e8ff87f47b4641f5b14feabf287c48` |
| Normative B4-R1-B1 baseline              | `300eec922d697211a11bba1c9d95b5ad1d08b948` |
| Previous B4 application baseline         | `de2702fdcab576d79d9fb7656878eae610309f52` |
| Verified implementation                  | `5c4e5d86e3494554b67012da64195d51ac3790c7` |
| Verified application-contract follow-up  | `a9fe8701c93d428e94db95327c4e21bafb1a7547` |
| Authenticated application integration    | `e1d286fdd83889e49aeb759f945c4e6891e4e82a` |
| PCjs normative ABI 3 merge               | `2aecac98c856c9de56567b8a1e8ffee1f9bcf906` |
| PCjs ABI 3 delivery                      | `660628bb906a76501f5f2c8600b75e2516441e55` |
| PCjs preview **artifact build source**   | `6703681b0525efed2bf039c8e61561466174b100` |
| PCx86 2.30 engine compatibility baseline | `3f4b8fb08c8552256623b9ab93916beda1fa375c` |
| Historical XML inventory                 | `7461b71afee6af4ff997d65602ef33b9d9ad28f4` |

The starting `develop` tree has no content diff from B1. Relative to the B4 application baseline,
the intervening changes were the assessment, compiler, construction contracts, fixtures and
documentation, not a new B4 application runtime. The PCjs repository was read-only. The
[final PCjs wire contract](https://github.com/davidfriscia/pcjs/blob/2aecac98c856c9de56567b8a1e8ffee1f9bcf906/tools/emucat-runtime/abi3/wire.md)
and its schemas and fixtures governed the origin test; the earlier ABI 3 design proposal did not.
No schema-versus-implementation divergence was observed in the tested scenarios, including
an actual mounted floppy ID, two ordered display identities, and terminal capture.

## Delivered and outstanding

| Workstream              | Verified result and remaining boundary                                                                                                                                                                                                                                                                                                                                        |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| B4.2.1 Storage          | Migration 0029 adds immutable definitions, import membership, exact revision attachments and firmware associations, separate lifecycle metadata, and a VM binding written in the Creator transaction. Migration 0030 adds append-only exact qualification scopes.                                                                                                             |
| B4.2.2 Inventory/import | The pinned v1 compiler reproduced 109 roots and 88 exact definition digests. Offline preparation, dry-run review, digest verification, managed transactional import and exact retry work. The historical package imported 88 definitions without attachments; a reviewed, synthetic, populated B4 fixture establishes the attachment path. The real B3 crosswalk was not run. |
| B4.2.3 Artifact         | Explicit ABI 1, 2 and 3 verification paths. The Linux preview is accepted only by explicit test verification. The optional production overlay has its own origin, external pin and cache checks. No production ABI 3 artifact was qualified or activated.                                                                                                                     |
| B4.2.4 Resolver         | Independent static capability admission is separate from exact qualification, source and firmware validation, storage identity and budgets. The Hardware Library exposes the applicable review scope. The Creator keeps legacy choices distinct from reviewed ABI 3 attachments. Existing ABI 3 bindings cannot fall back to legacy selectors.                                |
| B4.2.5–8 Application    | The owner-only launch API issues exact descriptors and validated private asset bytes. The existing Workbench selects the separate ABI 3 adapter and one isolated frame, switches native displays, filters floppy images by exact geometry, retires the frame after terminal capture, and reuses verified volatile media on cold restart.                                      |
| B4.2.9 Verification     | Real MariaDB 11.4/11.8, authenticated non-B4 Chromium/Nginx preview, isolated transport, and legacy regressions as listed below. No L2/L3 qualification, real firmware POST or private guest boot.                                                                                                                                                                            |

No automatic Experimental or Validated promotion, ABI downgrade, existing VM conversion, manual
SQL requirement, or second hardware catalog was introduced. Existing ABI 1/2 routing, VM identity,
ownership, visibility, media and gallery behavior are unchanged. The Creator now hides unavailable
configurations by default and can display their declared hardware and refusal reasons on request. Decisions
[0070](../../../decisions/0070-browser-runtime-release-delivery.md),
[0071](../../../decisions/0071-separate-technical-development-and-licensing.md),
[0072](../../../decisions/0072-browser-hardware-launch-eligibility.md), and
[0073](../../../decisions/0073-pcx86-machine-construction-definitions.md) remain in force.

## Exact preview artifact

| Property                             | Verified value                                                                                                                             |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Release, protocol/adapter, manifest  | `pcx86-emucat-abi3-b41-preview`, `3/3`, `schemaVersion: 3`                                                                                 |
| Platform/toolchain                   | Linux x64; Node `26.13.0`, npm `11.20.0`, Java `27.0.1.1+4`, Gulp `5.0.1` / CLI `3.1.0`, Closure Compiler `20260128.0.0` ADVANCED via Java |
| Profile                              | `pcx86-2.30-construction-abi3` v1                                                                                                          |
| Profile SHA-256                      | `d93512f30266fdce4af71865965d63ad5b8f09251d9d79be9e8e26915575bbed`                                                                         |
| Manifest SHA-256                     | `54949fdf5a2b7f4809beaeeb1530a5f502768c206e93bc62ed35fd2dad1230ab`                                                                         |
| Archive length                       | `680960` bytes                                                                                                                             |
| Archive SHA-256                      | `39231e85fafef1c36678b8099bcd925e41055889e94146cb07e274dc6c2f9eb2`                                                                         |
| Unreviewed inventory package SHA-256 | `659ad1ddb33e894ffa9beb1bb7dcddaf174fe8adc83b9166ff5deaa72989d2ef`                                                                         |

From a temporary checkout at the artifact build source revision, using a fresh `$PREVIEW_DIR`:

```sh
npm --prefix tools/emucat-runtime ci --ignore-scripts --no-audit --no-fund
npm --prefix tools/emucat-runtime run build -- \
  --abi3-integration-preview pcx86-emucat-abi3-b41-preview "$PREVIEW_DIR"
node tools/emucat-runtime/abi3/verify.mjs "$PREVIEW_DIR" \
  39231e85fafef1c36678b8099bcd925e41055889e94146cb07e274dc6c2f9eb2 680960
```

The output matched the externally published preview pin. Both the upstream verifier and the
independent EmuCat verifier passed. The isolated wire test used the bundled EmuCat frontend
transport and recovered the exact IBM PC effective topology;
the PCjs live sweep matched the 88 EmuCat-admitted definitions by XML root and canonical digest.
See [machine-readable coverage](coverage.json). No archive was committed or published. The current
`pcx86-emucat-b4` production pin and original B2 and B4 artifacts were not changed.

## Automated checks

Commands below abbreviate `npm exec --yes --package=pnpm@12.10.1 -- pnpm` as `pnpm`. Database runs
set `DB_PORT`, the disposable MariaDB test credential, and `EMUCAT_CONSTRUCTION_TEST_PACKAGE` to
the locally reproduced inventory package, without committing either.

| Check                                                                                                                                                                                                                        | Result                                                                                                                                                                                                                                                                                                               |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm build:contracts`; `pnpm -r check`; `pnpm --filter ./apps/api --filter ./apps/web build`                                                                                                                                | Passed.                                                                                                                                                                                                                                                                                                              |
| `pnpm --filter @emucat/contracts test`                                                                                                                                                                                       | 470 passed.                                                                                                                                                                                                                                                                                                          |
| `pnpm --filter ./apps/api test test/pcx86-construction.test.ts`                                                                                                                                                              | 17 passed.                                                                                                                                                                                                                                                                                                           |
| MariaDB 11.4.14: `pnpm --filter ./apps/api test test/migrations.test.ts test/browser-construction-import.test.ts test/pcx86-capability-profile.test.ts`                                                                      | 67 passed; the final import suite including authenticated admin metadata was rerun: 4 passed.                                                                                                                                                                                                                        |
| MariaDB 11.8.10: `pnpm --filter ./apps/api test test/migrations.test.ts test/browser-construction-import.test.ts test/browser-hardware-library.test.ts test/browser-workbench.test.ts test/pcx86-capability-profile.test.ts` | 72 passed, 1 skipped because it needs the original B3 package.                                                                                                                                                                                                                                                       |
| `node scripts/check-pcx86-abi3-contracts.mjs "$PCJS_CHECKOUT"`                                                                                                                                                               | All seven files matched the pinned merge revision.                                                                                                                                                                                                                                                                   |
| `EMUCAT_ABI3_PREVIEW_ARCHIVE="$PREVIEW_ARCHIVE" node --test deploy/test/browser-runtime.test.mjs`                                                                                                                            | 6 passed, including the canonical digest vector and real preview rejection from normal acquisition.                                                                                                                                                                                                                  |
| `EMUCAT_RUNTIME_ORIGIN_E2E=1 EMUCAT_ABI3_PREVIEW_ARCHIVE="$PREVIEW_ARCHIVE" EMUCAT_BROWSER_PATH=/usr/bin/google-chrome pnpm --filter ./apps/api test:e2e e2e/browser-runtime-origin.e2e.test.ts`                             | 2 passed, with Chrome 158.0.8127.88 and the Nginx release template. Includes handshake, initialization, start, stop and terminal capture using synthetic bytes on the isolated origin.                                                                                                                               |
| `pnpm --filter ./apps/api test:e2e e2e/browser-workbench.e2e.test.ts` with `EMUCAT_B2_RUNTIME_ARCHIVE`, `EMUCAT_B2_RUNTIME_PIN`, `EMUCAT_BROWSER_PATH` and disposable database settings                                      | 1 passed using the original B2 archive. No full ABI 2 application scenario was run; it requires private population and guest media.                                                                                                                                                                                  |
| PCjs: `node --test tools/emucat-runtime/abi3/*.test.mjs` with `PCJS_ABI3_TEST_DIR`, `PCJS_CHROMIUM_PATH`, `PCJS_CONSTRUCTION_INVENTORY`, `PCJS_ABI3_EVIDENCE`                                                                | 111 passed, including the 88 compiled native synthetic constructions. Original ABI 1 and ABI 2 upstream `runtime.test.mjs` suites each passed 2 tests.                                                                                                                                                               |
| `pnpm test:deploy`                                                                                                                                                                                                           | 50 passed and 1 privilege-dependent check skipped in the unprivileged harness; 3 passed in the privileged install harness. Includes the managed import invocation.                                                                                                                                                   |
| `pnpm test:compose`                                                                                                                                                                                                          | Images built, all 29 migrations ran against external MariaDB, migration retry was a no-op, and API and web containers were healthy. The host did not return HTTP through the published loopback port, though container loopback served the shell. The smoke run was stopped; host-ingress checks were not completed. |
| Targeted `pnpm exec eslint`, `pnpm exec prettier --check`, `bash -n deploy/bin/emucatctl`, `git diff --check`                                                                                                                | Passed on the relevant changes.                                                                                                                                                                                                                                                                                      |

The follow-up reran `pnpm build:contracts`, `pnpm -r check`, and
`pnpm --filter ./apps/api --filter ./apps/web build`: all passed.
`pnpm --filter @emucat/contracts test` passed 477 tests.
`pnpm --filter ./apps/web test test/pcx86-abi3-transport.test.ts test/workbench-media-session.test.tsx test/workbench-focus.test.tsx test/browser-catalog.test.tsx`
passed 11 tests, including the Creator's opt-in unavailable view and transport ordering and frame
retirement. The contract sync check again matched all seven PCjs files.
On MariaDB 11.8, with the reproduced inventory package,
`pnpm --filter ./apps/api test test/browser-construction-import.test.ts test/browser-workbench.test.ts test/browser-vm-creator.test.ts`
passed eight tests, including the populated upgrade, no-store refusal for owned ABI 3 bindings,
and historical inventory retry. Two tests requiring the original B3 installation package were
skipped.

### Initial application integration verification

At the original implementation commit, the authenticated browser test
(`apps/api/e2e/browser-construction.e2e.test.ts`) used actual
historical dual-display IBM 5150 and COMPAQ Deskpro 386 definitions, synthetic ROMs, the reviewed
importer, the Creator and private Workbench routes, and the same independently verified ABI 3
preview served by Nginx. It verifies exact review gating and withdrawal, idempotent creation,
private no-store firmware reads, wrong owner/origin denial, display switching in the same
frame, screenshot upload to the existing gallery, compatible floppy exchange and equal-length
wrong-geometry rejection, COMPAQ type 5 CHS and the nonselectable second HDD, pause/resume, Stop,
terminal retirement, retained media on cold restart, and close. The COMPAQ blank disk scenario
verifies capture and reuse, not writes performed by a real guest. The separate isolated test uses
the same `Abi3Transport` and explicitly checks detachment, PNG bytes and correlated terminal replies.

| Command                                                                                                                                                                                                                                                                                | Result                                                                                                                 |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `pnpm build:contracts`; `pnpm -r check`; `pnpm --filter ./apps/api --filter ./apps/web build`                                                                                                                                                                                          | Passed; the web build retains existing Vite warnings.                                                                  |
| `pnpm --filter @emucat/contracts test`                                                                                                                                                                                                                                                 | 477 passed.                                                                                                            |
| `pnpm --filter ./apps/web test test/pcx86-abi3-transport.test.ts test/workbench-media-session.test.tsx test/workbench-focus.test.tsx test/browser-catalog.test.tsx`                                                                                                                    | 12 passed, including nonterminal uncertain capture and idle disposal.                                                  |
| MariaDB 11.4 and 11.8: `pnpm --filter ./apps/api test test/config.test.ts test/browser-construction-import.test.ts test/browser-hardware-library.test.ts test/browser-workbench.test.ts test/browser-vm-creator.test.ts test/migrations.test.ts test/pcx86-capability-profile.test.ts` | 78 passed per version; three original-B3-package-dependent tests skipped.                                              |
| `EMUCAT_RUNTIME_ORIGIN_E2E=1 EMUCAT_ABI3_PREVIEW_ARCHIVE="$PREVIEW_ARCHIVE" EMUCAT_BROWSER_PATH=/usr/bin/google-chrome pnpm --filter ./apps/api test:e2e e2e/browser-construction.e2e.test.ts e2e/browser-runtime-origin.e2e.test.ts`                                                  | Three Chromium/Nginx tests passed with the verified preview, generated inventory and disposable database.              |
| `pnpm --filter ./apps/api test:e2e e2e/browser-workbench.e2e.test.ts` with the public B2 archive and EmuCat's historical B2 pin                                                                                                                                                        | The ABI 1 application regression passed again after the shared Workbench changes.                                      |
| `pnpm test:deploy` and the updated harness's `node --disable-warning=ExperimentalWarning --test --test-name-pattern='optional ABI 3 overlay' apps/deployer/integration/emucatctl.test.ts`                                                                                              | Existing deployment/install suite passed; the new synthetic ABI 3 overlay coexistence and cached rollback test passed. |
| `docker build --quiet -f deploy/docker/api.Dockerfile --target verify .`; `docker build --quiet -f deploy/docker/api.Dockerfile --target runtime .`                                                                                                                                    | Both passed; no images were activated.                                                                                 |
| `node scripts/check-pcx86-abi3-contracts.mjs "$PCJS_CHECKOUT"`; `EMUCAT_ABI3_PREVIEW_ARCHIVE="$PREVIEW_ARCHIVE" node --test deploy/test/browser-runtime.test.mjs`                                                                                                                      | All seven files matched and all six verifier cases passed.                                                             |

The populated upgrade tests assert unchanged fixture rows for native and browser VMs, existing
library data, firmware and qualification; they also assert readiness, FK integrity, no replay
after an unfinished 0029, review refusals and transactional rollback. They do not establish that
the real B3 deployment inventory or asset store reconciles. Neither MARS nor MOON was contacted.

## Final acceptance verification

- `develop` was checked again at `261d266311e8ff87f47b4641f5b14feabf287c48` (tree-identical to
  B1 `300eec922d697211a11bba1c9d95b5ad1d08b948`). The review started at
  `e92e901583730b6acc9d2f2841aacbaddd02ee8d` (documentation after implementation
  `e1d286fdd83889e49aeb759f945c4e6891e4e82a`). The preview and Compose harness changes
  are at `736f02b21af073ab6edcf87410a3f7877614eb68`; the final browser test snapshot is
  `66dbc5e4067ad506dddae349ab17c4430f1c769e`. Subsequent changes are documentation/evidence only.
  No application source, schema, protocol, deployment topology, or production pin changed
  during final review. The original B4 baseline has identical base Compose, web Dockerfile,
  and smoke script to the starting `develop`.
- Rebuilt the exact Linux preview from PCjs `6703681b0525efed2bf039c8e61561466174b100`
  using the [commands and toolchain above](#exact-preview-artifact). Its manifest digest,
  profile digest, archive length and archive digest match those recorded above. The upstream
  verifier and EmuCat verifier both accepted it; ordinary production verification still refuses
  it. The historical package was independently regenerated from source revision
  `7461b71afee6af4ff997d65602ef33b9d9ad28f4` using the
  [offline preparation commands](implementation.md#reproduce-and-review-an-import).
- The [acceptance matrix](acceptance-matrix.md) audits the original requirements and lists each
  representative case. The [coverage data](coverage.json) records 109 roots, 88 complete
  verified definitions, 88 static admissions and 88 upstream synthetic native constructions.
  **Nine** definition roots now have application-level evidence, up from two. The other
  79 admitted definitions are not application E2E results.

Commands use `pnpm@12.10.1` via `npm exec` as above. Browser runs used
`EMUCAT_BROWSER_PATH=/usr/bin/google-chrome` (158.0.8127.88), the task-owned MariaDB
11.8.10 with `DB_PORT` and `MARIADB_ROOT_PASSWORD`, and the recorded artifacts.

| Command / configuration                                                                                                                                                                                                                                                                                                            | Observed result                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `pnpm --filter ./apps/api test:e2e e2e/browser-construction.e2e.test.ts e2e/browser-runtime-origin.e2e.test.ts e2e/browser-workbench.e2e.test.ts`; set `EMUCAT_RUNTIME_ORIGIN_E2E=1`, `EMUCAT_ABI3_PREVIEW_ARCHIVE`, `EMUCAT_CONSTRUCTION_TEST_PACKAGE`, and `EMUCAT_B2_RUNTIME_ARCHIVE`/`EMUCAT_B2_RUNTIME_PIN` for public ABI 1. | Four Chrome/Nginx cases passed in 42.35 s: one authenticated ABI 3 case exercises nine real historical roots, two runtime-origin cases, and one public ABI 1 application case. Synthetic COMPAQ ATA PIO marker survives Stop/capture/restart but not Close. Active native mouse acknowledged real movement/buttons; inactive mouse is gated. No real firmware, OS or guest serial packet consumption.                                                                                                  |
| `pnpm --filter ./apps/api test:e2e e2e/browser-workbench.e2e.test.ts` with the same public ABI 1 inputs.                                                                                                                                                                                                                           | Two independent reruns passed using public `pcx86-emucat-b2` and historical pin from `fd9d446` (`55b2b662433ea7493ebee490b235663c4a657c04eaa5129414b1dd809b3d1bac`). Intermediate attempts failed at a missing key-break observation, a short disk initialization wait and a reload that did not reach Start. The harness now waits for capture and key make, handles the existing before-unload dialog, checks the reload response and bounds reinitialization. No production input behavior changed. |
| `node deploy/bin/browser-runtime.mjs acquire deploy/browser-runtime-pin.json "$B4_CACHE"` and `node deploy/bin/browser-runtime.mjs verify deploy/browser-runtime-pin.json "$B4_CACHE"`                                                                                                                                             | Public ABI 2 archive verified at 540,160 bytes, SHA-256 `39b1be28e305199178adb2235ac1fb57685e37687153ebddc53d31ffc895c535`; this is an artifact check, not an ABI 2 browser run.                                                                                                                                                                                                                                                                                                                       |
| `pnpm --filter ./apps/api test test/config.test.ts test/browser-construction-import.test.ts test/browser-hardware-library.test.ts test/browser-workbench.test.ts test/browser-vm-creator.test.ts test/migrations.test.ts test/pcx86-capability-profile.test.ts`                                                                    | MariaDB 11.8.10: 78 passed, three skipped for missing original B3 inputs. The earlier 11.4.14 result was not rerun in this phase.                                                                                                                                                                                                                                                                                                                                                                      |
| `pnpm --filter ./apps/api test test/agent-ws.test.ts test/archives.test.ts test/execution.test.ts test/vm-operations.test.ts`                                                                                                                                                                                                      | All 61 passed against MariaDB 11.8.10. No native workstation or hypervisor execution was claimed.                                                                                                                                                                                                                                                                                                                                                                                                      |
| `EMUCAT_ABI3_PREVIEW_ARCHIVE="$PREVIEW_ARCHIVE" node --test deploy/test/browser-runtime.test.mjs`; `pnpm --filter ./apps/api check`; targeted `pnpm exec eslint`, `pnpm exec prettier --check`, `bash -n deploy/test/compose-smoke.sh`, `git diff --check`                                                                         | Six artifact verifier tests passed, as did API type-check, scoped formatting/lint and shell syntax. The earlier production workspace builds and managed activation/rollback evidence still apply; no production source changed in this review.                                                                                                                                                                                                                                                         |

The historical ABI 2 real-guest test ran on B4, not on this PR. The exact
`EMUCAT_B4_LOCAL_DOS_E2E=1` command and inputs are in the
[Windows handoff](reconciliation-handoff.md#post-functional-coverage-and-evidence).
The original B3 package and authorized guest/firmware were unavailable. The public artifact
check is not a substitute for that missing application regression.

### Compose smoke diagnosis

Ran `pnpm test:compose` with Docker Engine 29.1.3. The initial environment had no Compose
plugin. A session-local, checksum-verified Compose v2.40.3 enabled the run; MariaDB bound to
loopback then refused connections from the migration container's Docker gateway. Setting
`SMOKE_DB_BIND` to the default bridge gateway (`172.17.0.1` in this job) bound only the
disposable database to the address Compose was already using. The production API/web images
built with the umask-027 context, all 30 migrations applied as UID/GID 1000:1000, retry was
a no-op, and both containers were healthy. The rerun at `736f02b` passed all 15
pre-ingress checks and exited 1 at the new bounded probe (10 seconds, no HTTP bytes).

The original script hung at host HTTP; the acceptance script now checks for Compose v2 and
uses bounded, proxy-free host curls. It fails explicitly before later checks if host ingress
cannot serve the shell. `docker port` and `ss -ltn` showed the expected loopback listener,
but `curl --noproxy '*' --max-time 3` to the published port returned no HTTP response.
Nginx served its local shell and the API's local `/api/v1/ready` returned 200. Nginx's proxied
API readiness timed out: Docker DNS returned the API's unshared database-network address;
HTTP directly to its shared internal-network address returned 200.

Controls used only disposable stock Nginx containers. A loopback publication on the default
bridge and on an automatically assigned user bridge returned 200. With an explicit subnet
(`172.31.247.0/24` or `172.29.247.0/24`), both standalone containers returned 200 internally
but their host publications timed out. A stock dual-network client/backend control also resolved
the backend alias to its unshared address and timed out. These isolate both symptoms below
EmuCat's HTTP/application code in this cloud Docker environment; they do not establish
production ingress readiness. No daemon, firewall, network policy or production topology
was changed. Host routing, setup/sign-in, WebSocket and container replacement checks were
not completed. Repeat the full smoke on a supported deployment-like Docker host before rollout.

## Operations and next step

No agent update, production runtime change, deployment, or qualification action was taken.
When an application update is separately authorized, use the existing matched backup and update
procedure, apply forward-only migrations 0029/0030, and install the corresponding tooling with
`emucatctl install`. See the [implementation, import and activation guide](implementation.md)
for configuration, managed review/import and rollback. Do not activate the Linux preview in
deployment. The [reconciliation handoff](reconciliation-handoff.md) records the production gates
and work reserved for separate authorization.
