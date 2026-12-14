# B5e.3 — Final Workbench visual polish

**Baseline:** `develop` at `2a7dce888287808a882e39f42b3f037416b968a4` (B5e.2). The
owner accepted the B5e.2 direction on MARS. This revision addresses only the taskbar
and system-button spacing seen in the owner's deployed screenshot; no Motif source
analysis or wider visual redesign was performed.

## Assessment and changes

The old bottom **Tools** popup reused the same tool buttons as the top **Window**
menu. **Window** also held **Restore Default Geometry** where supported. No command
needed migration. `Workbench.tsx` removes the duplicate launcher and its upward popup
variant; the existing window buttons, open/minimized filtering, pressed state and
activation handler are unchanged. Session status and actions stay in the footer.

`WorkbenchIcon.tsx` is the former Media Browser icon component shared with the
taskbar. It adds five filled 16 × 16 SVGs and reuses the folder, 3.5-inch floppy and
media set for the other three tools. All eight labels remain accessible and the SVGs
are decorative. The Media Browser's artwork, size selection and layout are unchanged.
`workbench.css` wraps complete taskbar buttons when necessary while keeping a 30 px
single row. It aligns the shared system control to the visible window frame and title
bevels without changing either the frame, the 20 px title height or the centered
caption. [D11-R1](../workbench-design/d11-r1-classic-motif.md#b5e3-taskbar-and-window-menu)
records the incremental convention, its precedence and the full icon inventory.

No runtime, ABI, API contract, schema, archive, Windows Agent, deployment architecture,
release pin, feature flag or tooling change. ADRs 0067–0069 and 0071 remain unchanged;
the application-only rollout follows ADR 0074.

## Visual evidence

These captures record the original B5e.3 delivery. The
[current D11-R1 convention](../workbench-design/d11-r1-classic-motif.md#shared-conventions)
keeps the upper highlight continuous and leaves two pixels between each horizontal
highlight and the system button. The outer frame stays intact.

Captured the built Workbench in Chrome 158.0.8127.88, 100% zoom, device scale 1, using
the same synthetic fixture and tool/focus sequence on the baseline and candidate.
The primary viewport was 1440 × 900 CSS px; the narrow check used 600 × 690.

| Scene                             | Before                                                   | After                                                   |
| --------------------------------- | -------------------------------------------------------- | ------------------------------------------------------- |
| Window menu, all available tools  | [PNG](b5e3-visuals/before/01-window-menu.png)            | [PNG](b5e3-visuals/after/01-window-menu.png)            |
| Full desktop, overlapping windows | [PNG](b5e3-visuals/before/02-desktop.png)                | [PNG](b5e3-visuals/after/02-desktop.png)                |
| Taskbar with eight windows        | [PNG](b5e3-visuals/before/03-taskbar.png)                | [PNG](b5e3-visuals/after/03-taskbar.png)                |
| Active Media Browser title        | [PNG](b5e3-visuals/before/04-active-media-title.png)     | [PNG](b5e3-visuals/after/04-active-media-title.png)     |
| Inactive Display title            | [PNG](b5e3-visuals/before/05-inactive-display-title.png) | [PNG](b5e3-visuals/after/05-inactive-display-title.png) |
| Inactive Machine Control title    | [PNG](b5e3-visuals/before/06-inactive-control-title.png) | [PNG](b5e3-visuals/after/06-inactive-control-title.png) |
| Wrapped 600 px taskbar            | [PNG](b5e3-visuals/before/07-narrow-taskbar.png)         | [PNG](b5e3-visuals/after/07-narrow-taskbar.png)         |

PNG pixel sampling of all three title pairs measured **2/1/0 → 1/1/1** exposed
title-surface pixels (left/top/bottom), excluding the top one-pixel highlight and
bottom two-pixel groove. The after button occupies columns 1–21 and rows 2–16 of the
title crop (zero-based). Pixels outside the left 25 px column are identical before
and after. The Chromium scenario also checks the offsets in all eight window types,
as well as the 30 px single-row taskbar height, narrow wrapping and keyboard focus restoration.

## Cloud verification

Use the [B5e.2 setup](b5e2-completion-report.md#cloud-verification) for the pinned archives,
disposable MariaDB 10.11.14, localhost TLS and existing synthetic inventory. Node 22.22.3
and pnpm 12.10.1 ran the commands below.
No Windows workstation, MARS, MOON or private media was accessed.

| Lane                        | Command and result                                                                                                                                                                                                                                                                                                                                                                                                |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Chromium Workbench          | `pnpm --filter @emucat/web exec vitest run --config e2e/vitest.config.ts e2e/workbench-media-browser.browser.test.ts e2e/browser-local-media.browser.test.ts` — 11 passed.                                                                                                                                                                                                                                        |
| Pinned runtime regression   | `pnpm --filter @emucat/api test:e2e e2e/browser-workbench.e2e.test.ts e2e/browser-construction.e2e.test.ts e2e/browser-runtime-origin.e2e.test.ts --maxWorkers=1 --testTimeout=240000` with the B5e.2 synthetic settings — five passed, one historical DOS case skipped. Keyboard activation switches between Machine Control and Display while both real runtime iframes keep their node, URL and running state. |
| Application lint            | `pnpm exec eslint apps/web apps/api packages/contracts`; scoped `pnpm exec prettier --check` and `git diff --check` — passed.                                                                                                                                                                                                                                                                                     |
| Production web verification | `docker build --progress=plain --no-cache-filter build,verify --file deploy/docker/web.Dockerfile --target verify .` — TypeScript and Vite passed; 736 web tests passed.                                                                                                                                                                                                                                          |
| Production API verification | `docker build --progress=plain --no-cache-filter build,verify --file deploy/docker/api.Dockerfile --target verify .` — contracts/API TypeScript and compilation passed; 477 contracts and 254 API tests passed.                                                                                                                                                                                                   |

To reproduce the after captures, set `EMUCAT_BROWSER_PATH=/usr/bin/google-chrome` and
`EMUCAT_WORKBENCH_POLISH_SCREENSHOTS` to an absolute output directory and run the
Chromium command above. The same browser sequence, without the after-specific
assertions, captured the unmodified B5e.2 application first.

**Limits.** Real guest DOS and private Server cold-boot scenarios were not run in
the cloud. The pinned-runtime lanes exercise synthetic guests, not production hardware
qualification. The desktop and title crops are from the built application with a
synthetic catalog; the supplied MARS screenshot is not redistributed. Other OS/browser
combinations and physical display scaling are owner acceptance checks.

## Owner acceptance on MARS

- [ ] At 1440 × 900 / 100%, open **Window** with the keyboard. Confirm all available
      tools appear once and the taskbar has no **Tools** launcher.
- [ ] Open several tools, minimize one with the system menu, and restore it from
      the taskbar with the keyboard. Check pressed state, readable icon/label pairs
      and full labels on a narrow viewport. Close one and confirm its button disappears.
- [ ] Compare the left, top and bottom gaps of system controls on active and inactive
      Display, Machine Control and Media Browser. Confirm the bevel, focus indicator,
      menu actions and centered titles remain intact.
- [ ] With an authorized running VM on each ABI, switch focus through the taskbar
      and back to the guest. Retain guest state and confirm captured input still works.

## Owner-only deployment and recovery

Prerequisites: a healthy managed B5d/B5e or newer MARS install on `develop`, schema
`0034_browser_software_filesystem`, current managed CLI, existing runtime pins, and no
pending maintenance. Finish active sessions and explicitly save needed guest data.
If the installation predates B5d/B5e, first follow the [filesystem rollout](rollout.md).
No CLI install, configuration edit, migration, package transfer or infrastructure flag
is needed for B5e.3.

1. On MARS, run `sudo /opt/emucat/tooling/bin/emucatctl status --json` and retain the
   currently running full SHA for rollback.
2. Merge only the approved B5e.3 pull request. The review head SHA is **not** the
   post-merge `develop` SHA. After merge, on an authenticated GitHub `gh` client, run
   this to print the complete `emucatctl` command with the actual SHA. It refuses to
   print a command if the PR has not merged or its merge result is not the channel tip:

   ```bash
   (
     set -eu
     repo=davidfriscia/emucat
     merged=$(gh api "repos/$repo/pulls?state=closed&base=develop&head=davidfriscia:copilot/b5e3-workbench-polish" \
       --jq '.[] | select(.merged_at != null) | .merge_commit_sha')
     develop=$(gh api "repos/$repo/branches/develop" --jq .commit.sha)
     if [ -z "$merged" ] || [ "$merged" != "$develop" ]; then
       printf '%s\n' 'B5e.3 is not the merged develop tip; do not deploy this command.' >&2
       exit 1
     fi
     printf 'sudo /opt/emucat/tooling/bin/emucatctl update --expect %s\n' "$merged"
   )
   ```

3. Execute only the printed command on MARS. Confirm the exact application-only plan.
   Then run `sudo /opt/emucat/tooling/bin/emucatctl status --json` to confirm health
   and the exact running SHA. Retain the operation ID and checkpoint.

If preflight or build fails, leave the prior release running and inspect
`sudo /opt/emucat/tooling/bin/emucatctl deployment-report "$OPERATION"` with the ID
from `status`. If maintenance is incomplete and the report permits resuming, use
the same exact-SHA update command with `--resume "$OPERATION"`. Do not bypass the
recorded operation.

If an activated B5e.3 release needs rollback, set `PREVIOUS` to the healthy recorded
SHA and use the schema-compatible application rollback:

```bash
sudo /opt/emucat/tooling/bin/emucatctl rollback-app --to "$PREVIOUS"
sudo /opt/emucat/tooling/bin/emucatctl status --json
```

Do not restore SQL or overwrite media for this application-only rollback. For an
unrelated data loss, use the [matched-checkpoint procedure](../../deployment.md#12-backups-and-recovery)
into clean targets and retain a separate backup of Software Library originals.
No live deployment or merge to `main` is part of this delivery.
