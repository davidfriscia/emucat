# Browser storage and explicit persistence (WS06)

The [B5a candidate report](../b4-r1/b5/b5a-completion-report.md) records the current Local implementation,
qualified scope and observed results. The Server sections below are the approved design baseline.
See the [B5b implementation notes](../b4-r1/b5/b5b-server-persistence.md),
[capacity assessment](../b4-r1/b5/b5b-hdd-capacity-assessment.md) (including the approved
49,090,560-byte envelope, superseding the initial proposal below) and
[verification status](../b4-r1/b5/b5b-completion-report.md) before enabling Server.

**R [W5–W7,R4].** Reported B0.4.4 guarantees are evidence for a loopback prototype, not for browser origins, MariaDB or production power-loss cases. **P** No autosave, CPU/RAM snapshot, periodic checkpoint, journaling or block sync. OPFS only stores explicit saved disk images and their commit metadata; no layout or RAM checkpoints. Layout uses existing small preferences separately. All writable media (mounted or not) remain in session memory until explicitly saved; no bytes written by Stop, Pause, Reset, close, reload or navigation. Runtime owns live mounted mutations; session retains the last trusted capture and sources. Apply successful captures as a set, including unchanged/unmounted copies; on uncertainty refuse Save, retain previous RAM bundle for inspection and do not mislabel as current. The user should flush/exit guest applications before Stop; controller quiescence is not guest filesystem consistency.

```mermaid
flowchart TD
  Live["Runtime-owned mounted bytes"] -->|Safe Stop / eject| RAM["Working copies and provenance"]
  Base["Immutable baseline or catalog image"] --> RAM
  RAM -->|Explicit Local| LS["OPFS inactive slot"]
  LS --> LC["Verified local generation"]
  RAM -->|Explicit Server| ST["Private server staging"]
  ST --> REV["Durable candidate file"]
  REV --> SQL["MariaDB current master pointer"]
  LC -->|Reload verified| RAM
  SQL -->|Authorized GET| RAM
```

```mermaid
sequenceDiagram
  participant U as Operator
  participant S as Session
  participant F as Runtime
  U->>S: Stop after guest flush
  S->>F: Stop CPU and prove controller / DMA quiescence
  alt Stable capture
    F-->>S: HDD and writable floppy buffers
    S->>S: Validate all slots and atomically replace RAM bundle
    S-->>U: Stopped, Save enabled
  else Unsafe or incomplete
    F-->>S: Refusal or uncertainty
    S-->>U: No publication, resolve or retry explicitly
  end
```

### Startup and sources

Discovery returns per-media/per-destination `absent`, `available(revision,digest,provenance)`, or `unavailable(reason,knownRevision?)`. Do not map 401, 403/404 masking, quota/unsupported, offline, missing file or corruption to absence. Server absent is an explicit authorized result. Where OPFS can't report reliably, expose uncertainty; distinguish unsupported storage deliberately not used for this origin/account from an inaccessible configured repository. A verified sole source auto-loads when the other is confirmed absent; unavailable known master or uncertainty requires actionable UI and an explicit known-good recovery choice if one exists. Both verified and identical bytes prefer Local (D9), retain both revision identities; divergent verified bytes require an explicit choice. With neither saved source and both known absent, offer a logical blank HDD or explicit immutable baseline; never silently replace saved bytes with blank. Capture metadata identifies exact chosen source and independent destination bases. Observe the server metadata at start, but if starting from divergent Local, saving over an already different server master requires explicit conflict review/confirmation, not a CAS against a freshly observed value by default.

```mermaid
sequenceDiagram
  participant W as Workbench
  participant L as OPFS
  participant A as API
  participant F as Runtime iframe
  W->>A: Read VM config, capabilities and saved metadata
  W->>L: Discover account-scoped saved sources
  W->>W: Resolve absent / identical / sole / divergent / unavailable
  W->>A: GET exact server revision or legitimate baseline if selected
  W->>L: Read exact local revision if selected
  W->>W: Verify selected length, digest and provenance
  W->>F: Initialize with pinned config and verified bytes
  W->>F: Start cold guest
```

### Save Local

