# Experimental validation and reproduction

## What ran

Everything ran on Windows with Node 22.22.3, pnpm 12.10.1 and separate loopback/scratch contexts; the bridge probe used Chromium 141.0.7390.37. The exact owner media were read into fresh in-memory buffers. HDD tests used a zero-filled 49,090,560-byte private buffer, never a master. Guest screens and ROM/media bytes are not included in this report or Git. Screen hashes identify local observations, not golden assertions; timing and cursor/RTC may change them.

| Lane                                                   | Observed result and boundary                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Upstream merged parent and B5c.2 fork native modules   | 60 component cases using exact Git objects, 3 physical capacities × 10 media lengths × 2 revisions. Both matched: 360 bays mount the 40-cylinder group only; both 80-cylinder bays mount the tested standard RAW group including 1,440/1,680/1,840/2,880. Disk 1 sector 18 read byte-for-byte from the native disk object in 1,200 and 1,440; physical 15/18 SPT remained unchanged; unload cleared mount and asserted change. This exercises the real Disk/FDC methods with a stub for drive type, not guest BIOS, head stepping, usable physical media, filesystem, or the full public site.                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Stock PCx86 guest with original EGA 2 MiB / Rev E XML  | The fork's checked-in stock 2.30 bundle (`7c01854bed7202f96d82acad2a009bbd95f8d2b8cd8aa58e95a7eb5b4de99c1e`) and both captured 2.32 code artifacts booted the exact same original Disk 1 and reached FASTART's country/keyboard selection, with **unchanged 1,200/1,200** and blank COMPAQ type-5 HDD. The three observed screenshots matched `ada02d46d1cb7bcffbf8353e935267bfe22a50595ce7e20728737790bee6012b`. This is real guest boot and application execution with **explicit local RAW path**, not a live session using the website's remote catalog media.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Both pinned release archives                           | Verification passed against pins: ABI 2 manifest/runtime files (seven), ABI 3 (six). ABI 2 guest execution with these originals was not attempted; no published ABI 2 configuration admits them.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Exact EGA 2 MiB with ABI 3 B5c.2                       | A1,440 at initialize returned `media-geometry` with `terminal=true`; clean init reported A/B 1,200 and CMOS floppy byte `22h`, HDD type byte `50h`. A/B 1,440 exchange returned `media-geometry`, `terminal=false`; the previous 720 writable scratch on A remained selected and could be ejected. No guest write to that scratch was attempted.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Exact VGA 4 MiB with ABI 3 B5c.2                       | Reported A/B 1,440 and CMOS `44h`, HDD type `50h`; Disk 1 booted with a blank type-5 HDD present. Boot screen showed HIMEM and COMPAQ MS-DOS 5.00; FASTART 5.00 ran and reached the **Welcome** method selection. Observed screen SHA-256 `942252db4da40e95393df2f148e5c1c0411f981539ebbaf177f558df25664617` (HIMEM), `97c8fe15e0e0fecd7c108e7b2c4dcd037fa89e3d197d101bb53dab4bc494774a` (FASTART title), `ceb4bcb657db57741997419a13ee2adf2d54ab5376ef8cc12096bd2bb44296d6` (Welcome). Disks 2–4 inserted/ejected on B before Start; replacement B while running was permitted. This proves Disk 1 guest filesystem/boot reads, not guest reads from every disk.                                                                                                                                                                                                                                                                                                                                                                                           |
| Separate exact VGA Disk 2 shell and writable media run | Disk 2 booted to DOS; accepted the date/time prompts with Enter. `DIR A:` listed Disk 2 (51 visible files); `DIR B:` after genuine exchanges listed Disk 1 (6), Disk 3 (36) and Disk 4 (16). `COPY A:\COMMAND.COM NUL` reported one file copied. A new synthetic FAT12 1,440 scratch on B accepted `ECHO` redirection and guest `TYPE` read back `b5f`; Stop and terminal `capture` returned its changed RAW buffer, and the script independently parsed the FAT12 root and verified that string in the named scratch's data sector. Screen SHA-256s: D1 `556e98679f1e8e3b8f5fee0118d802c4173c55e8d296d7ea368ef6b46824984c`, D2 `fbfc9c89622113cdf48126c426482a975acd844f5345730e41b8a6f3e8577f8b`, D3 `77ef8f6434047e801c55eb5ce7449c2ed79ff24ed3f28588ebf6daa04fbae515`, D4 `5eafb733705176f40309ac5ce6edbf0d134af40c6a332fd9bb55253d7c1705a1`, file read `c76a6506fa281d31c7547551c8e2c4a43e0664d0123ad1dc8492d531439716cc`, scratch `8fc4ac8a33b05ff0bf5ae5da81522496676cc009240536178eafb665da2b8e02`. This is not a Workbench Local/Server/Both save. |
| Installer and cold HDD boot                            | Attempted keyboard navigation after Welcome on the disposable HDD. The captured follow-on was FASTART's instruction-session caution, not an installer copy or partition stage (`8a96a5501593b2b899013bd206c947dba91d42dbd5fce21bab342418e1f3a324`). This is an incomplete UI experiment, not evidence that the installer cannot install. The successful directory/write lane used the separate Disk 2 DOS boot, not an installed HDD. No full installation or cold HDD restart claimed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| App tests in isolation                                 | `pnpm --filter @emucat/api exec vitest run test/pcx86-construction.test.ts test/browser-software-library.test.ts`: **27 passed** on disposable MariaDB 10.11.14. A first run without a test DB and another against 10.6 failed before Software Library tests (`ECONNREFUSED`, then unsupported `UUID`); no production service was used. `pnpm --filter @emucat/web exec vitest run test/workbench-media-browser.test.tsx`: **16 passed**. `pnpm --filter @emucat/web test:browser e2e/workbench-media-browser.browser.test.ts`: **4 passed** with the real Workbench bundle and isolated browser fixtures. `node --test deploy/test/browser-runtime.test.mjs`: **6 passed**, optional preview test skipped. These are not a single authenticated Workbench-to-PCjs 5.00A guest run.                                                                                                                                                                                                                                                                         |

