# B5f.4 — runtime qualification scope

The baseline contains 40 exact B5c.2 scopes, with 16 Experimental and 24 Validated.
The two enhanced models add two proposed L3 scopes. All new evidence is tied to the
immutable B5f.4 archive and profile in [runtime consolidation](runtime-consolidation.md).
An earlier scope's status is not evidence for the new archive.
The [individual scope matrix](qualification-scopes.csv) lists all exact memberships,
definitions and disk templates without embedding private evidence.

| Targets                                                          |   Scope count | Required evidence                                                                     |
| ---------------------------------------------------------------- | ------------: | ------------------------------------------------------------------------------------- |
| Historical B5c.2 firmware/input observer                         |          8 L2 | Exact positive firmware milestone and input response                                  |
| Historical B5c.2 boot-sector observer                            |          8 L2 | Exact floppy-only boot and BIOS keyboard challenge with separate reviewed raw records |
| Historical B5c.2 HDD/guest scopes (five DeskPro, two XT, one AT) |          8 L3 | Exact real Workbench DOS boot, disk use and cold readback                             |
| B5f.3 mixed-bay and Type 1/2 configurations                      |          4 L3 | Same exact bindings, redone on new runtime                                            |
| B5f.3-R1 DeskPro HDD parity                                      |         12 L3 | All individual Type 1/2 combinations; no inheritance across geometries                |
| Enhanced ANSI101 and ISO102                                      |          2 L3 | Exact definitions, real guest, Workbench and observed keyboard behavior               |
| Existing AT and DeskPro selective NVRAM                          | Cross-cutting | Keep exact previously supported scopes; no migration of values to other definitions   |

The candidate ran all eight firmware observers and eight floppy-only bootstrap observers
again. The AT Rev 3 setup flag (1) and DeskPro Rev F CGA width (1 and 2) each passed exact
ROM/font initialize, boot/POST, Stop and capture with the restored record. This is not
a fresh application-level replay of saving diagnostics changes to every destination.
The ISO test's Italian national-layout limitation and the physical verification gap are
listed separately in [keyboard validation](keyboard-validation.md).

All 26 L3 scopes passed the exact B5f.4 Workbench PC DOS 3.30 install, capture,
Server save and cold-readback procedure. In addition, Local, Server and Both with
marker reread after fresh launch passed on Type 1 (A1200/B1440), Type 2 (A1440/B1200)
and Type 5 (VGA 4 MiB A1440/B1440). This samples each persistent disk geometry
and both mixed layouts without claiming every persistence destination for all 26
scopes. An additional real mixed-drive test booted COMPAQ Diagnostics and DOS 3.31D,
and exercised the 720 KiB personal copy through its Local and Server paths.

The private package contains 16 Experimental and 26 Validated review records,
with SHA-256 `37185e87d634efd146367506c5732b9fbfe6478ce01da5fbaad5036c4e53c0fc`.
The managed inventory/descriptor verifier and qualification API dry run and publication
were rehearsed on a fresh disposable B3+B5f.3+R1 catalog. Both draft additions were
verified, all 40 previously available scopes retained identical binding, qualification,
disk and floppy capabilities, and repeating the dry run returned `verified: true`.
The approved revision-impact digest is
`b71d5e4d96119c463c0a6400e566bcbdc4a0912ef6ec174b99a2e884dca613b2`.
The full [deployment procedure](mars-runbook.md) requires a fresh census and approval
on the target before publication.
