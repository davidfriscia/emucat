# Runbook: deploying large Deflated disk images (M2, decision 0063) on MARS

Archive Explorer explores the large Deflated disk images of a version's archive, through a checkpoint index built in
memory, and offers **Explore as disk image** for files without a disk image's name
([decision 0063](decisions/0063-deflate-random-access.md)). It is deployed by hand on MARS, the test server:

- branch `develop`, at `https://emucat-test.dfri.info`;
- installation root `/opt/emucat`;
- Compose project `emucat`, with containers `emucat-api-1` and `emucat-web-1`.

Every command below exists in this release's `deploy/bin/emucatctl`. Run them in order.

**Placeholders.**

- `<commit>` is the full commit ID you deploy: the tip of `develop`.
- `<previous>` is the commit MARS runs now (`Deployed:` in `emucatctl status`). It is expected to be `acf1634…` if M1
  was deployed, otherwise an older release of decisions 0060–0062, whose runbooks this release includes. The changes
  add up, and nothing in between needs its own step.

Nothing below was run against MARS from the development environment: the commands come from the repository, and every
check of the host is yours to make.

## 1. What this release changes on a host

Since `acf1634` (M1), `git diff --stat acf1634 <commit> -- deploy apps/deployer agent apps/api/migrations` lists:

- `deploy/docker/api.Dockerfile`: `verify` runs two more database-free test files, and the production stage drops the
  Deflate crate's sources and checks that its WebAssembly module is present.
- `deploy/config/app.env.example`: four new **optional** variables, commented out.

`emucatctl update` builds with the Dockerfiles of the release it deploys, so this release needs no tooling refresh.

| Component                                  | Change                                                                                                                                                | Mandatory | Backward compatible                                                                                                                    |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------- | --------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| API image                                  | **Code change**: `GET …/archive/disk/access`, and `POST`/`GET`/`DELETE …/archive/disk/preparations`; a 66 KiB module (`/app/wasm/deflate-index.wasm`) | Yes       | Yes. A large Deflated image now answers `409 disk_preparation_required` instead of `422 disk_deflated_too_large`; nothing else changed |
| API Dockerfile                             | `verify` also runs `deflate-index` and `deflate-preparations`; the production stage asserts the new `.wasm` is present                                | Yes       | Yes                                                                                                                                    |
| Web image                                  | **Code change**: Explore as disk image; preparing, progress, Stop, Prepare in the tree                                                                | Yes       | Needs this release's API (with an older one, a large Deflated image shows M1's refusal)                                                |
| Database                                   | **None**. No migration; the newest is still `0021_server_repository_access`                                                                           | —         | —                                                                                                                                      |
| Windows agent, agent protocol              | **None**. No agent update, no version increment                                                                                                       | No        | Yes                                                                                                                                    |
| Deployment tooling (`emucatctl`, deployer) | **None**: no tooling refresh, no `emucatctl install`                                                                                                  | No        | —                                                                                                                                      |
| Docker Compose, volumes, directories       | **None**. The API container stays read-only; nothing is written to disk; indexes live in memory only                                                  | —         | —                                                                                                                                      |
| Configuration (`app.env`)                  | Four **optional** variables; the defaults fit MARS                                                                                                    | No        | —                                                                                                                                      |
| Background work                            | Only while an image is being prepared: at most 2 builds, 3 Deflate worker threads                                                                     | —         | —                                                                                                                                      |
| New run-time dependencies                  | **None** in Node. zlib-rs is compiled into the committed `.wasm`; the image has no Rust toolchain                                                     | —         | —                                                                                                                                      |

### Configuration matrix

| Variable                                            | New | Required | Default             | File      | Manual action | Restart |
| --------------------------------------------------- | --- | -------- | ------------------- | --------- | ------------- | ------- |
| `ARCHIVE_DEFLATE_INDEX_SPACING_MIB`                 | Yes | No       | `4`                 | `app.env` | None          | API     |
| `ARCHIVE_DEFLATE_INDEX_MAX_BYTES`                   | Yes | No       | `33554432` (32 MiB) | `app.env` | None          | API     |
| `ARCHIVE_DEFLATE_INDEX_CACHE_BYTES`                 | Yes | No       | `67108864` (64 MiB) | `app.env` | None          | API     |
| `ARCHIVE_DEFLATE_AUTO_PREPARE_MAX_COMPRESSED_BYTES` | Yes | No       | `67108864` (64 MiB) | `app.env` | None          | API     |

Leave them unset. An invalid value stops the API at start, with the variable's name in the log. `EMUCAT_API_MEMORY_LIMIT`
(default `1g`) must not be lowered below `1g` (section 6).

## 2. Pre-deployment checks

