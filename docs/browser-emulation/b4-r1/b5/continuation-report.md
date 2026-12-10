# B5.1 continuation: qualification gap closure

**Status: partial; not authorized for release or MARS activation.** Preserve
[the initial B5 report](completion-report.md) as the baseline experiment.
The accepted EmuCat `develop` baseline was `6c46cdb99ddadc1fa6681ced1435156b3f408d6a`;
PCjs `master` was `2aecac98c856c9de56567b8a1e8ffee1f9bcf906`. Both working trees started
clean and matched their live remotes. No PCjs modification or rebuild was necessary.

| Census or evidence level | Result                                                                                                                                                                                                                                                                                        |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Native source            | 109 XML roots; 88 complete construction definitions.                                                                                                                                                                                                                                          |
| Historical B3            | 130 tuples; 85 exact memberships, 3 multiple matches, 21 no XML match, 18 unsupported, 2 incomplete, and 1 unresolved dependency.                                                                                                                                                             |
| L1                       | 88 definitions passed structural/profile admission; 85 distinct historical memberships passed exact local L1 with verified firmware.                                                                                                                                                          |
| L2                       | 85 distinct scopes rerun: 8 pass, 0 executed-test failures, 77 inconclusive. Seven focused follow-up attempts were inconclusive and do not add scopes.                                                                                                                                        |
| L3                       | Four exact authenticated storage scopes passed in five successful runs; initial delivery retained one distinct partial scope and one failed scope. A focused floppy-only XT control and a first DeskPro setup run also failed their DOS prompt milestone before the corrected Workbench runs. |
| Operational candidates   | Eight for explicit Experimental review and four for explicit Validated review. Zero new production launch eligibilities.                                                                                                                                                                      |

## Verified closures

- **Firmware campaign:** `pnpm --filter @emucat/api test:e2e e2e/browser-qualification.e2e.test.ts --maxWorkers=1`
  completed all 85 exact scopes in 856.5 seconds on the existing Windows candidate. Two
  CGA and six MDA IBM PC scopes proved ROM BASIC plus key response. The main unresolved
  observations were 40 with text but no calibrated milestone and 37 without decodable
  firmware text. A focused seven-scope retry exercised the revised setup/diagnostic
  recognition; no new passes were inferred. See [the root-cause audit](firmware-root-cause.md).
- **Legacy ABI 2:** `pnpm --filter @emucat/api test:e2e e2e/browser-workbench.e2e.test.ts --maxWorkers=1`
  with `EMUCAT_B4_LOCAL_DOS_E2E=1`, the published ABI 2 archive, and the original private
  B3/DOS inputs passed. The real reference and Creator PC, XT and AT flow completed,
  including the applicable HDD installation, write protection, cold capture/readback,
  gallery and disposal. The earlier missing canvas and state readout did not recur.
  No runtime change was needed; the earlier transient failure cannot be attributed
  to a specific cause from the retained evidence.
- **Real ABI 3 L3:** the exact production candidate completed the authenticated Workbench
  storage procedure on the IBM AT 5170 (AT type 2, `[615,4,17,512]`), IBM XT 5160 debugger
  and 256 KiB (XT type 3, `[306,4,17,512]`), and COMPAQ DeskPro 386
  (COMPAQ type 5, `[940,6,17,512]`).
  See [qualification results](qualification-results.md) for exact scopes and adverse evidence.
- **Import interruption:** `pnpm --filter @emucat/api test test/browser-construction-import.test.ts --maxWorkers=1 -t "reconciles and rehearses"`
  with `EMUCAT_B5_INTERRUPT_IMPORT=1` passed on disposable MariaDB 11.8. The real import
  CLI was killed after uncommitted transactional writes; the census and construction
  tables stayed unchanged, and the next import plus identical retry passed. Four
  unrelated tests were skipped by the selector.
- **Qualification governance:** `prepare-qualification` verified actual passing records
  and refused a partial L3 result without writing a package. The real IBM AT run checked
  administrator/same-origin access, mismatched firmware and approval digest refusal,
  atomic rollback of a mixed batch, no-op retry and stale-evidence refusal. It also
  checked that an expired session gets `401` for a new firmware request while the
  existing isolated frame remains running; bytes already sent are not revocable.
- **Managed candidate pairing:** `apps/deployer/integration/emucatctl.test.ts`, filtered to
  `activates the optional ABI 3 overlay`, passed in the disposable deployment container
  with the exact candidate mounted read-only. `EMUCAT_TEST_ABI3_ARCHIVE` and
  `EMUCAT_TEST_ABI3_PIN` replace the synthetic pair for that test. It exercises
  the actual verifier and cache. Docker, ingress and database clients in this harness
  are simulated; it is not a managed populated production update.

The physical files used by these checks remain under the original private session directories,
with continuation outputs under `files\continuation`. The known archive, profile and media
digests are recorded in [the release record](runtime-release.md) and [qualification results](qualification-results.md).
Technically verified observations are not production administrator approvals.
The normalized, non-published 12-scope package is `files\continuation\qualification-review-final.json`,
SHA-256 `e00d83e63f4b0bf1bd1cb9e6ae243f849978440f69d96e139a7e1d76b2e3576a`; it is based
on the historical local census and must be reviewed against the actual target before use.
Two dry runs of that exact package on a freshly populated disposable MariaDB instance
returned the same eight Experimental and four Validated review proposals and wrote
zero reviews. The private driver and response are `files\dry-run-b5-final-review.mts`
and `files\continuation\qualification-review-dry-run.json`. Do not send the package
to `/publish` merely because the local dry run passed.
The nine existing synthetic production ABI 3 Workbench pairings also passed when rerun.
`pnpm --filter @emucat/api test test/firmware-observation.test.ts --maxWorkers=1`,
`pnpm --filter @emucat/api check`, `pnpm --filter @emucat/api build`, targeted ESLint,
Prettier and Git diff checks passed. No native Agent, archive, protocol, migration,
or installed `emucatctl` changes were required by this continuation.

## Remaining gates

The [acceptance matrix](acceptance-matrix.md) tracks outstanding work. No complete managed
update and matched rollback on a populated stack, no live target census, no final
release download or pin activation, and no exhaustive live adapter-negative campaign.
Serial mouse qualification requires a compatible guest driver; the available reference
DOS fixture does not establish that behavior. Unrecognized firmware displays and prompts
remain inconclusive, not automatic PASS or a PCjs defect. No MARS/MOON access, release
publication, deployment or replacement of existing VM bindings was performed.
