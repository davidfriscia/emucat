# C3c-R1 — Device coverage

Counts below are extracted source rows, not the number of approved combinations. `extraction.registryRows` records recognized, guarded and unresolved rows for each scanned registry; `extraction.unresolved` supplies source paths, lines and reasons for skipped shapes. Tests exercise every exposed core graphics/audio/network/SCSI/FDC ID as a declared choice; the selection of test board deliberately does not grant or deny the device.

| Registry / projection                         |      4.2.1 |         5.0 |         5.1 |         5.2 |         5.3 |         6.0 |     7.0-beta |
| --------------------------------------------- | ---------: | ----------: | ----------: | ----------: | ----------: | ----------: | -----------: |
| CPU families / selections / FPU tables        |   82/423/7 |    85/435/7 |    85/435/7 |    85/437/7 |    85/437/7 |    85/437/7 |     90/478/8 |
| Graphics                                      |        194 |         200 |         203 |         205 |         205 |         146 |          188 |
| Sound / NIC                                   |      55/32 |       69/32 |       71/32 |       74/32 |       78/32 |       88/32 |       128/63 |
| HDD / SCSI / floppy controllers               |    28/33/8 |    37/34/11 |    37/34/11 |    37/34/11 |    37/34/11 |    43/40/16 |     49/62/20 |
| HDD performance presets                       |          8 |         135 |         135 |         139 |         139 |         155 |          643 |
| Floppy / optical / MO / removable models      | 15/44/22/2 |  13/76/22/3 |  13/76/22/3 |  13/80/22/3 |  13/87/22/3 |  13/91/22/6 | 12/277/29/45 |
| Optical interfaces                            |          1 |           4 |           4 |           4 |           4 |           4 |           12 |
| Mouse / keyboard selector                     |       11/— |        14/6 |        14/6 |        14/6 |        14/6 |        14/6 |         12/7 |
| ISA memory / RTC / ROM                        |     20/5/— |      21/7/5 |      21/7/5 |      21/7/5 |      21/7/5 |      24/7/5 |       44/9/6 |
| Parallel / serial attachments                 |       10/— |        10/— |        10/— |        10/— |        10/— |        18/6 |         22/9 |
| Shared schema tables / options / BIOS entries | 185/478/24 | 253/659/116 | 274/691/156 | 302/728/217 | 308/733/242 | 389/925/382 | 614/1450/708 |
| Unresolved extraction findings                |         75 |         127 |         158 |         158 |         158 |         248 |          601 |

The `None` selectors are retained when declared by the registry. HDDs also have structured CFG geometry, buses, addresses and named performance presets. The beta commits stable removable type numbers separately from display order and adds USB flash media, more optical media variants, MCA memory, PC Card controllers and USB controller/hub/storage registries. USB topology and host access are not inferred. Runtime options interpreted include numeric defaults, binary/selection and hexadecimal fields, selected memory options, BIOS ID and firmware path candidates. Path/file/port-name options, conditional widgets, and some nonliteral defaults are not run or guessed.

## Graphics transition at 6.0

[6.0 `video_cards` and `video_cards_migrate`](https://github.com/86Box/86Box/blob/4fef696a4eead1d55a28d6ac0e5bd2864e5454da/src/video/vid_table.c#L40-L250) group former card IDs by chipset and bus. The lower card row count is not a count of lost hardware: 99 mappings in the 6.0 profile and 101 in the beta include extracted aliases and four explicit ET4000AX cases. For example, `px_trio64_pci` becomes `s3_trio64_pci` with a Phoenix variant. A CFG can specify the grouped ID and a different BIOS, such as Number Nine `n9_9fx_pci`; the device, BIOS variant and visible memory are separate fields. [The S3 schema](https://github.com/86Box/86Box/blob/4fef696a4eead1d55a28d6ac0e5bd2864e5454da/src/video/vid_s3.c#L12429-L12482) gives variants and memory choices. A BIOS-imposed VRAM limit does not rewrite the CFG's selection in the Inspector.

`device_video_config_migrate` and `load_video` perform procedural migration, including legacy section naming and ET4000AX BIOS conversion. R1 identifies the canonical family and recognized variant and reads model settings from the canonical or straightforward legacy section. It does not emulate every legacy-name formula or invent the selected ROM when source evidence is incomplete. See [6.0 `load_video`](https://github.com/86Box/86Box/blob/4fef696a4eead1d55a28d6ac0e5bd2864e5454da/src/config.c#L617-L738), [6.0 migration](https://github.com/86Box/86Box/blob/4fef696a4eead1d55a28d6ac0e5bd2864e5454da/src/device.c#L93-L153) and [beta fourth slot/alias](https://github.com/86Box/86Box/blob/182f9624249c983939ee475017e8f9e63716c5da/src/config.c#L1114-L1147).

The extractor handles literal C/C++ descriptors, named flag unions/exclusions, selected definition macros and simple firmware path macros. The most frequent unresolved patterns are nonliteral selection values/defaults and more complex or guarded option layouts. The registry can name a device even when some of its schema is unresolved. `mouse_genibus_device` has a guarded registry pointer but no extracted definition; unresolved macro-dependent descriptors and ROM predicates are visible in the ledger. Never infer actual binary availability or collapse a missing definition into `None`.