Account namespace uses canonical origin + deployment/database-instance ID + authenticated user UUID, schema version and stable media ID. Same origin scripts and people with device access are outside its privacy boundary; no secrets in metadata. Sign-out aborts in-flight requests, disposes runtime, clears metadata references; committed OPFS remains private by app namespace (not device encryption), no cross-account enumeration or automatic local deletion. A new origin/profile cannot see old data; clearing site data, quota pressure or eviction loses local copies. Warn and estimate capacity; `persist()` may be denied and is not a guarantee. Export/transfer, if later supported, is explicit and validated, not background sync.

Under a per-account/media Web Lock (or disable writes if no equivalent), reread current verified generation and check expected revision. Stage into inactive file and close, verify length/digest, then write bounded generation manifest last, close and reread. A valid manifest points at an exact valid slot; torn metadata/data does not invalidate previous generation. Keep active plus prior/slot capacity; clean only under lock; report recovery of an earlier verified generation and require acknowledgement if newest is corrupt. Tombstone advances generation under same lock before reclaiming both slots; stale writers cannot resurrect it. Only interrupted **explicit** saves are candidates for recovery; never recover unsaved RAM. Browser crash/torn-write tests needed; do not claim filesystem-wide transaction or power-loss guarantee.

```mermaid
sequenceDiagram
  participant W as Save coordinator
  participant L as OPFS repository
  W->>L: Save selected bytes with expected revision
  L->>L: Lock, check base, stage inactive slot
  L->>L: Close and verify bytes, then commit manifest
  L-->>W: Verified receipt or prior generation retained
```

### Save Server

**Approved policy [0069](../../decisions/0069-explicit-browser-media-persistence.md): current master only** for machine disks and personal media. Backups are the only historical recovery mechanism. No history/list-by-revision product, user rollback, retention windows or quotas. The following file/DB protocol is a design baseline; B5b must finalize and prove publication and cleanup.

Create an attempt UUID and immutable revision identifier (the same UUID may be used); authorize cookie/CSRF and owner before reading the stream. Validate target, geometry, length and capacity, stream bounded RAW to exclusive staging on the same filesystem, verify hash and length, `fsync` the file, place it at a server-generated immutable path without clobbering, and `fsync` containing directories. The candidate is not addressable. In one DB transaction lock media/current metadata (or unique insert for first save), check expected revision/absence, authorize again, record a bounded receipt and commit the pointer only after file durability. Keep the old master valid until commit. A duplicate matching fingerprint (principal, media, expected base, geometry, digest) returns the original receipt; mismatch is rejected. If a receipt expired, only an exact ID/digest match of the current master can prove that outcome, otherwise report unresolved. Never blindly reissue. GET checks the selected revision against the current master; stale selections rediscover the source. An already-admitted reader pins the opened immutable bytes until it finishes, never switches mid-stream. A superseded file can be reclaimed only after the new commit is known and all read/recovery dependencies are clear. B5b must prove coordination across readers, publishers and cleanup; a conservative starting strategy is bounded reclamation under an exclusive drain/maintenance barrier. Neither temporary files nor receipts expose old master bytes.

```mermaid
sequenceDiagram
  participant W as Workbench
  participant A as Fastify
  participant F as Browser media filesystem
  participant D as MariaDB
  W->>A: POST bytes, expected base, attempt and digest
  A->>F: Stream, verify, durable immutable placement
  A->>D: Authorize, CAS and commit current pointer plus receipt
  D-->>A: Committed
  A-->>W: Revision and digest receipt
```

