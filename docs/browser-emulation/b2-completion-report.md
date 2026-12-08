# B2 completion report — Isolated PCjs Workbench

**Owner acceptance update (2026-12-08):** the project owner reports that the integrated B2 test on
MARS passed. The exact deployed revision and individual acceptance results were not independently
inspected or reported here. The earlier evidence below is preserved as a pre-acceptance snapshot.
The separate recorded owner declaration for the three reference assets remains a statement of scope
for the B2 operation, not a license granted or verified by the project. Current governance is
[ADR 0071](../decisions/0071-separate-technical-development-and-licensing.md).

## Pre-acceptance record

**MARS acceptance remains blocked on a private-serving rights record.** The code-only PCjs runtime
has been published and verified; no MARS deployment is asserted. The owner reports deploying B1 on MARS, passing native regression and
8/8 enabled browser feature checks, and creating the private reference VM using the B1-R1 procedure.
No additional B1 acceptance is a prerequisite for B2; unreported B1 checks remain unverified.

## Starting baselines and references

- EmuCat started with a clean index and worktree on `develop` at
  `b6b640cb2d6d09f6d24bbb0a41e4654964714660`, also live `origin/develop`. This is the published
  B1-R1 commit; there were no intervening commits after B1-R1 on `develop` at preflight. The preceding
  B1 implementation is `6300a6061de376ac9b99e85cb1e5cebb1f85b865`. These are source revisions,
  not evidence of the deployed MARS revision.
- The clean PCjs starting source was `34b65f9abfff12ee6916f689bdafe6f1c33c3b9c` on `master`,
  matching the public fork's live `master` at preflight. The production engine target is PCx86 2.30.
- The working D11 package is at `design\v1.0.0` in the historical PCjs assessment workspace; the
  standalone entry point is `prototype\index.html` under that directory. The overriding keyboard
  reference is `evidence\b0-4-1\keyboard-review\01-approved-target.png`. These are review inputs,
  not production dependencies. Use the [normative design and addendum](workbench-design/README.md)
  where the prototype conflicts; its historical stand-alone approval status is not an acceptance result.

  ## Local implementation and runtime candidate
  - **B2.1:** the independent fork has local commit `7461b71afee6af4ff997d65602ef33b9d9ad28f4`
    on `master`, based directly on the B0.2 commit. Two independent locked/offline installs and clean
    `npm run build -- --release pcx86-emucat-b2 dist\release-a` / `dist\release-b` builds match byte for
    byte (`node verify.mjs dist\release-a dist\release-b`). The candidate `pcx86-emucat-b2.tar` is
    536,064 bytes, SHA-256 `55b2b662433ea7493ebee490b235663c4a657c04eaa5129414b1dd809b3d1bac`.
    The manifest identifies PCx86 2.30, protocol 1, adapter 1, and seven code/license files, no media.
    Fork `npm test` on the candidate passed 2/2 with Chrome 158. Toolchain: Windows x64,
    Node 22.22.3, npm 10.9.8, Gulp 5.0.1, Closure 20260128.0.0 with Java 21.0.11+9-LTS-211.
    This is not a Linux cross-build claim. The B0.2 924-file inventory was reproduced from exact Git
    blobs; `core.autocrlf` explains the distinct checkout export. The full B0.1 per-file residual is
    not attributable from the available inventory.
  - **B2.2:** the API adds forward-only migration `0023_browser_reference_workbench`, fixed-profile
    rights-gated import and owner-only byte delivery. Existing private ownership is preserved;
    the generated HDD starts empty. Firmware and installation media are immutable and backed up
    with the corresponding database snapshot. The native archive and Agent do not participate.
  - **B2.3:** the browser VM detail links to the integrated Workbench. The application serves bytes
    through private API routes and transfers them to a dedicated-origin frame over a MessagePort.
    Stop captures stable bytes in memory; closing/reloading discards the session. Only an explicit
    gallery save writes a screenshot to the existing media pipeline, with the signed-in user as actor.
  - The deployment tool validates the release bundle before database or running-release changes and
    restores the matching verified bundle on schema-compatible application rollback. Reinstalling
    the tooling is required before the first B2 update.

