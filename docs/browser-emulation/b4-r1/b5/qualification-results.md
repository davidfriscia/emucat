# Qualification results

## L1: exact candidate assessment

All 88 projected definitions passed schema/canonical identity and production profile
admission; 85 also had a unique historical exact revision association and their required
original/decoded B3 firmware payloads. Three admitted definitions were not run with real
firmware because their tuples had more than one exact revision membership. The full
snapshot, firmware audit and production candidate identity are separate.

## L2: 85 exact candidate scopes, one confirmed POST

On Windows with Chrome `158.0.8127.108`, each of the 85 historical candidates returned the
expected topology, started the real runtime and produced native display evidence. The initial
fixed scan campaign was inconclusive for all 85. A 15-second ROM BASIC retry of the ten
calibrated IBM PC/XT CGA cases yielded **one pass and nine inconclusive**. IBM PC 5150 CGA
384 KiB debugger (`machines/pcx86/ibm/5150/cga/384kb/debugger/machine.xml`,
`config-5f49b1e7fc9bba22cc7a`, revision 1) displayed the decoded ROM BASIC banner and a new
keyboard echo, then disposed cleanly; a fresh single-case run repeated it. The 256 KiB
debugger scope displayed the banner but did not confirm the new echo. Eight other IBM scopes
and 75 uncalibrated scopes remained inconclusive.

A first run misclassified 75 as observation failures: it sent concatenated ordinary
make/break codes in a packet that the production contract rejects. Sending individual
one-byte make/break events removed that harness failure without changing PCjs.
Successful disposal and image capture do not demonstrate POST. Setup/boot prompts and
family/video-specific observable milestones still need calibration. Calibrate and rerun
by firmware/display family rather than treating this as 84 owner-performed approvals.

## L3: real IBM XT and AT floppy attempts, no full L3 pass

| Exact historical XML root                            | Result                        | Observed or missing                                                                                                                             |
| ---------------------------------------------------- | ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `machines/pcx86/ibm/5170/cga/640kb/rev3/machine.xml` | Partial                       | Read-only PC-DOS 3.30 floppy boot, date/time prompts, keyboard echo and version readback, eject and disposal on the production artifact.        |
| `machines/pcx86/ibm/5160/cga/256kb/machine.xml`      | Failed at `guest-date-prompt` | Expected DOS date prompt was not confirmed. This does not attribute the absence to firmware, floppy compatibility, runtime, or screen decoding. |

The guest media is the private `install.img` in the local PCjs assessment `poc\fixtures`
directory, SHA-256 `402efc0f1a4895215cdfdbf851ec678a539a6a929a9c729c43b433970536b432`.
This harness did not install on HDD, read cold-captured media, check a guest mouse driver,
or exercise gallery persistence. No result is extrapolated to another configuration.
The separate authenticated Workbench test used the exact production artifact with nine
synthetic pairings, not these real guest scenarios.

The sanitized [coverage matrix](coverage.json) keeps the 130 historical tuples and the 109
XML roots, including 88 definitions, distinct. Join `roots[].digest` to
`configurations[].definitionDigest` for exact-scope campaign results; null digests are
not join keys. No new ABI 3 operational launch eligibility
was established. Exact timestamped records and any private PNGs are stored outside Git in
session `1a5acdcd-bc61-44ab-865d-fda34975412b`, `files\l2-final`, `files\l2-ibm-recheck`,
`files\l2-ibm-confirmation`, `files\l3-attempts`, and `files\l3-at-replay`.
Each record includes the approved artifact/profile digest, firmware identities, membership,
procedure version and outcome. These outputs are not production reviews.
