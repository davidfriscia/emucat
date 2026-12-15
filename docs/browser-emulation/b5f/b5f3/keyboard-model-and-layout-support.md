# Keyboard models and layouts

| Emulated model  | Dedicated enhanced keys               | ISO physical `IntlBackslash`   | Virtual deck                                         |
| --------------- | ------------------------------------- | ------------------------------ | ---------------------------------------------------- |
| IBM PC/XT US83  | No E0 navigation in the ABI 3 mapping | No                             | Existing ANSI presentation, model limits still apply |
| IBM AT US84     | No E0 navigation in the ABI 3 mapping | No                             | Existing ANSI presentation, keypad available         |
| Enhanced US101  | Set-1 enhanced make and break         | No                             | ANSI 101                                             |
| Enhanced ISO102 | Set-1 enhanced make and break         | Set-1 `56`/`D6`, not `2B`/`AB` | ANSI 101 or ISO 102                                  |

ISO102 is an explicit 32-bit construction capability. The fork uses the existing enhanced
keyboard/8042 path, with a model-specific admission for `56/D6`; ABI 2 and older ABI 3 profiles
do not gain that admission. The browser maps `IntlBackslash` only for ISO102, irrespective of
whether the user clicks the ANSI or ISO deck. The ISO deck is an optional presentation preference:
an L-shaped Enter, shorter left Shift and a separate key between left Shift and Z. It does not
reconfigure hardware or select a guest language. The guest's own US or Italian keyboard
configuration decides what character is produced. No host keyboard feature detection or national
layout registry is introduced.

The existing ANSI geometry, keycap styling, sizes, latched modifier behavior, lock indicators
and window identity are retained. The separate global layout preference defaults to ANSI and
is only offered on an ISO102 VM. Changing it releases held input; temporarily opening other
hardware does not overwrite the stored preference.
