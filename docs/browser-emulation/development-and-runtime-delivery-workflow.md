# Browser development and runtime delivery workflow

[ADR 0070](../decisions/0070-browser-runtime-release-delivery.md) records the approved operating model.
Workflow stages below are **B2 design inputs**, not deployed functionality or permission to start B2.
For current interpretation of the historical media-approval language below, see
[ADR 0071](../decisions/0071-separate-technical-development-and-licensing.md).

## Environments and repository ownership

| Environment         | Responsibility                                                                                                                                                                                                                                               |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Windows workstation | Source editing and Copilot sessions, builds and runtime packaging, unit/contract/API/web/runtime qualification, disposable MariaDB and automated integration/migration tests. No ordinary owner acceptance installation is required.                         |
| MARS / `develop`    | Primary manual integration and owner acceptance: native regression, later Workbench and actual guests, controlled media import, later persistence, upgrade and recovery qualification. Use the [fixture runbook](b1-r1-mars-fixture-runbook.md) for B1 only. |
| MOON / `main`       | Owner-approved releases and production artifacts/data only. No synthetic fixture, experimental runtime, development tests or unapproved DB changes.                                                                                                          |

Work from sibling Git repositories `C:\Users\david\src\emucat` and `C:\Users\david\src\pcjs`; a future
`C:\Users\david\src\v86` is optional and not an executable capability. No vendoring, submodules, moving
branch dependency or PCjs clone requirement for app-only work. For future authorized work across both,
register/open the two checkouts in Copilot, verify each remote, branch, exact source commit and cleanliness,
and assign changes to the owning repository. Keep read-only assessment references separate from source;
neither the historical PoC nor its local paths may be a build dependency.

EmuCat owns the API, catalog, UI/Workbench, auth, persistence, media, deployment and runtime pin.
Its Workbench adapter is engine-independent at the contract boundary and owns frame lifecycle, authenticated
fetches, validation and bounded byte transfer. The fork owns engine source/patches, the PCjs-side hooks and
runtime bridge/bootstrap, build, releases and runtime qualification. The runtime receives data, not
EmuCat credentials; it does not call the native Agent or implement application publication. Follow the
[adapter and isolation design](architecture/04-runtime-and-adapter-architecture.md).

## Build, package and publish in the fork

The local fork is `https://github.com/davidfriscia/pcjs`, clean at
`34b65f9abfff12ee6916f689bdafe6f1c33c3b9c` at review, matching B0.2. Re-verify exact Git blobs and source
provenance at B2, not just normalized checkout digests: B0.2 recorded line-ending differences and a
scope-wide source comparison residual. PCx86 is **2.30**, not the `package.json` version or PCx86 v3.

1. Select and record the source commit. B0.2's `poc/scripts/build-runtime.mjs` stages a restricted `git archive`:
   `gulpfile.js`, `package.json`, `LICENSE.txt`, `machines/machines.json`, the selected shared/PCx86 modules
   and compiler auxiliaries. `machines/machines.json` specifies ordered sources, defines and Closure externs.
2. Pin the build inputs in the fork. The upstream `npm run build` invokes `gulp` and is too broad as a release
   recipe. B0.2 used Node 22.22.3, npm 10.9.8, Gulp 5.0.1, Closure 20260128.0.0 and the **PoC** npm lockfile
   (the pinned fork has no dependency lockfile). Establish and verify the production lock/toolchain, including
   platform/Closure backend and Java version if used; Java 21.0.11 was inventoried, not proof of backend use.
3. Provide a reviewable deterministic injection or source patch. The PoC appended
   `machines/pcx86/modules/v2/emucat-b02.js` to `pcx86.modules`, removed stale disposable outputs, and ran
   `node <gulp-cli>/bin/gulp.js concat/pcx86` followed by
   `node <gulp-cli>/bin/gulp.js compile/pcx86` (Closure ADVANCED). Preserve quoted exported interface keys,
   not optimized symbol names. This is source evidence, not an instruction to package the PoC.
4. Package an allowlist: optimized `machines/pcx86/releases/2.30/pcx86.js`, production bridge/bootstrap,
   required rights-cleared static support files, manifest, `LICENSE.txt` and required third-party notices.
   The PoC also emits `pcx86.js.map` and `pcx86-uncompiled.js`; keep diagnostic outputs separate unless
   explicitly allowlisted and qualified. Do not package site trees or archival media from the fork.
