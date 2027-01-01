# C3c — Native 86Box Hardware Inspector qualification

Historical evidence for rule revision 2. [C3c-R1](c3c-r1-descriptive-semantics.md) intentionally
stops predicting several observed loader/Settings corrections; the native observations below remain unchanged.

**GO for a bounded, read-only C3d integration after review.** On the two exact Windows x64 builds below,
the Inspector described eight representative hardware configurations and six targeted variants. All 28
release/case pairs completed both a Settings/Cancel run and a separate Settings/Save run. The comparison
found and corrected three configuration interpretation mismatches. Remaining differences are explained Settings behavior,
writer normalization, or deliberately unknown/conditional hardware. No guest or normal emulator
runtime was started.

## Executables and environment

| Windows x64 release                                                                        | Build | Pinned source commit                       | Tested `86Box.exe` SHA-256                                         |
| ------------------------------------------------------------------------------------------ | ----: | ------------------------------------------ | ------------------------------------------------------------------ |
| [4.2.1 / `86Box-Windows-64-b6130.zip`](https://github.com/86Box/86Box/releases/tag/v4.2.1) |  6130 | `f6948478adddc31b768e9a1117402e7b56623166` | `4f9c56a0d8d6f927870a69a19df1c62c63395390db6ed72cf338e0e2a037ab6c` |
| [5.3 / `86Box-Windows-64-b8200.zip`](https://github.com/86Box/86Box/releases/tag/v5.3)     |  8200 | `69a7db1af627fd4b36ee08579429bfd08fdb8c1e` | `b3b96f19faf318d03836b3d79d2605cf95f861c564a429bde4ac432fd732c3ce` |

The local PE files reported the listed product and file versions, AMD64 architecture, and valid
Authenticode signatures. Their executable digests matched the entries of the downloaded official
Windows x64 release ZIPs. Both saved CFGs independently emitted the corresponding `emu_build_num`.
The original directories were read only; the executables, companion DLLs, assets where supplied, and
ROM trees were copied to isolated scratch directories. Windows 11 Home x64 (build `26300.10251`)
provided an interactive desktop for Qt Settings and Windows UI Automation. No extra emulator
dependency was required. Developer validation used Node `22.22.3`, pnpm `12.10.1`, pinned upstream
Git checkouts, and local Docker Desktop's Linux engine for the package gates. No MARS, MOON, NAS,
registered package, or original VM was accessed.

86Box 5.3 writes global preferences on startup even in Settings-only mode. An exploratory run
before enabling portable mode rewrote the workstation's existing user-level preference file;
there is no byte-for-byte before snapshot, so no restoration was attempted. The final 5.3 matrix
uses portable mode and a per-run `--global` path, with the shared preference file's digest and
write time checked before and after. The attached installations and original VMs were not used
as write targets.

| ROM inventory | ROM repository tag commit                                                                                                 | Matching tagged files / total local files | Local inventory SHA-256                                            |
| ------------- | ------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------: | ------------------------------------------------------------------ |
| 4.2.1         | [`fc8de02f1744c5f90932e3fc57c792fc01709830`](https://github.com/86Box/roms/tree/fc8de02f1744c5f90932e3fc57c792fc01709830) |                                992 / 1000 | `f023b556fba3f472210b85f9a9a8daa8498910901a5418dc5fe22807c9c6378c` |
| 5.3           | [`18e67a370bc4c4631519d144bf5270fd82846b87`](https://github.com/86Box/roms/tree/18e67a370bc4c4631519d144bf5270fd82846b87) |                               1238 / 1246 | `e3fb8159bfa88d1881d2542121791b5b5391363c48f768392d59d80d7f793b5a` |

No tagged file was missing or different by Git blob ID; each local tree contained eight additional
files and is not claimed to be an exact copy of the tag. The local inventory digest hashes the
concatenation of `relative/path<TAB>lowercase-file-SHA256<LF>` records in ordinal path order.
File presence is not BIOS selection or initialization. Following [ADR 0071](../../decisions/0071-separate-technical-development-and-licensing.md),
neither firmware bytes, executable files, media, native CFG dumps nor screenshots are tracked here.

## Method and evidence

The [matrix](c3c-qualification-matrix.md) records synthetic fixture identities, selected Qt fields,
writer evidence, and source-backed expectations. For each fixture and release:

1. Run the developer CLI with the exact original bytes and `--format json`. Compare field values,
   resolutions and diagnostics; do not treat a successful invocation as parity.
2. Open a copy with the exact executable using settings-only mode. Read selected values on the
   active Qt page (not just entries of its lists), including drive table cells where relevant.
   Cancel and verify the CFG hash is unchanged. Open a fresh copy, read the Settings pages and
   accept without editing fields. Retain the saved CFG in scratch only and inspect it again.
3. Use pinned source to explain UI filtering, serialization, and values not exposed in Settings:
   chipset/bus tables, numerical defaults, BIOS path candidates and board wiring. The writer may
   omit defaults and preserve unrecognized input; neither implies firmware or device activation.

From the repository root, with the [matrix instructions](c3c-qualification-matrix.md#reproduction-inputs)
and one prepared disposable directory per invocation:

```powershell
Get-FileHash -Algorithm SHA256 $exe, $originalCfg
Copy-Item $originalCfg (Join-Path $run '86box.cfg')
pnpm --silent hardware:inspect --version $version --config $originalCfg --format json
$cfg = Join-Path $run '86box.cfg'
$globalArgs = ''
if ($version -eq '5.3') {
  # $exe is the scratch copy; this sentinel keeps other global directories portable too.
  "[General]" | Set-Content -Encoding ASCII (Join-Path (Split-Path $exe) '86box_global.cfg')
  $globalCfg = Join-Path $run '86box_global.cfg'
  "[General]" | Set-Content -Encoding ASCII $globalCfg
  $globalArgs = " --global `"$globalCfg`""
}
$process = Start-Process -FilePath $exe -WorkingDirectory $run `
  -ArgumentList "--vmpath `"$run`" --rompath `"$romRoot`" --config `"$cfg`" --settings$globalArgs" `
  -PassThru
$process.WaitForExit()
Get-FileHash -Algorithm SHA256 $cfg
```

Check the dialog's own fields before dismissing it. Use a second directory to Save. Both
upstream Settings-only paths [`4.2.1`][settings4] / [`5.3`][settings5] call the Qt Save and CFG writer
only on acceptance, then exit before the normal VM run. No guest OS, firmware execution, physical input,
host network backend, or initialized device is qualified.

## Corrections

| Original synthetic CFG                                                                                          | C3b Inspector                                                                                                  | Native reference and root cause                                                                                                                                                                                                                                                                                                 | C3c correction and regression                                                                                                                                                                                                                               |
| --------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `syntax`, both releases: final `gfxcard = cga` has no terminating newline. Control is the same bytes plus CRLF. | Selected IBM CGA in both.                                                                                      | In both Settings and Save: `none` without CRLF and `cga` with it. Both readers check EOF immediately after the wide read, before processing the partial line ([4][ini4], [5][ini5]).                                                                                                                                            | Ignore the final unterminated line and emit `unterminated_final_line_ignored`, without exporting its text. Both-release tests assert the result, lack of declared selector, and opposite outcome with CRLF.                                                 |
| `controller-migration`, both releases: `hdc_1` and `hdc` are unrecognized, with `ide_ter = 1`, `ide_qua = 1`.   | 5.3 treated both unrecognized values as occupied positions; migrated auxiliary controllers into slots 3 and 4. | 5.3 Qt/Save place `ide_ter` and `ide_qua` in slots 1 and 2. Registry lookup returns zero on an unknown ID, leaving the slot available ([lookup][hdc5], [migration][migration5]). 4.2.1 has no numbered HDC migration; standalone IDE flags stay separate.                                                                       | Resolve occupancy against the 5.3 registry, keep the declared selectors/diagnostics and preserve an unresolved model when no valid selection replaces it. Automation covers both the combined migration and an unrecognized selector without a replacement. |
| `deskpro` legacy `machine = deskpro386_05_1988` in 5.3.                                                         | Reported migrated token `deskpro386_05_1988` as the BIOS selector even though no candidate has that ID.        | The BIOS popup lists September 1986 and May 1988 with no selection. Native Save emits the stale token. The pinned [Deskpro schema][deskpro5] calls the May 1988 ID `deskpro386`; [native BIOS lookup][bios5] falls back to the schema's default for an unrecognized string. Both ROM candidates are present; none was executed. | Resolve 5.3 BIOS fallback only when the extracted schema has a matching default candidate; otherwise leave the result unknown. The Deskpro regression asserts expected selector, ROM path and fallback diagnostic.                                          |

No generator algorithm or format change was needed. Both profiles were regenerated with rule
revision 2, using the same pinned upstream inputs. Hashes and reproduction commands are in the
[generation guide](c3b-profile-generation-guide.md). The optional source tests independently
generate each profile twice and compare the exact bundled bytes.

## Explained differences and remaining limits

- **RAM and CPU:** P55T2P4 retains the version-specific RAM max/step and loader result. In 5.3, the
  Settings control shows 292 MiB and saves 299008 KiB from 300000 KiB; the loader result remains
  300000 KiB on the original. The WinChip 2 control independently proves that the board does not
  apply the newer CPU rule on the older build: 250 MHz at 3× remains selected in 4.2.1, while 5.3
  selects 240 MHz at 4×. Neither observation describes guest-visible RAM or timing.
- **Display and input:** source retains the loaded secondary CGA on the P55T2P4 but Settings filters
  it and Save drops it. The MCA case similarly filters the ISA Sound Blaster. 5.3's PC1512 keyboard
  dropdown offers internal hardware, whereas the CFG loader falls back to `keyboard_pc_xt`; the
  Inspector reports the loader selection, not the physical keyboard model. See its
  [input loader][input5] and [Settings filter][qtinput5].
- **Storage:** the MFM controller token in the IBM AT fixture is the C symbol stem, not the
  accepted `st506_at` identifier. The native dropdown shows None; the Inspector keeps the bad
  declared token unknown instead of reporting an installed WD1003. The displayed HDD row with
  no filename in `socket7` is an incomplete disk: the native writer drops it, and the Inspector
  reports disabled. CHS capacity is nominal with 512-byte sectors. On 5.3 the GoldStar preset sets
  the Settings speed to 6× and saves it; the original CFG loader default is 8× (compare the
  [loader][optical5] and [Settings page][qtoptical5]). The 5.3 writer can omit a default internal HDC
  while retaining a migrated auxiliary controller; absence is interpreted using that release's defaults.
- **Firmware:** PC and AT defaults differ by release; 5.3 aliases store explicit BIOS selectors
  for the Deskpro and SX495; the Deskpro token requires the fallback described above. The Inspector reports expected candidate files, or unknown for
  unmodeled board-specific initialization (e.g. P3B-F). A source-pinned file path, ROM inventory,
  or selected BIOS option does not attest a loaded ROM.
- **Scope:** unrecognized/custom profiles are declared-only; conditional builds, option ROMs and
  obscure registry entries are not exhaustively qualified. 4.2.1 has no separate keyboard type
  selector in this output. Model strings for internal controllers may remain unknown. The exact
  executable observations do not make declared-version matches `verified` and do not qualify
  every registered package with that product version.

See [integration readiness](c3c-integration-readiness.md) for what can ship next. C3c introduced no
Agent, protocol, archive, database, service, production UI or API changes and requires no deployment,
configuration, migration, or tooling upgrade.

## Automated verification

The targeted Inspector suite has 31 tests, including two independent regenerations per release
compared against the bundled profiles. Set `BOX86_SOURCE_ROOT` to the clean `v4.2.1` and `v5.3` checkout
parent described in the [generation guide](c3b-profile-generation-guide.md). From the root:

```powershell
pnpm build:contracts
pnpm --filter @emucat/api check
pnpm --filter @emucat/api build
pnpm --filter @emucat/api exec vitest run test/box86-hardware.test.ts
pnpm exec eslint apps/api/src/box86-hardware apps/api/scripts/box86-hardware apps/api/test/box86-hardware.test.ts
pnpm exec prettier --check 'apps/api/{scripts,src}/**/box86-hardware/**/*.ts' `
  apps/api/test/box86-hardware.test.ts 'docs/native-emulation/c3/*.md' docs/emucat-project-handbook.md
git diff --check
```

The committed candidate is subject to both uncached Docker `verify` targets using the exact Linux
tree export from the [handbook gate](../../emucat-project-handbook.md#deployment-verification-before-publication).
The local developer scope does not require the database-backed API/Agent, browser end-to-end or
owner acceptance suites; no application path calls these tools.

[settings4]: https://github.com/86Box/86Box/blob/f6948478adddc31b768e9a1117402e7b56623166/src/qt/qt_main.cpp#L274-L281
[settings5]: https://github.com/86Box/86Box/blob/69a7db1af627fd4b36ee08579429bfd08fdb8c1e/src/qt/qt_main.cpp#L722-L735
[ini4]: https://github.com/86Box/86Box/blob/f6948478adddc31b768e9a1117402e7b56623166/src/ini.c#L348-L364
[ini5]: https://github.com/86Box/86Box/blob/69a7db1af627fd4b36ee08579429bfd08fdb8c1e/src/utils/ini.c#L406-L422
[hdc5]: https://github.com/86Box/86Box/blob/69a7db1af627fd4b36ee08579429bfd08fdb8c1e/src/disk/hdc.c#L135-L147
[migration5]: https://github.com/86Box/86Box/blob/69a7db1af627fd4b36ee08579429bfd08fdb8c1e/src/config.c#L1101-L1143
[input5]: https://github.com/86Box/86Box/blob/69a7db1af627fd4b36ee08579429bfd08fdb8c1e/src/config.c#L575-L598
[qtinput5]: https://github.com/86Box/86Box/blob/69a7db1af627fd4b36ee08579429bfd08fdb8c1e/src/qt/qt_settingsinput.cpp#L110-L159
[optical5]: https://github.com/86Box/86Box/blob/69a7db1af627fd4b36ee08579429bfd08fdb8c1e/src/config.c#L1527-L1580
[qtoptical5]: https://github.com/86Box/86Box/blob/69a7db1af627fd4b36ee08579429bfd08fdb8c1e/src/qt/qt_settingsfloppycdrom.cpp#L207-L219
[deskpro5]: https://github.com/86Box/86Box/blob/69a7db1af627fd4b36ee08579429bfd08fdb8c1e/src/machine/m_at_386dx.c#L60-L94
[bios5]: https://github.com/86Box/86Box/blob/69a7db1af627fd4b36ee08579429bfd08fdb8c1e/src/device.c#L399-L427
