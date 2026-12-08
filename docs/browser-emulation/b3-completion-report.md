# B3 libraries — completion report

**B3 accepted by the project owner based on automated qualification and sampled MARS acceptance.**
The owner reported successful hardware library population, hardware configuration inspection,
firmware library inspection, hard disk template inspection and presence of the existing PC-DOS
3.30 software entry. The owner elected to proceed with B4 rather than finish the manual checklist.
Unreported manual checks remain unverified and are not prerequisites for B4.

The historical local evidence follows. The pinned initial population was verified and
imported into real local MariaDB. The pinned B2 runtime installed and cold-booted the reference
guest after import. Use the exact release commit given in the publication handoff with the
[MARS runbook](b3-mars-deployment-and-acceptance-runbook.md). No server was accessed, no package
was transferred, and no deployment was performed during development.

## Baselines and decisions

EmuCat started from clean `develop` at `acb4afd5603515c566f8953c0f00eb8b3d209c7b`, matching
`origin/develop`. The B2 implementation is `fd9d4460491220a209eccda1c524374b65cae7f8`. The owner
reported successful B2 integrated acceptance on MARS. Local B3 evidence uses PCjs
`7461b71afee6af4ff997d65602ef33b9d9ad28f4`, PCx86 2.30, production release `pcx86-emucat-b2`,
and archive SHA-256 `55b2b662433ea7493ebee490b235663c4a657c04eaa5129414b1dd809b3d1bac`.
PCjs and its runtime pin were not changed.

ADRs 0067–0071 continue to govern identity, authorization, volatile execution, runtime delivery
and provenance. The API delivers verified private data; the separate runtime receives bytes
through the existing bridge. It does not fetch from arbitrary URLs. No Windows Agent build or
upgrade, native protocol or archive change, new host, or reverse-proxy configuration is required.

## Changes

| Workstream            | Implementation                                                                                                                                                                                                                                                                                                 |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Reference package     | API `browser-workbench/reference-*` and migration `0024` retain historical v1 verification and declaration values. New v2 preparation needs no declaration. Existing digest bindings are immutable; the reference fixture command keeps its test/MARS restriction.                                             |
| Hardware and firmware | API `browser-library/hardware`, admin routes and migration `0025` persist source evidence, explicit tuples, revision membership, immutable firmware originals and controller/type CHS templates. The admin page exposes browsing, filters, inspection, experimental authoring, draft revisions and retirement. |
| Population            | The CLI runs the reviewed B0.3 parser against local Git objects or reuses its pinned evidence, verifies a canonical package, previews counts and imports from binary stdin. Format 2 supports subsequent reviewed source revisions. `emucatctl import-browser-library` takes a matched pre-import backup.      |
| Software              | API `browser-library/software`, migration `0026`, contracts and admin pages manage hierarchy, ordered items, immutable assets, previews and atomic bounded collection uploads. Language, bootability and license notes are optional descriptive metadata.                                                      |
| Workbench             | The Media Browser reads Collections and Image List from the private catalog, exposes technical availability, and exchanges bytes in drive A or B with a write-protected bridge request. The original PC-DOS floppy is reconciled without a second payload or VM.                                               |

## Private population package

- Exact file: `C:\Users\david\.copilot\session-state\c061f800-9847-430a-94e5-52caed856286\files\b3-pcjs-hardware-7461b71-complete.json`
- Format: `emucat-pcjs-hardware-library`, version `1`; size: 16,901,622 bytes.
- SHA-256: `84d5a66f55d34b58f03eeff946f68d636610b0d7740b7ee2db8220b17cbee080`.
- Source: `davidfriscia/pcjs@7461b71afee6af4ff997d65602ef33b9d9ad28f4`.

Regenerating the B0.3 assessment at the effective revision produced the historical inventory
counts. The production CLI verified the package and independent preparation reproduced its
bytes. The package is outside Git and is not a software collection or release artifact.

| Inventory or persisted result | Count and scope                                                                                                                                                                              |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Hardware                      | 12 machine families plus a diagnostic group; 81 normalized profiles, 130 observed tuples (129 PCx86 2.30 and one evidence-only PCx86 3.01)                                                   |
| Firmware                      | 105 records including one missing source; all 104 local originals imported, 10,639,664 source bytes; 101 unique original digests, 10,457,344 stored bytes                                    |
| Firmware decoding             | 69 historically identified distinct decoded payloads; 26 referenced source records re-decoded and verified during import preparation; three archival originals lacked verified flat decoding |
| Associations                  | 357 firmware links, 96 resolved disk links, two unresolved AT type-0 drive observations                                                                                                      |
| Geometries                    | 72 controller/type templates for 54 distinct exact CHS values; no blank or occupied disk image payloads                                                                                      |
| Qualification                 | 67 inventoried, 61 experimental, 1 validated, 1 unsupported. Only `config-f8611ecfdd546471bc08` retains B2 qualification.                                                                    |

`devices/pcx86/ibm/4860/rom/JRBIOS.json5` is missing. External catalog references, unresolved
demo media and the unsupported geometry observations remain evidence, not fallback sources.
There were no network downloads during preparation or import. Inventory, integrity verification,
runtime compatibility and successful execution are different claims.

