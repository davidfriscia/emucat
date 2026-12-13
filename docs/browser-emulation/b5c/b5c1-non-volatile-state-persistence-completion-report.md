# B5c.1 — Non-volatile machine state persistence

## 1. Executive summary

**Verified implementation candidate; not released and not ready for MARS deployment.** Both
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

## 18. Deployment instructions — gated, not executable today

1. On the approved Windows x64 build host, recover from the PCjs handover branch using the
   linked handover instructions. Commit with the requested author and committer. Follow the
   [production runtime recipe](../b4-r1/b5/runtime-release.md)
   using Node 22.22.3, npm 10.9.8 and Java 21.0.11+9-LTS-211. Build
   `--abi3-release pcx86-emucat-abi3-b5c1` into two fresh directories, compare bytes, and
   run the fork verifier and isolated guest suite against those exact bytes. Stage and publish
   only after checking immutability and qualification. Download and verify the public archive
   with both verifiers. Do not reuse b41 or the private test bundle.
2. Recover the EmuCat implementation from its handover branch onto the updated `develop` as
   described in the handover instructions. Update
   `deploy/browser-construction-runtime-pin.json` to the exact verified new archive and
   manifest digests, sizes, release and fork SHA. Run the reviewed
   [qualification batch procedure](../b4-r1/b5/qualification-management.md) for the new artifact
   without inheriting b41 reviews. Verify that existing supported VM scopes stay launchable
   before replacing the shared pin. Run a matched disposable Workbench/Server/backup rehearsal.
   Commit and push `develop` only. Until the exact new commit and runtime pin exist, **stop**.
3. On MARS, with the verified SHA recorded as `APPROVED_COMMIT`, follow the existing
   [MARS B5b checkpoint and deployment procedure](../b4-r1/b5/b5b-completion-report.md).
   Use `CTL=/opt/emucat/tooling/bin/emucatctl`; run `sudo "$CTL" status --json`,
   `sudo "$CTL" check`, and `sudo "$CTL" check-update --json`. Require `develop`, health and
   the expected remote SHA. Record the current deployment SHA and both old runtime digests.
   Quiesce writers; run `sudo "$CTL" backup` before changing tooling and verify the matching
   SQL, browser-media and app-media backup set in a disposable restore. Keep configuration copies.
4. Export the verified `APPROVED_COMMIT` from the trusted repository and run
   `sudo bash "$INSTALL_ROOT/deploy/bin/emucatctl" install` as in the runbook. Tooling must
   carry the new ABI 3 manifest schema. Leave runtime origins and ports unchanged; permit the
   new digest in any digest-scoped static proxy allowlist using the existing route and headers.
   Set `BROWSER_SERVER_PERSISTENCE_ENABLED=true` in `/opt/emucat/config/app.env` only for the
   intended Server acceptance window. Use `sudo "$CTL" update --expect "$APPROVED_COMMIT"`;
   the updater applies `0033`, not manual SQL. No Windows Agent update is required.

   ```bash
   MIRROR=/opt/emucat/repo.git
   test "$(hostname -s | tr '[:lower:]' '[:upper:]')" = MARS
   test "$(sudo -u emucat-deploy git -C "$MIRROR" rev-parse refs/remotes/origin/develop)" = "$APPROVED_COMMIT"
   sudo -u emucat-deploy git -C "$MIRROR" merge-base --is-ancestor "$PREVIOUS_COMMIT" "$APPROVED_COMMIT"
   INSTALL_ROOT=$(sudo mktemp -d /var/tmp/emucat-b5c1-install.XXXXXX)
   set -o pipefail
   sudo -u emucat-deploy git -C "$MIRROR" archive "$APPROVED_COMMIT" | sudo tar -xf - -C "$INSTALL_ROOT"
   sudo bash "$INSTALL_ROOT/deploy/bin/emucatctl" install
   sudo "$CTL" check
   sudo vim /opt/emucat/config/app.env
   sudo "$CTL" update --expect "$APPROVED_COMMIT"
   ```

5. Confirm `sudo "$CTL" status --json`, HTTPS `/api/v1/ready` and `/api/v1/info`, SQL migration
   head `0033_browser_nvram`, and the exact new immutable runtime manifest/CSP at the existing
   isolated MARS origin. Require normal launch of the existing PC/XT and disk-only controls.

## 19. Rollback and recovery instructions

If `0033` has not applied, use `sudo "$CTL" rollback-app --to "$PREVIOUS_COMMIT"` with the
verified recorded MARS predecessor and its cached runtime. If it has applied, do not reverse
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

Obtain matching signed SHAs, produce and independently verify the Windows artifact, qualify the
repin and run the full owner-operated acceptance before promoting the feature. Floppy 720 KiB
admission and COMPAQ expansion remain B5c.2. No snapshot, RTC offset or wider firmware policy
is implied.
