# Cumulative Deployment Bundle Format

## Purpose and boundary

The permanent `emucatctl` cumulative bundle combines only the private inputs required for one approved
managed release: qualification evidence, any missing hardware package, any missing construction
package, and any missing Firmware Library reconciliation package. It does not contain a database,
VM archives, user media, runtime archives, or configuration files. It is target-bound and stays out
of Git. The repository stores only a descriptor with hashes and target/baseline metadata.

This adds a generic host-CLI input format; it does not change ordinary deployments, app-update
permissions, database migration policy, runtime delivery, Agent protocol, or catalog identity. The
existing MARS-only integration bundle remains supported for its existing test workflow. A cumulative
bundle must be supplied to the owner CLI with `--cumulative-bundle`; it cannot be submitted through
the application update service.

## Package structure

`emucat.cumulative-deployment` version 1 is bounded to 44 MiB. Its JSON has exactly these fields:

```json
{
  "format": "emucat.cumulative-deployment",
  "version": 1,
  "release": "B5g.4",
  "target": { "environment": "production", "hostname": "moon" },
  "baseline": {
    "commit": "the exact installed 40-character commit",
    "schema": "the exact installed migration head"
  },
  "qualification": "base64 of the approved qualification package",
  "hardware": "base64 of the missing hardware package, or null",
  "construction": "base64 of the missing construction package, or null",
  "firmware": "base64 of the target-bound firmware package, or null"
}
```

Every included component is SHA-256-bound in the `cumulativeBundle` section of
`deploy/release-qualification.json`. Its required keys are `sha256`, `environment`, `hostname`,
`baselineCommit`, `baselineSchema`, `hardwareSha256`, `constructionFileSha256`,
`constructionSha256`, and `firmwareSha256`. Absent optional components use `null` for both their
payload and digest fields. Construction packages are bound both by their raw file hash and their
verified internal package receipt. Qualification data remains pinned by the existing
`packageSha256`, runtime pin, scope counts and revision-impact fields.

An optional `existingDraftScopes` list in this target approval names evidence scopes already present
as drafts on the reviewed target baseline. Each listed scope must be in the pinned qualification
package and its installed membership must match the expected digest (unless an exact import supplies
it). The scope list is an approval in the candidate descriptor, not a component of the private
bundle; do not copy it to the shared `additions` field. A production-only approval does not
invalidate the receipt for an unchanged runtime and verified qualification package on a test host.

The Firmware Library package version 2 retains the existing entry validation and adds the exact
target object `{ environment, hostname, baselineCommit, baselineSchema, release }`. An empty
`entries` list is valid when no firmware import is required; version 1 remains MARS-only and
requires at least one entry. The package is verified by the target API image before maintenance and
again at import.

The candidate commit is deliberately not embedded in its own package: doing so would make the
descriptor's package checksum circular. Instead, the descriptor is committed to the candidate,
`--expect` pins the full candidate SHA, and the package binds the approved release label and exact
installed target/baseline. The candidate descriptor binds every component and the outer package hash.

## Build and verification

After census-based reconciliation, prepare each component privately and use the repository helper to
pack them. The qualification input is required; omit optional flags for no-op components. Use the
exact baseline values from the reviewed census, not old report values:

```bash
node deploy/bin/deployment.mjs pack-cumulative \
  --environment production \
  --hostname moon \
  --baseline-commit "$MOON_BASELINE_COMMIT" \
  --baseline-schema "$MOON_BASELINE_SCHEMA" \
  --release B5g.4 \
  --qualification /private/moon/qualification.json \
  --hardware /private/moon/hardware.json \
  --construction /private/moon/construction.json \
  --firmware /private/moon/firmware-v2.json \
  /private/moon/emucat-cumulative.json
```

The helper writes the bundle exclusively with mode 0600 and prints the descriptor's
`cumulativeBundle` JSON value. Copy that value into the release descriptor, verify the descriptor
with `deployment.mjs descriptor`, and recompute the candidate commit SHA after all Git changes.
Keep all source inputs and output private. The helper does not create qualifications or decide which
catalog elements are missing; those must come from the census, immutable package receipts and exact
runtime qualification data.

Before any maintenance window, the real `emucatctl update` path:

1. Requires the exact `--expect` commit and an approved private bundle plus administrator.
2. Checks the current installed commit and schema against the bundle baseline; checks environment and
   short hostname; verifies outer/component hashes, qualification scopes, runtime pin and package
   receipts.
3. Builds the candidate images and runs the target API's read-only hardware, construction and
   firmware package verifiers. It dry-runs catalog compatibility against the currently installed
   catalog and requires the production disposable MariaDB image for schema/storage changes.
4. Takes and validates one matched SQL/media checkpoint and disposable restore before maintenance.
5. Runs migrations once, imports only supplied hardware and construction packages, reconciles
   firmware, and then publishes the exact final-runtime qualifications in the same managed operation.
   The existing idempotent importers, publication dry-run and audit remain authoritative.
6. Starts the candidate, runs health/runtime postflight, and records the exact installed SHA. The
   operation report and existing recovery state remain the source of truth if a step is interrupted.

The sequence never imports a production database from MARS and never copies MARS application data.
It preserves the installed filesystem software library, existing bindings, VM identities and media
unless a separately reviewed migration changes their declared schema. A data reset such as migration
`0034` is not approved by this package format and requires a distinct owner retention decision.

For qualification publication, the deployer does not treat every draft membership as approved.
Before import it verifies missing memberships against the exact staged construction packages. After
hardware, construction and firmware reconciliation it verifies the complete catalog snapshot.
Only draft revisions named by an exact planned
membership or the release descriptor are eligible; each evidence scope must still have its expected
construction digest and catalog dependencies. The CLI addition list is derived from the verified
post-import snapshot and includes every approved evidence scope in each draft revision. The existing
`revisionImpactSha256` check still covers the full member list of every affected revision. An
unexpected draft, mismatched digest, or changed revision membership stops the update before
publication.

## Recovery and compatibility

The package does not change the existing checkpoint contract: database and browser media are backed
up together, import steps are repeatable, and an interrupted managed operation resumes only with the
same expected candidate and bundle. Schema rollback remains a matched recovery to the checkpoint;
`rollback-app` alone is not a database rollback. Keep the pre-update checkpoint and the old runtime
artifacts until owner acceptance closes the recovery window.

The format is additive and deployer-only. It requires no Windows Agent update or protocol capability.
It is used through the candidate `emucatctl` tooling bootstrap; the B5g.4 schema migrations and
filesystem mounts are independent, separately reviewed changes. Firmware package version 1,
catalog bundles, ordinary qualification packages and the MARS-only integration flow remain
unchanged.

The verified owner census and MOON-only package are recorded in the production consolidation
assessment. The package is target-bound to `production/moon`, baseline
`b8961a58b64de734e4868b9a0b0b90353682af09`, schema `0032_browser_server_media`, and carries only the
reviewed final qualifications and missing hardware, construction and firmware inputs. Its path and
checksum are in [the MOON runbook](06-moon-deployment-runbook.md). The package remains private and
must not be committed or sent to MARS. The [validation report](04-cumulative-upgrade-validation.md)
records whether populated MariaDB 10.11.14 update, exact import, matched restore and rollback gates
passed; passing disposable tests is not owner authorization to deploy.
