# C3b — Extraction and resolution coverage

Counts are measurements of the canonical source profiles, not measurements of compiled stock executables. `conditionalEntries` counts extraction observations (including a registry pointer and its guarded declaration separately when applicable), not unique devices. All 381/449 lexical machine IDs from C3a are represented; nested constraints and descriptor options are subject to recorded exceptions.

| Knowledge                                      |                        4.2.1 |              5.3 |
| ---------------------------------------------- | ---------------------------: | ---------------: |
| Machine IDs / machine migrations               |                      381 / 2 |         449 / 21 |
| CPU families / selections / FPU tables         |                 82 / 423 / 7 |     85 / 437 / 7 |
| Graphics / sound / NIC                         |                194 / 55 / 32 |    205 / 78 / 32 |
| HDD / SCSI / FDC / optical interfaces          |              28 / 33 / 8 / 1 | 37 / 34 / 11 / 4 |
| Floppy / optical / MO / removable models       |             15 / 44 / 22 / 2 | 13 / 87 / 22 / 3 |
| Mouse / keyboard type / parallel attachment    | 11 / not a CFG selector / 10 |      14 / 6 / 10 |
| ISA memory / RTC / ISA ROM                     |  20 / 5 / not a CFG selector |       21 / 7 / 5 |
| Onboard descriptors / shared device schemas    |                     62 / 185 |        160 / 308 |
| Conditional observations / extraction findings |                     54 / 119 |         32 / 289 |

The full `extraction.unresolved` arrays are the auditable ledger. In 4.2.1 the main findings are 45 nonliteral/unsupported selections, 34 conditional/unsupported device options, 20 BIOS alternatives or filenames and 17 nonliteral defaults. In 5.3 the corresponding counts are 117, 32, 104 and 34. Examples include missing `mouse_genibus_device`, conditional Amstrad/XT-related keyboard pointers in 4.2.1, and alternatives or dependent BIOS schemas using forms that the literal extractor cannot establish. Device registry counts include guarded entries (e.g. 5.3 CompatiCard IV `#if 0`); the resolver must not claim they are present in an executable. Extracted schemas may include nonhardware configuration metadata in the internal profile; the output only exposes relevant non-host numerical settings and selected BIOS information.

## Resolution matrix

**D** = safe declared values, **S** = statically resolved within the tested subset, **P** = partial/source-inferred, **—** = not claimed. Raw text is a transient input, not a result or persistence format.

| Category                                    | 4.2.1   | 5.3     | Boundary / qualification examples                                                                                                                                                                                                  |
| ------------------------------------------- | ------- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| System/chipset/buses                        | D, S, P | D, S, P | Machine ID, source label, family, x86 architecture, bus flags, some wired parts. IBM PC, fixed PC1512 video, Deskpro and MCA. Unrecognized machines do not become asserted IBM PCs.                                                |
| CPU/FPU/RAM                                 | D, S    | D, S    | Ordered exact, ceiling and fallback tuple, package/board constraints, selected FPU, nominal clocks and loader RAM, not guest-visible mappings. 8088, 286, 386SX/DX, 486 and Pentium.                                               |
| Graphics/audio                              | D, S, P | D, S, P | Primary/secondary and add-ons, fixed internal video, schema VRAM on declared memory choices and Sound Blaster descriptor/defaults. No comprehensive configuration callbacks or active hardware graph.                              |
| Storage controllers/addressing              | D, S, P | D, S, P | IDE, MFM, SCSI address and configured controller slot; selected integrated PIIX3 candidate. Legacy extra IDE on 4 and slot migration on 5. No runtime controller routing/slot availability.                                        |
| Drives and mounts                           | D, S    | D, S, P | CHS and nominal bytes, FDD types, CD model/speed, ZIP/MO and 5 `rdisk`. Validate mount intent, not file path, geometry from image, handle, guest filesystem or OS. Proprietary/host-backed CD is limited.                          |
| NIC, mouse, keyboard, ports and ISA choices | D, S, P | D, S, P | Guest device choices, serial/parallel enable, board KBC evidence, 5 keyboard protocol/defaults and ISA ROM legacy compatibility. 4 has no equivalent keyboard CFG selector. No host routing, PnP allocation or effective port map. |
| Board/option ROMs                           | D, P    | D, S, P | Reviewed board firmware, extracted candidate BIOS sets, explicit/defaulted/migrated selectors where known. No package membership, ROM presence or executed firmware claim.                                                         |
| Unknown profile                             | D only  | D only  | Same allowlisted presence/shape without applying version semantics.                                                                                                                                                                |
| Runtime-observed hardware                   | —       | —       | C3c executable evidence will be separate.                                                                                                                                                                                          |

Unsupported or malformed input can produce local unknowns without invalidating unrelated facts. Conditional/source evidence remains distinct from executable parity. See the [synthetic qualification matrix and commands](c3b-qualification-report.md).
