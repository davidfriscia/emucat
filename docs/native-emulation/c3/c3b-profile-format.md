# C3b — Profile and summary format

Historical C3b/C3c format description. [C3c-R1](c3c-r1-descriptive-semantics.md) changes the presentation
rules and extends the bundled metadata; see the [new release inventory](c3c-r1-release-coverage.md).

## Canonical profile

Profile format `1` is an internal JSON artifact, not an API or a database schema. Bytes are UTF-8 compact JSON plus one LF, with stable field order, Git path ordering and upstream table ordering. In particular, do not sort CPU families/selections by name or frequency: first match and last eligible row are inputs to the loader. No absolute path, timestamp, runtime setting, ROM binary or build artifact goes into a profile.

| Field                                                | Meaning                                                                                                                                                                                                                                            |
| ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `formatVersion`, `generatorRevision`, `ruleRevision` | Independent format, generator and resolver-rules revisions; an unknown combination must not be used by the bundled loader.                                                                                                                         |
| `emulatorVersion`, `upstream`, `buildAssumptions`    | Exact declared release, public repository/tag/commit and constraints. A stock Windows x64 release is assumed for rule purposes; no executable identity is certified and guarded source rows are not treated as certainly built.                    |
| `machines`, `cpuFamilies`, `fpuTables`               | Machine IDs, labels, family, chipset, bus/feature flags, RAM, CPU constraints and selected onboard pointers; ordered CPU tuples and shared FPU options.                                                                                            |
| `devices`, `integratedDevices`, `schemas`, `drives`  | Category registries, device flags/descriptor symbols, shared option tables and BIOS sets, floppy/optical/MO/removable models. `conditions` describes source guards, not an evaluated preprocessor state. `limits` caps indexed CFG slot iteration. |
| `machineMigrations`, `extraction`, `limitations`     | Authored/extracted release-specific behavior, ordered extraction findings with evidence, conditional-entry count and known profile limitations. Findings may refer to a field or initializer, not an entire unsupported device.                    |
| `source` in rows/schema                              | Upstream-relative path, 1-based line and owning symbol. Read the corresponding line at `upstream.commit`; avoid duplicating evidence per field. `/`-separated firmware names are upstream lookup tokens only.                                      |

The CLI digest is SHA-256 of the canonical profile bytes. The local bundle is a trusted program resource, not a user-uploaded profile interface. `verified` is reserved for independently qualified executable/package evidence; this milestone only emits `versionMatched` and `unsupported`. With no exact string match (for example `5.3.1`), `hardware` is null, `level` is `declared` and no latest profile supplies defaults.

## Normalized report

`profile` reports match state, source identity, format/rules revision and digest where matched. `declared` carries the allowlisted selectors and structural storage declarations, their line numbers, and media reference presence; it preserves statements such as a CFG selecting an expansion video adapter that was superseded by fixed onboard video. `hardware` includes system, processor, RAM, selected devices, ports, drives, and firmware requirements. A resolved property carries `value`, `resolution` and optionally an input line. Known units are bytes and Hz; disk geometry and addresses are structured. The nominal HDD capacity uses resolved, bus-clamped CHS and 512 bytes/sector; it is not image logical length.

`explicit` means a recognized CFG selection or value, `defaulted` means missing input used a loader/schema default, `derived` means a deterministic rule/selection/alias, `inferred` means a bounded source-based projection, `unknown` is an unresolved claim, and `unsupported` is a known unsupported profile/feature boundary. Device `selected`, `disabled`, `conditional`, and `unknown` describe selection, not runtime activation. A `configured` drive is not a successfully opened image and a `referenced` medium need not exist. Firmware `expected` contains candidates and, when available, a declared/defaulted/migrated BIOS ID; it does not mean available, selected after host fallback or loaded.

In rule revision 2, the expected 5.3 BIOS selector can be derived from a recognized schema default
after an invalid explicit or migrated selector; a Settings save need not write that fallback. See
the [C3c examples and boundaries](c3c-native-qualification-report.md).

Privacy is an allowlist: no paths from media/ROM/NVR/host settings, serial passthrough values, host adapters, MAC suffixes, image-history values, unknown sections or arbitrary diagnostics text. Simple identifier-like strings in known selector fields can appear in the private developer output, so the JSON is not a public-catalog contract. Asset paths in `firmware` are static upstream requirements, not local paths. First matching exact-case section/key wins after syntax admission; duplicates and shadowed sections report line numbers. Unterminated final lines are ignored with a diagnostic, as observed in the qualified Windows builds.
