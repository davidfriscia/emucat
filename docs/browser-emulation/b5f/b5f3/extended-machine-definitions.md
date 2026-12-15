# Extended machine definitions

All six XML roots are in `davidfriscia/pcjs` at
[`0f6b1c1d97b6f6d805928bcfa200ee670ac284f4`](https://github.com/davidfriscia/pcjs/commit/0f6b1c1d97b6f6d805928bcfa200ee670ac284f4),
under `machines/pcx86/compaq/deskpro386/vga/4096kb/`. The parent `machine.xml` at the
published B5c.2 PCjs source revision `36f55c30a791f3260c77ba0c55698a70097c4552`
is the derivation source. The already-imported equivalent construction has the distinct
historical B3 source revision `7461b71afee6af4ff997d65602ef33b9d9ad28f4` and
digest `6941f2ccaf62252c2e571d6f73350b06f78dc149b9aa00ef0e3359394ef20af8`.

| Relative XML root             | Change from parent                       | Construction SHA-256                                               |
| ----------------------------- | ---------------------------------------- | ------------------------------------------------------------------ |
| `fdc-a1200-b1440/machine.xml` | A 1,200 KiB, B 1,440 KiB                 | `b26e00aca7aa78d2d1b5b22b5e50bbfb311cde1ded4de67b4903915aeecabf73` |
| `fdc-a1440-b1200/machine.xml` | A 1,440 KiB, B 1,200 KiB                 | `6b4c9d96add4dc763fb0130f1bbb07cb7bd0e56d61558033731ac14f972ff05e` |
| `hdd-type1/machine.xml`       | Slot 0 COMPAQ type 1                     | `ae3b06b919e33745a67392d0dd34f9b4587ff4afb49f904de676cf270e8094cc` |
| `hdd-type2/machine.xml`       | Slot 0 COMPAQ type 2                     | `f92161366eb741415ee9de1dba34cbc2272d4ce3dddf7047d1634012dc1d68da` |
| `keyboard-us101/machine.xml`  | Enhanced US101                           | `232bba58d6ada01f92871b622ebdd728e83465663a6b7e61b2c1603b96752946` |
| `keyboard-iso102/machine.xml` | Enhanced ISO102 (new ABI 3 profile only) | `1032edf598816c4144dbe2ca8faba5260be305a5d6a08074360e57cf8b3112a0` |

All use the same 32-bit bus, Intel 80386 at 16 MHz, Rev J.4 (`1988-01-28`), IBM VGA option ROM,
serial ports and mouse. The memory map is 640 KiB conventional, 384 KiB remapped at `FA0000h`,
and 3 MiB extended. The variants reuse original XML component references. All explicitly start
without boot media; the site auto-mount directive is excluded by the construction compiler anyway.
Base US84, 1,440/1,440 and type 5 remain unchanged except in the corresponding one-axis variant.
No new root adds a persistent NVRAM codec; it remains restricted to its existing exact CGA bindings.

`prepare-selected-source` is a bounded selector on the existing reviewed B3 inventory generator,
not a second definition format. Its six tuples refer to two firmware originals from the pinned
Git revision; the private importer verifies their bytes and reuses the content-addressed originals.
Firmware records and tuples are source-scoped. The database supplies the membership revision
and exact evidence digest in `export-browser-construction`; reconciliation verifies these against
the independent source compilation before attachment. The lab reported five profile groups and
six tuples; neither existing tuples nor historical construction attachments changed.
