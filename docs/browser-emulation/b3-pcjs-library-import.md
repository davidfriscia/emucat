# B3 PCjs hardware library population

B3 imports inventory and original firmware into the private EmuCat library. It does not create
or modify a VM, launch an emulator, fetch a URL, ingest install/demo media, or republish PCjs
content. B2 Workbench launch and existing media bindings are unchanged. Follow
[ADR 0071](../decisions/0071-separate-technical-development-and-licensing.md): source provenance
is technical evidence, not a license assertion or a grant of redistribution rights.

## Inputs and local preparation

Required: Node 22, the built API, Git, and a **local** PCjs object database containing
`davidfriscia/pcjs@7461b71afee6af4ff997d65602ef33b9d9ad28f4`. There is no network or
working-tree fallback. `prepare-source` runs the reviewed inventory generator from the B0.3
assessment with the selected source pin in a temporary directory. It requires Python 3 with
PyYAML (`py` on Windows, `python3` elsewhere); it checks the generator's SHA-256 before running
it. Machine definitions are parsed as data. To reuse previously generated evidence, run
`prepare PCJS_REPOSITORY INVENTORY_DIRECTORY OUTPUT` instead.

```powershell
$pcjs = 'C:\Users\david\src\pcjs'
$emucat = 'C:\Users\david\src\emucat'
$package = '<absolute path to a new private JSON file outside both repositories>'
$generator = 'C:\Users\david\emucat-assessments\browser-emulation\pcjs\inventory\inventory.py'
corepack.cmd pnpm --filter @emucat/contracts build
corepack.cmd pnpm --filter @emucat/api build
Set-Location $emucat
node apps\api\dist\browser-library\hardware\cli.js prepare-source $pcjs $generator $package
node apps\api\dist\browser-library\hardware\cli.js preview $package
node apps\api\dist\browser-library\hardware\cli.js verify $package
Get-FileHash -LiteralPath $package -Algorithm SHA256
```

The assessment and the PCjs repository are not dependencies after preparation. The nine inventory
JSON documents and supplemental firmware-dependency, hardware-disk and B0.2 compatibility CSVs
are verified against the approved B0.3 data digests. Other CSV files duplicate existing JSON.
Supplemental CSVs retain the analysis evidence with normalized LF line endings, not as runtime
parameters. The toolchain manifest is not packaged because
it embeds local paths, remotes and unrelated working-tree status. Its `pinned_commit` and PCx86
versions are recorded by the package and inventory. Do not adjust a digest to make a different
source or inventory pass: review and version a changed population package.

The canonical JSON manifest contains the source, inventory documents and a digest-keyed base64
map of **unchanged** Git blob bytes. Preparation accepts only known inventory paths in the PCx86
source tree and the one allowlisted CPU diagnostic. Extraction requires a regular Git blob at the
pin, checks size and digest and does not follow symlinks, filters, checkout conversion, replacement
Git objects or remote references. Verification requires exact canonical encoding, all required
originals and all 26 referenced PCjs ROM decodings. Other local original representations (`bin`,
`rom`, `hex`, `sdf`, `txt`, and unbound JSON/JSON5) are preserved byte for byte as evidence; they
are not automatically decoded, served or considered runtime-compatible. Inventory references to
demonstration mounts, unresolved/external assets and optional devices are retained only as
evidence; they are not used by the curated launch tuple. No occupied or blank disk images are
packaged. The one missing JRBIOS reference has metadata but no bytes. The two unresolved AT
type-0 drive observations are retained and previewed without a usable disk template.

Expected package:

| Check              | Result                                                                                                                                     |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Package size       | 16,901,622 bytes                                                                                                                           |
| SHA-256            | `84d5a66f55d34b58f03eeff946f68d636610b0d7740b7ee2db8220b17cbee080`                                                                         |
| Hardware           | 81 normalized groupings, 130 explicit observed definitions (129 PCx86 2.30, one 3.01 evidence-only)                                        |
| Disk catalog       | 72 controller/type keys, 54 exact CHS geometries                                                                                           |
| Firmware inventory | 104 local originals (10,639,664 bytes), 1 missing; 101 unique original digests (10,457,344 stored bytes); 26 verified referenced decodings |
| B2 qualification   | `config-f8611ecfdd546471bc08` only, IBM AT 5170 Rev 3, PCx86 2.30 and exact B2 runtime/adapter                                             |

