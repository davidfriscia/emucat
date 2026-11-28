# Runbook: deploying the Disk Image Explorer foundation (M1, decision 0062) on MARS

Archive Explorer browses the guest filesystems of the disk images a version's archive holds
([decision 0062](decisions/0062-disk-image-explorer.md)), deployed by hand on MARS, the test server: branch `develop`,
`https://emucat-test.dfri.info`, installation root `/opt/emucat`, Compose project `emucat` (containers `emucat-api-1`,
`emucat-web-1`). Every command below exists in this release's `deploy/bin/emucatctl`; run them in order.

Placeholders: `<commit>` is the full commit ID you deploy (the tip of `develop`); `<previous>` is the one MARS runs
now (`Deployed:` in `emucatctl status`; expected `33ce214…` if M0.2 was deployed, else an older one of decisions
0060–0061, whose runbooks this release includes: the changes add up, nothing in between needs its own step).

Nothing below was run against MARS from the development environment: the commands come from the repository, and every
check of the host is yours to make.

## 1. What this release changes on a host

Since `33ce214` (M0.2), `git diff --stat 33ce214 <commit> -- deploy apps/deployer agent apps/api/migrations` lists
exactly one file, `deploy/docker/api.Dockerfile`: its `verify` stage runs two more database-free test files, and its
production stage drops the NTFS crate's sources and checks that the WebAssembly module is there. `emucatctl update`
builds the images with the Dockerfiles of the release it deploys, so this change needs no tooling refresh.

| Component                                  | Change                                                                                                                                                      | Mandatory | Backward compatible                                                                              |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- | ------------------------------------------------------------------------------------------------ |
| API image                                  | **Code change**: five read-only `GET` routes under `…/versions/:id/archive/disk`; disk readers; a 153 KiB WebAssembly module (`/app/wasm/ntfs-reader.wasm`) | Yes       | Yes: additive; no existing route, response or message changed                                    |
| API Dockerfile                             | `verify` runs `disk-synthetic` and `disk-malformed`; the production stage asserts the `.wasm` is present                                                    | Yes       | Yes                                                                                              |
| Web image                                  | **Code change**: disk images expand in Archive Explorer's tree; guest files open in the file panel                                                          | Yes       | Needs the API of this release (with an older API a disk image fails to expand; files still work) |
| Database                                   | **None**. No migration; the newest is still `0021_server_repository_access`                                                                                 | —         | —                                                                                                |
| Windows agent, agent protocol              | **None**. No agent update, no version increment; every deployed agent keeps working                                                                         | No        | Yes                                                                                              |
| Deployment tooling (`emucatctl`, deployer) | **None** since `a2e8988` (decision 0055): **no tooling refresh**, no `emucatctl install`                                                                    | No        | —                                                                                                |
| Docker Compose, volumes, directories       | **None**. The API container stays read-only, without capabilities, 1 GiB, 512 PIDs; nothing is written to disk                                              | —         | —                                                                                                |
| Configuration (`app.env`, `deploy.env`)    | **None**; no new environment variable. The limits are built in (decision 0062, Concurrency and resources)                                                   | —         | —                                                                                                |
| nginx in the web container, reverse proxy  | **None**                                                                                                                                                    | —         | —                                                                                                |
| Background processes, resources            | Only while an administrator browses a disk: at most 4 open disks (60 s idle), 2 NTFS worker threads, about 420 MiB at the very most (section 6)             | —         | —                                                                                                |
| New dependencies                           | **None** at run time in Node. The `ntfs` Rust crate is compiled into the committed `.wasm`; the image has no Rust toolchain                                 | —         | —                                                                                                |

### Configuration matrix

| Variable | Existing or new | Required | Default | File | Example | Manual action | Restart |
| -------- | --------------- | -------- | ------- | ---- | ------- | ------------- | ------- |
| (none)   | —               | —        | —       | —    | —       | None          | —       |

No configuration change is required. `EMUCAT_API_MEMORY_LIMIT` (default `1g`) must not be lowered below `1g`.

