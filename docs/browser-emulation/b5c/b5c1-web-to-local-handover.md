# B5c.1 — Web-to-local development handover

## 1. Executive summary

B5c.1 adds selective, per-VM CMOS/NVRAM persistence for two reviewed PCx86 ABI 3 bindings. The
owner accepted the proof of concept, narrow firmware policy, cold boot, and explicit B5 Local
(OPFS), Server (MariaDB) and Both behavior. The source candidate, tests and reproduction tools
are preserved on separate branches. Disposable Chromium proved both real Setup paths and a
fresh cold boot using a MariaDB-restored COMPAQ record. The
[completion report](b5c1-non-volatile-state-persistence-completion-report.md) records the original
evidence and limitations.

**Not completed or deployable.** No production `pcx86-emucat-abi3-b5c1` artifact exists; Windows
builds, artifact-scoped qualification, matched application/runtime end-to-end verification and
release integration remain. The prior Web session lacked the Windows production toolchain and
its signer rejected the project's definitive commit identity. The owner allowed the Web
identity only to preserve the candidate; the release will be prepared locally. Do not deploy
either handover branch or treat this document as deployment authorization.

## 2. Repository transfer manifest

| Material                                                        | Original base / parent                                               | Exact transfer ref and HEAD                                                                                                                                                                                                                  |
| --------------------------------------------------------------- | -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [EmuCat](https://github.com/davidfriscia/emucat) implementation | `48b5590cadd23375e7c94631b277669144c8b98e`                           | [`handover/b5c1-nvram-emucat`](https://github.com/davidfriscia/emucat/tree/handover/b5c1-nvram-emucat), [`9bf88688b8ea754407e0779219a5e9c9ce3eae77`](https://github.com/davidfriscia/emucat/commit/9bf88688b8ea754407e0779219a5e9c9ce3eae77) |
| [PCjs](https://github.com/davidfriscia/pcjs) implementation     | `2aecac98c856c9de56567b8a1e8ffee1f9bcf906` (published b41)           | [`handover/b5c1-nvram-pcx86`](https://github.com/davidfriscia/pcjs/tree/handover/b5c1-nvram-pcx86), [`a2d2cb21517dc1e40c66de591a982c71d643b518`](https://github.com/davidfriscia/pcjs/commit/a2d2cb21517dc1e40c66de591a982c71d643b518)       |
| EmuCat docs only                                                | Pre-handover `develop` at `48b5590cadd23375e7c94631b277669144c8b98e` | `develop`; the exact docs commit is `git log -1 --format=%H origin/develop -- docs/browser-emulation/b5c/b5c1-web-to-local-handover.md`. The document cannot contain its own commit hash.                                                    |

Each implementation ref is exactly one commit ahead of its listed parent: “Preserve EmuCat
NVRAM candidate and diagnostics for local handover” and “Preserve PCx86 ABI 3 NVRAM candidate
for local handover.” The original candidate files match the checked transfer patches; the
additions are diagnostics, documentation and report relocation. Exact fetches produce clean
worktrees; all necessary changes are tracked. There is no dependence on an earlier session,
unmerged scratch worktree, or unstaged file. `develop` before the handover differed from the
owner's production baseline `b8961a58b64de734e4868b9a0b0b90353682af09` only by the B5c.0
assessment. PCjs `develop` was `77410adf2885719b938f63b6e64fe5fd6340ac0c`, not the runtime base.
For content checks the two transfer trees are EmuCat `ed7e02130281a1762296ca4a842dacde8d610a96`
and PCjs `de219cdf8a9390f3bbabd188ffa799a24e0e0571`.

**Transfer commit identity:** author `davidfriscia <1741164+davidfriscia@users.noreply.github.com>`;
committer `GitHub <noreply@github.com>`. The Copilot Web platform signed the commits; GitHub
reported `verification.verified=true`, `reason=valid` for both implementation transfers. Check
the docs commit's author, committer and verification with the same GitHub commit API. A
definitive attempt with `david <davidfriscia@gmail.com>` was rejected by the Web signer. The
original intermediate PCjs commit `ce4b34940c67f051ba1c140961675742d597ad8b` was not published;
its changes and all subsequent tracked edits are included in the new single transfer commit.
Use the project identity for **both** author and committer on definitive Windows commits.

**Recovery inventory:** the Web EmuCat checkout was based on `develop` with the candidate staged,
including originally new contract, store, migration, UI-support module and report files. The PCjs
source was spread across a local intermediate commit and edits to `build.mjs`, `abi3/package.mjs`
and `abi3/browser.test.mjs`; an abandoned second worktree had an incomplete staged subset.
Transfer included the complete fork diff, not that subset. Existing fork guest and codec tests
were preserved. The temporary fixture generator and SQL recovery script were made portable
and checked in on the EmuCat implementation branch. The initial instrumented probe and guest
transcripts are represented by the bounded evidence in §5 and the completion report; the
repeatable acceptance path is the tracked isolated bridge suite, not the old ad-hoc probe.
The b41 archives are independently downloadable; unpublished instrumented JVM/Gulp builds,
OPFS/browser contexts, local databases, RAW disks, temporary patches and caches are not required
inputs. Firmware and Diagnostics fixtures must be reconstructed privately (§8); neither their
bytes nor the private test bundles were published. No owner/config data, secrets or credentials
are part of the transfer.

## 3. Accepted architecture

- NVRAM is small per-VM persistent data, independent of disks, with the stable VM storage UUID
  and exact construction/firmware identity. Immutable machine topology is authoritative.
- Only reviewed battery-backed values are captured. Restore applies them before first guest
  execution during a true cold start. CPU, RAM, controllers, timer latches and execution state
  are not persisted. The host seeds the RTC; there is no clock offset or full machine snapshot.
- Stop retains a verified in-memory record. No autosave or guest live writeback. Explicit
  Local, Server and Both saves independently retain receipts, check revisions, and retry only
  the unresolved destination. Disk operations and NVRAM saves are independent.
- Local uses application-origin OPFS and the existing deployment/account isolation and Web Locks.
  Server uses owner-only MariaDB current state and bounded technical receipts, not files or
  selectable history. Revisioned Initial tombstones prevent stale overwrite; a tombstone versus
  another nonempty copy requires explicit source choice. Unavailable is not absent.
- ABI 3 stays ABI 3 with authenticated additive capability; b41 and ABI 2 remain disk-only.
  Read [ADRs 0067–0073](../../decisions/README.md), especially 0069, 0070, 0071 and 0072.

## 4. Implementation map

| Area                | Files and entry points                                                                                                                                                                               | Dependencies, tests and boundaries                                                                                                                                                                                                                            |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PCjs codec          | `tools/emucat-runtime/abi3/nvram.mjs`: `nvramHooks`, `nvramDigest`, `nvramCodec`                                                                                                                     | Uses native `abCMOSData` and `updateCMOSChecksum`; `abi3/nvram.test.mjs` exercises masks, integrity, RTC and compatibility.                                                                                                                                   |
| Native integration  | `tools/emucat-runtime/engine-hooks.js`: `operate`; `construction/registry.js`: `initializeConstruction`, `execute('start')`, `execute('capture')`                                                    | Uses `Computer.RESUME_NONE`, native powered-device order, stopped CPU and media checks; `abi3/browser.test.mjs` runs exact private guest and isolation tests. Warm/native Reset is not the battery Reset UI.                                                  |
| Bridge and manifest | PCjs `abi3/bridge.js`, `abi3/contract.mjs`, generated `abi3/{protocol,manifest}.schema.json`, `abi3/package.mjs`, `build.mjs`                                                                        | Strict schema and inherited origin/MessagePort correlation; supported launch advertises `nvramCodec`, terminal result includes optional NVRAM. `abi3/contract.test.mjs` compares live and exported schemas. No production guard was changed to accept Linux.  |
| Shared contracts    | EmuCat `packages/contracts/src/browser-nvram.ts`: `browserNvramTarget`, `nvramDigestInput`, `verifyBrowserNvram`; `browser-workbench.ts`, `index.ts`, `pcx86-abi3-protocol.schema.json`              | Application independently checks binding and SHA-256. Keep the fork protocol and manifest schema synchronized.                                                                                                                                                |
| Runtime adapter     | EmuCat `apps/web/src/workbench/pcx86-abi3-adapter.ts`: `initialize`, `captureStable`; `adapter.ts`; unchanged `pcx86-abi3-transport.ts`                                                              | Uses pin-derived capability, verifies runtime reply and target; ABI 2/unsupported launches see no NVRAM. `test/pcx86-abi3-transport.test.ts`.                                                                                                                 |
| API                 | EmuCat `apps/api/src/routes/browser-workbench.ts`: `buildLaunch`, `authorizeNvram`, GET/PUT `/vms/:emulatorType/:vmName/nvram/:id` under `/api/v1/browser`; `apps/web/src/api.ts`                    | Existing session, same-origin and CSRF path; Server persistence feature flag; exact VM ID and capped JSON. Candidate tests check unauthorized and unsupported paths; successful full paired endpoint still needs acceptance.                                  |
| Server store / DB   | EmuCat `apps/api/src/browser-workbench/browser-nvram.ts`: `BrowserNvramStore.current/save`; `apps/api/migrations/0033_browser_nvram.sql`                                                             | MariaDB row lock, CAS, one current record, at most eight receipts, tombstone, bounded JSON and FK cascade. `test/browser-persistence.test.ts`, `test/migrations.test.ts`.                                                                                     |
| Local store         | EmuCat `apps/web/src/workbench/local-media.ts`: `LocalMediaRepository.discoverNvram/saveNvram/recoverNvram`                                                                                          | Isolated `nv-<uuid>` directory, two manifest slots, existing ledger and Web Locks, bounded SHA-verified recovery; Chromium `e2e/browser-local-media.browser.test.ts`. No RAW/CHS representation.                                                              |
| Workbench           | EmuCat `apps/web/src/workbench/{nvram.ts,session.ts,StorageTools.tsx,Workbench.tsx}`: `resolveNvram`, `useWorkbenchSession`, `NvramStorage`                                                          | Uses retained in-memory state, explicit source review/reset/save and independent destination retries. `test/workbench-media-session.test.tsx` covers diskless, partial, retry and reset controls.                                                             |
| Deploy and backup   | EmuCat `apps/api/src/browser-workbench/construction-runtime.ts`, `deploy/bin/pcx86-abi3/manifest.schema.json`, `deploy/test/browser-runtime.test.mjs`; existing `deploy/bin/emucatctl` full SQL dump | The new schema is additive; deployed pin is unchanged. Matched tooling reinstall is a future release step. `apps/api/scripts/b5c1-check-nvram-sql-recovery.mjs` verifies disposable SQL dump/restore and receipt; no NVRAM directory or extra backup archive. |
| Private inputs      | EmuCat `apps/api/scripts/b5c1-prepare-nvram-fixtures.mjs`; fork `tools/emucat-runtime/abi3/b5c1-handover.md`                                                                                         | Compiler pinned to original Git source; validates both exact decoded firmware hashes and floppy SHA; output lives outside both repositories.                                                                                                                  |

## 5. Proof of concept evidence

Both exact construction definitions came from `davidfriscia/pcjs` source
`7461b71afee6af4ff997d65602ef33b9d9ad28f4` using EmuCat compiler `1.0.0`. They each use 640 KiB
conventional RAM, CGA, and 0 KiB reported extended RAM:

| Hardware                     | Membership                                                           | Exact construction / primary disk                                                                           |
| ---------------------------- | -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| COMPAQ DeskPro 386 Rev F CGA | `profile-27f08fa4880680c89bbc` / `1` / `config-9079d37a7a78cdae6827` | `b9dab88ea3768d788dbac6feaa95b29f1610291742b0fc7e8fdcab99cdb46b2f`; type 5 `940/6/17/512`, 49,090,560 bytes |
| IBM AT 5170 Rev 3 CGA        | `profile-6164601f9f3fc04e21cd` / `1` / `config-5a2e2e047c85384d3669` | `ccef5f4323bb5d3f77800af5fa0df98bf801d1c5ab51d9c89c0bdb7c02e1d398`; type 2 `615/4/17/512`, 21,411,840 bytes |

| Checkpoint                                     | COMPAQ                                                                                                                                                                                               | IBM                                                                                                                             |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Initial construction                           | `10h=22h`, `12h=50h`, stored/calculated `00B3h`                                                                                                                                                      | `10h=22h`, `12h=20h`, stored/calculated `00A3h`                                                                                 |
| Before first instruction after native power-on | `14h=41h`, `15h..16h=80h,02h`, sum `0135h`                                                                                                                                                           | `14h=61h`, `15h..16h=80h,02h`, sum `0125h`                                                                                      |
| Default POST / guest                           | 162, `0Eh=20h`, still `0135h`; F1 reached Diagnostics                                                                                                                                                | Diagnostics automatically entered Setup with `33h=FFh` initially                                                                |
| Real Setup                                     | SETUP 5.05 selected width, `14h=61h` (80) or `51h` (40). Guest Setup also wrote `18h=05h` and `2Dh=04h`; those were excluded. After committing 40, guest warm reboot did not show 162; sum `014Eh`.  | Diagnostics 2.00 completed Setup, producing `33h=BFh`; checksum remained `0125h`.                                               |
| Selective fresh restore                        | Restored only width bits, producing `14h=51h`, sum `0145h`. Original HDD/floppy/memory binding remained consistent. POST booted Diagnostics without F1. Cold wire replays verified both enum values. | Restored only the Setup bit. Cold POST reached the Diagnostics menu instead of rerunning Setup, with `33h=BFh` and sum `0125h`. |
| Matched fresh-default control                  | `14h=41h` and valid `0135h`; warning 162 and diagnostic `20h` returned                                                                                                                               | No restored bit; Diagnostics ran Setup again                                                                                    |

The observed 162 was **not a CMOS checksum error** (`0Eh & 40h` was clear), nor a ROM checksum
failure. A genuine hardware mismatch or incorrect firmware mapping is independent; the utility's
WEITEK autodetection and vendor memory reporting are not evidence of extra configured hardware.
The replay shows why 162 returned in this exact controlled case, not for other BIOS builds or
earlier owner sessions. The production b41 artifact was independently verified as a disk-only
baseline; these NVRAM results came from an instrumented measurement and an unpackaged private
isolated bridge bundle on Linux. Repeat real guest and non-CMOS regressions on the actual
Windows-built artifact. Input provenance and hashes are in §8.

## 6. Codec policy

`pcx86-at-cmos-v1` stores one enumerated value plus exact construction digest, decoded BIOS
digest and SHA-256 of ASCII `codec:definitionDigest:biosSha256:value`. The two exact reviewed
model/definition/BIOS combinations also require the same exact decoded CGA font. The application
binds stored envelope and receipts to the VM UUID; the runtime verifies chassis/firmware scope
without a VM identifier on the bridge. Mutable values:

- COMPAQ `14h & 30h`: `1` for 40 columns, `2` for 80; preserves other equipment bits. IBM
  `33h & 40h`: only value `1`, Setup completed; no other `33h` bits are restored. No record
  means native Initial. Unsupported machine, record shape, digest, firmware or value is refused.
- Capture verifies the guest sum over `10h..2Dh` against `2Eh/2Fh`; errors are not absence.
  Restore derives the COMPAQ sum with the native helper; IBM's field is outside that range.
  Checksum bytes are not stored. Disk types, equipment outside the mask, memory totals and
  mirrors, and controller topology are engine-owned.
- Excludes `00h..0Fh` RTC/diagnostic/shutdown fields, century `32h`, unused/vendor fields
  including COMPAQ `2Dh`, CMOS address/NMI latch, IRQs, counters, controller state, RAM and CPU.
  Host RTC continues unchanged. Additional boards/fields require exact guest evidence and a
  reviewed compatibility rule/version; do not reinterpret existing records.

## 7. Test evidence and reproduction

`$EmuCat` and `$Pcjs` below are distinct Windows checkout roots; use a separate private directory
for input/output. Original candidate checks ran in Linux in disposable resources. Section 9
specifies the Windows dependencies and verified production artifact that the new campaign must use.

| Working directory and command                                                                                                                             | Inputs and expected result                                                                                                                                                                                                  | Web result                                                                                                                                                                                                                                                                          |
| --------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PCjs: `node --test tools/emucat-runtime/abi3/contract.test.mjs tools/emucat-runtime/abi3/nvram.test.mjs`                                                  | Locked npm deps; `PCJS_ABI3_TEST_DIR` to clean extracted archive plus tar and sidecar. Verifies strict schemas, codec, exact hashes, topology isolation and native checksum refusal.                                        | **8 passed** with clean b41 archive; that archive check did not exercise NVRAM in b41.                                                                                                                                                                                              |
| PCjs: `node --test tools/emucat-runtime/abi3/browser.test.mjs`                                                                                            | `PCJS_ABI3_TEST_DIR`, `PCJS_CHROMIUM_PATH`, `PCJS_ABI3_NVRAM_FIXTURES`, optional `PCJS_ABI3_RECOVERED_NVRAM`. Production wire, real Setup, dispose/recreate, wrong digest/binding, RTC-stable replay and non-CMOS controls. | **24 passed** with unpackaged private test bundle including both guest cases and a recovered SQL record; Windows build not tested.                                                                                                                                                  |
| EmuCat: `pnpm build:contracts`; `pnpm --filter @emucat/api --filter @emucat/web check`                                                                    | Node 22.22.3, pnpm 12.10.1 and frozen workspace lock.                                                                                                                                                                       | Passed.                                                                                                                                                                                                                                                                             |
| EmuCat: `pnpm --filter @emucat/api test test/browser-persistence.test.ts test/migrations.test.ts`                                                         | Scratch MariaDB 10.11.14, `DB_HOST`, `DB_PORT`, `MARIADB_ROOT_PASSWORD`; verify populated upgrade, isolation, CAS, retries, corruption and tombstones.                                                                      | **66 passed** after updating fixture migration expectations.                                                                                                                                                                                                                        |
| EmuCat: `pnpm --filter @emucat/web test test/workbench-media-session.test.tsx test/workbench-focus.test.tsx test/pcx86-abi3-transport.test.ts`            | Node/pnpm dependencies; includes stubbed diskless Stop/Start, Both partial receipt and retry, reset/conflict.                                                                                                               | **9 passed**.                                                                                                                                                                                                                                                                       |
| EmuCat: `pnpm --filter @emucat/web test:browser e2e/browser-local-media.browser.test.ts`                                                                  | `EMUCAT_BROWSER_PATH` to installed Chrome or Edge; real OPFS, reload, interruption, account isolation and tombstone.                                                                                                        | **6 passed** on Chrome.                                                                                                                                                                                                                                                             |
| EmuCat: `node --test deploy/test/browser-runtime.test.mjs`; `node deploy/bin/browser-runtime.mjs acquire PIN CACHE` and `verify PIN CACHE`                | Exact ABI 3 trusted pin and empty cache for acquisition; rejects an unknown codec, checks allowlist/identity.                                                                                                               | **6 passed, 1 optional preview case skipped**; independently acquired/verified b41 SHA-256.                                                                                                                                                                                         |
| EmuCat: `node apps/api/scripts/b5c1-check-nvram-sql-recovery.mjs CONTAINER NEW_OUTPUT`                                                                    | Explicit disposable Docker container as below, API/contracts built. Verifies logical SQL backup of current row and receipt; output feeds COMPAQ replay.                                                                     | SQL and separate real guest replay passed; portable helper also rerun successfully during transfer. Not a managed `emucatctl` restore.                                                                                                                                              |
| EmuCat: `docker build --file deploy/docker/api.Dockerfile --target runtime .` and same for `web.Dockerfile`; Git Bash `bash deploy/test/compose-smoke.sh` | Docker Engine/Compose v2, throwaway MariaDB.                                                                                                                                                                                | Both images built. First Compose run could not reach MariaDB; `SMOKE_DB_BIND=172.17.0.1` reached 33 migrations, idempotent rerun and healthy API/web. Host HTTP timed out; later checks not run. On Windows use the runbook's host networking, not an assumed Linux bridge address. |

Run the two portable preparatory tools from the EmuCat checkout:

```powershell
pnpm install --frozen-lockfile
pnpm build:contracts
pnpm --filter @emucat/api build
node apps/api/scripts/b5c1-prepare-nvram-fixtures.mjs $Pcjs $PrivateDir
if ($LASTEXITCODE) { throw 'Private fixture preparation failed' }

# Local disposable MariaDB only. Do not point these tests at a deployed or development database.
$db = 'emucat-b5c1-scratch-' + ([guid]::NewGuid().ToString('N').Substring(0, 8))
$env:MARIADB_ROOT_PASSWORD = [guid]::NewGuid().ToString('N')
docker run -d --rm --name $db --label emucat.b5c1.disposable=true --tmpfs /var/lib/mysql `
  -p 127.0.0.1::3306 -e MARIADB_ROOT_PASSWORD mariadb:10.11.14
if ($LASTEXITCODE) { throw 'Disposable MariaDB did not start' }
try {
  $ready = $false
  for ($i = 0; $i -lt 30; $i++) {
    docker exec $db healthcheck.sh --connect --innodb_initialized
    if ($LASTEXITCODE -eq 0) { $ready = $true; break }
    Start-Sleep -Seconds 1
  }
  if (!$ready) { throw 'Disposable MariaDB was not ready' }
  $env:DB_HOST = '127.0.0.1'
  $env:DB_PORT = (docker port $db 3306/tcp).Split(':')[-1]
  pnpm --filter @emucat/api test test/browser-persistence.test.ts test/migrations.test.ts
  if ($LASTEXITCODE) { throw 'Persistence/migration tests failed' }
  node apps/api/scripts/b5c1-check-nvram-sql-recovery.mjs $db (Join-Path $PrivateDir 'recovered-nvram.json')
  if ($LASTEXITCODE) { throw 'SQL recovery check failed' }
} finally {
  docker stop $db
  Remove-Item Env:MARIADB_ROOT_PASSWORD, Env:DB_HOST, Env:DB_PORT -ErrorAction SilentlyContinue
}
```

For the historical pre-POST differential, at a local source/debugger breakpoint before
`operate('start')`, record the seed; then stop after `cmp.powerOn(Computer.RESUME_NONE)` but
before `cpu.startCPU()` and record `10h..2Fh` and `33h` before and after the hook. Follow through
fresh POST with/without the saved record and read the firmware result. Treat warnings separately
from a checksum mismatch, use no arbitrary register UI, and never package diagnostic hooks.

## 8. Private test inputs

Create an owner-private directory outside both checkouts, e.g.
`$PrivateDir = Join-Path $env:LOCALAPPDATA 'EmuCat\B5c1-private'`; `New-Item -ItemType Directory
-Force $PrivateDir`. The prep tool reads firmware directly from pinned Git objects (not
worktree-transcoded JSON). Media use PCjs sector JSON decoded to 360 KiB RAW, with a generated
blank HDD. Do not commit downloaded inputs, generated fixtures, or dumps/screenshots.

| Expected source name / provenance                                                                                                                                                               | Format and bytes                                                   | SHA-256                                                                                                                                                                               |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `1986-09-04-HI.json5`, `machines/pcx86/compaq/deskpro386/rom/1986-09-04/` at source in §5                                                                                                       | JSON5 229,411; decoded ROM 32,768                                  | Source `ecb3b3795f4cba28d7a69095c32f7f9fe97164440fc0679ec994a2dbdaf3cc66`; decoded `834ce0ae3865e1be69c81eaedf32e7d663b4927c29dcea38748659bf15da4d43`                                 |
| `ATBIOS-REV3.json5`, `machines/pcx86/ibm/5170/rom/bios/1985-11-15/` at source in §5                                                                                                             | JSON5 469,780; decoded ROM 65,536                                  | Source `7977701c277a8a02b7341b261c3d0fc4dc65306c1ad432be6aa539a073cae5ea`; decoded `872febf7d7034bfadf72ed1936e06600eca72456b9ded41d15b7a284de20337d`                                 |
| `IBM-CGA.json5`, `machines/pcx86/ibm/video/cga/` at source in §5                                                                                                                                | JSON5 57,379; decoded font 8,192                                   | Source `e6213e6282f1c9f20b8ebfb2f27471dd97e9810668715ed5f9c7e275c41752a8`; decoded `37527f661580e5a09710051cec67422abfadf31c61b841537a91e7f27be19304`                                 |
| `COMPAQ-DIAGS-508-012988-REVK.json`, Diagnostics 5.08 / SETUP 5.05, `jeffpar/pcjs-diskettes` commit `b4f072981759aea0b54f67bc50cef102134b4f86`, blob `87adae996372f444e4e15f3502bc70059f2abf29` | Sector JSON 836,888; RAW 368,640                                   | Source `ceb3fa03ece79f645bc443fe2eb6cc7dd5dfb09054104803f80949a1a5718e11`; RAW `8b5be3d0f2c9b0d4cf6dbd88f41a3dbf19c71896e7ec9ccf65ba8cab41224b5d`                                     |
| `5170-DIAG-200.json`, IBM Diagnostics 2.00, same mirror commit `90c0263ee5348d2b7a93b89626ec98fd927c8a91`, blob `3253178393d54c4701dc245013f084d614a780a1`                                      | Sector JSON 444,441; RAW 368,640                                   | Source `238462851d22612f5b63f9f7b1f22af70ee080c785ba977c0bc08576fa826ed5`; RAW `5c23cd414fffaa4cf35e79c5c7d2edd90c7f8c3af4a8528936746888f419fe6b`                                     |
| Scratch HDD, generated by the bridge test                                                                                                                                                       | Zero-filled RAW logical capacity per §5; not distributed as a file | Type 5 `7f658ae1b52126c4e367f61070d817077b8165613b7843138d2b5d10edcdc085`; type 2 `5f2f30a8114b67137632d7052e84b9930b30d76caeab46de07986f73289b45ae` (see verification command below) |

After preparing the pinned media from private inputs or the noted technical mirror, confirm
each source hash with `Get-FileHash -Algorithm SHA256 -LiteralPath <file>`. Direct byte-for-byte
acquisition for local testing, where applicable:

```powershell
$mirror = 'https://raw.githubusercontent.com/jeffpar/pcjs-diskettes'
curl.exe -fL "$mirror/b4f072981759aea0b54f67bc50cef102134b4f86/pcx86/diag/compaq/5.08/COMPAQ-DIAGS-508-012988-REVK.json" `
  -o (Join-Path $PrivateDir 'COMPAQ-DIAGS-508-012988-REVK.json')
if ($LASTEXITCODE) { throw 'COMPAQ Diagnostics acquisition failed' }
curl.exe -fL "$mirror/90c0263ee5348d2b7a93b89626ec98fd927c8a91/pcx86/diag/ibm/5170/2.00/5170-DIAG-200.json" `
  -o (Join-Path $PrivateDir '5170-DIAG-200.json')
if ($LASTEXITCODE) { throw 'IBM Diagnostics acquisition failed' }
node -e "const h=require('node:crypto'); for (const n of [49090560,21411840]) console.log(n,h.createHash('sha256').update(Buffer.alloc(n)).digest('hex'))"
```

The prep tool (§7) writes `compaq-private-input.json` and `ibm-private-input.json`; `PCJS_ABI3_NVRAM_FIXTURES`
points to their directory, not to individual source files. Do not reuse generated JSON if exact
input verification fails. Per [ADR 0071](../../decisions/0071-separate-technical-development-and-licensing.md),
these locators and checks are technical provenance only and do not determine permissions or
authorize redistribution.

## 9. Windows production toolchain

The PCjs `tools/emucat-runtime/package-runtime.mjs` toolchain and `build.mjs` guards require
`win32-x64`, Node.js **22.22.3**, npm **10.9.8**, and Java runtime **21.0.11+9-LTS-211**.
Also use Git, `tar.exe`, pinned Gulp **5.0.1**, Gulp CLI **3.1.0** and Google Closure Compiler
**20260128.0.0** ADVANCED, Java backend, from `tools/emucat-runtime/package-lock.json`. Use the
normal configured Windows PATH/JAVA_HOME, not patched build guards. EmuCat needs pnpm **12.10.1**
and its frozen workspace lock. Chrome/Edge, Docker with Compose v2, and `gh` are needed for the
test/release steps. Run version checks before the builds:

```powershell
node -p 'process.platform + "-" + process.arch + " " + process.versions.node'
npm.cmd --version
java -XshowSettings:properties -version 2>&1 | Select-String 'java.runtime.version'
git --version
tar.exe --version
pnpm --version
```

Use two independent clean checkouts at the **definitive** PCjs SHA, with separate npm caches
(`$env:npm_config_cache`) and new output directories `$BuildA`/`$BuildB` outside the repository.
Run in each checkout with its own fresh `$Output`:

```powershell
git status --porcelain  # must be empty
npm.cmd --prefix tools/emucat-runtime ci --ignore-scripts --no-audit --no-fund
npm.cmd --prefix tools/emucat-runtime run build -- --abi3-release pcx86-emucat-abi3-b5c1 $Output
if ($LASTEXITCODE) { throw 'Production build failed' }
```

Compare files byte-for-byte (`fc.exe /b`, or compare lengths and SHA-256), including both
archives, sidecars, manifests and all extracted runtime files. Verify exact SHA/length with
`node tools/emucat-runtime/abi3/verify.mjs $BuildA $ArchiveSha $ArchiveBytes` using independently
measured expected values. `Get-FileHash -Algorithm SHA256` on the manifest provides the separate
manifest digest. Then run the exact artifact's guest/contract suite from PCjs:

```powershell
$env:PCJS_ABI3_TEST_DIR = $BuildA
$env:PCJS_ABI3_NVRAM_FIXTURES = $PrivateDir
$env:PCJS_CHROMIUM_PATH = $Chrome
# Set only if §7 produced and verified this file.
$env:PCJS_ABI3_RECOVERED_NVRAM = Join-Path $PrivateDir 'recovered-nvram.json'
node --test tools/emucat-runtime/abi3/contract.test.mjs tools/emucat-runtime/abi3/nvram.test.mjs tools/emucat-runtime/abi3/browser.test.mjs
```

Without recovery output, clear `PCJS_ABI3_RECOVERED_NVRAM` so the guest uses its captured record.
For the broader inventory campaign set `PCJS_CONSTRUCTION_INVENTORY` and `PCJS_ABI3_EVIDENCE`
per [runtime-release.md](../b4-r1/b5/runtime-release.md) and fork `tools/emucat-runtime/abi3/build.md`.

## 10. Runtime release completion (not performed in handover)

Use §13 to create the definitive commits. Follow [ADR 0070](../../decisions/0070-browser-runtime-release-delivery.md)
and [runtime release procedure](../b4-r1/b5/runtime-release.md). Build twice as above, compare
outputs, run both verifiers and the production guest/qualification campaign. The new unique
release/tag is `pcx86-emucat-abi3-b5c1`, targeted to the exact definitive PCjs commit reachable
on a suitable fork branch. Confirm tag/release absence and GitHub immutable release support.
Stage a draft with the tar and checksum sidecar only; inspect the manifest (source commit,
engine baseline, recipe/lock, artifact hashes, ABI and codec). Do not replace b41 or expose
private inputs. Publish once required verification/authorization are in place; confirm
`isImmutable=true`, `isDraft=false`, target commit and asset digest. Download into a fresh
cache and verify again with both the fork verifier and EmuCat's `acquire`/`verify`. Update
`deploy/browser-construction-runtime-pin.json` **only then**, with exact archive and manifest
digests, byte count, source SHA, asset name and authenticated profile digest. Do not promote a
preview bundle or imply that a successful build is guest qualification.

## 11. Qualification and regression requirements

The existing ABI 3 b41 archive is `f31da9d0b3590088cca104ab41b07178b9064c8f8ab4cf71ea56944ba301e7ad`;
profile SHA-256 `d93512f30266fdce4af71865965d63ad5b8f09251d9d79be9e8e26915575bbed`. Historical
[coverage.json](../b4-r1/b5/coverage.json) and [final review](../b4-r1/b5/final-qualification-review.md)
record **16 Experimental** and **4 Validated** exact proposals (not a live target census):

| Status                    | Historical reviewed configurations                                                                                                                    |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Experimental (8 retained) | IBM 5150: MDA 64 and 256 KiB, MDA 256 KiB debugger, dual 64 KiB, MDA 256 KiB Rev 3 normal/debugger, CGA 256 and 384 KiB debugger                      |
| Experimental (8 added)    | IBM 5150 CGA 64 KiB, AT&T 6300 CGA 640 KiB, Columbia MPC 1600 CGA 640 KiB and COMPAQ Portable VDU 128 KiB, normal and debugger variants of each       |
| Validated (4)             | IBM 5160 CGA 640 KiB debugger (`config-e39dd56afe9aff40c023`) and CGA 256 KiB (`config-751309fcea71e47f947a`); exact IBM 5170 and DeskPro 386 from §5 |

For the exact scope rows, use `coverage.json` → `configurations[]` where
`finalQualificationReview.decision` is `experimental-review-added`, `experimental-review-retained`
or `validated-review`; retain the profile/revision/tuple/definition/firmware/disk and evidence
identifiers. `resolveConstruction` queries reviews for the **archive and capability digest**.
Even an unchanged profile on the new archive won't inherit b41 reviews; a premature pin switch
can remove configurations from Creator or prevent existing VMs launching. An owner-exported
target census must be used for the actual deployed eligibility inventory. Do not query or
modify production as part of this handover.

On disposable resources, reproduce L1 identity/assets/admission for all intended existing
scopes, L2 calibrated real boot/input for each intended Experimental scope, and L3 install/media
write/cold restart for each Validated scope. Include real AT/COMPAQ NVRAM and non-CMOS PC/XT,
screen/input/media, legacy ABI 2 and legacy VM compatibility, contention and Stop/capture failure.
Record per-scope exact new-artifact test evidence. Follow [batch preparation](../b4-r1/b5/qualification-batch.md):
build a fresh proposal and reviewed records against the new archive/profile; run
`pnpm --filter @emucat/api pcx86:construction prepare-qualification PROPOSAL OUTPUT RECORD...`
(use `--reviewed-bootstrap FILE` only when the documented reviewed L2 path applies).
Follow [qualification management](../b4-r1/b5/qualification-management.md) for dry run, review of
canonical package and revision-impact hashes, explicitly authorized publish, and final verified
dry run. Do not clone, transfer or relabel b41 rows. Plan the artifact switch and review
publication so working VMs are not silently stranded; document the verified rollback pairing.

## 12. Outstanding end-to-end verification

**Environmental/operational blockers:** exact production build on Windows, immutable release
publication/reacquisition, verified signed commits using local identity, and the host HTTP
Compose smoke checks after container health. No code defect was established by the Linux host
network timeout. Test release build/qualification and pin rollout together.

**Still unverified at full integration level:** matched pinned Workbench/API/runtime through
authorized successful Server endpoints, same-session restart and cross-browser Server restore,
Local/Server/Both through the actual UI, feature-off and corrupt/unavailable errors, backup and
managed `emucatctl` restore followed by guest boot, populated upgrade and existing VM replay with
the newly pinned runtime, and MARS acceptance. Unit, OPFS, direct SQL and isolated real guest
tests are evidence for their slices only. No known implementation defect was fixed during this
handover; investigate failures on the exact production artifact rather than weakening checks.

## 13. Ordered local continuation plan

From a clean pair of existing Git checkouts on Windows, set `$EmuCat`, `$Pcjs` and run:

```powershell
$EBase = '48b5590cadd23375e7c94631b277669144c8b98e'
$E = '9bf88688b8ea754407e0779219a5e9c9ce3eae77'
$PBase = '2aecac98c856c9de56567b8a1e8ffee1f9bcf906'
$P = 'a2d2cb21517dc1e40c66de591a982c71d643b518'
git -C $EmuCat fetch origin refs/heads/develop:refs/remotes/origin/develop refs/heads/handover/b5c1-nvram-emucat:refs/remotes/origin/handover/b5c1-nvram-emucat
if ($LASTEXITCODE) { throw 'EmuCat fetch failed' }
git -C $Pcjs fetch origin refs/heads/handover/b5c1-nvram-pcx86:refs/remotes/origin/handover/b5c1-nvram-pcx86
if ($LASTEXITCODE) { throw 'PCjs fetch failed' }
if ((git -C $EmuCat rev-parse origin/handover/b5c1-nvram-emucat) -ne $E) { throw 'Wrong EmuCat transfer SHA' }
if ((git -C $Pcjs rev-parse origin/handover/b5c1-nvram-pcx86) -ne $P) { throw 'Wrong PCjs transfer SHA' }
if ((git -C $EmuCat rev-parse "$E^") -ne $EBase) { throw 'Wrong EmuCat base' }
if ((git -C $Pcjs rev-parse "$P^") -ne $PBase) { throw 'Wrong PCjs base' }
git -C $EmuCat show 'origin/develop:docs/browser-emulation/b5c/b5c1-web-to-local-handover.md'
git -C $EmuCat log -1 --format='%H %an <%ae> | %cn <%ce>' origin/develop -- docs/browser-emulation/b5c/b5c1-web-to-local-handover.md
```

For new local clones use `git clone https://github.com/davidfriscia/emucat.git` and
`git clone https://github.com/davidfriscia/pcjs.git`, then apply the same fetch/verification.
Do not work on or rewrite the transfer refs. Local agent may recover, test and prepare commits
and release artifacts; don't merge to main or deploy. If `develop` moved, inspect new changes
and preserve them; stop on unexpected overlapping changes rather than forcing history.

```powershell
if (git -C $Pcjs status --porcelain) { throw 'PCjs checkout is dirty' }
if (git -C $EmuCat status --porcelain) { throw 'EmuCat checkout is dirty' }
git -C $Pcjs switch -c work/b5c1-nvram-runtime $PBase
if ($LASTEXITCODE) { throw 'PCjs branch creation failed' }
git -C $Pcjs cherry-pick --no-commit $P
if ($LASTEXITCODE) { throw 'PCjs recovery needs review' }
git -C $Pcjs diff --cached --exit-code $P
if ($LASTEXITCODE) { throw 'PCjs recovered tree differs' }
git -C $EmuCat switch -c work/b5c1-nvram-app origin/develop
if ($LASTEXITCODE) { throw 'EmuCat branch creation failed' }
git -C $EmuCat cherry-pick --no-commit $E
if ($LASTEXITCODE) { throw 'EmuCat recovery needs review' }
git -C $EmuCat diff --cached --exit-code $E -- apps packages deploy
if ($LASTEXITCODE) { throw 'EmuCat recovered implementation differs; inspect later develop changes' }
git -C $EmuCat diff --cached --check
```

Use `git diff --cached --stat` and `%T` tree comparison to check equivalence before editing.
The EmuCat doc-only handover commit already includes the identical report, so the new branch
retains it; do not remove the handover document just to make all doc tree IDs identical.
Create definitive commits with per-command configuration and preserve the workstation's
configured signature policy:

```powershell
$env:GIT_AUTHOR_NAME = 'david'; $env:GIT_AUTHOR_EMAIL = 'davidfriscia@gmail.com'
$env:GIT_COMMITTER_NAME = 'david'; $env:GIT_COMMITTER_EMAIL = 'davidfriscia@gmail.com'
try {
  git -C $Pcjs -c user.name=david -c user.email=davidfriscia@gmail.com commit `
    -m 'Add selective CMOS persistence to the ABI 3 runtime' `
    -m 'Co-authored-by: copilot-swe-agent[bot] <198982749+Copilot@users.noreply.github.com>'
  if ($LASTEXITCODE) { throw 'PCjs definitive commit failed' }
  git -C $EmuCat -c user.name=david -c user.email=davidfriscia@gmail.com commit `
    -m 'Persist selective browser VM NVRAM with explicit saves' `
    -m 'Co-authored-by: copilot-swe-agent[bot] <198982749+Copilot@users.noreply.github.com>'
  if ($LASTEXITCODE) { throw 'EmuCat definitive commit failed' }
} finally {
  Remove-Item Env:GIT_AUTHOR_NAME, Env:GIT_AUTHOR_EMAIL, Env:GIT_COMMITTER_NAME, Env:GIT_COMMITTER_EMAIL
}
git -C $Pcjs show -s --format='%H %T%n%an <%ae>%n%cn <%ce>' HEAD
git -C $EmuCat show -s --format='%H %T%n%an <%ae>%n%cn <%ce>' HEAD
```

Prior to release, finish §§7–12 in order: produce and verify the locked builds, regress the
whole candidate, establish new qualification, publish and independently verify the immutable
artifact only after its gates, then pin it and finish matched application tests. Use the
project identity for follow-up commits too. After verification, integrate the app work into
**develop only**. From a clean EmuCat checkout with local `develop`, reconcile its remote
fast-forward first:

```powershell
git -C $EmuCat fetch origin refs/heads/develop:refs/remotes/origin/develop
git -C $EmuCat switch develop
git -C $EmuCat merge --ff-only origin/develop
git -C $EmuCat merge --ff-only work/b5c1-nvram-app
git -C $EmuCat log --format='%H %an <%ae> | %cn <%ce>' origin/develop..develop
git -C $EmuCat push origin develop
```

Stop on **any** failed command. If the work branch is not a fast-forward of current `develop`,
integrate independently on a fresh branch from latest `develop`, repeat verification, or use
a reviewed PR **to develop**, never a force push. If `develop` does not exist locally, create
it first with `git -C $EmuCat switch -c develop --track origin/develop`. Confirm remote SHAs
after each push. Do not merge to EmuCat `main` or alter fork default branches as a side effect.

## 14. Remaining owner operations

MARS is for acceptance; MOON is production. The owner performs deployment, approved
target-side qualification publication, MARS acceptance and any VPS Nginx changes, and merges
to EmuCat `main` only after acceptance. The local agent must deliver exact matched commit/pin,
tooling installation, configuration, backup, migration, acceptance and rollback instructions
following [report §§18–20](b5c1-non-volatile-state-persistence-completion-report.md) once the
gates close. No deployments, host access or Nginx changes were made in the Web handover.

## 15. Roadmap

| Milestone                                                  | State                                                                 |
| ---------------------------------------------------------- | --------------------------------------------------------------------- |
| B5c.0 — Boot & NVRAM Assessment                            | Accepted                                                              |
| B5c.1 — Non-Volatile Machine State Persistence             | Accepted implementation candidate; release completion pending         |
| B5c.2 — COMPAQ DeskPro 386 Expansion & Media Compatibility | Same priority as B5c.1; starts after B5c.1 implementation is complete |
| B5d — Media Management UX Refinement                       | Later                                                                 |
| B5e — Software Library Auto-Import from Local FS           | Later                                                                 |
| B6 — Public Player                                         | Later                                                                 |
| B7 — v86 Assessment                                        | Later                                                                 |
| B8 — v86 Integration                                       | Later                                                                 |

Do not start B5c.2 or later work while resuming B5c.1.
