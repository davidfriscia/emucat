# B5d/B5e — One managed rollout

Use the **full approved `develop` SHA in the delivery handoff**. The runbook cannot embed the
hash of the commit that contains it. Do not run this procedure before the integrated validation
report identifies a qualified release.

## MARS

Finish active Workbench sessions. Use the owner SSH account and the installed CLI
`/opt/emucat/tooling/bin/emucatctl`. Check `status` first: do not assume the approved B5c.3
commit is installed. The ordinary path below assumes a healthy managed B5c.3 installation and a
verified receipt for its existing B5c.2 qualification descriptor. If MARS still runs B5c.1 or
has an interrupted B5c.3 operation, follow the relevant
[B5c.3 bootstrap/recovery branch](../b5c/b5c3-mars-runbook.md). Do not fabricate a receipt
or skip a package request.

**First filesystem rollout only:** the installed B5c.3 CLI can refresh itself but does not
yet provision this bind mount before dropping privileges. For the default local directory,
prepare it once as follows. Existing files are retained.

```bash
sudo install -d -o david -g david -m 0750 /opt/emucat/software-library
sudo -u david bash -c 'set -o noclobber; umask 027; test -f "$1" || printf "emucat-software-library-v1\n" >"$1"' \
  bash /opt/emucat/software-library/.emucat-software-library
```

For a separate volume or NAS, mount it before applying the change; verify ownership/access and
write the [repository marker](filesystem-library.md#layout-and-ingest) on the volume itself.
Only for this custom arrangement set `EMUCAT_SOFTWARE_LIBRARY_DIR` in
`/opt/emucat/config/deploy.env` using `sudo vim`. Never put the marker in an empty backing
mountpoint. Do not change feature flags.

```bash
sudo /opt/emucat/tooling/bin/emucatctl status
sudo /opt/emucat/tooling/bin/emucatctl update --expect "$APPROVED" --allow-infrastructure
```

The exact SHA, private RW API bind, storage change, schema `0034_browser_software_filesystem`,
one-time legacy catalog reset and required checkpoint must appear in the plan. Confirm once.
The legacy library bytes remain on disk (including the binding-owned ABI2 install disk).
Nothing is copied to the new repository; any pre-existing images remain intact. Success requires
the printed target commit to equal the running commit and the deployed schema to match the plan.
Save the operation ID from the output; `emucatctl deployment-report "$OPERATION"` and
`/opt/emucat/state/operations/` contain its report. Do not rerun the legacy reset.

If the rollout is interrupted, use `emucatctl status` and the same approved SHA, flags and
`--resume "$OPERATION"` where the report allows. An app-only rollback to a pre-`0034` release
does not undo the catalog reset. Retain the new repository and its backup separately, then use
the existing [matched checkpoint recovery](../../deployment.md#12-backups-and-recovery) into
clean targets before selecting the old release. Never overlay old and new content or delete
the `data/browser-media/library` directory.

## Owner functional acceptance

```bash
mkdir -p "/opt/emucat/software-library/COMPAQ MS-DOS/3.31D/OEM 720K/System Disks"
```

1. Copy authorized floppy images there (use `.partial` then rename, or wait for the
   60-second settling window). In Software Library press **Scan Library**. The completed report
   should show automatic registration, 720 KiB recognition and natural disk order, with no
   draft or geometry form.
2. Set year and description, reorder the disks, and scan again. Confirm IDs, descriptions and
   order are unchanged. Upload another image to that set; verify it lands in the same directory.
3. Remove one file by shell, scan, and remove the orphaned catalog entry from the UI. Confirm
   the siblings and Personal Floppy Library copies remain available.
4. Open a compatible Workbench configuration. Select a registered disk, confirm the drive
   reports write protection, boot it, and use previous/next. Verify incompatible, orphaned
   and unreconciled changed media cannot be mounted. Clone a compatible disk to the Personal
   Floppy Library and verify that saving the clone leaves the source hash unchanged.

## MOON

No automatic follow-through from MARS. Verify the installed application, CLI, schema,
qualification receipt and database patch release on MOON before an owner-approved rollout
from `main`. Do not assume B5c.3 is installed or that the development SHA will be its approved
`main` SHA. Use the production [deployment runbook](../production/moon-deployment-runbook.md)
for older tooling or missing qualifications, and preserve all application/runtime flags.

Once a compatible managed baseline and exact approved `main` tip are established, use the
same storage provisioning and infrastructure flag, plus the matching isolated restore image:

```bash
sudo /opt/emucat/tooling/bin/emucatctl update --expect "$APPROVED_MAIN" \
  --allow-infrastructure --restore-image "$MATCHING_MARIADB_IMAGE"
```

Supply the exact `mariadb:MAJOR.MINOR.PATCH` of the running server. The reset is scoped exactly
as on MARS; use a separate filesystem backup for new library originals. Do not deploy a MARS
fixture exception or change Nginx, WireGuard, Cloudflare, or the VPS for this feature.
