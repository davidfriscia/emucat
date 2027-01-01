# C3c-R1 — Implementation report

**GO for a subsequent private, descriptive C3d integration, subject to separate approval.** R1 moves the Inspector from predicting selected loader corrections to describing what the CFG says. The [semantic policy](c3c-r1-descriptive-semantics.md) supersedes C3b/C3c presentation rules; those reports retain their historical observations. No qualification allowlist, hardware admission policy, executable fingerprint requirement, or PCjs qualification model was introduced.

- [`apps/api/src/box86-hardware`](../../../apps/api/src/box86-hardware) holds the pure interpreter, schema/output types and seven bundled JSON profiles. Unknown selectors remain unknown and explicit selectors are not replaced by alternatives. The CLI is still a developer tool; there is no production import.
- [`apps/api/scripts/box86-hardware`](../../../apps/api/scripts/box86-hardware) remains offline. It recognizes additional literal descriptor layouts, small reviewed macro patterns, source aliases, machine BIOS candidates and beta media tables. [`coverage.ts`](../../../apps/api/scripts/box86-hardware/coverage.ts) emits the property matrix. See the [machine](c3c-r1-machine-coverage.md), [device](c3c-r1-device-coverage.md) and [release](c3c-r1-release-coverage.md) reports for counts and gaps.
- [`box86-hardware.test.ts`](../../../apps/api/test/box86-hardware.test.ts) includes C3c fixture regressions adapted to descriptive output, exact registry tests independent of the fixture sample, and two runs per pinned source checkout compared to the bundled bytes.

No server, database, Agent, VM archive, package, execution, API, UI, catalog or deployment changes. [ADR 0071](../../decisions/0071-separate-technical-development-and-licensing.md) still separates technical work and licensing; no upstream translation units, binary artifacts, ROM contents or private CFGs are tracked. No MARS/MOON access. C3d was not started.

## Standalone module and JSON contract

```typescript
import { describe86BoxHardware } from './box86-hardware/inspect.js';
import type { HardwareDescription } from './box86-hardware/inspect.js';

const description: HardwareDescription = describe86BoxHardware(cfgText, '6.0');
const json = JSON.stringify(description);
```

The function takes only CFG **content** and an exact declared release; the CLI uses this same function. To reuse it in another Node.js 22+ application, copy the `box86-hardware` directory and its JSON profiles (or the compiled directory); omit the CLI if it is not needed. The runtime code uses only local modules, the bundled JSON and Node's standard SHA-256 API. Build-time source generation, tests, repository tooling and EmuCat services are not runtime dependencies. A frontend can consume the versioned JSON without running the module.

| JSON area                                                                                  | Read-only setup information                                                                                                                                                                                                                                                                                     |
| ------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `documentVersion`, `profile`, `level`                                                      | Contract version `1`, exact release/pin/digest or unsupported status, and interpretation level.                                                                                                                                                                                                                 |
| `declared`, `diagnostics`                                                                  | Safe source selectors and drive declarations, line references, parse/lookup evidence.                                                                                                                                                                                                                           |
| `hardware.system`, `processor`, `memory`, `machineSettings`                                | Configuration identity and board evidence, CPU/FPU and explicit clock, bytes and separate source RAM constraints, wait-state/PIT and software FPU/dynarec settings.                                                                                                                                             |
| `boardConfiguration`, `devices[].configuration`, `system.value.integrated[].configuration` | Source section and schema evidence; parameter key, label, kind, declared/defaulted/unresolved value, known default/choices/range and build conditions. Integrated item parameters are included when there is a matching CFG section. A recognized numeric choice remains visible even if not offered by the UI. |
| `devices`, `serial`, `parallel`, `drives`, `firmware`                                      | Selected devices, variants, device options, enable flags, drive bus/address/type, nominal size and selected drive options, and candidate firmware paths.                                                                                                                                                        |

This supports the main hardware panels as a **descriptive view**, not an exhaustive Qt Setup replica. Missing schemas, procedural and conditional options, host peripherals, GUI-only defaults, and newer or obscure CFG fields not modeled by the extraction remain gaps. Sensitive/free-form fields have redacted values; a schema label may be present without a decoded value. Missing information is not proof of a disabled option. No candidate ROM is asserted to exist or to have loaded.

CFG acquisition, freshness and storage never enter this interface. Registration, master/snapshot publication, clone and emulator changes, explicit retrieval/refresh, backfill, private original/derived persistence, and archived-versus-working configuration identity are deferred to C3d.

## Reproduce and use

From the repository root, use Node `22.22.3`, pnpm `12.10.1` and clean local Git worktrees at the [seven release pins](c3c-r1-release-coverage.md). `$sources` is their parent (worktree names `v4.2.1` through `v7.0-beta`).

```bash
for version in 4.2.1 5.0 5.1 5.2 5.3 6.0 7.0-beta; do
  file="apps/api/src/box86-hardware/profiles/$version.json"
  pnpm hardware:generate --version "$version" --source "$sources/v$version" --output "$file" --check
done
pnpm --filter @emucat/api exec tsx scripts/box86-hardware/coverage.ts
pnpm hardware:inspect --list
pnpm hardware:inspect --version 4.2.1 --config apps/api/test/fixtures/box86-hardware/ibmpc.cfg
pnpm hardware:inspect --version 5.2 --config apps/api/test/fixtures/box86-hardware/ps1-2121.cfg
pnpm hardware:inspect --version 6.0 --config apps/api/test/fixtures/box86-hardware/grouped-video.cfg
pnpm --silent hardware:inspect --version 7.0-beta --config apps/api/test/fixtures/box86-hardware/beta-media.cfg --format json
```

Expected excerpts: IBM PC 8088 at `4772728 Hz` and explicit `655360` bytes despite a 64 KiB board maximum; IBM PS/1 2121 with an i386SX at `16000000 Hz`, 2 MiB and onboard IDE/video; S3 Trio64 PCI with Number Nine and Phoenix variants and `4194304` bytes for the explicitly configured adapter, without a compatibility clamp; beta IDE channel 10/device 1 and an optical `86bd` in slot 12.

## Checks

```bash
pnpm build:contracts
BOX86_SOURCE_ROOT="$sources" pnpm --filter @emucat/api exec vitest run test/box86-hardware.test.ts
pnpm --filter @emucat/api check
pnpm --filter @emucat/api build
pnpm exec eslint apps/api/src/box86-hardware apps/api/scripts/box86-hardware apps/api/test/box86-hardware.test.ts
pnpm exec prettier --check 'apps/api/{scripts,src}/**/box86-hardware/**/*.ts' apps/api/test/box86-hardware.test.ts \
  'docs/native-emulation/c3/c3c-r1-*.md' docs/emucat-project-handbook.md
git diff --check
```

Publication separately requires both uncached `verify` targets on the exact Git export (see the [handbook gate](../../emucat-project-handbook.md#deployment-verification-before-publication)); the delivery receipt records their results. The R1 verification scope does not include new Windows executable runs, guest boots or database-backed integration.
