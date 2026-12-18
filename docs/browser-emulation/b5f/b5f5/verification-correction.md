# B5f.5-R1 - Deployment verification correction

## Root cause and changes

MARS operation `5c778d8c-621c-42e5-92fb-a3829ea8d7b1` stopped in `api:verify`
for `9408e27a2f2f3bfa9c1f28fe8a02ef875383449f`. The owner reported that
backup, catalog imports, qualification publication and service replacement
had not started. The installed baseline remained
`a7975652bdc07bb5a180e2f0b30365a20e551a2c`; no rollback is required.

On the failed commit, `pnpm --filter @emucat/contracts check` reproduced
TS7053 at `packages/contracts/test/pcx86-abi3-wire.test.ts(24,56)`. The schema-derived
command union included `audio` and `mountOptical`, but the JSON fixture did not.
The test had asserted that the keys it happened to iterate were commands;
that did not check that every command had a fixture. Passing test execution
alone could not reveal the omitted keys.

- `deploy/test/fixtures/pcx86-abi3/fixtures.json`: added valid `audio` and `mountOptical` requests.
- `packages/contracts/test/pcx86-abi3-wire.test.ts`: require a fixture for every schema command
  other than the separately tested `initialize`. Validate fixture keys against the schema at runtime
  without a cast, preserve the existing wire checks, and reject out-of-range volume and invalid
  optical size. The command-map audit found no other exhaustive fixture to update; initialization
  advertises a base subset plus capability-dependent commands.
- `.github/copilot-instructions.md` and `docs/emucat-project-handbook.md`: require affected-package
  type checks, both real Docker verification targets on the exact candidate, and recorded results
  before publication to `develop` for deployment. No new tool or owner step is required.

## Developer verification

Node.js 22.22.3 and the repository-pinned pnpm 12.10.1 were used on Windows.
After `pnpm --filter @emucat/contracts build` refreshed the shared declarations:

| Command                                                                      | Result                 |
| ---------------------------------------------------------------------------- | ---------------------- |
| `pnpm --filter @emucat/contracts check`                                      | Passed                 |
| `pnpm --filter @emucat/contracts test`                                       | 477 passed in 23 files |
| `pnpm --filter @emucat/api check`                                            | Passed                 |
| `pnpm --filter @emucat/web check`                                            | Passed                 |
| `pnpm exec prettier --check packages/contracts/test/pcx86-abi3-wire.test.ts` | Passed                 |
| `pnpm exec eslint packages/contracts/test/pcx86-abi3-wire.test.ts`           | Passed                 |

The correction commit is `d893da6e6e27e8665ce4bf8f2fc74c290758c739`; the
release candidate is the follow-up commit that adds this report. Use the
full candidate SHA in the delivery handoff, not the correction commit above.
For each Docker build, the committed tree was exported by a non-root Linux
user with a temporary Git index and `umask 027`, matching `emucatctl`'s source
export. Both builds used the candidate's Dockerfiles and exported context,
without the commit/time build arguments that apply only to `runtime`.

```bash
docker build --progress=plain --no-cache-filter verify \
  --file "$source/deploy/docker/api.Dockerfile" --target verify "$source"
docker build --progress=plain --no-cache-filter verify \
  --file "$source/deploy/docker/web.Dockerfile" --target verify "$source"
```

`api:verify` passed both type checks, all 477 contract tests (23 files) and
all 256 tests (12 files) in the deployer's database-free API suite.
`web:verify` passed the web type check and all 768 web tests (40 files).
Both Docker verification stages ran through `touch /verified` and reported
`DONE`, not `CACHED`; only earlier layers were eligible for cache reuse.

No separate MariaDB, guest, Chromium E2E, Compose deployment, or live
deployment was performed for this test-only correction.

## Release inputs and owner retry

The offline runtime verifier accepted the existing `pcx86-emucat-abi3-b5f5`
archive with SHA-256
`178bcba9caaf38221edd1fda8dad76c5a87e1765229d37a4a3d9e13edf76f97f`.
The original `b5f5-private-deployment.json` has SHA-256
`0a1d13b93073e2679c97f3e27af11b6691ab0c87964dfb1e359d32a7b66af5b9`.
The deployer's `catalog-bundle` verifier accepted it against the unchanged
release descriptor and ABI 3 pin, staging all three inputs locally without
applying them. The 44 qualification scopes (16 Experimental, 28 Validated),
both runtime pins, protocol, database schema, Windows Agent, deployment
tooling and infrastructure are unchanged. No PCjs release or requalification
was needed.

Use the [MARS handoff](mars-handoff.md#one-update-and-one-approval) with the
full SHA from the R1 delivery message and the existing owner copy at
`$HOME/b5f5-private-deployment.json`. Start a new `emucatctl update`, not
`--resume` of the failed operation. No new transfer or tooling installation
is needed. Post-deployment verification and recovery remain as described in
the handoff.
