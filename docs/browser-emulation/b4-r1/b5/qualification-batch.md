# Review qualification evidence in batches

Use [Qualification Management or `emucatctl`](qualification-management.md) on B5.6
for review and publication. Package preparation below is unchanged; the REST calls
are a reference for the original qualification-only endpoints.

This procedure records explicit, exact-scope reviews. It does not publish Hardware Library
revisions or bypass the Creator/Workbench resolver. A draft membership stays unavailable;
existing qualification, firmware, capability, ownership and runtime checks still apply.

## Prepare and inspect

Use the verified construction proposal produced from the same target census. In a private
directory, choose one **passing** L2 or full L3 record per membership; carry the original
records and screenshot files separately. A partial guest run, a foreground canvas, and an
inconclusive firmware prompt are not promotable. On Windows:

```powershell
fnm exec --using=22.22.3 corepack.cmd pnpm --filter @emucat/api pcx86:construction prepare-qualification $Proposal $ReviewPackage @PassingRecords
Get-FileHash -Algorithm SHA256 -LiteralPath $ReviewPackage
```

The builder refuses duplicate scopes, different archive/profile identities, a missing or
changed L2 PNG, changed firmware digests, and a mismatched L3 primary disk. It prints the
canonical package SHA-256. Keep the package, JSON records, screenshots and exact verification
command in private storage; the package does not embed firmware, disks or screenshots.

## Dry run and explicit approval

On the approved application origin, an authenticated administrator calls:

| Request                                                                          | JSON body                                                                               |
| -------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `POST /api/v1/admin/browser-library/hardware/construction-qualification/dry-run` | The review package, unchanged.                                                          |
| `POST /api/v1/admin/browser-library/hardware/construction-qualification/publish` | `{ "approveSha256": "<reviewed dry-run digest>", "evidence": <the reviewed package> }`. |

Use an existing administrator session and the same-origin `X-CSRF-Token` required by the
other Hardware Library POST routes. Do not add bearer credentials to a package or use direct
SQL. The dry run returns the digest, exact scopes, revision state, current review ID, proposed
status and action without writing. Review the underlying test evidence before approving the
digest; the service validates identity and integrity, not the human interpretation of the
referenced run.

With an existing same-origin administrator `WebRequestSession` (`$AdminSession`) and its
in-memory CSRF token (`$CsrfToken`), the Windows client can make both requests without
putting credentials in the package:

```powershell
$Root = "$AppOrigin/api/v1/admin/browser-library/hardware/construction-qualification"
$Headers = @{ 'X-CSRF-Token' = $CsrfToken; Origin = $AppOrigin }
$Evidence = Get-Content -Raw -LiteralPath $ReviewPackage
$DryRun = Invoke-RestMethod "$Root/dry-run" -Method Post -WebSession $AdminSession -Headers $Headers -ContentType 'application/json' -Body $Evidence
$DryRun.entries | Format-Table
# After reviewing the exact evidence, supply the reviewed SHA-256 explicitly:
$Body = '{"approveSha256":"' + $ApprovedSha256 + '","evidence":' + $Evidence + '}'
Invoke-RestMethod "$Root/publish" -Method Post -WebSession $AdminSession -Headers $Headers -ContentType 'application/json' -Body $Body
```

Prepare a new dry run if a scope reports `review-changed`: inspect the latest review and
explicitly name the returned `previousReview` as its `expectedReview` before approval. Refuse
an unintended downgrade, withdrawal reversal, runtime/profile change, missing attachment,
retired firmware, unsupported tuple, or changed disk. An L2 pass can record Experimental;
a full L3 pass can record Validated. Neither level alters the global tuple qualification.

Publication is all-or-nothing. The endpoint rechecks the exact scopes under database locks,
records the acting administrator and package/record digests in the existing exact-scope
review ledger, and treats an immediate exact retry as unchanged. An old approval cannot
silently replace a newer review. Explicit revision publication and launch checks remain
separate. This process is not authorization to activate MARS.

B5.2 verified all 12 retained scopes on disposable MariaDB. B5.3 adds an explicit
offline path for [reviewed floppy-only bootstrap evidence](final-qualification-review.md).
Raw diagnostic records alone are still refused. Supply `--reviewed-bootstrap $Review`
to `prepare-qualification` with the explicit record files and this JSON manifest:

```json
{
  "format": "emucat.pcx86.reviewed-bootstrap",
  "version": 1,
  "archiveSha256": "<verified runtime archive SHA-256>",
  "profileSha256": "<verified capability profile SHA-256>",
  "records": ["<exact independently reviewed raw bootstrap record SHA-256>"]
}
```

The offline tool requires the observed boot and BIOS keyboard milestones, matching scope
and firmware, one exercised display, read-only floppy, and no HDD, mouse or diagnostic/setup
resume for this route. All listed raw records must be supplied exactly once. The batch review
references the raw record and review-manifest digests; it still needs a target dry run and
explicit administrator publication. In B5.3 the new 20-scope package was dry-run, not published.