The inventory compiler was also run afresh: 109 exact XML roots matched the proposal's status and all 88 projected digests matched. This assessment does not infer a live MARS failure or an installation limit from fixed-timing keys. No EmuCat live instance was connected.

## Reproduce

Prerequisites: the EmuCat checkout containing this report (assessed source baseline `2652a915d6e4086d8a4c472846cb0b2e8669f433`), existing workspace dependencies, Node 22 and pnpm, Git, `gh`, Windows `tar`, local Edge or an explicit Chromium executable, the attached fork Git objects, the verified private B3 package + B5.5 construction proposal + B5c.1 review, and the four originals in a private path. Read [ADR 0071](../../decisions/0071-separate-technical-development-and-licensing.md). Do not transfer the private packages, media or captures to GitHub. All relative paths below start at the EmuCat root.

```powershell
git status --short --branch
node --version
pnpm --version
$Fork = 'C:\Users\david\src\pcjs'                 # existing read-only object store
$Media = 'C:\path\to\the\four\original\images'    # name patterns listed in the case study
$B3 = Join-Path $env:LOCALAPPDATA 'EmuCat\ProductionCatalogRecovery-20261213\b3-pcjs-hardware-7461b71-complete.json'
$Proposal = Join-Path $env:LOCALAPPDATA 'EmuCat\ProductionCatalogRecovery-20261213\mars-construction-proposal.json'
$Review = Join-Path $env:LOCALAPPDATA 'EmuCat\B5c1-Release\b5c1-qualification-review.json'
$Lab = Join-Path $env:TEMP ('emucat-b5f-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $Lab -ErrorAction Stop | Out-Null
$Abi3 = Join-Path $Lab 'pcx86-emucat-abi3-b5c2.tar'
$Abi2 = Join-Path $Lab 'pcx86-emucat-b4.tar'
gh release download pcx86-emucat-abi3-b5c2 -R davidfriscia/pcjs -p '*.tar' -D $Lab
if ($LASTEXITCODE) { throw 'ABI3 download failed' }
gh release download pcx86-emucat-b4 -R davidfriscia/pcjs -p '*.tar' -D $Lab
if ($LASTEXITCODE) { throw 'ABI2 download failed' }
Get-FileHash -LiteralPath $Abi2, $Abi3, $B3, $Proposal, $Review
```

