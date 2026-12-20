# Cumulative Upgrade Validation Report

## Status

The populated cumulative rehearsal and matched rollback passed on MariaDB 10.11.14 from the exact installed MOON baseline `b8961a58b64de734e4868b9a0b0b90353682af09`, schema `0032_browser_server_media`, to validation revision `af2cf80236e47a1942a62a2e8fc6653e248d1238`. It produced managed operation `0ce20b6a-f463-44e9-b2fc-3600442193a0` and rollback operation `a4ad04fd-eb62-4a42-9dd7-ec404bc33c3c`. These are disposable receipts, not live deployment records.

The final descriptor scopes the four existing drafts only to the MOON approval; the unchanged MARS package and runtime can reuse their existing receipt. The final publication record must name the exact commit tested after that change and the matching final rehearsal receipt. Do not infer publication or production authorization from this document.

The rehearsal uses synthetic application data and reconstructs the catalog from the reviewed private import packages. It uses only technical catalog identities and lifecycle states from the census; it does not restore the MOON database or copy its screenshots, VM archives, personal media or other user data. The target-bound package contains the reviewed firmware import inputs. No live host was contacted or changed.

## Rehearsal scope

`deploy/test/managed-cumulative.Dockerfile` builds a disposable Linux controller with the real Docker CLI, Compose and Buildx. `deploy/test/managed-cumulative.sh` bootstraps the deployment tooling from the exact schema-0032 baseline commit, starts disposable MariaDB `10.11.14`, imports the censused baseline hardware/construction packages, seeds synthetic owner/native/browser metadata and a personal floppy through the API, then invokes the real managed `emucatctl update` against the MOON bundle and candidate SHA.

On success, the script must verify:

- exact finished migration versions and SHA-256 checksums at schema `0032`, `0040`, and after rollback to `0032`;
- target-bound cumulative preflight, idempotent hardware/construction import, 19-entry firmware reconciliation and exactly 44 R2 review scopes;
- release report target, baseline, installed/running SHA, schema endpoints, no operation errors, and successful disposable restore;
- all matched SQL, Browser Media, application-storage and checksum-sidecar members; restore to clean database/media targets;
- preservation of synthetic native VMs, repository, Browser VM identity/construction binding, native files/notes and persistent floppy bytes after update and rollback.

The runtime checks use isolated HTTPS proxy origins with a disposable certificate and the exact immutable runtime pins. They do not contact MARS, MOON, doubu1 or Cloudflare. They do not replace owner functional acceptance on MARS or the final public HTTPS 49,090,560-byte HDD transfer check.

## Reproduce the managed run on the Windows workstation

The private input directory must contain the reviewed baseline hardware/construction packages, the
private `moon-census.txt`, and the MOON bundle copied as `cumulative-bundle.json`. Use a **new**
disposable Docker volume for every run. Do not mount a live Docker daemon or use a live database.

```powershell
$Candidate = (git rev-parse HEAD).Trim()
if ($Candidate -notmatch '^[0-9a-f]{40}$' -or (git status --porcelain)) { throw 'Expected a clean candidate checkout' }
$Repo = (Get-Location).Path
$Private = 'C:\Users\david\.emucat-census\moon-b5g4'
$Inputs = Join-Path $Private 'inputs'
$Bundle = Join-Path $Inputs 'cumulative-bundle.json'
if ((Get-FileHash -LiteralPath $Bundle -Algorithm SHA256).Hash.ToLowerInvariant() -cne
    '4727b3d3887356ae2c2836c9f8c74672b466b58b1ff4e3e9a24c0ca702043a11') { throw 'Unexpected bundle digest' }
$Run = 'emucat-cumulative-' + [guid]::NewGuid().ToString('N').Substring(0,8)
$VolumeRoot = "/var/lib/docker/volumes/$Run/_data"
docker build --file deploy/test/managed-cumulative.Dockerfile --tag emucat-managed-cumulative .
if ($LASTEXITCODE -ne 0) { throw 'Controller image build failed' }
docker volume create $Run | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'Disposable volume creation failed' }
docker run --rm --privileged --network host --hostname moon --name $Run `
  --volume '/var/run/docker.sock:/var/run/docker.sock' `
  --volume "${Run}:${VolumeRoot}" --volume "${Repo}:/repo:ro" --volume "${Inputs}:/inputs:ro" `
  emucat-managed-cumulative bash deploy/test/managed-cumulative.sh "$VolumeRoot" `
  b8961a58b64de734e4868b9a0b0b90353682af09 "$Candidate" production moon "$Run" `
  2>&1 | Out-File -LiteralPath (Join-Path $Private "$Run.log")
