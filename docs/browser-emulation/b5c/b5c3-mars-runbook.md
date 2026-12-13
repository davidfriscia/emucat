# B5c.2/B5c.3 — First owner deployment on MARS

**MARS only.** Start with the healthy B5c.1 application and CLI
`e36d9aab8f4295adae8197fb276f468a7b540a6f`. Use the **full approved `develop` SHA in the
delivery handoff** (the commit containing this runbook cannot embed its own SHA). The supplied
package must be the unchanged original `b5c2-qualification-review.json`; it is not in Git.
Finish active Workbench work. Use your existing MARS SSH and `sudo` access and an EmuCat
administrator account. Do not edit `app.env`, change VPS configuration, restore a disposable
backup, fetch runtime bytes on Windows, or run `emucatctl install` for this rollout.

**One private transfer on Windows; no checkout.** Use the original local path
`C:\Users\david\.copilot\session-state\fa7c6637-44cb-45d1-aba1-991b884c854c\files\b5c2-private\b5c2-qualification-review.json`.
Set `$Mars` to your existing verified MARS SSH destination (the owner login, not a new deployment key).

```powershell
$Package = 'C:\Users\david\.copilot\session-state\fa7c6637-44cb-45d1-aba1-991b884c854c\files\b5c2-private\b5c2-qualification-review.json'
scp.exe -o StrictHostKeyChecking=yes $Package "${Mars}:b5c2-qualification-review.json"
```

The package contains private evidence. Use a private owner home, confirm only the displayed rollout
plan and enter the application password once when the CLI asks (not the `sudo` password).
Set `APPROVED` to the handoff SHA and `ADMIN` to your EmuCat administrator username.

```bash
sudo bash -c '
  set -Eeuo pipefail
  host=$(hostname -s)
  [[ $1 =~ ^[0-9a-f]{40}$ && ${host^^} == MARS ]]
  root=/opt/emucat
  "$root/tooling/bin/emucatctl" check-update >/dev/null
  repo=(runuser -u emucat-deploy -- git -C "$root/repo.git")
  [[ $("${repo[@]}" rev-parse refs/remotes/origin/develop) == "$1" ]]
  stage=$(mktemp -d)
  trap '\''rm -rf -- "$stage"'\'' EXIT
  "${repo[@]}" archive "$1" deploy/bin | tar -xf - -C "$stage" --no-same-owner --no-same-permissions
  bash "$stage/deploy/bin/emucatctl" update --expect "$1" --qualification-package "$2" --admin "$3"
' bootstrap "$APPROVED" "$HOME/b5c2-qualification-review.json" "$ADMIN"
```

This bootstrap is a **one-time** exception for B5c.1. It uses the old CLI only for its supported
`check-update` fetch; the approved target supplies the new update logic. After confirmation expect
schema `0033_browser_nvram`, a verified B5c.2 ABI 3, unchanged ABI 2, 24/24 verified scopes (16
Experimental, eight Validated), four healthy services, and the same effective Server flag. The
operation UUID and report are printed; the JSON is under `/opt/emucat/state/operations/`.
Completion does not mark owner acceptance.

## Subsequent deployments and recovery

Use the [ordinary managed command](../../deployment.md#10-updating-from-the-command-line) after the
bootstrap; omit qualification inputs unless the release actually requires a new package. No
temporary extraction or reinstall is normally needed.

### Retry after the first MARS verification failure

Operation `5c30f4e9-4a51-4570-81b6-fc44ed5a1a6b` reached web verification, so its bootstrap had
already selected the root-owned B5c.3 CLI. The B5c.1 application remained healthy; no maintenance
checkpoint, migration, publication, or application rollback is needed before retrying. Run the
installed CLI as `david` on MARS. Set `APPROVED` to the full corrected commit in the handoff and
enter the existing EmuCat administrator username when prompted:

```bash
read -r -p 'EmuCat administrator username: ' ADMIN
sudo /opt/emucat/tooling/bin/emucatctl update --expect "$APPROVED" \
  --qualification-package /home/david/b5c2-qualification-review.json --admin "$ADMIN"
```

Do not repeat the bootstrap, transfer the package again, use `--resume` for that operation, or
edit feature flags. The installed CLI selects the corrected bundle from the newly approved tip.
Confirm the plan once and enter the application password when asked.

### Interrupted after maintenance began

If maintenance was interrupted, use the report and the same private package:

```bash
sudo /opt/emucat/tooling/bin/emucatctl status
sudo /opt/emucat/tooling/bin/emucatctl update --expect "$APPROVED" --resume "$OPERATION" \
  --qualification-package "$HOME/b5c2-qualification-review.json" --admin "$ADMIN"
```

An ambiguous qualification response is verified on resume; never manually insert or delete records.
If a migration is dirty, the same branch tip is no longer approved, or the checkpoint cannot be
verified, stop and use [matched recovery](../../deployment.md#12-backups-and-recovery). Do not run
the old CLI or start app writers to force a retry. For a schema-compatible application/runtime
rollback, explicitly select the previous B5c.1 release:

```bash
sudo /opt/emucat/tooling/bin/emucatctl rollback-app --to e36d9aab8f4295adae8197fb276f468a7b540a6f
```

This does not restore the database, undo qualification, or clear browser OPFS. If an owner decides
to revert data as well, take a separate post-change checkpoint if writes occurred and restore the
pre-deploy set into clean, isolated targets. Retain the displaced data; no overlay or destructive
automatic rollback.

## Owner functional acceptance

- Launch a retained ABI 2 VM and the B5c.1 CGA scoped machine; check the four new exact DeskPro
  EGA/VGA configurations and Type 5 HDD in Creator, with unreviewed variants remaining ineligible.
- On scratch VMs only, run the authorized 720 KiB floppy and guest steps in
  [B5c.2 acceptance](b5c2-mars-runbook.md#owner-functional-acceptance), including cold marker
  readback, gallery, and Local/Server/Both without modifying library originals.
- Verify CGA NVRAM is separate from disk/floppy saves; EGA/VGA must not expose NVRAM controls.
- Record the deployment report UUID, date and any functional failures. Keep acceptance pending
  until these checks actually pass.