Compare releases with the two checked-in pins and the [identities table](pcjs-floppy-capability-assessment.md#code-and-publication-identities). B3 package SHA-256 `84d5a66f55d34b58f03eeff946f68d636610b0d7740b7ee2db8220b17cbee080`, proposal `d167366b2b8955ff26527e77bf420668acf7b72721af5afb6d4a8995682c9d55`, B5c.1 review `6ed4e3086a08282e704f044ac0b3c7ec787f84a4a3c11b122259791cd8411964`. To use the exact B5c.2 review instead, use the SHA-256 specified in the [B5c.2 report](../b5c/b5c2-deskpro-expansion-report.md#exact-qualification-package). Do not use a different local package under the same name.

```powershell
# Verify before extracting the public code archive.
@'
import {readFileSync} from "node:fs";
import {validatePin, verifyBundle} from "./deploy/bin/browser-runtime.mjs";
const pins = ["deploy/browser-runtime-pin.json", "deploy/browser-construction-runtime-pin.json"];
for (const [index, path] of process.argv.slice(2).entries()) {
  const pin = validatePin(JSON.parse(readFileSync(pins[index], "utf8")));
  console.log([...verifyBundle(readFileSync(path), pin).keys()]);
}
'@ | node --input-type=module - $Abi2 $Abi3
if ($LASTEXITCODE) { throw 'Runtime verification failed' }
tar -xf $Abi3 -C $Lab manifest.json
if ($LASTEXITCODE) { throw 'Manifest extraction failed' }
$Manifest = Join-Path $Lab 'manifest.json'
pnpm --filter @emucat/api exec tsx '..\..\docs\browser-emulation\b5f\inspect-media.ts' $Media
if ($LASTEXITCODE) { throw 'Original image inspection failed' }
$Csv = pnpm --filter @emucat/api exec tsx '..\..\docs\browser-emulation\b5f\catalog-census.mjs' $B3 $Proposal $Manifest $Review
if ($LASTEXITCODE) { throw 'Census failed' }
[IO.File]::WriteAllText((Join-Path $Lab 'census.csv'), (($Csv -join "`n") + "`n"), [Text.UTF8Encoding]::new($false))
pnpm --filter @emucat/api exec tsx src/browser-construction/cli.ts --git $Fork --revision 7461b71afee6af4ff997d65602ef33b9d9ad28f4 --compiler 1.0.0 --inventory '..\..\docs\browser-emulation\assessments\b4-r1\native-coverage.csv'
```

The Git staging step copies **only code** from two known revisions. It does not check out or alter the fork:

```powershell
$Upstream = Join-Path $Lab 'upstream'
$PinnedFork = Join-Path $Lab 'fork'
foreach ($Pair in @(
  @{ Path = $Upstream; Commit = '0db53d60c88d0f1483b8745dde4abf541bd55074' },
  @{ Path = $PinnedFork; Commit = '36f55c30a791f3260c77ba0c55698a70097c4552' }
)) {
  New-Item -ItemType Directory -Path $Pair.Path -ErrorAction Stop | Out-Null
  $CodeTar = "$($Pair.Path).tar"
  git -C $Fork archive --format=tar "--output=$CodeTar" $Pair.Commit package.json machines/modules/v2 machines/pcx86/modules/v2
  if ($LASTEXITCODE) { throw 'Missing committed PCjs input' }
  tar -xf $CodeTar -C $Pair.Path
  if ($LASTEXITCODE) { throw 'Staging failed' }
}
node .\docs\browser-emulation\b5f\probe-native.mjs $Upstream $PinnedFork (Join-Path $Media 'COMPAQ-DOS500-REVA-DISK1.img')
if ($LASTEXITCODE) { throw 'Native component probe failed' }
$Screens = Join-Path $Lab 'screens'
New-Item -ItemType Directory -Path $Screens -ErrorAction Stop | Out-Null
# Set EMUCAT_BROWSER_PATH if not using local Microsoft Edge.
pnpm --filter @emucat/api exec tsx '..\..\docs\browser-emulation\b5f\probe-abi3.mjs' $Abi3 $B3 $Proposal $Media $Screens
if ($LASTEXITCODE) { throw 'ABI3 probe failed' }
```

The bridge probe serves code only on an isolated loopback origin, sends ROMs and media through the versioned port, retains no browser profile, exits with no persisted master, and never writes an original. Inspect the private PNGs before asserting any guest result. `EMUCAT_B5F_MODE=disk2-shell` opts into a separate Disk 2 boot/directory observation attempt; supply a fresh screenshot directory, then clear the environment variable. The script's timing is not a substitute for interacting with a particular POST/installer prompt.

For regular API tests, use a **new disposable MariaDB 10.11.14** (the exact lab version, not 10.6 or a deployed DB). The native Windows distribution's `mariadb-install-db.exe --datadir=... --password=...` can initialize a fresh child directory of `$Lab` **without** `--service`. Run `mariadbd.exe --no-defaults --datadir=... --bind-address=127.0.0.1 --port=...` on a free loopback port. Export its `DB_HOST=127.0.0.1`, `DB_PORT` and disposable `MARIADB_ROOT_PASSWORD`, wait for `mariadb-admin ... ping`, then run the test selectors in the table. Use the same `mariadb-admin` connection to shut it down (or stop only the captured test PID), and remove the three temporary environment variables and `MYSQL_PWD` if used. Do not initialize a data directory belonging to MariaDB installed as a service.

For a complete local Workbench guest test, use a disposable private instance with an isolated account, copies of the input media, separately published **existing exact** B5c.2 review, and the pinned runtime origin. The [existing Chromium E2E](../../../apps/api/e2e/browser-construction.e2e.test.ts) documents the Docker runtime origin/TLS and fixture prerequisites; its `EMUCAT_B5C2_COMPAQ_MEDIA` switch is **3.31D**, not the 5.00A images. Do not replace its hash-pinned fixtures. Use a fresh interactive Workbench VM to do the following instead:

1. Select the VGA 4 MiB exact tuple, confirm its launch reports A/B 1,440, and attach its blank type-5 HDD. Register and publish private copies of all four original disks using the standard Software Library workflow. Check each local hash first.
2. Insert Disk 1 in A and boot. If the real BIOS displays a setup/F1 warning, record it and follow its on-screen prompt. Confirm `COMPAQ MS-DOS 5.00`, then FASTART. In a separate no-install run, exit to DOS by the actual guest prompts (not a timed key sequence). Insert Disks 2–4 in B one at a time; compare `DIR B:` to local filesystem metadata and read a named file or copy it to a disposable disk. Record displayed volumes and file sizes; the dropdown name is not evidence.
3. Use a separate blank personal scratch disk to write a marker, eject/reinsert and verify it. Use Local/Server/Both only after Stop, keep original library files unmodified, and report precisely which destination committed.
4. In a fresh VM attach another blank type-5 HDD, choose **Use Automatic method** in FASTART using the UI, follow partition/format/restart and each disk prompt. After it reports completion, eject floppies, Stop/capture, explicitly Save one destination as appropriate, reopen cold from that destination with no floppy, and verify a filesystem marker on C. Record the first uncompleted stage rather than clicking through warnings silently.

For the stock comparison, this local replay serves only the allowlisted committed XML/firmware and code plus an isolated local RAW request. It uses no remote media request, profile state or HDD master. `$Stock232` can be the exact upstream Git-object JavaScript below or an observed public-site response with one of the recorded digests; the helper refuses unrecognized bytes. Keep the 1,200/1,200 topology and type-5 HDD:

```powershell
$Disk1 = Join-Path $Media 'COMPAQ-DOS500-REVA-DISK1.img'
$Stock232 = Join-Path $Lab 'stock232.js'
curl.exe -fsSL 'https://raw.githubusercontent.com/jeffpar/pcjs/f8fed34121fad34797540138c85d4349b8ec2f2f/machines/pcx86/releases/2.32/pcx86.js' -o $Stock232
if ($LASTEXITCODE) { throw 'Code download failed' }
$Stock230Screens = Join-Path $Lab 'stock230'
$Stock232Screens = Join-Path $Lab 'stock232'
New-Item -ItemType Directory -Path $Stock230Screens, $Stock232Screens -ErrorAction Stop | Out-Null
node .\docs\browser-emulation\b5f\probe-stock.mjs $Fork 36f55c30a791f3260c77ba0c55698a70097c4552 $Disk1 $Stock230Screens
if ($LASTEXITCODE) { throw 'Stock 2.30 replay failed' }
node .\docs\browser-emulation\b5f\probe-stock.mjs $Fork 0db53d60c88d0f1483b8745dde4abf541bd55074 $Disk1 $Stock232Screens $Stock232
if ($LASTEXITCODE) { throw 'Stock 2.32 replay failed' }
```

Inspect the guest screen, not just the fact that loopback served the file. The online [exact page](https://www.pcjs.org/software/pcx86/sys/dos/compaq/5.00/) uses named catalog lookup instead; the private replay deliberately substitutes only that media source and the list, not the hardware. Never serve local firmware outside loopback.

On completion, close the lab browsers and stop the specific disposable database/runtime processes you started. Remove **only** the exact newly created `$Lab` directory (or retain it privately for comparison); untouched paths are `$Fork`, `$Media`, existing B3/B5 evidence, the source checkout, and all host deployment files.

## Owner-side verification without changing MARS

Use the existing authenticated owner UI and DevTools Network, not a database write or runtime repin. Omit cookies, tokens, blobs and private paths from any report:

1. Record the running build from the existing managed `emucatctl status --json` (read-only), the runtime release/archive/profile digest in authenticated launch metadata, and the browser console/error text. Do not restart or deploy.
2. On Creator compare the matching EGA and VGA 4 MiB candidates. Inspect the existing authenticated `GET /api/v1/browser/configurations` response for `profileId`, revision, `tupleId`, `construction.definitionDigest`, `floppyBays`, `qualification` and `reasons`. If the VGA tuple is missing or pending, diagnose publication/firmware and the runtime-profile review, not floppy size.
3. For an **existing** relevant VM, without inserting/writing/saving, inspect `GET /api/v1/browser/vms/pcjs/<encoded-vm-name>/launch` and `/library`. Compare each source image's `geometry`, `size`, `sha256`, `availability` and `compatibleDrives`; note any failed request's status/error code in the original trace. Expected EGA `[]`, VGA `[0,1]`; an intact 1,440 launch plus `modified`, `missing` or `unrecognized` media directs investigation to filesystem reconciliation. If compatible listing and authorized read succeed but an existing recorded exchange was refused, capture the bridge code and preceding state/motor status.
