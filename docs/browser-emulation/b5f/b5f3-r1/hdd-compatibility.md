# DeskPro HDD compatibility matrix

The scope is the seven COMPAQ DeskPro 386 hardware configurations with a Type 5 B5c.2
qualification. Other catalog rows, including unqualified Enhanced ANSI/ISO candidates and stock debugger
variants that are not Creator-eligible with Type 5, are not counted as available hardware.
Each row is ABI 3. RAM is total physical RAM, including DeskPro remapped memory where present.

| Existing Type 5 tuple         |                                             RAM | Graphics | BIOS    | Keyboard | A / B KiB   | Before: Type 1 / 2 / 5                                  |
| ----------------------------- | ----------------------------------------------: | -------- | ------- | -------- | ----------- | ------------------------------------------------------- |
| `config-9079d37a7a78cdae6827` | 1 MiB (640 KiB conventional + 384 KiB remapped) | IBM CGA  | Rev F   | US84     | 1200 / 1200 | — / — / Validated                                       |
| `config-0a9c22d99c887f08c521` |                                           2 MiB | IBM EGA  | Rev E   | US84     | 1200 / 1200 | — / — / Validated                                       |
| `config-9a0ae2bc1b7e47cab38d` |                                           4 MiB | IBM EGA  | Rev F   | US84     | 1200 / 1200 | — / — / Validated                                       |
| `config-b2d8fe534dbf274e52ee` |                                           2 MiB | IBM VGA  | Rev J.4 | US84     | 1200 / 1200 | — / — / Validated                                       |
| `config-c76dc7fc3c82e2871e39` |                                           4 MiB | IBM VGA  | Rev J.4 | US84     | 1440 / 1440 | Validated separately / Validated separately / Validated |
| `config-a18f051e75edd98092ea` |                                           4 MiB | IBM VGA  | Rev J.4 | US84     | 1200 / 1440 | — / — / Validated                                       |
| `config-f20f5a8432e30152f462` |                                           4 MiB | IBM VGA  | Rev J.4 | US84     | 1440 / 1200 | — / — / Validated                                       |

Type 1 is `306 × 4 × 17 × 512` (10,653,696 bytes), Type 2 is `615 × 4 × 17 × 512`
(21,411,840 bytes), and Type 5 is `940 × 6 × 17 × 512` (49,090,560 bytes). The COMPAQ
controller uses its AT PIO interface with the COMPAQ type table. The Creator never adjusts
any geometry, rewrites an existing VM or promotes a qualification based on hardware similarity.

| Hardware topology       | After: Type 1 exact tuple     | After: Type 2 exact tuple     | Type 5    |
| ----------------------- | ----------------------------- | ----------------------------- | --------- |
| 1 MiB CGA (`cga/640kb`) | `config-149bbd47269d1055d500` | `config-edb8f7ed080c4943fb4a` | Unchanged |
| 2 MiB EGA               | `config-a21374bf634fe8489778` | `config-78f9232439dc5628bfc8` | Unchanged |
| 4 MiB EGA               | `config-9523d82bf46d384aede1` | `config-12b4678a704aee74bfad` | Unchanged |
| 2 MiB VGA               | `config-f5c5a3bdf9fa0e915c4d` | `config-050e3f5fae4dbf7e45b8` | Unchanged |
| 4 MiB VGA A1440/B1440   | `config-66a02aee71cc20b4904b` | `config-c392c8ad8e78fba787e2` | Unchanged |
| 4 MiB VGA A1200/B1440   | `config-bf6c5d4b2cc3202452e8` | `config-c1cf5cf8e4c292dd66e6` | Unchanged |
| 4 MiB VGA A1440/B1200   | `config-ff2a97b9e539f9fc3772` | `config-e9afad8028eecf5bd1ba` | Unchanged |

All twelve additions were independently compiled, admitted by B5c.2 and reconciled
to distinct revision-2 memberships. The homogeneous 4 MiB VGA row uses the existing
B5f.3 revision-2 qualifications. Every new sibling passed its own real DOS L3 campaign
and is included in the twelve-entry private review. All Type 1/2 choices will be Validated
after owner publication of that review. Until then the new siblings remain unavailable.
