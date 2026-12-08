# B4 MARS deployment and acceptance

**Release gate:** use this procedure only with an immutable EmuCat commit and matching
published bridge 2 pin identified in the [B4 evidence report](b4-completion-report.md).
Do not deploy a preview or a branch tip that has not been qualified. The project owner
runs this procedure; local Windows evidence is not MARS acceptance.

Keep the existing topology: `/opt/emucat`, application
`https://emucat-test.dfri.info` (upstream `10.0.0.2:8095`) and isolated runtime
`https://emucat-runtime-test.dfri.info` (upstream `10.0.0.2:8094`).
No manual SQL, proxy, host, port or Windows Agent changes. Do not reimport the B3 package
or recreate the B2 reference machine on a populated installation.

## Update

1. Close browser Workbenches. Record the current deployment, runtime pin, feature flags
   and backup identifiers. Make and verify a matched backup of MariaDB and private
   browser media; retain the usual gallery and notes backups. Use
   [Backups and recovery](../deployment.md#12-backups-and-recovery).
2. From MARS, as an authorized operator, fetch and verify `develop` before reinstalling
   the tooling and updating the application. The command accepts the exact qualified
   implementation commit or its single direct release-documentation commit, and refuses
   any other successor. It passes the verified tip as the exact commit to deploy:

   ```bash
   set -e -o pipefail
   B4_IMPLEMENTATION=2fdec3daf5b85b39cdf6498bdaaa2fc645f9e211
   RUNTIME_SHA256=39b1be28e305199178adb2235ac1fb57685e37687153ebddc53d31ffc895c535
   ctl=/opt/emucat/tooling/bin/emucatctl
   mirror=/opt/emucat/repo.git
   sudo "$ctl" status
   sudo "$ctl" check-update
   mirror_git() { sudo -u emucat-deploy git -C "$mirror" "$@"; }
   B4_COMMIT=$(mirror_git rev-parse --verify refs/remotes/origin/develop)
   if [[ $B4_COMMIT != "$B4_IMPLEMENTATION" ]]; then
     [[ $(mirror_git rev-list --parents -n 1 "$B4_COMMIT") == "$B4_COMMIT $B4_IMPLEMENTATION" ]]
     release_docs=$'docs/browser-emulation/b4-completion-report.md\ndocs/browser-emulation/b4-mars-deployment-and-acceptance-runbook.md'
     [[ $(mirror_git diff --name-only "$B4_IMPLEMENTATION" "$B4_COMMIT") == "$release_docs" ]]
   fi
   printf 'Deploying qualified commit %s with runtime %s\n' "$B4_COMMIT" "$RUNTIME_SHA256"
   tooling_src=$(mktemp -d)
   mirror_git archive "$B4_COMMIT" | tar -xf - -C "$tooling_src"
   (cd "$tooling_src" && sudo deploy/bin/emucatctl install)
   rm -r -- "$tooling_src"
   sudo "$ctl" check
   sudo "$ctl" update --yes --expect "$B4_COMMIT"
   curl -fsS https://emucat-test.dfri.info/api/v1/ready
   curl -fsS "https://emucat-runtime-test.dfri.info/$RUNTIME_SHA256/manifest.json"
   sudo "$ctl" status
   ```

3. Check that the ready endpoint succeeds, the runtime manifest matches the report and
   reports bridge and adapter 2, and migrations `0027_browser_vm_hardware_binding` and
   `0028_browser_hardware_qualification_reviews` have completed through the managed update.
   Stop on any integrity, migration, backup or
   origin error.

## Owner acceptance

1. Inspect the existing B3 libraries and PC-DOS entry; confirm the old AT reference still
   opens its gallery and boots in Workbench. Confirm a different account cannot open it.
2. Follow the three [Creator walkthroughs](b4/vm-creation.md). Boot PC from floppy.
   Use XT type 3 and AT type 2 to verify floppy boot, guest partition/format, and cold
   boot from the hard disk after ejecting the floppy. Create an additional Experimental
   XT with an empty slot and confirm `1701` followed by F1 continues to floppy.
   Check Desktop layout and keyboard focus.
3. Save a screenshot explicitly and verify it appears in the private gallery.
   Close or reload and confirm guest disk contents did not persist. Edit and delete an
   expendable created VM and verify the other VMs and library entries remain.
4. Smoke-test an ordinary native catalog and Agent workflow. Record the exact commit,
   runtime digest, test outcomes and unexecuted checks. Do not mark unexecuted checks passed.

## Recovery

If browser execution fails, disable it using the existing feature controls while preserving
evidence and private assets. Keep the original bridge 1 release and pin intact. Do not
roll back schema by hand or launch the old binary against a schema it does not understand.
If recovery requires returning to pre-0027, restore the matching pre-update database and
browser-media pair offline, plus the corresponding gallery backup as needed, then restore
the previous application/tooling and runtime pin. Consult the
[B3 recovery procedure](b3-mars-deployment-and-acceptance-runbook.md#4-failure-and-recovery).
