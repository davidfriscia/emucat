# Software, media and personal library (WS05–WS06)

The approved B5d implementation supersedes the original ingest and catalog asset-storage
proposal below. See [ADR 0075](../../decisions/0075-filesystem-software-library.md) and the
[filesystem operating specification](../b5d-b5e/filesystem-library.md).

**S [W4].** ADD-01/06/08/10 and the Workbench catalog adapter show owner-supplied test images, collection-first navigation and drive validation. This is not an existing EmuCat catalog service.

```mermaid
erDiagram
  SOFTWARE_TITLE ||--o{ SOFTWARE_RELEASE : has
  SOFTWARE_RELEASE ||--o{ DISTRIBUTION : has
  DISTRIBUTION ||--o{ MEDIA_SET : groups
  MEDIA_SET ||--o{ MEDIA_SET_ITEM : orders
  MEDIA_IMAGE ||--o{ MEDIA_SET_ITEM : appears_in
  MEDIA_ASSET ||--o{ MEDIA_IMAGE : stores
```

**P** Title requires ID/name; publisher/developer/category/description/year/tags/requirements/cover optional. Release requires title reference and display label (can explicitly say version unknown); version/year optional, no inferred values. Distribution requires release and label, optional edition/language/platform/source URL and distribution format. Set requires distribution and a label; ordered items have own ID, unique positive ordinal in set, image and optional overridden label. Example: MS-DOS → 5.0 → English → separate 5.25-inch and 3.5-inch sets; an Italian distribution is a sibling, not a separate title. Drafts can be incomplete, not selectable. Each image requires ID, label, original filename (metadata only), media kind, format, explicit provenance and rights status; optional geometry/capacity, verified bootability and qualified compatibility. Asset owns byte length, lowercase SHA-256, storage key and physical availability. An image may appear without a set and in multiple sets. Share immutable bytes by digest + matching length within the store, never merge logical associations or grant rights from a duplicate. No externally visible digest existence oracle; decide authorization via the logical image first.

**Admin UX.** In app administration create/edit title → release → distribution → set, multi-upload with per-item validation/error panel and rights review, associate a previously authorized asset or image, set labels and reorder transactionally with a metadata revision, replace associations not bytes. Retire images and preview dependants. Browse collections and individual images with pagination, indexed search/facets; no remote import, crawler or automatic third-party downloads. Optional batch ingest uses a reviewed manifest mapping owner-selected relative files to hierarchy and ordinals, previews duplicates/ambiguity then validates again at commit; existing test-media inventory informs parsing but doesn't impose directories or infer product/version. Cover can be added later through bounded image processing; not coupled to VM gallery identity.

**Mounting.** Catalogable media types are separate from engine/device permissions. First mountable set: explicitly qualified RAW floppies and exact drive/device constraints; ISO may be catalog metadata/validated import later, never appears mountable without qualification. Untyped or malformed inputs stay unavailable. Workbench defaults to Collections master–detail, alternate sortable Image List, releases/distributions/sets, structured details and compatibility, search/filters, Open Collection backlink, explicit Insert or writable copy. A/B navigates verified consecutive ordinals without wrap; ejection retains set/last ordinal for that drive; switching collections does not mount. An immutable mounted disk enforces write protection in the runtime, not just UI. Future native integration can authorize the same image contract and deliver through a separately designed Agent path; do not change the Agent or model storage around PCjs.

```mermaid
stateDiagram-v2
  [*] --> Working : Blank or writable copy
  Working --> Mounted : Insert into compatible drive
  Mounted --> Working : Safe eject or stopped capture
  Working --> Saved : Explicit destination save
  Saved --> Working : Load selected revision
  Working --> Discarded : Close unsaved session
  Saved --> Saved : Delete only one destination
  Saved --> Discarded : Explicitly remove final destination
```

Personal media UUID is independent of VM, drive and catalog asset. Use account-scoped owner, label and exact geometry; blank RAW zero-filled, writable clone deep-copies bytes with source image/digest provenance, formatted only in guest. Can create without registering a server record; first Save Server creates one conditionally. Library merges local OPFS and authorized server metadata into destination-specific status; mounted/ejected RAM copies belong to session, not the durable library. Never turn a missing revision into a blank copy (see [source selection](07-browser-storage-and-persistence.md)). An explicit delete/tombstone is destination-scoped, separate from eject, and cannot silently invalidate an in-flight publication.
