# B4-R1-B4.2: ABI 3 construction foundation

**Partial implementation.** EmuCat can reproduce and verify the historical inventory, import immutable
definitions, display reviewed attachments, and verify the isolated ABI 3 preview. The shared
launch and wire contracts support an explicit ABI 3 descriptor. The separate frontend transport
is exercised against the verified preview in Chromium. EmuCat does not issue ABI 3 launch descriptors or
create ABI 3 VMs. The Creator defaults to available configurations and lets users inspect other
configurations without enabling them. The production runtime pin and Workbench execution remain
unchanged. The [completion report](completion-report.md) records what was verified; the
[reconciliation handoff](reconciliation-handoff.md) describes the remaining gates.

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
```

The optional VM-binding table is not written by this increment. If an owner has an ABI 3 binding,
the legacy launch endpoint refuses it rather than selecting ABI 1 or ABI 2. The creators of existing browser
and native VMs, their ownership and visibility, shared asset references, and qualification records
are not modified by the migration or import.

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

After an authorized application update that has completed migration 0029 and installed the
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

The [coverage data](coverage.json) distinguishes source projection, independent static admission,
compiled-runtime synthetic construction, and operational eligibility. The 109 roots are not
the 130 B3 catalog tuples. The 88 admitted definitions were not qualified for production; none
were granted Creator eligibility. An attached definition appears to an administrator as
runtime unavailable (or retired). For a configuration outside the legacy supported set, Creator
inspection reads and verifies the exact attachment and shows its data-driven CPU, memory, video,
bus, chipset, keyboard, firmware roles, peripherals and slot topology, without making it
selectable for creation. The displayed catalog status is not an ABI 3 qualification.
Existing ABI 1 and ABI 2 selections and VMs continue to use
their existing routes. Do not change `deploy/browser-runtime-pin.json` to the preview.
