# Runbook: deploying M3 (decision 0064) on MARS, the cumulative M1–M3 acceptance, and the extensionless diagnosis

M3 opens recognized disk images on a **Disk overview**, offers files without a disk image's name as **potential disk
images** from their first bytes, reconnects an open disk after a lost repository connection, and hardens the disk
path ([decision 0064](decisions/0064-disk-overview-and-production-hardening.md)). It is deployed by hand on MARS, the
test server:

- branch `develop`, at `https://emucat-test.dfri.info`;
- installation root `/opt/emucat`;
- Compose project `emucat`, with containers `emucat-api-1` and `emucat-web-1`.

Every command below exists in this release's `deploy/bin/emucatctl`, or is a standard Docker, Git or shell command.
Run them in order.

**Placeholders.**

- `<commit>` is the full commit ID you deploy: the tip of `develop`.
- `<previous>` is the commit MARS runs now (`Deployed:` in `emucatctl status`). It may be M2 (`c931dd1…`), M1
  (`acf1634…`) or older. The changes add up: [M2's runbook](runbook-0063-mars.md) and
  [M1's](runbook-0062-mars.md) need no step of their own, but **write down `<previous>`**: it is the first piece of
  evidence for section 9.

Nothing below was run against MARS from the development environment: the commands come from the repository, and every
check of the host is yours to make.

## 1. What this release changes on a host

Since M2 (`c931dd1`), `git diff --stat c931dd1 <commit> -- deploy apps/deployer agent apps/api/migrations` lists only
`deploy/docker/api.Dockerfile`: its `verify` stage runs one more database-free test file (`disk-head-hint`).

| Component                             | Change                                                                                                                 | Mandatory | Backward compatible                                             |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | --------- | --------------------------------------------------------------- |
| API image                             | **Code change**: `diskCandidate` in entry details; reconnect after `upload_interrupted` / `repository_unreachable`     | Yes       | Yes. A new optional response field; no route added or removed   |
| API Dockerfile                        | `verify` also runs `test/disk-head-hint.test.ts`                                                                       | Yes       | Yes                                                             |
| Web image                             | **Code change**: Disk overview, Partition overview, Hex view on request, potential disk image card, recognition memory | Yes       | Needs this release's API for the card (without it, M2's button) |
| Deflate module (`deflate-index.wasm`) | **None**: the same 65,824 bytes as M2                                                                                  | —         | —                                                               |
| Database                              | **None**. No migration                                                                                                 | —         | —                                                               |
| Windows agent, agent protocol         | **None**. No agent update                                                                                              | No        | Yes                                                             |
| Deployment tooling, Compose, volumes  | **None**: no tooling refresh, no `emucatctl install`                                                                   | No        | —                                                               |
| Configuration (`app.env`)             | **None**. No new variable. `EMUCAT_API_MEMORY_LIMIT` stays `1g`                                                        | —         | —                                                               |
| New run-time dependencies             | **None**. The fuzzing crate (`apps/api/deflate-wasm/fuzz`) is a development tool, never built into an image            | —         | —                                                               |

## 2. Pre-deployment checks

As in [M2's runbook, section 2](runbook-0063-mars.md#2-pre-deployment-checks), with this release's diff:

```bash
git fetch origin
```

```bash
sudo /opt/emucat/tooling/bin/emucatctl status
```

```bash
sudo /opt/emucat/tooling/bin/emucatctl check-update
```

```bash
sudo /opt/emucat/tooling/bin/emucatctl check
```

```bash
sudo -u emucat-deploy git --git-dir=/opt/emucat/repo.git show refs/remotes/origin/develop:deploy/bin/emucatctl | sudo diff -q /opt/emucat/tooling/bin/emucatctl - && echo "tooling is current"
```

```bash
sudo -u emucat-deploy git --git-dir=/opt/emucat/repo.git diff --stat <previous> refs/remotes/origin/develop -- deploy/bin deploy/systemd deploy/compose.yaml deploy/docker apps/deployer apps/api/migrations
```

- `tooling is current`, and the diff lists only `deploy/docker/api.Dockerfile` (and, from before M2,
  `deploy/config/app.env.example`): go on.
- Anything in `deploy/bin`, `deploy/systemd`, `apps/deployer` or `apps/api/migrations`: MARS runs a release older than 0055. Deploy that first with [its runbook](runbook-0055-mars.md).

Health, memory, **no operation running**, and a backup:

```bash
curl -fsS https://emucat-test.dfri.info/api/v1/ready
```

```bash
free -m
```

```bash
sudo /opt/emucat/tooling/bin/emucatctl backup
```

**Before deploying, if MARS still runs `<previous>` and the extensionless disk is still not recognized there**, collect
section 9's evidence E1–E6 first, on the release that shows the problem. After the update it can no longer be
collected.

**Test data.** As in M2: the 86Box VM `486-dos622ita`, whose version's archive holds `104mb-dos622ita` (no extension,
**Deflated**, about 4.5 MB compressed for 104.0 MiB). Note the archive's size and SHA-256 (Version Information).

## 3. Deployment

```bash
sudo /opt/emucat/tooling/bin/emucatctl update
```

Answer `y`. With `EMUCAT_VERIFY=true`, the API image's `verify` stage runs the disk, Deflate and head-hint tests (a few
seconds), and the web image's runs the web suite. No migration is applied. Agents: **nothing to do**.

