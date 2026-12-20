# B5g.4-R1 Production Acceptance Corrections

The owner reported both MARS and MOON running `a8f77f3238e1fcb2af712d7bcbcbd7d9d429f10e`,
schema `0040_generated_hardware_revisions`, with `pcx86-emucat-abi3-b5g4-r2`. The original
MOON operation was `a1f19f76-b0c1-4886-9103-62de3f65aa1e`. No live action is part of this
correction. The schema, runtime pins, 44 approved qualifications, protocol, native archives and
Windows Agent are unchanged.

## Firmware discrepancy

The full pinned system inventory has **118 source entries**, **114 original representation
records** with bytes, **69 distinct normalized payload identities** and **84 distinct asset/metadata
records** (69 available, 14 archival and one unresolved). A metadata record belongs to an asset,
not to each source; one asset can have equivalent originals and several sources. Normalized bytes
are verified on demand, not stored a second time. Component associations are separate from all
these counts and are neither inferred nor rewritten during ingestion.

The original MOON bundle provided only the 19 sources needed by the selected runtime catalog:
all 19 are exact members of the 118-source corpus, yielding 17 assets and 17 representations.
The gap is 99 source entries, not 101 missing assets. Legacy B3 originals and their
`browser_firmware_assets` metadata are not Firmware Library records. The physical bytes can
already be present, but the Library needs separate identities and provenance. The original
consolidation scoped its bundle to launch dependencies; it did not reconcile the full Library.

Both source payloads had null vendors. On MOON migration 0038 ran before any Library sources were
ingested, so it could not backfill them. The managed import now runs an exact path/digest
and unambiguous source-evidence check after ingestion, in the same SQL transaction. It fills
only blank vendors on unedited system assets; it leaves owner-edited or personally sourced
assets alone. Tuple manufacturer evidence is restricted to the same-family system BIOS paths
reviewed in B5g.3-R2. The source inventory can derive the firmware manufacturer label from its
directory, so other paths additionally require a source notice corroborating the vendor. An option
ROM, font, archival source or missing file without reliable vendor evidence stays unset. This is
not a new migration or a licensing determination.

MARS's original approved package contained all 118 entries; its **current** row counts are not
known without an owner read. On each host, the owner can verify system counts (no personal rows or
firmware bytes are printed; use the configured local DB name if different):

```bash
set -Eeuo pipefail
case "$(hostname -s)" in mars|moon) ;; *) echo 'Wrong host' >&2; exit 1 ;; esac
sudo mariadb --batch --skip-column-names emucat-db <<'SQL'
START TRANSACTION READ ONLY;
WITH system_sources AS (
  SELECT asset_id, original_sha256, format FROM firmware_library_sources
  WHERE JSON_VALUE(provenance, '$.kind') = 'repository'
    AND JSON_VALUE(provenance, '$.repository') = 'davidfriscia/pcjs'
    AND JSON_VALUE(provenance, '$.revision') = 'a76ee2e1ef147dffe78f90be99047362f2c7815f'
)
SELECT 'sources', COUNT(*) FROM system_sources
UNION ALL SELECT 'original representations', COUNT(DISTINCT asset_id, original_sha256, format) FROM system_sources
UNION ALL SELECT 'assets', COUNT(DISTINCT asset_id) FROM system_sources
UNION ALL SELECT 'normalized identities', COUNT(DISTINCT a.decoded_sha256)
  FROM system_sources s JOIN firmware_library_assets a ON a.id=s.asset_id
UNION ALL SELECT 'assets with vendor', COUNT(DISTINCT a.id)
  FROM system_sources s JOIN firmware_library_assets a ON a.id=s.asset_id
  WHERE JSON_VALUE(a.metadata, '$.vendor') IS NOT NULL
UNION ALL SELECT 'component associations', COUNT(DISTINCT h.emulator, h.route_digest, h.asset_id, h.original_sha256, h.format)
  FROM system_sources s JOIN hardware_firmware_associations h ON h.asset_id=s.asset_id;
ROLLBACK;
SQL
```

