# B5g.3-R2 — Firmware and historical hardware

The legacy hardware import stores each firmware source and original digest in
`browser_firmware_assets`; machine manufacturers are recorded in the associated
tuple's JSON evidence. A machine vendor is not generally the vendor of its
option ROM or character generator. Migration 0038 fills only blank vendors on
untouched library records where exact-source evidence agrees. User metadata
revisions, representations, source identities and digests are unchanged.

The configurator displays library names, vendor and version when available, with
original identities in the route inspector. Asset labels are presentation data,
not part of firmware routing or construction digests.

The IBM PC 5150 source evidence is the original [IBM technical reference and
Guide to Operations](https://www.pcjs.org/documents/manuals/ibm/) and the
[PCjs single-sided configuration](https://www.pcjs.org/machines/pcx86/ibm/5150/cga/ssdd/),
which applies the single-head override to the 64 KiB, Rev 1 BIOS CGA machine.
The later MDA variant uses the pinned 256 KiB Rev 3 XML configuration and the
1982-10-27 BIOS. Legacy recipes and all existing VM bindings remain
addressable. No qualification is copied to either new configuration.

The ABI 3 profile distinguishes a 40-track single-head 5.25-inch drive
(160 and 180 KiB media) from the otherwise equivalent two-head drive
(160, 180, 320 and 360 KiB media). Media keeps its exact CHS and byte length.
This does not add any media choices to 5.25-inch HD or 3.5-inch drives, or
change the ABI 2 profile. Actual guest and artifact qualification are separate
from the profile and wire-format tests.

On the final compiled ABI 3 artifact, Chromium booted a synthetic program
from each of the six supported drive/media pairings. The guest read the boot
sector, then wrote to the next sector. Capture returned the original geometry
and exact 160, 180, 320 or 360 KiB length, with the boot sector intact and the
guest's marker present. The same run exercised the previously admitted
720 KiB media on the existing HD drive configurations. The exhaustive ABI 3
checks refused incompatible heads, CHS and byte lengths.