The production preview classified 125 tuples as complete, two incomplete, two unsupported and
one ambiguous. This is source readiness, not runtime qualification. A second real source revision,
`34b65f9abfff12ee6916f689bdafe6f1c33c3b9c`, produced a format 2 package with SHA-256
`dae0de1e266d91349ed28077f8f7609698e56a4b380677a693eced666196db79`. The database tests cover
additive draft import, exact retry, administrative edits, and conflicts against existing data.

## Local test evidence

- `corepack.cmd pnpm -r check` and `corepack.cmd pnpm -r build`: passed.
- With the exact file in `EMUCAT_HARDWARE_TEST_PACKAGE` and the real format 2 package in
  `EMUCAT_HARDWARE_TEST_FOLLOWUP_PACKAGE`,
  `corepack.cmd pnpm --filter '@emucat/api' test browser-hardware-library browser-software-library browser-workbench migrations browser-catalog browser-vm --maxWorkers=1`:
  74 passed on MariaDB 11.8.9. The package-backed test exercised production stdin import,
  exact retry, rejection of tampering, interrupted publication recovery, B2 firmware reuse,
  later-source conflicts and preservation of administrator edits.
- On disposable MariaDB 11.4.14, the same command without `browser-catalog browser-vm`:
  70 passed, including the same packages and populated B2 upgrade coverage.
- `corepack.cmd pnpm --filter '@emucat/web' test --maxWorkers=2`: 696 passed.
  The initial unconstrained run overlapped with Chromium and database qualification and failed
  many test waits; the bounded rerun passed all tests. The first expanded database run also
  exceeded the real-package test's original timeout; both bounded reruns passed within the
  updated per-test budget.
- With the pinned archive, private DOS input and full population package,
  `corepack.cmd pnpm --filter '@emucat/api' test:e2e e2e/browser-runtime-origin.e2e.test.ts e2e/browser-workbench.e2e.test.ts --maxWorkers=1`:
  two passed. Chromium exercised origin isolation, an actual PC-DOS 3.30 install, a guest write
  refused by the library floppy, cold boot after eject, and reboot with the volatile guest-disk
  marker retained within the session.
- With synthetic inputs and the same pinned runtime,
  `corepack.cmd pnpm --filter '@emucat/api' test:e2e e2e/browser-workbench.e2e.test.ts --maxWorkers=1`:
  one passed, covering both floppy bays, previous/next, unsupported geometry, read-only bridge
  requests, volatile-disk reset on reload, gallery integration, and a disabled-feature check.
- With `EMUCAT_B3_BUSY_E2E=1` and the same test command, one passed. A diagnostic guest leaves a
  real PCx86 FDC command result unread; the bridge refuses eject and the Workbench keeps the
  image mounted.
- The focused native Agent contracts/archive tests passed (36 cases). A native VM was not
  started on MARS.
- `bash deploy/test/integration.sh`: 49 passed plus three root installation tests. The first
  run exposed that the Docker fake could not read the private API-owned mount; the root
  fixture now verifies its original permissions and models container access. A nested
  systemd-only case was skipped. `SMOKE_DB_BIND=0.0.0.0 bash deploy/test/compose-smoke.sh`:
  49 passed using built production images and a disposable MariaDB.
- `corepack.cmd pnpm --filter '@emucat/api' test browser-hardware-library auth-session auth-setup public-catalog archives agent-ws --maxWorkers=1`:
  174 passed; two opt-in real Agent archive tests skipped (`EMUCAT_REAL_ARCHIVES` was not set).
  The package-backed test asserted the exact persisted association counts and qualification
  distribution. An isolated rerun of that file passed both tests.
- A disposable MariaDB 11.4.14 recovery rehearsal ran the production migration and hardware
  import CLIs, then added one synthetic software image through the application import service.
  `mariadb-dump --single-transaction b3_source` and `tar.exe -czf <archive> -C <media> firmware library`
  were restored with `mariadb b3_restored` and `tar.exe -xzf <archive> -C <restored-media>`.
  Source and restore matched for 102 file SHA-256 digests, 81 profiles, 130 tuples,
  357 firmware links, 96 disk links and one software asset. The actual MARS wrapper was not run.
- Scoped `eslint`, Prettier and `git diff --check` passed on changed files.

## Limits and acceptance

- `prepare-source` requires the reviewed external B0.3 generator on the preparation workstation,
  not on MARS or at runtime. New source layouts or formats may require a separately reviewed
  parser update. Later imports append drafts; changed geometry for an existing controller/type
  must be reviewed rather than rebound automatically.
- Administrators can author experimental configurations in existing hardware profiles; publishing
  a revision never promotes an unqualified tuple or changes a running VM's bindings.
- All 104 local originals were captured, but only the two existing B2 firmware roles are used at
  runtime. Software import has deliberately bounded batch and image sizes. Other formats and
  geometry remain catalog-only.
- MARS acceptance is owner-run after the release handoff; it includes the native VM smoke test.
- No browser VM creator, personal or writable library, OPFS, disk persistence across sessions,
  Save Local/Server/Both, CPU/RAM snapshot, public player, v86 or B4 work was started.
