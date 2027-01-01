# C3b — Implementation report

**GO for source-based inspection of the documented subset; Windows executable parity is not yet qualified.** C3b combines offline generation, a reusable interpreter, a developer CLI and automated source-based qualification. It does not integrate with any production request, job or launch path.

| Component         | Location and responsibility                                                                                                                                                                                                                                                           |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Offline generator | [`apps/api/scripts/box86-hardware`](../../../apps/api/scripts/box86-hardware) reads the tracked C inputs from an exact, clean local checkout, extracts literal initializer data and reports unsupported constructs with evidence. It does not compile or run C.                       |
| Local knowledge   | [`profiles`](../../../apps/api/src/box86-hardware/profiles) provides two canonical JSON resources; [`profiles.ts`](../../../apps/api/src/box86-hardware/profiles.ts) checks their source and rule identities. See [SHA-256 and generation commands](c3b-profile-generation-guide.md). |
| Engine            | [`inspect.ts`](../../../apps/api/src/box86-hardware/inspect.ts) combines a bounded, ordered `Config` parser with machine, processor, device and storage rules. It accepts text and an optional matching profile; it does no I/O. See [output model](c3b-profile-format.md).           |
| CLI               | [`cli.ts`](../../../apps/api/src/box86-hardware/cli.ts) reads only the supplied local CFG, selects an exact declared version and prints a text or JSON report. The API does not import it.                                                                                            |
| Qualification     | [`box86-hardware.test.ts`](../../../apps/api/test/box86-hardware.test.ts) tests only synthetic CFGs and pinned source claims. The optional generator tests regenerate both profiles and compare exact bytes with the bundled files.                                                   |

```mermaid
flowchart LR
    S["Pinned local 86Box checkout"] --> G["Offline C initializer extraction"]
    G --> P["Versioned profile JSON"]
    C["Local CFG bytes"] --> Q["Read-only CFG parser"]
    Q --> R["Semantic resolver"]
    P --> R
    R --> D["Developer CLI: text or JSON"]
```

```bash
pnpm hardware:inspect --list
pnpm hardware:inspect --version 4.2.1 --config ./apps/api/test/fixtures/box86-hardware/ibmpc.cfg
pnpm --silent hardware:inspect --version 5.3 --config ./apps/api/test/fixtures/box86-hardware/socket7.cfg --format json
```

Run commands from the repository root; the CLI resolves relative paths from the original invocation directory. `--help` prints usage. Pass the original CFG as the input file, not a VM root or archive. An unsupported version returns a successful declared-only report with `unsupported_emulator_version`; I/O, encoding, usage and input-boundary failures exit nonzero. JSON identifiers are safe hardware selectors or null, not an export of all keys.

No license/provenance attestation is collected from an owner. Following [ADR 0071](../../decisions/0071-separate-technical-development-and-licensing.md), the tracked data is a source-attributed projection of identifiers, labels, numerical values, options, path names and source references. It does not embed third-party binaries, ROM contents, upstream translation units or private configuration. Package inclusion and runtime loading are not inferred from source expectations. [ADR 0082](../../decisions/0082-managed-86box-execution.md), [ADR 0085](../../decisions/0085-native-86box-version-migration.md) and [ADR 0088](../../decisions/0088-86box-media-execution-and-publication.md) remain unchanged: the CLI does not alter package binding, execution, archive admission or clone media policy.

For interpretation limits see the [coverage report](c3b-coverage-report.md) and [release delta](c3b-cross-version-delta.md). The [C3b qualification report](c3b-qualification-report.md) preserves the source-only baseline; [C3c](c3c-native-qualification-report.md) adds native evidence and rule corrections. No deployment, database migration, configuration, tooling installation on a server or Agent update is required. C3d integration is not started.
