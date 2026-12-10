# B5.5 runtime publication and deployment readiness

**PCx86 ABI 3 is published, immutable and independently retrievable.** The EmuCat
release is ready for the separately authorized, owner-operated MARS rollout in the
[production handoff](production-handoff.md). MARS has not been deployed, its
operational database has not been changed, and no qualification was published there.

| Identity                        | Verified value                                                                                                                                                                                  |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Public release                  | [pcx86-emucat-abi3-b41](https://github.com/davidfriscia/pcjs/releases/tag/pcx86-emucat-abi3-b41)                                                                                                |
| GitHub release ID / publication | `476560857` / `2026-12-10T11:23:04Z`                                                                                                                                                            |
| GitHub immutable state          | Repository `enabled: true`; published release `isImmutable: true`, `isDraft: false`                                                                                                             |
| Source                          | PCjs tag and `master` matched `2aecac98c856c9de56567b8a1e8ffee1f9bcf906`; no source edits                                                                                                       |
| Public artifact                 | [pcx86-emucat-abi3-b41.tar](https://github.com/davidfriscia/pcjs/releases/download/pcx86-emucat-abi3-b41/pcx86-emucat-abi3-b41.tar), 680,960 bytes                                              |
| Archive SHA-256                 | `f31da9d0b3590088cca104ab41b07178b9064c8f8ab4cf71ea56944ba301e7ad`                                                                                                                              |
| Manifest SHA-256                | `1c4a592525ea6f4fd3846a72f95791072ac6f554fadf760b7abac1825f4ececb`                                                                                                                              |
| Capability profile              | `pcx86-2.30-construction-abi3` v1; SHA-256 `d93512f30266fdce4af71865965d63ad5b8f09251d9d79be9e8e26915575bbed`                                                                                   |
| Final ABI 3 pin                 | [`deploy/browser-construction-runtime-pin.json`](../../../../deploy/browser-construction-runtime-pin.json); raw file SHA-256 `8e3ce79fb68fe294b2881efa805b18ab516a5160d29956236a19ecb640523b93` |

The accepted EmuCat baseline was `bb335336f7886b6c1afd58aff010fdae441d1f25`. The pin and
managed selection implementation is commit `0328cab6cd360277f3ca2b8fc5cef6aab51daa4e`.
The **deployment commit** is the final verified and pushed `develop` SHA supplied in the
owner handoff (the documentation commit containing this report); `update --expect`
requires that precise branch tip, not the implementation commit alone.
After fetching `origin/develop`, identify the report commit with
`git log -1 --format=%H origin/develop -- docs/browser-emulation/b4-r1/b5/release-publication-report.md`
and require it to match both the delivered SHA and the fetched `develop` tip.

## Publication evidence

Before writing to GitHub, the approved source, archive size, checksum sidecar, manifest
and allowlist were rechecked without rebuilding. The tag and release were unused. The
draft contained exactly the reviewed notes and two attachments (archive and checksum).
Both were downloaded from the draft and matched the original bytes. The deployment
verifier validated the draft archive, source, production mode, bridge and adapter ABI 3,
and profile; the six tar files were `LICENSE.txt`, `NOTICE.txt`, `manifest.json`,
`pcx86.js`, `runtime.css`, and `runtime.html`. No ROM, guest software, private media
or data was included. A final metadata check confirmed the verified draft had not changed.

After publication, the Git tag, release state and asset metadata were re-read. The public
sidecar was downloaded and matched the draft and local original. The actual verifier
command `node deploy/bin/browser-runtime.mjs acquire PIN EMPTY_CACHE` used the public
GitHub release route without credentials; `verify PIN CACHE` then independently re-read
the exact immutable cache. Archive length, archive and manifest SHA-256, and capability
profile passed. Private preflight, draft and public acquisition receipts are in the
local session `files\b55-draft-verify` and `files\b55-public-acquisition`.

## Deployment behavior and checks

The checked-in ABI 3 pin is used only when `BROWSER_CONSTRUCTION_RUNTIME_ORIGIN` is set.
An existing administrator pin in `$EMUCAT_ROOT/config` still takes precedence; an
invalid explicit override fails rather than falling back. The ABI 1/2 pin is byte-identical
to the baseline. The app, legacy runtime and ABI 3 remain on separate origins. This
does not change VM bindings, Agent, archive or application contracts and introduces no
new migration. Updating a B4 install still applies existing migrations 0029 and 0030.

- `node --test deploy/test/browser-runtime.test.mjs`: five passed, one preview-only
  test skipped without a preview fixture. This includes protocol/manifest, tampering
  and cache/rollback checks.
- Deployment integration case `activates the optional ABI 3 overlay`: passed with the
  exact public archive, committed pin, bad override refusal, valid override handling
  and matched legacy rollback. The harness simulates host clients.
- `pnpm --filter @emucat/api test:e2e e2e/browser-runtime-origin.e2e.test.ts --maxWorkers=1`:
  two passed using the public archive, including live Chromium isolation, headers,
  wrong-profile and navigated-frame refusal, and fresh disposal. Initial attempts
  stopped because local Docker Desktop was off; the readiness-checked reruns passed.
- The actual managed command passed a **populated local Compose update and matched
  rollback** to the prior legacy-only release, with a cold ABI 3 cache and no host
  override. The new API, web, legacy runtime and ABI 3 runtime were healthy, both
  HTTP host routes returned exact pinned HTML, and app `frame-src` listed both
  runtime origins. The previous release again served legacy after rollback, with
  identical construction census before, after and rolled back. This used real Docker
  Compose 5.7.0 and MariaDB 11.8, not the simulated harness. Operations
  `d88f9201-77c7-44db-9251-0cd0cbd90bf3` and `45e92e45-8921-4888-8a51-bfcd8a0a0fbb`
  are retained under local session `files\b55-managed-evidence`. MARS ingress was not tested.
- `pnpm --filter @emucat/deployer check`, targeted ESLint/Prettier, `bash -n` on
  `emucatctl`, and parsing all 15 Bash/PowerShell handoff command blocks passed.
- The existing B5.2 real populated update, matched rollback and recovery, B5.4 target
  backup match, 85 exact attachments and 20 exact scope proposals remain valid; prior
  qualification campaigns were not rerun.

## Remaining owner-operated gates

Take a new matched backup, then use the exact delivered commit and the pre-reviewed
private B5.4 packages. Verify the live census and physical firmware, host and public
HTTPS, direct and Cloudflare success response headers, and cross-origin Workbench
framing. Only then dry-run and explicitly publish the 16 Experimental/4 Validated
scopes and the intended draft revisions. Verify the existing legacy VMs, unchanged
bindings, and that all other ABI 3 scopes stay unavailable. The three ambiguous
memberships stay excluded. Retain the pre-migration backup and previous cached legacy
runtime; B4 rollback requires matched recovery if 0029/0030 have been applied.
