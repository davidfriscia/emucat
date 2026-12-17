# B5f.4-R1 — Hardware-specific Virtual Keyboard

## Baseline and architecture

EmuCat started at `9e591154d02d97edaf53403c102cfd2dce78cc4d`, identical to `origin/develop`.
The local PCjs `master` was clean at `543da2f04cdbb48fbf718045b20ada4f22128557`, one commit behind
the requested immutable `pcx86-emucat-abi3-b5f4` release source `66bf9c592e9384d2c14482b197c2a63bd6c1d482`.
The intervening fork commit adds DeskPro fixed-HDD geometry siblings, not input changes. No fork
checkout, runtime, or release-pin modification was necessary. The downloaded archive matched
`dccc9c4951f77e75f5b9985a1cf634d6a008216431f3b243a01e1e73e51a7ab4`; GitHub verified the release attestation.

The attached D5-R1.4 ZIP had SHA-256 `8a903e93d3cea95535fc02de3f63e0d43751a9bda545a4f1fca690b8afeee101`.
All 58 manifested files matched. The five layout JSONs, the two ISO102
legend dictionaries, the schema, and the fonts and their notices are preserved under
`apps/web/src/workbench/keyboard-data`. The prototype, its external controls, its event fixtures,
and third-party guest media are not shipped.

- `keyboard-layout.ts` resolves the immutable ABI 3 definition or the exact legacy launch
  profile. ABI 3 already verifies the effective keyboard against that definition at initialization;
  a mismatch faults the session and leaves the configured geometry non-interactive. Legacy AT
  binds to US101 (ANSI101), not US84; legacy PC/XT binds to US83. Unknown hardware has no substitute.
  The pinned ABI 3 runtime implements ISO102 using its native enhanced keyboard device plus an
  ISO-specific Set-1 admission gate; the separately verified effective binding still identifies ISO102.
- `Keyboard.tsx` renders one clipped HTML button and SVG cap per physical position. The clip polygon
  defines the click target; the inset bevel uses the same outline. Sizes preserve pitch, proportions and
  positions. When necessary, the window temporarily fits a smaller complete profile, then restores
  the preference. The existing Workbench owns z-order, dragging, window lifecycle, and viewport.
- `WorkbenchMenu.tsx` reuses the Motif menu for Modifiers and View, including bounded keyboard
  submenus. Other windows keep their existing controls and default menu behavior.
- `keyboard-layout.ts` keeps global size/modifier/reflection and VM-scoped position/legend in
  browser preferences. `en-US` is the ISO102 default; selecting a legend changes labels and
  accessibility text, not the control, adapter identifier, scan code, or guest national layout.
- The Workbench session still owns runtime input and failure recovery. Chords use ordered makes and
  reverse releases for their own keys; latch mode changes release virtual keys without releasing
  unrelated physical ones. A runtime refusal clears local state, releases scoped guest input,
  and blocks new input until recovery succeeds. Lifecycle teardown and capture loss keep the
  existing release path. Window changes do not initialize, reset, pause, or replace a runtime.

This follows ADRs 0067–0069 and 0070–0071; there is no new architectural decision, hardware
configuration, API, database migration, deploy tooling, Windows Agent or native-archive change.

## Desktop and runtime boundaries

| Model   | Physical caps / lamps | Adapter behavior                                                                                                                                                                                                                      |
| ------- | --------------------: | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| US83    |                83 / 0 | Existing Set-1 positions. Virtual keypad navigation uses unprefixed scans. No dedicated cursor cluster; the historical combined `*`/PrtSc cap uses the keypad position.                                                               |
| US84    |                84 / 3 | Same separation of keypad and host cursor input. Sys Req has no admitted `0x54` scan in the published bridge and is disabled. Local scan acceptance does not resolve the owner's continuing physical-arrow failure on old or new VMs. |
| ANSI101 |               101 / 3 | Existing enhanced extended input, including dedicated arrows, is distinct from the keypad. No ISO extra key and no legend submenu.                                                                                                    |
| ISO102  |               102 / 3 | Stepped Enter has a single hit target. The adjacent `IntlHash` is routed to the existing `Backslash` position (`2B/AB`); `IntlBackslash` uses the existing ISO-only `56/D6` adapter path. Neither legend changes either binding.      |
| US62    |                62 / 0 | Visual only, including Fn. No input, reflection, chord, substitute model, new hardware variant, or qualification.                                                                                                                     |

ABI 2 does not provide ISO102. The legacy ABI 1 AT profile remains ANSI101; enhanced Ctrl+Break
is gated off on ABI 1. ABI 2 and 3 admit the distinct enhanced Break sequence, rather than a
plain Pause or Machine Control Reset. XT/AT Ctrl+Break uses the physical Ctrl+Scroll Lock pair.
Ctrl+Alt+Del targets keypad Del on US83/US84 and dedicated Delete on enhanced models; it is
a guest chord and may reboot a guest that recognizes it.

