# C3c-R1 — Upstream release coverage

The pins below were checked against the [86Box release API](https://api.github.com/repos/86Box/86Box/releases) and the corresponding Git tags and local source checkouts. The CLI requires the exact profile name; `7.0-beta` is not aliased to `7.0` or `7.0.0`.

| Profile    | Official tag | Source commit                              | GitHub release status        | Official Windows x64 build | Verification                                |
| ---------- | ------------ | ------------------------------------------ | ---------------------------- | -------------------------- | ------------------------------------------- |
| `4.2.1`    | `v4.2.1`     | `f6948478adddc31b768e9a1117402e7b56623166` | Stable                       | `b6130`                    | R1 source plus historical C3c Settings/Save |
| `5.0`      | `v5.0`       | `0b66fccf0ca8b7d80182557f770834f94a85792f` | Stable                       | `b7600`                    | Source                                      |
| `5.1`      | `v5.1`       | `ee1c77f56b1aa0db53b659ed41fd5d61f0fc3ac6` | Stable                       | `b7777`                    | Source                                      |
| `5.2`      | `v5.2`       | `3b43627f38f8a5a5d9faa5a2640820d9be8b4663` | Stable                       | `b8000`                    | Source                                      |
| `5.3`      | `v5.3`       | `69a7db1af627fd4b36ee08579429bfd08fdb8c1e` | Stable                       | `b8200`                    | R1 source plus historical C3c Settings/Save |
| `6.0`      | `v6.0`       | `4fef696a4eead1d55a28d6ac0e5bd2864e5454da` | Stable                       | `b9001`                    | Source                                      |
| `7.0-beta` | `v7.0-beta`  | `182f9624249c983939ee475017e8f9e63716c5da` | Prerelease, “86Box 7.0 Beta” | `b12316`                   | Source                                      |

No emulator executable or ROM set was run for R1. [C3c's evidence](c3c-native-qualification-report.md) is scoped to the named binaries and fixture runs and is not needed for R1 catalog coverage.

The canonical SHA-256 digests under `apps/api/src/box86-hardware/profiles/` are:

| File            | SHA-256                                                            |
| --------------- | ------------------------------------------------------------------ |
| `4.2.1.json`    | `aa7e0e4b85e52cf33f6e6ebd98b08f2d4066ac267003c77db4cf042de9a170e5` |
| `5.0.json`      | `46142ec70099a177ab12eb2c3d2484b0e55e855e440b7663c2ff7e62953c1fcc` |
| `5.1.json`      | `9cab353cd86cd650b19e91a7c3f79074e7b5dfcc30c3c2dea3d32d60852979c1` |
| `5.2.json`      | `053e49a776b245abe50ba7b2f5f1112b92c7dba70c3f0924920ff4ac2e98d8c6` |
| `5.3.json`      | `5ebe059fb7edde6220221d1da1c98612cb7e04857fc088bb08ea05a61c04a3bb` |
| `6.0.json`      | `696d394e2ada5a8baa4f9b74cf9b220deb135c84adf28ce93873ee9ae3a3d6f9` |
| `7.0-beta.json` | `1c8631df9e9110fc8809a3aad5453e97d85e9fc7f4918b2dd85863a3ac434ff4` |

- **4.2.1 → 5.0:** `src/ini.c` moves to `src/utils/ini.c`; the integer reader adds whole-value `true`/`false`. `load_input_devices` introduces a keyboard selector, `load_storage_controllers` reads numbered controllers, and `load_other_removable_devices` recognizes `rdisk_` entries and the earlier ZIP form. Floppy PS/2 aliases and optical default addressing change. [5.0 config source](https://github.com/86Box/86Box/blob/0b66fccf0ca8b7d80182557f770834f94a85792f/src/config.c).
- **5.1:** the separate `machine_migrations` table adds grouped machine/BIOS aliases; the registry shrinks despite new devices. This is source representation, not a lower supported percentage. [5.1 `load_machine`](https://github.com/86Box/86Box/blob/ee1c77f56b1aa0db53b659ed41fd5d61f0fc3ac6/src/config.c#L303-L365).
- **5.2 and 5.3:** the same relevant key layout does not imply interchangeable metadata: independently pinned device, firmware, CPU selection and board tables have different rows. In 5.2 `cdrom_drive_types` contains 80 models versus 87 in 5.3; sound grows from 74 to 78. [5.2 optical table](https://github.com/86Box/86Box/blob/3b43627f38f8a5a5d9faa5a2640820d9be8b4663/src/include/86box/cdrom.h), [5.3 optical table](https://github.com/86Box/86Box/blob/69a7db1af627fd4b36ee08579429bfd08fdb8c1e/src/include/86box/cdrom.h).
- **6.0:** grouped GPU identifiers/BIOS variants, explicit graphics alias table and CHAR registry-backed parallel/serial attachments. See [graphics transition](c3c-r1-device-coverage.md#graphics-transition-at-60). The layout still has two graphics slots.
- **7.0-beta:** four graphics slots and per-instance sections; new beta BIOS alias table; 8 floppies and `MEDIA_MAX_DRIVES = 88` for optical, MO and removable. Multi-digit IDE address components, LPT drives, stable mapped removable IDs, separate optical speed fields, and USB flash references are decoded without opening media. Its INI reader checks the wide-read result rather than checking EOF before processing a final partial line; older profile behavior does not apply. [Beta config source](https://github.com/86Box/86Box/blob/182f9624249c983939ee475017e8f9e63716c5da/src/config.c), [beta INI](https://github.com/86Box/86Box/blob/182f9624249c983939ee475017e8f9e63716c5da/src/utils/ini.c#L452-L488), [beta removable numbering](https://github.com/86Box/86Box/blob/182f9624249c983939ee475017e8f9e63716c5da/src/include/86box/rdisk.h#L574-L638), [beta optical table](https://github.com/86Box/86Box/blob/182f9624249c983939ee475017e8f9e63716c5da/src/cdrom/cdrom_table.c).

## Package identity boundary

The existing [package contracts](../../../packages/contracts/src/emulator-package.ts) permit a textual `7.0-beta`, and an exact package identifier includes the executable digest. The [Windows Agent's version extractor](../../../agent/src/emulator_package.rs), however, retains only the first three fixed product-version fields. Upstream's [beta PE resource](https://github.com/86Box/86Box/blob/182f9624249c983939ee475017e8f9e63716c5da/src/qt/86Box-qt.rc#L74-L80) uses numeric major/minor/patch/build; the prerelease suffix is not recoverable from those first three fields. The variant label is free-form, and a digest distinguishes bytes but cannot by itself tell the inspector which source produced them. Thus an existing `7.0.0` package cannot automatically be mapped to the beta from its numeric version alone; carry the explicitly associated release label, or remain declared-only. No mandatory executable fingerprint check or package-model change was made.

## Earlier versions

The official inventory also includes 4.2 (`70c6e39c02c2858389e0eaf5632246f134c78b80`, `b6000`), 4.1.1 (`b5634`), 4.1 (`b5555`), 4.0.1 (`b5111`), 4.0 (`42ea22e569a24b8b81ed8c7ce951e39f2f610190`, `b5000`) and 3.11 (`ab086750ec64a1e214d3cf2e603e13ea92fce6f9`, `b4311`), through the earlier 3.x generation. Source spot checks: 4.2 already has the family/tuple and numbered disk record shapes, so adding it has relatively low adapter cost but still needs an independent pin, profile and coverage checks. The 4.0 and 3.11 readers also migrate historical `cpu_manufacturer` and numeric `cpu` indexes; expect extra mapping, lookup-order and fixture work for those formats, with increasing cost further back. None of these older versions is enabled by R1.
