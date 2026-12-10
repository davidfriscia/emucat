# Previous inconclusive firmware observations

The continuation rechecked all 84 previously inconclusive records. For each exact scope it
verified the retained candidate digest, membership, PNG checksum and original/decoded ROM
identity before attempting offline interpretation of the saved frame. The old records
were not edited. An old final PNG cannot distinguish a blank early frame from a blank
display at the end of POST, or prove that a key reached the guest.

| Historical hardware family | BIOS revision or identity                | Native display            | Inconclusive scopes | Evidence from the original run                                                           |
| -------------------------- | ---------------------------------------- | ------------------------- | ------------------: | ---------------------------------------------------------------------------------------- |
| IBM PC 5150                | PCBIOS Rev. 1                            | CGA                       |                   3 | One ROM BASIC banner without confirmed key echo; two causes unresolved.                  |
| IBM PC 5150                | PCBIOS Revs. 1 and 3                     | MDA/first display of dual |                   6 | No calibrated observer in the original run.                                              |
| IBM XT 5160                | XTBIOS Rev. 1                            | CGA                       |                   6 | Calibrated banner absent within the old observation; cause unresolved from final frames. |
| IBM XT 5160                | XTBIOS Revs. 0 and 1                     | MDA/first display of dual |                   5 | No calibrated observer.                                                                  |
| IBM XT 5160                | XTBIOS Rev. 1                            | EGA/VGA                   |                  11 | No calibrated decoder or milestone.                                                      |
| IBM AT 5170                | ATBIOS Rev. 1                            | EGA                       |                   6 | No calibrated decoder or milestone.                                                      |
| IBM AT 5170                | ATBIOS Rev. 3                            | CGA/MDA/EGA/VGA           |                  17 | No calibrated observer.                                                                  |
| COMPAQ DeskPro 386         | 1986-08-19, 1986-09-04 HI and 1988-01-28 | CGA/EGA/VGA               |                  17 | No calibrated observer; subsequent real Workbench reproduced the 162 setup prompt.       |
| COMPAQ LTE 286             | 1989-09-07                               | CGA                       |                   3 | No calibrated observer.                                                                  |
| COMPAQ Portable            | 100518-001 Rev. B                        | VDU                       |                   2 | No calibrated observer.                                                                  |
| AT&T 6300                  | BIOS 143                                 | CGA                       |                   2 | No calibrated observer.                                                                  |
| Columbia MPC 1600          | BIOS 434                                 | CGA                       |                   2 | No calibrated observer.                                                                  |
| Progressive Pro 386        | 1986-04-25                               | EGA                       |                   2 | No calibrated observer.                                                                  |
| Zenith Z-150               | BIOS Z150 1988                           | CGA                       |                   2 | No calibrated observer.                                                                  |

Prior classification: 75 harness limitations, one input-observation limitation, and
eight unresolved causes. Later evidence can narrow those classifications for the exact
scope only. A difference between the old run and a new pass on the same artifact establishes
an observation limitation, not the individual effect of timing, decoding or key injection.
An observed setup prompt is not an initialization failure. No prior evidence established an
actual firmware or PCjs runtime failure. A missing medium or diagnostic state requires
observable on-screen evidence; neither is inferred from absence of text.

The continuation uses the exact ROM glyph bank for CGA/VDU, split 14-row MDA glyphs, and
the pinned EGA/VGA option-ROM layouts. It inspects display changes and extends the
observation only within a hard deadline. ROM BASIC requires banner plus new echo.
A recognized setup screen can be recorded, but requires a defensible transition after the
displayed F1 prompt to pass. Diagnostic and missing media prompts remain observations
when no meaningful response can be verified. Font evidence is not a general-purpose OCR
claim and can miss remapped character banks, cursor artifacts and nonstandard modes.

The individual private audit is `files\continuation\root-cause-private.json` in local session
`1a5acdcd-bc61-44ab-865d-fda34975412b`. It contains identities and digests, not reproduced ROMs
or private pictures. The raw records and PNGs are stored separately; no private bytes belong in Git.
