# Qualification Management (B5.6)

Use the unchanged [evidence package preparation and review criteria](qualification-batch.md).
Keep the evidence and its referenced records private. This operation validates the
package against the verified target runtime/capability profile, exact membership and
definition, retained firmware-use identities, applicable primary disk and latest
review. It does not import definitions, inspect external test artifacts, replay guests,
or replace the technical checks at Creator and Workbench time.

## Web (preferred for interactive review)

1. Sign in as an administrator on the target and open **Admin → Hardware and Firmware →
   Qualification Management**.
2. Select the reviewed JSON evidence file, then **Run dry run**. Inspect the verified
   canonical package SHA-256, exact configurations, proposed statuses and operations.
   Expand **Technical identifiers** to see a scope, definition and evidence digests
   and previous review. Review the referenced source evidence separately.
3. Check all affected revisions. A draft revision becomes published as a whole; the
   report counts configurations in and out of the evidence package. Configurations
   outside the package get no new qualification. Independently eligible legacy or
   previously qualified siblings remain subject to the existing eligibility rules.
4. If there are conflicts, stop. A changed review needs inspection and a newly reviewed
   package with the intended `expectedReview`; do not override it to force success.
5. To apply the reviewed operations, explicitly check the approval box and select
   **Publish approved batch**. The browser sends the package and reviewed digests
   through the existing administrator session and CSRF-protected API.
6. Require **Final verification passed**. A dry run of an already applied package shows
   that same verified state and offers no mutation. If publication is not confirmed or
   the connection is lost, reload if needed, select the exact same file and run the
   dry run again. Review and approve only remaining actions. Do not infer rollback
   from a browser or transport error.

## CLI (preferred for automation)

Use the installed B5.6 `emucatctl` on the application host. It checks the running
release and uses the deployed API via container loopback. The command signs in with
the existing administrator account, keeps its session and CSRF token in process
memory, and attempts logout before it exits. No SQL or authentication bypass is used.
The stdin format is one UTF-8 password line, then the unchanged JSON package.
Do not pass the password in arguments, save it in files, or run with shell tracing.
For automated operation, stream the password line from your existing secret provider;
the tool does not store or provision credentials.

In an interactive Bash shell, set the three variables to the intended username and
absolute private paths. `REPORT_DIR` must already exist and be accessible only to you.

```bash
set -o pipefail
umask 077
CTL=/opt/emucat/tooling/bin/emucatctl
sudo -v
qualification_input() {
  local password
  IFS= read -r -s -p 'EmuCat administrator password: ' password </dev/tty || return 1
  printf '\n' >/dev/tty
  printf '%s\n' "$password"
  unset password
  cat -- "$PACKAGE"
}
qualification_input | sudo -n "$CTL" qualify-browser-construction dry-run "$ADMIN_USER" \
  > "$REPORT_DIR/dry-run.json"
jq '{packageSha256, revisionImpactSha256, verified, canPublish, conflicts, entries, revisions}' \
  "$REPORT_DIR/dry-run.json"
```

Inspect the exit status and report first. If `verified` is true, stop: the target already
matches. If `canPublish` is false, resolve the reported conflicts and rerun. After explicit
approval only, set `APPROVED_SHA` to the reviewed `packageSha256` and `IMPACT_SHA` to the
reviewed `revisionImpactSha256`. Do not calculate them from a new, unreviewed dry run.

```bash
qualification_input | sudo -n "$CTL" qualify-browser-construction publish "$ADMIN_USER" \
  --approve "$APPROVED_SHA" --impact "$IMPACT_SHA" > "$REPORT_DIR/publication.json"
jq -e '.verified == true and .canPublish == false' "$REPORT_DIR/publication.json"
```

| Exit | Meaning                                                                                                      |
| ---- | ------------------------------------------------------------------------------------------------------------ |
| `0`  | Dry run is ready or already satisfied; publication requires `verified: true`.                                |
| `1`  | Usage, setup/authentication or command failure. Check stderr and the JSON error if returned.                 |
| `2`  | Package or plan was blocked/refused; inspect the JSON report and dry-run again after resolving the conflict. |
| `3`  | Publication could not be confirmed. Verify using the same evidence in a fresh dry run.                       |
| `75` | Managed operation lock is held; wait for it to clear before restarting with a dry run.                       |

Treat a process interruption, an unexpected host/container exit or a missing report
as unconfirmed regardless of the exit code. Keep the exact package. The API rechecks
both digests under locks; it will refuse a changed revision membership. It records
new reviews, publishes only affected draft revisions, and verifies the result in
one MariaDB transaction. An exact completed retry is a no-op; an older workflow
that completed only some steps can resume without repeating those steps. The
database transaction does not make the delivery of the response atomic with commit.

## Diagnostics and compatibility

The original review-only and single-revision REST endpoints remain available for
[diagnostics](production-handoff.md#5-protected-review-and-explicit-publication).
Send JSON with `Content-Type: application/json` and body `{}` to single-revision
publication when using PowerShell with a JSON mutation; otherwise `ctp_invalid_media_type`
can occur. Do not use manual REST calls for routine operation.
