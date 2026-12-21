# B4-R1-B4.2: ABI 3 application integration

EmuCat uses its existing Hardware Library, Creator, private Browser VM catalog, and Workbench
for both legacy and generic runtime sessions. ABI 3 is optional and requires an independently
verified production artifact, a reviewed exact revision attachment, and qualification for that
artifact and definition. The [verification report](completion-report.md) records the synthetic
preview evidence. The [reconciliation handoff](reconciliation-handoff.md) applies only after
separate authorization; neither the preview nor the inventory automatically enables hardware.

## Storage and trust boundaries

Migration `0029_browser_machine_construction` implements the additive part of
[ADR 0073](../../../decisions/0073-pcx86-machine-construction-definitions.md).
An existing hardware revision and configuration tuple remain the catalog identity. A definition digest
identifies its canonical, validated construction content; an attachment additionally identifies
the exact catalog revision and tuple, reviewed source evidence, and exact firmware-use assignments.
Separate lifecycle metadata is not part of the definition digest. A hardware correction requires a
new definition and, if already attached, a new catalog revision and reviewed attachment. Do not replace
an existing association in place.

```mermaid
erDiagram
    HARDWARE_REVISION ||--o{ CONSTRUCTION_ATTACHMENT : contains
    CONFIGURATION_TUPLE ||--o{ CONSTRUCTION_ATTACHMENT : identifies
    CONSTRUCTION_DEFINITION ||--o{ CONSTRUCTION_ATTACHMENT : describes
    CONSTRUCTION_DEFINITION ||--|| LIFECYCLE : has
    CONSTRUCTION_IMPORT ||--o{ IMPORT_MEMBER : records
    CONSTRUCTION_DEFINITION ||--o{ IMPORT_MEMBER : deduplicates
    CONSTRUCTION_ATTACHMENT ||--o{ FIRMWARE_USE : authorizes
    FIRMWARE_ASSET ||--o{ FIRMWARE_USE : supplies
    CONSTRUCTION_ATTACHMENT ||--o{ VM_CONSTRUCTION_BINDING : pins
    BROWSER_VM_HARDWARE ||--o| VM_CONSTRUCTION_BINDING : optionally_has
    CONSTRUCTION_ATTACHMENT ||--o{ CONSTRUCTION_QUALIFICATION_REVIEW : scopes
```

The Creator writes the optional ABI 3 binding and exact disk template in the same transaction
as the private catalog identity. An ABI 3 binding never launches through ABI 1 or 2, even when
ABI 3 is disabled or a review is withdrawn. Existing bindings, native VMs, ownership,
visibility, shared assets and legacy qualification records are not migrated or rewritten.
Migration `0030_browser_construction_qualification` adds append-only reviews keyed by exact
membership, definition SHA-256, runtime archive SHA-256 and capability profile SHA-256.

```mermaid
sequenceDiagram
    participant Preparer as Offline preparer
    participant Reviewer as Hardware reviewer
    participant Importer as emucatctl + API-side CLI
    participant DB as MariaDB
    Preparer->>Preparer: Reproduce pinned XML inventory and canonical digests
    Preparer->>Reviewer: Inventory package and unresolved crosswalk
    Reviewer->>Reviewer: Review exact tuple evidence and dry-run associations
    Reviewer->>Importer: Reviewed package + accepted SHA-256
    Importer->>DB: Paired database and browser-media backup
    Importer->>DB: Lock census, verify current evidence and assets, import atomically
    DB-->>Importer: Imported or identical receipt (otherwise transaction rollback)
    Importer-->>Reviewer: Receipt and association report
```

The [B1 crosswalk](../b3-crosswalk-and-migration.md) remains normative. An association must be
unique, match current revision membership and exact source and hardware evidence, and agree with
the firmware library and storage geometry. Source aliases, names, RAM, CPU, and byte capacity alone
do not establish identity. The importer checks for omitted competing same-root memberships and
verifies firmware bytes before a new attachment. Unresolved, multiple, conflicting, incomplete,
unsupported and missing-asset cases are not attached. Definitions may be stored without associations.

## Reproduce and review an import