if ($LASTEXITCODE -ne 0) { throw "Rehearsal failed; retain $Run and its log" }
```

## Measured results

The managed update applied migrations `0033`–`0040` once, preserved the 20 historic ABI 3 reviews, and verified all 44 R2 scopes (16 Experimental, 28 Validated). Both runtime origins passed internal and disposable public HTTPS checks. Server persistence stayed enabled. The checkpoint `emucat-db-20261220T045135140Z-b8961a58b64d` passed its checksum sidecar and the pre-activation isolated restore. The rehearsal then restored that same SQL, Browser Media and application-storage set into clean targets and used `emucatctl rollback-app --to b8961a58b64de734e4868b9a0b0b90353682af09 --yes`. After rollback, the API ran the baseline at schema `0032`; the ledger checksums, synthetic native and browser identities, screenshot, note, repository, agent, owner and personal floppy matched their pre-update values.

The measured final catalog has 85 profiles, 97 revisions, 153 revision memberships, 150 tuples, 72 disk templates, 108 definitions, four construction imports, 105 construction memberships and 265 construction firmware uses. The 19 firmware sources reconciled to 17 assets and 17 representations.

Earlier pre-publication evidence and commands (repeat on the exact publication candidate as required):

| Gate                                   | Command and observed result                                                                                                                                                                                                                                                                                                                                                                     |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| API Docker `verify`                    | `docker build --progress=plain --no-cache-filter verify --file deploy/docker/api.Dockerfile --target verify .`: 478 contract tests, 260 API tests and the deployment unit lane passed.                                                                                                                                                                                                          |
| Web Docker `verify`                    | `docker build --progress=plain --no-cache-filter verify --file deploy/docker/web.Dockerfile --target verify .`: 780 tests passed.                                                                                                                                                                                                                                                               |
| Complete API suite                     | `pnpm --filter @emucat/api exec vitest run --maxWorkers=4` on disposable MariaDB 10.11.14: 1,527 passed, 63 optional fixture-dependent skips.                                                                                                                                                                                                                                                   |
| Generated hardware and persistence     | `pnpm --filter @emucat/api exec vitest run test/generated-machine.test.ts test/hardware-configuration.test.ts --maxWorkers=1`, with the exact R2 runtime and existing private firmware fixture: four passed on disposable MariaDB 10.11.14, including reconfiguration, NVRAM and paired restore. These are isolated functional tests, not imports of MARS data into the MOON rehearsal.         |
| Linux deployment and private transport | `bash deploy/test/integration.sh`: 79 passed, two skipped in its non-root lane; three passed in the separate install lane. `EMUCAT_TEST_PRIVATE_INTEGRATION_BUNDLE=… node --test deploy/test/deployment.test.mjs`: 15 passed with the exact private integration fixture. The managed run separately consumed the actual MOON bundle via owner-to-deployer forwarding.                           |
| Compose smoke                          | `bash deploy/test/compose-smoke.sh`: 65 passed on its standard MariaDB 11.8 fixture. This is separate from the 10.11.14 managed gate.                                                                                                                                                                                                                                                           |
| Source checks                          | In Node 22.22.3: `pnpm exec eslint .`, `pnpm exec prettier --check .`, `pnpm build:contracts`, `pnpm -r check`, and `pnpm --filter @emucat/deployer test` (51 passed). On Windows: `cargo fmt --manifest-path agent/Cargo.toml --check`, `cargo clippy --manifest-path agent/Cargo.toml --all-targets -- -D warnings`, and `cargo check --manifest-path agent/Cargo.toml --all-targets` passed. |
| Nginx allowlist                        | The exact proposed substitution was checked against the two censused production digest locations offline. Live `nginx -t`, reload and public requests are owner-only.                                                                                                                                                                                                                           |

The local logs and final run receipt stay beside the private inputs. The MOON census found no existing browser VM to boot; the rehearsal checks synthetic legacy binding preservation, not actual owner VM contents. Public Cloudflare transfer, live Nginx, MARS acceptance and the empty legacy library reset decision remain owner gates.

Do not upload or commit the private package. If any gate fails, retain the disposable volume/report for diagnosis, fix the candidate, and rerun all required gates against the new exact SHA. No merge to `main`, live deployment, or live infrastructure change is authorized by a test pass.
