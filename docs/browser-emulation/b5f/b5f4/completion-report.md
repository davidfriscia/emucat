# B5f.4 — enhanced keyboard and runtime consolidation

## App delivery

The US84 failure was in EmuCat's Workbench mapper, not in the B5c.2 bridge or the
guest's keyboard controller. The Workbench now lets the four dedicated cursor keys
reach that existing controller path as distinct E0 make/break sequences. The keypad,
F11/F12, right-side modifiers and ISO key remain subject to their original model gates.
No VM needs recreation and none of its immutable bindings or media identities changes.
Virtual keys are filtered consistently, host key state is shown in the virtual deck,
and an out-of-capture repeat cannot recreate a released key.

The [compatibility matrix](keyboard-compatibility.md) and [validation report](keyboard-validation.md)
separate Workbench events, controller reads, guest translation and unperformed physical
keyboard checks. The app correction also passed on B5c.2. The [MARS runbook](mars-runbook.md)
delivers the app and newly qualified runtime in one managed update.

## Runtime delivery

[B5f.4](https://github.com/davidfriscia/pcjs/releases/tag/pcx86-emucat-abi3-b5f4)
is an immutable, non-latest prerelease at fork source
`66bf9c592e9384d2c14482b197c2a63bd6c1d482`. The read-only [qualification matrix](qualification-matrix.md)
and [runtime manifest/checksums](runtime-consolidation.md) track the independent campaign.
The application pin and qualification descriptor were updated only after the exact archive
passed all 42 scoped tests and a disposable cutover verified 40 retained and two added
launch configurations without downgrades. In COMPAQ DOS 5.00A the ISO key reaches the controller,
and `KEYB US` translates it. `KEYB IT` 141/CP437 does not translate it in the measured
configuration. Physical Italian ISO is not verified. No host-side character workaround,
qualification bypass, new ABI, or retroactive release modification was introduced.

ABI 2, the SQL schema, native Agent, existing storage identity, deployment tooling and
host configuration remain unchanged. The owner must attach the previously imported
ISO102 construction and approve the managed 42-scope batch; no hardware, firmware or
media import is required. Nothing was deployed or published to the qualification ledger
on MARS or MOON by the implementation.

## Regression evidence

| Lane                             | Command and result                                                                                                                                                                                                                                                                                                                                                                  |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Contracts                        | `pnpm --filter @emucat/contracts exec vitest run test/pcx86-abi3-wire.test.ts test/pcx86-construction.test.ts test/browser-construction-launch.test.ts --maxWorkers=1`: 18 passed.                                                                                                                                                                                                  |
| API                              | `pnpm --filter @emucat/api exec vitest run test/pcx86-capability-profile.test.ts test/pcx86-construction.test.ts --maxWorkers=1`: 21 passed.                                                                                                                                                                                                                                        |
| Web                              | `pnpm --filter @emucat/web exec vitest run test/workbench-keyboard.test.tsx test/browser-catalog.test.tsx --maxWorkers=1`: 32 passed.                                                                                                                                                                                                                                               |
| Chromium                         | `pnpm --filter @emucat/web test:browser e2e/workbench-media-browser.browser.test.ts --maxWorkers=1`: 4 passed, including window and media regressions.                                                                                                                                                                                                                              |
| Real Workbench, existing runtime | `pnpm --filter @emucat/api test:e2e e2e/browser-construction.e2e.test.ts -t "real DOS" --maxWorkers=1` with exact B5c.2 artifact, `EMUCAT_B5_DOS_MACHINE=deskpro-vga-4` and `EMUCAT_B5F4_KEYBOARD_E2E=1`: existing US84 passed, including the virtual Window-menu path. Initial fixture attempts did not open the keyboard window and do not count.                                 |
| Artifact verifier                | `node --test deploy/test/browser-runtime.test.mjs`: 6 passed; optional preview skipped. Independent production verifier and `gh release verify` matched the candidate.                                                                                                                                                                                                              |
| Candidate qualification          | `pnpm --filter @emucat/api test:e2e e2e/browser-qualification.e2e.test.ts --maxWorkers=1` (separate firmware and diagnostic lanes) plus the real DOS Workbench selector above: 16 passing L2 records and 26 passing L3 records on B5f.4. Managed descriptor and catalog checks and the real batch API were rehearsed on disposable MariaDB; 42 verified, no conflicting old scopes. |
| ABI 2                            | `pnpm --filter @emucat/api test:e2e e2e/browser-workbench.e2e.test.ts -t "keeps the pinned ABI 2 guest alive" --maxWorkers=1`: exact published ABI 2 archive passed; unrelated case skipped.                                                                                                                                                                                        |
| Docker                           | `bash deploy/test/compose-smoke.sh`: 64 passed. The test allowlist now expects the already-approved `/data/software-library` bind mount. `deploy/compose.yaml` is unchanged.                                                                                                                                                                                                        |
| Types and lint                   | `pnpm --filter @emucat/api check`, `pnpm --filter @emucat/web check`, and `pnpm exec eslint` on changed TypeScript sources passed.                                                                                                                                                                                                                                                  |

Build warnings for existing Vite config imports and chunk sizes were unchanged.
No unrelated full repository test suite or live host test was run.
