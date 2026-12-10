# Historical inventory and target reconciliation

The recovered original B3 v1 `emucat-pcjs-hardware-library` package is 16,901,622 bytes,
SHA-256 `84d5a66f55d34b58f03eeff946f68d636610b0d7740b7ee2db8220b17cbee080`, source
`7461b71afee6af4ff997d65602ef33b9d9ad28f4`. It remains outside Git under local session
`c061f800-9847-430a-94e5-52caed856286`, `files\b3-pcjs-hardware-7461b71-complete.json`.
The package pins 130 historical tuples in 81 normalized profiles. Separately the native
assessment covers 109 XML roots, of which 88 have canonical projected definitions.

The metadata-only census uses a bounded consistent database read. It records the original
import receipt, raw tuple evidence digest, exact firmware/disk associations, every revision
membership, existing attachment and retirement. The offline reconciler independently
recompiles pinned Git source, verifies the baseline and snapshot, compares exact topology
and associations, and checks admission against the pinned capability profile. It never
chooses a tuple by name, RAM or disk size, and never chooses between multiple memberships
using publication state or recency. A generated attachment is a review **proposal**.

The historical local rehearsal found 85 exact attachments and three definitions whose exact
tuples had multiple membership revisions. The 21 unprojected XML roots remain unprojected
(`18` unsupported constructions, `2` ambiguous semantics, `1` unresolved source), and 21
separate historical JSON candidates have no exact XML match. The v1 local review
proposal canonical digest is `b7b6032011415ab592b0ef7ec8cd1c5ee7e229fce6060a7e6cb207dab87c756b`.
The proposal file SHA-256 is `d167366b2b8955ff26527e77bf420668acf7b72721af5afb6d4a8995682c9d55`.
The importer inserted 88 definitions and attached 85 without altering tuple, firmware,
disk-catalogue or existing VM binding records; an exact retry did not insert new records.
Of 357 historical firmware uses across 27 assets, 356 had a verified original and decoded
blob; one use had no decoded identity. Review and evidence remain separate from import.

To reproduce on Windows with the approved PCjs clone, historical package, exported target
census, and verified extracted `profile`, set `$Pcjs`, `$Historical`, `$Snapshot`,
`$Profile`, `$ProfileSha256`, `$Inventory`, and `$Proposal` to those exact inputs/outputs:

```powershell
fnm exec --using=22.22.3 corepack.cmd pnpm build:contracts
fnm exec --using=22.22.3 corepack.cmd pnpm --filter @emucat/api pcx86:construction prepare-package $Pcjs (Resolve-Path docs\browser-emulation\b4-r1\inventory-results.json).Path $Inventory
fnm exec --using=22.22.3 corepack.cmd pnpm --filter @emucat/api pcx86:construction reconcile-inventory $Pcjs $Inventory $Historical $Snapshot $Profile $ProfileSha256 $Proposal
fnm exec --using=22.22.3 corepack.cmd pnpm --filter @emucat/api pcx86:construction verify-package $Proposal
```

Use a fresh private output path; the tool refuses overwrite. Keep the JSON report, proposal
and snapshot private. `audit-inventory-firmware SNAPSHOT MEDIA_ROOT` uses the same CLI to
verify the actual original/decoded storage files on a candidate media root. A local
historical rehearsal is not target evidence: take a fresh managed target export and review
every conflict, unsupported, missing, or multiple match before import. The importer
rechecks the revision census and bytes and refuses stale or conflicting proposals.

## Three historical revision ambiguities

The exact historical memberships below exist in both revisions 1 and 2. A published or
newer revision is not, by itself, evidence that it is the intended association.

| XML root relative to `machines/pcx86`  | Historical tuple              |
| -------------------------------------- | ----------------------------- |
| `ibm/5150/cga/256kb/machine.xml`       | `config-9fbbe8a61850c1a18cd8` |
| `ibm/5160/cga/640kb/machine.xml`       | `config-82fd7b5061557fcf79ef` |
| `ibm/5170/cga/1024kb/rev3/machine.xml` | `config-f8611ecfdd546471bc08` |

When authorized, the owner can supply only the read-only target census from a healthy
release with B5 export tooling:

```bash
umask 077
sudo /opt/emucat/tooling/bin/emucatctl export-browser-construction > mars-construction-census.json
```

The offline `reconcile-inventory` command automatically rechecks exact membership with
that file. If both exact memberships remain, the tool must continue to refuse automatic
selection; an exact target-specific reviewed membership would be needed. Do not retire a
revision, remap a VM, or block the other exact associations to get a unique result.

The [B5.4 MARS backup census](mars-offline-reconciliation.md#actual-backup-census-and-matches)
confirmed both memberships still exist for all three tuples: draft revision 1 and
published revision 2. They remain excluded, independently of the 20 qualification scopes.
