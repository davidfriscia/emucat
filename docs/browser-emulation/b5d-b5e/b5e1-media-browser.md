# B5e.1 — Workbench Media Browser and iconography pilot

Baseline: clean local and remote `develop` at `5b2f8d61cca3cb26c652e07636e1ea1d5279ac39`.

## Design and scope

B5e.1 follows [D11 and its implementation addendum](../workbench-design/README.md).
The owner-approved D7-R1 attachment is the layout and iconography reference, not a source
of artwork or a replacement for the existing Classic Motif shell. The browser still uses
the existing title bar, left system menu, focus/stacking, movement, resize and maximize
handlers. It starts at 900 × 560 CSS px where space permits, clamps to the desktop, and
reuses the existing per-VM window bounds preference. There is no new application menu.

- Collections uses a hierarchy-only tree. Single-path levels can be implicit; the full
  valid Collection → Release → Distribution → Media Set path is in the breadcrumb and
  Inspector. Clicking a media set selects it without mounting. The grid preserves its
  ordered ordinals, using the existing bounded set lookup so a page boundary does not
  truncate an unfiltered set. Search still uses the existing paginated API. Image List is
  the alternate sortable cross-catalog view, with the existing **Open Collection** action.
- Click a row to select; use Up/Down/Home/End within the grid. The divider defaults to
  30/70, supports pointer and Left/Right/Home/End, and disappears when the panes stack in a
  narrow window. The Inspector can be collapsed independently of the tree and grid. The
  full filename wraps in the Inspector even when its grid label is clipped.
- Drive columns represent actual bays. Values come from the same existing bay check as
  Insert: ABI2 uses its supported capacity matrix; ABI3 also checks exact CHS for the
  selected machine slot. Double-click and drag-to-bay use the existing disk exchange and
  replacement confirmation. Browsing, selecting and filtering never mount a disk or
  recreate the emulator. Clone retains its existing independent eligibility and workflow.

## Reusable icon inventory

All artwork is original inline SVG authored for EmuCat, now shared in `WorkbenchIcon.tsx`. It has no
external dependencies, extracted mockup pixels, embedded font, or third-party assets. The
16 × 16 grid is shared by controls and rows; the Inspector enlarges the same source to 64 × 64.
Use compact strokes, solid fills and the existing Motif bevel/shadow palette. Icons are
decorative when paired with text; compatibility cells expose a readable label and tooltip
in addition to their shape. The pilot does not establish a separate shell palette.

| Asset keys                  | Usage                                                                 |
| --------------------------- | --------------------------------------------------------------------- |
| `folder`, `set`             | Collection branches, selectable hierarchy leaves and breadcrumb       |
| `floppy-525`, `floppy-35`   | Standard PC floppy artwork in the Media List and Inspector            |
| `floppy`, `optical`, `file` | Generic floppy, optical and neutral file artwork                      |
| `insert`, `copy`, `filter`  | Action bar and secondary filtering controls                           |
| `yes`, `no`                 | Compatible and unavailable/incompatible indicators; never color alone |

The owner approved the B5e.1 layout on MARS and approved this visual convention for the final
iconography refinement. Match both the exact byte count and a standard PC RAW CHS shape already
described by the catalog, including capacities the current VM cannot mount.

| RAW capacity (KiB)                                | Artwork                                                           |
| ------------------------------------------------- | ----------------------------------------------------------------- |
| 160, 180, 320, 360, 1200                          | `floppy-525`: black sleeve, center hole and vertical head opening |
| 720, 1440, 1680, 2880                             | `floppy-35`: rigid shell, metal shutter and paper label           |
| Unknown, ambiguous, nonstandard or encoded floppy | `floppy`: generic artwork                                         |

This is a display convention, not a physical identification. A nonstandard or missing CHS
description is not promoted to a size-specific icon by a matching byte count. Mount eligibility,
availability, detection, metadata and runtime support are untouched. Other Workbench windows
keep their existing iconography.

## Verification and captures

