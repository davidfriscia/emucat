# B5g.1 + B5g.2 — Integrated validation

## B5g.3 integrated candidate

The candidate uses one Windows production ABI 3 artifact for v1 and v2. PCjs source
`aa1d3937e0197daecf7ae1014b1885c429940f92` built twice with identical 718,848-byte results
(`69b94887dbd84ab2062f5ff8120da265116347d4863f77e1c2d5f1c11b105ebe`). The profile and ABI 2 pin
are unchanged. Both the application's pin verifier and the fork's verifier accepted the archive.

| Lane                           | Executed evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Populated upgrade              | Disposable MariaDB 10.11.14 reproduced the B5f.5-R1 catalog with its 44 old reviews before applying 0035–0037. Two imports of the 118-entry bundle preserved the 104 original source records, 101 existing immutable blobs, historical reviews and the exact existing v1 launch manifest. This is **not** fresh qualification for the candidate archive.                                                                                                                                                                                                                                                                                                       |
| Generated binding              | Automatic regeneration with session-bound stale request refusal, private raw firmware endpoint, tamper rejection, signed-in owner restrictions, exact primary CHS and Experimental status checked with the real v2 production-shaped candidate.                                                                                                                                                                                                                                                                                                                                                                                                                |
| Real generated guests          | Chromium booted the from-scratch IBM AT with a privately imported RAW system BIOS, read a real DOS HDD marker after Local, Server, and Both saves and cold boots, and restored a matched database/media checkpoint. A separate generated ATAPI VM read both markers from a synthetic ISO through HTTP ranges and retained a copy on the cold-booted HDD. The generated DeskPro with SB2 reached the DOS floppy prompt, after an explicit SB2/parallel conflict was refused and resolved.                                                                                                                                                                       |
| D12                            | 59 focused web tests passed. Real Chromium against the authenticated application checked both pages in light and dark at 390–1440 px, keyboard entry into the editor and no page-level horizontal overflow after rendering data. Prototype B5g.4 scenarios were not tested or implemented.                                                                                                                                                                                                                                                                                                                                                                     |
| Legacy and ABI compatibility   | Published v1 schema fixture and exhaustive ABI 3 commands checked against the exact fork commit, including app-only R1 audio and optical vectors and mixed-version refusal. The unchanged ABI 2 Workbench Chromium continuity test passed.                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Exact historical qualification | 44 different retained memberships passed on this **same** new archive: 8 firmware observations, 8 BIOS bootstraps and 28 real L3 guest scopes. The independent evidence verifier checked their exact source, definition, firmware and runtime records. The populated dry run has zero conflicts, 16 Experimental and 28 Validated. The fresh package SHA-256 is `d16e7e82846f5363d6b675a81b30b0357de37392336b05233708b5a1c41798fa`; the independently derived revision impact is `edbd550661a3bf66d50e16b4b67e58e44c5e805c8350f18e63cf2ff6f4eeb1e3`. The revision impact is unchanged because revision memberships are unchanged; no old review was relabeled. |

The large synthetic optical challenge was re-mastered from the retained marker sources using the
same ISO 9660 recipe and zero-filled 650 MiB padding. On the candidate it had the same
681,949,184-byte length and the same marker extents at LBAs 31 and 332832. The historical ISO SHA-256
was `afbcec661fe7407c3bfecdfa804185ac318e1d570df134b4fa6fbfcbb909ce45`; the re-master's SHA-256 is
`0e7a933c90e3e136aab72c0b7aad1c34b1a6c9ba217649ff14186713a52858bf`. It was not byte-identical:
the near/far range and copied-marker behavior was measured again on the current artifact. The
generated Workbench smoke used a smaller synthetic two-marker ISO for its separate range test.

The exact fork test selection (`node --test tools/emucat-runtime/abi3/*.test.mjs` plus the two
construction suites) reported 158 passed and three opt-in cases skipped. Application tests
included 63 passing generated-binding and migration cases, 59 focused Web cases, and the actual
generated guest and D12 visual Chromium lanes. The existing public ABI 2 fixture exercised
running-display continuity and Virtual Keyboard with its own archived runtime. Fresh evidence
and experiment inputs remain outside Git.

```powershell
node scripts/check-pcx86-abi3-contracts.mjs C:\Users\david\src\pcjs aa1d3937e0197daecf7ae1014b1885c429940f92
corepack.cmd pnpm --filter '@emucat/api' exec vitest run test\generated-machine.test.ts test\migrations.test.ts --maxWorkers=1 --testTimeout=60000
corepack.cmd pnpm --filter '@emucat/api' test:e2e e2e\generated-machine.e2e.test.ts --maxWorkers=1
corepack.cmd pnpm --filter '@emucat/api' test:e2e e2e\browser-workbench.e2e.test.ts -t 'keeps the pinned ABI 2 guest alive' --maxWorkers=1
node --test deploy/test/deployment.test.mjs deploy/test/browser-runtime.test.mjs
```

For the generated guest or standalone visual case, provide the exact `EMUCAT_B5G3_RUNTIME_ARCHIVE`
and `EMUCAT_B5G3_RUNTIME_PIN`, the B5g.1 firmware bundle, built production frontend, disposable
database, loopback TLS and private PC-DOS fixtures. Use `EMUCAT_B5G3_CHECK=visual` or `guest` to
record those lanes separately. Exact runner inputs, case logs and the normalized private qualification
review are retained in the session's `files\b5g3-requalification` workspace. Before publication,
both Docker verify stages must execute uncached on the exact application release SHA, using the
committed non-root Linux source export procedure below. The release handoff records that SHA and
the results.

Use the [execution report](b5g3a-completion-report.md), [D12 traceability](d12-traceability.md) and
[integrated rollout](mars-b5g3-rollout.md) for the applicable implementation and scope. No owner
acceptance, MARS/MOON/VPS access or data mutation on those hosts is part of these results.

## Historical B5g.1 + B5g.2 candidate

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