Keep this private package outside both repositories and out of EmuCat images, PCjs distributions
and public artifacts.
`preview` and `verify` take one local file and emit metadata only; neither opens the
database, writes storage, fetches assets or bypasses the actual verification step.

## Import and rollback

For a separate source revision, pass its exact Git commit as a fourth `prepare-source` argument.
This produces format 2. Review `preview` and the source diff, then provide a SHA-256 obtained
from that review to `emucatctl import-browser-library --expect "$PACKAGE_SHA256" < "$PACKAGE"`.
The first population remains format 1. Format 2 requires an already imported baseline and cannot
confer B2 qualification. It retains the stable source tuple IDs in evidence, adds new immutable
tuple and firmware records with source-scoped IDs, and appends a draft revision to shared profiles.
It reuses identical controller/type geometry and immutable original bytes. A changed geometry for
an existing controller/type or a second digest for the same source stops the transaction rather
than overwriting anything. Existing administrators' revisions, retirement flags and reference
bindings are not reset.

Use the operator deployment procedure with the app lock and a matching **pre-import** backup of
the database and browser media:

```sh
emucatctl import-browser-library < /private/path/b3-pcjs-hardware-7461b71-complete.json
```

Apply migration `0025_browser_hardware_library` with the deployed
API migrations before import. Ensure the configured browser media root exists, is private and
writable to the API user, and supports hard links. The wrapper calls the following from the
deployed API directory, with normal API environment and the binary package on stdin:

```sh
node dist/browser-library/hardware/cli.js import < /private/path/b3-pcjs-hardware-7461b71-complete.json
```

Do not pipe the file through a text reader (including PowerShell `Get-Content`). On Windows,
use `cmd.exe` binary redirection or launch the process with a binary input stream.
The command verifies the whole package and checks migration history before import. Success is
JSON with `status: "imported"` or `"already_imported"` and the verified preview. Proof of no
changes to the reference VM is separate from proof of package integrity.

The original byte address is `<mediaRoot>/firmware/originals/<original-sha256>`. Placement first
writes and syncs a staging file, links it to an exclusive digest address, then syncs the
directories and checks the file; an existing conflicting file causes failure without overwrite.
The import transaction publishes the inventory/relationships as one batch, with source commits
serialized through the import row. An interrupted import can leave verified but unreferenced
digest files or a staging file with prefix `.staging-`; it cannot leave a partial catalog.
An exact retry checks all existing originals and restores missing originals from the verified
package. Investigate mismatched bytes offline; never overwrite a different object at a digest
address. Remove abandoned staging only with the importer stopped and after identifying it as
abandoned; do not delete canonical objects to retry. Restore the matched database and media
backup to roll back the import; do not reverse the migration.

B2 decoded BIOS and CGA artifacts are still read from `firmware/<decoded-sha256>.bin`.
Two explicit role/digest associations reconcile B3 originals with B2; the importer does not
create, rewrite, or require a B2 VM, decoded file, or installation floppy. Compared to original
Git blobs, B2 source files can have a different text serialization; compare the decoded SHA-256
for runtime identity. Browser hardware availability requires the exact qualified B2 runtime,
a published profile revision containing the tuple, matching non-retired firmware and AT type 2
dependencies, and verified original **and existing decoded** firmware. Without these the catalog
is browsable but the tuple is not available. This does not alter B2's existing launch path.
An owner-guarded B2 integration may call
`verifyB2LibraryReconciliation(pool, mediaRoot, { bios_sha256, cga_sha256 })` with the
existing VM binding. `not_imported` preserves the pre-import path; `verified` confirms both
role/digest matches and originals/decoded bytes; `unavailable` explains an imported but
inconsistent binding. It is independent of B3 publication and retirement.

