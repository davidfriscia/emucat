# Qualification results

The [B5.1 continuation report](continuation-report.md) updates the results below without
changing the initial observations. Current per-scope evidence is in [coverage](coverage.json).
The [B5.2 continuation](strategy-continuation-report.md) adds an independent diagnostic
bootstrap axis: 75 exact boot-and-input passes and ten inconclusive, preserving the
existing eight L2 and four full L3 passes and the original attempts.

## B5.1 firmware results

The 85-scope follow-up on the same Windows artifact recorded eight L2 passes, zero
executed-test failures, and 77 inconclusive outcomes. All passes were IBM PC 5150 scopes:
two CGA and six MDA active displays with the decoded ROM BASIC banner and new key echo.
The confirmed B5 pass is included in those eight. Of the unresolved scopes, 40 produced
text without a calibrated milestone and 37 did not yield decodable firmware text in
the bounded observation. Tests of EGA, VGA, VDU and other firmware families do not
constitute L2 acceptance. Seven exact focused follow-ups yielded three observed
diagnostics, three undecoded displays and one uncalibrated decoded display; the
seven are not additional scopes. See [the root-cause audit](firmware-root-cause.md).

## B5.1 real guest storage results

| Exact historical XML root (relative to `machines/pcx86`) | Primary HDD                     | Full L3                                                                                                                                                                                                         |
| -------------------------------------------------------- | ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ibm/5170/cga/640kb/rev3/machine.xml`                    | AT type 2, `[615,4,17,512]`     | PASS; repeated through the protected batch-review fixture.                                                                                                                                                      |
| `ibm/5160/cga/640kb/debugger/machine.xml`                | XT type 3, `[306,4,17,512]`     | PASS.                                                                                                                                                                                                           |
| `ibm/5160/cga/256kb/machine.xml`                         | XT type 3, `[306,4,17,512]`     | PASS with the exact HDD. An isolated floppy-only repeat without the HDD reproduced firmware diagnostic `1701` and the displayed resume prompt; that observation remains a separate failed floppy-only scenario. |
| `compaq/deskpro386/cga/640kb/machine.xml`                | COMPAQ type 5, `[940,6,17,512]` | PASS after recognizing the displayed `162` setup state and taking its F1 resume path; the first no-resume run timed out waiting for the DOS date prompt.                                                        |

Each pass observed real floppy boot, applicable FDISK and FORMAT, write protection,
unique marker creation and readback after cold capture, native screenshot gallery and
disposal. Evidence is for the stated primary disk and PC-DOS fixture, not generic POST on
an empty controller, a mouse driver, a second HDD, or arbitrary other storage. The four
passes are candidates for explicit exact-scope review, not active production eligibility.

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
