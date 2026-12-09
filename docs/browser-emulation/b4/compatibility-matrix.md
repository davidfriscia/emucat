# Browser hardware compatibility

This matrix describes exact bridge 2 representations. It is not approval for every
configuration in a family or proof that a given installation has the required runtime and ROMs.
The separate [ABI 3 synthetic coverage](../b4-r1/b42/coverage.json) does not add entries to this
matrix or establish operational eligibility.

| Configuration ID              | Fixed hardware                                                                           | Supported storage                                                                      | Qualification represented by B4 baseline                                                              |
| ----------------------------- | ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `config-9fbbe8a61850c1a18cd8` | IBM PC 5150, 8088 at 4.77 MHz, 256 KiB, CGA, Rev 1 BIOS, BASIC 1.00                      | Two 360 KiB bays; no hard disk                                                         | Experimental                                                                                          |
| `config-82fd7b5061557fcf79ef` | IBM XT 5160, 8088 at 4.77 MHz, 640 KiB, CGA, Rev 1 BIOS, BASIC 1.10 and Xebec ROM        | Two 360 KiB bays; empty or XT type 3, `306 × 4 × 17 × 512`                             | Experimental                                                                                          |
| `config-f8611ecfdd546471bc08` | IBM AT 5170, 80286 at 8 MHz, 640 KiB conventional plus 384 KiB extended, CGA, Rev 3 BIOS | Two 1,200 KiB bays (360 and 1,200 KiB media); empty or AT type 2, `615 × 4 × 17 × 512` | Validated historical B2 tuple; bridge 2 evidence is separate                                          |
| `config-b2d8fe534dbf274e52ee` | COMPAQ DeskPro 386, 80386 at 16 MHz, 2 MiB mapped RAM, VGA                               | Candidate COMPAQ type 5, `940 × 6 × 17 × 512`                                          | Not enabled: the bridge has no approved COMPAQ memory, BIOS alias, VGA ROM hook or type-table mapping |

Other PC/XT/AT combinations and other inventoried families are not admitted by family name.
PCx86 source component support does not imply bridge support. View actual availability in
the Creator, and retain guest evidence separately in the
[qualification register](../qualification/outstanding-qualification-register.md).
