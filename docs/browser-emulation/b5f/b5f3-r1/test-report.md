# B5f.3-R1 — Validation report

| Check          | Command and result                                                                                                                                                                                                                                                                          |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Web projection | `pnpm --filter @emucat/web exec vitest run test/browser-catalog.test.tsx --maxWorkers=1 --testTimeout=30000`: 10 passed. Checks family-only navigation across all pages, unavailable search, exact storage-specific submission and status changes.                                          |
| Chromium       | `pnpm --filter @emucat/web test:browser e2e/browser-qualification.browser.test.ts --maxWorkers=1`: one passed; built app, Creator and admin qualification flow.                                                                                                                             |
| Types          | `pnpm --filter @emucat/contracts build`, `pnpm --filter @emucat/api check`, `pnpm --filter @emucat/web check`: passed.                                                                                                                                                                      |
| Lint           | `pnpm exec eslint` on changed TypeScript sources and `git diff --check`: passed.                                                                                                                                                                                                            |
| Catalog        | `pnpm --filter @emucat/api exec vitest run test/browser-construction-import.test.ts -t "incremental reviewed"` with private B3, B5f.3 and R1 inputs: 12 new attachments, no-op retry, older tuple and membership checkpoints equal. One selected test passed, five unrelated tests skipped. |
| ABI 2          | `pnpm --filter @emucat/api test:e2e e2e/browser-workbench.e2e.test.ts -t "keeps the pinned ABI 2 guest alive" --maxWorkers=1`: one passed, one unrelated test skipped. Uses the verified published ABI 2 runtime and a synthetic BIOS for iframe continuity only.                           |
| PCjs XML       | All 12 roots parse; each differs from its Type 5 parent only in its title and HDC component reference. The existing compiler produced reproducible exact v1 construction documents and the unchanged B5c.2 profile admitted all 12. No runtime publication is needed.                       |

## Creator screenshots

The before/after pair uses the same built-app Chromium fixture and 1440 × 1000 viewport.
It shows the same IBM AT choice, isolating the removal of **Hardware profile** from changes
to the catalog data. No guest screen or firmware is embedded.

- Before: `C:\Users\david\.copilot\session-state\642f47c2-f3b4-46f1-9857-b2ad0df70182\files\b5f3-r1-before\b56-browser-vm-creator.png`
- After: `C:\Users\david\.copilot\session-state\642f47c2-f3b4-46f1-9857-b2ad0df70182\files\b5f3-r1-after\b56-browser-vm-creator.png`

## Guest evidence

Real guest runs use pinned B5c.2, the owner-private IBM PC DOS 3.30 360 KiB installation
fixture, disposable HDDs and a loopback application/runtime. The command is
`pnpm --filter @emucat/api test:e2e e2e/browser-construction.e2e.test.ts -t "real DOS" --maxWorkers=1`
with `EMUCAT_B5_DOS_MACHINE` set to the desired exact catalog row. Records preserve
firmware and construction digest, primary template and CHS, guest media identity and runtime
identity. The suite verifies FDISK, FORMAT with system transfer, a guest-written marker,
capture, persistence/readback after cold launch, and Gallery. Direct API requests for
the wrong disk on a sibling are refused. The Type 5 control is an existing scope, not a
new qualification. Unrelated E2E tests are skipped by the selector.

The first guest launch attempt failed before guest execution because the old loopback TLS
certificate had expired. Another run refused mixed-topology fixture VM names that were longer
than the application's limit; those failures did not exercise runtime media. No passing
evidence was generated from either failure.

All twelve new Type 1/2 scopes subsequently passed on their own exact construction and
storage binding. The final mixed-drive runs asserted the 1,440 KiB geometry is offered only
by the 1,440 KiB bay. Two early hybrid runs saved successfully but timed out waiting for the
Workbench to become Ready after reloading. The test now allows a bounded 30 seconds for
that transition; both isolated replays completed. No production lifecycle timeout changed.

Local, Server and Both were exercised with reload, cold boot and marker readback on three
representative scopes (not every persistence mode on all twelve new siblings):

| Exact scope                             |             Size | Local / Server / Both                       |
| --------------------------------------- | ---------------: | ------------------------------------------- |
| 4 MiB VGA, A1200/B1440, Type 1          | 10,653,696 bytes | All passed; cold boots 11.7 / 13.5 / 12.5 s |
| 4 MiB VGA, A1440/B1200, Type 2          | 21,411,840 bytes | All passed; cold boots 12.1 / 13.6 / 12.6 s |
| Existing 4 MiB VGA, A1440/B1440, Type 5 | 49,090,560 bytes | All passed; cold boots 11.7 / 12.4 / 12.6 s |

The prepared review contains twelve new L3 records only. Existing B5c.2 and B5f.3 records were
reused only for their existing exact scopes. Real guest tests used PC DOS 3.30; they do not
qualify OEM installers absent from the input, physical keyboards, other runtime pins or
additional NVRAM codecs. No live deployment, MOON acceptance, or full unrelated test suite ran.
