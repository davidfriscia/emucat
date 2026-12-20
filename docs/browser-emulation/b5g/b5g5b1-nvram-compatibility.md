# B5g.5b.1 - Selective NVRAM compatibility candidate

**Status: local candidate, not an approved rollout.** The active application pin and the
44 B5g.4-R2 qualification scopes are unchanged. Static admission, successful BIOS POST,
and guest persistence are separate evidence. Do not mark the new routes qualified, publish
the replacement runtime, or apply a live update until the exact-candidate gates are closed.

## Baseline and compatibility model

EmuCat baseline: `710b69e102082f9594354e499fdda88e7c775e27`, schema
`0041_browser_vm_publication`. The active ABI 3 release is `pcx86-emucat-abi3-b5g4-r2`,
source `6fd4c0cb3b56316fbb25bdc6faac2012150f88f1`, archive
`c0786cc3333b10fbb2d10d599cd952272dafcf67c5f786386fa01310d830048c`, manifest
`9748697e6648bf202e06f5484ef597233b38873ab5ee3e37f1d58b400cf60cad`. The clean PCjs
checkout started at `3a7376cf18bebd96988fce353e0588fe3bb9ce12`; its only delta from that
pin was a compiled-browser FDC test.

[B5g.5a](b5g5a-nvram-compatibility.md) identified a common CGA font gate, even though
IBM Rev 3's Setup Utility marker (`0x33`, mask `0x40`) has no display semantics. The
candidate leaves the exact v1 definitions and existing generated CGA behavior alone. Its
additional v2 path requires chipset `5170`, exact Rev 3 system BIOS, AT CMOS, the
existing `pcx86-at-cmos-v1` codec, one display, the `ega` chipset monitor setting, and
the corresponding authenticated IBM EGA or VGA option ROM routed back to that display.
Both supplied firmware uses must match their graph consumers. The existing construction
verifier remains responsible for mappings, authorized bytes, and identity. Additional
ROMs may execute at POST and are not assumed equivalent.

PCjs emits the bounded `generatedNvramVideo` advertisement from its codec's actual allowlist.
The application verifies the manifest against the pinned archive before using that information.
It does not maintain a second option ROM digest list. A missing advertisement does not grant
the new support. The adapter still checks the bridge's per-machine codec response. The
Configurator, owner VM detail and Workbench Storage Manager distinguish unqualified, incompatible,
unresolved, and not-applicable cases without claiming that the physical machine has no CMOS.

The COMPAQ 40/80-column meaning belongs to the equipment byte (`0x14`, mask `0x30`).
It is not the IBM marker. It retains its checksum update and prior Rev F CGA boundary;
no VGA/EGA width restore, alternative BIOS enrollment, or new semantic field is introduced.

## Compatibility matrix

`Retained` below means the existing eligibility and format are unchanged; it does not
reassign an old review to the candidate archive.

