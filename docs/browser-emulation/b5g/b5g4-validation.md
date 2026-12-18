# B5g.3-R2 and B5g.4 integrated validation

The candidate retains ABI 3 and uses the same production-mode artifact for
guest, runtime and release verification. Two independent Windows builds from
PCjs `6fd4c0cb3b56316fbb25bdc6faac2012150f88f1` produced identical
`pcx86-emucat-abi3-b5g4-r2.tar`, 719,360 bytes, SHA-256
`c0786cc3333b10fbb2d10d599cd952272dafcf67c5f786386fa01310d830048c`.
An earlier, unpublished artifact was discarded after native single-head
testing found a missing FDC override with explicit 5150 DIP switches. No
qualification from that artifact is eligible for this release.
Use the full archive, manifest and profile pins and exact 44-scope review.
Do not treat structural admission, synthetic CPU/FDC tests or old review
records as guest qualification.

| Checklist                | Evidence required                                                                                                                                                                                                                                                                                                                          |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Vendor and selectors     | Upgrade a populated B3/B5g library, show provenance-derived Vendor and readable route labels, retain user changes, and compare the normalized/original digests.                                                                                                                                                                            |
| IBM 5150 physical drives | Verify separate 1981 single-head and later two-head choices; perform guest-sector write/export checks for 160, 180, 320 and 360 KiB. Check the original CHS and exact length, and refuse unsupported shapes/head counts.                                                                                                                   |
| Generated NVRAM          | Perform IBM Diagnostics and COMPAQ Setup cold boot under ABI 3/v2; check all explicit persistence paths and compare definition-bound records. Refuse mismatched firmware/codec; verify original v1 cases separately.                                                                                                                       |
| Reconfiguration          | Use the D12 editor on a generated machine with an installed disk; retain the current bytes through an equivalent keyboard/RAM/SB change, reject stale leases or Server master revisions, reset CMOS on a new hardware definition. Verify incompatible disk detach and exact-configuration restore without restoring historical disk bytes. |
| Continuity and safety    | Keep original v1 bindings, native VMs, local divergent copies and immutable source files unchanged. Verify the append-only revision sequence and matched database/media restore in disposable MariaDB 11.8.6.                                                                                                                              |
| D12 layout               | Inspect Firmware Library, configurator, edit and history in real Chromium; include 1024 px dark, keyboard category navigation and mobile layouts.                                                                                                                                                                                          |
| Publication              | Confirm lint/type-check and both deployment `verify` stages uncached on the exact candidate. Rehearse the same private bundle via the real owner `emucatctl` path in Linux on the R1 baseline.                                                                                                                                             |

Baseline and upgrade checks are separate from live owner acceptance. Only run
the [MARS rollout](mars-b5g4-rollout.md) with the exact delivery SHA and private
bundle recorded in the verified handoff.

## Application and guest observations

- The Windows private fixture suite passed 41 Node/Chromium cases on the
  corrected archive. The 5150 cases booted from the floppy, wrote the next
  sector and exported the exact original capacity. IBM and COMPAQ diagnostics
  cold-booted both construction versions with recorded selective CMOS.
- The generated-machine Chromium lane installed and cold-booted DOS after
  Local, Server and Both. The same guest and disk then cold-booted with the
  existing marker after changing its keyboard, conventional RAM and Sound
  Blaster through the D12 editor. The lane also read optical markers and
  exercised the matched SQL and media restore.
- The separate visual lane passed at 390, 1024 and 1440 px, including the
  1024 px dark Firmware Library, keyboard category navigation, reload of an
  active tab and refusal of a second tab's hardware lease.
- The 71 focused MariaDB 11.8.6 application tests covered upgrade and legacy
  continuity, B3 firmware reconciliation, persistence and exact revisions. A
  separate final-runtime regression covered the Sound Blaster addition,
  unchanged Server master, stale lease and revision, detach and CMOS restore.
  The contracts suite passed 478 tests; eight ABI 3 schema/fixture files
  matched the exact fork source. The targeted frontend suite passed 18 tests.

## Exact qualification and operator input

The independent MariaDB 11.8.6/Chromium campaign ran **44/44** held scopes
against the corrected artifact: eight L2 firmware observations, eight L2
bootstrap observations and 28 L3 real guest outcomes. New review SHA-256:
`663e7d56b4b43f8fa7b1f91ad32ab868ccef0d086cd0c1bb05d408a33337a7ab`.
The installed revision scope matches the prior release, with 16 Experimental
and 28 Validated and no added memberships. Generated combinations are not
reclassified as reviewed references.

The single **19,186,999-byte** private package combines that review with the
unchanged 118-entry firmware input. Its SHA-256 is
`6ead81f095ed9eb6885d46c37012ab3656bf697e25c06798fd034c99df857cbe`.
It lives outside Git. Only the exact release descriptor and public runtime
pin ship with the application.
