# B5d — Filesystem Software Library

## Initial assessment

The checked-out Windows `develop` branch was clean and matched remote `develop` at
`84272f3478fde757bb2ddb118f147e1d81ac0ce7`. Neither MARS nor MOON was inspected or assumed to
run that commit. The `0026` catalog has separate hierarchy, logical image, digest asset, and
ordered membership records; image bytes are in `browser-media/library`, where the independent
B2 reference binding also stores its install disk. The admin route already has authentication,
CSRF, bounded uploads and revision checks. The Workbench already handles read-only media,
exact ABI2/ABI3 geometry and drive compatibility, ordered members and writable clones.

The reset affects the three `browser_software_*` tables from `0026`. Only those tables reference
each other. `browser_reference_bindings` owns its own install digest, and Personal Floppy Library
stores source IDs/checksum as historical provenance in JSON, not foreign keys. Personal floppy,
persistent HDD and NVRAM current bytes and identities are independent. The old synthetic B2
catalog projection is removed; a bound VM still reads that one private disk via its binding.
Native VM/Agent, browser VM, hardware, firmware, qualification, gallery and notes paths do not
participate in this migration. No runtime package or Windows Agent change is required.

## Layout and ingest

The managed default is `/opt/emucat/software-library` (`david:david` on the homelab), mounted
only in the API at `/data/software-library`. An existing disk or NAS can be selected with
`EMUCAT_SOFTWARE_LIBRARY_DIR` in `deploy.env`. The source directory must be canonical, separate
from other managed storage, and writable to the API user. It must contain
`.emucat-software-library` with the exact text `emucat-software-library-v1` and one newline.
For a separate mount create the marker **on the mounted volume**, never in its empty backing
mountpoint. The first rollout from a pre-filesystem CLI requires one-time initialization of
the default local directory; see the [rollout](rollout.md). Changing only the volume
does not rewrite database paths. The overview shows the API-side path, not host filesystem access.

```text
software-library/
  Collection/
    Release/
      Distribution/
        Media Set/
          Disk 1.img
          Disk 2.img
          Disk 10.img
```

Use shell/SFTP or upload into a set. Empty directories do not create catalog rows. Directories
explicitly registered in the API may exist only as metadata until their first upload. Use regular
files, ordinary portable filename components (no separators, reserved device names, leading
dots or trailing dots/spaces) and the four levels above. No sidecars are needed. Hidden and
temporary-name entries are ignored. For third-party copies, copy under a `.partial` name on the
same filesystem and rename only after the transfer completes. For frontend uploads, the API
flushes a same-directory temporary file and publishes via a no-replacement link before removing
the temporary name. A filesystem that does not support this atomic no-replacement operation
refuses the upload. No durable hard-link deduplication is used.

Filesystem discovery and upload share byte classification and catalog registration; both compute
and verify SHA-256. New items are appended in natural filename order within each batch/scan;
existing ordinals remain stable. Renaming a catalog directory or physical filename moves that
entry without merging destinations. Image display name and physical filename are distinct.
Catalog deletion of an orphan never deletes bytes. Deleting an available item requires explicit
physical confirmation and verification; the file is briefly quarantined while MariaDB commits.
An interrupted commit can leave an ignored `.emucat-deleted-*.partial` in the same directory;
resolve its outcome before removing or restoring that file. An interrupted upload/database error
may leave complete files discoverable by the next scan. Directory deletion is nonrecursive.

## Scan and reconciliation

One API operation runs at a time. `Scan Library` enumerates no more than 50,000 entries, sorts
paths naturally, and hashes only new/changed/restored candidates unless explicitly told to
verify. A file must have a settled size/mtime/ctime for at least 60 seconds; the fingerprint
also includes device and inode. Reads recheck the opened file and directory chain. Files are
streamed with bounded memory and a maximum of 8 GiB per file. Mountable images are verified into
a separately bounded buffer on demand. Unchanged fingerprints are an optimization, not a
cryptographic proof: preserving filesystem attributes can hide a change from an ordinary scan.
Use `Verify all` to check identity independently; the Workbench always verifies the bytes.

