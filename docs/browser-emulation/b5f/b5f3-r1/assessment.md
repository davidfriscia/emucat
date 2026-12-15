# B5f.3-R1 — Creator and DeskPro disk assessment

The baseline is EmuCat `5ab24e7f3ec31b78aa2f5fecd642045bc02e122f`, the privately
exported MARS census `17bc82bc35d9a592664fe0fbc68b47cb0721b2684133720d076000b4f20e86b3`,
the B5c.2 and B5f.3 reviewed packages, and the owner's confirmation of the four B5f.3
publications. The export predates attachment; it is not a fresh read of the target.
PCjs master was `543da2f04cdbb48fbf718045b20ada4f22128557`. Runtime B5c.2 remains the
independently published `36f55c30a791f3260c77ba0c55698a70097c4552`.

The old Creator filtered by family, then by catalog profile, then by exact revision and
tuple. Profile titles could come from an arbitrary default member, including a name containing
the wrong disk type for another member. Profile and revision identities are still necessary
for immutable backend binding and independent qualification; they are not useful as intermediate
selectors.

The Type 5 option is not a general selectable HDD geometry. The construction and B5c.2
constructor both require the selected non-empty primary disk to match its fixed slot-0
controller, COMPAQ table, type and CHS. A null constraint is not a wildcard. Existing empty
selection is allowed; the runtime presents no fixed disk, not a blank image. Neither the
secondary slot nor hot exchange is selectable. ABI 2 has no curated DeskPro.

Rev E, F and J.4 contain the same Type 1/2/5 entries and a CMOS-driven primary HDD lookup.
The source check inspected table rows at decoded file offsets `6401h`, `6411h` and `6441h`
and INT 41h setup from the CMOS high-nibble lookup. This establishes firmware table support,
not successful DOS or persistence. The six Type 5 configurations without matching Type 1/2
siblings required twelve new XML roots. The homogeneous 4 MiB VGA siblings already existed.
The new roots differ from their parent only in title and the HDC component reference:
[`66bf9c592e9384d2c14482b197c2a63bd6c1d482`](https://github.com/davidfriscia/pcjs/commit/66bf9c592e9384d2c14482b197c2a63bd6c1d482).

Creator groups verified exact DeskPro constructions by engine, components and firmware byte
identities, disregarding only the primary HDD constraint and source provenance in the _display_
group. BIOS bytes, RAM addresses and sizes, keyboard, peripheral ordering and per-bay floppy
geometry still participate. Selection sends the existing exact revision, tuple, construction
digest and template ID for the selected disk; create and launch perform their original checks.
Structurally valid pending alternatives can be inspected, but creation is blocked until their
own review and profile revision permit it. No qualified status is inferred for Leave empty.

A runtime wildcard would require new runtime semantics and a new reviewed qualification model.
Duplicating each disk as a visible hardware configuration would retain the UX problem. Grouping by
title or a subset of visible specifications could incorrectly combine distinct ROMs or topologies.
No new resolver, schema migration or runtime is necessary. The existing selective NVRAM codec
still applies to the reviewed Type 5 CGA digest only; records are never copied to a sibling digest.