Compare the four core counts to 118 / 114 / 84 / 69. Associations or vendor counts are not
expected to be identical across hosts; compare those with each host's pre-update counts. Do not
import MOON inputs into MARS. If the MARS corpus is incomplete, record the discrepancy before
promotion rather than copying content or assuming the old record count still applies.

## Gallery and NVRAM

The Workbench and route already supplied the stable `pcjs` VM identity. The transactional
Gallery write rechecked that identity and owner, but did not accept a generated VM binding.
It now recognizes the immutable binding without requiring a particular hardware revision.
Private visibility, CSRF, deduplication, main screenshot and suppression behavior are unchanged;
native agent uploads still use their existing authorization path.

The Configurator and browser VM details surface backend-computed NVRAM capability. **Supported**
means the authenticated runtime, construction version/definition, chipset, BIOS and CGA font all
match the existing codec policy. **Not supported** means an applicable definition does not match.
**Not applicable** covers ABI 2 and unavailable or unresolved ABI 3 constructions. The Storage
Manager shows only verified Local/Server copies, disabled/unavailable/not-checked state, and the
last verified save/reset revision. Neither store has an authoritative saved-at field, so the UI
does not report a wall-clock timestamp.

Owner guest checklist:

1. Use the exact IBM AT 5170 Rev 3 CGA/type 2 or COMPAQ DeskPro 386 CGA Rev F/type 5 construction
   for v1. For a generated v2 machine, require the same reviewed chipset, BIOS and CGA font,
   with exactly those two firmware uses. Use the **Supported** display to confirm the actual
   preview/binding; a recipe family or name alone is not sufficient. In particular IBM 5160 and
   alternate EGA/VGA firmware are not the reviewed CMOS targets.
2. With the IBM Rev 3 BIOS use IBM Diagnostics 2.00 and complete Setup; the persisted marker is
   whether Setup completed. With the COMPAQ Rev F BIOS use COMPAQ SETUP 5.05 and select the other
   CGA column width (40/80). Only the reviewed setting is retained, not arbitrary CMOS or RTC.
3. Stop the VM. Use the existing Storage Manager Local save, reopen the Workbench in the same
   browser profile and cold boot. Confirm the guest setting and the Local saved revision. Then
   save to Server through the same flow and cold boot from a different browser profile using
   the Server copy; the Local data itself must not follow to the second profile.
4. Reconfigure hardware with the VM stopped. A different definition has its own NVRAM target;
   verify it starts without the old CMOS record. Returning to the exact previous definition can
   expose its old verified copy again. The stable VM and Gallery identities do not change.

## Owner sequence

Use the full verified `develop` SHA from the publication record as `Candidate`. Confirm both
installation identities before changing anything. Take no separate database or runtime update.

On MARS (exact runtime and B5g.4 qualification receipt must already be present):

```bash
set -Eeuo pipefail
[[ $(hostname -s) == mars ]]
Candidate='<full verified develop SHA>'
sudo /opt/emucat/tooling/bin/emucatctl update --yes --expect "$Candidate"
```

Accept Gallery, NVRAM and the MARS system census before the owner promotes only that SHA to
`main` using the [fast-forward procedure](05-merge-and-release-promotion-runbook.md). The R1
expected current `main` for that procedure is `a8f77f3238e1fcb2af712d7bcbcbd7d9d429f10e`,
not the older consolidation SHA printed in the historical example.

From the workstation, transfer only the new MOON bundle into the existing owner-private staging
directory. It contains the 118 system inputs (99 additions on a census-matching installation,
19 exact replays so their vendors can be reconciled). It contains no VM data, hardware package
or construction package. The unchanged qualification evidence is there for receipt verification,
not to requalify the runtime.

