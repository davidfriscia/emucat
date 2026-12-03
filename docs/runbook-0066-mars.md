# Runbook: deploying M5 (decision 0066, VMDK disk images) on MARS, rollback and MOON

M5 makes the server read **VMDK** disk images in Archive Explorer: Stream Optimized (footer- or front-indexed, as in
VirtualBox and VMware OVA exports) and Monolithic Sparse, each with one embedded extent
([decision 0066](decisions/0066-vmdk-disk-image-support.md)). Every other VMDK variant is refused with its reason.
MARS is the test server:

- branch `develop`, at `https://emucat-test.dfri.info`;
- installation root `/opt/emucat`;
- Compose project `emucat`, with containers `emucat-api-1` and `emucat-web-1`.

M5 is an **application-only** update: no agent, no migration, no configuration, no tooling change.

**Stage A first (M5.1).** Do not update MARS until
[Stage A, native Linux acceptance](runbook-m5-1-native-linux-acceptance.md), has passed **on the exact candidate
commit**, and the owner has recorded that decision. Stage A runs the container acceptance and the Linux browser
acceptance on a native Linux host, with no access to MARS's deployment. Everything from section 3 on is **Stage B**: it
is run only after Stage A passes, only for the candidate Stage A accepted, and only by the owner or on the owner's
explicit authorization. If Stage A fails, stop here: MARS stays on what it runs.

Every command below exists in this release's `deploy/bin/emucatctl`, or is a standard Docker, Git or shell command.
Nothing below was run against MARS or MOON from the development environment.

**Placeholders.** `<commit>` is the **final M5.1 candidate that passed Stage A** (the Stage A record names it; the
M5.1 completion report gives the candidate pushed to `develop`), as a full 40-character lowercase commit ID, which
`--expect` requires. Never an earlier M5 release candidate; `<previous>` is what MARS
runs now (`Deployed:` in `emucatctl status`), M4 (`857721e…`) or older.

## 1. What this release changes

`git diff --stat 857721e <commit> -- deploy apps/deployer apps/api/migrations agent apps/web` lists nothing:
no deployment file, deployer, migration, agent or web source changes. `packages/contracts` changes one comment and one
unused constant (`.vmdk` no longer listed as expected to be refused).

