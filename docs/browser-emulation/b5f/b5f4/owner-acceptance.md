# B5f.4 — owner keyboard acceptance

Use a scratch guest and, for the existing US84 assertion, a VM already bound before this
release. Do not recreate it or change its hardware. Test an existing ABI 2 guest separately.
Leave any active runtime pin and existing reviewed disk masters intact until the runbook
explicitly authorizes activation.

1. Open the guest display and confirm **Keyboard captured**. In a DOS editor or FASTART
   move through known positions using Up, Down, Left and Right. Repeat with Num Lock off
   and on. Check keypad 8/2/4/6 independently with both Num Lock states; it must not
   behave identically to dedicated arrows with Num Lock on. Repeat with the virtual deck.
2. Hold and release an arrow, then hold it while pressing Shift+Esc or moving focus
   elsewhere. The guest stops repeating; the cap clears; refocus and verify normal
   input. Repeat with Ctrl or Shift held and release it outside the guest. Check a
   second key to ensure no modifier remains stuck. Check Pause/Resume and a cold Start.
3. Test US101 and ISO102 only when the exact definitions and runtime have been approved.
   Confirm F1–F12, Home/End, Insert/Delete, Page Up/Down, right Alt/Ctrl and keypad
   Enter/Divide. On ISO102 choose the ISO virtual deck; inspect Enter, left Shift and
   the extra key before running any guest commands.
4. Use a real Italian ISO keyboard. At `KEYB US` and then `KEYB IT` (using the support
   files from the installed DOS distribution), press and release the key **between
   left Shift and Z**, then try Shift and right Alt with it. Compare the physical key
   with its virtual counterpart in the same guest mode. Optionally use a guest scan
   observer to confirm `56/D6`; compare the resulting character separately and record
   the exact `KEYB` version, loaded layout and output. If the controller sees the key
   and the DOS layout does not emit a character, record the distinction rather than
   mapping it to ANSI Backslash.

Record whether each event was physical, virtual or synthesized. Only real hardware
can satisfy the physical ISO check. Do not publish guest screenshots or media unless
separately permitted.
