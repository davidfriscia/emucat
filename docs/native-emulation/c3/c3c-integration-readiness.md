# C3c — C3d integration readiness

[C3c-R1](c3c-r1-implementation-report.md) supersedes this report's two-profile and loader-correction
presentation boundaries. The exact native evidence and the private, archive-scoped integration proposal below remain relevant.

**Recommendation: GO for a private, read-only Hardware view after owner review.** The Inspector is good
enough to describe common configurations using version-specific rules. It is not a compatibility validator,
a live inventory, or provenance attestation. [Native evidence](c3c-native-qualification-report.md) applies to
two exact executable digests and the [tested matrix](c3c-qualification-matrix.md), not arbitrary builds
or registered packages with the same version string. C3d is not started or authorized by this report.

## Recommended first slice

1. Attach the summary to a deliberately selected archived 86Box version (master or snapshot), not the
   active VM or a mutable working copy. Enforce existing owner access and immutable version identity
   before acquiring bytes. Reuse EmuCat's bounded, positioned repository ZIP/ZIP64 reader for the exact
   root `86box.cfg`; do not open media or transfer/extract the whole archive. Keep the 1 MiB CFG bound.
2. Run the pure Inspector in-process with a bundled exact declared-version profile. Use
   `versionMatched` for the [seven explicit release labels](c3c-r1-release-coverage.md); preserve the `unsupported` declared-only response
   for other versions. Reserve `verified` for a future, independently established binding of the
   exact artifact with evidence; do not require a fingerprint, whitelist or package approval to
   display inferred hardware. Do not fetch an upstream profile or run 86Box on the server.
3. Present the hardware fields and their resolution in the existing private VM detail flow. Label
   the results as configuration-derived. Show a short summary first (board/chipset/buses, CPU/FPU,
   RAM, primary graphics, sound, storage, network/input), with details for declared versus defaulted
   values and firmware expectations as space permits. Do not reproduce loader recovery or compatibility filtering. Differentiate unknown, unsupported, partial,
   unavailable repository, and absent CFG. Do not expose paths, host identifiers, raw CFG,
   or diagnostic values.
4. Prove archive reads are bounded and diskless, repeatable and isolated across owners and versions.
   Cover authorization, wrong archive/version, version change during read, corruption/oversize,
   unsupported profile, unknown devices and media privacy. Dependency coverage must include Agent
   offline and old native VM archives. Preserve the existing launch and admission paths.

Start with on-demand reads. Only propose persistence, retention, caching and batch backfill if
the first integration shows a need and the owner approves the data/lifecycle decision. Follow the
[C3a architecture proposal](c3a-architecture-proposal.md), with that persistence decision deferred.
No VM editing, new Agent command, public catalog, search/filter, image analysis or boot validation
belongs in this slice. No API endpoint, database, protocol, archive extraction or production flow
was added in C3c. [ADRs 0071](../../decisions/0071-separate-technical-development-and-licensing.md),
[0082](../../decisions/0082-managed-86box-execution.md), [0085](../../decisions/0085-native-86box-version-migration.md)
and [0088](../../decisions/0088-86box-media-execution-and-publication.md) remain in force.