**Is `emucatctl update` alone enough?** Yes, when MARS runs a release from decision 0055 on with that release's tooling.
Section 2 checks this.

## 2. Pre-deployment checks

On the workstation, the target:

```bash
git fetch origin
```

```bash
git log -1 --format='%H %s' origin/develop
```

On MARS, the current release (note it as `<previous>`):

```bash
sudo /opt/emucat/tooling/bin/emucatctl status
```

The available update (`Latest:` must be `<commit>`):

```bash
sudo /opt/emucat/tooling/bin/emucatctl check-update
```

The host's prerequisites (every line ok):

```bash
sudo /opt/emucat/tooling/bin/emucatctl check
```

Tooling compatibility:

```bash
sudo -u emucat-deploy git --git-dir=/opt/emucat/repo.git show refs/remotes/origin/develop:deploy/bin/emucatctl | sudo diff -q /opt/emucat/tooling/bin/emucatctl - && echo "tooling is current"
```

```bash
sudo -u emucat-deploy git --git-dir=/opt/emucat/repo.git diff --stat <previous> refs/remotes/origin/develop -- deploy/bin deploy/systemd deploy/compose.yaml deploy/docker apps/deployer apps/api/migrations
```

- `tooling is current`, and the diff lists **only** `deploy/docker/api.Dockerfile`: no tooling refresh, no migration.
  Go on.
- Anything else in the diff: MARS runs a release older than 0055; deploy 0055 first with [its runbook](runbook-0055-mars.md),
  then come back.

Health, space and memory:

```bash
curl -fsS https://emucat-test.dfri.info/api/v1/ready
```

```bash
df -h /opt/emucat /var/lib/docker
```

```bash
free -m
```

The API container is limited to 1 GiB; the host needs that much free beside the web container and the rest of MARS.

**Agents.** Admin › Agents: note each agent's version and that it is online. No agent needs updating.

**Active operations: deploy only when none runs.** The update restarts the API. Agent operations are durable and are
picked up again when the agent reconnects (decision 0015), but a **server-side clone** that is running starts again
from the beginning after a restart (decision 0055). Before updating:

1. Admin › Registrations › view **Needs attention**: no operation in Queued, Validating, Archiving, Uploading,
   Verifying, Committing or Cleaning up.
2. No Remote Snapshot session in "Publishing" on a VM's General page.

Or, with your usual MariaDB client for the EmuCat database:

```sql
SELECT id, mode, state, emulator_type, vm_name, created_at
FROM registration_operations WHERE active_marker = 1;
```

An empty result means no registration, snapshot, remaster or clone is running.

Backup (an `update` takes one too; this is your own restore point):

```bash
sudo /opt/emucat/tooling/bin/emucatctl backup
```

```bash
sudo ls -lt /opt/emucat/backups | head -3
```

**Test data.** Note, for section 5, a version whose archive holds disk images, ideally one of each you have on MARS:
an 86Box RAW hard disk or floppy (FAT), a QEMU QCOW2 or VirtualBox VDI with Windows (NTFS), a CD image (ISO 9660).
Archive Explorer (folder icon on a version) shows which files a version holds and whether each is stored or Deflated.

## 3. Deployment

1. Repository checkout or download: **not needed**. `update` fetches `develop` into `/opt/emucat/repo.git` itself.
2. Tooling refresh, `emucatctl install`: **not needed** (section 2).
3. Configuration, environment variables, Compose, reverse proxy: **none**.
4. Migrations: **none**.
5. Update:

   ```bash
   sudo /opt/emucat/tooling/bin/emucatctl update
   ```

   Answer `y`. With `EMUCAT_VERIFY=true` the web image's `verify` stage runs `tsc` and the web unit tests, and the
   API image's runs the contracts tests (456) and its database-free API tests, now with the synthetic and malformed
   disk tests. The production stage fails the build if `wasm/ntfs-reader.wasm` is missing. It reports that no
   migration was applied. Admin › Application Updates starts the same update.

6. Agents: **nothing to do**.

## 4. Post-deployment checks

```bash
sudo /opt/emucat/tooling/bin/emucatctl status
```

