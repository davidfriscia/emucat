# Floppy topology inventory

| Variant     | Bay | Physical drive | Native SPT | CMOS `10h` | Supported RAW KiB on B5c.2 |
| ----------- | --- | -------------- | ---------: | ---------- | -------------------------- |
| A1200/B1440 | A   | 5.25-inch HD   |         15 | `24h`      | 360, 720, 1,200            |
| A1200/B1440 | B   | 3.5-inch HD    |         18 | `24h`      | 360, 720, 1,200, 1,440     |
| A1440/B1200 | A   | 3.5-inch HD    |         18 | `42h`      | 360, 720, 1,200, 1,440     |
| A1440/B1200 | B   | 5.25-inch HD   |         15 | `42h`      | 360, 720, 1,200            |

The `chipset.floppies` XML array feeds the exact per-bay construction projection and the runtime
constructor. PCjs initializes each bay independently; native probes observed 15/18 and 18/15 SPT
and both packed CMOS values. The physical geometry is 80 cylinders, two heads, 512 bytes/sector
with the SPT shown above. The existing bridge allows the listed exact media CHS by **emulated**
bay, not by comparing byte sizes or asserting mechanical interchangeability. In particular,
720 KiB admission on a 1,200 KiB emulated drive is the existing B5c.2 rule, not a new exception.
No existing table is relaxed.

The Software Library listing/GET share the same geometry matcher. ABI 2 takes the curated
per-bay 360/1,200 domain, not the ABI 3 table. The authenticated ABI 3 profile continues to supply
the Workbench, Media Browser, Media Bay and personal floppy admission. Binary GET with no
target bay requires at least one matching bay; inserting into a bay still requires that exact bay.
No geometry, BPB or original image is changed. The [updated matrix](../hardware-floppy-capability-matrix.csv)
marks the new rows separately from the historical census.