## 4. Post-deployment checks

```bash
sudo /opt/emucat/tooling/bin/emucatctl status
```

```bash
sudo docker inspect -f '{{.Name}} {{index .Config.Labels "org.opencontainers.image.revision"}}' emucat-api-1 emucat-web-1
```

Both must be `<commit>`, and both `(healthy)`:

```bash
sudo docker ps --filter label=com.docker.compose.project=emucat --format '{{.Names}} {{.Status}}'
```

```bash
curl -fsS https://emucat-test.dfri.info/api/v1/ready
```

The Deflate module is M2's, unchanged:

```bash
sudo docker exec emucat-api-1 sha256sum /app/wasm/deflate-index.wasm
```

Expected: `cf3be268926501bdee647dbf627d9093543e41706c82830b766a60b804c4d303`. No Rust toolchain and no crate sources
are in the image (as in M2's section 4):

```bash
sudo docker exec emucat-api-1 sh -c 'ls /app/deflate-wasm /app/ntfs-wasm 2>&1; command -v cargo rustc || echo "no Rust toolchain"'
```

The web bundle the server serves, to compare with the browser's in section 9 (E3):

```bash
sudo docker exec emucat-web-1 sh -c 'ls /usr/share/nginx/html/assets | grep "^index-.*\.js$"'
```

Logs (no errors):

```bash
sudo /opt/emucat/tooling/bin/emucatctl logs api --tail 200
```

## 5. Cumulative acceptance checklist (M1–M3, MARS)

Everything here is read-only: no version is created or changed. Sign in as an administrator. "Open Archive Explorer"
means: VM › Version History › folder icon on the version. **After the update, reload the page with Ctrl+F5** (a tab
opened before it keeps the old bundle).

### Scenario A first: the DOS 6.22 disk without an extension

| #   | Step                    | How                                                                                  | Expected                                                                                                                                                                                     |
| --- | ----------------------- | ------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A1  | The file is listed      | Archive Explorer on `486-dos622ita`'s version, **VM files** view                     | `104mb-dos622ita` listed as a file, no expand arrow yet                                                                                                                                      |
| A2  | It is offered as a disk | Click `104mb-dos622ita`                                                              | The right panel says **"This file looks like a disk image."**, "Its first bytes hold an MBR partition table", **Explore as disk image** and **Show its bytes**. No hex is loaded             |
| A3  | Bytes on request        | **Show its bytes**                                                                   | The hex view; **Explore as disk image** stays above it                                                                                                                                       |
| A4  | Explore                 | **Explore as disk image**                                                            | The row opens: "Checking…", "Preparing … of 4.3 MiB read", then "Partition 1 · FAT16 · …" (about a second)                                                                                   |
| A5  | Disk overview           | Click the `104mb-dos622ita` row                                                      | **Disk overview**: Format "Raw (sector by sector)", capacity 104.0 MiB, image size, compressed size, Deflated, read through an index (checkpoints), MBR, one partition, a layout bar. No hex |
| A6  | Hex on request          | **Hex view** in the overview's toolbar                                               | The bytes; **Disk overview** goes back                                                                                                                                                       |
| A7  | Partition overview      | Click "Partition 1"                                                                  | **Partition overview**: MBR, FAT16, offset, size, browsable                                                                                                                                  |
| A8  | Browse and read         | Expand the partition, then `DOS`; open `AUTOEXEC.BAT`; download `DOS/QBASIC.EXE`     | The root, `DOS` with 171 entries, the text, the saved file                                                                                                                                   |
| A9  | Remembered              | Select another file, then `104mb-dos622ita` again; close and reopen Archive Explorer | It stays a disk with its arrow and its Disk overview, without asking again                                                                                                                   |
| A10 | Stored entries view     | Switch to **Stored entries**, find `104mb-dos622ita`                                 | The same card, then the same disk, partitions at once (the index is shared)                                                                                                                  |
| A11 | Archive unchanged       | Version Information: archive size and SHA-256                                        | As noted in section 2                                                                                                                                                                        |
| A12 | Logs                    | `emucatctl logs api --tail 200`                                                      | "Deflate index prepared" and "Disk image opened", with sizes and counts; no guest file names, no paths inside the image                                                                      |

If A2 or A4 does not behave as written, **stop**, and collect section 9's evidence.

### Other scenarios, cumulative

| #   | Scenario                   | How                                                                                                                    | Expected                                                                                                                                       |
| --- | -------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| B1  | Large Deflated image       | A Deflated image of more than 64 MiB compressed (for example an NT 4.0 `.qcow2.img`)                                   | Its Disk overview says it must be read once in full (X for Y), with **Prepare**; nothing starts before                                         |
| B2  | Stop, prepare again        | **Prepare**, then **Stop preparing**, then **Prepare** and wait                                                        | "was stopped", then the partitions; the overview and the tree show the same progress                                                           |
| C1  | Not a disk                 | A large binary file that is not a disk (an `.exe`, a `.cab`)                                                           | The File Viewer as before, no card; an explicit **Explore as disk image** answers "Not explored as a disk image: No disk structure was found…" |
| C2  | Not supported              | A `.vhdx` or `.vmdk`, if you have one                                                                                  | A Disk panel saying the format is not supported yet, and Hex view                                                                              |
| D1  | Stored disks (M1)          | Images that are not Deflated (`.vhd`, `.vdi`, `.iso`, a floppy, M1's checklist rows 5–14)                              | Expand by name; the Disk overview opens at once, no preparation                                                                                |
| D2  | NTFS, FAT32, GPT, ISO (M1) | M1's checklist                                                                                                         | As in M1                                                                                                                                       |
| E1  | Two administrators         | Two browsers, the same B1 image, **Prepare** in both                                                                   | Both ready; one "Deflate index prepared" line                                                                                                  |
| E2  | Repository blip            | Optional: while a disk is open, restart the NAS's SSH service (or wait for an idle disconnect), then open a guest file | The file opens: the connection is reopened once. A second failure in a row shows a retry, never a crash                                        |
| F1  | Themes, narrow window      | Dark, Light, about 400 px wide                                                                                         | Overview, card and layout bar readable; no sideways scroll                                                                                     |
| G1  | VM operations unaffected   | Version History, Restore dialog (cancel it), General page                                                              | As before                                                                                                                                      |
| H1  | No unexpected errors       | API logs, browser console                                                                                              | Only the refusals caused on purpose                                                                                                            |

## 6. Resource acceptance

No limit changed in M3. The pools, each a separate budget:

| Pool                      | Limit                 |
| ------------------------- | --------------------- |
| Disk block cache          | 64 MiB                |
| In-memory Deflated images | 64 MiB                |
| Disk session metadata     | 32 MiB                |
| NTFS workers              | 2 × 128 MiB           |
| Deflate workers           | 3 × 48 MiB            |
| Deflate indexes           | 64 MiB                |
| Decoded segments          | 32 MiB                |
| Archive listings          | 64 MiB                |
| Image previews            | 2 conversions at once |

With the process's own baseline (about 108 MiB in the production image), everything full at once comes to about
1 GiB in theory. Locally, the M3 stress test (three large preparations, four stored disks browsed, previews and
downloads, five rounds) grew the process by at most 186 MiB, and it did not keep growing.

While B2 runs, and while browsing A8:

```bash
sudo docker stats --no-stream emucat-api-1
```

Expected: under 800 MiB. `/tmp` unchanged:

```bash
sudo docker exec emucat-api-1 sh -c 'ls -A /tmp | wc -l'
```

## 7. Rollback

No migration and nothing persisted:

```bash
sudo /opt/emucat/tooling/bin/emucatctl rollback-app --to <previous>
```

- Do it with no operation running.
- Indexes, preparations and the page's recognition memory live in memory only: nothing to clean up.
- With M2 back, a recognized disk opens on its hex again, and an extensionless one on its hex with M2's button.

Forward again with `sudo /opt/emucat/tooling/bin/emucatctl update`.

## 8. MOON (prospective, not done here)

Do not promote M3 alone. The release train:

1. Accept M3 on MARS with section 5, Scenario A first. That one acceptance covers M1, M2 and M3.
2. If Scenario A fails on MARS, collect section 9's evidence and stop: MOON waits.
3. You then promote `develop` to `main` yourself, and update MOON with `emucatctl update`, after section 2's checks
   against `refs/remotes/origin/main`, including **no operation running** and a backup.
4. After MOON's update: section 4, then A1–A12 and D1 on one of MOON's own VMs, read-only.

MOON's `<previous>` is older (`main` is at decision 0058), so its diff also lists 0059–0063 and M0.2. None adds a
migration or tooling change, and no variable is required. No production agent needs updating.

## 9. Extensionless disk diagnostic procedure

For the case where `104mb-dos622ita` (or any disk without an extension) is not recognized on MARS. Everything is
read-only, and nothing collected contains credentials, cookies, or guest file contents. **Do not send a HAR file**: it
holds the session cookie. Send the answers below as text.

| #   | Evidence                       | How                                                                                                                                                                                                                         | What it tells                                                                                                        |
| --- | ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| E1  | Server revision                | `sudo docker inspect -f '{{.Name}} {{index .Config.Labels "org.opencontainers.image.revision"}}' emucat-api-1 emucat-web-1`                                                                                                 | Whether MARS runs M2 or M3 at all. Before M2 (`acf1634` or older), a Deflated image over 16 MiB is refused by design |
| E2  | Archive identity               | Version Information of the version: archive size and SHA-256                                                                                                                                                                | Whether it is one of the archives examined locally (below)                                                           |
| E3  | Browser bundle                 | In the browser's developer tools, **Network**, reload, filter `index-`: the name of the `index-….js` loaded. Compare with section 4's `ls` of the web container                                                             | A stale tab or cache. `index.html` is served `no-cache`, so a reload should fetch the current one                    |
| E4  | Entry facts                    | Info (ⓘ) on `104mb-dos622ita`: compression, size, compressed size, in both views                                                                                                                                            | Whether it is Deflated as locally (4,515,525 compressed for 109,051,904)                                             |
| E5  | What the browser asked and got | **Network**, filter `archive/`: select the file, then **Explore as disk image**. For each request: its path (the part after `/archive`, without the query), its status, and for a 4xx/5xx only `error.code` of the response | Which step refused, and with which code: `entry` (details), `disk/access`, `disk/preparations`, `disk` (summary)     |
| E6  | What the server logged         | `sudo /opt/emucat/tooling/bin/emucatctl logs api --tail 2000 \| grep -E 'Archive refused\|Deflate index prepared\|could not be prepared\|Disk image opened\|"statusCode":(4\|5)[0-9][0-9]'`                                 | The refusal's code and reason on the server; the lines hold version IDs, sizes and codes, not guest contents         |
| E7  | What the panel shows           | A screenshot of the right panel after selecting the file, cropped to the panel (no other VM's names needed)                                                                                                                 | Whether the card, the button or neither is shown                                                                     |

Reading the evidence:

| Observation                                                             | Likely condition                                              |
| ----------------------------------------------------------------------- | ------------------------------------------------------------- |
| E1 older than M2                                                        | Not deployed: deploy M3 and accept section 5                  |
| E3's bundle differs from the server's                                   | Stale frontend: reload (Ctrl+F5), then A1–A4 again            |
| E2 matches a local archive, E5 all `200`, but no card or button         | A frontend defect not reproduced locally: send E5 and E7      |
| E5 `disk/preparations` failed, E6 "could not be prepared" with a code   | A backend refusal: send the code                              |
| E5 `entry` or `disk` with `422 archive_malformed`, E6 "Archive refused" | The archive does not match its registration: send E6's reason |
| E4 Stored instead of Deflated, or other sizes                           | A different archive than the one examined locally             |

The archives examined locally (agent cache of the development PC, all with `104mb-dos622ita` Deflated, 4,515,525
bytes compressed). All four were explored end to end on M2's and M3's code:

| Archive SHA-256 (from the cache file name)                         | Size        | VM in its manifest |
| ------------------------------------------------------------------ | ----------- | ------------------ |
| `babb871b6ba00f06de6f29be4df978f7668af6133a02dcab5c91cb0301578b9d` | 270,667,536 | `486-dos622ita`    |
| `4d0c8b2dfe411a4850130bdec9fc1f677d333c56396fd91a9819a32c1b3a942b` | 270,667,536 | `486-dos622ita`    |
| `8078f2159c3fbde5f700148a4b8eeeccce839580d5d60e9439ae58927153399e` | 270,667,544 | `486 server clone` |
| `5620665555a8d76ed5d63ec53d8cbe4431c9bd4ec18f857a099e7cadf1090aff` | 270,667,543 | `Clone of 486`     |

**Nothing was deployed to MARS or MOON as part of this change.**
