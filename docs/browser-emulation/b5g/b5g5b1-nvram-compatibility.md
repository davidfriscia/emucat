# B5g.5b.1 - Selective NVRAM compatibility candidate

**Status: qualified runtime and application release candidate, not owner acceptance.** The
deployed baseline and its 44 B5g.4-R2 reviews are unchanged. The candidate tracks a new
artifact and 44 newly observed historical scope reviews. Static admission, guest persistence,
publication, and owner acceptance are separate gates. Use only the exact published EmuCat
SHA and verified package reported in the delivery; do not deploy an intermediate commit.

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
| IBM AT 5170 / `5170`                                       | Same Rev 3                                                                             | IBM EGA `bf1583dd387d6e078ab3f5039bcb3f7020a66a63d5f0e57039883c5081dbbf9c` | Same layout, codec and field                                        | Newly supported and guest-validated for the tested v2 graph: Local, independent Server cold boot, DOS, and saved reset. B5g.5b supplied the prior DOS/Gallery and mode `10h` evidence.                                                                      |
| IBM AT 5170 / `5170`                                       | Same Rev 3                                                                             | IBM VGA `14b8506381837caa7b1b99be671fa5fac650cc74cf1de28b2d13ad1101f51a3d` | Same layout, codec and field                                        | Newly supported and guest-validated for two tested v2 graphs: standard and mixed RAM, US101, mixed floppy, no HDD. Local, independent Server cold boot, DOS, and saved reset passed. B5g.5b supplied the prior DOS/Gallery and mode `13h` evidence.         |
| IBM AT 5170 / `5170`                                       | Rev 1, Rev 2, or other decoded BIOS                                                    | Any                                                                        | AT-class CMOS; the Rev 3 marker has not been demonstrated           | Applicable but unqualified. No record admission or Local/Server/reset qualification.                                                                                                                                                                        |
| COMPAQ DeskPro 386 / `deskpro386`                          | Rev F, `834ce0ae3865e1be69c81eaedf32e7d663b4927c29dcea38748659bf15da4d43`              | Reviewed IBM CGA                                                           | COMPAQ AT-class CMOS, `pcx86-at-cmos-v1`, CGA width (40/80 columns) | Previously supported; retained, including exact v1 and generated v2. [COMPAQ SETUP 5.05 evidence](b5g4a-nvram-report.md), not FASTART. Other CGA font/adapter identities are not enrolled.                                                                  |
| COMPAQ DeskPro 386 / `deskpro386`                          | Same Rev F                                                                             | EGA or VGA                                                                 | AT-class CMOS; not the CGA-width field                              | Incompatible with the field. No Local, Server, or reset claim.                                                                                                                                                                                              |
| COMPAQ DeskPro 386 / `deskpro386`                          | Rev E, J.4, K.2, N.1 (digests below)                                                   | Reviewed EGA/VGA selections                                                | AT-class CMOS; no qualified BIOS-specific field                     | Applicable but unqualified. [B5g.5b](b5g5b-hardware-expansion.md) guest display/DOS evidence is not Setup or NVRAM evidence.                                                                                                                                |
| COMPAQ LTE/286 / `deskpro386`                              | B.1 and B.3 (digests below)                                                            | CGA                                                                        | AT-class CMOS path; DeskPro codec not qualified for these BIOSes    | Deferred. Both variants required F1 at keyboard diagnostic 304. No clean POST, Local, Server, or reset claim.                                                                                                                                               |
| Progressive PRO386 and other AT-class                      | Not the reviewed IBM or COMPAQ BIOS                                                    | Any                                                                        | An AT-compatible chipset alone does not establish a semantic layout | Deferred or unqualified. PRO386's B5g.5b guest did not reach DOS.                                                                                                                                                                                           |
| IBM PC/XT, AT&T 6300, Olivetti M24 and other non-AT builds | Existing exact firmware                                                                | Existing routes                                                            | No applicable AT codec                                              | Not applicable; this does not assert absence of all historical expansion RTCs.                                                                                                                                                                              |

