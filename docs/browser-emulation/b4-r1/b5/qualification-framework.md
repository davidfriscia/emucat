# Qualification procedure

**L1** proves structural/operational compatibility of the exact candidate: definition
schema and canonical digest, profile admission, exact tuple and membership, original and
decoded firmware integrity, topology and media geometry, and runtime budgets. It does not
prove CPU execution or POST. `reconcile-inventory`, `audit-inventory-firmware`, the runtime
verifier, and the importer's transactional guards produce separate evidence.

**L2** runs the actual production artifact in Chromium, on an isolated local HTTPS Nginx
origin, through the same ABI 3 frontend transport the app uses. Each case starts in a fresh
page with verified firmware and no guest medium. Initialization must report the exact
expected topology, the native display and keyboard are exercised, and the session must
dispose cleanly. For calibrated single-CGA IBM PC/XT ROM BASIC, a decoded ROM BASIC banner
followed by a new key echo is the positive firmware milestone. A canvas, successful power
on, or acknowledged keyboard command does not prove POST. Missing calibrated milestones,
including expected setup or boot-media prompts that cannot be distinguished automatically,
remain inconclusive. Uncalibrated display/family results require review, not auto-promotion. See the
[root-cause audit and continuation observer](firmware-root-cause.md).

**L3** is a separate run for each exact selected configuration and media identity. The
direct-transport CGA floppy slice checks the date and time prompts, read-only PC-DOS floppy,
guest keyboard, `VER`, eject, and disposal. Even a successful slice is partial. The separate
authenticated Workbench test installs to the exact primary disk, verifies write protection,
creates a unique guest marker, observes Stop and cold boot, reads the marker after a second
cold boot, saves a screenshot to the private gallery and disposes the frame. It does not
imply that controller idle flushes arbitrary guest OS caches. L3 results never apply to a
different firmware, topology, artifact, medium or tuple.

Run `pnpm --filter @emucat/api test:e2e e2e/browser-qualification.e2e.test.ts --maxWorkers=1`
with `EMUCAT_B5_QUALIFICATION_PACKAGE` (verified review proposal),
`EMUCAT_HARDWARE_TEST_PACKAGE` (original private B3), `EMUCAT_ABI3_PRODUCTION_ARCHIVE` and
`EMUCAT_ABI3_PRODUCTION_PIN` (exact candidate), `EMUCAT_E2E_TLS_CERT` and `EMUCAT_E2E_TLS_KEY`
(local TLS), `EMUCAT_BROWSER_PATH` and a fresh private `EMUCAT_B5_QUALIFICATION_OUTPUT`.
The Chromium launcher restricts trust to the local certificate's SPKI. `EMUCAT_B5_ONLY`
accepts a comma-separated set of exact definition digests for selective retry.
`EMUCAT_B5_DOS_FLOPPY` additionally requires the accepted 360 KiB PC-DOS image and an
explicit supported selection.

For the authenticated storage procedure, run
`pnpm --filter @emucat/api test:e2e e2e/browser-construction.e2e.test.ts --maxWorkers=1`
with `EMUCAT_B5_REAL_DOS_WORKBENCH=1`, the exact production artifact/TLS variables above,
the local reference `EMUCAT_B2_DOS_{BIOS,CGA,FLOPPY}` paths, a disposable MariaDB instance, and
`EMUCAT_B5_DOS_MACHINE=at`, `xt`, `xt-256`, or `deskpro`. `EMUCAT_B5_DOS_EVIDENCE` names a
private existing directory for outcome records and failure framebuffers. Test approvals
are confined to the disposable database and must not be transferred to a real installation.

For the non-OCR bootstrap probe, use the same opt-in E2E command with
`EMUCAT_B5_DIAGNOSTIC=1` and no DOS floppy variable. `EMUCAT_B5_ONLY` restricts the
test to exact definitions; use a fresh private output for each shard. The program
embedded in the test's generated read-only floppy writes a binary tile challenge
and its inverse after BIOS Enter. Results are separate `bootstrap` records, not
full L3 or automatic L2 reviews; see [the strategy continuation](strategy-continuation-report.md).
For an already observed IBM XT `1701` with the firmware's explicit F1 resume prompt,
the diagnostic-only `EMUCAT_B5_RESUME_XT_DIAGNOSTIC=1` option takes that path once
and allows five additional seconds. This does not alter production boot behavior or
imply working HDD storage. Never apply it to unrecognized diagnostics.

Generate local-only TLS material with OpenSSL; do not copy private or production keys:

```powershell
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj '/CN=localhost' -addext 'subjectAltName=DNS:localhost,IP:127.0.0.1' -keyout $env:EMUCAT_E2E_TLS_KEY -out $env:EMUCAT_E2E_TLS_CERT
```

The test emits versioned JSON per definition with exact membership, firmware and data
identities, timestamp/environment, scope, state, reason and private PNG reference/digest
when available. The offline process never writes qualification records. Admin scope and
origin authorization remain as in [B4.2](../b42/implementation.md#runtime-and-compatibility).
Use [the batch review procedure](qualification-batch.md) for strict normalization, dry run
and explicit approval; do not replay raw test output into the admin route. An independent
review and explicit eligibility decision are required, retaining the Experimental/Validated
distinction from ADR 0072.
