# Dedicated arrow keys: root cause and boundaries

The observed EmuCat DeskPro VGA 4 MiB definition declares US84. With a focused Workbench
display, `KeyboardEvent.code` identifies physical positions independently of `key`, which may
change with host layout or Num Lock. A dedicated Up/Down generates Set-1 `E0 48`/`E0 50` with
the corresponding `E0 C8`/`E0 D0` breaks. Keypad 8/2 uses `48`/`50`, with no prefix.
`constructionScanBytes` deliberately filters extended sequences for US83 and US84. Both host and
virtual dedicated keys reach that gate; the host handler does not capture unsupported codes and
the ABI 3 adapter does not transmit them. Keypad scans pass. This reproduces the reported split
without relying on a timeout, lost event, guest OS layout or bridge translation defect.

A separate replay with the exact original COMPAQ MS-DOS 5.00A Disk 1 reached FASTART on
published B5c.2/US84 and on the ISO102 candidate, both with VGA 4 MiB, Rev J.4 and CMOS
`44h/50h`. Direct `E0 50/E0 D0` advanced from Continue to Exit in FASTART on both, isolating
the Workbench filter from the bridge and firmware. This deliberate bypass is not a physical
host keyboard or end-to-end Workbench input test.
Both enhanced arrow pairs moved focus between Continue and Exit on FASTART's **Introduction**
screen. With Num Lock off the equivalent keypad positions did too; with Num Lock on only the
dedicated keys moved focus. The compared screens were identical across the two runs.

The public COMPAQ 5.00A page is not the same machine: EGA 2 MiB, Rev E, 1,200/1,200 and
US84, using a distinct stock browser input path rather than EmuCat's explicit Set-1 port.
The owner observed working dedicated arrows there. That does not establish that the website sent
enhanced E0 sequences to its US84 controller, nor that its behavior is an appropriate scan
contract for EmuCat. See the [page/source comparison](../compaq-msdos-500a-case-study.md).
The rechecked upstream PCx86 2.32 site's JS was 539,576 bytes, SHA-256
`f7330b659b69d9b18804d461363fcfc04d9ac019f03fea55a2babffe9f2f0843`,
matching Pages commit `f991de07e9dd21d8b9dbca5e19581ff6cec73994`. This is not the digest
observed during the previous B5f comparison.

Use an explicitly enhanced construction instead of silently mapping dedicated keys onto the
keypad or modifying US84 bindings. EmuCat distinguishes right Ctrl/Alt, keypad Enter/Divide, all
dedicated navigation keys, and their break sequences on enhanced models. Num Lock is sent to the
guest by its own scan; the mapper does not turn a keypad key into a dedicated navigation key.
When input is released, the runtime's existing `releaseAll` behavior remains the boundary.
ISO differs in addition from the published ABI 3 scan validator, which rejected `56/D6`.
In the authentic DOS 5.00A DEBUG guest with `KEYB UK`, `INT 16h/AH=10h` did not return a
character for `56/D6`; the control key did. Raw scan delivery is not proof of guest translation.