| Family / chipset                                           | BIOS and normalized identity                                                           | Display                                                                    | CMOS / codec and settings                                           | Eligibility and evidence                                                                                                                                                                                                                                    |
| ---------------------------------------------------------- | -------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- | ------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| IBM AT 5170 / `5170`                                       | Rev 3 (1985-11-15), `872febf7d7034bfadf72ed1936e06600eca72456b9ded41d15b7a284de20337d` | IBM CGA                                                                    | AT CMOS, `pcx86-at-cmos-v1`, setup-completed only                   | Previously supported; exact v1 and generated v2 routes retained. Existing Local, Server, reset and IBM Diagnostics evidence in [B5g.4a](b5g4a-nvram-report.md) and [R1](../production-consolidation/11-b5g4-r1-production-acceptance.md#gallery-and-nvram). |
| IBM AT 5170 / `5170`                                       | Same Rev 3                                                                             | IBM EGA `bf1583dd387d6e078ab3f5039bcb3f7020a66a63d5f0e57039883c5081dbbf9c` | Same layout, codec and field                                        | New generated v2 candidate route. B5g.5b demonstrated DOS/Gallery and BIOS graphics mode `10h`; that did not demonstrate Local, Server, or reset.                                                                                                           |
| IBM AT 5170 / `5170`                                       | Same Rev 3                                                                             | IBM VGA `14b8506381837caa7b1b99be671fa5fac650cc74cf1de28b2d13ad1101f51a3d` | Same layout, codec and field                                        | New generated v2 candidate route. B5g.5b demonstrated DOS/Gallery and BIOS graphics mode `13h`; that did not demonstrate Local, Server, or reset.                                                                                                           |
| IBM AT 5170 / `5170`                                       | Rev 1, Rev 2, or other decoded BIOS                                                    | Any                                                                        | AT-class CMOS; the Rev 3 marker has not been demonstrated           | Applicable but unqualified. No record admission or Local/Server/reset qualification.                                                                                                                                                                        |
| COMPAQ DeskPro 386 / `deskpro386`                          | Rev F, `834ce0ae3865e1be69c81eaedf32e7d663b4927c29dcea38748659bf15da4d43`              | Reviewed IBM CGA                                                           | COMPAQ AT-class CMOS, `pcx86-at-cmos-v1`, CGA width (40/80 columns) | Previously supported; retained, including exact v1 and generated v2. [COMPAQ SETUP 5.05 evidence](b5g4a-nvram-report.md), not FASTART. Other CGA font/adapter identities are not enrolled.                                                                  |
| COMPAQ DeskPro 386 / `deskpro386`                          | Same Rev F                                                                             | EGA or VGA                                                                 | AT-class CMOS; not the CGA-width field                              | Incompatible with the field. No Local, Server, or reset claim.                                                                                                                                                                                              |
| COMPAQ DeskPro 386 / `deskpro386`                          | Rev E `256fab4c...`, J.4 `fe25babe...`, K.2 `8d7e9885...`, N.1 `cccafc75...`           | Reviewed EGA/VGA selections                                                | AT-class CMOS; no qualified BIOS-specific field                     | Applicable but unqualified. [B5g.5b](b5g5b-hardware-expansion.md) guest display/DOS evidence is not Setup or NVRAM evidence.                                                                                                                                |
| COMPAQ LTE/286 / `deskpro386`                              | B.1 `3ec59036...`, B.3 `a05e25b1...`                                                   | CGA                                                                        | AT-class CMOS path; DeskPro codec not qualified for these BIOSes    | Deferred. Both variants required F1 at keyboard diagnostic 304. No clean POST, Local, Server, or reset claim.                                                                                                                                               |
| Progressive PRO386 and other AT-class                      | Not the reviewed IBM or COMPAQ BIOS                                                    | Any                                                                        | An AT-compatible chipset alone does not establish a semantic layout | Deferred or unqualified. PRO386's B5g.5b guest did not reach DOS.                                                                                                                                                                                           |
| IBM PC/XT, AT&T 6300, Olivetti M24 and other non-AT builds | Existing exact firmware                                                                | Existing routes                                                            | No applicable AT codec                                              | Not applicable; this does not assert absence of all historical expansion RTCs.                                                                                                                                                                              |

## Data and revision compatibility

No schema, Agent, archive, media-master, VM identity, wire command, or NVRAM record change.
IBM restore only clears one bit outside the CMOS sum; capture still refuses invalid CMOS
checksums. COMPAQ still merges only the CGA width mask. No raw CMOS/RTC, diagnostic registers,
memory, or device geometry are saved. Old records keep their codec, checksum, revision and
exact `(VM, definition version and digest, BIOS)` identity. Local OPFS and Server CAS and
receipts stay independent, including partial Save Both, divergence and explicit reset.

[ADR 0077](../../decisions/0077-generated-browser-hardware-revisions.md) still applies:
a new definition never inherits the prior record. A restored previous definition can reach
its own record. Gallery and compatible current disks remain attached to the stable VM;
restore never rewinds disk contents. No public execution, raw firmware distribution, or
owner acceptance is implied by disposable runs. See also ADRs
[0069](../../decisions/0069-explicit-browser-media-persistence.md),
[0070](../../decisions/0070-browser-runtime-release-delivery.md), and
[0071](../../decisions/0071-separate-technical-development-and-licensing.md).

## Runtime candidate and release gates

| Item                   | Local candidate                                                                                                   |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------- |
| PCjs source            | `f82ae534122c2be4c1d3dade1c226a439637cf80`                                                                        |
| ABI 3 release identity | `pcx86-emucat-abi3-b5g5b1`, construction `[1, 2]`, unpublished                                                    |
| Archive                | `pcx86-emucat-abi3-b5g5b1.tar`, 720,896 bytes, `2182cde80f6919abc89323859d464eaf1434968fdbb9ed3637e203c3627a83ca` |
| Manifest               | `5e02b8308fb5cad335501af075be0e02dc506b8d2c90d4dce3ce1ceaa9127aed`                                                |
| Construction profile   | `84b4a14f13772417559701f3ffe4fdd3ec166b3d00d8d6df8eb610b65facb1d6`, unchanged                                     |

The production build reproduced byte-for-byte in two independent Windows staging directories.
ABI 2 remains unchanged. A runtime transition must revalidate all 44 historical scopes
against the new archive, using the existing evidence workflow (8 firmware observations,
8 bootstraps, 28 L3 guests). An unchanged profile does not make old archive reviews portable.
No private BIOS, guest media, or qualification package belongs in Git or the runtime archive.

### Windows guest recipe

Use the [existing private diagnostic preparation](../b5c/b5c1-web-to-local-handover.md#8-verify-private-guest-and-rom-identities),
the approved B5g.5b Firmware Library corpus, the production-shaped runtime archive and its
independently verified pin, rebuilt web assets, loopback TLS, Chromium, and disposable
MariaDB. The stock [generated Workbench test](../../../apps/api/e2e/generated-machine.e2e.test.ts)
uses the run's ordinary `EMUCAT_B5G3_RUNTIME_ARCHIVE`, `EMUCAT_B5G3_RUNTIME_PIN`,
`EMUCAT_FIRMWARE_TEST_BUNDLE`, and private DOS inputs. For the NVRAM lane set:

```powershell
$env:EMUCAT_B5G5B1_IBM_DIAGNOSTICS_RAW = $VerifiedPrivateIbmDiagnosticsRaw
$env:EMUCAT_B5G5B_CASES = 'ibm-at-cga,ibm-at-cga/ega,ibm-at-cga/vga,ibm-at-cga/vga/mixed'
pnpm --filter @emucat/api test:e2e -- generated-machine.e2e.test.ts --disableConsoleIntercept
```

The read-only observer is an original test guest, not a saved RTC/CMOS dump. It complements
IBM Diagnostics and DOS. The test compares the live guest marker and unchanged
hardware-derived CMOS fields against the same VM's Initial control and will not acknowledge
F1 on a restored boot. A successful record or API response alone is not a pass.

## Operator boundary and acceptance checklist

There is **no B5g.5b.1 deployment command to run now**. Keep the existing app/runtime pair and
the B5g.5b [rollout and rollback runbook](b5g5b-rollout.md). A ready release must supply the
exact published EmuCat SHA, a new approved qualifier receipt/package and its checksum,
and exact MARS/MOON instructions. Do not install the local artifact by overriding runtime
paths. It has no published release or approved deployment package.

For a future verified candidate from schema 0041: retain the previous ABI 2 and ABI 3
archives, app images, and allowlist entries. Confirm the configured distinct MARS and MOON
origins and managed runtime overlays with `emucatctl status --json` before and after the
single owner CLI update. A qualification package requires the exact package flags and admin
authentication, not frontend **Apply update**. On MOON, add the new digest only if the
effective doubu1 allowlist requires it: preserve all rollback digests, the six-file pattern,
upstream, method restrictions, CSP and CORS; back up the vhost, validate with `nginx -t`, then
reload. Follow the [existing infrastructure procedure](../production-consolidation/03-production-infrastructure-changes.md#runtime-and-doubu1-nginx).
If the installation still needs a schema/storage transition, reconcile separately and use
`--restore-image mariadb:10.11.14` when that is the actual MOON MariaDB version. For a
schema-compatible rollback use the retained verified pre-update app/runtime pair through
`emucatctl rollback-app`, not a manual runtime swap or schema downgrade.

1. Reproduce Setup and guest cold readback on the exact CGA, EGA, VGA, and tested mixed IBM
   configurations. Check guest memory, equipment, floppy/disk reads, keyboard input,
   Local-only, separate-profile Server boot, Save Both, and Initial after reset.
2. Verify DeskPro Rev F CGA using COMPAQ SETUP 5.05, including both widths and the matched
   Initial control. Verify that EGA/VGA or an unmatched BIOS never gets a width record.
3. Keep the VM identity, Gallery and compatible disks through a revision change. Verify no
   inherited NVRAM and verify exact-record recovery only on explicit prior-revision restore.
4. Spot-check native covers, public Browser VM catalog and owner Gallery, plus legacy ABI 2,
   construction v1 and generated v2. Confirm active and rollback artifact identities at
   each origin. Perform owner acceptance on MARS before any fast-forward promotion to MOON.
