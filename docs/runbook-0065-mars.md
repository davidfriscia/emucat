# Runbook: deploying M4 (decision 0065) on MARS in two stages, updating the Windows agent, rollback and MOON

M4 makes agents write large Deflate entries **seekable**, with an **Embedded Seek Index** (ESI), and makes the server
read such images at once, without preparing them ([decision 0065](decisions/0065-seekable-archive-packaging.md)). It
also removes the partition table's scrollbars from the Disk overview. MARS is the test server:

- branch `develop`, at `https://emucat-test.dfri.info`;
- installation root `/opt/emucat`;
- Compose project `emucat`, with containers `emucat-api-1` and `emucat-web-1`.

M4 is deployed in **two stages**, each accepted before the next:

1. **Server** (API and web images): every existing archive keeps working as before; nothing is seekable yet.
2. **Windows agent**, updated by hand: new versions and agent clones are written seekable, and open at once.

The order matters only for what you see: an M4 archive is a plain ZIP that M3's server and every earlier agent read
and restore as before (their tools ignore the index), and an M4 server reads every earlier archive.

Every command below exists in this release's `deploy/bin/emucatctl`, or is a standard Docker, Git, shell or PowerShell
command. Nothing below was run against MARS or MOON from the development environment.

**Placeholders.** `<commit>` is the tip of `develop` you deploy; `<previous>` is what MARS runs now (`Deployed:` in
`emucatctl status`), M3 (`4a67758…`) or older; `<agent-pc>` is the Windows PC that runs the agent.

## 1. What this release changes

`git diff --stat 4a67758 <commit> -- deploy apps/deployer apps/api/migrations` lists only
`deploy/docker/api.Dockerfile`: its `verify` stage runs one more database-free test file (`deflate-esi`).

