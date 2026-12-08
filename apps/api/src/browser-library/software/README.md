# Browser software library

The administrator manages titles, releases, distributions, sets, and images. Ordered set items
reference image identities; an image can appear in more than one set. An image always references
the same immutable asset. Revision checks protect edits, deletion, and set ordering. Retire a
record to take it out of the Workbench without losing its associations; delete only after
removing dependants. A published image is visible through each entirely published collection it
belongs to, or in the standalone Image List if it belongs to no set. Publication here is private
availability, not public sharing.

The upload form constructs a manifest of user-selected local files and verifies each file's
declared digest. Preview checks the batch without publishing it; commit revalidates every row
and appends images in manifest order when a set is selected. Distinct logical images may share
bytes. A repeated image name plus matching digest is reported as a conflict; the existing image
can be associated instead. The limits are 8 files, 2 MiB per file and 8 MiB of decoded bytes per
batch. The service does not fetch URLs, infer guest formats from filenames, or unpack media.

Instead of selecting an existing set, choose **Create a software collection with these files**.
The `collection` manifest supplies `title`, `release`, `distribution` and `set` records, each
with `name`, `status` and `metadata`. Preview checks the new title name and images; commit creates
the full hierarchy and links the images in manifest order in one transaction. Commit returns
the `setId`. An existing title name is an explicit conflict, not an implicit merge. Optional
license notes and bootability are descriptive only and never required or inferred.

Only owners of the private B2-bound VM can browse or mount software. The reference collection
reconciles the exact existing B2 binding; it never copies or creates its install payload. The
separate reference response entry is independent of paging and filtering. A collection page
can be scoped to a single set with `parentId`; collection and standalone pages have independent
offsets, each capped at 50 entries per request. Both floppy drives support byte-exact 360 KiB and
1,200 KiB RAW images with their qualified geometry. Other formats and geometries are catalog
metadata only. Presence in listings checks the expected local file type and length; byte
delivery rechecks length and SHA-256 before sending anything. The runtime must enforce write
protection.

Migration `0026_browser_software_library.sql` adds tables but does not alter native records or
existing browser bindings. Keep the database and browser media root in matched backups,
including `library/<sha256>.bin`. During commit, files are durably linked without overwriting
existing assets before the database publishes the batch. Failed writes can leave an unreachable
digest file, which is safe to reuse on retry and must not be removed by an online cleanup job:
the B2 binding may independently reference it. The storage and database are retained when
disabling browser emulation; Workbench access also requires its own configuration.