5. Validate completeness, size bounds, expected paths and no private data. Rebuild twice in clean pinned
   environments; compare compiled bytes, manifest and normalized archive bytes. Use deterministic file
   order, timestamps, modes and packaging tool options; explain any diagnostic-only differences.
   Qualify the exact runtime and compatibility tuple before publishing a versioned asset in a fork release.
   Do not replace an asset at the same reference; ship a new version.

### Manifest and application pin

Define and validate the schema in B2. Minimum manifest: engine ID, release/artifact identifier, source
repository and full commit, runtime version, bridge protocol and adapter compatibility versions, exact
build toolchain versions, recipe identity and dependency/input digests, per-artifact filename, byte length
and SHA-256, qualification references, and license/notice references. No firmware bytes, software, private
media, credentials or absolute workstation dependencies. Pin the **outer package** SHA-256 in EmuCat, not
inside the hashed package itself. Validate the selected manifest against the app pin, then validate each
allowlisted extracted file before the artifact is eligible for activation.

For [B5g.5b.1-R1b](b5g/b5g5b1-r1b-device-nvram-implementation.md), manifest verification also
covers the optional exact-binding device-level NVRAM capability. Retain the previous
immutable release and replay its historical scopes against the candidate archive.
Record new device-level guest evidence separately from existing execution qualification.

## Deployment integration proposal

