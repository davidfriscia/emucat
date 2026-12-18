# B5g.4a — Generated machine CMOS persistence

ABI 3 explicitly advertises generated CMOS support in the authenticated
manifest. The app and runtime independently admit only the audited IBM AT and
DeskPro 386 BIOS/character-ROM pairs already used by the selective codec; the
chipset family alone does not grant support. The codec retains a discrete
setting, not RAM, a disk geometry, arbitrary CMOS bytes or emulator state.
The ABI 2 and exact construction-v1 policy remain unchanged.

Migration 0039 scopes the server master and CAS receipts by VM, definition digest
and codec. Existing v1 records and receipts retain their payload and revision.
The application-origin Local store uses version-specific keys; an old Local
record remains reachable only by the corresponding target. Explicit Local,
Server, Both and reset use the established Workbench flow.

The Windows Node runtime tests cover both codecs' supported board/BIOS pairs,
wrong firmware and cross-definition refusal. MariaDB 11.8.6 tests cover two
independent hardware identities on one VM, stale save refusal and migration
ordering. These tests are separate from physical guest cold-boot evidence and
the release qualification for the integrated ABI 3 artifact.

Chromium on the exact final archive ran IBM Diagnostics 2.00 and COMPAQ
SETUP 5.05 with both v1 and v2 definitions. It captured a non-default setting,
disposed the frame, and verified the same setting after a cold boot. The
COMPAQ test also exercised its other supported width. Wrong hashes and binding
identities were refused. No diagnostic media or firmware is in the artifact.
