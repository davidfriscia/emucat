# B5f.3 — DeskPro hardware and enhanced keyboard input

The six additions are independent, immutable DeskPro VGA 4 MiB constructions. There is no
hardware configurator, automatic combination generation, or rebinding of existing VMs.
The [source and catalog inventory](extended-machine-definitions.md) identifies every addition.
The [qualification report](qualification-report.md) distinguishes local import and guest
evidence from production eligibility; this report is not an approval to activate a runtime or
publish a qualification on MARS or MOON.

The EmuCat development baseline was `190720c2cfacc78a6918ff40d9b405d9e23d3e26`;
local `develop` matched the remote and was clean. The local PCjs `master` and `develop`
checkout tips were `2aecac98c856c9de56567b8a1e8ffee1f9bcf906` and
`77410adf2885719b938f63b6e64fe5fd6340ac0c`; neither was the published B5c.2
engine. Development in the existing B5c.2 worktree used
`36f55c30a791f3260c77ba0c55698a70097c4552` as the base. The current upstream
HEAD retrieved for comparison was `f6d8ca2e66c332c5f3fc7c05163fb467cce5c506`.
The fork's [published source branch](https://github.com/davidfriscia/pcjs/tree/b5f3-browser-hardware)
ends at `543da2f04cdbb48fbf718045b20ada4f22128557`; the runtime and XML source revisions are
independently pinned. The ISO-capable runtime is available as an
[immutable experimental prerelease](https://github.com/davidfriscia/pcjs/releases/tag/pcx86-emucat-abi3-b5f3),
not as an activated application pin.

The implementation applies [ADRs 0069, 0070, 0071, 0072 and 0073](../../../decisions/README.md).
The hardware importer selects only the named new XML roots. Version 2 construction packages
verify exact source revisions and source-scoped catalog IDs; version 1 stays pinned to its
original B3 source and digest. Exact import/attachment retries are no-ops.
The Software Library now shares per-bay RAW admission between listing and binary fetch, including
the curated ABI 2 bays. No Engine/Agent routing, native archive, database migration, or timeout
redesign is introduced. Existing pins, qualification records and persisted media are not rewritten.

- [Floppy topology and admission](floppy-topology-inventory.md)
- [COMPAQ disk types and persistence](hard-disk-type-inventory.md)
- [Keyboard root cause](keyboard-input-root-cause-analysis.md) and [model support](keyboard-model-and-layout-support.md)
- [Regression evidence](regression-validation-report.md), [owner rollout gates](deployment-runbook.md), and [recovery](recovery-and-rollback.md)