## Published runtime and application pin

The source commit is published on the independent fork's `master`, with the annotated
[`pcx86-emucat-b2` release](https://github.com/davidfriscia/pcjs/releases/tag/pcx86-emucat-b2).
Anonymous download of the archive and checksum sidecar confirmed the exact length and digest above,
the manifest SHA-256 `e1ecab49c115ea2d00f3a7590ec74a6879d984b060f377cb8907b96898f7a`, the source
commit and the bridge/adapter tuple. There are seven code/license files in the archive, no proprietary
firmware or disk media. GitHub does not enforce immutable releases on this fork; the immutable
tag/asset convention and EmuCat's SHA-256 verification fail closed if the bytes are ever replaced.
The embedded manifest records build-time status; release notes record the later local qualification.
EmuCat's [production pin](../../deploy/browser-runtime-pin.json) identifies that exact archive.
`node deploy/bin/browser-runtime.mjs acquire` and its offline `verify` command both returned
the pinned digest with the checked-in pin and a fresh local cache.
Use the verified published `develop` commit from the implementation handoff, not a moving branch tip.

## Automated evidence

| Check                                                                                                                                                                                     | Result                                                                                                                                                                                                                                                                                                                    |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm --filter @emucat/api test test/migrations.test.ts test/browser-workbench.test.ts test/browser-catalog.test.ts test/media-uploads.test.ts test/public-catalog.test.ts`               | 202/202 on disposable MariaDB 11.4.14. Includes 0022→0023 with the B1 fixture, owner-only media and gallery, safe import retry, and public/native catalog regression.                                                                                                                                                     |
| `pnpm --filter @emucat/api test test/browser-workbench.test.ts test/browser-catalog.test.ts test/migrations.test.ts test/media-uploads.test.ts`                                           | 142/142 on the Windows development MariaDB 11.8.                                                                                                                                                                                                                                                                          |
| `pnpm --filter @emucat/web test test/workbench-focus.test.tsx test/workbench-keyboard.test.tsx test/browser-catalog.test.tsx test/media.test.tsx`; `pnpm --filter @emucat/contracts test` | 18/18 and 459/459.                                                                                                                                                                                                                                                                                                        |
| `cargo test --manifest-path agent/Cargo.toml --test contract_fixtures`                                                                                                                    | 36/36 native Rust wire and archive compatibility fixtures. Existing native hardware execution still needs the concise MARS check.                                                                                                                                                                                         |
| `pnpm --filter @emucat/api build` / `check`; `pnpm --filter @emucat/web build` / `check`                                                                                                  | Passed.                                                                                                                                                                                                                                                                                                                   |
| `node --test deploy/test/browser-runtime.test.mjs`                                                                                                                                        | 3/3; validates tar paths and types, outer and inner digests, compatibility, cache and rollback verification.                                                                                                                                                                                                              |
| Linux deployment harness, `node --test apps/deployer/integration/emucatctl.test.ts`                                                                                                       | 30/30, including refusing corrupted runtime cache before any update, paired application/runtime rollback, and paired SQL/media retention.                                                                                                                                                                                 |
| `pnpm test:compose`                                                                                                                                                                       | 49/49 with production API/web images and disposable external MariaDB 11.8 (application/runtime origin isolation is covered separately).                                                                                                                                                                                   |
| `pnpm --filter @emucat/api test:e2e e2e/browser-runtime-origin.e2e.test.ts`                                                                                                               | Passed with the actual static Nginx config and Chromium on distinct loopback origins. No MARS TLS evidence.                                                                                                                                                                                                               |
| `pnpm --filter @emucat/api test:e2e e2e/browser-runtime-origin.e2e.test.ts e2e/browser-workbench.e2e.test.ts`                                                                             | 2/2 with the exact local runtime candidate. Chromium exercised owner launch, keyboard make/break, both floppy bays, historical 4:3 without remount, private screenshot/gallery, and feature off. Cold Start retained a synthetic guest-written sector; reload generated a zero disk and explicit close removed the frame. |

The final shared screenshot path was rechecked with
`pnpm --filter @emucat/api test test/browser-workbench.test.ts test/media-uploads.test.ts` (79/79).
Both Chromium checks and the opt-in real-DOS run passed again using the downloaded public artifact
and the production pin. Changed TypeScript and JavaScript files passed ESLint; the touched tests and
documentation passed Prettier checks, and `git diff --check` passed.

The fork's pinned Node 22.22.3 local `qualify-local.cjs` harness passed with the exact candidate
and authorized media in Chrome 158. It observed floppy boot, `VER` 3.30, `MODE CO40` and `CO80`,
guest Caps Lock LED changes, pause/resume, the second floppy bay, `FDISK`, and `FORMAT C: /S`.
The captured disk contained an active MBR partition. A fresh iframe, with both bays empty, booted
that disk and reread a guest-written file. Only the four static runtime resources were loaded by the
frame; firmware and media crossed only the MessagePort. No guest disk or screenshots were saved.
This test is distinct from the integrated EmuCat scenario and does not qualify deployed MARS TLS.
With a generated diagnostic floppy and the same runtime/firmware, a separate run rendered CGA modes
4 and 5 at 320×200 and mode 6 at 640×200, then returned to mode 3 at 1280×400 on a guest keypress.
Modes 4 and 5 produced identical pixels in this RGB profile; no palette distinction is claimed.

The opt-in integrated real-DOS run (`EMUCAT_B2_LOCAL_DOS_E2E=1`,
`pnpm --filter @emucat/api test:e2e e2e/browser-workbench.e2e.test.ts`) passed using the exact
archive, EmuCat's Workbench controls and the live CGA canvas. It checked the blank disk, PC-DOS
3.30 floppy boot, real 40/80-column switching, the FDISK active-primary and reboot prompts,
`FORMAT C: /S` and system transfer, copying `FDISK.COM`, ejecting the floppy, reading the
installed system on C:, and rereading a guest-written marker after a second cold boot.
The temporary loopback app and database were removed at teardown. This does not qualify MARS use.

## Reference asset evidence

The four local file lengths and SHA-256 digests were recalculated with PowerShell `Get-Item` and
`Get-FileHash -Algorithm SHA256`. All match the [B1-R1 inventory](development-and-runtime-delivery-workflow.md#reference-inventory).
This does not establish permission. The owner's follow-up authorization is applied to controlled
local real-guest testing. The private-serving rights record for MARS is still outstanding. No
proprietary bytes were copied or served in preflight. Historical PC-DOS boot/partition/format/cold-boot
evidence is not a B2 test result.

The [outstanding qualification register](qualification/outstanding-qualification-register.md) remains
open:

- **Q1–Q3:** the reference installation floppy is mounted write-protected. There is no writable
  clone, personal floppy persistence, or saved-master selection and fallback path in B2.
- **Q4–Q5:** the runbook's PC-DOS 3.30 installation procedure was exercised locally in B2.
  MS-DOS 6.22 Upgrade and generalized formatting workflows remain unqualified.
- **Q6:** local real DOS boot, guest-level Caps Lock LED and CGA text/graphics mode checks add to
  the synthetic and Chromium integration matrix. Complete D11 visual review, broader browser and
  native Linux coverage, and deployed MARS TLS remain open.
- **Q7–Q8:** owner-only endpoint/gallery checks and paired deployment rollback are new evidence;
  they do not establish persistent guest-media durability, larger media capacity, or readiness of
  any later library feature.
- **Q9:** earlier owner gaps remain historical. The one owner acceptance for B2 has not started.

The [MARS runbook](b2-mars-deployment-and-acceptance-runbook.md) documents the deployment and
acceptance sequence but may not be executed until the private-serving rights record is confirmed.
No MARS or MOON access was performed. No B3 work was started.
