# C3b — Profile generation guide

For the current profiles (generator revision 2, rules revision 3), use the
[C3c-R1 pins and digests](c3c-r1-release-coverage.md) and [generation commands](c3c-r1-implementation-report.md#reproduce-and-use).
The two-profile instructions and digests below describe historical C3c inputs and outputs.

Use the repository-pinned Node.js (`.node-version`, `22.22.3`) and pnpm (`packageManager`, `12.10.1`), plus Git. The generator is a TypeScript developer tool in the existing API workspace. Once the dependencies and local 86Box checkouts are available, generation is offline. No C compiler, ROM repository, emulator binary or network service is used.

| Version | Upstream tag and commit                              | Canonical file under `apps/api/src/box86-hardware/profiles/` | SHA-256                                                            |
| ------- | ---------------------------------------------------- | ------------------------------------------------------------ | ------------------------------------------------------------------ |
| 4.2.1   | `v4.2.1`, `f6948478adddc31b768e9a1117402e7b56623166` | `4.2.1.json`                                                 | `5cb7c836e2fe8bc6faff93ff9edec44b75770c3a6a608277fb003a325f3e0d43` |
| 5.3     | `v5.3`, `69a7db1af627fd4b36ee08579429bfd08fdb8c1e`   | `5.3.json`                                                   | `18f4db152f3f7132da6dfe0a194b21e01c3e89b429c708754424370af32192ac` |

These are the current rule revision 2 digests from [C3c](c3c-native-qualification-report.md); the
generator revision, format and source pins are unchanged from C3b.

From the EmuCat root with Bash (Git Bash on Windows), use a directory outside the EmuCat worktree:

```bash
pnpm install --frozen-lockfile
scratch="$(mktemp -d)"
git clone --filter=blob:none --no-checkout https://github.com/86Box/86Box.git "$scratch/upstream"
git -C "$scratch/upstream" worktree add --detach "$scratch/v4.2.1" v4.2.1
git -C "$scratch/upstream" worktree add --detach "$scratch/v5.3" v5.3
git -C "$scratch/v4.2.1" rev-parse HEAD
git -C "$scratch/v5.3" rev-parse HEAD
for version in 4.2.1 5.3; do
  profile="apps/api/src/box86-hardware/profiles/$version.json"
  pnpm hardware:generate --version "$version" --source "$scratch/v$version" --output "$profile"
  pnpm hardware:generate --version "$version" --source "$scratch/v$version" --output "$profile" --check
  sha256sum "$profile"
done
BOX86_SOURCE_ROOT="$scratch" pnpm --filter @emucat/api exec vitest run test/box86-hardware.test.ts
```

`--source` is the root of a clean local Git checkout/worktree pinned to the exact source SHA. Generation rejects dirty tracked source or mismatched HEAD. It scans tracked paths in Git order, normalizes CRLF, masks comments and preprocess directives while preserving lines and conditions, walks nested initializer delimiters, and joins registries to local or externally visible descriptors. It parses supported literal/flag expressions and selected schema options; it does not implement a C frontend or evaluate preprocessor/initializer callbacks. `--check` compares bytes without writing. Running the interpreter later needs only the CFG and the local generated profiles, not these checkouts or Git.

For a future release, resolve the release and exact source commit independently of package names; add an explicit pin and map only verified source layout changes; inspect newly guarded or unresolved rows and independently check changed defaults and aliases against the reader/writer. Compare release IDs, order-sensitive selections, schema defaults and source ranges, increase the appropriate revisions, generate each profile twice, and re-run existing fixtures plus cases for the new semantics. Do not copy upstream sources into EmuCat or broaden a verified runtime claim merely because a new source profile generates. Follow [ADR 0071](../../decisions/0071-separate-technical-development-and-licensing.md) for obligations on any distributed artifacts, separately from technical coverage.
