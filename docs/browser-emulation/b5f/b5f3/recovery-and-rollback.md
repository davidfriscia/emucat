# Recovery and rollback

Follow the [managed deployment recovery procedure](../../../deployment.md#12-backups-and-recovery).
Before applying the milestone, quiesce Workbench writers and keep the matched database and private
media checkpoint produced by the managed update. Record the pre-update full release SHA from
`sudo /opt/emucat/tooling/bin/emucatctl status --json`. The previous application release, verified
runtime archives, and persistent master files remain in place.

An unconfirmed catalog/attachment import must be checked via
`sudo /opt/emucat/tooling/bin/emucatctl export-browser-construction`. Retry the same reviewed
inputs only when appropriate; do not generate a different package with the same commit identity.
An unconfirmed qualification batch requires a new dry run of the same approved package. Neither
case justifies SQL edits, dropping catalog data, deleting another VM's working copy, or rebinding a VM.

To roll back application code (and its selected runtime) without rolling back data, run
`sudo /opt/emucat/tooling/bin/emucatctl rollback-app --to` with the recorded full pre-update SHA.
The app rollback does not undo imports, qualification or explicit user saves. If a data rollback
is explicitly needed, restore the matched pre-update SQL and media backups into clean targets;
retain post-update writes in a separate checkpoint. No automated rollback clears browser OPFS.
