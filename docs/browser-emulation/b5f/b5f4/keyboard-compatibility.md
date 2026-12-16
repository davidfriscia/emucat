# B5f.4 — keyboard compatibility

The Web Workbench captures browser `KeyboardEvent.code`, not the localized `key` character.
Physical position, virtual keycap design, emulated keyboard and DOS national mapping are
separate. The emulator's keyboard/controller and guest choose which character, if any, a
scan produces; no host-side national character translator is installed.

| Model/lane   | Dedicated arrows                                         | Keypad                               | Other extended navigation/right modifiers             | F11/F12          | ISO extra key                            |
| ------------ | -------------------------------------------------------- | ------------------------------------ | ----------------------------------------------------- | ---------------- | ---------------------------------------- |
| ABI 2        | Existing adapter and bridge behavior                     | Unchanged                            | Existing bridge limits                                | Unchanged        | Not exposed                              |
| ABI 3 US83   | Not exposed by Workbench                                 | Original Set-1                       | Not exposed                                           | Not exposed      | Not exposed                              |
| ABI 3 US84   | Four dedicated host/virtual arrows via distinct E0 scans | Original Set-1; guest Num Lock rules | Not exposed                                           | Not exposed      | Not exposed                              |
| ABI 3 US101  | E0 host and virtual                                      | Original Set-1                       | E0 navigation, right Ctrl/Alt and keypad Enter/Divide | `57/D7`, `58/D8` | Not exposed                              |
| ABI 3 ISO102 | E0 host and virtual                                      | Original Set-1                       | Same as US101                                         | `57/D7`, `58/D8` | `IntlBackslash`, `56/D6`, only on ISO102 |

Up, Down, Left and Right use `E0 48/C8`, `E0 50/D0`, `E0 4B/CB` and `E0 4D/CD`.
Their keypad counterparts lack the `E0` prefix. Num Lock does not change what EmuCat
sends for the dedicated keys. The shipped ABI 3 B5c.2 bridge already admits these four
sequences and tracks the corresponding breaks independent of the US84 declaration;
EmuCat had short-circuited both host input and the virtual key action before they reached it.
Stock PCjs v2's DOM fallback maps the arrow labels to keypad codes; that is not an appropriate
alias in Workbench, where both positions are independently available. The guest result,
not equivalence to stock DOM bytes, is the reference.

The Workbench retains the D5 ANSI and stepped ISO decks, with a short left Shift, an
independent ISO extra cap, and the existing modifier and size controls. Caps rejected by
the active model are disabled. Recognized host keys are reflected in the visible deck;
autorepeat continues only for an already held key and release on blur clears the deck and
flushes the controller. No changes to stored keyboard models, national preferences, geometry,
native Agent or the ABI 2 artifact.
