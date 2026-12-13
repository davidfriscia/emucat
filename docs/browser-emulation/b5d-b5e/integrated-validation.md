# B5d/B5e integrated validation

## Scope

Baseline: `84272f3478fde757bb2ddb118f147e1d81ac0ce7` (B5c.3). The test environments
were Windows and Docker Desktop with disposable MariaDB `10.11.14`. The supplied pinned
ABI2 and ABI3 release archives were downloaded and checked against the tracked SHA-256 pins.
No MARS, MOON or VPS operation was performed. Guest assets and the historical deployment
checkpoint stayed local and outside Git.

## Automated results

| Command / lane                                                                                                                                                                                                                                          | Evidence                                                                                                                                             |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm --filter @emucat/api test test/migrations.test.ts test/browser-construction-import.test.ts test/browser-persistence.test.ts test/browser-workbench.test.ts test/software-filesystem.test.ts test/browser-software-library.test.ts --maxWorkers=2` | 94 passed; two opt-in historical fixture cases skipped.                                                                                              |
| `pnpm --filter @emucat/web test test/browser-software-library.test.tsx test/workbench-media-browser.test.tsx`                                                                                                                                           | Six passed, including adaptive nesting, standalone registration and scan status after remount.                                                       |
| `pnpm build:contracts`; `pnpm --filter @emucat/web check`                                                                                                                                                                                               | Passed.                                                                                                                                              |
| `docker build --progress=plain --no-cache-filter verify --file deploy/docker/web.Dockerfile --target verify .`                                                                                                                                          | Fresh `verify` step: 40 files, 722 tests passed.                                                                                                     |
| `docker build --progress=plain --no-cache-filter verify --file deploy/docker/api.Dockerfile --target verify .`                                                                                                                                          | Fresh `verify` step: 477 contracts and 254 API tests passed, including 12 Linux filesystem and scheduler cases; API and contracts TypeScript passed. |
| `bash deploy/test/integration.sh`                                                                                                                                                                                                                       | 68 passed, one skipped in the managed/fake lane; three passed in the separate installation lane.                                                     |

## Real deployment and recovery gate

The disposable driver is `deploy/test/managed-b5c3.sh`, extended with a third argument for the
combined B5d/B5e revision. It installs the managed B5c.3 baseline with representative data,
seeds a legacy Software Library record through the baseline API, pre-populates the new
repository, then runs the approved update via the installed CLI. Its checks cover the report,
schema transition, independent row counts, unchanged configuration/gallery/notes, matched
checkpoint restore, physical upload placement and idempotent update. The exercise uses local
TLS ingress and Docker networking, not production DNS or proxy infrastructure.

**Passed:** `84272f3478fde757bb2ddb118f147e1d81ac0ce7` →
`55bc8045075c6f9c8137b0df45f486fde9f6df27`, operation
`7b2ab92a-cc35-4ec8-8592-ab6fa05be6fb`. The candidate is the exact deployed application
revision for the rehearsal; any following handoff commit changes documentation only.

| Check                         | Observed evidence                                                                                                                                                                                                                                   |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Plan and schema               | Exact approved commit, private API bind mount, infrastructure and persistent-storage changes, one-time reset; `0033_browser_nvram` → `0034_browser_software_filesystem`.                                                                            |
| Application and compatibility | 4/4 healthy; exact running target and unchanged ABI2/ABI3, Windows Agent, feature flags and qualification receipt.                                                                                                                                  |
| Reset and catalog             | A legacy title seeded through the baseline API was removed. The pre-copied 360 KiB file was indexed with its expected checksum. An authenticated upload placed Disk 2 in the same set directory. Full rescan after upload registered no duplicates. |
| Other state                   | VM, user, persistent media, NVRAM and qualification row counts matched; gallery/notes markers and `app.env` hash matched. The populated migration test separately compares retained records and cloned-floppy provenance.                           |
| Pre-reset recovery            | `emucat-db-20261213T230006460Z-84272f3478fd.sql.gz` plus paired application archives. Both the manifest/checksum/archive verification and the actual import into isolated MariaDB with media extracted into staging passed.                         |
| Post-reset backup             | An actual `emucatctl backup` completed; the managed browser-media archive did not contain the new library files. Re-running the exact target was a healthy no-op (operation `c0fcb685-edf3-47ab-84af-c3873ad1b151`).                                |
| Production targets            | The managed run required both `verify` stages. The preceding candidate's uncached managed build ran **723/723 web**, **477/477 contracts** and **254/254 API** tests. The corrected candidate was built and passed managed verification again.      |

The first combined update reached verification but failed before maintenance: the uncapped
web target reported three failures outside the Software Library (catalog retry, Disk Explorer
timeout, and discovery actions). A standalone fresh run at the same candidate passed.
The Docker web target now limits worker fan-out to four, matching the prior B5c.3 constrained
validation. It runs the same tests and assertions without changing timeouts.

## Additional Windows evidence

- `pnpm --filter @emucat/api test test/browser-software-library.test.ts --maxWorkers=1`:
  ten passed, including orphan reconciliation, physically separate duplicates, concurrent
  write refusal and scheduled failure/settings recorded in MariaDB.
- `pnpm --filter @emucat/web test test/browser-software-library.test.tsx test/workbench-media-browser.test.tsx`:
  seven passed, now also covering physical-delete confirmation, orphan catalog cleanup,
  availability filtering and server error handling.
- The real ABI2 IBM AT lane (`EMUCAT_B4_LOCAL_DOS_E2E`, `EMUCAT_B5A_ABI2_AT_ONLY`,
  `EMUCAT_B5B_SERVER_E2E`) passed with the retained private binding, then booted from Server.
  An earlier synthetic run paired bridge 1 with an ABI2 archive and timed out; it did not
  validate the ABI2 case.
- The exact ABI3 NVRAM lane passed (one alternate case skipped) after starting with a
  filesystem-discovered diagnostic floppy and exercising Local, Server and Both.
- `pnpm --filter @emucat/api test:e2e e2e/browser-construction.e2e.test.ts --maxWorkers=1
--testTimeout=600000`: two passed using the pinned ABI3 archive and retained authorized
  fixtures. The DeskPro run discovered the boot floppy from the filesystem, mounted
  compatible 720 KiB media, exercised personal copies and read back the HDD marker after
  cold boot. It restored a real SQL dump and the standard browser media archive into clean
  targets, restored the separate Software Library archive, checked every restored library
  file against the original SHA-256 and geometry, rescanned without new identities and
  booted the restored guest. Earlier attempts exposed the obsolete restore assumption that
  the ABI3 host must have a legacy `library` directory, and one guest command-echo timeout.
- The full Windows API attempt at `--maxWorkers=3` hit seven timeouts in authentication,
  native restore and registration under concurrent Docker and browser load. It was stopped
  before producing a complete summary. An isolated `--maxWorkers=1` rerun of those seven
  cases passed (101 unrelated cases deselected). This is not a passing full regression.

The rehearsal did not exercise a physical NAS outage, MOON's installed baseline, or live MARS
owner acceptance. The missing-root marker and failure paths were tested using disposable
repositories; the live mount, permissions and normal owner acceptance remain in the runbook.
