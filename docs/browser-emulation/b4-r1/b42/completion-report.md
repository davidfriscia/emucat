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

### Application integration verification

The authenticated browser test (`apps/api/e2e/browser-construction.e2e.test.ts`) uses actual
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

## Operations and next step

No agent update, production runtime change, deployment, or qualification action was taken.
When an application update is separately authorized, use the existing matched backup and update
procedure, apply forward-only migrations 0029/0030, and install the corresponding tooling with
`emucatctl install`. See the [implementation, import and activation guide](implementation.md)
for configuration, managed review/import and rollback. Do not activate the Linux preview in
deployment. The [reconciliation handoff](reconciliation-handoff.md) records the production gates
and work reserved for separate authorization.
