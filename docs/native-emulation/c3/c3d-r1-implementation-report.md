# C3d-R1 — Hardware view and installed CLI check

The private Hardware view now presents the machine identity, CPU, clock and memory first,
then a compact device grid and a single Storage list. Expand any item to see its original
values and units. Machine settings, storage controllers, disabled devices and firmware
are folded by default. Groups that have no fields are omitted; unresolved and private
values still appear as supplied by the existing API. The selectors and Refresh work on
the same archived version as before. No API, Inspector, profile, acquisition, persistence,
migration, Agent, emulator package or browser runtime changed.

The installed `emucatctl check` accepts both the legacy regular executable and the
root-owned symlink produced by the versioned installer. The selected file must be a
regular, executable, root-owned file at `tooling/cli/<tree>/bin/emucatctl`; neither the
link nor any directory in the path can be replaced by an unprivileged user. The existing
`owned_with_mode` policy is unchanged for every other check.

## Verification

Run the web typecheck and unit suite, the archived Hardware Chromium regression, and
the disposable deployment integration suite:

```bash
pnpm --filter @emucat/web check
pnpm --filter @emucat/web test
pnpm --filter @emucat/web test:browser e2e/archived-hardware.browser.test.ts
pnpm test:deploy
```

Set `EMUCAT_BROWSER_SCREENSHOTS` to a private review directory to capture the synthetic
desktop and mobile fixtures. The deployment installation test checks the legacy file,
the real versioned selector, missing or external targets, incorrect ownership and writable
executable or parent permissions. It also checks that the unprivileged service path cannot
activate a changed CLI bundle. Run both Docker `verify` stages uncached on the exact candidate
as in the [handbook](../../emucat-project-handbook.md#deployment-verification-before-publication).

## Owner update and rollback

**This release cannot be installed entirely through the web UI.** The web deployment
service runs the installed CLI as the non-root deployment user. `managed_init` rejects
an approved target whose `deploy/bin` tree differs from the selected CLI bundle with
`tooling_update_required`. The fixed check changes that tree. Do not retry the web update
or change privileges to bypass the gate.

After the owner has promoted the exact approved SHA to the production branch, run once
from the existing sudo-capable MOON shell:

```bash
sudo /opt/emucat/tooling/bin/emucatctl check-update
sudo /opt/emucat/tooling/bin/emucatctl update --expect "$APPROVED"
sudo /opt/emucat/tooling/bin/emucatctl check
sudo /opt/emucat/tooling/bin/emucatctl status --json
```

Set `APPROVED` to the verified release SHA first. The root update path installs and
selects the exact CLI bundle before forwarding that same invocation to the deployment
user. An installation already using the C3d versioned launcher needs no separate
bootstrap, `install`, new configuration, Agent update or migration. Subsequent
releases with the same CLI bundle can again use the ordinary web path. After readiness,
open Hardware for a previously registered 86Box master, expand a device and a drive,
and verify snapshot selection and Refresh. No production recovery rehearsal is needed
for this unchanged schema. If rolling the application back, use
`sudo /opt/emucat/tooling/bin/emucatctl rollback-app --to "$PREVIOUS"` with the
retained, schema-compatible C3d release. This keeps the fixed host CLI selected.
See the [deployment guide](../../deployment.md#10-updating-from-the-command-line).
