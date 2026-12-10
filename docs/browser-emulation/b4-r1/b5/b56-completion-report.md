# B5.6 completion report — Creator UX and administrative operations

## Baseline and root causes

`develop`, its tracking ref and the live remote all started clean and matched
`fc412cbfc8e81accf7064c7599274426d3a42636`. The owner reported MARS on that release
with 130 tuples, 133 memberships, 88 imported definitions, 85 exact attachments,
three ambiguous definitions left unattached, and 225 verified firmware uses with
no digest mismatch. The reported final dry run passed: 16 Experimental and four
Validated scopes unchanged and published, across 11 revisions. This report does
not claim to have queried or changed MARS.

- [`listCreatorConfigurations`](../../../../apps/api/src/browser-workbench/hardware-resolution.ts)
  applies `LIMIT/OFFSET` to revision memberships **before** resolving technical
  eligibility. The Creator filtered unavailable items and discovered families,
  profiles and configurations from **only that one page**. Alphabetical membership
  order put IBM XT/AT on later pages. Searching the API narrowed the page before
  the filter, which exposed those families without fixing enumeration.
- The family option printed the catalog key, not a display label. ABI 3 options
  also fell back to the legacy tuple qualification when an exact ABI 3 review was
  absent or the runtime resolver returned early. Hardware Library detail
  foregrounded the legacy status and hid the exact ABI 3 review inside details.
- B5.5 provided reviewed batch insertion and separate revision transitions.
  The operator had to coordinate them manually, and the historical PowerShell
  revision POST lacked JSON content type and body, causing `ctp_invalid_media_type`
  on MARS. The diagnostic example now sends `application/json` and `{}`.

## Decisions and changes

The browser follows every existing bounded API page before exposing any selector.
At 133 memberships this is three default-size requests; the page size is not a
selector limit. Search filters the complete inventory locally. Family and profile
changes clear downstream choices. The profile selector groups by stable profile ID;
configuration labels and selections retain their exact revisions, variants and
Legacy/ABI 3 distinction. Family labels normalize the known inventory names and
use manufacturer/model metadata for other families when available. Profiles and
variants use their stored revision titles and display names. An unavailable
configuration is discoverable when requested but cannot be submitted.

The [web and CLI workflow](qualification-management.md) reuses the authenticated
API and v1 evidence schema, records reviews only for exact scopes, and publishes
only their draft revisions. Explicit approval covers the canonical package digest
and a separate fingerprint of affected revision memberships. Publication and final
database verification share one InnoDB transaction. An already-applied review or
revision isn't written again. Loss of the HTTP result is not proof of rollback;
rerun the same package as a dry run to learn the current state. The original CLI
operations and review-only endpoints remain usable for compatibility.

This follows ADRs 0067–0073, particularly the separate qualification, availability
and immutable scope boundaries in 0072 and 0073. No new state, migration, configuration,
runtime pin, definition, evidence package, firmware asset, VM binding, Agent contract,
archive format, native execution or storage behavior is introduced. B5a/B5b are out of
scope. **Reinstall `emucatctl` for the new command.**

## Verification

Tests use Windows, Node 22.22.3, pnpm 12.10.1, Chromium and uniquely named databases
on the local disposable MariaDB 11.8 service. The new MariaDB integration uses
synthetic firmware with the independently verified ABI 3 artifact. Its 133
memberships reproduce the first-page omission and exercise the 16/4 split, 11
revision transitions, non-inheritance of qualification, digest and scope refusal,
rollback of a failed transaction, resumption from a partially completed legacy
publication, exact retry and an existing VM binding. The Chromium web test uses
synthetic API responses and captures `b56-browser-vm-creator.png`,
`b56-qualification-dry-run.png`, and `b56-qualification-verified.png`.

The following commands ran with `fnm exec --using=22.22.3 corepack.cmd` before `pnpm`:

| Targeted command                                                                                                                                                                                                     | Result                                                                                                                                                                                                                                                                                                                       |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm --filter @emucat/web test test/browser-catalog.test.tsx`                                                                                                                                                       | 9 passed.                                                                                                                                                                                                                                                                                                                    |
| `pnpm --filter @emucat/web test:browser e2e/browser-qualification.browser.test.ts`                                                                                                                                   | 1 passed in Chromium against the built web app.                                                                                                                                                                                                                                                                              |
| `pnpm --filter @emucat/api test test/browser-vm-creator.test.ts test/browser-hardware-library.test.ts test/qualification-package.test.ts test/browser-catalog.test.ts test/browser-workbench.test.ts --maxWorkers=1` | 11 passed; 3 opt-in historical hardware-package cases skipped without the private B3 file.                                                                                                                                                                                                                                   |
| `pnpm --filter @emucat/api test:e2e e2e/browser-runtime-origin.e2e.test.ts e2e/browser-construction.e2e.test.ts`                                                                                                     | 4 passed: exact production ABI 3 app/Workbench and origin checks, and batch/CLI integration on MariaDB. Uses the public pinned ABI 3 artifact, B5.4 construction proposal, loopback TLS and `EMUCAT_RUNTIME_ORIGIN_E2E=1`.                                                                                                   |
| `pnpm --filter @emucat/api test:e2e e2e/browser-construction.e2e.test.ts -t 'publishes and recovers'`                                                                                                                | Final isolated rerun: 1 passed with the public pinned ABI 3 artifact.                                                                                                                                                                                                                                                        |
| `pnpm --filter @emucat/api test:e2e e2e/browser-workbench.e2e.test.ts`                                                                                                                                               | 1 passed with the public ABI 1 archive and historical pin from `fd9d446`. The synthetic scenario is ABI 1; an initial run with the ABI 2 pin did not reach Pause. The current ABI 2 archive passed acquisition/integrity verification but its private B3/PC-DOS guest flow was not rerun without those local fixture inputs. |
| `pnpm --filter @emucat/api test:e2e e2e/execution.e2e.test.ts -t 'launches real QEMU from the browser\|launches real 86Box and closes it gracefully'`                                                                | Both native launches passed; other scenarios not selected.                                                                                                                                                                                                                                                                   |
| `pnpm build:contracts`; `pnpm --filter @emucat/api --filter @emucat/web check`; `pnpm --filter @emucat/api build`                                                                                                    | Passed; the CLI was emitted by the production API build.                                                                                                                                                                                                                                                                     |

Targeted ESLint, Prettier, Bash syntax and `git diff --check` passed. The managed CLI
wrapper and existing construction import/export tests passed **3/3** in the local
Linux `emucat-deploy-test` container with the deployer's test clients:

```bash
docker build --quiet --tag emucat-deploy-test deploy/test
docker run --rm --mount "type=bind,source=$PWD,target=/src,readonly" \
  --workdir /src emucat-deploy-test node --disable-warning=ExperimentalWarning \
  --test --test-concurrency=1 \
  --test-name-pattern 'qualification input|reviewed construction digest|census support' \
  apps/deployer/integration/emucatctl.test.ts
