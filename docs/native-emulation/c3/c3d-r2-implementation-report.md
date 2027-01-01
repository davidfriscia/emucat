# C3d-R2 — Hardware view final polish

The private Hardware view keeps its machine overview and archive controls. Expansion,
Storage, and Additional configuration use one responsive, fixed-height card design.
The entire card is a button. It opens the existing EmuCat dialog frame, with an opaque
theme surface, a scrollable parameter region and focus restored to the invoking card.
Changing archive or interpretation discards the displayed detail. No card expands inline.

Storage is ordered by floppy, disk, optical and other removable devices, then by slot.
Disabled entries remain separate. Summaries prefer the drive capacity or model, annotate
audio onboard RAM and disk performance presets, and consolidate equivalent video memory
labels. Original field names, values, units and resolution annotations remain in the
details. The known 3Dfx Voodoo add-on is labelled “3D accelerator”; unidentified add-ons
are not reclassified. No changes were made to the Inspector, API, persisted data,
schema, Agent, emulator packages, browser runtime, or deployment tooling.

## Verification and owner rollout

- `pnpm --filter @emucat/web check`
- `pnpm --filter @emucat/web test`
- `pnpm --filter @emucat/web test:browser e2e/archived-hardware.browser.test.ts`
- Scoped ESLint and Prettier; both Docker `verify` targets uncached on the exact candidate
  per the [handbook](../../emucat-project-handbook.md#deployment-verification-before-publication).

The Chromium test covers card geometry at multiple viewport widths, modal surface and
keyboard behavior, stable background layout, and access to every original fixture field.
Use `EMUCAT_BROWSER_SCREENSHOTS` to capture desktop, mobile and modal evidence from the
synthetic 86Box fixtures.

The delta from C3d-R1 does not change `deploy/bin`, migration files, or deployment settings;
the existing managed web update remains applicable without a CLI refresh. After the approved
commit is on `main`, the owner can select it under **Admin → Application Updates** on MOON.
After readiness, open Hardware on an existing master and snapshot and verify each card group,
dialog dismissal and Refresh. No VM needs to be started for this check.

If needed, the owner can roll back to the retained C3d-R1 release with
`sudo /opt/emucat/tooling/bin/emucatctl rollback-app --to 0dc33ee6d34f1b95d797290c5c6ccf7d9d105f01`.
No schema rollback or database restore is needed for this frontend-only delta.
