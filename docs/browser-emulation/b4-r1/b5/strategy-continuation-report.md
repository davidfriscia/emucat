# B5.2 continuation: qualification strategy and controlled release

This report preserves the B5.2 findings. The [B5.3 final review](final-qualification-review.md)
supersedes only its proposed rollout size and current release checklist.

## Scope and decision

The accepted starting points were EmuCat `6d4c447e4bb803a9dcf34d124dd795329a6c08b2`
and PCjs `2aecac98c856c9de56567b8a1e8ffee1f9bcf906`. Both working trees started
clean and matched their live branches. The unchanged Windows production candidate
is 680,960 bytes, SHA-256 `f31da9d0b3590088cca104ab41b07178b9064c8f8ab4cf71ea56944ba301e7ad`.
No engine rebuild or modification, release publication, new production pin, or remote deployment.

**Recommend a controlled rollout of the 12 existing exact review scopes once its operational
gates pass.** Do not wait for all other hardware to become eligible. Keep the three approved
origins and leave unapproved scopes unavailable. Bootstrap evidence can inform later exact
reviews; it does not modify the qualification package or approve more scopes.

| Evidence axis        | Result                                                                                                                                                                                              |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Inventory            | 109 XML roots; 88 complete definitions; 130 B3 tuples. The accepted reconciliation is unchanged: 85 exact, 3 multiple, 21 without XML match, 18 unsupported, 2 incomplete, 1 unresolved dependency. |
| L1                   | 88 definitions passed structural/profile admission; 85 exact local scopes passed full L1.                                                                                                           |
| L2                   | Existing 8 passes, 0 execution failures and 77 inconclusive, preserved. No automatic promotion.                                                                                                     |
| Diagnostic bootstrap | 75 distinct boot-and-input passes, zero execution failures and 10 inconclusive. Initial pass: 56/85; 19 further passes after the displayed IBM XT diagnostic resume.                                |
| Real DOS floppy      | Three new scopes: AT&T 6300 and Columbia MPC 1600 booted PC-DOS 3.30, accepted guest keyboard input, returned `VER` and ejected (partial); Zenith Z-150 did not reach the date prompt.              |
| Full L3 storage      | Existing four exact passes in five successful Workbench runs, preserved. No new full L3 or serial mouse result.                                                                                     |
| Eligibility workflow | Existing 8 Experimental and 4 Validated candidates. Zero new production launch eligibilities.                                                                                                       |

## Qualification methods and limits

**Bootstrap:** the unchanged production ABI 3 runtime starts from the exact reviewed
firmware, validates the effective topology, and mounts an original diagnostic boot sector
as a read-only 360 KiB floppy (`40/2/9/512`) with no selected HDD. The guest writes a
definition-derived binary tile pattern in native text video memory, waits for BIOS Enter,
and writes the inverse. The observer checks both independent states without reading text
or deriving a result from CPU activity. The existing prompt detector is used only for
the finite, documented setup/diagnostic paths; no new BIOS OCR rules were introduced.
A pass proves firmware-to-floppy control transfer and BIOS keyboard delivery, not every
firmware POST test, an operating system installation, disk writes, or controller capture.

The passes included 13 CGA, 8 MDA, 19 EGA, 14 VGA and 2 VDU active displays. Of 29
initially inconclusive scopes, 19 reached the IBM XT `1701` diagnostic on an empty
HDD controller. After confirming the displayed F1 path on three representative
scopes, all 19 diagnostic scopes passed the separate bounded resume trial. The
other ten—three XT, three LTE 286, two Progressive Pro 386 and two Zenith Z-150—did
not show the tile pattern; no runtime defect or native limitation was established
for them. Do not assume that Zenith's additional real DOS timeout had the same cause.
The unit test rejects a blank or one-cell-altered frame. The representative calibration
was followed by 85 distinct cases in four isolated shards, with one fresh frame per
scope. Private outputs are under `files\b52-diagnostic-0` through `files\b52-diagnostic-3`
and `files\b52-xt-resume-0` through `files\b52-xt-resume-2` in local session
`1a5acdcd-bc61-44ab-865d-fda34975412b`. The [coverage matrix](coverage.json) records
the first run and resumed results independently, with exact record and media hashes.