From the repository root, using the workspace dependencies and a local PCjs Git checkout with
the historical XML objects available, run the following offline. `REVIEW.json` is reviewer-supplied
catalog evidence in the [B1 crosswalk format](../b3-crosswalk-and-migration.md), not the PCjs inventory.
Treat deployment evidence and reviewed packages as private if they identify private catalog assets.
Use absolute paths for `PCJS_CHECKOUT` and `OUT`: workspace-filtered commands run from `apps/api`.

```sh
pnpm --filter ./apps/api pcx86:construction prepare-package "$PCJS_CHECKOUT" \
  "$PWD/docs/browser-emulation/b4-r1/inventory-results.json" "$OUT/inventory.json"
pnpm --filter ./apps/api pcx86:construction verify-package "$OUT/inventory.json"
pnpm --filter ./apps/api pcx86:construction crosswalk "$OUT/REVIEW.json"
pnpm --filter ./apps/api pcx86:construction review-package "$OUT/inventory.json" \
  "$OUT/REVIEW.json" "$OUT/reviewed.json"
pnpm --filter ./apps/api pcx86:construction verify-package "$OUT/reviewed.json"
```

Review the package digest and the full association report before using a reviewed package in an
authorized environment. Preparation and review write new files, never overwrite originals, and
do not contact the deployed database. The package is
`emucat.pcx86.construction-inventory` v1. Its digest covers the canonical package body, including
the report, definitions, provenance, and proposed review evidence. Packages contain metadata,
not firmware or media payloads.

After an authorized application update that has completed migrations 0029 and 0030 and installed the
matching `emucatctl` with `emucatctl install`, the import command is:

```sh
emucatctl import-browser-construction --expect "$ACCEPTED_PACKAGE_SHA256" < "$OUT/reviewed.json"
```

The command requires a healthy matching API and browser-media mount, acquires the deployment
lock, and creates a paired database and browser-media backup before writing. An interrupted import
rolls back; retry the same reviewed package and digest. A completed exact retry reports the
existing receipt. A stale association or changed package digest is a refusal, not an instruction
to overwrite. An interrupted migration is different: MariaDB DDL may be partially applied.
Readiness rejects the unfinished marker and migration does not replay it. Keep the service stopped
and use the [paired recovery procedure](../../b3-pcjs-library-import.md); do not edit migration history.
A binary rollback is subject to the existing forward-only schema guard.

## Runtime and compatibility

The external pin, not the MessagePort, authenticates the artifact and profile. The verifier
checks the archive length and SHA-256 before parsing USTAR, then verifies the ABI-specific
allowlist, each file, exact source revision, engine baseline, release, manifest, profile schema
and independently canonicalized profile digest. The explicit preview verifier is test-only;
normal acquisition and activation cannot select the Linux preview. The dedicated Nginx origin
continues to serve only the artifact allowlist under the digest prefix. No credentials or
private firmware/media are served by that origin.

The seven vendored PCjs ABI 3 schema/example files are checked by
`node scripts/check-pcx86-abi3-contracts.mjs "$PCJS_CHECKOUT"`. They are from the pinned
PCjs merge revision, under the [PCjs MIT license](../../../../deploy/bin/pcx86-abi3/LICENSE.txt).
The artifact has its own distinct build revision; see the report for both identities.

[R1b device-level NVRAM](../../b5g/b5g5b1-r1b-device-nvram-implementation.md) uses an
optional capability in that verified manifest and explicit per-machine negotiation.
ABI 3 and both construction versions remain available. Exact definition, BIOS and
effective topology admission for this capability are independent of launch eligibility.

See the [runtime origin decision](runtime-origins.md) for the security and operational tradeoffs
of keeping ABI 3 separate. The [coverage data](coverage.json) distinguishes source projection, independent static admission,
compiled-runtime synthetic construction, and operational eligibility. The 109 roots are not
the 130 B3 tuples. The 88 admitted definitions were not qualified for production.