```powershell
$Bundle = 'C:\Users\david\.emucat-census\moon-b5g4\cumulative-bundle-moon-r1.json'
$Expected = '07c9bd1b80626ddc773268926927634307a611abe3768d9d1f319d244d1424d4'
$Moon = 'david@192.168.1.203'
if ((Get-FileHash -LiteralPath $Bundle -Algorithm SHA256).Hash.ToLowerInvariant() -cne $Expected) {
  throw 'Wrong R1 bundle'
}
ssh.exe -o BatchMode=yes -o StrictHostKeyChecking=yes $Moon 'test "$(hostname -s)" = moon && install -d -m 0700 ~/.emucat-census'
if ($LASTEXITCODE -ne 0) { throw 'Incorrect host or private staging unavailable' }
scp.exe -o BatchMode=yes -o StrictHostKeyChecking=yes -- $Bundle "${Moon}:.emucat-census/cumulative-bundle-moon-r1.json"
if ($LASTEXITCODE -ne 0) { throw 'Transfer not confirmed' }
```

On MOON, after the owner has promoted and verified that same SHA on `main`:

```bash
set -Eeuo pipefail
[[ $(hostname -s) == moon ]]
Candidate='<full approved main SHA>'
Admin='<existing EmuCat administrator username>'
Bundle="$HOME/.emucat-census/cumulative-bundle-moon-r1.json"
chmod 0600 -- "$Bundle"
printf '07c9bd1b80626ddc773268926927634307a611abe3768d9d1f319d244d1424d4  %s\n' "$Bundle" |
  sha256sum --check --status
sudo -v
read -rs -p 'EmuCat admin password: ' Password
printf '\n'
printf '%s\n' "$Password" |
  sudo /opt/emucat/tooling/bin/emucatctl update --yes --expect "$Candidate" \
    --admin "$Admin" --password-stdin --cumulative-bundle "$Bundle" \
    --restore-image mariadb:10.11.14 --persistent-storage-change
unset Password
```

The CLI must confirm the target, schema 0040 baseline, exact package, matched checkpoint/restore
and existing qualification state. There are no new one-time config or Nginx changes. Preserve
the new matched checkpoint. Use the [recovery runbook](08-recovery-and-rollback.md) with the R1
checkpoint and exact prior SHA; a code-only rollback does not undo the firmware import. Do not
restore the old schema-0032 checkpoint for this update.

## Validation and release evidence

The MariaDB 10.11.14 API regression lane, with the reviewed private hardware and firmware fixtures,
passed 13 tests, including private Gallery authorization, saving before and after a v2
reconfiguration, exact-path Vendor repair after 0038, idempotence, and Local/Server NVRAM isolation.
Native uploads and source-notice safeguards passed a separate 77-test MariaDB 10.11.14 lane.
The ABI 2 Creator regression verified capture and the private Gallery main image. Chromium saved
a generated v2 screenshot and confirmed it remained in the Gallery after hardware
reconfiguration. The separate IBM Diagnostics guest on legacy ABI 3 saved a screenshot and
verified Local and Server CMOS saves, cold reload, an independent browser profile and a
reset to initial state.
The exact replacement package also staged and imported via the Linux CLI, with stable corpus
counts across retries. No live data was used. Run the pre-publication gates on the exact
candidate and keep the result and full SHA with the local release record:

```text
pnpm exec eslint .
pnpm exec prettier --check .
pnpm build:contracts
pnpm -r check
docker build --progress=plain --no-cache-filter verify --file deploy/docker/api.Dockerfile --target verify .
docker build --progress=plain --no-cache-filter verify --file deploy/docker/web.Dockerfile --target verify .
bash deploy/test/integration.sh
pnpm --filter @emucat/api exec vitest run test/generated-machine.test.ts test/firmware-library.test.ts test/browser-workbench.test.ts test/browser-persistence.test.ts --maxWorkers=2
pnpm --filter @emucat/api exec vitest run test/browser-vm-creator.test.ts test/media-uploads.test.ts --maxWorkers=2
pnpm --filter @emucat/api test:e2e e2e/generated-machine.e2e.test.ts --maxWorkers=1
pnpm --filter @emucat/api test:e2e e2e/browser-construction.e2e.test.ts -t "persists guest CMOS" --maxWorkers=1
```

The real-guest lanes require the previously approved private fixture files, the immutable
R2 archive, a built production frontend and a disposable MariaDB database. Their results
do not replace owner checks on the actual deployed MARS and MOON hosts.
