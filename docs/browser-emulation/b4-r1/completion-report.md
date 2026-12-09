# B4-R1-B1 completion and PCjs handoff

## Scope and pinned evidence

| Item                                                | Exact identity                                 |
| --------------------------------------------------- | ---------------------------------------------- |
| Starting `develop` (verified locally and on GitHub) | `e7829cfa0942604b0cec1b73b901d8d49ea7f58f`     |
| B4 implementation baseline                          | `de2702fdcab576d79d9fb7656878eae610309f52`     |
| B4-R1-B1 implementation, fixtures and evidence      | `0b6f69b262add657e9fbea3704a72638e8359bc7`     |
| PCjs B4 engine source, PCx86 2.30                   | `3f4b8fb08c8552256623b9ab93916beda1fa375c`     |
| Historical source for B3-era XML projection         | `7461b71afee6af4ff997d65602ef33b9d9ad28f4`     |
| Existing runtime                                    | `pcx86-emucat-b4`, bridge/adapter 2, unchanged |

Between the B4 baseline and starting `develop`, EmuCat gained the B4-R1-A assessment and its browser
index entry, with no implementation changes. The full PCjs revisions were readable through GitHub and
verified as local Git commit objects. The fork was read only. No source XML, firmware, disks or guest
software were copied into this change. [ADR 0073](../../decisions/0073-pcx86-machine-construction-definitions.md)
records the approved hybrid boundary under ADRs 0071 and 0072.

## Deliverables

| Deliverable                                             | Entry point or evidence                                                                                                                                                                                        |
| ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Versioned, inert contract; validation; canonicalization | [Definition specification](machine-construction-definition.md), `packages/contracts/src/pcx86-construction*.ts`, [independent schema](../../../packages/contracts/fixtures/pcx86-construction/schema.json)     |
| Pinned XML source adapters, embedded resolver and CLI   | [Compiler guide](offline-definition-compiler.md), `apps/api/src/browser-construction/`                                                                                                                         |
| Whole assessed browser XML inventory                    | [Projection report](hardware-inventory-projection.md) and [109 per-root records](inventory-results.json): 88 complete, 21 blocked with reasons                                                                 |
| Exact reconciliation; no writes                         | [B3 crosswalk and future migration](b3-crosswalk-and-migration.md); three known review-only B4 dry-run matches, no other B3 associations invented                                                              |
| Static B4 and extended vectors                          | [Parity report](b4-semantic-parity.md) and [vectors](../../../packages/contracts/fixtures/pcx86-construction/): PC, XT, AT, XT EGA, DeskPro 386, missing PCjr firmware, unsupported FPU and ambiguous override |
| Next PCjs workstream                                    | [Runtime interoperability](runtime-interoperability.md): independent validation, registry phases, native hooks, capability and ABI boundaries, and staged tests                                                |

The Browser Emulation index, handbook and ADR index link to the new entry points.
No deployed API, web, Creator, authentication, launch path, release pin, native Agent, archive, protocol,
database or asset behavior is changed. There are no deployment, tooling-install, migration, rollback or
production configuration instructions for B1.

## Cloud verification

Executed on Linux using Node 22.22.2 and pnpm 12.10.1. At repository root:

```sh
pnpm build:contracts
pnpm -r check
pnpm --filter @emucat/contracts test
pnpm --filter @emucat/api test test/pcx86-construction.test.ts \
  test/pcx86-crosswalk-parity.test.ts test/browser-hardware-library.test.ts
pnpm exec eslint apps/api/src/browser-construction apps/api/test/pcx86-*.test.ts \
  packages/contracts/src/pcx86-construction*.ts packages/contracts/src/index.ts \
  packages/contracts/test/pcx86-construction.test.ts
pnpm exec prettier --check apps/api/package.json apps/api/src/browser-construction \
  apps/api/test/pcx86-*.test.ts packages/contracts/src/pcx86-construction*.ts \
  packages/contracts/src/index.ts packages/contracts/test/pcx86-construction.test.ts \
  packages/contracts/fixtures/pcx86-construction docs/browser-emulation/b4-r1 \
  docs/browser-emulation/README.md docs/decisions/0073-pcx86-machine-construction-definitions.md \
  docs/decisions/README.md docs/emucat-project-handbook.md
git diff --check
```

Contract build and workspace type checks passed. **470** contract tests and **24** targeted API tests
passed; the full B3 import test skipped because the historical package is not available. The targeted
lint and formatting checks passed. Re-running the [inventory command](offline-definition-compiler.md),
normalizing its JSON with the documented `jq` projection and comparing against checked-in results with
`diff -u` reproduced all 109 reports and digests. The positive vectors passed static semantic and hash checks.

The separate existing `pnpm --filter @emucat/api test test/browser-workbench.test.ts` regression was
attempted with the targeted set; its suite setup could not run without disposable MariaDB credentials.
The database import and Workbench integration suites are not qualified by these cloud results. No MARS/MOON
access, full API/Rust suite, runtime initialization, guest execution, or L2/L3 qualification was attempted.

## Remaining beyond B1

1. In a separately authorized PCjs session, implement the fixed constructor registry and independent
   validation using the [handoff](runtime-interoperability.md), published JSON schema/vectors and PCjs source.
   Preserve ABI 2 and supported rollback paths. Agree the new adapter/bridge pairing before integration.
2. Run static/initialization harness tests first, then L2/L3 against permitted local assets. Qualify each
   admitted controller, geometry, capture operation and hardware capability independently.
3. In a separately authorized EmuCat session, reconcile the actual B3 evidence, review the metadata-only
   supplement and implement the additive immutable attachment plan. Keep unmapped roots and unsupported
   components unavailable. Owner review and acceptance are not implied by publication of B1.
