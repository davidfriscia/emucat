# Catalog and Qualification Reconciliation Matrix

## Authoritative MOON baseline

The private owner census used `emucatctl export-browser-construction` on MOON and captured a read-only database census. These are exact baseline counts, not estimates from MARS artifacts:

| Area                                          | MOON at schema 0032 | Evidence / treatment                                                                             |
| --------------------------------------------- | ------------------: | ------------------------------------------------------------------------------------------------ |
| Hardware profiles / revisions                 |             81 / 84 | Preserve existing identities and immutable revisions                                             |
| Hardware memberships / tuples                 |           133 / 130 | All existing tuple memberships remain in place                                                   |
| Disk templates                                |                  72 | Preserve exact IDs/geometries                                                                    |
| Construction definitions                      |                  88 | Existing definitions are immutable                                                               |
| Construction imports / memberships            |              1 / 85 | Preserve existing import receipt and crosswalks                                                  |
| Construction firmware uses                    |                 225 | These are references, not proof that Firmware Library payloads exist                             |
| Historical construction qualification reviews |                  20 | Preserve as ABI 3 `f31...`-scoped records; do not inherit them to R2                             |
| Hardware qualification reviews                |                   0 | New final review publication is the 44 exact R2 scopes                                           |
| Firmware Library tables/assets                |              Absent | Add the 19 needed target-bound entries from the private package                                  |
| Browser VM identities / bindings              |               0 / 0 | No existing browser binding is at risk; synthetic rehearsal adds one solely to test preservation |
| Persistent Browser Media / NVRAM              |               0 / 0 | Census found none; rehearsal exercises a synthetic persistent floppy                             |

The native inventory has five 86Box and six VirtualBox VMs, with five and seven corresponding master archives, respectively. It also has one repository and 91 screenshots. The census found no QEMU VM. Do not copy records or media from MARS.

## Cumulative MOON bundle

The private bundle is `C:\Users\david\.emucat-census\moon-b5g4\cumulative-bundle-moon-final.json`, 18,246,998 bytes, SHA-256 `4727b3d3887356ae2c2836c9f8c74672b466b58b1ff4e3e9a24c0ca702043a11`. It is target-bound to `production/moon`, installed baseline `b8961a58b64de734e4868b9a0b0b90353682af09`, schema `0032_browser_server_media`, and release B5g.4. The descriptor validates the outer bundle and each included component.

| Component     | Exact contents                                                                                                                                                  | SHA-256 / size                                                                      |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| Qualification | 44 final ABI 3 R2 review scopes: 16 Experimental and 28 Validated                                                                                               | 46,516 bytes; `663e7d56b4b43f8fa7b1f91ad32ab868ccef0d086cd0c1bb05d408a33337a7ab`    |
| Hardware      | Three cumulative hardware packages required to fill the MOON catalog delta                                                                                      | 9,756,065 bytes; `40f72dddaa3f98d19dc5843edc30bfcc9b20426c91fb128f1eb39afd3e8c2cc5` |
| Construction  | Three cumulative packages with 20 source definitions/crosswalk rows across the 6, 2 and 12-row package inputs; importer deduplicates immutable existing records | 402,994 bytes; `98260fb66f5b4f3e9e21c1a1d1b8edd8f1186098b985339cd2c5ccf300f68b42`   |
| Firmware      | 19 exact target-bound Firmware Library entries, not a copy of the MARS package                                                                                  | 3,479,447 bytes; `e8400d2b38e7dc75af6d05d031e0e252890aacae005af68e2d481039d67abfd9` |

The source construction package has 88 definitions and 85 crosswalk entries (`7461b71afee6af4ff997d65602ef33b9d9ad28f4`); this is the already-installed MOON baseline, not a request to replace it. The cumulative import packages are only the reviewed missing/reconciliation inputs. All imports run through existing digest-checked, idempotent API CLIs inside one managed update. The exact final row counts after import must be copied from the disposable rehearsal report before owner rollout; do not infer them by adding package row counts because immutable entries may overlap.

## Exact 44-scope reconciliation against MOON

The census comparison resolves the final R2 scopes into three groups:

| Baseline state                                                            | Scopes | Required treatment                                                                                                                                               |
| ------------------------------------------------------------------------- | -----: | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Existing `published` revision with the exact required construction digest |     20 | Keep the existing immutable revision and membership unchanged.                                                                                                   |
| Existing `draft` revision with the exact required construction digest     |      4 | Keep the existing revision and membership; these are the release descriptor's four explicit additions and must be included in final publication.                 |
| Required membership absent from the baseline                              |     20 | Supply through the three cumulative construction packages, after the corresponding hardware imports; accept only the exact expected tuple and definition digest. |

Thus 20 of the final 44 scopes are already published in MOON, four are present but draft, and 20 require missing catalog memberships. The deployment-plan summary `40 retained scopes, 4 added` describes the release qualification descriptor (`experimental + validated`, minus its four release-level additions); it is not a count of rows already installed on MOON. The managed preflight must validate the exact catalog state before import, and the final operation must verify all 44 R2 review scopes without changing historical ABI 3 reviews.

## Runtime and qualification scope

The final runtime is `pcx86-emucat-abi3-b5g4-r2`, archive SHA-256 `c0786cc3333b10fbb2d10d599cd952272dafcf67c5f786386fa01310d830048c`, profile SHA-256 `84b4a14f13772417559701f3ffe4fdd3ec166b3d00d8d6df8eb610b65facb1d6`, manifest SHA-256 `9748697e6648bf202e06f5484ef597233b38873ab5ee3e37f1d58b400cf60cad`. It supports construction versions 1 and 2. Publish precisely the 44 approved runtime scopes only after hardware, construction and firmware reconciliation passes. Retain the 20 historical reviews for archive `f31da9d0b3590088cca104ab41b07178b9064c8f8ab4cf71ea56944ba301e7ad`; do not transform them into R2 reviews.

ABI 2 remains unchanged at archive `39b1be28e305199178adb2235ac1fb57685e37687153ebddc53d31ffc895c535`, on `https://emucat-runtime.dfri.info`. Keep ABI 3 on its separate origin `https://emucat-runtime-abi3.dfri.info`. Qualification expresses technical evidence only and does not settle any third-party material conditions.

## Package and owner gates

The bundle includes no database, native VM archive, runtime archive, user data or configuration. Its firmware payload and all private package bytes stay outside Git. Verify its SHA-256 after transfer and let the managed CLI validate the target, baseline, catalog dependencies, firmware identities, exact qualification counts and migration-compatible backup before maintenance.

The 0034 legacy Software Library reset found no rows/assets/bytes on MOON, but owner acknowledgment remains required. Do not import MARS custom presets or data; census found no custom preset revisions or existing browser VM bindings to reconcile. The exact MOON transfer and managed update command are in the [deployment runbook](06-moon-deployment-runbook.md); measured post-import counts belong in the [validation report](04-cumulative-upgrade-validation.md).
