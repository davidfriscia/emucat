# B5.5 Production Packaging Fix

## Incident and root cause

The owner reported that MARS was healthy on
`f2454881aa20e839f904ca0f5d69f08d2ab20aad`, with both runtimes verified, migrations
`0029` and `0030` applied, and the same live census digest as B5.4. The firmware
audit failed before reading its input. No definitions or qualification reviews were
published. This is a packaging fix within B5.5, not a new milestone.

The failure was reproduced locally as UID/GID `1000:1000` in the actual **final**
image tagged with that commit, using Node 22.22.3. The image's OCI revision label
matched the reported deployment.

```powershell
$Baseline = 'f2454881aa20e839f904ca0f5d69f08d2ab20aad'
docker run --rm --network none "emucat-api:$Baseline" node dist/browser-construction/cli.js audit-inventory-firmware /tmp/census.json /data/browser-media
```

The command failed with `ERR_MODULE_NOT_FOUND: Cannot find package 'saxes' imported
from /app/dist/browser-construction/xml.js` even before the nonexistent snapshot
path could be checked. Both the API package manifest and its workspace lockfile
importer classified `saxes` as development-only. The image's build and verify stages
install the development workspace, but the `prod` stage runs
`pnpm --filter @emucat/api --prod deploy --legacy /prod/api`. The final `runtime`
stage copies that pruned tree. Nothing in this chain is supposed to restore omitted
development dependencies. The server and separate export/import commands did not
eagerly link the XML compiler, which is why readiness and census export passed.

The shared construction CLI eagerly imported the XML compiler directly and through
the reconciliation module. The firmware audit reads and validates the exported
snapshot, original file hashes, and decoded firmware hashes; it does not need XML
projection.

## Correction and compatibility

