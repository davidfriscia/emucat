# B5b Server Persistence and Save Both

## Storage boundaries

The optional `BROWSER_SERVER_PERSISTENCE_ENABLED` flag adds persistence to authenticated browser
Workbench launches. It defaults off. An absent capability means B5a behavior; an advertised capability
with a failed endpoint means **Unavailable**, not absence. No native archive, Agent, immutable
Software Library, static runtime origin or browser OPFS namespace changes.

| Object                | Identity and storage                                                                                                                                                                                                                                                             |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Browser HDD           | Owner plus migration `0031` VM storage UUID and slot 0. Exact CHS and the immutable launch binding are checked again by the API. The catalog slug is a lookup, not the storage identity.                                                                                         |
| Personal floppy       | Owner plus a stable UUID, exact RAW CHS and immutable provenance. It can be used across compatible VMs. Local and Server names may be edited separately.                                                                                                                         |
| Server current master | `browser_server_media` points to one server-generated private file ID and keeps the revision UUID, SHA-256, length, RAW geometry, provenance and timestamps. A floppy deletion leaves a metadata-only tombstone and does not permit resurrection with a stale expected revision. |
| Committed bytes       | `/opt/emucat/data/browser-media/persistent/committed/<file-uuid>.raw`, owned by the API UID/GID. The candidates and staging directory are not static assets and are never addressable by pathname in the product.                                                                |
| Receipt               | `browser_server_media_receipts` records the owner, medium, immutable attempt fingerprint and committed response for 24 hours, up to 256 unexpired receipts/account. No receipt holds a file pathname or makes historical bytes retrievable.                                      |

[ADR 0069](../../../decisions/0069-explicit-browser-media-persistence.md) is unchanged. The
[capacity assessment](b5b-hdd-capacity-assessment.md) explains the extension from 21,411,840 to
49,090,560 RAW bytes, the exact verified geometries, and why the runtime's higher ceiling is not
a persistence limit. Workbench launch, OPFS, streaming upload/download, receipt decoding and backup
inventory share the application ceiling. The `0032` database check independently enforces the same
ceiling. Neither the OPFS manifest version nor the identity and binding digest changed.

## Source and save workflow

Start discovers both sources independently, verifies Local bytes and Server current file SHA-256,
and verifies the selected revision again as it is acquired. Both explicitly absent selects the approved
initial HDD. One good source and one explicitly absent selects the good source automatically. Identical
digests under the same exact geometry prefer Local but preserve both revisions. Divergence or an
unavailable peer requires an explicit choice of an available source; no available source means no
runtime. A selection is invalidated if its observed source state changes before acquisition. No
runtime gets an application URL, cookie, identity or authorization token. The selected bytes flow
over the existing isolated MessagePort. Start from a retained stopped session cold-boots the RAM copy.

Pause, ejection and Stop are not saves. A stopped capture is verified and may include mounted and
ejected personal floppies. The Workbench tracks selected source, independent destination revisions
and outcome. Selecting a divergent source is not consent to overwrite the other. Review exposes
the exact destination revision and digest before an explicit overwrite, which uses CAS again. A failed
destination does not undo or repeat a verified successful write to the other. The user can retry Local
or Server alone. A cancelled upload or lost response after it may have committed is Unknown; the
original capture and operation UUID remain available until reconciliation or explicit discard. Known
failure/unknown/incomplete are reported independently. Stop flushes neither the guest filesystem nor
its applications; do that in the guest first.

For personal floppies, the library lists private Server and Local independently and verifies the
chosen bytes at acquisition/export. Insert retains a working copy separate from its source. Creation,
import and clone can target Local, Server or Both explicitly; clones keep immutable library provenance.
Rename/report/delete operations are destination-specific. The Workbench does not offer deletion of
its acquired copy and same-browser personal leases still apply; a different device may have an
independent volatile copy. Its stale publication will fail CAS and its RAM bytes remain exportable.
Deletion is explicit and warns that the destination may be the only durable copy. There is no
server-side live guest lease, disk merge, FAT injection or writeback on eject.

## Wire and publication

Application-origin endpoints under `/api/v1/browser`: HDD `/vms/pcjs/<vm-name>/server-media/<vm-uuid>`,
personal `/personal-media/<personal-uuid>`, paginated list `/personal-media?after=<id>`. `GET` on the
owner's medium explicitly reports `absent` or a current `available` revision; no other response proves
absence. A `GET /revision/<revision>` under that medium serves only the selected current RAW image,
with exact length, strong ETag, `no-store` and `nosniff`; the client verifies ETag, digest and length.
An already opened file remains stable. `PUT` streams `application/octet-stream` with `Content-Length`
and bounded `X-EmuCat-Media-Save` (base64url UTF-8 **metadata**: medium, SHA-256, expected revision,
attempt UUID; disk bytes are not encoded). `POST /receipt` reconciles the same fingerprint; `GET /receipts`
provides at most eight unexpired receipts for this owner/medium after reload. `PATCH` and
`DELETE` on a personal medium require the selected revision. Auth, same-origin and CSRF guards run
before consuming bytes. Owner scope hides other users' media. There is no static path or URL fetch.

1. Stream to an exclusive `0600` file under private `persistent/staging`. Check exact length, CHS,
   recognized container/boot metadata where applicable, and SHA-256; fsync the candidate.
2. Under an owner-scoped MariaDB transaction, reauthorize the target and check the expected revision
   or initial absence. Link the validated candidate without overwriting a file; fsync containing
   directories on Linux. Only then commit the new pointer and receipt in MariaDB.
3. A matching duplicate attempt returns the original receipt. The server mints revision UUIDs
   independently of client attempt IDs, so expiry and reuse of an attempt cannot resurrect a CAS base.
   The exact current revision/attempt/fingerprint
   can verify an older receipt after expiry. An unconfirmed outcome is not a rollback. Query the receipt
   first; replay **only the same attempt** if the original base is still observed. An advanced
   base without the receipt stays unresolved; do not create a new revision blindly.
4. Garbage collection requires all API readers and writers to be stopped under the deployment lock.
   Verify every reachable current file before reclaiming unreferenced candidates and inactive staging.
   A crash after durable placement or ambiguous DB commit is safe: the file stays private unless the
   committed pointer refers to it. Offline verification refuses missing/corrupt current files rather than
   adopting an orphan, restoring a predecessor, or returning an initial image.

Representative statuses: 401/403 authentication or origin/CSRF; 404 private/missing media or unsupported
scope; 411 length required; 412 stale revision; 413 cap; 415 non-RAW transport; 422 shape, content or
digest; 428 precondition missing; 409 attempt fingerprint reused; 429 concurrency/receipt admission;
503 unavailable or unconfirmed; 507 storage full. A proxy-generated status is not a proof of a
particular repository state. Body transport and resource limits are in the [capacity assessment](b5b-hdd-capacity-assessment.md).

## Backup and release

`emucatctl backup` for a `0032` release stops API writers/readers under the deployment lock and keeps
the SQL dump, exact reachable browser masters plus immutable firmware/library, gallery and notes in one
matched set. The final `.sha256` sidecar names the SQL, two archives and browser inventory. The
inventory records the release, schema and each path/revision/digest/length; staging, displaced files,
transfers, backups and OPFS are excluded. A failed verification does not produce a complete set.
An API that was running is restarted after standalone backup or garbage collection. If maintenance is
forcibly interrupted, check service state and the checksum sidecar before using any output. See the
[MARS operating procedure](b5b-completion-report.md#h-mars-deployment-runbook) for bootstrap, managed
update prerequisites and rollback.
