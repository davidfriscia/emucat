# C3b — Cross-version delta

The common interpreter consumes ordered source data and applies only reviewed version rules. These deltas are not application compatibility or launch enforcement.

| Area              | 4.2.1 to 5.3                                                                                                                                                                                                                                                                                                                                                                        | Source evidence                                                                                           |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Syntax and lookup | First exact-case section/key remains. 5.3 integer getter recognizes whole `true`/`false`; double parsing can retry a comma replacement after initial failure, not after a partial success. C3b uses a deterministic C-locale decimal subset; platform-specific encodings, locale differences and overflow are outside it.                                                           | [4 `ini.c`][ini4], [5 `utils/ini.c`][ini5].                                                               |
| Machine/BIOS      | 2 to 21 explicit machine migrations. `deskpro386_05_1988` and `mr495` in 4 become `deskpro386` and `ami495` plus migrated BIOS values in 5. Suitably scoped Deskpro CPU override follows machine IDs in 4 and initializer in 5. Migration is logical; C3b never copies NVR files.                                                                                                   | [4 `load_machine`][cfg4], [5 `load_machine`][cfg5]; [4 machine table][board4], [5 machine table][board5]. |
| Board limits      | `p55t2p4` RAM max changes from 262144 to 524288 KiB, step from 8192 to 4096 KiB; the board CPU maximum bus changes from 83333333 to 75000000 Hz and max multiplier from 3 to 4. `mr495` migration leads to `OPTi 495SX` rather than the old `OPTi 495` label. Compare the release profile itself, not just machine ID.                                                              | [4 P55T2P4 row][asus4], [5 P55T2P4 row][asus5].                                                           |
| Video/input       | 5 adds DA2, drops 4's integrated XGA key suppression path, and provides a keyboard-type selector and board-derived defaults. Both preserve fixed onboard video and the `c&t_69000` alias.                                                                                                                                                                                           | [4 video/input loaders][video4], [5 video/input loaders][video5].                                         |
| Controllers       | 4 uses a single `hdc` and standalone `ide_ter`/`ide_qua`; 5 reads `hdc_1`–`hdc_4`, then migrates legacy selectors into empty slots and can migrate LBA Enhancer to an ISA ROM slot. XTIDE BIOS aliases have instance-specific sections in 5.                                                                                                                                        | [4 `load_storage_controllers`][storage4], [5][storage5], [5 ISA ROM migration][isa5].                     |
| Optical/floppy    | Generic optical ID changes (`86BOX_CD-ROM_1.00` → `86cd`); 5 maps `goldstar` to `goldstar_r560b`, can accept generated legacy IDs, and handles MKE drive models. The default ATAPI/SCSI position is `slotIndex + 2` in 4, `slotIndex & 3` in 5. The configured speed defaults to 8, not the descriptor's rated speed. 5 folds `525_2hd_ps2` and `35_2hd_ps2` into non-suffixed IDs. | [4 floppy/optical loader][optical4], [5 loader][optical5] and [`cdrom_get_from_name`][cd5].               |
| Removable/media   | 5 maps `zip_` selectors to shared removable model IDs and skips native `rdisk_` records if any legacy ZIP parameters are present. 5 supports the `wp://` mount prefix and more input forms; presence is preserved without opening files. Neither profile treats CD `host_drive` or history as a mount.                                                                              | [4 removable loader][rem4], [5 removable loader][rem5].                                                   |

Other distinctions are in the [coverage report](c3b-coverage-report.md). The profile doesn't infer that a similar ID denotes the same device across releases and does not resolve custom-build provenance. Unknown/ambiguous low-level quirks remain a C3c qualification concern rather than making 5.3 a fallback.

The [C3c qualification](c3c-native-qualification-report.md) confirmed that both Windows loaders
ignore a final unterminated line. In 5.3, unrecognized HDC IDs do not occupy migration slots, and
the migrated Deskpro BIOS string is not a schema ID; the expected selection falls back to the
May 1988 schema default while the writer preserves the migrated token.

[ini4]: https://github.com/86Box/86Box/blob/f6948478adddc31b768e9a1117402e7b56623166/src/ini.c#L315-L617
[ini5]: https://github.com/86Box/86Box/blob/69a7db1af627fd4b36ee08579429bfd08fdb8c1e/src/utils/ini.c#L722-L814
[cfg4]: https://github.com/86Box/86Box/blob/f6948478adddc31b768e9a1117402e7b56623166/src/config.c#L248-L412
[cfg5]: https://github.com/86Box/86Box/blob/69a7db1af627fd4b36ee08579429bfd08fdb8c1e/src/config.c#L305-L499
[board4]: https://github.com/86Box/86Box/blob/f6948478adddc31b768e9a1117402e7b56623166/src/machine/machine_table.c#L5111-L5149
[board5]: https://github.com/86Box/86Box/blob/69a7db1af627fd4b36ee08579429bfd08fdb8c1e/src/machine/machine_table.c#L6277-L6321
[asus4]: https://github.com/86Box/86Box/blob/f6948478adddc31b768e9a1117402e7b56623166/src/machine/machine_table.c#L11183-L11222
[asus5]: https://github.com/86Box/86Box/blob/69a7db1af627fd4b36ee08579429bfd08fdb8c1e/src/machine/machine_table.c#L14687-L14730
[video4]: https://github.com/86Box/86Box/blob/f6948478adddc31b768e9a1117402e7b56623166/src/config.c#L414-L555
[video5]: https://github.com/86Box/86Box/blob/69a7db1af627fd4b36ee08579429bfd08fdb8c1e/src/config.c#L501-L678
[storage4]: https://github.com/86Box/86Box/blob/f6948478adddc31b768e9a1117402e7b56623166/src/config.c#L772-L865
[storage5]: https://github.com/86Box/86Box/blob/69a7db1af627fd4b36ee08579429bfd08fdb8c1e/src/config.c#L1054-L1151
[isa5]: https://github.com/86Box/86Box/blob/69a7db1af627fd4b36ee08579429bfd08fdb8c1e/src/config.c#L2054-L2088
[optical4]: https://github.com/86Box/86Box/blob/f6948478adddc31b768e9a1117402e7b56623166/src/config.c#L1154-L1376
[optical5]: https://github.com/86Box/86Box/blob/69a7db1af627fd4b36ee08579429bfd08fdb8c1e/src/config.c#L1437-L1699
[cd5]: https://github.com/86Box/86Box/blob/69a7db1af627fd4b36ee08579429bfd08fdb8c1e/src/cdrom/cdrom.c#L1337-L1370
[rem4]: https://github.com/86Box/86Box/blob/f6948478adddc31b768e9a1117402e7b56623166/src/config.c#L1378-L1616
[rem5]: https://github.com/86Box/86Box/blob/69a7db1af627fd4b36ee08579429bfd08fdb8c1e/src/config.c#L1701-L2027