| File                                                                         | Change                                                                                                                                                                                                                                              |
| ---------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/api/package.json`, `pnpm-lock.yaml`                                    | Move `saxes` 6.0.0 into the API production dependency set without changing version, resolution or transitive dependencies.                                                                                                                          |
| `apps/api/src/browser-construction/cli.ts`                                   | Load the compiler only for source projection and load the reconciliation module only for that command. Package preparation already loaded the compiler on demand.                                                                                   |
| `deploy/test/compose-smoke.sh`, `deploy/test/browser-construction-smoke.mjs` | Exercise the emitted commands inside the running final, unprivileged API container. Check a complete XML projection, canonical census digest, original/decoded JSON5 firmware integrity, detection of altered bytes, and real package import/retry. |
| B5.5 handoff and this report                                                 | Record the incident, package compatibility and the exact restart point.                                                                                                                                                                             |

The Dockerfile, production pruning, behavior of the audit, compiler, contracts and
digests are unchanged. Direct non-built-in dependencies used by the operational
construction paths were checked against the API production dependency graph:
the shared workspace contracts and Zod for schemas and canonicalization, MySQL2 for
the DB-backed commands, JSON5 for firmware decoding/compiler input and the packaged
Saxes parser (with `xmlchars`) for XML. The authenticated dry run uses the packaged
Fastify API and the existing mounted, verified ABI 3 runtime. Development-only
TypeScript, `tsx`, and test runners are not required by these commands.
Commands using a PCjs Git checkout (`--git`, `prepare-package`, `reconcile-inventory`)
remain offline operator commands; this change does not install Git into the API
image. Snapshot-based compilation is exercised without Git in the final image.

No changes to PCjs, its immutable release, either runtime pin, approved construction
or qualification package bytes, migrations, Agent, VM bindings or archive formats.
No dependencies were installed by hand in a running image.

## Final image and regression evidence

- `bash deploy/test/compose-smoke.sh`: **50 passed, 0 failed**. It builds the
  `runtime` target from an `emucatctl`-style non-root export (umask 027) and runs
  commands via `docker exec` using only installed production dependencies. The
  synthetic JSON5 ROM returned `verified` with matching original and decoded SHA-256;
  changing the bytes returned `integrity-failed`. Snapshot export, XML projection,
  package verification, first import and no-op retry passed in the same image.
- `docker build -f deploy/docker/api.Dockerfile --target verify .` passed, as did
  `pnpm --filter @emucat/api check`, targeted ESLint and Prettier, shell syntax and
  `git diff --check`. The `verify` stage is additional evidence, not the reproduction
  or the packaging regression.
- `pnpm --filter @emucat/api test test/pcx86-construction.test.ts test/browser-construction-import.test.ts test/qualification-package.test.ts test/browser-hardware-library.test.ts test/browser-workbench.test.ts --maxWorkers=1`:
  **27 passed, 3 skipped** on disposable MariaDB 11.8. The skipped cases require
  opt-in historical fixture inputs; approved package compatibility is checked
  separately in the production image.
- A real managed `emucatctl update --expect` ran from `f2454881…` to a disposable
  Git commit containing the fix (`31450370fa44818de1cc251a8ff29398a03c7177`).
  API, web, legacy and ABI 3 Compose services started and were healthy. After the
  baseline preparation, the fix applied **no migrations** and the census was
  byte-identical across the update. The same-schema rollback to `f2454881…`
  also passed; it preserved the post-import census and both runtime routes.
  Receipts for update `53d66507-88f7-4600-b267-9e2ce7e58a5c` and rollback
  `f081210d-363a-40bc-9782-fc64125ee447` are in the private session's
  `files\b55-packaging-rehearsal-evidence-2`. The first cold-cache attempt on the
  disposable controller timed out fetching the unchanged runtime. The successful
  run seeded the verifier cache from the already publicly verified bytes, then
  used actual managed verification. Cold public acquisition was already verified
  in [B5.5](release-publication-report.md).
- In that running **final** API image, export matched the approved census. The
  firmware audit read 357 uses in the restored MARS catalogue and verified **all
  225 uses for the 85 selected attachments** with the local historical rehearsal
  media (356 verified overall, one unverified outside the import set). The
  managed approved import inserted 88 definitions and attached 85 memberships;
  an exact retry inserted or attached nothing. The real HTTP qualification
  dry-run route returned 401 anonymously and 200 for a CSRF-authenticated
  administrator, with **16 Experimental and 4 Validated**, all ready for approval,
  and no review rows written. No publish request was made.
- Load checks in an unprivileged final container with networking disabled passed
  for `saxes`, `json5`, `@emucat/contracts`, `zod`, `mysql2`, and `fastify`.
  Re-running offline reconciliation with the deferred compiler import reproduced
  the existing approved construction package byte-for-byte. Final-image
  `verify-package` confirmed 109 roots, 88 definitions and its existing
  canonical digest. Both rehearsal inputs were read-only and the approved
  qualification digest matched the HTTP response.

The SQL restore and firmware fixture were local. This does not verify firmware files
actually present on MARS or run its post-fix acceptance. No MARS/VPS access,
deployment or operational review publication was performed.

## Owner-operated MARS recovery and resume

Use the exact fixed deployment SHA provided in the handoff, not just any newer
`develop` revision. **No `emucatctl install` is needed**: B5.5 already installed
the matching tooling and no managed deployment script/configuration changed in this
fix. Do not change the pin, runtime origins, VPS, or existing package files.
After fetching `origin/develop`, identify the delivered report commit with
`git log -1 --format=%H origin/develop -- docs/browser-emulation/b4-r1/b5/production-packaging-fix.md`
and require it to match the exact SHA provided and the branch tip.

On MARS, confirm the current monitored release and preserved B5.5 pre-migration
backup pair. The managed update makes its usual backup as well. No manual migration
or new paired restore is part of this forward fix.

```bash
CTL=/opt/emucat/tooling/bin/emucatctl
# Set APPROVED_COMMIT to the full fixed SHA from the delivery handoff.
sudo "$CTL" status --json
sudo "$CTL" check
sudo "$CTL" check-update --json
sudo "$CTL" update --expect "$APPROVED_COMMIT"
sudo "$CTL" status --json
curl -fsS http://10.0.0.2:8095/api/v1/ready
```

Stop unless the recorded and running commits match the expected revision and
readiness passes. The already applied schema should be up to date, with no
migrations added. Do not force an update if the branch tip moved. This fix and
`f2454881aa20e839f904ca0f5d69f08d2ab20aad` use the same schema; if the forward
update fails, inspect `sudo "$CTL" status --json` and `sudo "$CTL" logs api --tail 100`.
An explicit rollback, if needed, is
`sudo "$CTL" rollback-app --to f2454881aa20e839f904ca0f5d69f08d2ab20aad`.
Rolling further back to pre-0029 B4 still needs the existing matched recovery path.

**Resume at [handoff step 4](production-handoff.md#4-mars--compare-live-catalogue-verify-local-firmware-then-import).**
Use the existing private staging directory. Select the **new** API container ID,
generate a fresh census and require canonical SHA-256
`5659d7bd49998a4db429cd00f9f752925dfadd475a5cedf17696fe99b69f34fa` before import.
Run the same firmware audit against the real `/data/browser-media` mount and require
225 verified firmware uses across the 85 selected tuples. If any selected use does
not verify or the census differs, stop; do not bypass the audit or replace the
approved package.

Then run the existing `import-browser-construction --expect` using the exact approved
canonical digest `b7b6032011415ab592b0ef7ec8cd1c5ee7e229fce6060a7e6cb207dab87c756b`.
Continue with the protected qualification dry run of the unchanged package
`f58618a18181744b65a1fb509e402078b47beaf232e1550cd3f1f72861a2db13`, explicit approval
and acceptance for 16 Experimental and 4 Validated scopes. No second release
publication, offline reconciliation campaign, package transfer (if still present),
DNS/TLS setup, or tooling installation is required. Recheck a legacy and ABI 3
runtime route on the new containers, then verify the live Workbench acceptance.