| Unenrolled BIOS | Exact normalized SHA-256                                           |
| --------------- | ------------------------------------------------------------------ |
| DeskPro Rev E   | `256fab4c5e5f76c9e9d029e45030176ab6eadba5e5a162d5a7b576887b1f0921` |
| DeskPro Rev J.4 | `fe25babe6bc7281f19a90c5bd8d958d35b2c2c98c6897da7773fb20b790e234a` |
| DeskPro Rev K.2 | `8d7e988585b4ec8ed3338ed958dad5b8921c6017c7dc3f4b4d9bb76ff89bed94` |
| DeskPro Rev N.1 | `cccafc75836ec7f4e28087c8fd6fa6682e853f4d97d1c62723761aa8ef535d94` |
| LTE/286 B.1     | `3ec59036300f4ee14d64c7521ec78a79b325e989d4d4686962237df12d286e3a` |
| LTE/286 B.3     | `a05e25b1fe51ac7b48632ae32fe8de48e05b34d34345b725bb312a9bb7670d36` |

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
| ABI 3 release identity | `pcx86-emucat-abi3-b5g5b1`, construction `[1, 2]`                                                                 |
| Archive                | `pcx86-emucat-abi3-b5g5b1.tar`, 720,896 bytes, `2182cde80f6919abc89323859d464eaf1434968fdbb9ed3637e203c3627a83ca` |
| Manifest               | `5e02b8308fb5cad335501af075be0e02dc506b8d2c90d4dce3ce1ceaa9127aed`                                                |
| Construction profile   | `84b4a14f13772417559701f3ffe4fdd3ec166b3d00d8d6df8eb610b65facb1d6`, unchanged                                     |

The production build reproduced byte-for-byte in two independent Windows staging directories.
ABI 2 remains unchanged. A runtime transition must revalidate all 44 historical scopes
against the new archive, using the existing evidence workflow (8 firmware observations,
8 bootstraps, 28 L3 guests). An unchanged profile does not make old archive reviews portable.
No private BIOS, guest media, or qualification package belongs in Git or the runtime archive.

The exact archive passed all 44 scopes. The independent evidence verifier checked their exact
identities and created a new 46,516-byte `qualification-review.json` (SHA-256
`65b4a851e182842364722e489e9cf210cb15b20a8a75b7300da43b7e03772edb`).
The populated disposable dry run found zero conflicts, 16 Experimental and 28 Validated,
with unchanged membership impact `edbd550661a3bf66d50e16b4b67e58e44c5e805c8350f18e63cf2ff6f4eeb1e3`.
No catalog imports, new membership, Firmware Library consolidation, or cumulative bundle is
necessary on a reconciled schema-0041 host. This qualification is runtime-scoped; the
replay used a recorded working-source snapshot, not an application deployment verification.

On the exact candidate archive, the PCjs compiled Chromium suite passed 58 checks, including
real IBM Diagnostics 2.00 and COMPAQ SETUP 5.05 on existing CGA construction v1 and v2.
The COMPAQ guest retained the reviewed width and the other encoded width replayed without
changing the native hardware values. The trial does not enroll other COMPAQ firmware.

A separate compiled Chromium probe ran four fresh frames each for IBM EGA and VGA. The real
Diagnostics floppy set the marker. In a fresh frame, the captured record replayed byte-for-byte
both with Diagnostics and without it. A matched no-record, no-Diagnostics start captured
Initial (`null`). Both used US84, 640 KiB conventional + 384 KiB extended, two 1200 KiB drives,
and the Type 2 disk (`615/4/17/512`). Native video stayed in mode 3 with distinct EGA and VGA
adapters, and floppy/HDD CMOS encodings stayed `0x22`/`0x20`. This is direct guest evidence for
the field, not by itself a check of OPFS, Server restoration, or POST text.

### Windows guest recipe

