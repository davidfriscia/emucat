# COMPAQ hard-disk type inventory

All capacities use the COMPAQ `deskpro386` table and the PCjs AT controller in PIO mode, not the
IBM AT or XT geometry table. The derived XML refers to the original PCjs unformatted type fragments.

| Type | Cylinders | Heads | SPT | Bytes/sector | Exact bytes |        MB |          MiB | Expected CMOS `12h` with selected primary only |
| ---: | --------: | ----: | --: | -----------: | ----------: | --------: | -----------: | ---------------------------------------------- |
|    1 |       306 |     4 |  17 |          512 |  10,653,696 | 10.653696 |  10.16015625 | `10h`                                          |
|    2 |       615 |     4 |  17 |          512 |  21,411,840 | 21.411840 | 20.419921875 | `20h`                                          |
|    5 |       940 |     6 |  17 |          512 |  49,090,560 | 49.090560 |  46.81640625 | `50h`                                          |

The B5c.2 profile structurally admits these three exact primary geometries. The immutable
construction constrains the controller, type and CHS; an eligible storage template must match
that constraint. Adding a different type as a second template on the existing type-5 definition
would fail resolution. The second slot remains empty and not selectable. No existing HDD is
resized or copied across bindings.

The 49,090,560-byte local/server cap is an upper bound, not a replacement for the selected disk's
exact size. Blank disks, capture, and persistence continue to use selected CHS and digest.
Rev J.4 guest setup, partitioning and cold boot are separate from compiler, CMOS and bridge
admission; consult the [qualification evidence](qualification-report.md).
