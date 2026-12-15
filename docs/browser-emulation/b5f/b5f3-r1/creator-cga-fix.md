# B5f.3-R1 — Restore the DeskPro 640 KiB Creator label

## Verified root cause

R1 grouped DeskPro rows correctly but used the sum of all construction RAM regions to
label the group. The `cga/640kb` definition has 640 KiB conventional RAM, no extended
RAM and a 384 KiB high-memory remap. This resulted in a visible **1 MiB RAM, IBM CGA**
option rather than **640 KiB RAM, IBM CGA**. A regression test reproduced that exact
label before the fix. The independently published revision 1 Type 5 and revision 2
Type 1/2 rows were all returned by the Creator API with the same hardware group, not lost
to a revision filter, qualification failure, or grouping collision.

The fix uses conventional RAM in the label when extended RAM is explicitly zero and keeps
total installed RAM in the summary when the figures differ. Machines with extended RAM
keep their existing 2 MiB and 4 MiB labels. No change to construction definitions, hardware
group keys, qualification, backend selection, ROMs, installed memory or VM bindings.

## Verification

Replayed the B5c.2, B5f.3 and R1 private packages, including their qualification publications,
on disposable MariaDB 10.11.14 with the pinned B5c.2 artifact. The API returned seven groups.
Exercised all 21 exact Create/Launch API paths and checked each membership, construction
digest, selected template and CHS. Chromium used that actual API inventory, verified seven
distinct options, selected all three disks on every option, checked qualification, CHS,
capacity and identical non-disk summaries, and checked each submitted binding against the
independently verified API row.

| Creator configuration  | Floppy A / B KiB | Type 1           | Type 2           | Type 5           |
| ---------------------- | ---------------- | ---------------- | ---------------- | ---------------- |
| 640 KiB IBM CGA, Rev F | 1200 / 1200      | Validated, rev 2 | Validated, rev 2 | Validated, rev 1 |
| 2 MiB IBM EGA, Rev E   | 1200 / 1200      | Validated, rev 2 | Validated, rev 2 | Validated, rev 1 |
| 4 MiB IBM EGA, Rev F   | 1200 / 1200      | Validated, rev 2 | Validated, rev 2 | Validated, rev 1 |
| 2 MiB IBM VGA, Rev J.4 | 1200 / 1200      | Validated, rev 2 | Validated, rev 2 | Validated, rev 1 |
| 4 MiB IBM VGA, Rev J.4 | 1200 / 1440      | Validated, rev 2 | Validated, rev 2 | Validated, rev 1 |
| 4 MiB IBM VGA, Rev J.4 | 1440 / 1200      | Validated, rev 2 | Validated, rev 2 | Validated, rev 1 |
| 4 MiB IBM VGA, Rev J.4 | 1440 / 1440      | Validated, rev 2 | Validated, rev 2 | Validated, rev 1 |

Type 1: `306 × 4 × 17 × 512` / 10,653,696 bytes. Type 2: `615 × 4 × 17 × 512` /
21,411,840 bytes. Type 5: `940 × 6 × 17 × 512` / 49,090,560 bytes. All seven use ABI 3
and US84. The Creator's normal Web and Chromium tests also cover other families, paginated
search, unavailable options, and exact submission. The exact IDs are in the
[R1 matrix](hdd-compatibility.md). The recreated catalog is not a live database inspection.
No MARS or MOON access, fresh guest boot campaign, or unrelated full suite was necessary
for this presentation-only fix.

Commands:

- `pnpm --filter @emucat/web exec vitest run test/browser-catalog.test.tsx --maxWorkers=1`
- `pnpm --filter @emucat/api exec vitest run test/browser-construction-import.test.ts -t "incremental reviewed"`.
  Set `EMUCAT_DESKPRO_CREATOR_REVIEWS` to the semicolon-separated B5c.2, B5f.3 and
  R1 qualification packages in deployment order, and use the existing private R1
  import-rehearsal inputs. The test emits `deskpro-creator-inventory.json` under
  `EMUCAT_B5_RECONCILE_OUTPUT`; five other tests in that file are outside the selector.
- `pnpm --filter @emucat/web test:browser e2e/browser-qualification.browser.test.ts --maxWorkers=1`.
  Set `EMUCAT_DESKPRO_CREATOR_INVENTORY` to the exported API inventory to run the
  full matrix in Chromium. Do not publish that export.

## MARS update

Prerequisite: healthy `84a1548d904b77e48b09fa1587adb4a2d7eb5e03` R1 application,
schema 0034, B5c.2 pin and the R1 catalog already attached. For all 21 options to be
available, the original R1 qualifications must already be published. This update does not
change them. No tooling reinstall, configuration edit, runtime fetch, migration, private
package transfer or import is required. Finish active Workbench sessions before updating.

The literal published SHA and update command are in the owner handoff. The repository can
also resolve the commit that introduced this report without a self-referential SHA:

```powershell
Set-Location 'C:\Users\david\src\emucat'
git fetch origin develop
if ($LASTEXITCODE) { throw 'Cannot verify origin/develop' }
$release = git log -1 --diff-filter=A --format=%H origin/develop -- docs/browser-emulation/b5f/b5f3-r1/creator-cga-fix.md
if ($release -notmatch '^[0-9a-f]{40}$' -or (git rev-parse origin/develop) -ne $release) {
    throw 'The reviewed fix is not the current develop tip'
}
"sudo /opt/emucat/tooling/bin/emucatctl update --expect $release"
```

On MARS, check `sudo /opt/emucat/tooling/bin/emucatctl status`, run the approved
command, and confirm the CGA label and the three geometry choices. No association or
qualification publication should result from the update. If application rollback is
needed and the previous release remains retained:

```bash
sudo /opt/emucat/tooling/bin/emucatctl rollback-app \
  --to 84a1548d904b77e48b09fa1587adb4a2d7eb5e03
```

Application rollback does not undo separate hardware imports, qualifications or guest saves.