**Native and differential:** load the original PCjs XML and XSL from Git revision
`7461b71afee6af4ff997d65602ef33b9d9ad28f4` using its checked-in uncompiled build.
Verify the original firmware and XML closure before serving them locally. Attach the
same generated bytes through the native FDC and read PCjs CPU cycle counters only from
the private harness. Chromium 158 no longer exposed the native XSLT API, and the
historical bundled fallback could not transform the stylesheet in that browser. Use
cached Chromium 141 for original XML and a matched ABI 3 comparison. CPU progress is
diagnostic evidence only; do not count boot parity if HDD state or other effective
hardware differs. No privileged production endpoint or PCjs change was added.

| Exact comparison                                                 | Original native observation                                                                                      | Verified ABI 3 observation                                                                                                                                                                   |
| ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AT&T 6300 CGA 640 KiB; no HDD; exact same write-protected floppy | 8086; positive CPU progress; native FDC confirmed CHS; both tiles.                                               | Same browser, same boot and Enter milestones; exact initialization checked by the ABI 3 validator.                                                                                           |
| COMPAQ Portable 128 KiB VDU; no HDD; same floppy                 | 8088; positive CPU progress; both native VDU tiles.                                                              | Same browser and milestones, including inverse tile after Enter.                                                                                                                             |
| IBM PC 5150 CGA 384 KiB debugger                                 | Original XML loaded, floppy geometry matched, but CPU cycle counter stayed at zero in the debugger route used.   | Boot and key challenge passed. The unmatched run controls prevent interpreting this as a hardware/runtime divergence.                                                                        |
| IBM AT, XT, and DeskPro 386 with original HDD defaults           | Native AT and XT reached both tiles. DeskPro advanced native CPU cycles but the bootstrap tile was not observed. | With no selected HDD, AT and DeskPro booted (DeskPro required the shown setup resume); XT diagnostic cases booted after F1 in Chromium 158. These are not strict HDD-equivalent comparisons. |

Private original/native records are in `files\native-b52*`; the same-browser ABI 3
records are in `files\b52-diagnostic-native-control`. The original peripheral list
includes PCjs UI/debugger objects and the engine's default FPU component even when
no explicit FPU is configured; these are not treated as projected hardware.

**Incremental qualification:** use the pinned dossier and per-scope test procedure for
new work after controlled deployment. Recheck current membership, firmware, artifact
and media; retest exact scopes after changes, and use the protected
[dry run and explicit batch approval](qualification-batch.md). A diagnostic match cannot
replace a full disk, genuine guest or peripheral qualification when it is required.

## Verification

- `pnpm --filter @emucat/api test:e2e e2e/browser-qualification.e2e.test.ts --maxWorkers=1`:
  representative bootstrap calibration, four shards, native-browser control and three
  selected real DOS floppy attempts. Run with the Windows launcher and private inputs
  in [the framework](qualification-framework.md).
- `pnpm --filter @emucat/api test:e2e e2e/browser-runtime-origin.e2e.test.ts --maxWorkers=1`:
  two live Chromium checks passed, including production bytes, wrong-profile handshake
  refusal, navigating/retiring an existing frame, legal fresh disposal, invalid
  lifecycle requests, CSP, cookie boundary and path allowlist.
- A fresh local acquisition used the real verifier with a private file input substituted
  for the not-yet-published GitHub URL. One changed byte caused refusal before cache
  creation; the exact archive was staged and checked again offline. This does not
  verify a production release download.

## Managed update and matched rollback

The real populated rehearsal—not the fake-client deployment harness—used the
unmodified `emucatctl` with a disposable Linux Docker-host controller, MariaDB 11.8,
real Docker Compose, and the restored historical SQL and browser-media pair. The
initial candidate at `6d4c447` failed at API startup and `emucatctl` automatically
restored the previous release. Direct reproduction in the built image as non-root
reported `ERR_MODULE_NOT_FOUND`: `COPY --chmod=644` made `/deploy` and verifier schema
directories unreadable through traversal. `8839bdc7bd917f4d0417ab22db32a1d491772c77`
creates traversable root-owned directories and verifies the packaged import as the
unprivileged image user during the build. No API behavior, DB migration, Agent, archive
or protocol change was needed.