```

No live deployment, VirtualBox execution, full test suite or new firmware
qualification campaign was attempted. Owner acceptance remains open.

The dry run verifies firmware-use identities and the recorded exact scope, not the
physical firmware bytes or contents behind external evidence references. The
Creator and Workbench still perform their own technical checks. The browser
collects pages sequentially; if any page fails it presents an error rather than a
silently incomplete inventory. A simultaneous catalog change can shift a paged
browse; the create API rechecks the exact selection at submission.

## Owner deployment on MARS

The **exact deployment commit** is the full verified `develop` SHA supplied with
this handoff: the commit that introduces this report. Resolve it as shown below,
and require it to match the delivered SHA and live branch tip. Do not update to a
different tip. No configuration edits, new migrations, runtime downloads beyond
normal pin verification, media imports, qualification writes, or Agent updates
are required for this rollout.

1. In the existing trusted EmuCat checkout on MARS, set `APPROVED_COMMIT` to the
   exact SHA from the delivery and run:

   ```bash
   CTL=/opt/emucat/tooling/bin/emucatctl
   PREVIOUS_COMMIT=fc412cbfc8e81accf7064c7599274426d3a42636
   REPORT=docs/browser-emulation/b4-r1/b5/b56-completion-report.md
   git fetch origin develop
   test "$(git rev-parse FETCH_HEAD)" = "$APPROVED_COMMIT"
   test "$(git log -1 --format=%H FETCH_HEAD -- "$REPORT")" = "$APPROVED_COMMIT"
   test -z "$(git status --porcelain)"
   sudo "$CTL" status --json
   sudo "$CTL" check
   sudo "$CTL" check-update --json
   ```

   Stop if any check fails, the target branch isn't `develop`, another update is
   running, or either the deployed or running SHA differs from `PREVIOUS_COMMIT`.
   Keep both currently verified runtime caches and the previous release images.

2. Quiesce writes and take the usual paired backup before installing new tooling.
   Record the exact SQL and browser-media paths reported, assign them to
   `SQL_BACKUP` and `MEDIA_BACKUP`, and verify both. Stop on any failure.

   ```bash
   sudo "$CTL" backup
   sudo gzip -t "$SQL_BACKUP" "$MEDIA_BACKUP"
   git switch --detach "$APPROVED_COMMIT"
   test "$(git rev-parse HEAD)" = "$APPROVED_COMMIT"
   sudo deploy/bin/emucatctl install
   sudo "$CTL" check
   sudo "$CTL" update --expect "$APPROVED_COMMIT"
   sudo "$CTL" status --json
   curl -fsS http://10.0.0.2:8095/api/v1/ready
   ```

   Require health and matching recorded/running SHAs. The database should report
   that the existing schema is current. No manual migrations or configuration edits.

3. Use **Qualification Management → Run dry run** with the already staged
   `mars-qualification-proposal.json`; do **not** click Publish on this rollout.
   Require canonical SHA-256
   `f58618a18181744b65a1fb509e402078b47beaf232e1550cd3f1f72861a2db13`, final
   verification passed, 16 Experimental and four Validated entries all unchanged,
   11 already published revisions and no conflicts. Stop and investigate any
   discrepancy; don't re-import or requalify to hide it. Optionally compare the
   documented `emucatctl` dry-run JSON, which should report `verified: true` and
   `canPublish: false`.

### Owner acceptance checklist

- [ ] No search or toggle: navigate all seven available hardware families. Check IBM
      PC XT 5160 and IBM PC AT 5170, every qualified profile and all 20 exact ABI 3
      options. Distinguish debugger/ordinary variants where present.
- [ ] Confirm changing family/profile/configuration clears dependent selections.
      Find a family using its display name, clear search, then inspect an unavailable
      option and confirm that Create is blocked. Confirm eligible Legacy variants
      are still present alongside ABI 3.
- [ ] In Hardware Library compare an unqualified sibling in a published revision
      with a Validated or Experimental entry. Check the previous VM bindings and
      launch a representative existing ABI 2 and ABI 3 VM through Workbench.
      Smoke-check a native VM's catalog/management route without changing Agent settings.
- [ ] Verify the production host routes and check that authentication and both
      runtime origins remain healthy. Reopen writes only after the owner accepts.

### Rollback

Keep writes quiesced. Inspect `sudo "$CTL" status --json` and
`sudo "$CTL" logs api --tail 100` first. The matched application rollback is:

```bash
sudo "$CTL" rollback-app --to fc412cbfc8e81accf7064c7599274426d3a42636
sudo "$CTL" status --json
curl -fsS http://10.0.0.2:8095/api/v1/ready
```

The previous application uses the same schema; rollback doesn't undo
administrator activity and does not require restoring the backup. If the owner
also wants the previous CLI, reinstall it from a trusted checkout detached at
`PREVIOUS_COMMIT` **after** confirming the application rollback. For actual data
loss or rollback past the already-applied B5.5 schema, use the
[matched recovery procedure](recovery-and-rollback.md); do not restore only one
part of the pair or reverse applied migrations.
