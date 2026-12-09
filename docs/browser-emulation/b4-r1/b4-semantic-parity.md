# B4 static semantic parity

The [comparison vector](../../../packages/contracts/fixtures/pcx86-construction/b4-parity.json) records
the exact three B4 selectors, historical revision-2 memberships and expected hardware, and is checked
against the native definitions and EmuCat's `curatedMachine`. Engine realization was inspected at
`davidfriscia/pcjs@3f4b8fb08c8552256623b9ab93916beda1fa375c` (`tools/emucat-runtime/runtime.mjs`,
`engine-hooks.js`). Inputs are metadata, not ROM payloads.

| Case                     | Matched static hardware                                                                                                                                                                                    | Intentional or observed differences                                                                                                                                                        |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| PC 5150, CGA 256 KiB     | 8088 at 4,772,727 Hz/20 bits, 5150 `01001001`/`10011000`, switch-allocated RAM at zero, BIOS Rev 1 `FE000/2000`, BASIC 1.00 `F6000/8000`, US83, dual 360 KiB FDC, no HDC.                                  | Native has COM1 and parallel adapter 2; B4 omits both.                                                                                                                                     |
| XT 5160, CGA 640 KiB     | 8088 at 4,772,727 Hz/20 bits, 5160 `01001001`, fixed `0/A0000`, BIOS/BASIC plus Xebec `C8000/2000`, US83, dual 360 KiB FDC, primary XT DMA table type 3 (`306/4/17/512`, 10,653,696 bytes).                | Native has COM1, keygrid and a sample disk; B4 omits those and only supplies the exact blank template when selected.                                                                       |
| AT 5170 Rev 3, CGA 1 MiB | 286 at 8 MHz/24 bits, 5170 color monitor, ranges `0/A0000` and `100000/60000`, BIOS `F0000/10000` aliased at `FF0000`, dual 1,200 KiB FDC, primary AT PIO table type 2 (`615/4/17/512`, 21,411,840 bytes). | Native is **US84**, with COM1/mouse and demo floppy automount. B4 is **US101**, omits COM1/mouse/automount and admits selected 360/1,200 KiB media. B2 reference/install remains separate. |

All three use a 1280×800 CGA canvas, with 16 KiB card memory and the IBM character ROM routed at
`[1800,0000]` (hex). Native uses the embedded XSL default speaker enablement; B4 passes `sound:false`.
For XT/AT, a B4 empty slot preserves the controller and option ROM where applicable, but supplies no
hard-disk bytes. Native site disk and guest state behavior is intentionally not carried across.

These are **static** comparisons, not proof of byte availability in a private library, iframe startup,
guest execution, or capture. Neither L2 nor L3 was attempted. For preserved B4 runtime evidence, see
the historical [B4 completion report](../b4-completion-report.md) and
[qualification register](../qualification/outstanding-qualification-register.md).