| Fault                                         | Required outcome / recovery                                                                                                                                                                                                                                                                                                                                                                  |
| --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Interrupted upload / restart before placement | No pointer changes; staging remains private, expires after lease/request has ended; age-gated sweep and quota alarm.                                                                                                                                                                                                                                                                         |
| File placed but DB rejected/failed            | Old pointer remains if rejected; unknown DB result is reconciled first. Dispose of unreferenced candidates only after reconciliation and active publication drain. Never assume timeout means rollback.                                                                                                                                                                                      |
| DB updates but file placement fails           | Not a valid protocol ordering. If disk later lost/corrupt or storage violates durability, mark unavailable, alert/repair from matching backup, never return blank or silently downgrade.                                                                                                                                                                                                     |
| Restart during/after COMMIT                   | Query attempt and exact revision/digest; serve only committed rows. Startup reconciles missing paths and unreachable files without adopting garbage automatically.                                                                                                                                                                                                                           |
| Concurrent saves / delete                     | CAS and unique key, only winner advances; detect conflict authoritatively. Already-admitted readers may complete; new requests cannot load superseded masters. Tombstones close the stale base; explicit new creation uses new identity.                                                                                                                                                     |
| Missing/corrupt file                          | Refuse when detected, report typed unavailable; secure immutable placement and verify size/open for every GET before headers, verified digest at client before mounting; periodic bounded server scrub and during restore, alert and quarantine.                                                                                                                                             |
| Ambiguous receipt                             | Keep attempt, mark Unknown, GET attempt + digest, block blind retry. For no receipt, wait until upload known terminal or re-send the exact idempotent attempt with unchanged base; never replace a newer master. After reload there is no RAM attempt/copy to retry: rediscover current master and inspect recent owner-scoped receipts to identify the result, not to replay the operation. |

```mermaid
sequenceDiagram
  participant W as Save coordinator
  participant L as Local repository
  participant S as Server repository
  W->>W: Freeze selected stopped copies
  W->>L: Explicit Local for selected copies
  L-->>W: Per-copy results
  W->>S: Explicit Server for selected copies
  S-->>W: Per-copy results or unknown receipt
  W->>W: Keep successes, reconcile unknown and retry only failed targets
```

```mermaid
sequenceDiagram
  participant A as Session A
  participant B as Session B
  participant S as Destination repository
  A->>S: Publish against revision 1
  S-->>A: Revision 2 committed
  B->>S: Publish against revision 1
  S-->>B: Conflict, current revision 2
  B->>B: Keep stopped copy and review load / preserve / explicit overwrite
```

Different destinations can hold different revisions; Save Both is intentionally not a distributed transaction. Use FIFO/sequential full-image transfers initially to cap memory and provide per-target progress; gate Start/dispose mutation while saves settle or explicitly cancel, retain verified results, retry only selected failed destination. Explicit overwrite uses a fresh CAS after displaying current revision and separate confirmation; no auto rebase/merge. An application tab cannot enforce the Stopped rule against a custom HTTP client; it is enforced by the orchestrator and UI; server enforces authorization, shape and CAS, makes no runtime claim.

### Capacity gate

**R [R4].** Real 21,411,840-byte HDD + floppy: Local 4.455 s, Both 9.514 s; Server HDD only 5.670 s; OPFS use ~21.78 MB after first save, DOS prompt 8.671 s, Chromium target JS heap ~47,750/95,272 KiB used/allocated, not process RSS. Synthetic same size: SHA-256 49.1 ms, Local save/load 1,261.7/365.1 ms, Server save/load 4,225.7/528.0 ms; 64 MiB synthetic hash 150.9 ms, not a qualified geometry. Quota shown by one profile is not portable.

**R [R1].** B0.2 synthetic checkpoint evidence reports 20/20 within five seconds, capture p95 14 ms and max end-to-end ~3.84 s. It used a different, automatic-checkpoint design and is not a Save latency target.

**P/A** Initial per-image HDD maximum equals exact qualified geometry (~20.4 MiB), plus bounded supported floppies and one fixed disk; route/upload cap proposed 24 MiB with exact lengths enforced, subject to measured overhead and proxy pass-through. One publication per media, propose two server upload streams per account and four per instance until capacity evidence, rate and byte budgets separately; limit total working set and concurrent same-tab runtimes to one. Amplification estimate: browser original + serialization/transfer + runtime representation plus temporary digest/capture can exceed 3× raw; OPFS holds up to two image slots plus one temporary writer allocation; server capacity includes current masters, in-flight candidates, temporarily pinned/superseded files and backups. Before increasing cap, benchmark AT, larger AT/COMPAQ, same-length different CHS, Chrome/Edge/Chromium lowest supported RAM and quota, process RSS and JS heap, capture latency, cold load, real WAN/proxy throughput, abort/leaks, two tabs/concurrent users, sparse backup/restore and ENOSPC. Establish a measured operating budget before exposing larger profiles; none is inferred from inventory.
