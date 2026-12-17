# B5g.1 + B5g.2 — Integrated validation

The application candidate contains two additive schema migrations, the independent Firmware Library and the private PCx86 configuration preview. The [rollout](mars-rollout.md) is a single owner-operated MARS update. The evidence below is from the Windows development host, its disposable MariaDB 10.11.14, and a disposable Chromium profile. It is not owner or live deployment acceptance.

The integrated API run finished with **99 passed and 3 unrelated opt-in cases skipped across eight files**. The private B3 and B5g bundle, exact ABI 3 profile, and paired-restore cases were enabled. The 15 preset metadata records reproduced byte-for-byte, and the previous browser bridge probe passed again.

| Lane                        | Evidence                                                                                                                                                                                                                                                                                                                                                                                                         |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Firmware formats and routes | BIN/ROM, numeric JSON/JSON5 and contiguous Intel HEX converge on RAW. Tests refuse overflows, sparse/overlapping/bad HEX, executable syntax, stale inspection or scan digests, anonymous reads and cross-origin access. Re-imports retain metadata, reconcile originals by SHA-256, and never link a new ROM to hardware implicitly.                                                                             |
| Historical B3 upgrade       | The original, SHA-pinned B3 catalog is populated before the schema upgrade. The new bundle matches all 104 original paths and SHA-256 values and all 101 historically verified flat digests; importing twice preserves existing B3 IDs and byte identities. The generated definitions do not use the historical ledger.                                                                                          |
| Generated construction      | The verified B5f.5 profile is used for static admission. The 15 checked recipes are derived from real pinned XML and their generated effective graphs match the reviewed components. Preview tests separate deterministic digest, firmware mapping association, both sides of SB2/parallel conflict, exact CHS, known display/BIOS routes and Experimental status. There is no v2 launch on the current v1 wire. |
| Guest continuity            | The [unchanged ABI 3 browser probe](proof-of-concept-report.md) was repeated with the same archive and new application validation code. Both cold boots and byte markers passed: `35 47` at byte 512, then `52 32` at byte 1024 after reading the prior marker. No production guest or new construction wire was tested.                                                                                         |
| Persistence and recovery    | The integrated case tests preset compare-and-swap, readback of an old immutable revision, private ROM reconstruction, and backup in a quiescent disposable schema with the separate firmware archive restored into a fresh schema and directory. This is not a rehearsal on MARS. Existing binding and migration tests cover the legacy path.                                                                    |

```powershell
corepack.cmd pnpm --filter '@emucat/contracts' build
corepack.cmd pnpm --filter '@emucat/contracts' check
corepack.cmd pnpm --filter '@emucat/api' check
corepack.cmd pnpm --filter '@emucat/web' check
corepack.cmd pnpm --filter '@emucat/api' exec vitest run `
  test\firmware-decoding.test.ts test\firmware-library.test.ts test\hardware-configuration.test.ts `
  test\pcx86-construction.test.ts test\pcx86-capability-profile.test.ts test\migrations.test.ts `
  test\browser-construction-import.test.ts test\browser-vm-creator.test.ts --maxWorkers=1
node --test deploy/test/deployment.test.mjs deploy/test/browser-runtime.test.mjs
```

Private test inputs and the disposable container name are environment variables (`EMUCAT_HARDWARE_TEST_PACKAGE`, `EMUCAT_FIRMWARE_TEST_BUNDLE`, `EMUCAT_ABI3_PRODUCTION_ARCHIVE`, `EMUCAT_FIRMWARE_TEST_RESTORE_CONTAINER`, and the ordinary test database variables). No secret or user-provided firmware is part of the repository or produced Docker context.

**Publication gate:** the exact candidate must be exported by a non-root Linux user with a temporary Git index and `umask 027`. Build both targets with the recorded full commit, using the [handbook gate](../../emucat-project-handbook.md#deployment-verification-before-publication). The final delivery records the immutable candidate and outcome of the uncached `verify` steps; the commit cannot contain its own final SHA. Do not treat successful fixture tests as a substitute.

The first candidate's API gate caught a change in the published v1 JSON Schema's `required` array order (`sourcePath` before `id`) after extracting the common component schema. The correction restores the original order; the v1 fixture, protocol and definition digests are unchanged. The refused candidate was never published.

```bash
for part in api web; do
  docker build --progress=plain --no-cache-filter verify \
    --file "$source/deploy/docker/$part.Dockerfile" --target verify "$source" || exit 1
done
```

No live MARS/MOON/VPS access, user VM mutation, guest qualification publication, runtime build or release, Windows Agent action, or merge to `main` was performed. A new V2 construction accepted by a future bridge is not claimed to have booted.
