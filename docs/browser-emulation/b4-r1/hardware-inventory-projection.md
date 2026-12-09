# Hardware inventory projection at the B3 historical source pin

The [per-root result set](inventory-results.json) was produced from PCjs
`7461b71afee6af4ff997d65602ef33b9d9ad28f4` using compiler `1.0.0` and the
[assessed CSV](../assessments/b4-r1/native-coverage.csv). All 109 assessed XML root paths exist at that pin.
The 15 browser JSON candidates and six tool fixtures are counted but excluded: those are different input
paths/factories, not the 130 B3 tuples. The later B4 runtime source has no changes to these PCx86 XML paths
relative to the historical pin; the pinned engine and source revisions remain separate provenance fields.

| Family              | XML roots | Fully projected |
| ------------------- | --------: | --------------: |
| AT&T 6300           |         2 |               2 |
| Columbia MPC 1600   |         2 |               2 |
| COMPAQ DeskPro 386  |        21 |              17 |
| COMPAQ LTE/286      |         3 |               3 |
| COMPAQ Portable     |         2 |               2 |
| IBM PCjr 4860       |         1 |               0 |
| IBM PC 5150         |        13 |              11 |
| IBM XT 5160         |        29 |              23 |
| IBM AT 5170         |        32 |              24 |
| Progressive Pro 386 |         2 |               2 |
| Zenith Z-150        |         2 |               2 |
| **Total**           |   **109** |          **88** |

All 109 roots parsed; 106 resolved their accepted references. Of those, 89 projected structurally and passed
semantic validation, and 17 partially projected with unsupported components. One semantically valid PCjr
projection remained unresolved because the exact BIOS source `/devices/pcx86/ibm/4860/rom/JRBIOS.json5` is absent.
Two XT EGA mono cases have an ambiguous case-only FDC override; one custom PC root references the unadmitted
and absent `/disks/pcx86/samples.xml`. None of the three reference failures yielded a definition.

The unsupported component cases split into four FPU, four Sound Blaster, seven external `testctl`
and two ATAPI declarations. Source present cases cover 20/24/32-bit buses, switch/fixed RAM and explicit
extended/sparse/high RAM, MDA/CGA/EGA/VGA/VDU, BIOS/BASIC/disk/video ROMs and aliases, XT/AT/COMPAQ disk
tables, FDC, and serial/parallel/mouse. Inclusion says the admitted construction subset is represented,
not that any build has the needed features or any asset is present and verified in EmuCat. Capability
availability, runtime initialization, guest execution and qualification were **not evaluated**.

Reproduce with the inventory command in the [compiler guide](offline-definition-compiler.md) and
`jq '{revision,compiler,counts,results:[.results[] | del(.excluded)]}'`. The per-root records retain status,
stage results, component types, diagnostic codes, and digest/closure count when applicable. Run the root
command for full exclusions and closure hashes.
