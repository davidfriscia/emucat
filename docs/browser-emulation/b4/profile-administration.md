# Hardware profile administration

If a reviewed construction is attached, the tuple shows its definition digest, source,
firmware-use bindings, and ABI 3 availability separately from its B4 qualification. See the
[offline review and managed import](../b4-r1/b42/implementation.md). This does not enable ABI 3 launch.

Open **Administration → Hardware Library** to inspect families, profile revisions, observed
tuples, firmware bindings and storage associations. Firmware and Hard Disk Templates have
separate library views. Only an administrator can change library state; execution still
belongs exclusively to each VM's owner.

1. Inspect source provenance, qualification and current availability independently. Preserve the
   original tuple even if a file is missing or the runtime cannot represent it.
2. For a changed selection, create a draft revision, choose exact member tuples and a default,
   then publish it. A configuration draft derived from a newly specified hardware combination
   is not automatically a launchable tuple. Supply a curated runtime mapping and reproducible
   technical evidence before enabling new combinations.
3. Retire a published revision to stop new selection without editing existing bindings.
   Retiring a firmware original or a selected disk template blocks launches that depend on it.
   Restoring availability does not change qualification or make an unrepresentable tuple runnable.

On populated B3 installations migration 0027 adds exact single-tuple Creator revisions only
where no published or retired revision already contains the tuple. It preserves existing
revisions and prior retirement. On a fresh installation the first import of the pinned B3
package creates the same single-tuple revisions. Exact retries may restore missing original
files, but do not republish revisions or undo administrative decisions.

`Validated`, `Experimental`, `Inventoried` and `Unsupported` record qualification, not
availability. `Experimental` does not mean arbitrary hardware works. A boot does not update
qualification. Expand a tuple and use **Record qualification review** to record either
automated or project-owner-reported evidence. The latest review is visible on the tuple;
the previous status and evidence are retained in MariaDB. Administrators can reclassify
non-validated tuples and can select Experimental only for a curated machine mapping.
Validated status is tied to its technical release qualification and is not set from this
form. Record evidence by exact tuple, runtime digest, original and decoded ROM
identity, media geometry, observed guest behavior and any unexecuted checks. Follow the
[qualification register](../qualification/outstanding-qualification-register.md) and
[B3 package procedure](../b3-pcjs-library-import.md). Keep private firmware and media out of
Git, releases and application images.

### Drafts and later inventory

Expand **Author an experimental configuration** to enter the observed CPU, clock, memory, video,
floppy capacities and identifiers of records already in the Firmware and Disk Template
libraries. This records a candidate combination and its technical source; it does not
edit a published tuple. To reorganize observed tuples instead, use the revision editor's
membership and default selectors. Publish or retire from the revision list. Use the
firmware and template detail views to inspect provenance, sizes, hashes and retirement.

The web UI cannot upload a PCjs inventory package or introduce a new bridge machine.
For additional pinned source inventories use the
[private package and CLI import procedure](../b3-pcjs-library-import.md), with its preview,
source-identity and matched-backup checks. Imported revisions remain drafts until reviewed.
If a newly drafted or imported combination is unrepresentable, capture its source,
firmware mapping and geometry for a coding-agent investigation rather than trying to
publish it as a supported machine.
