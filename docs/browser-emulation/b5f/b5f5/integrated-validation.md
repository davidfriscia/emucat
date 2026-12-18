# B5f.5 — Integrated release validation

The first checkpoints projected both construction components without changing
the runtime. The combined release exercises both devices through the isolated
ABI 3 runtime and EmuCat. The app pin and verified private release descriptor
are advanced together; MARS has not been updated by this work.

## Baseline and capability matrix

Both repositories were fetched before work. EmuCat `develop` matched
`origin/develop` at `a7975652bdc07bb5a180e2f0b30365a20e551a2c`. PCjs `master`
matched `origin/master` at `543da2f04cdbb48fbf718045b20ada4f22128557`.
The published `pcx86-emucat-abi3-b5f4` tag resolved instead to
`66bf9c592e9384d2c14482b197c2a63bd6c1d482`, a descendant of that `master`,
not an ancestor of the fork's unrelated `origin/develop` tip. The local
archive matched the tracked SHA-256
`dccc9c4951f77e75f5b9985a1cf634d6a008216431f3b243a01e1e73e51a7ab4`.
The local fork was fast-forwarded to that tag and the candidate was built
from its descendant `39729bd4e0ee2070147e4c0e76feb2de1f5f862c`.
Two independent Windows builds produced the same 704,000-byte archive,
SHA-256 `178bcba9caaf38221edd1fda8dad76c5a87e1765229d37a4a3d9e13edf76f97f`,
with capability profile `02a9dc1b9193bc3f2d806870393c3d457f4eedf5f56683630ca42409a071b4c5`.
GitHub marked the [single prerelease](https://github.com/davidfriscia/pcjs/releases/tag/pcx86-emucat-abi3-b5f5)
immutable. `gh release verify pcx86-emucat-abi3-b5f5 -R davidfriscia/pcjs`
verified the attestation, commit, archive and separate checksum asset.
`node deploy/bin/browser-runtime.mjs acquire deploy/browser-construction-runtime-pin.json CACHE`
and the matching `verify` invocation acquired the public artifact and verified
the resulting cache offline.

| Capability                    | Offline construction                                    | Native PCjs evidence                                                                                                                        | EmuCat ABI 3 / Workbench                                                                                                                                                       |
| ----------------------------- | ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `audio.soundblaster.sb2`      | Closed SB2 resource tuple, IRQ collision check          | Measured DMA PCM and OPL output in the source probe; compiled OPL signal and lifecycle                                                      | Real PC-DOS measured independent digital and OPL output; Motif controls are app preferences. Windows 95 remains unverified.                                                    |
| `optical.atapi.secondary-pio` | Independent secondary controller and empty CD-ROM drive | Original PC-DOS 3.30 listed the CD directory; compiled runtime read through a dedicated private port and ejected without exporting the disc | Drive Bay and Media Browser use separate optical state. The disposable DOS guest used VIDE-CDD and MSCDEX, read near/far markers, and copied a marker to its Server-saved HDD. |
| ISO 9660 data                 | Not part of hardware identity                           | Not mounted as writable or exported                                                                                                         | Bounded content census, chunked upload and authenticated sector ranges. No optical working copy or external runtime-origin media.                                              |
| Existing devices              | Existing definitions and binding digests unchanged      | Existing ABI 2 and B5f.4 artifacts unchanged                                                                                                | ABI 3 commands are conditional and additive. No database migration, Windows Agent, archive, or HDD/floppy persistence envelope changes.                                        |

## Validation

Commands below use the repository's Windows Node 22.22.3 and pnpm 12.10.1.
The SQL tests use isolated disposable schemas, not the application database.

| Lane                    | Command and result                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Contracts               | `pnpm --filter @emucat/contracts build`; `pnpm --filter @emucat/contracts exec vitest run test/pcx86-abi3-wire.test.ts test/pcx86-construction.test.ts test/browser-construction-launch.test.ts --maxWorkers=1`: 18 passed, including the regenerated structural schema and existing canonical vectors.                                                                                                                                                                           |
| API and files           | `pnpm --filter @emucat/api exec vitest run test/software-filesystem.test.ts test/pcx86-construction.test.ts test/pcx86-capability-profile.test.ts test/browser-software-library.test.ts --maxWorkers=1 --testTimeout=30000`: 50 passed. Includes content validation without an `.iso` suffix, format spoofing, HTTP auth and floppy-mount refusal, verify/rescan, orphan retention, and API upload to the same set.                                                               |
| Creator/persistence     | `pnpm --filter @emucat/api exec vitest run test/browser-vm-creator.test.ts test/browser-persistence.test.ts test/browser-construction-import.test.ts test/qualification-package.test.ts --maxWorkers=1 --testTimeout=30000`: 11 passed, five opt-in cases skipped.                                                                                                                                                                                                                |
| Workbench and Web tests | `pnpm --filter @emucat/web exec vitest run test/browser-software-library.test.tsx test/browser-catalog.test.tsx test/workbench-keyboard.test.tsx test/workbench-media-session.test.tsx test/workbench-focus.test.tsx --maxWorkers=1 --testTimeout=30000`: 53 passed. With the final optical presentation, `pnpm --filter @emucat/web exec vitest run test/workbench-media-browser.test.tsx test/browser-software-library.test.tsx --maxWorkers=1 --testTimeout=30000`: 20 passed. |
| Chromium                | `pnpm --filter @emucat/web test:browser e2e/workbench-media-browser.browser.test.ts --maxWorkers=1`: seven passed, including optical compatibility, insertion/ejection UI, read-only presentation, and application-local Audio preferences.                                                                                                                                                                                                                                       |
| Existing guest          | `pnpm --filter @emucat/api test:e2e e2e/browser-construction.e2e.test.ts -t 'real DOS' --maxWorkers=1`, IBM AT with the existing B5f.4 artifact and `EMUCAT_B5B_HYBRID_HDD_E2E=1`: one passed, one unrelated case skipped. The guest installed and cold-booted, then read the marker in a fresh browser profile using Server persistence. MariaDB 10.11.14 ran in a separate disposable container.                                                                                |
| Existing guest CMOS     | `pnpm --filter @emucat/api test:e2e e2e/browser-construction.e2e.test.ts -t 'persists guest CMOS' --maxWorkers=1`, exact B5f.4 artifact and the private IBM Diagnostics 2.00 fixture: one passed, one unrelated case skipped. The existing Workbench exercised NVRAM Local, Server and Both.                                                                                                                                                                                      |
| Compose                 | `bash deploy/test/compose-smoke.sh`: 64 passed on the integrated application (build, readiness, schema retry, isolation, storage, and container replacement).                                                                                                                                                                                                                                                                                                                     |
| Owner tooling           | `node --test deploy/test/deployment.test.mjs deploy/test/browser-runtime.test.mjs` and `bash -n deploy/bin/deployment.sh`: bundle identity, preflight, rollback and import-failure ordering checks. The exact deployed pin and extracted private bundle verified locally.                                                                                                                                                                                                         |
| Types and lint          | `pnpm --filter @emucat/api check`, `pnpm --filter @emucat/web check`, and focused ESLint/Prettier on changed sources.                                                                                                                                                                                                                                                                                                                                                             |

A separate filesystem probe hashed and classified a **681,574,400-byte** synthetic
image in 2.507 s on this workstation. The sampled Node RSS increase was about
8.2 MiB. It was a temporary full-size scan input with synthetic descriptors,
not an installed disc or a guest-performance benchmark. The native range
probe is detailed in the [optical report](optical-report.md).

The guest test used a real ISO 9660 image with independently generated markers at
LBAs 31 and 332,832. A separate private API upload of that **681,949,184-byte**
image used 82 bounded chunks in 6.932 seconds with about 65.7 MiB sampled RSS
growth. Its installed SHA-256 matched
`afbcec661fe7407c3bfecdfa804185ac318e1d570df134b4fa6fbfcbb909ce45`.
These are local measurements, not public edge throughput guarantees.

The exact candidate passed the fork's construction, protocol, NVRAM and
isolated-browser suites, excluding only unconfigured optional fixtures. The API
end-to-end test against a verified candidate accepted aligned HTTP 206 reads
for an exact approved binding and rejected bad ranges, stale identities and
cross-origin or anonymous requests. A separate test verified both real DOS
guests, and the retained firmware observers produced eight passing L2 and eight
passing BIOS bootstrap records on the candidate. All **26 retained L3 Workbench
scopes** also passed individually, including the exact HDD geometries and
ANSI101/ISO102 scopes. The independent evidence was normalized into 44 exact
scopes: 16 Experimental and 28 Validated. No earlier review was transferred.

The session's `workbench\optical-data-cd.png` is a live Chromium capture of
the Workbench Inspector with synthetic catalog data; SHA-256
`cb29cca40fcaf09f62faaa2fa49fda320ad16bd056dea1a4a611d83cfa455847`.
`b5f5-device-probe.cjs` holds the local playback and packet probe. The public
PCjs DOS/Windows screenshots are separate from EmuCat and not tracked.

The private catalog packages were generated at the new runtime source because
the B5f.3-R1 source already has a distinct import receipt. In disposable MariaDB,
the B3/B5f population and exact B5f.4 evidence recreated the expected 42-scope
baseline. Both new imports passed with idempotent retry; dry-run and publication
verified all 44 scopes and left all prior reviews intact. Bash tests check that
the update cannot publish after a refused import. No live MARS host maintenance
was run. See the [owner procedure](mars-handoff.md) for the single verified bundle.

The Windows 95 installation/driver path and larger COMPAQ Type-4 HDD were not
validated. CD audio, mixed-mode, BIN/CUE mounting, and persistent optical
insertion across a closed Workbench remain outside the delivered subset.

For the combined runtime, keep Sound Blaster gain separate from the guest
DSP/mixer and preserve the PC Speaker path. Test explicit activation in the
production cross-origin iframe. Pause, reset and stop must also silence queued
Web Audio buffers; disposal must retire the context and gesture listeners.
Do not silently substitute the page's larger HDD for XML type 5.
