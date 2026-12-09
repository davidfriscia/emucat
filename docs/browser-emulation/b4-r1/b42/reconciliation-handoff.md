# B5 Windows qualification and MARS handoff

**This is a plan, not authorization to execute B5 or B5a.** B4.2 used the pinned Linux
preview and synthetic assets. The original B3 inventory package, current production
inventory, private firmware/media, and qualified Windows build environment were not available.
No production qualification, publication, activation, or deployment took place.

## Automate before qualifying

| Stage                 | Available now                                                                                                                                                                                                                  | Implement in the separately authorized B5 session                                                                                                                                                                                                                                                                   |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Provenance and import | Offline v1 compiler, `prepare-package`, `verify-package`, `crosswalk`, `review-package`, coverage report, read-only admin evidence endpoints, and managed import with paired backup and exact retry.                           | Snapshot-scoped evidence exporter and review-material generator; prove complete membership enumeration and reject gaps instead of filling them with the 109 historical roots. Add a reconciliation report that distinguishes missing, conflicting, and attached.                                                    |
| Firmware              | Addressed originals, bounded original and decoded-byte integrity checks, source/format/role crosswalk, importer validation, and owner-scoped per-use serving.                                                                  | Metadata-only batch audit on the restored copy; categorize missing, corrupt, retired and unverified bytes by exact use, without downloading private firmware through an admin export or logging contents.                                                                                                           |
| Production artifacts  | PCjs Windows `--abi3-release`, upstream verifier, EmuCat strict archive/manifest/profile verification, acquisition and managed release tooling. Linux synthetic preview and public ABI 1/2 regression inputs are reproducible. | Windows front-end runner for an exact local **production** archive, isolated HTTPS origins and a normally verified application pairing. Record build provenance and compare repeats, then validate the downloaded release again. Do not admit the preview to production or relax verification to stage a candidate. |
| L2 POST               | Real Chromium/Nginx transport, native synthetic construction and representative Workbench tests. Capability guards allow an explicit, scoped eligibility review; they are not POST tests.                                      | Bounded multi-definition runner using authorized originals with sourced, deterministic POST/diagnostic milestones. Run against the actual isolated Workbench; select calibrated checks by hardware/firmware evidence, not package labels or a generic `Running` status.                                             |
| L3 guest and disk     | Existing private ABI 2 DOS boot/install/marker helper (`e2e/reference-dos.ts`); synthetic ABI 3 floppy, input, and ATA-write/capture tests.                                                                                    | Adapt the private fixture/helpers to ABI 3 representatives. Verify marker bytes and a guest-visible marker after cold restart, controller-specific failures, and discard on close. Record results and their scope before any approval.                                                                              |
| Evidence and review   | Distinct construction, qualification and eligibility records; exact-scope admin review; protected readiness and rollback tooling.                                                                                              | Machine-readable run/result manifest, explicit evidence-to-scope review, and read-only review proposal output. Do not post positive qualification from a test runner.                                                                                                                                               |

## 1. Pin inputs and restore a private copy

Use Windows x64 with Docker Desktop running Linux containers, Git, PowerShell 7, Chrome/Edge,
and the documented Node/npm/Java versions below. Have the owner identify the approved EmuCat
implementation SHA, the exact PCjs production **build source** SHA, and the private work
directory. Use a clean checkout for each SHA; `git rev-parse HEAD`, `git status --porcelain`,
and `git merge-base --is-ancestor <baseline> HEAD` are the checkout gates. Compare the PCjs
source against contractual merge `2aecac98c856c9de56567b8a1e8ffee1f9bcf906` and historical
engine `3f4b8fb08c8552256623b9ab93916beda1fa375c`. Neither contract SHA nor preview build
SHA establishes the production artifact's source. The original B3 population came from
`7461b71afee6af4ff997d65602ef33b9d9ad28f4`; keep that Git object available to the compiler.

The owner supplies the original B3 import package if retained, or a consistent backup of actual
B3/B4 membership, provenance and associated byte store, plus the authorized BIOS/font/guest
paths and expected guest milestones. The original package alone does not represent later
membership edits. Only the owner exports from MARS. Work against a private, disposable restore
of a matched DB/browser-media pair; never test against live MARS or MOON. Record backup and
schema identifiers, original pins, feature flags, VM and asset counts. Keep private data, logs
and cookies outside the repository, transcripts, cloud test artifacts and release assets.