The pinned engine's `leds` originates from BIOS keyboard status flags, not independently
verified keyboard LED output. All three physical lamps on lamp-equipped models therefore
stay neutral grey with `Locks unknown`; no host LED, lock-key click, or stale state is substituted.
The owner's COMPAQ DOS 5.00A evidence remains separate: `KEYB US` translated the extra ISO
position; `KEYB IT` 141/CP437 produced no character despite controller reception. There is no
input translation workaround.

## Visual reference and verification

The static package and the live Workbench serve different purposes. D5-R1.4's desktop controls
and simulated capability and lamp sources exist only in the prototype. The product keeps the
shared title bar and system button, engine-neutral status wording, inherited menu focus styling,
and SVG/browser rasterization. No pixel-identical comparison to the Pillow reference is claimed.
The keyboard geometry and hit regions are normative, not a rescaled PNG.

Chromium screenshots from the actual Workbench, in Ready state (no prototype controls):

| US83                                      | US84                                      | ANSI101                                      |
| ----------------------------------------- | ----------------------------------------- | -------------------------------------------- |
| [Standard](screenshots/US83-Standard.png) | [Standard](screenshots/US84-Standard.png) | [Standard](screenshots/ANSI101-Standard.png) |

| ISO102 US English                                 | ISO102 Italian                                    | US62                                      |
| ------------------------------------------------- | ------------------------------------------------- | ----------------------------------------- |
| [Standard](screenshots/ISO102-en-US-Standard.png) | [Standard](screenshots/ISO102-it-IT-Standard.png) | [Standard](screenshots/US62-Standard.png) |

All 18 live browser captures matched the approved template dimensions. Against the 2× templates
downsampled to CSS-pixel size with Lanczos, the mean absolute RGB error inside the deck was
5.97–9.11 on a 0–255 scale; US84 Standard was 7.00. Differences include font rasterization,
SVG bevel antialiasing and the physical lamp/window presentation. The Chromium suite also
measured containment on the actual desk at 1440×900, 1280×720 and 1920×1080.

| Verification lane       | Scope and command                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Design package          | Manifest 58/58; Draft 2020-12 schema validation of five layouts and both dictionaries; 18,981 polygon pairs with no overlaps; 204 display-only legend records with complete bundled glyph coverage. The supplied `node tests/logic-harness.cjs` passed 82/82.                                                                                                                                                                                                                                                                                                                   |
| Standalone Chromium     | Chromium 141 ran the supplied browser checks six times: 83 pass, zero failures or skips at each of 1440×900, 1280×720, and 1920×1080 with the fixture controls shown and hidden. Additional pointer hit tests, four-edge drag and menus, minimize/close/reopen, native reload, VM A/B isolation, and preferred-size restoration passed. These checks cover the checklist's design simulation, not physical hardware or a new owner sign-off.                                                                                                                                    |
| Workbench Chromium      | `pnpm --filter @emucat/web test:browser e2e/workbench-media-browser.browser.test.ts --maxWorkers=1` exercises the application renderer, 18 variants, exact stepped ISO hit targets, VM-scoped preferences across reload, fallback, and four other Workbench/Media Browser regression cases.                                                                                                                                                                                                                                                                                     |
| Unit and lifecycle      | `pnpm --filter @emucat/web exec vitest run test/workbench-keyboard.test.tsx test/workbench-focus.test.tsx test/workbench-media-session.test.tsx --maxWorkers=1 --testTimeout=30000` covers resolver/gating, stable legends, modifier modes, and cleanup on blur, Pause, Stop and close.                                                                                                                                                                                                                                                                                         |
| ABI 2 reference         | `pnpm --filter @emucat/api test:e2e e2e/browser-workbench.e2e.test.ts -t 'keeps the pinned ABI 2' --maxWorkers=1` uses the exact pinned release and synthetic AT BIOS. ANSI101 is selected with no ISO position; display and keyboard window changes retain the same runtime iframe. This is ABI 2 compatibility, not a DOS keyboard qualification.                                                                                                                                                                                                                             |
| Exact ABI 3 and DOS     | `pnpm --filter @emucat/api test:e2e e2e/browser-construction.e2e.test.ts -t 'real DOS' --maxWorkers=1` with `EMUCAT_B5_REAL_DOS_WORKBENCH=1`, `EMUCAT_B5F4_KEYBOARD_E2E=1`, and the B5f.4 archive and private fixture prerequisites. Set `EMUCAT_B5_DOS_WEB_ROOT` to a production Web build to avoid replacing the frontend during live guest checks. Set `EMUCAT_B5F4_R1_FLOPPY_ONLY=1` for the focused keyboard lane, which boots PC-DOS 3.30 from a write-protected floppy and skips unrelated HDD installation and storage. Test media stayed local to disposable fixtures. |
| Build and static checks | `pnpm --filter @emucat/web build`, `pnpm --filter @emucat/web check`, `pnpm --filter @emucat/api check`, and focused ESLint/Prettier on changed sources. The runtime manifest was independently verified with `deploy/bin/browser-runtime.mjs` and the tracked pin.                                                                                                                                                                                                                                                                                                             |

