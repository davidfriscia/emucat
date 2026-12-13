# B5c.1 — Non-volatile machine state persistence

## 1. Executive summary

**The runtime is published and independently verified; MARS rollout remains owner-operated.**
See [release verification](#22-windows-release-verification) for the final evidence.
Sections 1–17 retain the Web handover evidence. Both
reviewed guests retained a selective CMOS preference through destruction of the old runtime and a
fresh cold boot. The candidate adds disk-independent Local and Server persistence, explicit
Workbench saves and reset, and a forward-only MariaDB migration. It does not save execution state.
The published b41 runtime and the tracked deployment pin remain unchanged. No action was taken on
MARS, MOON or `main`.

## 2. Baseline and repository revisions

| Input                                            | Verified identity                                                                                                          |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------- |
| EmuCat production baseline supplied by owner     | `b8961a58b64de734e4868b9a0b0b90353682af09`                                                                                 |
| EmuCat implementation base `origin/develop`      | `48b5590cadd23375e7c94631b277669144c8b98e`; the only content change since production was the B5c.0 assessment in `218e45a` |
| Published PCjs b41 tag and `master` at preflight | `2aecac98c856c9de56567b8a1e8ffee1f9bcf906`                                                                                 |
| PCjs `develop` at preflight                      | `77410adf2885719b938f63b6e64fe5fd6340ac0c`; not the runtime source                                                         |
| b41 archive                                      | 680,960 bytes, SHA-256 `f31da9d0b3590088cca104ab41b07178b9064c8f8ab4cf71ea56944ba301e7ad`                                  |
| b41 manifest / engine baseline                   | `1c4a592525ea6f4fd3846a72f95791072ac6f554fadf760b7abac1825f4ececb` / `3f4b8fb08c8552256623b9ab93916beda1fa375c`            |

See [B5c.0](../pcjs-boot-and-nvram-persistence-assessment.md) for the assessment. Exact constructions
were recompiled from fork source `7461b71afee6af4ff997d65602ef33b9d9ad28f4` using compiler `1.0.0`.
The patched source was tested separately from the release. There is no approved new application
or fork release SHA. The [Web-to-local handover](https://github.com/davidfriscia/emucat/blob/develop/docs/browser-emulation/b5c/b5c1-web-to-local-handover.md)
records the temporary transfer refs, reproduction tools, and continuation sequence.

## 3. Proof of concept results

| Stage                                   | COMPAQ DeskPro 386 CGA Rev F, type 5                                                                                                  | IBM AT 5170 Rev 3 CGA, type 2                                                                                                             |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Initial construction, before power-on   | Floppy `22h`, HDD `50h`, CMOS sum `00B3h`                                                                                             | Floppy `22h`, HDD `20h`, CMOS sum `00A3h`                                                                                                 |
| Powered, before first guest instruction | 640 KiB base, 0 extended, valid sum `0135h`                                                                                           | 640 KiB base, 0 extended, valid sum `0125h`                                                                                               |
| First POST                              | `162-System Options Not Set`, diagnostic `0Eh=20h`, valid `0135h`                                                                     | Diagnostics boots; `33h` observed `FFh` before Setup                                                                                      |
| Real utility                            | SETUP 5.05 selected 40 columns (equipment `61h` → `51h`); committed and rebooted normally with no 162 prompt                          | Diagnostics 2.00 completed Setup and cleared the Setup flag (`33h=BFh`); checksum stayed `0125h`                                          |
| Fresh runtime, selective restore        | Applied only CGA width; `14h=51h`, 640 KiB/0 extended, HDD type 5, valid `0145h`. Booted to Diagnostics without F1 and retained `51h` | Applied only the Setup bit. New boot reached the Diagnostics menu instead of automatically starting Setup. `33h=BFh` and `0125h` remained |
| Matched fresh-default control           | `14h=41h`, valid `0135h`; warning 162 and diagnostic `20h` returned                                                                   | First boot with no restored record ran Setup again                                                                                        |

The COMPAQ utility also wrote an extended-memory value and a vendor option (`2Dh=04h`) while
probing the hardware. Neither was needed to retain the selected width or suppress 162 in the cold
replay. They were deliberately not restored. The Setup report included a WEITEK detection and board
memory values that do not establish that those devices exist in the reviewed construction.

The observed 162 was a **system-options/configuration** warning, not a **CMOS checksum failure**:
the firmware set diagnostic bit `20h`, not the checksum-failure bit `40h`. No **ROM checksum
failure** was observed with the exact Rev F HI image. A different ROM mapping or a genuine
hardware mismatch is not repaired by NVRAM. The controlled A/B replay establishes a cause for
the observed warning on this exact combination, not for every 162 or for an earlier owner session.

## 4. CMOS/NVRAM field policy

- `pcx86-at-cmos-v1` stores exactly one enumerated value. COMPAQ `1` and `2` represent CGA 40 and
  80 columns (`14h` mask `30h`); no other equipment bits are copied. IBM `1` means Setup completed
  (`33h` mask `40h` clear); the remaining bits are not copied. No payload means initial behavior.
- The record includes codec ID/version, exact construction digest, decoded BIOS digest and SHA-256
  of the ASCII string `codec:definitionDigest:biosSha256:value`. Only the two exact board,
  definition, BIOS and decoded CGA-font combinations are admitted. Application records and receipts
  additionally bind the VM storage UUID. A checksum is not an authorization mechanism.
- Floppy/HDD types, equipment outside the CGA width mask, base and extended memory, extended drive
  types, controller state, and unreviewed vendor/reserved fields remain engine-/topology-owned or
  excluded. Diagnostic status, shutdown reason, port selector/NMI latch, and POST scratch are not
  durable. A valid guest sum does not make conflicting topology admissible.
- Capture checks the native 16-bit sum over `10h..2Dh` against `2Eh/2Fh`; it never copies these
  checksum bytes. COMPAQ restore recomputes the native sum after applying the mask. The IBM
  Setup flag is outside the checksummed range. An invalid guest sum refuses stable capture.

## 5. RTC policy

PCjs continues to initialize RTC from the host. Calendar/century, alarm and RTC control/status
registers, IRQ and timer counters do not participate in the record or digest. Guest clock samples,
offsets, or other RTC preferences are not saved.

## 6. Architecture and design decisions

The candidate follows ADRs [0067](../../decisions/0067-dual-vm-execution-model.md),
[0068](../../decisions/0068-private-first-browser-execution.md),
[0069](../../decisions/0069-explicit-browser-media-persistence.md),
[0070](../../decisions/0070-browser-runtime-release-delivery.md),
[0071](../../decisions/0071-separate-technical-development-and-licensing.md),
[0072](../../decisions/0072-browser-hardware-launch-eligibility.md), and
[0073](../../decisions/0073-pcx86-machine-construction-definitions.md).
An NVRAM record is private mutable VM data, not a disk, construction, firmware attachment or
machine snapshot. Guest execution and app publication remain separate. No autosave or writeback.

## 7. Runtime integration

PCjs advertises `nvramCodec` in the authenticated manifest and in initialization for supported
hardware. ABI 3 uses existing origin/MessagePort checks, correlation, exact release identity and
closed request/response schemas. The registry does not expose arbitrary port or register access.
Native power-on finishes RAM/controller initialization with CPU autostart disabled; the restore
hook runs synchronously before `startCPU()` queues the first execution slice. Terminal capture
requires a paused CPU and stable media, checks CMOS, then retires the runtime. No PCjs snapshot
method is used for battery-state capture or restore.

## 8. Runtime release and provenance

The b41 release is immutable; an independent download, SHA-256 and EmuCat managed cache
verification matched the existing pin. The new bridge was compiled as an **unpackaged private
test bundle** against the exact engine baseline. Its compiled SHA-256 was
`1ce27ba1ed14bdab85e9f2c4c109eee274458a4df92e0558403dd0e40c261253`.
This is not a release archive or provenance evidence for a future signed commit.

The locked production recipe rejected Linux (`linux-x64`, expected `win32-x64`). The session
signer rejected the required `david <davidfriscia@gmail.com>` author. An initial local fork commit
was produced by the session signer with different identities; it was **not pushed** or used as a
publishable source revision. No signing policy, production build guard or immutable release
requirement was bypassed. The owner subsequently authorized the platform identity for dedicated
handover commits only. No release was created, and no deployment pin was changed.

## 9. Local persistence

The existing `LocalMediaRepository` reuses application-origin OPFS, the deployment/account
namespace, VM UUID, Web Locks, bounded ledger and A/B publication. NVRAM uses `nv-<uuid>` and
bounded `.nvram.json` records, not RAW or CHS. It verifies both the manifest and codec digest.
An unreadable or interrupted save is not treated as absence. Retry uses its original attempt;
explicit recovery verifies the previous revision or finalizes an already durable pending record.

## 10. Server persistence

`GET` and `PUT /api/v1/browser/vms/:emulatorType/:vmName/nvram/:id` use existing private owner,
origin, CSRF and feature gates. The body is capped at 1 KiB. MariaDB keeps one current
row per VM and up to eight technical receipts. Saving locks the owning VM row and compares
the expected revision; replaying the same attempt returns its receipt. Reset publishes a new
revision and null record rather than deleting the revision. A stale save cannot recreate it.
No NVRAM files, user-selectable history or additional volumes are introduced.

## 11. Database migration

`0033_browser_nvram` creates current-state and receipt tables using the stable browser VM UUID.
The migration creates no NVRAM rows for existing VMs and leaves all applied migrations intact.
The 10.11.14 test suite exercised the populated legacy migration paths. Native Agent, archives,
wire protocol and emulator behavior are unaffected.

## 12. Workbench integration

On a supported launch, Storage Manager shows independent Local and Server NVRAM copies, including
divergence, unavailable copies and separate outcomes. Stop retains captured state in memory;
Start of the same stopped session uses it. Reload discards unsaved state. Save NVRAM Local, Server
or Both acts only on NVRAM. `Both` keeps the verified success and retries only the incomplete
destination. Reset NVRAM stages Initial without touching disks; publish explicitly to each desired
destination. A reset revision and a saved record require explicit source selection; choosing one
does not authorize overwriting the other. No editor, automatic writes or Workbench redesign.

## 13. Compatibility matrix

| Scope                                                                                                                                                      | Candidate / qualification boundary                                                                    |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| COMPAQ `profile-27f08fa4880680c89bbc` / `1` / `config-9079d37a7a78cdae6827`, definition `b9dab88ea3768d788dbac6feaa95b29f1610291742b0fc7e8fdcab99cdb46b2f` | Real Setup plus isolated cold replays of 40 and 80 columns, exact Rev F, type 5 `940/6/17/512`        |
| IBM AT `profile-6164601f9f3fc04e21cd` / `config-5a2e2e047c85384d3669`, definition `ccef5f4323bb5d3f77800af5fa0df98bf801d1c5ab51d9c89c0bdb7c02e1d398`       | PoC and isolated wire verified Setup bit, exact Rev 3, type 2 `615/4/17/512`                          |
| Other AT, COMPAQ ROMs and definitions                                                                                                                      | No NVRAM capability. Other AT-class options may be candidates but need exact field and guest evidence |
| IBM PC / XT                                                                                                                                                | Disk-only; private bridge regression cases passed                                                     |
| ABI 2 and deployed b41                                                                                                                                     | Disk-only; existing pin and behavior retained                                                         |

No qualification row was copied or promoted. A new artifact digest requires its own qualification
and publication under the existing review process. The IBM AT Rev 3 CGA 1024 KiB definition
(`a3a265ebd19e5268cb8b6c753821faee212658490b215fd20b869015c91aa856`) is a candidate for
separate evaluation, not an approved extension. Its historical crosswalk had multiple memberships.
The later DeskPro EGA/VGA definitions do not inherit the Rev F CGA policy.

## 14. Test results

| Command / environment                                                                                                                                                                 | Result                                                                                                |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Fork `PCJS_ABI3_TEST_DIR=<clean-b41> node --test tools/emucat-runtime/abi3/{contract,nvram}.test.mjs`                                                                                 | 8 passed, including codec, schema, and b41 archive checks                                             |
| Fork `PCJS_ABI3_TEST_DIR=<private-bundle> PCJS_ABI3_NVRAM_FIXTURES=<private-inputs> PCJS_CHROMIUM_PATH=/usr/bin/google-chrome node --test tools/emucat-runtime/abi3/browser.test.mjs` | 24 passed including both real guest trials, malformed digest, incompatible binding and non-CMOS paths |
| EmuCat `pnpm build:contracts`; `pnpm --filter @emucat/api --filter @emucat/web check`                                                                                                 | Contracts build and type checks passed                                                                |
| EmuCat `pnpm --filter @emucat/api test test/browser-persistence.test.ts test/migrations.test.ts`                                                                                      | 66 passed on disposable MariaDB 10.11.14                                                              |
| EmuCat `pnpm --filter @emucat/web test test/workbench-media-session.test.tsx test/workbench-focus.test.tsx test/pcx86-abi3-transport.test.ts`                                         | 9 passed, including diskless Stop/Start, partial Both, lost response, and divergent reset             |
| EmuCat `EMUCAT_BROWSER_PATH=/usr/bin/google-chrome pnpm --filter @emucat/web test:browser e2e/browser-local-media.browser.test.ts`                                                    | 6 passed, including real OPFS NVRAM reload, interruption recovery, and reset                          |
| EmuCat `node --test deploy/test/browser-runtime.test.mjs`                                                                                                                             | 6 passed; 1 optional preview archive case skipped                                                     |
| EmuCat `docker build --file deploy/docker/{api,web}.Dockerfile --target runtime …`                                                                                                    | Both production application images built                                                              |
| EmuCat `node deploy/bin/browser-runtime.mjs acquire …`; `verify …` with `deploy/browser-construction-runtime-pin.json`                                                                | Both returned the exact published b41 digest                                                          |

The new Windows production artifact, repinned end-to-end browser/API flow, cross-browser Server
guest restore and MARS acceptance are not release-verified. The actual preview-archive-specific
verifier case was skipped with no new provenance-qualified preview. The original production
Compose smoke built both images. The repeat with `SMOKE_DB_BIND=172.17.0.1` applied all
33 migrations, verified an idempotent rerun and reached healthy API and web containers. Host
HTTP timed out, so later smoke checks did not run. These Linux checks are supplemental evidence,
not a Windows production qualification or deployment certification.

## 15. Guest-level evidence

The 360 KiB COMPAQ Diagnostics 5.08 raw SHA-256 was
`8b5be3d0f2c9b0d4cf6dbd88f41a3dbf19c71896e7ec9ccf65ba8cab41224b5d`. IBM PC AT Diagnostics 2.00
was `5c23cd414fffaa4cf35e79c5c7d2edd90c7f8c3af4a8528936746888f419fe6b`. No disk or firmware
bytes are part of this handoff. Testing used disposable copies; ADR 0071 applies, and this
evidence makes no licensing determination.

The decoded BIOS SHA-256 identities were
`834ce0ae3865e1be69c81eaedf32e7d663b4927c29dcea38748659bf15da4d43` (COMPAQ HI) and
`872febf7d7034bfadf72ed1936e06600eca72456b9ded41d15b7a284de20337d` (IBM). The decoded CGA
font SHA-256 was `37527f661580e5a09710051cec67422abfadf31c61b841537a91e7f27be19304` for both.

## 16. Backup and restore verification

A `mariadb-dump --single-transaction --quick --routines --triggers --events --hex-blob`
and restore into a second disposable database preserved the NVRAM row, SHA-256 and exact
idempotent receipt. The verified record read from the restored DB was sent over the isolated ABI 3
bridge to a new COMPAQ instance. After real cold POST, the runtime captured the same guest preference
and digest. This linked the SQL restore to guest verification but did not exercise a deployed
Workbench after a managed host restore. The managed backup already dumps the entire application
database; NVRAM needs no separate data file or archive.

## 17. Known limitations

No production candidate or definitive implementation commits are available from this session. The native
PCjs reset path remains engine-owned and can regenerate CMOS fields; the verified promise is
terminal capture followed by fresh cold boot, not arbitrary warm-reset behavior. The IBM field
is its Setup marker, not an editable clock. No claims are made for unreviewed firmware or other
configurations.

## 18. Owner rollout on MARS

These are instructions for the owner, not a record of deployment. Do not deploy a work
branch, scratch pin, or partial qualification package. Use the full `develop` SHA
in the delivery message as `APPROVED_COMMIT`; this document cannot contain the SHA of
its own commit.

- On Windows, `git fetch origin develop` in EmuCat and verify the delivered full SHA
  with `git rev-parse origin/develop`; update an existing clean `develop` checkout with
  `git pull --ff-only origin develop`. In PCjs, `git fetch origin tag pcx86-emucat-abi3-b5c1`
  and compare `git rev-parse 'pcx86-emucat-abi3-b5c1^{commit}'` with the approved runtime source.
  Do not check out the handover branch for deployment. Confirm the release is immutable and
  independently verify its archive and manifest using the tracked EmuCat pin.
- The read-only census verified MARS on `740f309d70a8362909c7782dbc0eefe8313a170d`.
  Before switching the shared pin, confirm that this is still the healthy running release
  and that neither the catalog nor the qualification ledger has changed. Export the actual
  attached membership inventory: set `CTL=/opt/emucat/tooling/bin/emucatctl`, create a private
  `STAGE` directory with `umask 077; STAGE=$(mktemp -d "$HOME/emucat-b5c1.XXXXXXXX")`, and run
  `sudo "$CTL" export-browser-construction > "$STAGE/live-before.json"`.
  Check its canonical hash with `jq -er .snapshotSha256 "$STAGE/live-before.json"`:
  the verified snapshot is `727ff4c6b1e538c74204daed70f4599870d59a354da3ac1c7d303bf2ebeb9a27`.
  Compare its exact membership, definition,
  firmware, disk and existing b41 eligibility to the new package. If the inventory differs
  from the verified 20 scopes, reconcile it privately and produce fresh passing evidence
  for any additional previously eligible scope. The catalog export alone does not include
  reviews or VM bindings; repeat the §22 census supplement if there have been qualification
  or VM changes. Do not copy or relabel b41 review records.
- Stage `b5c1-qualification-review.json` at `PACKAGE` under `STAGE`. Its SHA-256 is
  `6ed4e3086a08282e704f044ac0b3c7ec787f84a4a3c11b122259791cd8411964`. Keep writers
  quiesced from the paired checkpoint through post-update
  qualification and verification. The running resolver validates reviews against its current
  runtime, so the new package is applied after the switch, not submitted to the old b41 resolver.
  If the new approvals cannot be applied, do not reopen user access.

1. On Windows, verify the public release and transfer only the exact qualification JSON.
   The archive is acquired by `emucatctl` from the tracked pin; do not copy private
   fixtures, a local pin override, or runtime cache to MARS. From the clean EmuCat
   `develop` checkout and with the owner's existing SSH destination set:

   ```powershell
   $Tools = 'C:\Users\david\.copilot\session-state\86498d1f-8934-4a0f-9699-f35462e98c89\files'
   $Package = Join-Path $Tools 'b5c1-private\full-review\b5c1-qualification-review.json'
   $Expected = '6ed4e3086a08282e704f044ac0b3c7ec787f84a4a3c11b122259791cd8411964'
   if ((Get-FileHash -LiteralPath $Package).Hash -ne $Expected) { throw 'Qualification package changed' }
   $Cache = Join-Path $env:LOCALAPPDATA ('EmuCat\B5c1-runtime-check-' + [guid]::NewGuid().ToString('N'))
   New-Item -ItemType Directory -Path $Cache -ErrorAction Stop | Out-Null
   fnm exec --using=22.22.3 node deploy\bin\browser-runtime.mjs acquire deploy\browser-construction-runtime-pin.json $Cache
   if ($LASTEXITCODE) { throw 'Runtime acquisition failed' }
   fnm exec --using=22.22.3 node deploy\bin\browser-runtime.mjs verify deploy\browser-construction-runtime-pin.json $Cache
   if ($LASTEXITCODE) { throw 'Runtime verification failed' }
   # Set $Mars to the existing verified SSH alias or user@host and $RemoteStage to STAGE.
   scp.exe -o StrictHostKeyChecking=yes $Package "${Mars}:$RemoteStage/"
   if ($LASTEXITCODE) { throw 'Private qualification transfer failed' }
   ```

2. On MARS, with the verified SHA recorded as `APPROVED_COMMIT`, follow the existing
   [MARS B5b checkpoint and deployment procedure](../b4-r1/b5/b5b-completion-report.md).
   Use `CTL=/opt/emucat/tooling/bin/emucatctl`; run `sudo "$CTL" status --json`,
   `sudo "$CTL" check`, and `sudo "$CTL" check-update --json`. Require `develop`, health and
   the expected remote SHA. The last verified predecessor is
   `PREVIOUS_COMMIT=740f309d70a8362909c7782dbc0eefe8313a170d`.
   Record the deployed SHA and both old runtime digests: the b41 digest appears in
   §22 and legacy ABI 2 remains `39b1be28e305199178adb2235ac1fb57685e37687153ebddc53d31ffc895c535`.
   Quiesce writers and verify the matching SQL, browser-media and app-media backup set
   in a disposable restore before updating. Keep protected configuration copies and both
   previous runtime caches; record the old qualification report and Nginx allowlist.

   ```bash
   sudo "$CTL" backup
   # Set SQL_BACKUP to the exact path printed above.
   BROWSER_BACKUP="${SQL_BACKUP%.sql.gz}.browser-media.tar.gz"
   APP_BACKUP="${SQL_BACKUP%.sql.gz}.app-media.tar.gz"
   sudo sh -c 'umask 077; tar -czf "$1" -C /opt/emucat/data media notes' sh "$APP_BACKUP"
   sudo gzip -t -- "$SQL_BACKUP" "$BROWSER_BACKUP" "$APP_BACKUP"
   sudo sha256sum --check "${SQL_BACKUP%.sql.gz}.sha256"
   sudo sh -c 'umask 077; sha256sum -- "$1" > "$1.sha256"' sh "$APP_BACKUP"
   sudo sha256sum --check "$APP_BACKUP.sha256"
   ```

   Require the restored checkpoint to end at `0032_browser_server_media` and verify preserved
   VM/account/storage identities and matching private media inventory before relying on it.

3. Export the verified `APPROVED_COMMIT` from the trusted repository and run
   `sudo bash "$INSTALL_ROOT/deploy/bin/emucatctl" install` as in the runbook. Tooling must
   carry the new ABI 3 manifest schema. Leave runtime origins and ports unchanged; permit the
   new digest in any digest-scoped static proxy allowlist using the existing route and headers.
   The installed tooling renders the inner runtime route from the tracked pin. On the VPS,
   make the matching digest change only if the existing ABI 3 vhost is digest-scoped; keep the
   rollback digest ready. Require `sudo nginx -t` before an owner reload. Preserve the existing
   origins and ports (`emucat-test.dfri.info` / `8095`, `emucat-runtime-test.dfri.info` / `8094`,
   `emucat-runtime-abi3-test.dfri.info` / `8093`) and the legacy ABI 2 pin. Do not set
   `BROWSER_CONSTRUCTION_RUNTIME_URL` or a custom pin to bypass the managed values. Leave
   `BROWSER_SERVER_PERSISTENCE_ENABLED` off during qualification, then enable it only for the
   intended Server acceptance window via `sudoedit /opt/emucat/config/app.env` and
   `sudo "$CTL" reconfigure api --yes`. This shared flag also controls existing server disk saves.
   Use `sudo "$CTL" update --expect "$APPROVED_COMMIT"`;
   the updater applies `0033`, not manual SQL. No Windows Agent update is required.

   Preserve these assignments. Do not copy deployment credentials into the exported
   inventory or qualification package.

   ```dotenv
   # app.env
   BROWSER_EMULATION_ENABLED=true
   BROWSER_SERVER_PERSISTENCE_ENABLED=false
   PUBLIC_ORIGIN=https://emucat-test.dfri.info
   BROWSER_RUNTIME_ORIGIN=https://emucat-runtime-test.dfri.info
   BROWSER_CONSTRUCTION_RUNTIME_ORIGIN=https://emucat-runtime-abi3-test.dfri.info
   ```

   ```dotenv
   # deploy.env
   EMUCAT_ENVIRONMENT=test
   EMUCAT_BRANCH=develop
   EMUCAT_BIND_ADDRESS=10.0.0.2
   EMUCAT_HTTP_PORT=8095
   EMUCAT_BROWSER_RUNTIME_PORT=8094
   EMUCAT_BROWSER_CONSTRUCTION_RUNTIME_PORT=8093
   ```

   ```bash
   MIRROR=/opt/emucat/repo.git
   test "$(hostname -s | tr '[:lower:]' '[:upper:]')" = MARS
   PACKAGE="$STAGE/b5c1-qualification-review.json"
   printf '%s  %s\n' 6ed4e3086a08282e704f044ac0b3c7ec787f84a4a3c11b122259791cd8411964 "$PACKAGE" | sha256sum --check
   test "$(sudo -u emucat-deploy git -C "$MIRROR" rev-parse refs/remotes/origin/develop)" = "$APPROVED_COMMIT"
   sudo -u emucat-deploy git -C "$MIRROR" merge-base --is-ancestor "$PREVIOUS_COMMIT" "$APPROVED_COMMIT"
   INSTALL_ROOT=$(sudo mktemp -d /var/tmp/emucat-b5c1-install.XXXXXX)
   set -o pipefail
   sudo -u emucat-deploy git -C "$MIRROR" archive "$APPROVED_COMMIT" | sudo tar -xf - -C "$INSTALL_ROOT"
   sudo bash "$INSTALL_ROOT/deploy/bin/emucatctl" install
   sudo "$CTL" check
   sudo test ! -e /opt/emucat/config/browser-construction-runtime-pin.json
   sudo test ! -L /opt/emucat/config/browser-construction-runtime-pin.json
   sudo "$CTL" update --expect "$APPROVED_COMMIT"
   ```

4. Before lifting the write freeze, run the exact package through
   [Qualification Management](../b4-r1/b5/qualification-management.md#cli-preferred-for-automation).
   Run `qualify-browser-construction dry-run` first, review the canonical package and revision
   impact digests, then use `qualify-browser-construction publish` with the reviewed `--approve`
   and `--impact` values. Require final `verified: true`, then confirm Creator and pre-existing VM
   eligibility against the saved census. Do not reimport the old construction package or republish
   existing revisions just to change the artifact.

   ```bash
   umask 077
   set -o pipefail
   sudo -v
   qualification_input() {
     local password
     IFS= read -r -s -p 'EmuCat administrator password: ' password </dev/tty || return 1
     printf '\n' >/dev/tty
     printf '%s\n' "$password"
     unset password
     cat -- "$PACKAGE"
   }
   qualification_input | sudo -n "$CTL" qualify-browser-construction dry-run "$ADMIN_USER" \
     > "$STAGE/dry-run.json"
   jq '{packageSha256, revisionImpactSha256, verified, canPublish, conflicts, entries, revisions}' \
     "$STAGE/dry-run.json"
   # Review the exact plan. Set APPROVED_SHA and IMPACT_SHA to the reviewed digests.
   qualification_input | sudo -n "$CTL" qualify-browser-construction publish "$ADMIN_USER" \
     --approve "$APPROVED_SHA" --impact "$IMPACT_SHA" > "$STAGE/publication.json"
   jq -e '.verified == true and .canPublish == false' "$STAGE/publication.json"
   ```

   Set `ADMIN_USER` to the intended administrator before running these commands. If the
   dry run is already verified, do not publish again. If publication cannot be confirmed,
   rerun the dry run for the same package and resolve only the remaining operations.

5. Confirm `sudo "$CTL" status --json`, HTTPS `/api/v1/ready` and `/api/v1/info`, SQL migration
   head `0033_browser_nvram`, and the exact new immutable runtime manifest/CSP at the existing
   isolated MARS origin. Require normal launch of the existing PC/XT and disk-only controls.
   Verify the digest path through direct Nginx and public HTTPS. The runtime response must have the
   expected `frame-ancestors`, immutable caching, no application cookie, and return `404` for runtime
   API and non-allowlisted asset probes. Keep Server writes disabled if acceptance fails.

   ```bash
   ABI3=eda3bb73d91203de6abce0e4c991950342d720b3622b71acd11d4432292ba721
   APP=https://emucat-test.dfri.info
   RUNTIME=https://emucat-runtime-abi3-test.dfri.info
   curl -fsS "$APP/api/v1/ready"
   curl -fsS "$APP/api/v1/info"
   curl -fsSI "$RUNTIME/$ABI3/runtime.html"
   curl -fsS "$RUNTIME/$ABI3/manifest.json" | sha256sum
   test "$(curl -sS -o /dev/null -w '%{http_code}' "$RUNTIME/api/v1/ready")" = 404
   test "$(curl -sS -o /dev/null -w '%{http_code}' "$RUNTIME/$ABI3/not-an-asset")" = 404
   ```

   The public manifest hash must equal the §22 value. Also verify the legacy origin and
   both `frame-src` entries, and inspect the applied migration using the restricted DBA
   query in the B5b runbook. Do not assume a ready response proves runtime isolation.
   For Server acceptance, set `BROWSER_SERVER_PERSISTENCE_ENABLED=true` using `sudoedit`,
   then run `sudo "$CTL" reconfigure api --yes` and repeat readiness. For the disabled
   control, set the flag to `false` and use the same command. Keep unrelated writers quiesced
   until qualification and acceptance succeed.
   After acceptance, take a new matched backup with `sudo "$CTL" backup` and verify its
   checksum sidecar. Retain the pre-`0033` checkpoint independently.

## 19. Rollback and recovery instructions

If `0033` has not applied, use `sudo "$CTL" rollback-app --to "$PREVIOUS_COMMIT"` with the
verified recorded MARS predecessor and its cached b41 and legacy runtime. Restore the prior
digest-scoped Nginx rule, verify `nginx -t`, reload it, and verify exact runtime URLs and API readiness.
If `0033` has applied, do not reverse
migrations or bypass the rollback schema check. Prefer fix-forward with Server writes disabled.
For rollback requiring database recovery, preserve a verified post-change backup, then follow
the B5b runbook to restore the verified pre-`0033` SQL and matching media into a separate empty
database and staging paths. Retain existing deployment, account and VM UUIDs. Check configuration
and health before switching. No OPFS clearing or NVRAM file restore is required.

## 20. Owner acceptance checklist

- Verify the new package and exact two reviewed definitions with the matching BIOS/font and the
  two private Diagnostics floppies. Start from Initial, use real Setup, Stop, and Start again
  without saving. Check the preference and distinguish 162 from a checksum or hardware error.
- On disposable VMs, test NVRAM-only changes and independent Local, Server and Both saves;
  check reload, a fresh browser profile, divergent sources, and a single-destination retry.
  Check a VM without a persistent disk, and repeat with Server persistence disabled.
- Reset NVRAM while stopped and save explicitly; check stale revision rejection, untouched disks,
  and a fresh Initial boot. Restore a matched backup into disposable resources and verify again
  in the guest. Do not operate on MOON as part of this checklist.

## 21. Follow-up items

Run the full owner-operated MARS acceptance before promoting the feature. Floppy 720 KiB
admission and COMPAQ expansion remain B5c.2. No snapshot, RTC offset or wider firmware policy
is implied.

## 22. Windows release verification

**Published:** [pcx86-emucat-abi3-b5c1](https://github.com/davidfriscia/pcjs/releases/tag/pcx86-emucat-abi3-b5c1)
is immutable (GitHub release `480250502`, published `2026-12-13T09:16:04Z`).
The EmuCat ABI 3 pin uses that release. The verified artifact and all historical releases
remain intact. No deployment, configuration edits, or target qualification writes occurred.

The two handover refs and their trees matched the manifest. The local EmuCat implementation
commit is `53a1ea29029b34c6e2ac57666826c7f6877d79b6`, with Workbench/test follow-up
`8d7ec0e95cfc1ede2806e08cba437c53378fa29d` on `work/b5c1-nvram-app`. The build source is
PCjs commit `9a6770169ee13b3d44594f5a75ba90bb22c043c6`. All use
`david <davidfriscia@gmail.com>` as author and committer. The owner confirmed that
cryptographic Git signing is not a project requirement. The local identity, clean source,
build provenance and artifact gates remain distinct. The exact PCjs commit was pushed to
`work/b5c1-nvram-runtime`; its immutable release tag points directly to that commit.
The published assets were fetched into two fresh local locations and checked by the
fork verifier and the EmuCat acquire/verify path. No rebuild or hardware requalification
was needed: the downloaded archive, sidecar and manifest match the already qualified bytes.

| Published runtime identity | Value                                                              |
| -------------------------- | ------------------------------------------------------------------ |
| Filename / length          | `pcx86-emucat-abi3-b5c1.tar`, 684,544 bytes                        |
| Archive SHA-256            | `eda3bb73d91203de6abce0e4c991950342d720b3622b71acd11d4432292ba721` |
| Manifest SHA-256           | `61a4fcaa146e3447161b3226d5216c5f1b02c98d3b22ba3cbaa9e26ca897676a` |
| Checksum sidecar SHA-256   | `b46ecd6b5d0fc4932c69e95278b83ecb3d1ff0ffacea5c7c724123165d0f8032` |
| Capability profile SHA-256 | `d93512f30266fdce4af71865965d63ad5b8f09251d9d79be9e8e26915575bbed` |

Two independent clean Windows x64 checkouts, npm caches and output directories produced all
eight files identically using Node 22.22.3, npm 10.9.8, Java 21.0.11+9-LTS-211, pinned
Gulp, and Java Closure Compiler ADVANCED. Both PCjs verifiers and the EmuCat cached verifier
accepted the exact candidate. The fork provenance audit recomputed the 22 recipe inputs and
59 upstream engine inputs. The runtime embeds no private test files or firmware. The deployed
legacy ABI 2 pin and b41 release are unmodified.

| Windows validation                                                                                                                                                                                                       | Result                                                                                                                                                                                                                                                                                                |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `node --test tools/emucat-runtime/abi3/{contract,nvram,browser}.test.mjs` using the exact candidate, private fixtures and SQL replay                                                                                     | 32 passed, no skips. Both Setup cases completed cold restore; COMPAQ also replayed 40/80 columns and the recovered SQL record.                                                                                                                                                                        |
| ABI 3 inventory sweep with the verified 88-definition input                                                                                                                                                              | 113 passed; two private-only cases intentionally absent (covered by the private run). All 88 synthetic per-definition outcomes matched the baseline.                                                                                                                                                  |
| Fork original ABI 1 and ABI 2 suites; b41 archive verification                                                                                                                                                           | 2 passed per legacy suite; b41 verified unchanged.                                                                                                                                                                                                                                                    |
| `pnpm build:contracts`; `pnpm --filter @emucat/api build`; `pnpm --filter @emucat/api --filter @emucat/web check`; `pnpm --filter @emucat/web build`                                                                     | Passed with pnpm 12.10.1.                                                                                                                                                                                                                                                                             |
| `pnpm --filter @emucat/api test test/browser-persistence.test.ts test/migrations.test.ts`                                                                                                                                | 66 passed on disposable MariaDB 10.11.14, including populated migration, owner isolation, concurrent revision checks and tombstones.                                                                                                                                                                  |
| `node apps/api/scripts/b5c1-check-nvram-sql-recovery.mjs CONTAINER NEW_OUTPUT`                                                                                                                                           | Passed. Verified logical SQL dump/restore preserved the record and idempotent receipt; the recovered record booted on the exact candidate.                                                                                                                                                            |
| `pnpm --filter @emucat/web test test/workbench-media-session.test.tsx test/workbench-focus.test.tsx test/pcx86-abi3-transport.test.ts`; `pnpm --filter @emucat/web test:browser e2e/browser-local-media.browser.test.ts` | 9 Workbench tests and 6 real Chromium OPFS tests passed.                                                                                                                                                                                                                                              |
| `node --test deploy/test/browser-runtime.test.mjs`; `node scripts/check-pcx86-abi3-contracts.mjs PCJS_CHECKOUT CANDIDATE_SHA`                                                                                            | 6 passed; optional actual preview archive case skipped; seven vendored PCjs artifacts match byte-for-byte.                                                                                                                                                                                            |
| `pnpm --filter @emucat/api test:e2e e2e/browser-construction.e2e.test.ts -t 'persists guest CMOS'`                                                                                                                       | Passed on retry after separating the new storage panel's accessible label from the machine-state readout. Real IBM AT Setup, Local save and reload, authenticated Server save, isolated browser profile restore, and Both reset; Server HDD state did not change.                                     |
| Same E2E file with `-t 'publishes and recovers'`                                                                                                                                                                         | Passed the synthetic administrative batch on the new archive and disposable MariaDB only.                                                                                                                                                                                                             |
| `pnpm --filter @emucat/api test:e2e e2e/browser-workbench.e2e.test.ts` with the independently pinned ABI 2 and real DOS fixture                                                                                          | Passed the existing EmuCat legacy Workbench scenario.                                                                                                                                                                                                                                                 |
| `pnpm --filter @emucat/api test:e2e e2e/browser-qualification.e2e.test.ts` with the candidate pin, selected historical scopes and SPKI-pinned local Nginx                                                                | 16 Experimental scopes have fresh positive evidence: eight calibrated native BASIC/input runs (one required an isolated retry) and eight reviewed floppy-only bootstrap runs. Other no-media observations did not show a calibrated milestone; all diagnostic runs produced the boot/input challenge. |

With the **tracked pin and independently downloaded immutable archive**, the authenticated
Workbench NVRAM scenario passed again on disposable MariaDB and Chromium: Local save and
reload, Server save, a separate browser profile, and Both reset. The final qualification
rehearsal used the same pin and the exact MARS-matched package: 20 dry-run rows, verified
publication and all 20 advertised scopes in Creator, on a disposable database only.
The deployment verifier passed six checks with its optional preview case skipped;
the default fork contract check matched all seven vendored files against the tracked pin.

The Experimental-only qualification package
`e7c79d9eabc5d1b1fd4cbd5e6b07de3a68e1efa4fbfd2ddbd3094165f860cc74`
passed an authenticated and repeatable dry run on a disposable B3-populated MariaDB:
16 exact new-artifact scopes, zero reviews written. Its bootstrap PNGs, generated floppy hashes
and inverse challenge tiles were checked independently before normalization. It is not a
deployment package by itself and cannot replace the b41 Validated scopes.

The authorized read-only MARS census verified `test` / `develop`, app
`740f309d70a8362909c7782dbc0eefe8313a170d`, healthy ingress and active b41
archive `f31da9d0b3590088cca104ab41b07178b9064c8f8ab4cf71ea56944ba301e7ad`.
The installed API exporter reported 130 tuples, 133 memberships (85 exact attachments),
357 firmware uses and 96 disk associations. Its canonical catalog SHA-256 was
`727ff4c6b1e538c74204daed70f4599870d59a354da3ac1c7d303bf2ebeb9a27`.
The matching read-only ledger supplement reported 16 Experimental and four Validated
b41 reviews and one existing ABI 3 VM, all covered by the new package with no
scope, firmware, disk, status or previous-review mismatch. The API exporter's checksum
and transport hashes were verified on Windows. The export used the existing Docker
access and API user with `READ ONLY` transactions and the deployment service's status GET;
it did not require interactive sudo or restart anything. The private evidence is in
`files/mars-live-census-cce44efd` in the same local session as the package.
Only the temporary export files were removed from MARS; no owner rollout commands were run.

All four historical Validated scopes passed fresh L3 authenticated installs, writable HDD
capture and marker readback after cold boot with the new archive. The IBM AT also passed
a matched SQL and browser-media restore into a fresh disposable database and directory and
read its HDD marker from a clean browser profile. Initial AT/DeskPro attempts hit a duplicate
accessible-label match; initial AT and XT debugger save/reload attempts timed out in the test
harness. The successful repeats retained the same guest, media, archive, safety checks and
readback criteria. The standalone fixture-based restore did not run `emucatctl backup` on MARS.

| L3 exact scope                                                      | Passing record SHA-256                                             |
| ------------------------------------------------------------------- | ------------------------------------------------------------------ |
| IBM XT CGA 640 KiB debugger, `config-e39dd56afe9aff40c023`          | `e8e7dcaa02186827a318dde4a68da546787f7a6c760ba1d8f5ed4364ce6013b7` |
| IBM XT CGA 256 KiB, `config-751309fcea71e47f947a`                   | `b071f3ecd8650d7c542c923340c394284c4361a8bdf6b45d4e9628bf90bc09a0` |
| IBM AT Rev 3 CGA 640 KiB, `config-5a2e2e047c85384d3669`             | `5d0582a4aa7c54a714e039a2c9598db63d9f56da020d408e4ee98376c1fda67a` |
| COMPAQ DeskPro 386 Rev F CGA 640 KiB, `config-9079d37a7a78cdae6827` | `afaf27cec8dcfd2818cb33c4eda946f4cdba82566db04311e1e73edf59b561bd` |

`pcx86:construction prepare-qualification` emitted the full candidate-only review
`b5c1-qualification-review.json`, SHA-256
`6ed4e3086a08282e704f044ac0b3c7ec787f84a4a3c11b122259791cd8411964`.
The authenticated dry run returned 16 Experimental and four Validated entries with no
conflict or writes. A second disposable rehearsal applied that exact package through the
protected batch endpoint, repeated the dry run in verified state, and checked all 20 exact
memberships in Creator. No old review was reused. The JSON, record hashes, and private screenshots are retained under the
local session's `files/b5c1-private`; none were committed or uploaded. Do not apply this
package to an artifact with a different digest or publish it on a live target before the
owner verifies and explicitly approves the post-update dry run.

`bash deploy/test/compose-smoke.sh` passed 63 checks: production API and web images, all 33
migrations and an idempotent retry, host HTTP, packaged compiler/audit/import, container
isolation and persisted media/configuration across replacement. The fork supplemental B3
browser sweep exceeded its existing monolithic 120-second limit; both disjoint 44-definition
shards passed 91 checks each, exercising all 88 definitions. These checks complement the L3
restore and the exact SQL-to-COMPAQ NVRAM replay. A managed host restore and live MARS
acceptance remain owner checks. The optional preview case was not run; production
verification used the actual immutable archive. No Agent, native archives or native wire
changes are needed.
