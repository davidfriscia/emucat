# B4 implementation and qualification

**Status: locally qualified; MARS acceptance is pending.** Use only the published runtime
and qualified EmuCat commit, not the preview package. This report does not attest to any
MARS check or authorize agent deployment.

Browser VM Creator binds a private VM to a published, exact B3 tuple and optional
compatible blank disk. It consumes existing B3 libraries; it does not replace or
re-import them on upgrade. The isolated Workbench keeps guest writes volatile; gallery
screenshots use the existing explicit save path. No native agent, archival, public player
or persistent media behavior changes. See the [B4 guides](README.md) and
[MARS runbook](b4-mars-deployment-and-acceptance-runbook.md).

## Baseline and implementation

- EmuCat started from `78640d848084f5a44eb5a420964940e7268143bb` on `develop`.
  PCx86 2.30 started from `7461b71afee6af4ff997d65602ef33b9d9ad28f4` with `pcx86-emucat-b2`.
- **B3 accepted by the project owner based on automated qualification and sampled MARS acceptance.**
  See the [B3 report](b3-completion-report.md) for the five reported samples; no additional
  B3 manual checks were assumed passed.
- [ADR 0072](../decisions/0072-browser-hardware-launch-eligibility.md) separates qualification
  from verified operational eligibility. The Creator checks exact membership, assets and
  storage before binding the VM; Workbench checks again before launch. Migration 0027 adds
  the immutable VM binding; 0028 records explicit reviews with their source and previous
  status. Neither rewrites original firmware, B3 profiles or the B2 reference identity.
- New owner catalog APIs serve selections, create and delete a private VM, and resolve
  typed launch descriptors and authorized asset bytes. The existing detail, media
  navigation and gallery remain shared application surfaces. Bridge 2 accepts only
  exact machine IDs and typed buffers and retains stable capture safeguards for AT PIO
  and XT DMA. See the [runtime architecture](b4/runtime-configuration.md).

| B3 fixture after B4     | Exact tuples |
| ----------------------- | -----------: |
| Inventoried             |           66 |
| Experimental            |           62 |
| Validated               |            1 |
| Unsupported             |            1 |
| Technically launchable  |            3 |
| Technically unavailable |          127 |

The last two rows measure tuple eligibility in the populated local catalog with the ABI 2
pin and verified required originals, not qualification. Administrative changes, retirement,
or missing files may change availability without changing inventory.

## Evidence

- On local MariaDB 11.8, `pnpm --filter @emucat/api test browser-vm-creator
browser-hardware-library browser-software-library migrations --maxWorkers=2` passed 68 tests.
  On a disposable MariaDB 11.4, `pnpm --filter @emucat/api test browser-vm-creator
--maxWorkers=1` passed both populated-upgrade and first-import tests. These cover exact
  retries, owner-private operations, firmware integrity, blank disks and retirement.
- `pnpm -r check`, the API and web production builds, targeted ESLint and
  `node --test deploy/test/browser-runtime.test.mjs` passed. The targeted browser catalog
  and Workbench test set passed 10 tests, including the Creator selection and payload.
- `pnpm --filter @emucat/api test browser-catalog browser-workbench auth-session
archive-inspection media-uploads media-order-tags --maxWorkers=2` passed 178 regression
  tests. No Windows Agent change or complete repository-wide test run was required.
- `bash deploy/test/compose-smoke.sh` passed 49 checks against production images and
  the new migration. `bash deploy/test/integration.sh` passed 52 tests, including
  offline runtime rollback and a disposable root tooling installation. The
  systemd-run probe was skipped in the non-root container.
- The fork produced two identical local ABI 2 preview archives (540,160 bytes, SHA-256
  `6f4c079be71a96997d42b1e30c04a593089ed1a292502a5aed8d3408484e46b9`).
  Chrome on distinct loopback origins exercised strict CSP and exact private B3 firmware.
  IBM PC 5150 booted local PC-DOS 3.30 from floppy, accepted keyboard input and changed
  CGA text modes. XT and AT partitioned and formatted their exact blank disks, wrote a
  marker and retained it after stable capture and cold boot. The empty XT slot required F1
  after Xebec `1701`; the empty AT slot booted floppy normally. These are fork preview
  observations, not integrated EmuCat release results.
- `pnpm --filter @emucat/api test:e2e e2e/browser-workbench.e2e.test.ts --maxWorkers=1`
  passed through EmuCat with the preview package on Windows using real firmware and
  local PC-DOS 3.30. It exercised the existing AT reference, all three new Creator
  machines, gallery capture and deletion. This preview run booted the XT from floppy;
  XT hard disk installation and reboot were verified separately in the fork.
- The same command ran against the **exact final archive** (`39b1be28…`) with
  `EMUCAT_B4_LOCAL_DOS_E2E=1`. It passed in 346.74 seconds, including the existing
  reference machine, Creator-created PC floppy boot, full XT and AT installation and
  cold boot after Stop, and owner gallery capture and VM deletion for all three.
  The same integrated scenario passed again in 305.66 seconds with migration 0028
  applied, using the public GitHub release archive verified against the checked-in pin.
  The published B2 runtime also passed the original Chromium Workbench test.
  `EMUCAT_RUNTIME_ORIGIN_E2E=1` enabled the separate Nginx/Chromium origin and CSP test, which passed.
- COMPAQ DeskPro 386, other tuples, optical, multidisk installation and other guest versions
  are not qualified by these observations. DeskPro remains disabled because the bridge
  lacks the exact RAM, ROM alias, VGA notification and controller-table mapping.

## Release identifiers

Qualified EmuCat implementation commit:
[`2fdec3daf5b85b39cdf6498bdaaa2fc645f9e211`](https://github.com/davidfriscia/emucat/commit/2fdec3daf5b85b39cdf6498bdaaa2fc645f9e211).
The runbook verifies that executable snapshot before accepting the release-documentation
tip of `develop`.

Final runtime: [pcx86-emucat-b4](https://github.com/davidfriscia/pcjs/releases/tag/pcx86-emucat-b4), source
`3f4b8fb08c8552256623b9ab93916beda1fa375c`, 540,160 bytes, SHA-256
`39b1be28e305199178adb2235ac1fb57685e37687153ebddc53d31ffc895c535`.
The fork reports two matching clean builds and byte-identical non-manifest files to the
guest-tested preview. The same strict dual-origin guest checks also passed independently
on the final archive in the fork, including empty XT and AT slots and stable disk capture.
The published tag and asset were verified against the qualified source and archive digest.
The B2 release and its rollback pin are unchanged at the pre-B4 EmuCat revision.
The production verifier acquired and independently revalidated the public archive using
the checked-in pin.
See the [qualification register](qualification/outstanding-qualification-register.md) for open
checks. MARS acceptance remains owner-operated.
