# B5g.4 Production Differential Assessment

**Disposition: owner acceptance required; no live deployment authorized.** The owner census is complete, the MOON-specific cumulative package has been assembled, and a disposable MariaDB 10.11.14 managed-update rehearsal is in progress. The production data and configuration decisions below are based on the private owner census, not historical report values. No live host was contacted or changed by this assessment.

## Release identities

| Ref / host                                    | Verified SHA or state                                             | Evidence                                    |
| --------------------------------------------- | ----------------------------------------------------------------- | ------------------------------------------- |
| `origin/main` at initial comparison           | `48b5590cadd23375e7c94631b277669144c8b98e`                        | Fetched remote ref                          |
| `origin/develop` before consolidation changes | `d48fa952093aedef44cec7a1c3bf9ffe8da1deb4`                        | Fetched remote ref                          |
| Initial merge base                            | `48b5590cadd23375e7c94631b277669144c8b98e`                        | `git merge-base origin/main origin/develop` |
| MOON installed and running                    | `b8961a58b64de734e4868b9a0b0b90353682af09`                        | Owner census; API healthy                   |
| MOON schema / database                        | `0032_browser_server_media` / `10.11.14-MariaDB-0ubuntu0.24.04.1` | Owner census; 32 finished migration rows    |

At the initial comparison, `git rev-list --left-right --count origin/main...origin/develop` returned `0 60`; main was an ancestor of develop. The installed MOON release is older than its remote main branch and must be treated as the bundle baseline; it is not the remote main SHA. The approved target should be the exact final candidate commit, not a branch name resolved later. Record that SHA from the published `develop` tip after all code, tests, and documentation are committed.

## Production and catalog baseline

The census confirms the installed and running MOON release is healthy, with no update in progress. The database has 61 tables and uses 12,845,056 bytes; all 32 applied migration checksums match the exact installed commit. It has one administrator, one agent, one repository, five 86Box VMs, six VirtualBox VMs, five 86Box and seven VirtualBox master archives (26,920,133,348 archive bytes), and 91 private screenshots (12,981,822 original bytes). It has no registered QEMU VM, browser VM identity/binding, Server Browser Media, NVRAM, firmware-library tables, firmware-inbox directory, or Software Library filesystem directory. Existing native archive, screenshot, media and note data remain MOON-only.

MOON's existing hardware catalog contains 81 profiles, 84 revisions, 133 memberships, 130 hardware tuples and 72 disk templates. Its construction catalog contains 88 definitions, one import receipt, 85 memberships, 225 firmware-use references and 20 historical qualification reviews. The old reviews are scoped to ABI 3 archive `f31da9d0b3590088cca104ab41b07178b9064c8f8ab4cf71ea56944ba301e7ad`; ABI 2 archive `39b1be28e305199178adb2235ac1fb57685e37687153ebddc53d31ffc895c535` is also present. The ABI 3 B5g.4-R2 artifact is not present in the runtime cache or doubu1 allowlist.

The old DB-backed Software Library has **0 records, 0 assets and 0 bytes**. Its three legacy tables exist at schema 0032. Migration `0034` will reset these empty legacy tables; although no contents were found to preserve, the explicit MOON reset acknowledgment remains an owner decision. This is separate from personal floppy media, persistent VM disks, screenshots, notes, firmware library content and the new filesystem Software Library.

## Catalog, runtime and infrastructure delta

The one MOON-targeted package is `cumulative-bundle-moon-final.json`, 18,246,998 bytes, SHA-256 `4727b3d3887356ae2c2836c9f8c74672b466b58b1ff4e3e9a24c0ca702043a11`. It binds environment `production`, hostname `moon`, installed baseline `b8961a58b64de734e4868b9a0b0b90353682af09`, and schema `0032_browser_server_media`. It contains the exact B5g.4-R2 qualification payload, three missing hardware packages, three construction packages, and a target-bound Firmware Library package with 19 entries. The standalone firmware payload is 3,479,447 bytes, SHA-256 `e8400d2b38e7dc75af6d05d031e0e252890aacae005af68e2d481039d67abfd9`. All private package bytes remain outside Git.

MOON already has browser emulation and Server persistence enabled, with separate application, ABI 2 and ABI 3 origins. Add only `FIRMWARE_LIBRARY_ENABLED=true`, `HARDWARE_CONFIGURATION_ENABLED=true` and `GENERATED_BROWSER_EXECUTION_ENABLED=true`; do not copy MARS `app.env`. `emucatctl install` from the exact candidate must provision the currently missing `/opt/emucat/software-library` marker directory and `/opt/emucat/firmware-inbox`, without changing existing data bindings.

doubu1 routes ABI 2 to MOON port 8094 and ABI 3 to port 8093. The app route has the maintenance marker `/run/emucat-moon-maintenance`, an 80 MiB request limit, buffering disabled, and 10/120/120-second connect/read/send timeouts. Its ABI 3 digest allowlist currently includes only the old `f31...` archive; add the B5g.4-R2 digest `c0786cc3333b10fbb2d10d599cd952272dafcf67c5f786386fa01310d830048c` while retaining the old ABI 3 and ABI 2 routes. The census did not include the source configuration filename, so the owner must identify it from the `nginx -T` source comments rather than guess. The inherited HTTP TLS directive still permits TLS 1.0 and 1.1; this is reported, not silently changed as part of this release.

## Compatibility, data protection and release gates

The exact forward schema path is `0033`–`0040`; every migration and SHA-256 is listed in [infrastructure changes](03-production-infrastructure-changes.md). The populated disposable rehearsal uses synthetic records only, beginning at the verified schema 0032. It must prove all migration checksums, target imports, 44 final runtime reviews, the matched SQL/Browser Media/application-storage checkpoint, restore, and rollback before its result is reported as passed. MariaDB 11.8.6 results from MARS are not a substitute.

Preserve all existing user, agent, repository, native VM, screenshot, note and archive records. Do not copy MARS data or database content. No Windows Agent update, protocol change, native emulator command/path change, runtime-origin merge, or B5g.5 work is required. Keep ABI 2 and the old ABI 3 artifact available through the recovery window.

The exact package hashes, test commands, rehearsal outcome and remaining owner acceptance gates are recorded in [cumulative upgrade validation](04-cumulative-upgrade-validation.md). The release remains blocked from owner promotion until the final candidate is published to `develop`, all release gates pass on that exact commit, the owner verifies that SHA on MARS, and the owner acknowledges the empty legacy library reset and deployment window. `main`, MOON, MARS and doubu1 remain unchanged.

## Applicable decisions

Follow [ADR 0070](../../decisions/0070-browser-runtime-release-delivery.md) for immutable independent runtime delivery; [ADR 0071](../../decisions/0071-separate-technical-development-and-licensing.md) for strict separation of technical qualification from any third-party material conditions; [ADR 0074](../../decisions/0074-approved-operator-deployments.md) for exact-commit managed updates and recovery; [ADR 0075](../../decisions/0075-filesystem-software-library.md) for the filesystem Software Library; [ADR 0076](../../decisions/0076-generated-browser-hardware-and-firmware-library.md) for firmware/hardware boundaries; [ADR 0077](../../decisions/0077-generated-browser-hardware-revisions.md) for immutable generated-hardware revisions; and [ADR 0078](../../decisions/0078-target-bound-cumulative-deployment-bundles.md) for the target-bound private bundle format. No qualification is a licensing grant, and no technical runtime package may include proprietary firmware/media.