| Component                             | Change                                                                                                               | Mandatory | Backward compatible                               |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | --------- | ------------------------------------------------- |
| API image                             | **Code**: the VMDK reader (`disk/formats/vmdk.ts`), the member name passed to it, a policy; three disk fixes (below) | Yes       | Yes. `format: "vmdk"` was already in the contract |
| Web image                             | **None** in its source; rebuilt with the API as usual                                                                | —         | —                                                 |
| Windows agent, protocol, `agent.toml` | **None**. Do not update any agent                                                                                    | —         | —                                                 |
| Database, `app.env`, tooling, Compose | **None**. No migration, no variable, no `emucatctl install`                                                          | —         | —                                                 |
| Deflate module (`deflate-index.wasm`) | **None**: the same bytes as M3 and M4 (VMDK grains use Node's zlib, no WebAssembly)                                  | —         | —                                                 |
| Archives already in repositories      | **None**. Not rewritten; VMDK members that were refused before are now read in place                                 | —         | —                                                 |

**Disk fixes that apply to every format.** The M5 container acceptance found three defects older than M5, which the
release also fixes. They change no route, contract or setting:

- **NTFS worker, cancelled call.** A browse of an NTFS volume given up on while it waited behind another call was still
  sent to the worker; its answer could be served to the next call, and if the worker then stopped the API process ended
  with an unhandled rejection. A call cancelled before it runs is now never sent.
- **NTFS workers freed.** When every NTFS worker was in use, opening another NTFS volume could close an idle FAT or VMDK
  disk, which freed no worker, and refuse with `503 disk_busy`. It now closes the least recently used idle disk that
  holds a worker, and the worker is free at once.
- **Shared disk opening.** Requests for a disk being opened share its opening, which ran under the first request's
  signal: when that request was given up on, the others failed with `408 request_cancelled` (or `502
repository_unreachable`). An opening now ends only when every request waiting for it has gone.

**Lifecycle fixes (M5.1).** An independent review of M5 found three more, fixed in the candidate:

- **VMDK decode owner.** A VMDK read given up on during a cached grain-table lookup could leave its grain decode
  unobserved (an unhandled rejection). It now starts no decode, and every decode is observed.
- **NTFS worker retirement.** A stopped NTFS worker's slot and 128 MiB reservation were freed before its thread had
  exited. They are now held until it has.
- **Disk openings at shutdown.** Closing the Disk Explorer did not wait for disks still being opened, and an opening
  given up on stopped counting toward the disk limit. Both are fixed.

A failed repository connection attempt now logs one `warn` line, "Repository connection attempt did not complete",
with how far it got (TCP, SSH handshake, times, source port), never a key, user name or payload.

## 2. Pre-deployment checks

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

From M4 (`857721e`) this lists **nothing**. If `<previous>` is older than M4, it lists what the earlier runbooks list
([0065](runbook-0065-mars.md), [0064](runbook-0064-mars.md)): stop and follow those first. Then health, memory, **no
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

**Test data.** M5 needs a version whose archive holds a VMDK. A VirtualBox VM registered as an OVA (its disk is
`<name>-disk001.vmdk`) works when that disk is one of decision 0066's profiles, as VirtualBox's Stream Optimized
exports checked so far were; another variant is refused with its reason, which is not a failure of this release. If MARS has none, register one **from a copy** of an exported VM, never from a master: for
example a copy of `Xenix_386.ova`. Note, from Version Information, that version's archive size and SHA-256.

## 3. Deployment (Stage B: only after Stage A passed for `<commit>`)

Future instruction, for the final candidate only. Do not run it before Stage A's record names `<commit>` as accepted:

```bash
sudo /opt/emucat/tooling/bin/emucatctl update --expect <commit>
```

Answer `y`. With `EMUCAT_VERIFY=true`, the API image's `verify` stage runs as in M4. No migration.

## 4. Post-deployment checks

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

Expected: `cf3be268926501bdee647dbf627d9093543e41706c82830b766a60b804c4d303`. The VMDK reader is in the image:

```bash
sudo docker exec emucat-api-1 sh -c 'test -f /app/dist/disk/formats/vmdk.js && echo present'
```

## 5. Acceptance

Read-only. Reload with Ctrl+F5 after the update.

| #   | Step                    | How                                                                                                 | Expected                                                                                                                                                                                         |
| --- | ----------------------- | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| V1  | OVA disk opens          | Archive Explorer on the OVA version › `<name>-disk001.vmdk`                                         | A disk icon and an arrow; **Disk overview**: format **VMDK**, _Variant_ **Stream Optimized**, _Index layout_ **Footer**, _Internal compression_ **zlib**, _Extents_ **One embedded base extent** |
| V2  | Partitions              | Expand it                                                                                           | Its partitions with their filesystems (for Xenix: the FAT boot partition; for Windows XP: NTFS)                                                                                                  |
| V3  | Browse and preview      | Browse a partition; open a text file                                                                | Folders and files as in the guest; the text previews                                                                                                                                             |
| V4  | Download a guest file   | **Download file** on a small file                                                                   | Downloads; the panel says it is not verified (a guest filesystem records no checksum)                                                                                                            |
| V5  | Reopen                  | Close Archive Explorer, open it again, the same disk                                                | Opens again; the second browse of the same folder is immediate                                                                                                                                   |
| V6  | Older formats unchanged | M4's S4 and S5 ([runbook 0065](runbook-0065-mars.md#24-stage-1-acceptance-old-archives-new-server)) | As in M4                                                                                                                                                                                         |
| V7  | Logs                    | `sudo /opt/emucat/tooling/bin/emucatctl logs api --tail 300`                                        | "Disk image opened" with `format: vmdk`, `source: tar-member`; no error lines and no "Repository connection attempt did not complete" warning                                                    |
| V8  | Memory                  | `sudo docker stats --no-stream emucat-api-1` while browsing V3                                      | Under 800 MiB, as in M4                                                                                                                                                                          |
| V9  | Archive unchanged       | Version Information of the version noted in section 2                                               | Same size and SHA-256                                                                                                                                                                            |

**Refusals are expected** for other VMDK variants (split, flat, multi-extent, snapshot or differencing, encrypted):
each says why, and Archive Explorer goes on working. Report any other error with the API log lines around it.

**Resources.** No limit changed. A VMDK adds, per open disk, at most four decoded grains (256 KiB) and its directory
and grain tables, all within the existing disk metadata budget; decodes run two at a time, eight waiting. The M5
report gives the local container measurements under Compose's hardening and its 1 GiB limit.

## 6. Rollback

No migration and nothing persisted, so with no operation running:

```bash
sudo /opt/emucat/tooling/bin/emucatctl rollback-app --to <previous>
```

With M4 back, VMDK disks are refused again as an unsupported format; everything else is unchanged. Forward again with
`emucatctl update`.

## 7. MOON (prospective, not done here)

Do not promote before all of these hold:

- Stage A (M5.1, native Linux) passed on the candidate, then MARS accepted (V1–V9), after M4's acceptance (runbook 0065) if MARS was not yet on M4.
- MARS ran M5 for at least one ordinary working session with no API restart and no unexpected error line.
- The pull request from `develop` to `main` is green in CI (TypeScript, both WebAssembly reproducibility jobs, Rust
  on Windows and Linux).
- A MOON backup (`emucatctl backup`) taken just before.

Then you promote `develop` to `main` yourself, and on MOON run section 2's checks against
`refs/remotes/origin/main`, `emucatctl update`, section 4, and V1–V9 on one OVA version, read-only. No agent is
updated for M5.