| Lane                                                                                                                                                          | Result                                                                                                                                                                  |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm --filter @emucat/web check`; `pnpm --filter @emucat/api check`; `pnpm exec eslint` on touched TypeScript                                                | Passed on Windows. The API change is test code only.                                                                                                                    |
| `docker build --progress=plain --no-cache-filter verify --file deploy/docker/web.Dockerfile --target verify .`                                                | **726 passed** across 40 files. TypeScript and the full Linux test step ran; the verify layer was not reused.                                                           |
| `pnpm --filter @emucat/web exec vitest run --config e2e/vitest.config.ts e2e/workbench-media-browser.browser.test.ts e2e/browser-local-media.browser.test.ts` | **8 passed** on Windows Chromium. Layout, window/pane resize, keyboard selection, long filenames, drive gating, insertion, cloning and personal copy byte preservation. |

Targeted Windows `pnpm --filter @emucat/web test test/workbench-media-browser.test.tsx
test/workbench-media-session.test.tsx test/workbench-focus.test.tsx --maxWorkers=2` passed
**12 tests**. The browser pilot verifies the original replacement confirmation by cancelling
a double-click replacement and checking the mounted disk remains unchanged.

The pinned-runtime suites ran on Windows Chromium against disposable MariaDB 10.11.14 using
the retained authorized fixtures:

- `pnpm --filter @emucat/api test:e2e e2e/browser-workbench.e2e.test.ts --maxWorkers=1
--testTimeout=600000`: **1 passed** with the ABI2 IBM AT fixture and Server persistence
  enabled. The bound floppy showed Drive A compatibility, the Media Browser opened without
  replacing the live runtime frame, and the guest cold-booted from Server.
- `pnpm --filter @emucat/api test:e2e e2e/browser-construction.e2e.test.ts --maxWorkers=1
--testTimeout=600000`: **2 passed** with the ABI3 DeskPro fixture. The guest booted from the
  filesystem-discovered media, exercised 720 KiB disks and the personal Local/Server/Both path,
  and retained its live frame across search and Inspector changes. The test read the HDD
  marker after cold boot. The first browser run reached a legitimate overlapping-window
  state; the passing run raised Media Bay using the existing taskbar before reopening the
  browser, without forcing a click through the foreground window.

These checks do not replace owner acceptance or qualify every hardware profile.
The prior B5d/B5e filesystem and recovery behavior remains unchanged; no additional production
schema or storage restore was needed for this UI-only delta.

Five screenshots are attached to the delivery, not tracked in Git. They are captures of the
implemented Workbench in Chromium at 1440 × 900: Inspector open, Inspector closed, multiple
Media Sets, a medium incompatible with the selected drive, and the full Workbench. The catalog
uses synthetic COMPAQ entries and generated floppy bytes. Set `EMUCAT_MEDIA_BROWSER_SCREENSHOTS`
to an output directory and run the Chromium Media Browser test above to reproduce the captures.

### Final floppy artwork refinement

The Windows unit suite passed all 16 Media Browser tests (`pnpm --filter @emucat/web test
test/workbench-media-browser.test.tsx --maxWorkers=2`), including the nine standard capacities
and generic fallbacks. `pnpm --filter @emucat/web check`, scoped ESLint and both Chromium Media
Browser tests passed. The same uncached Docker `verify` command above ran all **736 web tests**.
The two new captures (`floppy-360-kib.png` and `floppy-720-kib.png`) show both icon sizes in the
implemented UI. The 720 KiB sample is deliberately unavailable in the synthetic catalog: the
icon describes the existing catalog shape without enabling Insert.

## Owner acceptance and deployment

Use the full `develop` SHA from the handoff. This release adds no schema migration, API
contract, storage change, runtime pin, Windows Agent update, infrastructure setting or CLI
bundle change. On a healthy B5d/B5e MARS installation, finish active guest work and use:

```bash
sudo /opt/emucat/tooling/bin/emucatctl status
sudo /opt/emucat/tooling/bin/emucatctl update --expect "$APPROVED"
```

Confirm the ordinary application plan. No infrastructure or persistent-storage flag, separate
package transfer, tooling installation, or configuration edit is needed for this delta.
If the installed revision still predates B5d/B5e, use the [filesystem rollout
prerequisites](rollout.md); the tool reports the full delta from the installed baseline.

1. Open a compatible VM and choose **Media Bay → Browse Media** at 1440 × 900. Check the
   Motif title bar, tree, breadcrumb, table, inspector and bottom action bar.
2. Select a collection with one path and another with multiple sets. Search for a long
   filename, filter by the selected drive, navigate with the keyboard and resize the pane
   and window. The Inspector shows the full path and name without inferring physical size.
3. Check both eligible and incompatible bay columns, insert a compatible original, use
   Next/Previous, and create a writable copy. Confirm the original remains write-protected.
   With the guest already running, reopen the browser, search and collapse the Inspector;
   the runtime and guest state should remain unchanged.

This update is schema-compatible with the previous B5d/B5e release. If rollback is needed,
use `sudo /opt/emucat/tooling/bin/emucatctl rollback-app --to "$PREVIOUS"` with the full
previous installed SHA. Use the ordinary matched-checkpoint procedure only for an unrelated
data recovery need; do not restore SQL or copy media for an application-only rollback.
No live deployment or acceptance is part of development verification.

For the artwork-only update, use the same commands from the installed B5e.1 baseline. Verify
that a 360 KiB PC floppy and a 720 KiB PC floppy are distinguishable in the list and Inspector
and that drive indicators remain unchanged. The application-only rollback target, if it was
the installed version, is `303247db40ee8530be44d85ce7343aa1b4cef59e`.
