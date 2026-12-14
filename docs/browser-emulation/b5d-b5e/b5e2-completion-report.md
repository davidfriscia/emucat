# B5e.2 — Classic Motif visual fidelity completion report

**Status:** Technically implemented; final visual acceptance is reserved for the owner.
**Baseline:** `develop` at `944d2b2c1e0c12d433569b626a80f0991720f44e`, including the B5e.1
Media Browser pilot (`303247d`) and its final 5.25-inch / 3.5-inch floppy artwork (`944d2b2`).
Use the full delivery commit SHA, not the baseline SHA, as the target for the managed update.

## Assessment and changes

The baseline's two-pixel raised border used the same shade for both pixels on each side.
It provided an external bevel but no continuous recessed separation around the client.
The active/inactive fill and the left system control did not share a title seam; the
system control inherited the two-pixel button border. The Desktop Shell entries inherited
the same always-raised borders as Start and Insert. Popup rows were already flat, but the
popup perimeter was a single shadow line and focused rows relied on the same fill as hover.
Several inset and pressed controls repeated bevel colors. The existing Media Browser
overrides style its tree, splitter and content, not the window chrome.

One production stylesheet, `apps/web/src/workbench/workbench.css`, now paints opposed
one-pixel rails, title and menu-bar grooves, a thinner system control, and interaction-only
global menu bevels. Existing raised actions keep their original thickness. Shared
`ToolWindow` and `Menu` markup, handlers, pane layouts and B5e.1 artwork did not change.
The [D11-R1 increment](../workbench-design/d11-r1-classic-motif.md) records the exact shared
tokens, constraints and 15 before/after screenshot pairs. Raster sampling at 100% zoom
confirmed a distinct one-pixel raised/recessed pair on all four sides. All overview images
are 1440 × 900; each before/after detail pair has the same pixel dimensions.

The change follows D1–D11 and ADD-03/07, preserves the native/browser split and private
persistence policies in ADRs 0067–0069 and 0071, and uses the ordinary deployment path in
ADR 0074. No Windows Agent, archive, runtime pin, ABI behavior, API contract, database
schema, storage model, license-policy, tooling, feature flag or infrastructure change.

## Cloud verification

EmuCat ran locally in the GitHub Copilot cloud with Node 22.22.3, pnpm 12.10.1, Chrome
158.0.8127.88, Docker 29.1.3 and disposable loopback MariaDB 10.11.14. No workstation or
homelab access was used. The workspace dependencies came from the unchanged lockfile
(`npm exec --yes --package=node@22.22.3 --package=pnpm@12.10.1 -- pnpm install --frozen-lockfile`).
The ABI2 and ABI3 release archives were downloaded from their tracked pins and matched
the pinned SHA-256 digests. The ABI3 inventory was reproduced from PCjs revision
`7461b71afee6af4ff997d65602ef33b9d9ad28f4` using `pcx86:construction prepare-package`
and the tracked `inventory-results.json`; package SHA-256:
`659ad1ddb33e894ffa9beb1bb7dcddaf174fe8adc83b9166ff5deaa72989d2ef`.

| Lane                                              | Command and result                                                                                                                                                                                                                                                                                                                                                                                        |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Contracts and application TypeScript              | `pnpm build:contracts`; `pnpm --filter @emucat/contracts --filter @emucat/api --filter @emucat/web --workspace-concurrency=1 check` — passed.                                                                                                                                                                                                                                                             |
| Application lint                                  | `pnpm exec eslint apps/web apps/api packages/contracts`; scoped `pnpm exec prettier --check` on all changed source and Markdown; `git diff --check` — passed.                                                                                                                                                                                                                                             |
| Workbench in Chrome                               | `pnpm --filter @emucat/web exec vitest run --config e2e/vitest.config.ts e2e/workbench-media-browser.browser.test.ts e2e/browser-local-media.browser.test.ts` — 10 passed.                                                                                                                                                                                                                                |
| ABI2 exact runtime, synthetic IBM AT ROM and font | `pnpm --filter @emucat/api test:e2e e2e/browser-workbench.e2e.test.ts --maxWorkers=1 -t 'keeps the pinned ABI 2'` — one passed, historical DOS case not selected.                                                                                                                                                                                                                                         |
| ABI3 exact runtime, synthetic firmware and media  | `pnpm --filter @emucat/api test:e2e e2e/browser-construction.e2e.test.ts e2e/browser-runtime-origin.e2e.test.ts --maxWorkers=1 --testTimeout=240000` — four passed, including authenticated Workbench, isolated runtime origin and MariaDB qualification batch.                                                                                                                                           |
| Web production image                              | `docker build --progress=plain --no-cache-filter build,verify --file deploy/docker/web.Dockerfile --target verify .` — 736 tests and TypeScript passed with fresh application build and verify steps. `docker build --progress=plain --file deploy/docker/web.Dockerfile --target runtime --tag emucat-b5e2-web:validation .` built the Nginx image; disposable `GET /healthz` and `HEAD /` returned 200. |
| API production verification                       | `docker build --progress=plain --no-cache-filter build,verify --file deploy/docker/api.Dockerfile --target verify .` — 477 contracts and 254 API tests passed, with fresh build and verify steps.                                                                                                                                                                                                         |

