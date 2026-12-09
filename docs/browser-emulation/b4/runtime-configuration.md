# Runtime configuration architecture

This guide describes the existing launch path. The [ABI 3 foundation](../b4-r1/b42/implementation.md)
verifies and tests the integration preview on an isolated origin. The shared launch descriptor and
frontend transport exist, but the API does not issue ABI 3 launches and the Workbench does not
select the transport.

```mermaid
erDiagram
  FAMILY ||--o{ PROFILE : groups
  PROFILE ||--o{ REVISION : owns
  REVISION }o--o{ TUPLE : selects
  TUPLE ||--o{ FIRMWARE_BINDING : declares
  FIRMWARE_BINDING }o--|| FIRMWARE_RECORD : points_to
  TUPLE }o--o{ DISK_TEMPLATE : has_association
  PRIVATE_VM ||--o| VM_BINDING : pins
  VM_BINDING }o--|| REVISION : fixes
  VM_BINDING }o--|| TUPLE : fixes
  VM_BINDING }o--o| DISK_TEMPLATE : optionally_attaches
```

```mermaid
sequenceDiagram
  participant Owner
  participant API
  participant DB as MariaDB and private media
  participant Runtime as Isolated PCjs frame
  Owner->>API: Browse and select exact tuple and optional template
  Owner->>API: Create private VM
  API->>DB: Lock and re-check eligibility, write immutable binding
  API-->>Owner: Return shared VM identity
```

```mermaid
sequenceDiagram
  participant Owner as Authenticated app origin
  participant API
  participant DB as MariaDB and private media
  participant Runtime as Isolated PCjs frame
  Owner->>API: Request Workbench launch
  API->>DB: Re-check owner, tuple, firmware hashes and exact disk geometry
  API-->>Owner: Verified asset descriptors and pinned runtime URL
  Owner->>API: Fetch private bytes and check descriptors
  Runtime-->>Owner: Ready with the required ABI
  Owner->>Runtime: Transfer exact machine ID, typed ROMs, disk and bays
  Runtime->>Runtime: Build machine from allowlisted local mapping
```

```mermaid
flowchart TD
  A[Exact revision and tuple] --> B{Published for creation?}
  B -- No --> U[Expose structured unavailability]
  B -- Yes --> C{Qualification permits launch?}
  C -- No --> U
  C -- Yes --> D{Pinned bridge represents tuple?}
  D -- No --> U
  D -- Yes --> E{All required ROMs present and verified?}
  E -- No --> U
  E -- Yes --> F{Empty slot or exact template?}
  F -- No --> U
  F -- Yes --> G[Eligible for private creation]
```

Creation fails closed on an unpublished revision, ineligible qualification, unsupported bridge
mapping, or missing/corrupt/retired required firmware. A supplied template must also match
its bound controller and exact geometry. The existence of a published revision does not
bypass those checks. An intentionally empty slot needs no disk asset.

For example, `config-82fd7b5061557fcf79ef` resolves to `ibm-xt-5160-cga`, 8088 at
4,772,727 Hz, 640 KiB, CGA and the XT keyboard. The bridge receives `bios`, `basic`, `hdc`
and `font`; it places BIOS at `FE000`, BASIC at `F6000` and the Xebec ROM at `C8000`.
With XT type 3 selected, it receives exactly 10,653,696 initial zero bytes using
306 cylinders, 4 heads, 17 sectors and 512 bytes per sector. With an empty slot,
the bridge keeps the controller but receives no disk buffer.

The verified release is served from a separate static origin with strict CSP. The frame
receives no app credentials, private URL, XML, script or user-supplied device parameters.
The authenticated parent fetches authorized bytes, validates size and digest, and
transfers buffers through the established message port. The bridge validates its own
machine, role, size and slot contract. Stable capture is session-local and is refused during
uncertain controller operations. No native agent, SFTP archive, persistent guest disk or
public execution is involved.

## API and lifecycle details

Under `/api/v1`, `GET /browser/configurations` is the bounded owner-facing selection
read model. `POST /browser/vms` accepts the name, metadata, exact `profileId`, `revision`,
`tupleId`, and nullable `diskTemplateId`. A duplicate exact submission from the same
owner returns the existing identity; a conflicting submission returns `vm_name_in_use`.
Unavailable choices and invalid templates are rejected before committing an identity.

`GET /browser/vms/pcjs/:vmName/launch` returns the bridge version, machine ID, safe display
metadata, exact disk geometry and private asset sizes and digests. The parent retrieves
bytes from `/browser/vms/pcjs/:vmName/runtime-assets/:asset`; it never hands these URLs
to the frame. Missing ownership is masked as not found. Dependency regressions refuse
the launch; the server never silently switches tuples or ROMs.

Bridge 2 initializes with `{machine, firmware, bays, disk?}`. For the XT example,
`machine` is `ibm-xt-5160-cga`, `firmware` has four role-keyed buffers, `bays`
contains the two nullable device inputs, and `disk` is omitted when empty. `Start` builds a
new frame; `Stop` captures stable disk bytes then disposes it. A failed stable capture
does not invent a successful disk state. `Close Session` and page teardown dispose
the runtime and release volatile media. The published manifest and the configured pin
must agree before activation; bridge 1 was retained for the existing rollback pin.
