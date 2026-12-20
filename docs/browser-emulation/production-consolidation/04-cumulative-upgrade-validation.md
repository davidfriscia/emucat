# Cumulative Upgrade Validation Report

## Status

The MOON and doubu1 census has been reconciled and the target-bound private MOON bundle is prepared. The real-Docker rehearsal harness now targets the censused baseline commit `b8961a58b64de734e4868b9a0b0b90353682af09`, schema `0032_browser_server_media`, and MariaDB 10.11.14. The populated managed update, exact package import, matched restore and rollback have **not yet completed**. Do not treat the current candidate as production-ready until this report is updated with a successful run on the final candidate SHA.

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

## Previously recorded evidence (not final-candidate sign-off)

The following checks passed before the current reconciliation/documentation and the final rehearsal harness. They must be rerun on the exact final candidate after all changes:

| Gate                             | Previously recorded result                                                                                                                                                   |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| API Docker `verify`              | No-cache verify stage passed; contracts 23 files / 478 tests; selected API tests 14 files / 260 tests; package type-checks passed.                                           |
| Web Docker `verify`              | No-cache verify stage passed; 42 files / 780 tests.                                                                                                                          |
| Compose smoke                    | 65 passed, 0 failed; it used MariaDB 11.8, not the production 10.11.14 gate.                                                                                                 |
| Deployment integration / install | 76 deployment tests passed, 0 failed, 2 skipped; separate install lane 3 passed. The large-pipe Linux test used synthetic package data.                                      |
| Populated migration regression   | `apps/api/test/migrations.test.ts`: 62 passed on disposable MariaDB 10.11.14. It includes earlier schema fixtures and 0034 reset coverage, not the exact MOON 0032 snapshot. |
| Full source/deployer checks      | ESLint, Prettier, deployer check, 51 deployer tests, Rust format and Clippy passed on the earlier candidate.                                                                 |
| Census/Nginx filters             | Script syntax and synthetic Nginx fixture passed; actual host data is separately available in the private owner census.                                                      |

These are historical results, not claims about the final commit. This report must replace the status above with exact final SHA, exact commands, outputs and any unresolved limitations only after rerunning the required gates.

## Final candidate gates

Record command and result for each gate after the final code/docs commit:

- `pnpm lint`, including full source and deployer checks in the documented Node container;
- all affected package type checks, contracts, API and web tests;
- `docker build --progress=plain --no-cache-filter verify --file deploy/docker/api.Dockerfile --target verify .`;
- `docker build --progress=plain --no-cache-filter verify --file deploy/docker/web.Dockerfile --target verify .`;
- `pnpm test:compose` / Compose checks;
- `bash deploy/test/integration.sh`, including private package transport regression on Linux;
- populated MariaDB 10.11.14 real-entry-point cumulative rehearsal and matched rollback using the exact candidate SHA and the private MOON bundle;
- exact source/runtime/digest/qualification assertions and final working-tree diff checks.

Do not upload or commit the private package. If any gate fails, retain the disposable volume/report for diagnosis, fix the candidate, and rerun all required gates against the new exact SHA. No merge to `main`, live deployment, or live infrastructure change is authorized by a test pass.