The Chromium chrome scenario checks dragging, corner resizing, click-to-focus, stacking,
active/inactive transition, minimization/reopening, maximize/restore, Lower and Close.
It also verifies menu hover, keyboard open and Tab traversal, Escape and focus return,
outside dismissal, command selection, exact horizontal/downward anchoring and the upward
taskbar popup. Both pinned runtime lanes verify a running guest stays running in the same
iframe and session across scaling and fullscreen. The video is 640 × 480 by default,
480 × 360 at the selected preset and 1200 × 900 within fullscreen, then returns to the
exact windowed size; the chrome test checks that no video scrollbars were introduced.
The ABI3 suite also verifies guest keyboard make/break and focus release, canvas
dimensions, media exchange and subsequent guest lifecycle operations.
The Media Browser's existing narrow-viewport check waits for the asynchronous resize
observer to deliver the new width; its threshold and visibility assertion are unchanged.

To reproduce the captures, run the Workbench Chrome command with
`EMUCAT_BROWSER_PATH=/usr/bin/google-chrome` and
`EMUCAT_WORKBENCH_CHROME_SCREENSHOTS=/absolute/output/directory`. The state-driving test
sequence was also run against unmodified baseline application assets before implementing
the CSS and adding the candidate-specific visual assertions.
The screenshots show the real application components with Ready-state synthetic data,
not an active guest, mockup, generated image, or private media.

For the synthetic ABI2 lane, set `EMUCAT_ABI2_RUNTIME_ARCHIVE` to the downloaded
`pcx86-emucat-b4.tar` and `EMUCAT_BROWSER_PATH` to Chrome; it needs Docker but not MariaDB.
For ABI3, set `EMUCAT_ABI3_PRODUCTION_ARCHIVE` to `pcx86-emucat-abi3-b5c2.tar`,
`EMUCAT_ABI3_PRODUCTION_PIN` to the absolute path of `deploy/browser-construction-runtime-pin.json`,
`EMUCAT_CONSTRUCTION_TEST_PACKAGE` to the reproduced inventory, `EMUCAT_RUNTIME_ORIGIN_E2E=1`,
and `EMUCAT_E2E_TLS_CERT` / `EMUCAT_E2E_TLS_KEY` to a disposable localhost/127.0.0.1
certificate and key readable by the test Nginx container. Set `DB_HOST`, `DB_PORT` and
`MARIADB_ROOT_PASSWORD` for the disposable database. These are local test settings only.

### Known limitations

- The Open Group data sheet did not resolve from the cloud. The owner-supplied screenshot
  and approved D1–D11 materials were used for the visual comparison.
- The existing full ABI2 PC-DOS Server cold-boot scenario was attempted with the pinned
  archive and stopped in fixture setup: `EMUCAT_B2_DOS_BIOS`, `EMUCAT_B2_DOS_CGA`,
  `EMUCAT_B2_DOS_FLOPPY` and the private `EMUCAT_HARDWARE_TEST_PACKAGE` population are
  not present in the cloud. The ABI3 real-DOS campaigns were not run without their
  authorized firmware/media and private population. Synthetic results do not certify
  a real guest boot, Server cold-boot recovery or production hardware qualification.
