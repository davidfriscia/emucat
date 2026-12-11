# Deployment and operations (WS09)

**S [E9].** Compose has app/API split, MariaDB infrastructure, configured app UID, media/notes binds; reverse proxies serve `/api` and currently document 80m limits. `emucatctl` controls releases and DB dump; rollback refuses unknown applied migrations. ADR 0035 locates persistent files under `/opt/emucat`. MARS is test, MOON is production (from `main`); this document describes future changes, no host was accessed.

The [B5b persistence guide](../b4-r1/b5/b5b-server-persistence.md) records the concrete directory and
backup layout, including the maintenance barrier implemented in `emucatctl`. The
[B5b completion report](../b4-r1/b5/b5b-completion-report.md) is the release-specific status and runbook.

```mermaid
flowchart LR
  Browser --> TLS["Existing HTTPS reverse proxy"]
  TLS --> Web["App origin: SPA and API proxy"]
  TLS --> Runtime["Dedicated runtime vhost: static artifacts"]
  Web --> API["Non-root Fastify container"]
  API --> DB["Existing MariaDB"]
  API --> Vol["/opt/emucat/data/browser-media"]
  API --> Shots["/opt/emucat/data/media"]
  Release["/opt/emucat/releases: pinned artifacts"] --> Runtime
  Backup["/opt/emucat/backups: matched restore set"] --- DB
  Backup --- Vol
```

**P**, refined by [ADR 0070](../../decisions/0070-browser-runtime-release-delivery.md): the fork builds and
packages the runtime; EmuCat deployment acquires the explicit versioned release artifact, verifies its
digest and manifest before activation, and retains compatible bundles for rollback. See the
[delivery workflow](../development-and-runtime-delivery-workflow.md). The separately configured static vhost
uses the same proxy/web infrastructure, read-only artifacts, an allowlisted host and TLS; no DB/network
endpoint on that origin. Verify manifests at acquisition and readiness, and exclude firmware/media from
application and runtime releases. The app-owned `data/browser-media/{firmware,library,revisions,staging,quarantine}`
layout is phased in: only the required import areas in B2, revision storage at the persistence milestones.
Keep staging and final data on the same volume/device, app UID:GID, directories 0700/files 0600 where
compatible, with no static mount or executable permission. Configure the gate, exact runtime origin/manifest
and app frame ancestor, upload byte/duration/concurrency limits, free-space floor, and stale staging/receipt
retention as applicable. Storage failures affect browser readiness/publication, not native traffic. B2 uses
controlled rights-gated import; Library administration follows in B3. MARS is primary manual acceptance;
only the [B1-R1 fixture exception](../b1-r1-mars-fixture-runbook.md) applies today, never on MOON.

Add route-specific request/rate/time/size constraints to both proxy layers and API; verify effective lowest limit and streaming without proxy buffering where applicable. Do not change global/native limits. Separate screenshot/request budgets. Test TLS origins/cache isolation and direct inaccessible paths with disposable Compose. Observe allocated and logical staging bytes, free-space headroom, concurrent uploads/reads, digest failures, missing masters, receipt/reconcile lag, safely reclaimable files and runtime health. Redact sensitive paths and credentials. B5b finalizes cleanup: reclaim private staging only after its lease ends, and superseded/orphan files only when no DB, active read, publication or pending recovery/backup step needs them. No live history windows or history quotas; filesystem admission limits and bounded receipt lifetime are operational controls, not history.

**Backup/restore.** Historical master recovery is only through EmuCat backup and restore. A DB dump alone is insufficient. For first release stop browser writes/import/cleanup and drain; take a matched DB dump, current master files for machine disks and personal media, firmware/shared assets and existing screenshot/notes per policy. Pin schema/release and checksums in the backup manifest. Exclude staging and unreferenced superseded masters, and do not attempt to back up OPFS from the server. Keep backups private; verify sparse copying preserves logical hashes (or budget dense storage). In a disposable environment restore matching release/DB and files, reconcile pointers/permissions/digests, cold-boot and read a fixture, then reopen writes. Missing/corrupt files block fallback. A completed backup must not depend on live superseded bytes; this is not user rollback or a disk snapshot feature.

**Rollout/rollback plan, not commands executed.** Before future release, adapt `emucatctl install` if tooling changes, create volumes/permissions/origins, validate and take paired backup, apply forward-only migrations through existing releaser, enable private flag in MARS after native smoke and then only after owner approval in MOON. Use approved `docs/deployment.md` and latest MARS runbook as operational pattern. Rollback first disable browser entry/mutations, drain; revert compatible runtime pin only if qualified; prefer forward fixes after migrations. `emucatctl` refuses older release against newer migration set; for full rollback restore matched pre-migration DB/files onto compatible release (explicit downtime and post-checkpoint data loss/export plan), not reverse SQL. Keep old verified static bundles while referenced. No Agent rollout or SFTP change.
