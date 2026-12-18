# B5g.4b — Generated machine hardware revisions

The VM details screen links to the existing category editor and a separate,
paginated hardware history. The editor shows the current/staged difference
without changing the VM name, metadata, notes, screenshots or personal media.
Restoring an older revision uses the same review and adds a new revision. Legacy
ABI 3/v1, ABI 2 and native VMs retain their existing immutable hardware bindings.

[ADR 0077](../../decisions/0077-generated-browser-hardware-revisions.md) describes
the storage boundary. Migration 0040 appends revisions and exact firmware
representations, leaving revision 1 in the original tables. An owner-scoped
Workbench lease, pending disk-writes check, signed preview, exact head revision
and Server master CAS are independent checks. A compatible change carries
forward authorization for the unchanged disk identity; it does not overwrite
or copy data between Server and OPFS. Existing copy-selection and conflict
handling still apply in each browser.

An incompatible selection must be revised or explicitly detach the disk.
Detaching preserves the last Server master and every Local copy, does not create
a replacement under the same identity, and does not discard or convert data.
Restore a compatible hardware revision to reattach the current contents. On a
hardware edit, CMOS starts from defaults for the new definition; a prior
definition's record remains independently scoped and can be reused on exact
restore. The disk is never rewound along with it.

The focused MariaDB 11.8.6 integration tests exercise ownership, active lease
refusal, stale revision refusal, compatibility decisions, disk hash and revision
retention, scoped NVRAM reset/restore and immutable history. The D12 Chromium
lane checks the firmware list, creation, edit and history at 390, 1024 and 1440 px
in light/dark modes. See the [integrated checklist](b5g4-validation.md) for what
was verified at the guest and rollout level.