An unavailable marker/root fails the scan. Enumeration or access errors, an unstable file or a
changing tree suppress new orphan transitions on that scan. A missing file keeps its ID, digest,
metadata and set item. A reappearing identical file restores availability; a changed digest
leaves the old identity in place pending explicit acceptance. An unchanged digest with changed
attributes refreshes its fingerprint. No source change modifies a Workbench's acquired bytes.

A unique missing/new digest pair can relocate the Media Item. A whole subtree retains its
directory IDs only if all its known files have unique matches with unchanged suffixes, there are
no extra files in the proposed target, and the old directory is gone. Otherwise there is no
fuzzy association. Ambiguous candidates stay separate, and an administrator can explicitly
reconcile a verified matching file to a missing catalog item.

Scan reports are bounded to 30 entries, including the latest scheduled attempt, with at most
100 details per report. The scheduler uses the saved civil time and IANA zone (default daily
04:00 `Europe/Rome`). It catches up the current civil day after startup, not days before it;
once a scheduled attempt is recorded for a date it is not repeated, including a failed or
interrupted attempt. A missing daylight-saving wall time runs at the first time after the gap.
Both occurrences of a repeated wall time share the same date key. Manual verification is
available even when automatic scans are disabled.

## Geometry and compatibility

ImageDisk and TeleDisk headers are recognized, but not mounted. ISO 9660 data volumes
are identified without an extension hint using a bounded descriptor, extent and sector-size
check. Use an explicit Verify scan to reclassify already-cataloged, unchanged ISO entries.
They remain read-only, and are mountable only on an independently qualified
optical runtime path. Frontend batch limits are unchanged. The separate CD-ROM
form within an existing set accepts data ISOs up to 1 GiB in 8 MiB-or-smaller
chunks; publication follows verification of the full staged image. Filesystem
ingest and manual or scheduled scans remain available.
For RAW floppy candidates, a coherent BPB can identify the geometry without verifying a FAT
filesystem. A credible inconsistent/truncated BPB suppresses size fallback. Without a credible
BPB, conventional 160/180/320/360/720/1200/1440/1680/2880 KiB RAW lengths supply a conventional
512-byte-sector geometry, not evidence of partition, filesystem or boot validity. Nonstandard
sizes without usable evidence are ambiguous; unknown bytes can be indexed, not attached.
The advanced override requires a verified available RAW floppy and a geometry matching its exact
byte count. It never bypasses the runtime's geometry registry or the machine's slot capabilities.
ABI2 remains 360/1200 KiB. ABI3 remains constrained by the exact geometry of the selected drive.

## Backup and recovery

The one-time migration `0034_browser_software_filesystem` clears only legacy library rows after
the managed pre-update checkpoint. It does not remove legacy files or touch the new repository.
Retain that checkpoint and the old `data/browser-media/library` temporarily. The latter contains
ABI2 binding-owned bytes; **do not delete that directory**. No old catalog bytes are copied or
read as a fallback by the new library. Keep deployed application metadata and persistent browser
media in the regular backup. Its explicit `/data/browser-media` and app media archives exclude
the new `/data/software-library` bind mount.

Use the existing filesystem backup process for the new tree, including its marker. For a matched
checkpoint, quiesce the API and out-of-band copying, back up SQL/application data, and take a
filesystem snapshot/backup of the tree before resuming writes. Record both recovery points.
Restore the selected SQL and tree into clean targets; do not overlay originals. If restoring
only one side, reconnect the repository and run a verification scan: extra files can be indexed,
missing ones remain as orphan records, and modified identities require review. An unavailable
mount is not proof of deletion. To go back to the pre-reset release, use its matching SQL and
application checkpoint; an app-only rollback does not undo the catalog reset. Preserve displaced
data and snapshot the new content separately first. Follow [matched recovery](../../deployment.md#12-backups-and-recovery).
