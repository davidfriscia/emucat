# B5g.3-R1 — Private deployment bundle transport

MARS operation `74a7c71b-5c0b-4a48-951d-7e4a628a1442` failed while verifying the
private bundle for `4a46edfddaaea0d5403308d5ecd38b35024f36a7`. It did not enter
maintenance or build, back up, migrate, import, or publish reviews. The installed
release is still `ef20a6de351e03f07c48f04efdb311c0d250f286`; no rollback is needed.

## Cause and correction

During `sudo emucatctl update`, the installed root entry point selects the
approved target's CLI and launches its `deployment.mjs input` as the invoking
owner. That process opens the owner-only file and forwards its bytes through
FD 8 to the deployment account. The selected CLI redirects FD 8 to the
verifier's stdin, which stages the verified payloads privately for later use.
The failed verifier used `readSync(0, ...)`: on an empty nonblocking pipe with a
writer still open, Linux returns `EAGAIN`, not EOF. The verifier reported it as
an invalid bundle. The transfer and SHA-256 were not at fault. The replay
confirms the failure mode, not which process set the descriptor flags on MARS.

The verifier now uses a bounded asynchronous stdin reader that waits for bytes,
and the producer waits for its output pipeline to flush under backpressure.
Qualification, catalog, integrated, and standalone firmware verification share
this path. Standalone firmware forwarding (FD 7) now starts its reader once
after argument parsing. I/O and staging failures produce separate
`qualification_package_io` or `firmware_bundle_io` diagnostics; checksum, limits
and content failures remain verification errors. File-type and symlink checks,
caller privileges, input limits, approved digests, and private staging remain
unchanged. The application import CLIs inspected already read stdin
asynchronously; their input paths did not need this change.

## Validation and release gate

In disposable Linux Docker, the real **installed B5f.5-R1 owner CLI** selected
the failed target from a local `develop` mirror. The test delayed the producer
and checked `O_NONBLOCK` on the real verifier's stdin. The original bundle
reproduced `EAGAIN` and `qualification_package_invalid` before a backup or
migration. A new operation through the same entry point, with the same delay
and bytes, passed preflight and completed the rollout.

The populated B5f.5-R1 database and media were checkpointed and restored into
isolated `mariadb:11.8.6` (`11.8.6-MariaDB-ubu2404`, the same engine patch as the
MARS Ubuntu package `11.8.6-MariaDB-5ubuntu0.1`). The upgrade ran only the
previously approved migrations 0035–0037, reconciled the library to 118 firmware
sources, and verified all 44 qualifications on the unchanged B5g.3 ABI 3
artifact. All four services were healthy; ABI 2 and persistence settings were
unchanged. The correction adds no migration, runtime, contract, archive or
Windows Agent change. The privacy boundaries in [ADR 0071](../../decisions/0071-separate-technical-development-and-licensing.md)
and [ADR 0076](../../decisions/0076-generated-browser-hardware-and-firmware-library.md)
are unchanged.

The Linux regression checks fragmented, release-sized input, observable
backpressure, exact staged hashes, symlink rejection, and the difference
between empty input, an oversized input, and a bad checksum. To run it against
the original bytes as well, mount the private file read-only and set
`EMUCAT_TEST_PRIVATE_INTEGRATION_BUNDLE` to its path before running:

```bash
node --test deploy/test/deployment.test.mjs deploy/test/browser-runtime.test.mjs
```

The synthetic regression runs in `api:verify` without access to the private
bundle. Before publication, use the [handbook release gate](../../emucat-project-handbook.md#deployment-verification-before-publication):
run both deployment Dockerfiles with `--target verify --no-cache-filter verify`
against the exact committed tree, separately from the owner rollout rehearsal.

The contracts build and checks, 478 contracts tests, and API and web type checks
passed. The repository-wide ESLint step and the extra deployer type check
reported existing errors in unchanged files (`managed-b5c3-proxy.mjs`,
`abi3-dynamic.mts`, and `apps/deployer/integration/managed-deployment.test.ts`).
The extra combined Chromium check reported horizontal overflow at 1024 px in
the dark Firmware Library. This is outside the deployment transport change;
the visual checklist is not reported as passing in this rehearsal.

## Retry on MARS

Reuse `~/b5g3-private-deployment.json`: **19,186,998 bytes**, SHA-256
`72a7ba73231e993a9d1792a9ca4be644878516e4070a63188d991eef003e1730`.
No transfer, configuration change, separate tooling install, or manual import
is needed. With `APPROVED` set to the delivered correction SHA and `ADMIN` set
to the EmuCat administrator username, start a **new** operation:

```bash
sudo /opt/emucat/tooling/bin/emucatctl update --expect "$APPROVED" --allow-infrastructure \
  --restore-image mariadb:11.8.6 --qualification-package "$HOME/b5g3-private-deployment.json" \
  --admin "$ADMIN"
```

Do not pass `--resume` for the failed preflight. Use the existing
[owner checks and recovery procedure](mars-b5g3-rollout.md#owner-checks-and-recovery)
if the new operation reaches the migration phase and later fails.
