# Cumulative Upgrade Validation Report

## Status

The MOON and doubu1 census has been reconciled and the target-bound private MOON bundle is prepared. The real-Docker rehearsal harness now targets the censused baseline commit `b8961a58b64de734e4868b9a0b0b90353682af09`, schema `0032_browser_server_media`, and MariaDB 10.11.14. The populated managed update, exact package import, matched restore and rollback have **not yet completed**. Do not treat the current candidate as production-ready until this report is updated with a successful run on the final candidate SHA.

The rehearsal uses only synthetic fixture data. It does not import the MOON database, files, screenshots, VM archives, firmware bytes or census rows. No live host was contacted or changed.

## Rehearsal scope

`deploy/test/managed-cumulative.Dockerfile` builds a disposable Linux controller with the real Docker CLI, Compose and Buildx. `deploy/test/managed-cumulative.sh` bootstraps the deployment tooling from the exact schema-0032 baseline commit, starts disposable MariaDB `10.11.14`, imports the censused baseline hardware/construction packages, seeds synthetic owner/native/browser metadata and a personal floppy through the API, then invokes the real managed `emucatctl update` against the MOON bundle and candidate SHA.

On success, the script must verify:

- exact finished migration versions and SHA-256 checksums at schema `0032`, `0040`, and after rollback to `0032`;
- target-bound cumulative preflight, idempotent hardware/construction import, 19-entry firmware reconciliation and exactly 44 R2 review scopes;
- release report target, baseline, installed/running SHA, schema endpoints, no operation errors, and successful disposable restore;
- all matched SQL, Browser Media, application-storage and checksum-sidecar members; restore to clean database/media targets;
- preservation of synthetic native VMs, repository, Browser VM identity/construction binding, native files/notes and persistent floppy bytes after update and rollback.

This rehearsal does not contact MARS, MOON, doubu1, Cloudflare or external runtime origins. It does not by itself replace owner functional acceptance on MARS or the final public HTTPS 49,090,560-byte HDD transfer check.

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