Use the [existing private diagnostic preparation](../b5c/b5c1-web-to-local-handover.md#8-private-test-inputs),
the approved B5g.5b Firmware Library corpus, the production-shaped runtime archive and its
independently verified pin, rebuilt web assets, loopback TLS, Chromium, and disposable
MariaDB. The stock [generated Workbench test](../../../apps/api/e2e/generated-machine.e2e.test.ts)
uses the run's ordinary `EMUCAT_B5G3_RUNTIME_ARCHIVE`, `EMUCAT_B5G3_RUNTIME_PIN`,
`EMUCAT_FIRMWARE_TEST_BUNDLE`, and private DOS inputs. For the NVRAM lane set:

```powershell
$env:EMUCAT_B5G5B1_IBM_DIAGNOSTICS_RAW = $VerifiedPrivateIbmDiagnosticsRaw
$env:EMUCAT_B5G5B_CASES = 'ibm-at-cga,ibm-at-cga/ega,ibm-at-cga/vga,ibm-at-cga/vga/mixed'
pnpm --filter @emucat/api exec vitest run --config e2e/vitest.config.ts e2e/generated-machine.e2e.test.ts --disableConsoleIntercept
```

The read-only observer is an original test guest, not a saved RTC/CMOS dump. It complements
IBM Diagnostics and DOS. The test compares the live guest marker and unchanged
hardware-derived CMOS fields against the same VM's Initial control and will not acknowledge
F1 on a restored boot. A successful record or API response alone is not a pass.

## Operator boundary and acceptance checklist

Start only with the delivered verified EmuCat SHA and that release's private review package.
Never reuse the older package or install the artifact by overriding runtime paths. From schema
0041 with the expected catalog receipt: retain the previous ABI 2 and ABI 3
archives, app images, and allowlist entries. Confirm the configured distinct MARS and MOON
origins and managed runtime overlays with `emucatctl status --json` before and after the
single owner CLI update. The installed tool runs its own manifest verifier: refresh it
with `sudo bash deploy/bin/emucatctl install` from the exact approved source export
before the update, not by manually replacing files under `/opt/emucat/tooling`. A
qualification package requires the exact package flags and admin
authentication, not frontend **Apply update**. On MOON, add the new digest only if the
effective doubu1 allowlist requires it: preserve all rollback digests, the six-file pattern,
upstream, method restrictions, CSP and CORS; back up the vhost, validate with `nginx -t`, then
reload. Follow the [existing infrastructure procedure](../production-consolidation/03-production-infrastructure-changes.md#runtime-and-doubu1-nginx).
If the installation still needs a schema/storage transition, reconcile separately and use
`--restore-image mariadb:10.11.14` when that is the actual MOON MariaDB version. For a
schema-compatible rollback use the retained verified pre-update app/runtime pair through
`emucatctl rollback-app`, not a manual runtime swap or schema downgrade.

On Windows, verify the exact `origin/develop` candidate, the package and the separately
published runtime. `$Review` is the absolute private `qualification-review.json` path;
`$Approved` is the delivered full EmuCat SHA and `$Mars` the existing trusted SSH destination.

```powershell
git fetch origin develop
if ($LASTEXITCODE -ne 0 -or (git rev-parse origin/develop) -cne $Approved) { throw 'Unexpected develop head' }
$Release = git show "${Approved}:deploy/release-qualification.json" | ConvertFrom-Json
if ((Get-FileHash -LiteralPath $Review -Algorithm SHA256).Hash -ine $Release.packageSha256) {
    throw 'Wrong qualification package'
}
scp.exe -o StrictHostKeyChecking=yes $Review "${Mars}:b5g5b1-qualification-review.json"
if ($LASTEXITCODE -ne 0) { throw 'Private transfer failed' }
```

On MARS (or MOON after owner promotion), use an exact approved checkout of the matching
branch. The host needs Node 22+, Git, Docker with BuildKit/Compose v2, and the existing
deployment and MariaDB client tools. From that checkout:

```bash
set -euo pipefail
[[ $(git rev-parse HEAD) == "$APPROVED" ]]
Ctl=/opt/emucat/tooling/bin/emucatctl
sudo "$Ctl" status --json
sha=65b4a851e182842364722e489e9cf210cb15b20a8a75b7300da43b7e03772edb
Package=$HOME/b5g5b1-qualification-review.json
printf '%s  %s\n' "$sha" "$Package" | sha256sum --check
chmod 600 "$Package"
sudo bash deploy/bin/emucatctl install
sudo "$Ctl" update --expect "$APPROVED" --qualification-package "$Package" --admin "$ADMIN"
sudo "$Ctl" status --json
```

Set `APPROVED` and `ADMIN` explicitly and reconcile a mismatched baseline before starting.
Run the owner checks on MARS; only then use the guarded Windows fast-forward promotion
in the [B5g.5b runbook](b5g5b-rollout.md#windows-powershell-promotion-after-owner-acceptance),
with the delivered candidate and confirmed prior `main`. On MOON verify the same review
hash before its separate transfer and managed CLI update. Save each preflight SHA for rollback.
For an interrupted update use the recorded operation and original flags/package with `--resume`.

The expected ABI 3 public origins are `https://emucat-runtime-abi3-test.dfri.info` on
MARS and `https://emucat-runtime-abi3.dfri.info` on MOON. Read-only preflight returned
HTTP 200 and immutable cache headers for the R2 `runtime.html` on both origins, with
`frame-ancestors` naming the respective application and no permissive CORS header.
Both returned 404 for the unpublished candidate manifest. These checks do not prove
the future Nginx allowlist or deployment; there was no live change.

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