## 2. Export and reconcile inventory

**Existing export mechanism:** on the private restored app, read through the authenticated
same-origin Hardware Library API. With an admin session, call these `GET` routes below
`/api/v1/admin/browser-library/hardware`. Use `?limit=100&offset=0` on each collection and
then follow `nextOffset` until `null`.

| Endpoints                                                        | Retain in the private raw snapshot                                                                                                                                                                            |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/imports`, `/imports/{id}`, `/imports/{id}/evidence/{document}` | Package digest, source revision, import metadata, and stored B3 inventory evidence where applicable.                                                                                                          |
| `/profiles`, `/profiles/{id}`                                    | Every profile and revision, each revision's `tupleIds`, original tuple source evidence, `evidenceSha256` from the server, firmware IDs, storage associations and existing per-membership construction digest. |
| `/firmware`, `/firmware/{id}`                                    | Exact asset ID, source/path, original and decoded digests/lengths, format and retirement state. No raw bytes.                                                                                                 |
| `/disk-templates`, `/disk-templates/{id}`                        | Template ID, controller, type, cylinders, heads, sectors per track, bytes per sector and retirement state.                                                                                                    |

The admin API has bounded detail views (100 revisions and up to 13,000 membership rows per
profile); it does not promise a transactional or exhaustive `REVIEW.json` export. Read from
a static verified snapshot. If the view might be truncated or any same-root membership cannot
be accounted for, **stop** and implement a bounded, read-only pagination/export mechanism on
that restored DB before proposing attachments. Do not hash reformatted API JSON in place of
the server's stored `evidenceSha256`. Do not use ad hoc SQL writes or reimport B3 on a populated
installation.

For the stored B3 receipt, start with `hardware-configurations`, `normalized-hardware-profiles`,
`source-evidence`, `firmware-assets`, `firmware-dependencies`, `hard-disk-geometries`,
`hardware-disk-compatibility` and `unresolved-references` as the `:document` values. Treat this
evidence as historical. Join current `revisions[].tupleIds` to `tuples[].id`, and join the
firmware and disk detail by `firmwareId` and `templateId`; do not infer associations by name.

Materialize each exact reviewed historical definition from separately verified source closure,
hardware facts and joined asset/disk evidence, not from the candidate or tuple label alone.
For a single dry run, `REVIEW-one.json` is `{version:1,candidate,inventory}` as in the
[crosswalk schema](../b3-crosswalk-and-migration.md#read-only-dry-run). For batch package review,
`REVIEW-batch.json` is an array of `{definitionDigest,assets,disks,inventory,attach}` entries;
each historical inventory row additionally includes `tupleEvidenceSha256`. Set `attach` to
the exact selected membership only for approved unique matches, or `null` otherwise.
No `REVIEW.json` generator currently ships.

Use absolute paths (`pnpm --filter` changes the working directory). From EmuCat root, after
installing the frozen workspace dependencies, run:

```powershell
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$Baseline = Join-Path $PWD 'docs/browser-emulation/b4-r1/inventory-results.json'
corepack.cmd pnpm build:contracts
corepack.cmd pnpm --filter ./apps/api pcx86:construction prepare-package $Pcjs $Baseline "$Out/inventory.json"
corepack.cmd pnpm --filter ./apps/api pcx86:construction verify-package "$Out/inventory.json"
corepack.cmd pnpm --filter ./apps/api pcx86:construction crosswalk "$Out/REVIEW-one.json"
corepack.cmd pnpm --filter ./apps/api pcx86:construction review-package "$Out/inventory.json" "$Out/REVIEW-batch.json" "$Out/reviewed.json"
corepack.cmd pnpm --filter ./apps/api pcx86:construction verify-package "$Out/reviewed.json"
```

The package verifier and offline crosswalk are read-only; neither proves that a database
attachment will succeed. The managed importer is the transactional, drift- and byte-checking
gate. Rehearse the reviewed import on the restored environment after 0029/0030. Record the
reviewed digest, matched/blocked counts, unchanged ABI 1/2 VM and asset identities, attached
digest per membership and the identical retry receipt. Stop on conflicts, omitted competing
memberships, drift/retirement or asset-integrity failures and regenerate the review. Never
overwrite a stored binding.

### Firmware gate

Verify original bytes under `<browserMediaRoot>/firmware/originals/<originalSha256>` against
the stored original hash and length. Use the repository's production format decoder and
`readDecodedFirmware` via the importer or launch preparation to validate the decoded bytes
against each use's exact length and SHA-256. Check distinct use IDs, consumer/role/format,
source revision and path, and exact slot/table/type/CHS. A valid original is not evidence that
the decoded ROM/font or the association is correct. For missing/corrupt assets, verify an
authorized matching backup privately or arrange a reviewed new revision through supported
workflows; do not edit hashes or replace bytes under an existing identity. Log only IDs,
lengths, digests, failure categories and review references.

## 3. Build and qualify the exact production artifact

Follow [PCjs's pinned Windows build instructions](https://github.com/davidfriscia/pcjs/blob/2aecac98c856c9de56567b8a1e8ffee1f9bcf906/tools/emucat-runtime/abi3/build.md).
They require Node `22.22.3`, npm `10.9.8`, Java `21.0.11+9-LTS-211`, `tar.exe` and the
locked Gulp/Closure dependencies. Confirm the approved source has the production build mode.
From the verified PCjs checkout, with `$Release` set to the approved release ID and `$Out`
an absolute private evidence directory:

```powershell
npm.cmd --prefix tools/emucat-runtime ci --ignore-scripts --no-audit --no-fund
npm.cmd --prefix tools/emucat-runtime run build -- --abi3-release $Release "$Out/release-a"
npm.cmd --prefix tools/emucat-runtime run build -- --abi3-release $Release "$Out/release-b"
$A = Get-Item "$Out/release-a/$Release.tar"
$B = Get-Item "$Out/release-b/$Release.tar"
$Sha = (Get-FileHash $A.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
if ($A.Length -ne $B.Length -or $Sha -ne (Get-FileHash $B.FullName -Algorithm SHA256).Hash.ToLowerInvariant()) {
  throw 'Production archive builds differ'
}
foreach ($Build in @('release-a', 'release-b')) {
  node tools/emucat-runtime/abi3/verify.mjs "$Out/$Build" $Sha $A.Length
}
```

Record both clean builds, exact `sourceCommit`, toolchain, archive length/digest, file manifest
digest and capability profile ID/version/digest. Prepare the independent external pin from
the reviewed measurements and the production schema, not from a renamed preview pin. Run
PCjs's wire/compiled/runtime/media/resource checks against the same production bytes using
[its verification guide](https://github.com/davidfriscia/pcjs/blob/2aecac98c856c9de56567b8a1e8ffee1f9bcf906/tools/emucat-runtime/abi3/verification.md).
Then stage the same bytes in the disposable EmuCat production-pairing runner (missing; see
above) and run the qualification gates below. Only after approval, have the authorized PCjs
release operator publish the allowlisted runtime release and detached checksum from those exact
builds, with the tag resolving to the build source. B4.2 grants no permission to write to PCjs.
Download using EmuCat's implemented `node deploy/bin/browser-runtime.mjs acquire PIN CACHE`,
then `verify PIN CACHE`; compare to the independently recorded candidate. Any difference
invalidates the pairing and its evidence.

### POST, functional coverage, and evidence

For L2, use the [qualification strategy](../../assessments/b4-r1/08-qualification-strategy.md).
Run serially with fresh frames and session IDs, strict CSP and verified private firmware; bound
asset transfer, handshake, construction, POST and disposal. Observe expected firmware POST
milestones or documented diagnostics, not a running CPU or nonempty canvas. Check exact
reported topology, empty slots where supported, key make/break/release and cleanup. Retain
separate classifications for unsupported, misconfigured, skipped and timed out. Do not
promote successful siblings or all 88 definitions based on representative runs.

For L3, cover PC floppy, XT with and without HDD, AT install/disk-write, XT EGA, dual-display
selection, serial mouse guest consumption and DeskPro VGA/COMPAQ type 5 (`940/6/17/512`).
Choose guests approved for each exact configuration. Check write-protected floppy exchange,
wrong geometry refusal and useful busy cases. Write a unique guest marker, Stop and verify
stable capture has the exact slot/geometry and marker, Start a fresh runtime without saving
RAM/CPU state, and read the marker in the guest. Verify Close discards the volatile copy and
that an uncertain capture is not reported as retained. Do not require all definitions to
install a guest OS, or infer coverage of another firmware, controller, or display mode.

Rerun the historical **ABI 2 real guest** case separately at the approved EmuCat revision:

```powershell
$env:EMUCAT_B4_LOCAL_DOS_E2E = '1'
$env:EMUCAT_HARDWARE_TEST_PACKAGE = $OriginalPrivateB3Package
$env:EMUCAT_B2_RUNTIME_ARCHIVE = $PublicB4Archive
$env:EMUCAT_B2_RUNTIME_PIN = (Join-Path $PWD 'deploy/browser-runtime-pin.json')
$env:EMUCAT_B2_DOS_BIOS = $AuthorizedBios
$env:EMUCAT_B2_DOS_CGA = $AuthorizedCga
$env:EMUCAT_B2_DOS_FLOPPY = $AuthorizedDosFloppy
$env:EMUCAT_BROWSER_PATH = $Chromium
corepack.cmd pnpm --filter @emucat/api test:e2e e2e/browser-workbench.e2e.test.ts --maxWorkers=1
```

Set disposable MariaDB `DB_PORT` and `MARIADB_ROOT_PASSWORD` without logging secrets. The
test is **“creates PC, XT and AT machines in EmuCat and boots PC-DOS on each with the bridge 2
runtime”**. It boots the pre-existing reference machine, creates the B4 models, boots PC-DOS
3.30, installs and cold-boots XT/AT, and verifies private gallery and deletion. Verify the
unchanged B4 archive digest `39b1be28e305199178adb2235ac1fb57685e37687153ebddc53d31ffc895c535`,
not the ABI 1 archive, despite the names of the input variables.

Keep a versioned, private result manifest: application and PCjs commits, pin/manifest/profile,
review-package digest, exact membership/definition, authorized firmware and guest hashes,
test ID, host/browser/DB versions, geometry, timing, milestone/marker digests, status and
failure reason. Record retries as separate attempts. Do not attach private bytes or
identifiers to public results. After owner review, submit only the explicit exact-scope
qualification decision through [Hardware Library administration](implementation.md#runtime-and-compatibility).
Preview, structural admission, existing ABI 1/2 evidence and historical declarations never
transfer automatically.

## 4. Separate owner authorization for MARS

Before any update, require qualified and published production bytes, the reviewed EmuCat
commit and independent pin, verified restore rehearsal, private reconciliation and eligibility
evidence, host ingress smoke on supported Docker, an approved additional TLS origin and port,
and a known rollback target. Close Workbenches. Record the running version/flags and make a
matched verified MariaDB/browser-media backup plus the regular media and notes backups.
Preserve the B4 pin and service. Use the host's `/opt/emucat` layout and
[deployment backup procedure](../../../deployment.md#12-backups-and-recovery).

Use source from the exact approved commit to run `sudo deploy/bin/emucatctl install`; then
use `/opt/emucat/tooling/bin/emucatctl check`, `status`, `check-update` and the approved
`update --yes --expect "$APPROVED_COMMIT"` with the
[optional ABI 3 pin and origin configuration](implementation.md#optional-production-activation).
Confirm `/api/v1/ready`, 0029/0030, the application commit, and immutable runtime HTML/manifest
on each configured digest URL. Apply the accepted reviewed package only after the matching
service is ready:

```sh
sudo /opt/emucat/tooling/bin/emucatctl import-browser-construction \
  --expect "$ACCEPTED_PACKAGE_SHA256" < "$PRIVATE_REVIEWED_PACKAGE"
```

Verify receipts and preserved legacy bindings before recording approved scoped reviews.
Check the intended Creator options, private asset refusal on the runtime origin, a representative
owner Workbench and unchanged ABI 2 and native workflows. No Windows Agent update is required.

Stop on an integrity, ingress, migration, backup or evidence failure. Withdraw the affected
exact scope or revert activation in the next approved release; already running frames must
be closed. Use `emucatctl rollback-app --to "$PREVIOUS_COMMIT"` only when the schema guard
permits and both releases' pinned artifacts are retained. Otherwise take the app offline and
restore the matching verified database and browser-media pair with the corresponding application
and pin, following the [B3 recovery procedure](../../b3-mars-deployment-and-acceptance-runbook.md#4-failure-and-recovery).
Do not modify an applied migration or use SQL to undo attachments or qualification.