```bash
sudo docker inspect -f '{{.Name}} {{index .Config.Labels "org.opencontainers.image.revision"}}' emucat-api-1 emucat-web-1
```

Both `<commit>`.

```bash
sudo docker ps --filter label=com.docker.compose.project=emucat --format '{{.Names}} {{.Status}}'
```

Both `(healthy)`.

```bash
curl -fsS https://emucat-test.dfri.info/api/v1/health
```

```bash
curl -fsS https://emucat-test.dfri.info/api/v1/ready
```

`ready` with `migrations: ok`.

The WebAssembly module is in the image, and nothing else of the crate or a toolchain is:

```bash
sudo docker exec emucat-api-1 sh -c 'ls -l /app/wasm; ls /app/ntfs-wasm /app/scripts 2>&1; command -v cargo rustc || echo "no Rust toolchain"'
```

`ntfs-reader.wasm` of about 153 KiB; "No such file" for the two directories; `no Rust toolchain`.

The new route exists and is protected (anonymous: `401`):

```bash
curl -s -o /dev/null -w '%{http_code}\n' 'https://emucat-test.dfri.info/api/v1/admin/vms/86box/DOS622/versions/00000000-0000-0000-0000-000000000000/archive/disk?view=archive&path=x'
```

Logs (no errors):

```bash
sudo /opt/emucat/tooling/bin/emucatctl logs api --tail 200
```

```bash
sudo /opt/emucat/tooling/bin/emucatctl logs web --tail 100
```

**Browser cache.** `index.html` is `no-cache` and assets are content-hashed: a normal reload shows the new interface.

## 5. Functional acceptance checklist (MARS)

Everything here is read-only: no version is created or changed, and nothing needs a test VM. Sign in as an
administrator. "Open Archive Explorer" means: VM › Version History › folder icon on the version you noted in section 2.

| #   | Scenario                            | How                                                                                            | Expected                                                                                                                                          |
| --- | ----------------------------------- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Deployed commit                     | Section 4                                                                                      | `<commit>` in both images                                                                                                                         |
| 2   | Application health                  | Section 4                                                                                      | `health` and `ready` ok                                                                                                                           |
| 3   | Agents                              | Admin › Agents                                                                                 | Every agent online, same versions as before                                                                                                       |
| 4   | Archive Explorer unchanged          | Open Archive Explorer on any version; open a text file, an image, a nested ZIP                 | As in 0058–0061                                                                                                                                   |
| 5   | A disk image is recognized          | Open Archive Explorer on a version with an `.img`, `.vhd`, `.qcow2`, `.vdi` or `.iso`          | The file's row has a disk icon and an expand arrow; its file panel offers "Browse this disk image"                                                |
| 6   | Partitions                          | Expand the image                                                                               | Its partitions, e.g. "Partition 1 · FAT16 · “LABEL”", or "Whole disk · FAT12" for a floppy; Info on the image lists format, size, partition table |
| 7   | FAT                                 | Expand a FAT partition, then folders                                                           | Directories and files with their long names; a 200-entry page then "Show more" for a large directory                                              |
| 8   | NTFS                                | On a Windows QCOW2/VDI: expand the Windows partition › `Windows` › `System32`                  | Thousands of entries, listed in seconds at most; NTFS system files (`$MFT`…) not shown at the root                                                |
| 9   | ISO 9660                            | On a CD image: expand it                                                                       | "Whole disk · ISO 9660" (or Joliet/Rock Ridge), long names where the CD has them                                                                  |
| 10  | Text preview                        | Click a text file in the guest (e.g. `AUTOEXEC.BAT`, `boot.ini`, a `.txt`)                     | Its text; the panel says it was read from the disk image and is not verified                                                                      |
| 11  | Image and hex                       | A `.bmp`/`.png`/`.ico` in the guest; then any binary file (e.g. `explorer.exe`)                | The image; the hex view, scrolling loads more                                                                                                     |
| 12  | Download a guest file               | Download button on a guest file                                                                | The file saved under its name; "Saved from the disk image (its filesystem records no checksum)."                                                  |
| 13  | Guest file Info                     | ⓘ on a guest file                                                                              | Sections Guest file (size, times, attributes), Filesystem, Partition, Disk image                                                                  |
| 14  | Breadcrumb                          | Look at the panel's location                                                                   | Image › Partition › folders › file                                                                                                                |
| 15  | Deflated large image refused        | A Deflated image larger than 16 MiB (the Info of the file says "Deflated")                     | "compressed (deflated) … larger than the server can browse" in the tree, no retry; the rest keeps working                                         |
| 16  | Unsupported format                  | A `.vmdk` or `.vhdx`, if you have one                                                          | "This disk image format is not supported yet."                                                                                                    |
| 17  | Unsupported filesystem              | A partition with ext4, exFAT or UDF, if you have one                                           | Shown with its type, not expandable, the reason on hover and in Info                                                                              |
| 18  | Browse as a disk image              | A binary file without a disk extension (≥ 64 KiB), e.g. an 86Box image named without extension | "Browse as a disk image" in its panel; it then expands like 6                                                                                     |
| 19  | Dark and light theme, narrow window | Theme: Dark, Light; ~400 px wide                                                               | Tree labels, icons and panels readable; no sideways scroll                                                                                        |
| 20  | Closing releases everything         | Close the dialog; wait 2 minutes; read the API log                                             | No error; nothing about the disk's names or contents in the log                                                                                   |
| 21  | Original archives unchanged         | Version Information of the version browsed: archive size and SHA-256 before and after          | Unchanged (nothing is ever written)                                                                                                               |
| 22  | Resources (section 6)               | During 8, `docker stats --no-stream emucat-api-1`                                              | Memory well under 1 GiB; back near its usual level a minute after closing                                                                         |
| 23  | No unexpected errors                | API logs, browser console                                                                      | Only the 4xx refusals caused on purpose in 15–17                                                                                                  |