The fixed rehearsal ran `emucatctl update --yes --expect` for both the legacy-only
`dd879642c275aee1cc466089f22cb9834d1548c2` and the fixed commit, then
`emucatctl rollback-app --yes --to dd879642c275aee1cc466089f22cb9834d1548c2`. The fixed
release had no pending migrations. The application was healthy on host HTTP; the two
runtime endpoints independently returned their pinned bytes with the proper Host, the
application advertised exactly both HTTPS frame origins, and the ABI 3 runtime refused
the app API path. ABI 3 ingress disappeared on rollback and ABI 2 remained reachable.
The export before update, after update and after rollback was byte-identical. The actual
managed backup was restored to another fresh database and directory; equality, 130 tuples,
85 attachments, 356 verified firmware uses and no pending migrations were confirmed.
Managed SQL SHA-256: `65b6118f3fcd034eed091c47e4e9ca46c50051275651cc3c9756b159d5335ca4`.
Paired browser-media SHA-256: `2a968038d6dafacd06f979020d9761aa048198ba9f043d9e48ec97a9bf458a37`.

Operation IDs were `49b11fad-9ca2-4d7d-900d-c3d841243d47`,
`1e7f56d2-9774-431a-8c8d-65d84f29c67e` and `0159906f-8602-45c4-94f6-b619bb850db0`.
The private commands, pair, receipts and restore result are under the local session
`files\managed-b52-rehearsal.sh`, `files\run-managed-b52.ps1` and `files\b52-managed-evidence`.
Managed image verification targets were disabled (`EMUCAT_VERIFY=false`) because
the targeted Windows tests and independent production image guard ran separately.
Installed systemd service and the three HTTPS ingress routes on MARS were not exercised.
The previously verified real 12-scope review package was explicitly published against
a separate disposable database only, then submitted unchanged again: exactly eight
Experimental and four Validated review rows, with no extra writes on exact retry.

## Release readiness

| Readiness area                | Decision                                                                                                                                                                                                                                               |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Runtime artifact              | Existing production bytes verified and locally acquirable. Publication and verification of the resulting immutable download are still pending.                                                                                                         |
| Application deployment        | Fixed build passed real local managed update, rollback, and paired recovery. Exact MARS host, ingress and release pairing still require preflight.                                                                                                     |
| Target inventory              | Historical mapping verified; live census pending. Leave the three multiple revision matches unresolved unless exact target evidence changes them.                                                                                                      |
| Qualification and eligibility | A first rollout can be limited to the 12 existing reviewed candidates once target matching and explicit approval pass. No new operational eligibility yet.                                                                                             |
| Residual hardware             | Ten exact bootstrap scopes remain inconclusive; retain explicit unmapped, incomplete, unresolved, and unsupported exclusions. No change to PCjr US62, EGA/VGA + MDA, second HDD selection/capture, unsupported FPU, Sound Blaster or ATAPI boundaries. |

### Owner actions before rollout

1. Supply only the read-only census and checksum via the
   [target probe and fallback](mars-deployment-runbook.md#obtain-the-census-without-deploying).
   The three ambiguous historical memberships do not block the other verified scopes
   if the actual target census confirms them. Rebuild the proposal and scoped review
   package against the target, not the historical rehearsal database.
2. Confirm the existing plus new HTTPS ingress routes from the trusted proxy and the
   exact reviewed initial scopes. Once the remaining gates pass, use the
   [immutable release and download procedure](runtime-release.md), run the managed
   preflight and preserve a matched backup. Confirm exact digest acquisition from the
   published location before enabling any associated pin.
3. Dry-run and explicitly approve the reviewed package, publish only the reviewed
   memberships, and verify the availability boundary. Do not infer review of other
   HDD selections, BIOS options, secondary HDD, guest drivers, or unsupported hardware.