The [existing update lifecycle](../deployment.md#9-the-deployment-service) uses `cmd_update` in
[`deploy/bin/emucatctl`](../../deploy/bin/emucatctl): fetch expected branch commit, export source, build
commit-tagged images, verify backup, migrate, activate/health-check, then record
`state/current-release.json`. `releases/<commit>/` retains Compose/migration metadata for rollback.

- Put a reviewed declarative pin in the future EmuCat release source: repository, exact release/tag and
  asset identity, expected archive SHA-256/size, engine and accepted protocol/adapter tuple. Resolve and
  verify after exporting the expected commit, **before backup/migration or activation**. Do not compile PCjs
  for each application update. If the exact previously validated digest is cached, verify it and reuse it.
- Download into bounded temporary storage; check digest/size before extraction. Reject unexpected entries,
  traversal, symlinks, duplicate paths, missing or corrupt files, incompatible manifest/API/bridge and unsafe
  unpack size. Stage verified immutable files and activate only with the release that references them,
  at the dedicated restricted HTTPS static origin. No authenticated API routes or media at this origin.
- Record the runtime identity/digest alongside the deployed app release and retain verified bundles by
  digest while referenced by deployed or rollback-eligible releases. Restore the matched app/runtime tuple
  on compatible rollback; do not bypass migration history checks. A DB/media recovery, where needed, is
  separately matched to the release. A runtime-only change still requires an explicit app pin update.
- Report acquisition or compatibility failure in the update operation with sanitized diagnostics and keep
  the previously valid app/runtime active. No alternate network fetch or version fallback. Verify the fork
  visibility and release API permissions before implementing: Git SSH deploy access does not imply HTTPS
  release-asset access. If private, design a scoped read-only deployer credential and redaction/rotation
  process; no new token, environment key or tooling change in B1-R1. Requalify caching, activation and
  rollback failure paths before MARS guest acceptance.

## Media separation and controlled B2 bootstrap

Application release = API, frontend, DB migrations, deploy config and pins. Engine release = compiled
runtime, bridge/bootstrap, allowlisted static resources, manifest and notices. Application-managed media =
BIOS/ROMs, floppy/install images, later optical support, disk masters/personal media and screenshots.
Keep proprietary and private assets out of GitHub, Docker images and ordinary updates. Presence in the fork
or a locally successful run does not establish redistribution or browser-serving rights.

The approved reference is IBM AT 5170 Rev. 3 / PCx86 2.30, Intel 80286 at 8 MHz, 640 KiB conventional +
384 KiB extended RAM, IBM CGA, two 1.2 MiB-capable drives and AT type 2, 615 cylinders × 4 heads × 17
sectors × 512 bytes = 21,411,840 logical bytes. The qualified PC-DOS 3.30 install floppy is the 360 KiB
RAW image, **not** the 1.2 MiB auto-mount proposed by the source XML.

### Reference inventory

`PCJS` = `C:\Users\david\src\pcjs`; `ASSESS` = `C:\Users\david\emucat-assessments\browser-emulation\pcjs`.
Relative locators below are inventory only. B0.2 sources are `evidence/b0-2/b0-2-source-baseline.md`,
`report/emucat-pcjs-b0-2-completion-report.md` (real guest addendum), and `poc/fixtures/approved.json`
(local PoC approval, not a distribution grant). Observed lengths and SHA-256 for the four local files
were rechecked without copying them. No file is marked rights-cleared for integrated delivery.

| Asset / local locator                                                | Format / observed bytes / SHA-256                                                                       | Provenance, qualification and B2 destination                                                                                                                                                                                                                          |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PCJS/machines/pcx86/ibm/5170/rom/bios/1985-11-15/ATBIOS-REV3.json5` | PCjs JSON5, 474,501; `dce3fad2bbc4908e8c0e5c38a64ced4583718b8726d536a7ae4d769fa84381d7`                 | IBM archival ROM, available, real B0.2 boot; 65,536 decoded bytes mapped at `0xF0000`, alias `0xFF0000`. Local-use only; rights unknown for MARS/browser serving. Future `firmware`.                                                                                  |
| `PCJS/machines/pcx86/ibm/video/cga/IBM-CGA.json5`                    | PCjs JSON5, 57,895; `05ea57a23f1acdfdc5f979b91ab8116a37ffaf22c1eeda29d595ceb257d5c81f`                  | IBM CGA font, available, 8,192 decoded bytes used by CGA device in B0.2. Local-use only; rights unknown for MARS/browser serving. Future `firmware`.                                                                                                                  |
| `PCJS/machines/pcx86/ibm/5170/cga/1024kb/rev3/machine.xml`           | Reference XML, 1,295 checkout bytes; `a338b0d4dfe47a337230446d33232562d96ce2f97cceb7db50b026aa566a4cfa` | Available; PCjs reference tuple plus referenced fragments. B0.2 uses a restricted generated config, not arbitrary XML/imports or auto-mount URLs. Normalize into a reviewed app definition and confirm applicable rights.                                             |
| `ASSESS/test-media/IBM PC-DOS/3.30/Ibm330_1.img`                     | RAW FAT12 40×2×9×512, 368,640; `402efc0f1a4895215cdfdbf851ec678a539a6a929a9c729c43b433970536b432`       | Available local copy matching owner-supplied B0.2 boot/install disk; guest installation and cold boot observed. IBM/Microsoft provenance via local evidence; local-use only, MARS rights not verified. Future immutable `library` entry. No supplemental disk needed. |
| AT type-2 blank template                                             | Logical metadata, not a local payload file; 21,411,840 logical zero bytes                               | Technically qualified geometry in B0.2; generate on demand, no MBR/filesystem/guest OS, no giant zero-image transfer. App template definition; validate emitted byte length and digest in B2.                                                                         |
| Exact compatibility tuple                                            | B0.2 source/real-guest evidence and `poc/runtime/dist/manifest.json`; no production manifest            | Link pinned engine, config, decoded firmware, media format/geometry, browser results and separate rights record. Production metadata/release is missing until B2.                                                                                                     |

B2 may accept only files the owner is authorized to use and serve in MARS. Prepare an explicit allowlisted
package/metadata with names, sizes, hashes, provenance, intended identities and rights record. Use an
owner-approved temporary transfer location (administrative SCP/SFTP permitted, not the native Archive
Repository). The future server-side import must validate rights, bounds, format (data-only firmware),
digests and associations before placing files into application-managed storage and registering metadata.
Publish no partial import; verify recorded hashes, owner-only association and real guest boot before removing
temporary transfer files. Reuse the B1 fixture only if B2's verified migration/model permits it. This is not an
instruction to install anything today; no production import command or directory is implemented.

Under the proposed `/opt/emucat/data/browser-media/`, B2 needs `firmware`, `library` and bounded `staging`
on the appropriate filesystem; quarantine is for rejected/import-recovery material only if B2's import design
requires retention (otherwise reject without retaining it). `revisions` and persistent publication/recovery
storage are deferred to their persistence milestones. No volumes or directories are created by B1-R1.
The runtime static origin, private media, native archives and existing screenshots remain separate.
B3 replaces ad hoc bootstrap with administrative Libraries; no Creator, personal media or persistent masters
are introduced in B2 by this proposal.

## B2 readiness gates

Separate authorization; confirm exact source/pin and production lock; implement automated reproducible
package/release and authenticated acquisition if necessary; qualify isolated origin/CSP, protocol, adapter,
keyboard/focus and guest/device behavior; build minimal controlled import and Workbench integration; verify
media rights and tuple before serving bytes; obtain real guest acceptance on MARS. See the
[roadmap](architecture/12-implementation-roadmap.md) and
[outstanding qualification register](qualification/outstanding-qualification-register.md). B1-R1 closes no
B0.x qualification item and authorizes no runtime publication, media transfer or new deployment.