In **Administration → Hardware Library**, open a tuple's construction attachment. The page
identifies the exact scope of the active runtime and the latest review for it. Only enter
**Experimental** or **Validated** after applicable qualification evidence has been approved;
**Inventoried** and **Unsupported** withhold eligibility. A later review for the same scope
supersedes the earlier decision without mutating it. A review for a different archive, profile
or revision does not transfer. Retired revisions, retired definitions and globally unsupported
tuples stay unavailable. The Creator and launch resolver also check the pinned capabilities,
firmware bytes, exact geometry and budgets. A positive review alone is not an availability
guarantee. To prepare a review before the runtime is configured, an administrator with an
authenticated, same-origin session may post the following to
`/api/v1/admin/browser-library/hardware/profiles/{id}/revisions/{revision}/tuples/{tupleId}/construction-qualification`:

```json
{
  "definitionDigest": "<definition SHA-256>",
  "archiveSha256": "<production runtime archive SHA-256>",
  "profileSha256": "<capability profile SHA-256>",
  "qualification": "inventoried",
  "evidenceKind": "automated",
  "evidence": "Reference to the exact evidence and its limitations"
}
```

The Creator shows available configurations by default and can inspect unavailable ones without
enabling them. If a legacy tuple has an ABI 3 attachment, the exact ABI 3 choice is labeled
separately and does not replace or silently reroute the legacy choice. The Workbench presents
only the verified topology: one iframe, native display
selection, physical floppy slots using exact compatible geometries, and an optional primary HDD.
A physical second HDD is not selectable. Select floppy media explicitly from the Workbench's
existing software library; floppy selections are read-only and session-local, not part of a
new VM's persistent binding. Stop first stops the CPU, then captures stable volatile media.
An unsuccessful capture does not replace a verified working copy. A subsequent Start uses a
new frame and the retained media, not saved RAM or CPU state. Closing discards volatile changes.

## Optional production activation

These are instructions for a separately authorized rollout, not a deployment performed by B4.2.
Leave `deploy/browser-runtime-pin.json` and the existing runtime origin unchanged. Without
the following configuration, newly introduced ABI 3 definitions cannot be launched.

1. Take a matched database and browser-media backup and install the reviewed release's tooling
   with `emucatctl install`, following [deployment.md](../../../deployment.md). Verify the qualified
   **production** pin from a trusted source. Save it as
   `$EMUCAT_ROOT/config/browser-construction-runtime-pin.json`, readable by the deployment account.
   Never use the Linux preview pin, or relabel its manifest.
2. Set `BROWSER_CONSTRUCTION_RUNTIME_ORIGIN=https://<dedicated-abi3-host>` in `app.env` alongside
   `BROWSER_EMULATION_ENABLED=true`. It must differ from `PUBLIC_ORIGIN` and
   `BROWSER_RUNTIME_ORIGIN`. In `deploy.env`, optionally set
   `EMUCAT_BROWSER_CONSTRUCTION_RUNTIME_PORT` (default `8082`); it must differ from app and
   legacy runtime ports. Route only the ABI 3 hostname through the TLS proxy to this ingress,
   preserving the Host header; do not route the application API or send application authentication
   cookies there.
3. Run the approved `emucatctl update --expect "$APPROVED_COMMIT"` for a new target release. The
   update verifies and caches the pin, mounts its manifest identity and archive input read-only in
   the API, mounts only the allowlisted static artifact files in the isolated Nginx service,
   generates the two exact `frame-src` origins, and checks each runtime's immutable HTML against the
   verified cache. The API independently verifies the archive and requires the HTTPS digest URL.
   An invalid pin, missing cache, origin collision, or failed readiness is a refusal.
4. Record only independently approved reviews, then check the intended tuple in the Creator.
   Verify an owned Workbench and confirm that the ABI 2 runtime origin and existing bindings
   still work. Agents require no update.

For immediate eligibility withdrawal, record **Unsupported** for the exact scope; this blocks
new launches and asset reads, without claiming to revoke bytes already delivered to a running
frame. To remove the optional runtime, remove the origin from `app.env` before the next approved
release update; a healthy same-commit `update` is a no-op. `emucatctl rollback-app --to "$COMMIT"` verifies
the target release's own cached artifacts and remains subject to the normal forward-only schema
guard. If a pre-migration recovery is necessary, follow the matched backup recovery procedure
rather than altering schema or remapping an ABI 3 VM.