These are as in [the M1 runbook](runbook-0062-mars.md#2-pre-deployment-checks), with one difference: the tooling
diff below may also list `deploy/config/app.env.example`.

```bash
git fetch origin
```

```bash
git log -1 --format='%H %s' origin/develop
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

What the result means:

- `tooling is current`, and the diff lists **only** `deploy/docker/api.Dockerfile` (from `acf1634`, or from an older
  release of 0055 on): go on.
- Anything in `deploy/bin`, `deploy/systemd`, `apps/deployer` or `apps/api/migrations`: MARS runs a release older than 0055. Deploy that first with [its runbook](runbook-0055-mars.md).

Health, space, memory, agents, **no operation running**, and backup: all as in the M1 runbook, section 2.

```bash
curl -fsS https://emucat-test.dfri.info/api/v1/ready
```

```bash
free -m
```

```bash
sudo /opt/emucat/tooling/bin/emucatctl backup
```

**Test data for Scenario A.** The 86Box VM `486-dos622ita` registered on MARS. Its version's archive holds
`486-dos622ita/104mb-dos622ita`, with no extension. Archive Explorer's Info on that file says **Deflated**, and about
4.5 MB compressed for 104.0 MiB. Note the version's archive size and SHA-256 (Version Information): they must be the
same after the acceptance.

Optionally, a version with a Deflated image larger than 64 MiB compressed (Scenario B), and a large file that is not a
disk image (Scenario C).

## 3. Deployment

1. Checkout or download, tooling refresh, configuration, migrations: **none**.
2. Update:

   ```bash
   sudo /opt/emucat/tooling/bin/emucatctl update
   ```

   Answer `y`.

   - With `EMUCAT_VERIFY=true`, the API image's `verify` stage also runs the Deflate engine tests, including a
     4.5 GiB entry, which takes a few seconds, and the preparation tests.
   - The production stage fails if `wasm/deflate-index.wasm` is missing.
   - No migration is applied.

3. Agents: **nothing to do**.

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

Both modules are in the image, and nothing of their crates or a toolchain is:

```bash
sudo docker exec emucat-api-1 sh -c 'ls -l /app/wasm; ls /app/deflate-wasm /app/ntfs-wasm 2>&1; command -v cargo rustc || echo "no Rust toolchain"'
```

Expected:

- `deflate-index.wasm` of 65,824 bytes, and `ntfs-reader.wasm` of about 153 KiB;
- "No such file" for both directories;
- `no Rust toolchain`.

The module is the recorded one:

```bash
sudo docker exec emucat-api-1 sha256sum /app/wasm/deflate-index.wasm
```

Expected: `cf3be268926501bdee647dbf627d9093543e41706c82830b766a60b804c4d303`.

The new routes exist and are protected. Anonymous requests get `401` and `403` (the POST has no CSRF token):

```bash
curl -s -o /dev/null -w '%{http_code}\n' 'https://emucat-test.dfri.info/api/v1/admin/vms/86box/x/versions/00000000-0000-0000-0000-000000000000/archive/disk/access?view=logical&path=x'
```

```bash
curl -s -o /dev/null -w '%{http_code}\n' -X POST -H 'content-type: application/json' -d '{"view":"logical","path":"x"}' 'https://emucat-test.dfri.info/api/v1/admin/vms/86box/x/versions/00000000-0000-0000-0000-000000000000/archive/disk/preparations'
```

Logs (no errors):

```bash
sudo /opt/emucat/tooling/bin/emucatctl logs api --tail 200
```

## 5. Functional acceptance checklist (MARS)

Everything here is read-only: no version is created or changed. Sign in as an administrator. "Open Archive Explorer"
means: VM › Version History › folder icon on the version.

### Scenario A first: the DOS 6.22 disk without an extension

| #   | Step                  | How                                                                             | Expected                                                                                                                                                                                    |
| --- | --------------------- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A1  | The file is shown     | Open Archive Explorer on `486-dos622ita`'s version; find `104mb-dos622ita`      | `104mb-dos622ita` listed as a file (no expand arrow: it has no disk image's name)                                                                                                           |
| A2  | The action is offered | Click `104mb-dos622ita`                                                         | Its File panel shows the hex view, and a labelled **Explore as disk image** button with a disk icon                                                                                         |
| A3  | Preparation starts    | Click **Explore as disk image**                                                 | The tree row opens, with "Checking that 104mb-dos622ita is a disk image…", then "Preparing 104mb-dos622ita: … of 4.3 MiB read (n%)" or "Verifying…"; it never shows 100% before it is ready |
| A4  | It becomes explorable | Wait (about a second; the time depends on the NAS link)                         | "Partition 1 · FAT16 · …"                                                                                                                                                                   |
| A5  | Browse                | Expand the partition, then `DOS`                                                | The root (`AUTOEXEC.BAT`, `CONFIG.SYS`, `COMMAND.COM`, `DOS`, …); `DOS` has 171 entries                                                                                                     |
| A6  | Read files            | Open `AUTOEXEC.BAT`, `CONFIG.SYS`; download `DOS/QBASIC.EXE`                    | Their text; the download saves the file                                                                                                                                                     |
| A7  | Info                  | ⓘ on `104mb-dos622ita` once it is explored                                      | Source: "Deflated in the ZIP archive: read once in full and checked against its CRC-32, then read at random through an index…"; RAW, MBR                                                    |
| A8  | Ready again at once   | Close Archive Explorer, open it again within 15 minutes, explore the file again | Partitions at once, with no "Preparing"                                                                                                                                                     |
| A9  | Refresh               | During A3 on another VM (or after a restart), press F5, then explore again      | It continues or prepares again; there is never an error about a preparation that does not exist                                                                                             |
| A10 | Archive unchanged     | Version Information: archive size and SHA-256                                   | As noted in section 2                                                                                                                                                                       |
| A11 | Logs                  | `emucatctl logs api --tail 200`                                                 | "Deflate index prepared" with sizes, checkpoints and ms; no guest file names, no paths inside the image                                                                                     |

### Other scenarios

| #   | Scenario                        | How                                                                                       | Expected                                                                                                                   |
| --- | ------------------------------- | ----------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| B1  | Large image: asked first        | A Deflated image of more than 64 MiB compressed, if you have one                          | "… is compressed (X for Y). It is read once, in full, before it can be explored." and **Prepare …**; nothing starts before |
| B2  | Stop                            | Prepare, then **Stop preparing …** while it reads                                         | "Preparing … was stopped." and Prepare again; the API log shows no error                                                   |
| B3  | Prepare to the end              | Prepare again and wait                                                                    | Partitions, as A4                                                                                                          |
| C1  | Not a disk                      | **Explore as disk image** on a large file that is not a disk (an `.exe`, a `.cab`, a log) | "No disk structure was found in this file…", no retry; the file stays shown in the File Viewer                             |
| C2  | Not a disk, Deflated and large  | The same on a Deflated file over 16 MiB that is not a disk                                | The same message, after "Checking that …" only; only its first megabytes are read                                          |
| D1  | Stored and TAR images unchanged | Images that are not Deflated (M1's checklist rows 5–14)                                   | As in M1: no preparation at all                                                                                            |
| D2  | Small Deflated image            | A Deflated floppy (≤ 16 MiB)                                                              | Opens at once, as in M1                                                                                                    |
| E1  | Two administrators              | Two browsers, two admins, the same image in B1, Prepare in both                           | Both show progress, both become ready; one build (one "Deflate index prepared" line)                                       |
| F1  | Themes, narrow window           | Dark, Light, about 400 px wide                                                            | The preparation rows and button readable; no sideways scroll                                                               |
| G1  | No unexpected errors            | API logs, browser console                                                                 | Only the refusals caused on purpose                                                                                        |

## 6. Resource acceptance

Built-in limits (decision 0063), on top of M1's (about 420 MiB at the very most):

- indexes: 64 MiB;
- decoded segments: 32 MiB;
- three Deflate workers: 48 MiB reserved each (144 MiB);
- builds: 2 at a time, each holding a few megabytes of reads in flight.

The worst case is about 660 MiB for disks, inside the 1 GiB container. Locally, preparing the 1.1 GiB VHD (791 MB
compressed) grew the process by about 43 MB.

While a preparation of the largest image you have runs (B3):

```bash
sudo docker stats --no-stream emucat-api-1
```

```bash
sudo docker exec emucat-api-1 sh -c 'ls -A /tmp | wc -l'
```

Expected:

- memory under 800 MiB;
- `/tmp` unchanged, because nothing is written.

After closing everything and waiting 15 minutes, the index is dropped. Thirty seconds after their last job, the
workers are ended.

## 7. Rollback

There is no migration and nothing persisted, so going back never needs a database restore:

```bash
sudo /opt/emucat/tooling/bin/emucatctl rollback-app --to <previous>
```

- Do it with no operation running, as in section 2.
- Indexes and preparations live in memory: the restart forgets them, and there is nothing to clean up.
- If you set any of the four variables, they are ignored by older releases: leave them, or remove them from `app.env`.
- With M1 back, large Deflated images are refused again with `disk_deflated_too_large`.

Forward again with `sudo /opt/emucat/tooling/bin/emucatctl update`.

## 8. MOON (prospective, not done here)

Do not promote M2 alone. The recommended path is the M1 → M2 → M3 release train:

1. Accept each milestone on MARS.
2. Run one cumulative acceptance of M1–M3 on MARS, with Scenario A first.
3. You then promote `develop` to `main` yourself, and update MOON with `emucatctl update`, after the section 2 checks
   against `refs/remotes/origin/main`, including **no operation running**.

MOON's `<previous>` is older (`main` is at `79981c5`, decision 0058), so its diff also lists 0059–0062 and M0.2. None
of them adds a migration or tooling change, and M2's four variables are optional. No production agent needs updating.

**Nothing was deployed to MARS or MOON as part of this change.**
