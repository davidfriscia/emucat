# B5f.5 — Integrated checkpoint validation

This is a non-activating application increment. Two different construction
components were projected and manually probed against the native source, but
neither was enabled in an EmuCat runtime. It is not a completion or release
qualification for B5f.5.

## Baseline and capability matrix

Both repositories were fetched before work. EmuCat `develop` matched
`origin/develop` at `a7975652bdc07bb5a180e2f0b30365a20e551a2c`. PCjs `master`
matched `origin/master` at `543da2f04cdbb48fbf718045b20ada4f22128557`.
The published `pcx86-emucat-abi3-b5f4` tag resolved instead to
`66bf9c592e9384d2c14482b197c2a63bd6c1d482`, a descendant of that `master`,
not an ancestor of the fork's unrelated `origin/develop` tip. The local
archive matched the tracked SHA-256
`dccc9c4951f77e75f5b9985a1cf634d6a008216431f3b243a01e1e73e51a7ab4`.
No PCjs branch, tag, artifact, or shared pin was changed.

| Capability | Offline construction | Native PCjs evidence | EmuCat ABI 3 / Workbench |
| --- | --- | --- | --- |
| `audio.soundblaster.sb2` | Closed SB2 resource tuple, IRQ collision check | Measured PCM DMA and OPL output in a browser source probe | Existing profile refuses it. No device activation, audio preferences, or new qualification. |
| `optical.atapi.secondary-pio` | Independent secondary controller and empty CD-ROM drive | Original PC-DOS 3.30 listed the CD directory; source probe measured bounded partial reads, replacement and eject | Existing profile refuses it. No Drive Bay selection, media bridge, or new qualification. |
| ISO 9660 data | Not part of hardware identity | Short packet/range probes, separate from ISO filesystem validation | Content census, small upload, and read-only Motif Media Browser metadata. Not mountable or eligible for writable copies. |
| Existing devices | Existing definition bytes and digests unchanged | Existing artifact unchanged | No ABI 2, ABI 3 wire, migration, Windows Agent, archive, guest persistence, or existing binding changes. |

## Validation

Commands below use the repository's Windows Node 22.22.3 and pnpm 12.10.1.
The SQL tests use isolated disposable schemas, not the application database.

| Lane | Command and result |
| --- | --- |
| Contracts | `pnpm --filter @emucat/contracts build`; `pnpm --filter @emucat/contracts exec vitest run test/pcx86-abi3-wire.test.ts test/pcx86-construction.test.ts test/browser-construction-launch.test.ts --maxWorkers=1`: 18 passed, including the regenerated structural schema and existing canonical vectors. |
| API and files | `pnpm --filter @emucat/api exec vitest run test/software-filesystem.test.ts test/pcx86-construction.test.ts test/pcx86-capability-profile.test.ts test/browser-software-library.test.ts --maxWorkers=1 --testTimeout=30000`: 50 passed. Includes content validation without an `.iso` suffix, format spoofing, HTTP auth and floppy-mount refusal, verify/rescan, orphan retention, and API upload to the same set. |
| Creator/persistence | `pnpm --filter @emucat/api exec vitest run test/browser-vm-creator.test.ts test/browser-persistence.test.ts test/browser-construction-import.test.ts test/qualification-package.test.ts --maxWorkers=1 --testTimeout=30000`: 11 passed, five opt-in cases skipped. |
| Workbench and Web tests | `pnpm --filter @emucat/web exec vitest run test/browser-software-library.test.tsx test/browser-catalog.test.tsx test/workbench-keyboard.test.tsx test/workbench-media-session.test.tsx test/workbench-focus.test.tsx --maxWorkers=1 --testTimeout=30000`: 53 passed. With the final optical presentation, `pnpm --filter @emucat/web exec vitest run test/workbench-media-browser.test.tsx test/browser-software-library.test.tsx --maxWorkers=1 --testTimeout=30000`: 20 passed. |
| Chromium | `pnpm --filter @emucat/web test:browser e2e/workbench-media-browser.browser.test.ts --maxWorkers=1`: six passed, including optical icon, size, read-only rendering, filtering and mount refusal in the real renderer with synthetic catalog data. |
| Existing guest | `pnpm --filter @emucat/api test:e2e e2e/browser-construction.e2e.test.ts -t 'real DOS' --maxWorkers=1`, IBM AT with the existing B5f.4 artifact and `EMUCAT_B5B_HYBRID_HDD_E2E=1`: one passed, one unrelated case skipped. The guest installed and cold-booted, then read the marker in a fresh browser profile using Server persistence. MariaDB 10.11.14 ran in a separate disposable container. |
| Existing guest CMOS | `pnpm --filter @emucat/api test:e2e e2e/browser-construction.e2e.test.ts -t 'persists guest CMOS' --maxWorkers=1`, exact B5f.4 artifact and the private IBM Diagnostics 2.00 fixture: one passed, one unrelated case skipped. The existing Workbench exercised NVRAM Local, Server and Both. |
| Compose | `bash deploy/test/compose-smoke.sh`: 64 passed, zero failed on the final application sources (build, readiness, schema retry, isolation, storage, and container replacement). This was a disposable smoke test, not a populated MARS cutover. |
| Types and lint | `pnpm --filter @emucat/api check`, `pnpm --filter @emucat/web check`, and focused ESLint/Prettier on changed sources. |

A separate filesystem probe hashed and classified a **681,574,400-byte** synthetic
image in 2.507 s on this workstation. The sampled Node RSS increase was about
8.2 MiB. It was a temporary full-size scan input with synthetic descriptors,
not an installed disc or a guest-performance benchmark. The native range
probe is detailed in the [optical report](optical-report.md).

The session's `workbench\optical-data-cd.png` is a live Chromium capture of
the Workbench Inspector with synthetic catalog data; SHA-256
`cb29cca40fcaf09f62faaa2fa49fda320ad16bd056dea1a4a611d83cfa455847`.
`b5f5-device-probe.cjs` holds the local playback and packet probe. The public
PCjs DOS/Windows screenshots are separate from EmuCat and not tracked.

The new-device Workbench path, Windows 95 PCM/OPL drivers, authenticated CD
block delivery, large browser upload, and new-device cold-boot saves were
not validated. No new firmware packages or reviews were generated; no
historical qualification was promoted. The MARS cutover against a populated
catalog was not rehearsed for these devices. See the [release gate](mars-handoff.md).

For the combined runtime, keep Sound Blaster gain separate from the guest
DSP/mixer and preserve the PC Speaker path. Test explicit activation in the
production cross-origin iframe. Pause, reset and stop must also silence queued
Web Audio buffers; disposal must retire the context and gesture listeners.
Do not silently substitute the page's larger HDD for XML type 5.