- Repository-wide `pnpm -r check` stopped in untouched deployer test code
  (`integration/managed-deployment.test.ts:45`, `TS7031` on `status` and `reason`).
  `pnpm exec eslint .` reported 20 `no-undef` errors in three untouched deployment `.mjs`
  files. The application-scoped checks above passed; no tests or lint rules were weakened.
- The concurrent web image attempt reported 731 passes and five failures in unrelated
  Archive Explorer, Disk Explorer, capture, gallery and archive-local tests. The unchanged
  command passed all 736 tests when rerun in isolation; no timeout or runner option was changed.
- Live deployment, owner acceptance, and any additional browser/monitor combinations
  were not exercised.

## Owner-only deployment to MARS

Prerequisite: healthy managed B5d/B5e or newer installation on the `develop` channel,
with schema `0034_browser_software_filesystem`, its existing managed CLI and runtime pins,
and no incomplete operation. If the installed release is older, first use the appropriate
[B5d/B5e rollout prerequisites](rollout.md); this application-only runbook does not skip
those steps. Finish active guest sessions and save explicitly before maintenance. Do not
change app/deploy configuration or feature flags. No `emucatctl install`, runtime/media
package transfer, new migration, `--allow-infrastructure` or restore-image override is needed
for the B5e.2 delta.

1. Record the current healthy running SHA as `PREVIOUS`; set `APPROVED` to the full B5e.2
   delivery SHA. Ensure it is still the approved channel tip.

   ```bash
   sudo /opt/emucat/tooling/bin/emucatctl status --json
   ```

2. Update after reviewing the exact-commit plan. It should report no new schema,
   runtime, qualification, persistent-storage or infrastructure requirements.

   ```bash
   sudo /opt/emucat/tooling/bin/emucatctl update --expect "$APPROVED"
   sudo /opt/emucat/tooling/bin/emucatctl status --json
   ```

3. Check that the services are healthy and the running SHA is exactly `APPROVED`. Keep
   the printed operation ID and its checkpoint. Perform owner acceptance below.

Do not deploy B5e.2 to MOON as part of this handoff. No live deployment or merge to
`main` is included.

## Owner acceptance checklist

- [ ] At 1440 × 900 and 100% zoom, compare the closed and open Desktop Shell to D11-R1.
      Check flat resting entries, pressed/open state, visible keyboard focus and down/up
      popup directions; confirm Start, Stop, Insert and Save still read as raised actions.
- [ ] Move and overlap windows; compare active and inactive titles. Check all four
      corners, drag a side and a corner, then use Minimize, Maximize/Restore, Lower and
      Close from a system menu. Confirm reopening and click-to-focus still raise the tool.
- [ ] Open Media Browser, Machine Control, Display, Virtual Keyboard, Personal Floppy
      Library and Storage Manager. Check that the approved layouts and floppy artwork
      are unchanged at ordinary and resized window sizes.
- [ ] On an existing authorized ABI2 VM and ABI3 VM, use visible guest state (for
      example a partially typed command) to confirm keyboard capture/release, changing
      display size, fullscreen enter/exit, and opening or closing other tools do not
      reset the guest. Verify no extra display scrollbars. On the retained IBM AT
      Server fixture, complete the existing explicit save and cold-boot smoke.

## Recovery and rollback

If build or preflight fails before maintenance, leave the previous release running and
inspect the managed report before retrying. If status reports an incomplete operation,
use its exact operation ID and resume only if the report allows:

```bash
sudo /opt/emucat/tooling/bin/emucatctl status --json
sudo /opt/emucat/tooling/bin/emucatctl deployment-report "$OPERATION"
sudo /opt/emucat/tooling/bin/emucatctl update --expect "$APPROVED" --resume "$OPERATION"
```

If the completed release needs to be reverted, roll back the application to the retained
`PREVIOUS` SHA, then confirm health and that exact SHA. Use the actual installed revision,
not necessarily the documented development baseline.

```bash
sudo /opt/emucat/tooling/bin/emucatctl rollback-app --to "$PREVIOUS"
sudo /opt/emucat/tooling/bin/emucatctl status --json
```

Do not restore SQL or overlay any media for this schema-compatible rollback. If an
unrelated storage failure requires data recovery, preserve the operation checkpoint
and follow the [matched-checkpoint procedure](../../deployment.md#12-backups-and-recovery)
into clean targets; retain the separate Software Library originals and their backup.