| Component                             | Change                                                                                              | Mandatory     | Backward compatible                                                   |
| ------------------------------------- | --------------------------------------------------------------------------------------------------- | ------------- | --------------------------------------------------------------------- |
| API image                             | **Code**: ESI parsing, seekable reads, `integrity: segments`, `access: seekable`, one-time fallback | Yes (stage 1) | Yes. Optional response fields and enum values only                    |
| Web image                             | **Code**: Seekable Deflate and seek index facts; the partition table without scrollbars             | Yes (stage 1) | Needs this API for the new facts; works with older archives           |
| Windows agent                         | **Code**: seekable packaging, ESI, a single ZIP64 record, clones keep a valid ESI                   | Yes (stage 2) | Yes: its archives restore with every agent; older agents keep working |
| Agent protocol, agent configuration   | **None**. No message, field or `agent.toml` key added                                               | —             | —                                                                     |
| Database, `app.env`, tooling, Compose | **None**. No migration, no variable, no `emucatctl install`                                         | —             | —                                                                     |
| Deflate module (`deflate-index.wasm`) | **None**: the same bytes as M3 (seekable reads use Node's zlib, no WebAssembly)                     | —             | —                                                                     |
| Archives already in repositories      | **None**. Not rewritten, not migrated; read through the legacy path as before                       | —             | —                                                                     |

## 2. Stage 1: the server

### 2.1 Pre-deployment checks

As in [M3's runbook, section 2](runbook-0064-mars.md#2-pre-deployment-checks):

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
sudo -u emucat-deploy git --git-dir=/opt/emucat/repo.git diff --stat <previous> refs/remotes/origin/develop -- deploy/bin deploy/systemd deploy/compose.yaml deploy/docker apps/deployer apps/api/migrations
```

Only `deploy/docker/api.Dockerfile` (and, from before M3, what M3's runbook lists): go on. Then health, memory, **no
operation running** (Admin › Agents, Registrations), and a backup:

```bash
curl -fsS https://emucat-test.dfri.info/api/v1/ready
```

```bash
free -m
```

```bash
sudo /opt/emucat/tooling/bin/emucatctl backup
```

**Test data for both stages.** Note, from Version Information, the size and SHA-256 of the current version's archive
of `486-dos622ita` and of `nt40-3dsmaxr2-maya1` (or the VMs you use instead). Stage 2 creates new versions of them;
these must not change.

### 2.2 Deployment

```bash
sudo /opt/emucat/tooling/bin/emucatctl update
```

Answer `y`. With `EMUCAT_VERIFY=true`, the API image's `verify` stage also runs `deflate-esi` (ESI rules, segment
checks, mutation fuzzing; about a second). No migration. **Do not update the agent yet.**

### 2.3 Post-deployment checks

```bash
sudo docker inspect -f '{{.Name}} {{index .Config.Labels "org.opencontainers.image.revision"}}' emucat-api-1 emucat-web-1
```

```bash
sudo docker ps --filter label=com.docker.compose.project=emucat --format '{{.Names}} {{.Status}}'
```

```bash
curl -fsS https://emucat-test.dfri.info/api/v1/ready
```

Both at `<commit>` and `(healthy)`. The Deflate module is unchanged:

```bash
sudo docker exec emucat-api-1 sha256sum /app/wasm/deflate-index.wasm
```

Expected: `cf3be268926501bdee647dbf627d9093543e41706c82830b766a60b804c4d303`.

### 2.4 Stage 1 acceptance (old archives, new server)

Read-only. Reload with Ctrl+F5 after the update.

| #   | Step                                   | How                                                                                                                    | Expected                                                                                                                                  |
| --- | -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| S1  | Partition table (the reported problem) | Archive Explorer on `nt40-3dsmaxr2-maya1`'s version › `nt40.qcow2.img` › Disk overview                                 | **No scrollbar on the partition table**, horizontal or vertical, at your usual window size; the whole table shows                         |
| S2  | The same, narrower and resized         | Make the window narrower (about 1000 px), then drag the splitter both ways; Dark and Light                             | Still no scrollbar on the table. If the overview is taller than the panel, the **overview** scrolls as a whole, above the status bar      |
| S3  | Hex and back                           | **Hex view**, then **Disk overview**                                                                                   | The same, no scrollbar on the table                                                                                                       |
| S4  | Old archive, legacy path               | The same image                                                                                                         | **Read by: Indexed Deflate**, after **Prepare** as in M3; **Checked: The whole image matched its CRC-32 and sizes.** No "Seek index" fact |
| S5  | M3's Scenario A                        | [M3's runbook, A1–A12](runbook-0064-mars.md#scenario-a-first-the-dos-622-disk-without-an-extension) on `486-dos622ita` | As in M3                                                                                                                                  |
| S6  | Restore with the current agent         | Restore an existing version to a new name (or your usual restore check)                                                | Succeeds as before                                                                                                                        |
| S7  | Logs                                   | `sudo /opt/emucat/tooling/bin/emucatctl logs api --tail 200`                                                           | No errors; no "Seek index" line (no archive has one yet)                                                                                  |

If S1–S3 fail, take a screenshot and the browser's window size, and stop: the layout fix did not hold.

## 3. Stage 2: the Windows agent

### 3.1 The release executable

**Verified build (M4 report, section 10):** `C:\Users\david\emucat-releases\m4\emucat-agent.exe`, built from
`6a4f91f`, 15,806,976 bytes, SHA-256 `23d596e0444fdeadcac7920b712a2411d4910af994b70849a0c1c6f4acef79c1`,
`emucat-agent 0.1.0`. No later commit changes the agent (only documentation and server tests follow), so it is the
M4 agent. Check it before copying it anywhere:

```powershell
Get-FileHash C:\Users\david\emucat-releases\m4\emucat-agent.exe -Algorithm SHA256
```

```powershell
C:\Users\david\emucat-releases\m4\emucat-agent.exe --version
```

The hash must be the one above, and the version `emucat-agent 0.1.0`.

**Telling the M4 agent from the previous one.** Both report `emucat-agent 0.1.0` (`--version`, the Agents page): the
crate version is not changed per milestone, so the version cannot tell them apart. Use the executable's SHA-256 (above;
`Get-FileHash` on the file the agent runs from), and, once it has registered a version, its log: only the M4 agent
writes **"Archive built"** with `seekable_entries`, `restart_points` and `seek_index_bytes`.

To build it again instead, on the Windows workstation, at `<commit>`, from the repository root. **If an agent runs from
`agent\target\release\emucat-agent.exe`** (as on the development workstation), a plain `cargo build --release` cannot
replace it (the file is in use) and must not: build into another directory instead.

```powershell
cd agent
```

```powershell
$env:CARGO_TARGET_DIR = "$env:USERPROFILE\emucat-build\m4"; cargo build --release
```

```powershell
& "$env:CARGO_TARGET_DIR\release\emucat-agent.exe" --version
```

```powershell
Get-FileHash "$env:CARGO_TARGET_DIR\release\emucat-agent.exe" -Algorithm SHA256
```

The version stays `emucat-agent 0.1.0` (the crate version did not change); identify the build by its SHA-256, which the
M4 report records for `<commit>`.

### 3.2 Update (not automatic)

Nothing updates an agent by itself, and nothing here deletes its configuration. On `<agent-pc>`:

1. Make sure no registration, restore, snapshot or clone is running for it (Admin › Agents). Stop the agent: Ctrl+C in
   its window, or stop the service or scheduled task that runs it.
2. Keep the old executable next to the new one:

   ```powershell
   Rename-Item emucat-agent.exe emucat-agent.previous.exe
   ```

   Then copy the new `emucat-agent.exe` in its place, and check that the copy is the verified one (section 3.1):

   ```powershell
   Copy-Item C:\Users\david\emucat-releases\m4\emucat-agent.exe .\emucat-agent.exe
   ```

   ```powershell
   Get-FileHash .\emucat-agent.exe -Algorithm SHA256
   ```

   `agent.toml`, the DPAPI credential, staging, cache and journals are separate files and stay as they are. Do not
   pair again.

3. Check the configuration, unchanged:

   ```powershell
   .\emucat-agent.exe check-config
   ```

4. Start it again (`.\emucat-agent.exe run`, or the service or task). Admin › Agents shows it online.

### 3.3 Stage 2 acceptance (new archives)

| #   | Step                            | How                                                                                                 | Expected                                                                                                                                                                                                                      |
| --- | ------------------------------- | --------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T1  | Register a new version          | A snapshot of `486-dos622ita` (VM stopped), with the M4 agent                                       | Succeeds. The agent's log has **"Archive built"** with `seekable_entries` ≥ 1 and `restart_points` > 0                                                                                                                        |
| T2  | Opens at once                   | Archive Explorer on the new version › `104mb-dos622ita` › Explore                                   | The partitions appear **without "Preparing"**. Disk overview: **Read by: Seekable Deflate**; **Seek index: ESI v1, 25 restart points every 4 MiB, …**; **Checked: Each segment read decoded completely…**; no "built in" time |
| T3  | Browse and read                 | M3's A8 on the new version                                                                          | The same files and contents as on the old version                                                                                                                                                                             |
| T4  | Large image                     | A new version of `nt40-3dsmaxr2-maya1` (or another VM with a deflated image over 64 MiB compressed) | `nt40.qcow2.img` opens at once, no **Prepare**; partitions and NTFS root as on the old version. Note the time to the partitions                                                                                               |
| T5  | Partition table                 | S1–S3 on T4's image                                                                                 | No scrollbar on the table                                                                                                                                                                                                     |
| T6  | Old version still legacy        | The version from before T4                                                                          | Still **Indexed Deflate** with **Prepare**: archives are not migrated                                                                                                                                                         |
| T7  | Restore with the M4 agent       | Restore T1's version to a new name                                                                  | Succeeds; the files match (the restore checks every CRC-32 and SHA-256)                                                                                                                                                       |
| T8  | Restore with the previous agent | Optional, on a second PC or with `emucat-agent.previous.exe` started instead: restore T1's version  | Succeeds: older agents restore M4 archives                                                                                                                                                                                    |
| T9  | Clone                           | VM › Version History › T1's version › **Clone…**                                                    | Succeeds (the server clones). The clone's `104mb-dos622ita` is still **Seekable Deflate**                                                                                                                                     |
| T10 | Server logs                     | `sudo /opt/emucat/tooling/bin/emucatctl logs api --tail 300`                                        | "Disk image opened" with `source: zip-deflated-seekable`, `restartPoints`, `segmentsDecoded`; **no** "Seek index rejected"                                                                                                    |
| T11 | Memory                          | `sudo docker stats --no-stream emucat-api-1` while browsing T4                                      | Under 800 MiB, as in M3                                                                                                                                                                                                       |
| T12 | Old archives unchanged          | Version Information of the versions noted in 2.1                                                    | Same size and SHA-256                                                                                                                                                                                                         |

**If "Seek index rejected" appears** in the logs: the server has stopped using that image's index and reads it through
the legacy path (the overview says why). Nothing is lost. Note the version, and report it with the log line.

### 3.4 Resource acceptance

No limit changed. Seekable reads add, per server: at most 2 segment decodes at once and 32 waiting, each segment 4 MiB
(up to 16 MiB for indexes of very large entries), kept within the **Decoded segments** pool of M3 (32 MiB). An open
seekable disk keeps at most 4 segments. No index is kept in memory for a seekable image (the ESI is in the archive's
directory listing, already cached).

**Reference, measured locally (M4 report, section 8.2).** The production API image under Compose's hardening and its
1 GiB limit, under a combined load heavier than one person browsing, peaked at **314 MiB** of container memory. There
were no OOM events and no restarts, the event-loop p99 was 13 ms, and the container was at 232 MiB after the load. On
MARS, T11's figure should be of the same order. Report anything near 800 MiB with `docker stats` and the API log.

## 4. Rollback

**Server** (no migration, nothing persisted; with no operation running):

```bash
sudo /opt/emucat/tooling/bin/emucatctl rollback-app --to <previous>
```

With M3 back, M4 archives are read through M3's path (preparation), which ignores their index: everything still opens,
after **Prepare**. Forward again with `emucatctl update`.

**Agent** (on `<agent-pc>`, the agent stopped, nothing running for it):

```powershell
Rename-Item emucat-agent.exe emucat-agent.m4.exe
```

```powershell
Rename-Item emucat-agent.previous.exe emucat-agent.exe
```

Then `.\emucat-agent.exe check-config` and start it. Archives the M4 agent wrote stay valid and restorable by the
previous agent; new ones are written without an index again.

## 5. MOON (prospective, not done here)

Do not promote before all of these hold. They are cumulative: M1–M3 are accepted as part of M4's stage 1.

- MARS stage 1 accepted (S1–S7, including M3's Scenario A in S5), then stage 2 accepted (T1–T12), in that order.
- MARS ran stage 2 for at least one ordinary working session with no "Seek index rejected" line and no API restart.
- The pull request from `develop` to `main` is green in CI (TypeScript, both WebAssembly reproducibility jobs, Rust on
  Windows and Linux): CI does not run on pushes to `develop`, so this is its first run on M4.
- A MOON backup (`emucatctl backup`) taken just before.

Then:

1. You promote `develop` to `main` yourself.
2. MOON: section 2.1's checks against `refs/remotes/origin/main` (no operation running, a backup), then
   `emucatctl update`, section 2.3, and S1–S7 on one of MOON's VMs, read-only.
3. Production agents: update them one at a time with section 3.2, each when idle, keeping `emucat-agent.previous.exe`.
   A mixed fleet is supported: until an agent is updated, its archives are read through the legacy path.
4. After the first production agent is updated: T1–T3 and T7 with one VM.