Real-DOS bridge acknowledgment is not physical keyboard acceptance or proof of arbitrary
national-layout character output. The tests do not deliberately reboot a running DOS install with
Ctrl+Alt+Del; the exact physical targets and chord ownership are covered in the Workbench unit tests.
No ABI 1 guest run, complete repository test run, or live owner environment was required for the
visual rollout. The COMPAQ DOS 5.00A language observations above were not requalified.

**Final results:** 38 Workbench unit tests and all six Workbench Chromium tests passed. Web and
API TypeScript, focused ESLint/Prettier, and the production Web build passed. Both ABI 2 lanes
passed: the pinned synthetic continuity case above, and the seeded legacy AT PC-DOS guest
installed and cold-booted from Local using `pnpm --filter @emucat/api test:e2e
e2e/browser-workbench.e2e.test.ts -t 'saves and cold-boots the real IBM AT PC-DOS guest from Local'
--maxWorkers=1` with `EMUCAT_B4_LOCAL_DOS_E2E=1` and `EMUCAT_B5A_ABI2_AT_ONLY=1`.

All four focused ABI 3 PC-DOS runs passed against the fixed production build:
`xt` (US83), `deskpro-vga-4` (US84), `b5f3-keyboard-us101` (ANSI101), and
`b5f3-keyboard-iso102` (ISO102). The fixture creates real immutable VM records through
the authenticated Creator. Each run checked the live DOM and runtime continuity through
resize, close and reopen, separate keypad make/break with Num Lock toggled, Ctrl+C and
Ctrl+Break, and Pause/Resume release of a latched Shift. Enhanced cases additionally
checked their dedicated positions; ISO102 checked `56/D6` and `2B/AB`.

The longer production-build DOS install and cold-boot lane also passed on US83, US84, and
ISO102. ANSI101 reached the cold-boot marker and completed the keyboard assertions, then the
unrelated Windows browser storage resource sampler exited nonzero while sampling Chromium
processes. That optional storage measurement is not a pass and was not changed. Earlier
dev-server retries were not used as final evidence.

## MARS owner update and rollback

Prerequisite: MARS already runs the accepted B5f.4 release, its ABI 3 pin and the verified
qualification receipt. This app-only follow-on has the same tracked descriptor. If B5f.4 and
its receipt are not installed, stop and follow the [B5f.4 runbook](../b5f4/mars-runbook.md);
do not bypass or repeat a qualification from this follow-on. No import, credentials, config
edits, migration, `emucatctl install`, Agent update, or media transfer is normally needed.

On the workstation, `git fetch origin develop` and compare `git rev-parse origin/develop`
to the exact reviewed SHA in the delivery handoff. If making a local checkout, use
`git switch develop` and `git pull --ff-only origin develop`. Do not deploy a moving branch name.

On MARS only, finish active Workbench saves and close guest sessions. Record the current commit
and runtime pins with `sudo /opt/emucat/tooling/bin/emucatctl status --json`. Use the exact
published SHA in place of `REVIEWED_SHA`:

```bash
test "$(hostname -s | tr '[:lower:]' '[:upper:]')" = MARS || exit 1
sudo /opt/emucat/tooling/bin/emucatctl update --expect REVIEWED_SHA
sudo /opt/emucat/tooling/bin/emucatctl status --json
```

Verify the expected app SHA, healthy services and unchanged runtime pins. In the Workbench,
check an existing VM and create a disposable VM using an already approved configuration.
Open, resize, minimize, close and reopen the deck with a guest running; verify guest progress
continues. Verify momentary, sticky, and locked cleanup on blur, Pause and Stop. Check US84
physical arrows and keypad directions separately with Num Lock on and off, and record the
guest effect separately from the received scan bytes. On existing and new ISO102 VMs,
switch legends while Stopped and Running, then verify independent persistence across reloads
and the extra position under the guest's own keyboard settings. Repeat a basic session with
an existing ABI 2 VM. Do not treat successful visual checks as hardware qualification.

If interrupted, inspect status and resume only the recorded operation and same reviewed SHA
with `update --expect REVIEWED_SHA --resume OPERATION`. To roll back a completed app-only cutover,
verify the previous SHA is retained and use `sudo /opt/emucat/tooling/bin/emucatctl rollback-app
--to PREVIOUS_SHA`. Recheck health and runtime identity. Do not restore or mutate the database
for this UI rollback. Additive browser view preferences are ignored by the previous UI.
This milestone performs no deployment, MARS acceptance, `main` merge, or work on MOON/VPS.
