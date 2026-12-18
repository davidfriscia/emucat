# 0077 — Revisioned generated PCx86 hardware and stable disk authorization

**Status:** B5g.4b implementation decision. Partially supersedes the
reconfiguration deferral in [0076](0076-generated-browser-hardware-and-firmware-library.md).
The current-only disk master and explicit saves in
[0069](0069-explicit-browser-media-persistence.md) remain in force.

- Append immutable hardware revisions to the existing generated VM. The
  original binding is revision 1. Never reinterpret or promote a reviewed v1
  binding into a generated revision; show the legacy machine as fixed.
- Reconstruct the original intent only when it round-trips to the exact
  immutable definition. Validate and seal a new preview against verified
  private firmware and runtime. Serialize current revision comparison, lease
  checks, pending server disk writes and promotion on the VM identity.
- Keep a stable authorization for the VM's original disk, not a second disk
  history. Preserve it across revisions only when selected slot, controller,
  table, geometry and the exact BIOS/controller firmware mapping agree. Verify
  the last published Server master and expected revision. A compatible change
  needs no storage rewrite and cannot overwrite a divergent newer OPFS copy;
  other browsers still discover their own copies with the original identity.
- An incompatible selection cannot attach the disk automatically. Explicit
  detach leaves the sole current master and every Local copy intact; it does not
  provision another disk under the same identity. A prior compatible revision
  may reattach the _then-current_ contents, not a historical snapshot.
- Exact-revision restore revalidates the firmware, runtime, disk and codec. It
  appends a revision and may select an existing compatible NVRAM record. An
  ordinary hardware edit starts a new definition scope; returning to a previous
  definition requires explicit Restore Previous Hardware. VM metadata alone
  does not alter hardware identity, media, or CMOS.