## Admin API and limits

Mount `registerBrowserHardwareLibraryRoutes` below the versioned API prefix and feature guard.
Dependencies: database pool, normal session and cookie policies, browser `mediaRoot`, optional
`publicOrigin` and optional `runtimeUrl`. The routes require an administrator session; writes
add standard same-origin and CSRF checks. Metadata is non-cacheable; none of these routes serves
firmware bytes.

| Relative to `/admin/browser-library/hardware`                           | Method and semantics                                                                                                                           |
| ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `/imports`, `/profiles`, `/firmware`, `/disk-templates`                 | `GET`; `{items,nextOffset}`, `limit` 1–100, `offset` 0–10000, optional bounded `q`                                                             |
| `/imports/:id`, `/profiles/:id`, `/firmware/:id`, `/disk-templates/:id` | `GET`; imports have preview, records have source evidence; profile has up to 100 latest revisions and its observed tuples                      |
| `/imports/:id/evidence/:document`                                       | `GET`; retrieve one bounded source evidence document by its manifest key                                                                       |
| `/profiles/:id/revisions`                                               | `POST` `{title,defaultTupleId,tupleIds}` → `{revision}`; choose explicit tuples already attached to the same profile                           |
| `/profiles/:id/configuration-drafts`                                    | `POST` an explicit CPU, memory, video, floppy, firmware, disk and evidence configuration to create a new experimental tuple and draft revision |
| `/profiles/:id/revisions/:revision`                                     | `GET`; fetch a numbered revision, including when outside the profile's 100 most recent revisions                                               |
| `/profiles/:id/revisions/:revision`                                     | `PATCH` `{title,defaultTupleId,tupleIds}` → `204`; atomically edit a draft only, `409` once published or retired                               |
| `/profiles/:id/revisions/:revision/publish` or `/retire`                | `POST` → `204`; draft → published → retired only                                                                                               |
| `/firmware/:id`, `/disk-templates/:id`                                  | `PATCH` `{retired}` → `204`; changes selection eligibility only, never bytes, provenance or geometry                                           |

Profile lists also accept exact `family` (e.g. `ibm/5170`), tuple `qualification`,
latest revision `state`, and `sort=family|title|recent`. Firmware and disk lists accept
`retired=true|false`. Firmware `status: "imported"` is inventory state, not a launch integrity
claim.

The first revision of each grouping is draft. Edit its title, default and selection before
publication, or create a new numbered draft to revise a published profile; database guards
preserve the content and selections of published/retired revisions. Publishing does not change
tuple qualification. Qualification is separate from availability. The exact validated launch config has two
1.2 MiB floppy bays and AT type 2 `615/4/17/512`; same-sized AT type 10 is a different template,
not an acceptable replacement. A tuple links an observed controller/drive index to a template,
never a capacity-based list of alternatives. Firmware mappings, address, aliases, composition
evidence, devices, RAM defaults and optional settings are preserved from inventory; these are
not mixed into a Cartesian product or runtime inputs. Firmware associations are selected by
choosing source-defined bundled tuples, not by injecting arbitrary firmware or recombining
individual tuple bindings. This milestone does not add a Creator,
blank disk serving, generalized runtime configuration or a second reference VM.

## Verification

Run the dedicated tests against disposable local MariaDB (configured as in `docs/testing.md`):

```powershell
$env:EMUCAT_HARDWARE_TEST_PACKAGE = (Resolve-Path var\b3-pcjs-hardware-7461b71-complete.json).Path
corepack.cmd pnpm --filter @emucat/api build
corepack.cmd pnpm --filter @emucat/api test test/browser-hardware-library.test.ts --maxWorkers=1
```

The package-backed test requires the private file and is skipped when absent. It uses a uniquely
named DB, invokes the exact binary-stdin CLI and exercises failure/retry, B2 asset preservation,
exact CHS and the admin lifecycle. No agent, native archive, protocol, disk format or engine
release changes are required.
