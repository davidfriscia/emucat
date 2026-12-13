# B5c.3 — MARS verification correction

## Failure and confirmed cause

Operation `5c30f4e9-4a51-4570-81b6-fc44ed5a1a6b` targeting
`ef57076021b8fd70080e7dcf3694776a1a587da9` stopped at `web:verify`, before the maintenance
checkpoint or container replacement. The owner reported that the installed and running
application remained healthy on B5c.1 (`e36d9aab8f4295adae8197fb276f468a7b540a6f`).

`ImageViewer` commits the named `<img>` without `src`. Its passive `useEffect` then creates a
Blob URL and assigns `image.src`. `findByRole('img')` waits for the node, not for the URL. A
controlled local probe observed the node from inside the `createObjectURL` mock, before the
effect assigned the URL. Its attribute was `null` at that boundary, and the original matcher
produced exactly `TypeError: .toMatch() expects to receive a string, but got object`. The same
node had a valid Blob URL after the effect. The mock returns synchronously; setup resets its
tracking and the test verifies revocation on unmount. There is no evidence that mock isolation,
browser decoding, or the application URL lifecycle caused the failure.

The race predates B5c.3: the assertion and effect ordering date to `066538e`, and Git shows no
changes to the affected test or viewer between B5c.1 and the failed target. The standalone,
uncached baseline Docker run passed locally, so the precise MARS scheduling was not reproduced
spontaneously. The controlled probe reproduced the failure mechanism without changing application
code and was removed afterward.

## Correction and diagnostics

The test waits for the existing Blob URL assertion to pass; its zoom, image error and revocation
assertions remain unchanged. The viewer is unchanged. The CI web runner now emits a single
structured Vitest result on failure. A managed deployment summarizes the failed target, available
log path, passed/failed counts, and the first failing test's file, name and error category if
available. Exception messages and operands stay out of the JSON summary. If the test runner
never started or emitted no summary, the target and available log are still reported. On
failure the running commit is marked `verified` only if both live API and web image labels
agree; otherwise it is `null` with status `unknown`.

No runtime pin, qualification package or descriptor, database migration, Windows Agent,
verification policy, or deployment prerequisite changed. No live environment was modified.

## Verification

| Command                                                                                                                                    | Result                                                                                                                                                                                                                                      |
| ------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm --filter @emucat/web exec vitest run test/archive-explorer.test.tsx -t 'shows an image from a local object URL'`                     | 15 independent invocations passed, not test retries.                                                                                                                                                                                        |
| `pnpm --filter @emucat/web exec vitest run test/archive-explorer.test.tsx`                                                                 | 19/19 passed.                                                                                                                                                                                                                               |
| `pnpm --filter @emucat/web test`                                                                                                           | 719/719 passed across 40 files on Windows.                                                                                                                                                                                                  |
| `pnpm --filter @emucat/web check`                                                                                                          | Passed.                                                                                                                                                                                                                                     |
| `docker buildx build --progress=plain --no-cache-filter verify --target verify --file deploy/docker/web.Dockerfile .`                      | The actual verification RUN executed twice; both runs passed 719 tests across 40 files. The verify steps took 46.13 s and 41.33 s, respectively, with default file parallelism.                                                             |
| `docker run --rm --cpus 4 --memory 4g --network none emucat-web-build-b5c3-correction:local pnpm --filter @emucat/web test --maxWorkers=4` | 719/719 passed in 46.14 s with Linux Docker CPU/memory limits and four workers. The image uses the same Dockerfile's `build` stage.                                                                                                         |
| `bash deploy/test/integration.sh`                                                                                                          | 71 passed, one skipped (requires a root host with real systemd). The disposable installer test reproduced the pre-activation failure, confirmed the CLI remained refreshed, checked log sanitization and retried through the installed CLI. |

Targeted ESLint, Prettier, Bash syntax and Git whitespace checks passed. These runs validate
the affected web and deployment paths, not MARS's exact scheduling or a live deployment.

See the [MARS retry instructions](b5c3-mars-runbook.md#retry-after-the-first-mars-verification-failure)
and use the full commit in the delivery handoff (the Git revision containing this report).
The failed bootstrap had already selected the
B5c.3 CLI before running verification; the next normal `update` selects the newly approved
bundle. Retry as a new operation, not with `--resume`. No new package transfer, reinstall,
rollback or flag change is needed. MARS functional acceptance remains owner-operated.