## 6. Resource acceptance

The built-in limits (decision 0062) bound what one API process can hold for disks: block caches 64 MiB, inflated
Deflated entries 64 MiB, open-disk metadata 32 MiB, two NTFS workers with 128 MiB reserved each: about 420 MiB at the
very most, under the 1 GiB container limit with the rest of the API. Measured locally (not on MARS): a Windows 7
`winsxs` listing of 6,477 entries read 4.9 MB of a 7 GB image in 161 ms.

While browsing the largest NTFS image you have:

```bash
sudo docker stats --no-stream emucat-api-1
```

```bash
sudo docker exec emucat-api-1 sh -c 'ls -A /tmp | wc -l'
```

Memory under 600 MiB; `/tmp` holds what it held before (the disk explorer writes nothing). After closing the dialog
and 60 s: the open disks are closed, the memory falls back (Node returns it to the system lazily: tens of MiB above
the usual level are normal).

## 7. Rollback

There is no migration, so going back never needs a database restore:

```bash
sudo /opt/emucat/tooling/bin/emucatctl rollback-app --to <previous>
```

```bash
sudo /opt/emucat/tooling/bin/emucatctl status
```

- Do it with no operation running, as in section 2: the API restarts.
- Nothing is stored by this release, on the server or in the browser: no data to clean up or convert.
- Agents, tooling, configuration: nothing to roll back. Archives, VMs and versions: never modified.

Reload the browser tabs. Forward again with `sudo /opt/emucat/tooling/bin/emucatctl update`.

## 8. After MARS

Do not promote M1 alone. The recommended path is the M1 → M2 → M3 release train: deploy each to MARS and accept it
there, run one cumulative acceptance of M1–M3 on MARS, then you promote `develop` to `main` yourself and update MOON
with `emucatctl update`, after the same section 2 checks against `refs/remotes/origin/main`, including **no operation
running**. On MOON the `<previous>` is older (`main` is at `79981c5`, decision 0058), so its diff also lists the
changes of 0059–0061 and M0.2; none of them adds a migration, configuration or tooling change. No production agent
needs updating. Nothing was deployed to MARS or MOON as part of this change.
