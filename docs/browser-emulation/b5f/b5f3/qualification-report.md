# Qualification scope and gates

The compiled inventory contains six L1 structural projections. The locally verified B5c.2
profile admitted the two mixed floppy, both alternative HDD and the ANSI 101 definitions; it
returned `missing_capability` for ISO102. The five admitted definitions were attached and
retried on a disposable B3-populated MariaDB. No old rows changed; no new runtime-scoped review
was published on a live system. Import and exact attachment do not establish L2 or L3.

The local inputs are the hardware package (byte SHA-256
`db8abdc981cb06a4cd31e6c886e1b172e4a9e48dc1fa61f4d2897e527e25345c`),
the construction inventory (canonical body SHA-256
`5d6249aab0acf13d10ca196fdd975ef4b6adb01bca24b5052fb1fce1077e69d6`) and the B5c.2
reviewed **crosswalk**, not a qualification review (canonical body SHA-256
`7784a42ceba9029a66a8b47a6746f6495bfd658615dd1ee8ab69f108670921a8`).
Packages and media remain outside Git. Target membership/revision must be verified via a fresh
catalog export before using the crosswalk. A changed membership or recorded review blocks a retry.

Both mixed drive orders with type 5 and both homogeneous HDD variants (types 1 and 2) passed
the authenticated Workbench PC DOS 3.30 procedure on B5c.2: boot from read-only 360 KiB media
in A, FDISK, FORMAT with system transfer, terminal capture, exact-size Server save, marker after
a fresh cold boot, Gallery and disposal. The private four-entry L3 review
`b5f3-b5c2-dos-l3-review.json` has SHA-256
`d7f8b4846a7ae55dee6af4e06afbc61f538423db96c4f0b1b07916b141c1f73d`.
This is a package for owner review, not publication. These runs do not establish high-density
boot media in both orders, a full COMPAQ 5.00A install on the mixed topologies, writable
exchanges on B, Local/Both saves for each geometry, or a new runtime scope.

L2 requires an actual technical initialization and targeted guest evidence for that exact
construction/runtime/media scope. L3 requires successful guest operations beyond POST or an
installer landing screen, including meaningful reads/writes and a cold boot for a selected HDD.
Neither test fixtures nor inherited producer records grant a production qualification. For ISO,
browser-injected events do not prove physical ISO hardware; acceptance must cover real ANSI/ISO
host keys and separate US/Italian guest mappings. An ABI 3 pin change also requires reviewing
every retained launch scope against the new archive/profile; qualification is keyed on both,
even if the engine and definition digest do not change.

## ISO runtime candidate

The [immutable experimental prerelease](https://github.com/davidfriscia/pcjs/releases/tag/pcx86-emucat-abi3-b5f3)
ships only the runtime archive and SHA-256 sidecar. The fork built and verified two independent identical Windows archives from
`543da2f04cdbb48fbf718045b20ada4f22128557`. `pcx86-emucat-abi3-b5f3.tar` is 686,080
bytes; SHA-256 `938b52cf25e06f211b705c3797f99a026a455bba25142daa7b6feb7355ad70f5`.
The manifest SHA-256 is `4fde6d86d7979454744efe49d7cb21f7a22f4528bbcdbce0398d634ea3be99d4`
and the profile SHA-256 is `8afbed0d1bccc1284b5a4b5e0de68d658bb53b0b54bcc50bcf18df47e8040c31`.
Browser cross-origin tests observed guest reads of make/break bytes on 8042 port `60h`,
including `56/D6`, E0 arrows, separate keypad/Num Lock scans and the break from `releaseAll`.
ISO-only input was refused on US84 and US101. COMPAQ 5.00A DEBUG separately read `56/D6`
from the emulated 8042, but the UK keyboard driver did not yield an ISO character through BIOS
INT 16h. Neither observation establishes physical input or US/Italian guest translation.
The checked-in production pin remains B5c.2. No existing artifact was overwritten.

The candidate's exact profile, verified by EmuCat's production verifier, resolves all six
extensions in a second disposable import (reviewed crosswalk SHA-256
`307f263e6eeabcbd54f7738e6ab7bf736190bb6aa76b6de3ff244ec66114ef6c`).
The authenticated ISO102 Workbench also reached FDISK, FORMAT, system transfer and the
library floppy's write-protected response in real PC DOS 3.30. The harness did not
observe the first terminal capture finish within its original wait, so that run does
not establish cold boot or persistence for the ISO102 scope.
