# B5.4 MARS offline census and reconciliation

**The target-specific construction and qualification packages are prepared.** The
2026-12-10 backup matches all 20 intended exact scopes. It does not establish live
eligibility or the integrity of firmware files on MARS. Release, pin activation and
deployment were not performed.

## Input and isolation

The owner reported MARS `test` on `develop` at
`de2702fdcab576d79d9fb7656878eae610309f52`, healthy, no update running and no installed
census exporter. This status was not queried remotely. The local EmuCat baseline
`b2322a3c1c50215d064ca7cd36d937d810f43438` and PCjs baseline
`2aecac98c856c9de56567b8a1e8ffee1f9bcf906` matched their clean checkouts and remote refs.

The supplied backup, `%LOCALAPPDATA%\EmuCat\B5-MARS-Census\emucat-db-20261210T105801205Z-manual.sql.gz`,
was exactly **409,465 bytes**. SHA-256 was
`3196c02ae337605ed918f60e76355dfa625cb02e9d3a27e7e7e91afbc24ca348`. `gzip -t` passed
and the SQL restored with no errors; the original file's digest was unchanged at
the end. This is a measured checksum, not a comparison to a separate owner-supplied hash.

The restore used MariaDB 11.8.9 in a disposable Docker internal network with no
published database port. The fixed API image
`emucat-api:8839bdc7bd917f4d0417ab22db32a1d491772c77` ran
`node dist/db/migrate-cli.js`: 28 migrations were already present; only
`0029_browser_machine_construction` and `0030_browser_construction_qualification`
were applied, to the copy. `node dist/browser-construction/inventory-export-cli.js`
then generated the consistent census. The temporary database, media volume and
network were removed and their absence verified. The original backup and evidence
were retained locally, outside Git.

## Actual backup census and matches

The backup contains one B3 import receipt, **81 profiles and 130 exact tuple records**
in 133 memberships (130 draft, three published), with 357 tuple-to-firmware and 96
tuple-to-disk relations. Existing tuple statuses were 66 Inventoried, 62 Experimental,
one Validated and one Unsupported; these are legacy catalogue facts, not ABI 3
qualification. There were no ABI 3 attachments, VM bindings or qualification reviews
before rehearsal.

`pnpm --filter @emucat/api pcx86:construction reconcile-inventory` used the approved
PCjs source, construction inventory, historical package, actual backup census and
pinned capability profile. The 130 dispositions were **85 unique exact matches,
3 multiple matches, 21 without an XML match, 18 unsupported, 2 incomplete and
1 unresolved dependency**. The package has 88 immutable definitions from the
109 native XML roots, with exactly 85 proposed attachments.

| Historical root (relative to `machines/pcx86`) | Backup memberships                     | Result                           |
| ---------------------------------------------- | -------------------------------------- | -------------------------------- |
| `ibm/5150/cga/256kb/machine.xml`               | Revision 1 draft; revision 2 published | Both still match; no attachment. |
| `ibm/5160/cga/640kb/machine.xml`               | Revision 1 draft; revision 2 published | Both still match; no attachment. |
| `ibm/5170/cga/1024kb/rev3/machine.xml`         | Revision 1 draft; revision 2 published | Both still match; no attachment. |

The newer or published revision is not evidence of the intended exact attachment.
These three roots remain excluded; none is one of the 20 reviewed scopes. Do not
retire revisions, remap VMs or force an association to remove ambiguity.

All **16 Experimental and 4 Validated** proposals matched the backup's exact
profile/revision/tuple ID, definition, firmware-use metadata, artifact and capability
profile, and applicable primary HDD template. The original evidence references and
digests were kept. All 20 match draft memberships across **11 exact profile/revision
pairs**. On MARS the owner must explicitly approve the reviews and publish the
intended revisions; the dry run does not do either. Both regenerated packages match
their previously verified counterparts byte for byte.

## Import rehearsal and binding preservation

- `pcx86:construction verify-package` succeeded. The actual
  `node dist/browser-construction/import-cli.js --expect SHA256` then inserted and
  recorded 88 definitions and attached 85 memberships **on the copy**. Identical
  retry: zero definitions inserted, zero newly recorded and zero attachments.
  This is an import rehearsal, not a no-write endpoint or an operation on MARS.
- `auditInventoryFirmware` checked the SQL metadata against the **local historical
  B5 rehearsal** media, not files taken from MARS. It verified 356 of 357 catalogue
  uses and all 225 proposed attachment firmware uses. The one unverified catalogue
  use was outside the proposal. This does not replace physical firmware verification
  against the actual MARS storage during live import.
- The `prepare-qualification` CLI rebuilt the exact B5.3 envelope using the matched
  evidence and reviewed bootstrap manifest. The API's
  `reviewConstructionQualificationBatch`, invoked in the same transaction path as
  the dry-run handler, returned `ready-for-approval` for all 20. A repeat was
  identical; the review ledger stayed at zero. The HTTP or publish endpoint was not
  invoked in this rehearsal; previous B5 tests cover authorization and publication.
- Ordered identity and row digests matched before migration, after migration and
  after the rehearsal: **11 VM catalogue identities, two browser VM rows, one
  legacy hardware binding and one reference binding**. No construction binding was
  created for a VM. The private digest reports contain counts, not VM names or user data.

## Private output and readiness

Output root:
`%LOCALAPPDATA%\EmuCat\B5-MARS-Census\offline-reconciliation-1796900522`

| File                               |     Bytes | File SHA-256                                                       |
| ---------------------------------- | --------: | ------------------------------------------------------------------ |
| `mars-construction-census.json`    |   245,718 | `ad26dcc8f0edbd858c948446cc3d6a4044fa538bfcb371b4f38e7d6815f14cc7` |
| `mars-construction-proposal.json`  | 1,249,740 | `d167366b2b8955ff26527e77bf420668acf7b72721af5afb6d4a8995682c9d55` |
| `mars-qualification-proposal.json` |    23,754 | `f58618a18181744b65a1fb509e402078b47beaf232e1550cd3f1f72861a2db13` |
| `qualification-scope-matches.json` |     7,371 | `faff34108d7fdeb2a943987cc1dce29262c4c35299fe333decee4bb37c06d2ea` |
| `qualification-dry-run.json`       |     7,098 | `9b09433044887f98c17b40717e4f938773d71169be83fe770bbe59a2fced4a16` |

The canonical census digest is
`5659d7bd49998a4db429cd00f9f752925dfadd475a5cedf17696fe99b69f34fa`.
The construction **canonical package digest** to pass to `--expect` is
`b7b6032011415ab592b0ef7ec8cd1c5ee7e229fce6060a7e6cb207dab87c756b`,
not its transport file hash. The qualification file is canonical JSON, so its file
SHA-256 equals the dry-run package digest. Do not submit it for publication without
checking the current live dry-run output.

**Recommendation:** continue toward the controlled 20-scope release; the offline
inventory gate for this backup is closed. Before operational publication, the owner
must confirm the three HTTPS origins and enable immutable releases in PCjs, then
authorize release publication and verify the downloaded archive before pin activation.
For the authorized deployment, take a new matched SQL/media backup, export the current
census from the updated app and compare it with this snapshot before import; a changed
census requires renewed reconciliation. Run the actual importer, which verifies the
attached firmware bytes on MARS, and repeat the protected qualification dry run. Publish
only the approved reviews and intended draft revisions, and verify the legacy bindings
and the eligibility boundary using the [MARS runbook](mars-deployment-runbook.md).
No software feature, schema, protocol, or Agent change was introduced in B5.4.
