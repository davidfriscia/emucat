# B4-R1-A: PCx86 native construction and hardware enablement

This documentation-only assessment compares the published B4 application and runtime with the pinned PCjs source. It does not authorize B4-R1-B, B5a, deployment, or media acquisition.

| Document                                                                 | Question                                                          |
| ------------------------------------------------------------------------ | ----------------------------------------------------------------- |
| [00 — Assessment summary](00-assessment-summary.md)                      | Why are only three B3 tuples mapped?                              |
| [01 — PCjs native construction](01-pcjs-native-machine-construction.md)  | How does v2 construct, initialize and power a machine?            |
| [02 — PCjs hardware families](02-pcjs-hardware-family-analysis.md)       | Which source definitions and hardware differences are observable? |
| [03 — EmuCat hardware model](03-emucat-hardware-model-gap-analysis.md)   | Which B3 fields are usable for construction?                      |
| [04 — B4 integration](04-runtime-integration-gap-analysis.md)            | What does Creator actually pass to the engine?                    |
| [05 — Coverage and root causes](05-hardware-coverage-and-root-causes.md) | Which reusable capabilities address the gaps?                     |
| [06 — Architecture alternatives](06-architecture-alternatives.md)        | What should be reused or replaced?                                |
| [07 — Recommended architecture](07-recommended-target-architecture.md)   | How would an exact configuration move from source to execution?   |
| [08 — Qualification](08-qualification-strategy.md)                       | How can compatibility and execution be established separately?    |
| [09 — Roadmap](09-implementation-roadmap.md)                             | What should a later, authorized implementation do?                |

[Native coverage CSV](native-coverage.csv) is a **source-file inventory**, not a copy of the B3 normalized library. [Coverage methodology](05-hardware-coverage-and-root-causes.md) defines the population, fields and limits.

**Evidence labels:** **S** inspected source or Git metadata; **R** prior report/test, not rerun; **O** owner observation, not reproduced here; **I** static inference; **P** proposal; **U** unverified or missing. Source links pin the inspected revision. Documentation links refer to the baseline or to this assessment.
