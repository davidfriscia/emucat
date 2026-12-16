# B5f.4 — keyboard validation

## Evidence boundaries

Host events driven by Playwright are browser-synthesized, even when they go through the
real Workbench capture path. Virtual button clicks use the actual key deck. Bridge replies
verify the exact accepted scan payloads and release command. Real DOS applications and
controller reads are a separate assertion. No real Italian physical keyboard was used
on this workstation; the [owner checklist](owner-acceptance.md) is required for that lane.

| Lane                                           | Observation                                                                                                                                                                                                                                                                                                                                                  |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Exact VGA 4 MiB US84, COMPAQ DOS 5.00A FASTART | B5c.2, the B5f.3 prerelease and B5f.4 give identical four-direction navigation when given dedicated E0. Dedicated navigation works independently of Num Lock; unprefixed keypad does not navigate with Num Lock on. Two Up make sequences advance twice; release does not move focus. This direct comparison deliberately bypasses the old Workbench filter. |
| Real DOS DEBUG, US84 and US101                 | BIOS `INT 16h/AH=10h` returns `48E0`, `50E0`, `4BE0`, `4DE0` for the four dedicated cursor scans. The original hardware models remain unchanged.                                                                                                                                                                                                             |
| ISO102, guest controller                       | The bridge delivers `56` make and `D6` break at port `60h` only on ISO102; the published B5f.4 candidate preserves the measured model-specific behavior.                                                                                                                                                                                                     |
| ISO102, COMPAQ DOS `KEYB US` (103/CP437)       | `INT 16h/AH=10h` reports `AX=565C`, the guest's backslash with scan 56.                                                                                                                                                                                                                                                                                      |
| ISO102, COMPAQ DOS `KEYB IT` (141/CP437)       | The same `56/D6` does not yield a translated character via `INT 16h/AH=10h` in this layout. `1E` then yields `AX=1E61`, confirming the challenge was waiting for a translated key. This is a guest-layout limitation in the tested environment, not evidence that the controller dropped `56/D6`. No mapping override or alternate Italian ID was assumed.   |
| Published ABI 2                                | The fork's two published-artifact browser tests pass unchanged. The app keeps the existing ABI 2 mapper; no ISO positions are exposed.                                                                                                                                                                                                                       |
| Authenticated Workbench + real PC DOS 3.30     | US84 and ANSI101 passed on B5c.2; ANSI101 and ISO102 passed on B5f.4. The Chromium test exercises the visible key deck, synthesized Chrome input, focus release and raw command replies. It covers dedicated arrows with both Num Lock states; enhanced scans include E0 navigation, modifiers, keypad Enter/Divide, F11/F12 and ISO `IntlBackslash`.        |

On release, focus loss or a layout change, the Workbench clears front-end highlights
and asks the runtime to release held input. The deck still uses the existing virtual
one-shot modifier behavior. Browser-generated repeat makes are routed only while their
position is held. A virtual click sends a make and break, not a synthetic national
character. Full physical key rollover and locale-specific character expectations
remain owner acceptance tasks.

Early attempts used the closed window's taskbar entry, or issued a burst faster than
the bounded controller queue handled. The passing runs open the real Window menu and
pace Playwright key transitions. No runtime input limit was relaxed.
