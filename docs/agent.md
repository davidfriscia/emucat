# Running the agent

For managed 86Box, use the [C1c configuration and lifecycle guide](native-emulation/c1/c1c-implementation.md#windows-configuration).
An installed package is separate from VM state and is acquired at Start; a bound VM never uses an external installation.

Use [Admin → Emulator Library](native-emulation/c1/c1b-r1-mars-rollout.md) for ordinary package operations.
The updated Windows x64 Agent supports the same repository `auto`, `sftp` and `relay` settings as for native VM
archives, with its own operation scope for packages. `emucat-agent emulator-package` remains available for
diagnostic inspection, build, verification, and operator automation.

For private Windows x64 86Box **package** registration (not VM registration, installation or execution),
see the [C1b implementation and command workflow](native-emulation/c1/c1b-implementation.md)
and [owner guide](native-emulation/c1/c1b-mars-rollout.md).

The agent runs on a computer that holds virtual machines. It connects out to your EmuCat server, and never
listens on any port. It reports the VMs it finds when asked, and registers one when an administrator asks. It does not
launch emulators. It changes a VM directory in one case only: a transfer an administrator confirmed, after a verified master
is committed.

## Commands

| Command                                   | What it does                                                                           |
| ----------------------------------------- | -------------------------------------------------------------------------------------- |
| `run`                                     | Connects, and stays connected until stopped. The default                               |
| `pair`, `unpair`                          | Pairs with a server, or removes the local credential                                   |
| `discover`                                | Scans the configured directories and asks VirtualBox, read-only, and prints the report |
| `media-status`                            | Prints what the screenshot queue holds, without connecting                             |
| `cache-status`                            | Prints what the archive cache holds, without connecting                                |
| `launch-check --emulator E --vm NAME`     | Prints the command line the agent would use, and starts nothing                        |
| `import-ova --file PATH --name NAME`      | Imports an existing OVA into the repository as a new VirtualBox master                 |
| `repository-check --repository UUID`      | Tests a configured repository directly                                                 |
| `repository-passphrase --repository UUID` | Stores the passphrase of a repository's key, protected with DPAPI                      |
| `check-config`, `info`                    | Validates the configuration, or prints versions and default paths                      |

## Configuration

Copy [`agent/agent.example.toml`](../agent/agent.example.toml) to the path `emucat-agent info` shows, or pass
`--config`. Command-line options override the environment, and the environment overrides the file.

| Setting                                                     | Environment variable                          | Meaning                                             |
| ----------------------------------------------------------- | --------------------------------------------- | --------------------------------------------------- |
| `[server] api_url`                                          | `EMUCAT_AGENT_API_URL`                        | The server. `https`, or `http` for this PC          |
| `[agent] name`                                              | `EMUCAT_AGENT_NAME`                           | The name to pair under. Default: computer name      |
| `[emulators.86box]`                                         | `EMUCAT_AGENT_86BOX_BASE_PATH`, `_EXECUTABLE` | Base VM directory and executable                    |
| `[emulators.qemu]`                                          | `EMUCAT_AGENT_QEMU_BASE_PATH`, `_EXECUTABLE`  | Base VM directory and executable                    |
| `[platforms.virtualbox] vboxmanage`                         | `EMUCAT_AGENT_VIRTUALBOX_VBOXMANAGE`          | VBoxManage, for [VirtualBox](#virtualbox). Optional |
| `[state] dir`                                               | `EMUCAT_AGENT_STATE_DIR`                      | The agent's own data, including its credential      |
| `[storage] staging_dir`                                     | `EMUCAT_AGENT_STAGING_DIR`                    | Archives being built or downloaded                  |
| `[storage] cache_dir`                                       | `EMUCAT_AGENT_CACHE_DIR`                      | Verified master ZIPs                                |
| `[storage] cache_max_bytes`                                 |                                               | The cache's limit. 20 GiB by default, 0 is off      |
| `[storage] restore_max_files`, `restore_max_expanded_bytes` |                                               | What a restore accepts from an archive              |
| `[logging] level`, `format`                                 | `EMUCAT_AGENT_LOG_LEVEL`, `_FORMAT`           | Filter, and `text` or `json`                        |
| `[repositories."<id>"] transport`                           |                                               | `auto` (default), `sftp` or `relay`: see below      |
| `[transport] sftp_connect_timeout_seconds`                  |                                               | Direct SFTP setup budget, 5 seconds (1–120)         |
| `[transport] mode`                                          |                                               | Optional Agent-wide `auto`, `sftp` or `relay`       |
| `[execution] bring_to_foreground`                           |                                               | Focus newly started native VM windows (default on)  |

**`transport`** ([decision 0055](decisions/0055-server-repository-access.md)) says how the agent reaches that
repository. `auto` uses its own SFTP connection, and only when the repository cannot be reached at all (no route,
refused, timed out) sends and fetches archives through the EmuCat server instead. `sftp` never uses the server.
`relay` never uses SFTP: leave out `host`, `username`, `remote_root`, `private_key_path` and the host keys, which are
then refused. An authentication failure, an unknown or changed host key, a permission or integrity problem is never
sent around through the server. `repository-check` prints which transport it used.

For an Agent that moves between networks, use `[transport].mode = "relay"` or start it with
`.\emucat-agent.exe --config agent.test.toml --transport relay run`. Precedence is **CLI → Agent TOML →
repository TOML**. Omit the Agent setting to preserve the per-repository choice. Explicit `relay`
does not dial SFTP; pairing, server relay enablement, and repository/object authorization still apply.
Explicit `auto` or `sftp` requires direct settings for that repository; a relay-only repository is
not converted to direct SFTP. No server or pairing changes are needed.

The SFTP setup budget covers DNS, all candidate addresses, TCP, SSH handshake and authentication,
SFTP subsystem initialization, and retries/backoff. A failed reachability attempt can fall back
in `auto`; timeouts after reaching the authenticated service are not treated as anonymous reachability
failures. The legacy per-repository `connect_timeout_seconds` continues to apply to the Agent's
HTTPS relay connection, not direct SSH. Established SFTP reads and writes, relay chunks, archive
verification, and transfer/job retries keep their separate limits.

The base directory is the folder that _holds_ the VM folders. It is often not where the emulator is installed, and
the agent never guesses it from the executable's location.

```powershell
.\emucat-agent.exe check-config
```

## Pairing

On the agent's computer:

```powershell
.\emucat-agent.exe pair
```

It prints a code such as `ABCD-2345`, and waits. In the web app, signed in as an administrator:

1. Open **Admin › Agents**, enter the code, and choose **Review**.
2. Check that the name, platform and address are those of the computer you expect.
3. Choose **Approve**.

The agent collects its credential and exits. The code lasts 10 minutes. Then start the agent:

```powershell
.\emucat-agent.exe run
```

It stays connected until stopped, and reconnects by itself. Running it as a Windows service or at login is up to
you for now: the agent does not install itself.

## Credential storage

The credential is encrypted with **Windows DPAPI, scoped to the user running the agent**, and written to
`credential.dpapi` in the state directory. It is never in the configuration file, on the command line, or in a
log. Whatever the log level, the transport libraries that could print request headers stay at `info`.

The credential is tied to the server that issued it. Changing `api_url` does not send it somewhere new: the agent
refuses to start until you pair with the new server.

| What happened                                      | What you see          | What to do                                |
| -------------------------------------------------- | --------------------- | ----------------------------------------- |
| The agent runs under another Windows account       | "cannot be decrypted" | Revoke the old agent, then `pair --force` |
| The state directory was copied to another computer | "cannot be decrypted" | Revoke the old agent, then `pair --force` |
| The Windows profile was reset or damaged           | "cannot be decrypted" | Revoke the old agent, then `pair --force` |
| The state directory was deleted                    | "not paired"          | Revoke the old agent, then `pair`         |
| `api_url` changed                                  | "belongs to …"        | `pair --force`, or put the URL back       |

A credential that cannot be read is reported and left in place, and the agent never pairs again by itself. The
server cannot recover a credential, because it only has a digest. Pairing again always makes a new agent identity,
which you approve like the first.

Windows is the only platform with a store so far. Elsewhere, `pair` and `run` refuse to work rather than falling
back to a plaintext file. macOS Keychain and Linux Secret Service are meant to implement the `CredentialStore`
trait in [`agent/src/credentials.rs`](../agent/src/credentials.rs).

## Revoking

On the agent's page in the web app, choose **Revoke** and confirm. The agent is disconnected immediately, and it
stops with a message saying so. Its credential no longer works. Nothing on its computer changes, and catalog
history is kept.

To use that computer again, run `pair --force` and approve it as a new agent. `unpair` removes the local
credential by itself. It tells the server nothing, so revoke the agent too.

## Discovery

On the agent's page, choose **Discover virtual machines**. To try it without a server:

```powershell
.\emucat-agent.exe discover
```

**A discovered VM is an observation, not a catalog entry.** Nothing is stored, nothing is registered, and nothing
reaches the public catalog until you [register it](#registering-vms). Results last until the next scan of that agent
or the next API restart.

### What counts as a VM

Only **immediate child directories** of a base path are candidates, and the VM's name is exactly the directory's
name.

| Emulator | A candidate's root must contain, as a regular file                                               |
| -------- | ------------------------------------------------------------------------------------------------ |
| 86Box    | `86box.cfg`. An `nvr/` directory is not required                                                 |
| QEMU     | At least one of `run.bat`, `run.cmd`, `run-win.bat`, `run-win.cmd`, `run-mac.sh`, `run-linux.sh` |

Marker names are matched **exactly**, as the [domain rules](domain-model.md#virtual-machine-identity) say, even on
Windows. `RUN.BAT` is not a marker, and is reported as `marker_wrong_case` so that it is easy to spot. Other scripts,
such as `run.sh`, are not markers either. See [decision 0011](decisions/0011-qemu-launcher-markers.md).

### Host compatibility

Each QEMU VM reports all its launchers, and whether one suits the agent's own platform: `run.bat`, `run.cmd`, `run-win.bat` or
`run-win.cmd` on Windows, `run-mac.sh` on macOS, and `run-linux.sh` on Linux. Scripts are only looked at, never executed. 86Box VMs have no
such notion, so the value is `null`.

### Skipped directories

| Reason               | Meaning                                                                      |
| -------------------- | ---------------------------------------------------------------------------- |
| `invalid_name`       | Breaks the [VM name rules](domain-model.md#vm-names). `nameError` says which |
| `missing_marker`     | No marker in its root                                                        |
| `marker_wrong_case`  | A marker is there, with different capitalization                             |
| `reparse_point`      | A symlink, junction or other reparse point, which is never followed          |
| `not_accessible`     | The operating system refused access                                          |
| `vanished`           | It disappeared during the scan                                               |
| `duplicate_identity` | Same name as another VM apart from case. Only on case-sensitive filesystems  |
| `too_many_entries`   | More than 4096 entries in its root                                           |

A name that is not valid is reported, and left alone: it is never normalized or renamed. Loose files in a base path
are not candidates and are not mentioned.

### Security boundaries and limits

- **Read-only.** A scan lists directories and reads metadata. It opens no file, executes nothing, creates nothing,
  and changes nothing. It hashes nothing, and does not parse `86box.cfg`.
- **Inside the base path.** No recursion. Children that are reparse points are never entered, and a linked marker
  does not count. The configured base path itself may be a link, because you chose it. OneDrive placeholders are
  reparse points too, so a VM kept that way is skipped.
- **No paths leave the agent.** Reports hold names only, and a server cannot choose what is scanned.
- **Bounded.** 4096 entries per base path, 4096 per VM root, 256 VMs and 64 skipped entries per report, and a time
  budget of 20 seconds. Reaching a limit marks the report `truncated`, and the web app says it is incomplete.
- **Changing disks are normal.** Something that vanishes mid-scan is reported, not a failure. A missing base
  directory is reported as `base_path_missing`, and is not created. An agent also refuses to _start_ with a
  missing base directory, as `check-config` does.

### VirtualBox

VirtualBox keeps its own list of machines, so nothing is scanned for it, and it has no base path. When
`[platforms.virtualbox]` names `VBoxManage`, each discovery also runs, directly and never through a shell:

1. `VBoxManage --version`, which is shown beside the results;
2. `VBoxManage list vms`, for the UUID and name of every machine registered under the account the agent runs as;
3. `VBoxManage showvminfo <uuid> --machinereadable` for each machine, one at a time, for its guest OS type, state,
   when that last changed, whether it is accessible, its memory and its CPU count.

```toml
[platforms.virtualbox]
vboxmanage = 'C:\Program Files\Oracle\VirtualBox\VBoxManage.exe'
```

- **Every machine VBoxManage shows is in scope.** There is no allowlist: the Windows account the agent runs as is the
  boundary. Run the agent as the account whose VirtualBox machines you collect.
- **Read-only during discovery.** Discovery starts, stops, exports and changes nothing. A machine is always named by
  its UUID, never by its display name, which may hold any characters, and which two machines may share.
- **No paths leave the agent.** The settings files, disk images, logs and shared folders that `showvminfo` prints are
  read past and never reported.
- **Bounded.** Each command has 10 seconds and 1 MiB of output, VirtualBox has 20 seconds in all, alongside the
  directory scan, and a report lists at most 128 machines. Machines not reached in time are listed as
  `not_inspected`, and the report is marked `truncated`.
- **Isolated.** A machine that cannot be inspected is reported with an `error`, and the others still are. If
  VBoxManage is missing or fails, its own `status` says so, and the 86Box and QEMU results are unaffected.
  `check-config` warns about a missing VBoxManage, and does not refuse to start.
- **Never matched by name.** A machine is in the catalog only once an administrator registers it, and is then
  linked to its catalog entry by UUID (see below).

| `state`        | VirtualBox `VMState`                                          |
| -------------- | ------------------------------------------------------------- |
| `powered_off`  | `poweroff`, `teleported`                                      |
| `running`      | `running`, and live snapshots or teleporting                  |
| `paused`       | `paused`, and its variants                                    |
| `saved`        | `saved`, `aborted-saved`                                      |
| `starting`     | `starting`, `restoring`, `teleportingin`                      |
| `stopping`     | `stopping`, `saving`                                          |
| `aborted`      | `aborted`                                                     |
| `stuck`        | `gurumeditation`                                              |
| `busy`         | Taking, restoring or deleting a snapshot offline, `settingup` |
| `inaccessible` | VirtualBox cannot read the machine's settings                 |
| `unknown`      | Anything else. `rawState` keeps what VirtualBox said          |

VBoxManage writes UTF-8 where it can, and the ANSI code page otherwise. A name with characters outside that code page
may reach EmuCat with them replaced. The UUID is unaffected.

#### Registering and running a VirtualBox machine

Registration and execution follow [decision 0045](decisions/0045-virtualbox-masters-and-local-execution.md). The
agent only ever acts on a machine by UUID, and only on what the server asks for:

- **Registration exports a powered-off machine.** The agent checks with `showvminfo` that the machine is
  `poweroff`, runs `VBoxManage export <uuid> --output=<staging>/<operation>.ova --manifest` into its own staging
  directory, checks that the machine did not change meanwhile (same state, same state-change time), hashes the OVA,
  uploads it directly to the repository, verifies its size and SHA-256 there, and publishes it under
  `archives/virtualbox/<vm>/<version>.ova`. The OVA is the archive: there is no ZIP and no manifest of EmuCat's.
  A running, saved, paused or inaccessible machine is refused before anything is exported. The machine itself stays
  registered in VirtualBox, untouched; there is no local copy to remove. Exports have 12 hours.
- **Execution is local only, in place.** The agent runs `VBoxManage startvm <uuid> --type gui`, `controlvm <uuid>
acpipowerbutton` (Shut down, which the guest may ignore) or `controlvm <uuid> poweroff` (Power off, which the web
  app confirms by name). Remote Volatile and Remote Snapshot are refused for VirtualBox machines, and so are
  restore and verification.
- **Snapshots are exports too.** A snapshot of a VirtualBox VM is the same export of its linked, powered-off machine,
  recorded as a new version. VirtualBox's own snapshots are never made or used.
- **Only watched machines.** The server tells the agent which machines are registered to it; a command for any
  other UUID is refused by the agent itself.
- **One poller.** A single task runs `VBoxManage list runningvms` every 15 seconds while a watched machine runs, and
  every 60 seconds otherwise, and `showvminfo` for a machine whose membership changed, for every machine on each
  slow round, and every 2 seconds for two minutes after a command. Absence from `runningvms` is never taken as
  powered off by itself: only `showvminfo` decides the state. Starts and stops from VirtualBox Manager, a script or
  the guest are detected the same way, and the server records them as sessions.
- **No paths leave the agent.** A VBoxManage failure is reported as its `VBOX_E_*`, `E_*` or `NS_ERROR_*` code
  only.

#### Importing, deleting and capturing VirtualBox machines

An agent that can do these says so (`virtualboxManagement`) when it connects; an older one is never asked. They follow
[decision 0046](decisions/0046-virtualbox-management.md):

- **Import creates a new machine and touches nothing else.** The agent checks the name, refuses one VirtualBox
  already has, downloads the OVA to `staging/virtualbox-import-<operation>/<operation>.ova`, checks its size and
  SHA-256, runs `import <ova> --dry-run --vsys=0 --vmname=<name>`, then the import itself (12 hours, not cancellable),
  removes only its own download, and compares VirtualBox's machine list before and after. Exactly one new machine with
  that name is a success. Anything else is reported as failed or uncertain, with every new machine listed; none is
  removed, and nothing is linked automatically.
- **Deletion is VirtualBox's, once.** For a machine the server names by UUID and by the name an administrator typed,
  the agent looks again with `showvminfo`, refuses a machine that is missing, renamed, unreadable or not powered off,
  and then runs `unregistervm <uuid> --delete` once. It never deletes files itself and never repeats the command; a
  machine still listed afterwards is reported as uncertain.
- **Interrupted operations are reconciled, never repeated.** The journal in `state/virtualbox-operations` is marked
  irreversible before the import or deletion command runs. After a restart, an irreversible operation is settled by
  listing or inspecting VirtualBox, and reported as uncertain when that proves nothing.
- **Screenshots** of a watched, running or paused machine use `controlvm <uuid> screenshotpng`. The PNG is
  validated, kept in `state/virtualbox-captures` (at most 8 unpublished), uploaded as a screenshot of the catalog VM,
  and removed once the server acknowledges it.

Test import and deletion against a disposable machine made for the purpose, never against a machine in your
collection.

## Registering VMs

First [set up a repository](repositories.md). Then, on the agent's page, run discovery and choose **Copy to remote** or **Transfer to
remote** on a VM under _not registered yet_. VMs already in the catalog are behind **Show N already registered VMs**, each with a
link to its catalog page; snapshots of those are made from there. A report expires after 15 minutes, or when the agent reconnects,
and then offers nothing until discovery runs again. **Stop the VM first.** The agent builds the archive in `storage.staging_dir`, uploads it directly to the repository, reads it
back and hashes it, and publishes it so that it can never be overwritten. The server then records one private master. Nothing
passes through the server, and a registration carries on while the server is away.

|              | Copy               | Transfer                                                                           |
| ------------ | ------------------ | ---------------------------------------------------------------------------------- |
| The local VM | Stays, unchanged   | Removed, once the master is committed and every check passed                       |
| Screenshots  | Stay, not archived | Pending ones go to the media spool and upload later; never a reason to keep the VM |
| Confirmation | One click          | An explicit checkbox                                                               |

**What a transfer checks before deleting anything:** that the server committed this exact version, that the archive still reads back
correctly from the repository, that the directory is the same one that was archived, that every file still has the same hash, that no
file exists that is not in the archive, and that nothing is in use. Screenshots are not checked: they are not VM state, and any still
waiting for upload are copied to the media spool just before the directory is deleted ([decision 0051](decisions/0051-screenshots-are-not-vm-state.md)). If any of that fails, the VM stays, the
master stays, and the operation is a **partial success** that says what to do. See
[decision 0015](decisions/0015-registration-state-machine.md#transfer).

**What is in an archive:** everything in the VM's directory, with no wrapper directory, including firmware, scripts, nested files and
empty directories, plus `.emucat-manifest.json` as the last entry. Not in it: `screenshots/` for 86Box and root-level `.ppm` files for
QEMU. A symlink, junction or other reparse point inside a VM fails the archive, rather than being skipped. See
[decision 0014](decisions/0014-archive-and-manifest.md), which also explains the limits of archiving something that might be running.

**How files are compressed:** files with the extension of an already compressed format (`.qcow2`, `.vmdk`, `.vdi`,
`.vhdx`, `.chd`, `.zip`, `.7z`, `.gz`, `.jpg`, `.mp4` and the like) are Stored; everything else is Deflated, at level 6,
or level 1 from 256 MiB. Since M4, a Deflated file of 4 MiB or more is written **seekable**
([decision 0065](decisions/0065-seekable-archive-packaging.md)): a full flush every 4 MiB, and an Embedded Seek Index
in its central directory record, so that the server can read any part of a disk image in it without decompressing what
comes before. The archive stays a standard ZIP that any tool, and any earlier agent, extracts as before; it is about
0.05 % larger or smaller. The agent logs `Archive built` with the number of seekable entries and restart points.

**If something is interrupted,** nothing is lost. Staging uses a separate key, so a partial upload can never be taken for an archive.
Restart whichever side stopped. An unfinished registration fails with `agent_restarted`, and you can start again. A published one
continues, and is committed once the server is back. Nothing is deleted by a restart alone. Local journals are in `registrations` in the
state directory, and hold no secrets and no VM contents.

**Where to follow it:** a running registration, and one that ended with a problem on the agent, are under _Needs attention_ on the
agent's page, with their actions. A partial success stays there until it is retried or you choose **Acknowledge** once you have dealt
with it. Everything that ended is under _Recent registrations_, and the complete history, with filters, is on the **Registrations**
page.

## Importing an existing OVA

`import-ova` puts an OVA file you already have into the repository as the master of a **new** VirtualBox catalog VM,
byte for byte. It is for exports you have no machine for any more: backups, downloads, machines deleted long ago. It
follows [decision 0049](decisions/0049-ova-repository-import.md).

```powershell
emucat-agent import-ova --file "D:\VM exports\DOS 6.22.ova" --name "DOS-6.22" --description "MS-DOS 6.22 with Windows 3.11"
```

It is **not** VirtualBox's own import: nothing is imported into VirtualBox, no machine is created, linked or changed,
and the file is only read. To run the VM afterwards, import its master into VirtualBox from the VM's Version History
([Importing, deleting and capturing VirtualBox machines](#importing-deleting-and-capturing-virtualbox-machines)).

| Option                    | What it does                                                                          |
| ------------------------- | ------------------------------------------------------------------------------------- |
| `--file PATH`             | The `.ova` file. Absolute or relative; spaces and non-ASCII names work when quoted    |
| `--name VM-NAME`          | The new catalog VM's name, under the usual [naming rules](decisions/0002-vm-names.md) |
| `--description TEXT`      | Optional plain-text description of the new VM                                         |
| `--dry-run`               | Validates, hashes and asks the server, and reserves, uploads and registers nothing    |
| `--json`                  | One JSON object on standard output for scripts. Progress goes to standard error       |
| `--config`, `--log-level` | As for every command. Logs show warnings only, unless `--log-level` says more         |

**What it needs:** this agent's configuration file, the agent paired (`pair`), and the repository the server has
associated with this agent configured in `[repositories."<uuid>"]`, as for registration. It uses the same credential
and SSH key, and asks for nothing else. `emucat-agent run` may be running or not; the import does not use or disturb
it. The server picks the repository: the agent's associated, enabled one.

**What it does,** in order, printing each step:

1. **Validating**: the file is a regular `.ova` TAR archive, undamaged and complete, with the OVF descriptor first, a
   valid OVF envelope with a virtual system, every referenced file present, safe names only (no `..`, absolute path,
   link or subdirectory), and no XML document type. Nothing is extracted. An archive may end with the usual TAR end
   marker, or exactly after its last file, as some exporters write it; one that stops anywhere else (inside a header,
   a file or its padding) is refused as truncated.
2. **Checking catalog**: the server confirms the agent may import, which repository, and that the name is free.
3. **Hashing**: SHA-256 of the whole file, and each SHA-256 in the manifest checked against its part. A manifest is
   optional; an empty one, or one with only SHA-1 digests, checks nothing, and the summary says so
   (`Manifest: …, with no SHA-256 digest, so no part was checked against it`). These checks prove the archive is
   complete and its parts are what it declares, not that the disk image inside boots: VirtualBox finds that out when
   the master is imported. The file's bytes are uploaded as they are, never rewritten.
4. **Reserving**: the server reserves the name and issues the version and archive key
   `archives/virtualbox/<name>/<version>.ova`.
5. **Uploading**, **Verifying**, **Publishing**: straight to the repository's staging key, read back and hashed there,
   then published under the final key without overwriting anything.
6. **Registering**: the server creates the VM and its master. No snapshot, and no copy on any agent.

**Name conflicts:** a VirtualBox VM of that name, in any case, is refused with exit code 5 before anything is
reserved or uploaded. An existing VM is never replaced or given a new master; to replace one's history, see
[remastering](decisions/0048-master-and-snapshot-lifecycle.md).

**Interruptions:** run **the same command again**. A journal in `state/ova-imports` (no secrets) lets it carry on:
nothing already uploaded or published is sent again, and a registration that already happened is reported, not
repeated. **Ctrl+C** cancels cleanly before registration: the operation is marked cancelled, and what it put in the
repository is removed. A second Ctrl+C exits at once; run the command again to settle. An administrator can also
cancel it on the **Registrations** page, where it appears as an **OVA import**; the command stops within seconds.

| Exit code | Meaning                                                              |
| --------- | -------------------------------------------------------------------- |
| 0         | Imported, or the dry run found nothing wrong                         |
| 1         | Unexpected error                                                     |
| 2         | Invalid argument: name, description, path, missing file              |
| 3         | Not an importable OVA                                                |
| 4         | Agent configuration, pairing, credential or repository authorization |
| 5         | Catalog conflict: the name is taken, or an import of it is under way |
| 6         | Server or repository unavailable. Run the same command again         |
| 130       | Cancelled                                                            |

```powershell
# Check first, without changing anything.
emucat-agent import-ova --file .\win95.ova --name Win95 --dry-run
# A script: read the result and the exit code.
$result = emucat-agent import-ova --file "D:\VMs\OS2 Warp.ova" --name OS2-Warp-4 --json | ConvertFrom-Json
if ($LASTEXITCODE -ne 0) { Write-Error "$($result.error.code): $($result.error.message)" }
```

## Restoring VMs

An administrator restores a registered master from the VM's **Local copies and restore** section (or a version in its Version History), by choosing an agent and confirming. This creates a local copy of the immutable master. It does not start the VM, and it does not change the master.

**What it needs on the agent:** a base path configured for that emulator, local settings for the VM's repository, the agent associated with that repository, and no directory with the VM's name in the base path, in any capitalization. The page says which of these is missing.

**What happens**, all of it on the agent, with the API only told how it is going:

1. It checks the request against its own configuration, and refuses a VM that is already there. It checks free space, for the download and the extracted files together when they share a disk.
2. It looks in the cache. A hit is hashed before it counts, and a bad entry is deleted. Otherwise it downloads the ZIP straight from the repository, over the same SSH connection and with the same host-key checks as registration, into the staging directory.
3. It hashes the file, reads the central directory and the manifest, and checks every entry. It extracts into `.emucat-restoring-{operation}` in the base path, hashing each file as it is written.
4. It renames that directory to the VM's name, which fails rather than replace anything.
5. It reports what it verified, and the server records a verified local copy. The next discovery shows the VM as already registered.

**If it fails** at any point before step 4, nothing has been published, and what it wrote is removed. An existing directory is never touched. The operation says what went wrong, and what to do about it.

**The cache** keeps verified ZIPs in `storage.cache_dir`, named by version UUID and SHA-256. A positive `storage.cache_max_bytes` budget (default 20 GiB) is enforced best-effort at daemon startup and on admission, least recently used first. Zero disables lookup and admission without clearing existing ZIPs. Exact cleanup of retired or deleted archives is still allowed at zero and retries on pinned or temporarily inaccessible entries. Cleanup never targets the managed emulator package library.

`emucat-agent cache-status` shows the configured path, usage and limit. Administrators can request a fresh measurement in **Agent details**; previous observations for an offline Agent are historical, and the server does not persist these measurements across restarts. **Cache usage at restore** in restore details is always historical. For manual maintenance, stop the Agent (including any scheduled restart or second instance), verify the fully resolved `storage.cache_dir`, and remove only the intended ZIPs inside that dedicated directory. Do not delete its state directory, workspaces or emulator packages. Restart the Agent when finished; a future cache miss downloads the archive again.

**After a restart,** a restore in progress is reported as failed and cleaned up, and it is safe to try again. One stopped exactly at the rename is recognized by checking the directory itself: if it is the one that was assembled, it was published. Anything the agent cannot identify is left alone and reported. See decisions [0021](decisions/0021-restore-lifecycle.md),
[0022](decisions/0022-safe-zip-extraction.md), [0023](decisions/0023-atomic-local-publication.md) and [0024](decisions/0024-local-archive-cache.md).

**Any version** can be restored, the master or a snapshot. The restored copy then counts as a copy of that version, and a snapshot made from it is that version's child.

## Snapshots and working copies

A snapshot archives this agent's copy of a registered VM as a new version, exactly as a copy registration does, and never removes anything. The agent refuses one whose parent contradicts what it recorded about the copy (`snapshot_parent_mismatch`). It also refuses, with `snapshot_lineage_unverified`, a copy whose lineage it cannot prove for this very directory: no record, a record from before Milestone 7, or a directory that replaced the one the record was made for. Verifying an unchanged copy records its lineage, after which it can be snapshotted.

The temporary copies of remote sessions, and Milestone 7's manual working copies, are kept in `workspaces` under the state directory, one directory per working copy with the VM inside it and a small `.workspace.json` record beside it, which says what it is for. A working copy is launched only in the mode its purpose names, and a Remote Volatile one is never snapshotted. Nothing else reads or writes there; discovery never sees it, since the state directory is refused inside any base path. A working copy is removed only when the server asks, and only if nothing runs or works on the VM: it is renamed to `.removing-{id}` first, and a removal a crash interrupted finishes on the next start. Delete one by hand only while the agent is stopped. See [the launcher guide](launcher.md#remote-modes).

A restore that replaces the persistent copy extracts the new version into staging, renames the current directory to `.emucat-replaced-{operation}` beside it, renames the new one into place, records its lineage and only then deletes the old one. Each step is journaled: after a crash the agent finishes a swap whose new directory is in place, moves the old directory back if the new one is not, and otherwise leaves both alone and reports it. See [the launcher guide](launcher.md#replacing-a-persistent-copy).

## Cloning a version

An administrator can clone any version of a VM into a new VM ([decision 0052](decisions/0052-vm-clones.md)). Since
[decision 0055](decisions/0055-server-repository-access.md) **the EmuCat server makes every clone itself**, over its
own repository connection, and no agent is involved. The agent still has the code described below, for servers of
earlier releases.

An agent asked by an earlier server downloads the version's archive from the repository into `staging/clone-<operation>/`, refuses it unless
its size and SHA-256 are the ones registered, and writes the clone there: for 86Box and QEMU a new ZIP with every
entry copied as it is (with its seek index, when it has a valid one) and the manifest naming the new VM, checked as a
restore would check it and with every file
decompressed and hashed; for VirtualBox the OVA as it is. It then uploads, verifies and publishes it at the new VM's
own key, exactly as a registration does. It never writes to a VM directory, never touches the source's archive, and
removes its staging directory when it is done. The journal is in `state/clones`.

A ZIP clone needs room for twice the archive in the staging directory while it runs (`insufficient_staging_space`
otherwise). An agent says it can clone with `clones: true` in its registration sync; older agents are never asked.

## Removing local copies and deleting archives

When an administrator removes this agent's persistent copy of a VM, the agent finds it from its own base path, as a plain directory with the VM's name, and checks again that nothing runs or works on it, that it is the version the page showed, and, unless the administrator acknowledged discarding changes, that it matches that version and that every screenshot has reached the server. It then renames it to `.emucat-removing-{operation}` in the same base path, forgets its lineage and manifest, and deletes it; links and junctions inside are removed, never followed. Each step is journaled under `local-removals` in the state directory, so a removal a crash interrupted is resolved on the next start: nothing was removed, or the moved-aside directory is deleted. Files that cannot be deleted yet are retried at each start and connection; the copy is already gone for every purpose. Nothing else is ever deleted from a base path this way.

When an administrator deletes a snapshot, one agent configured for its repository deletes its archive. It derives the archive's key from the VM and version itself, refuses a key that differs and an object of another size, and reports the archive gone only after looking again. A missing archive is reported as such, and a failure is retried by the server. See [decision 0041](decisions/0041-storage-cleanup.md).

## Running and verifying VMs

An administrator can launch a VM the agent holds, stop it, and verify its copy against the master, from **Run and verify** in the VM's General section. The agent builds every command line itself, never runs a batch file, tracks the emulator by its PID and creation time, and refuses to restore, remove or verify a VM while it may be running. Everything is in [the launcher guide](launcher.md).

## Screenshots

While it runs, the agent keeps the screenshots of the VMs it registered on the server, whether or not they are running. It needs nothing
but the `[media]` section's defaults. `emucat-agent media-status` shows what its queue holds. See [the media guide](media.md).

## Troubleshooting

| Symptom                                            | Likely cause and fix                                                                                 |
| -------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| "refusing to send secrets … over unencrypted http" | The server is not on this computer. Use `https`                                                      |
| "this agent is not paired"                         | Run `pair`                                                                                           |
| "already paired"                                   | Deliberately protected. `pair --force` replaces the credential once a new one is issued              |
| "the pairing request expired"                      | Nobody approved in 10 minutes. Run `pair` again                                                      |
| "already completed, but the credential did not…"   | The response was lost. Revoke the unused agent and `pair` again                                      |
| "That pairing code is not valid"                   | Mistyped, or from another server. Check the code the agent printed                                   |
| "Too many attempts" (429)                          | Wrong codes are limited. Wait for the time in `Retry-After`. A restart of the API also clears counts |
| "does not accept this agent's credential"          | Revoked, or the server's database was reset. `pair --force`                                          |
| "another connection … took over"                   | Two copies are running with one credential. Stop one                                                 |
| "different protocol version"                       | Update the agent or the server so that they match                                                    |
| The agent logs "Connection lost; reconnecting"     | The server is down or restarting. It keeps trying, every 60 seconds at most                          |
| Always offline in the web app                      | Is `run` running? Does `api_url` match? Behind a proxy, `/api/v1/agent/ws` must allow WebSockets     |
| A VM is not listed                                 | See **Skipped directories**. It must be a direct child of the base path, with an exact marker        |
| A scan reports `base_path_missing`                 | The configured directory is not there, such as an unplugged drive                                    |
| `result_too_large` or `malformed_result`           | Should not happen with a matching agent. Check that the versions match, and report it                |

`--log-level debug` shows more. Secrets stay out of the logs at every level.

### Registration

| What you see                      | What it means                                                                              | What to do                                                                                              |
| --------------------------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------- |
| `source_in_use`, `cleanup_in_use` | Another program has a file open for writing, probably the emulator                         | Stop the VM, and try again                                                                              |
| `source_changed`                  | A file changed while it was being read                                                     | Stop whatever is writing, and try again                                                                 |
| `source_unsafe`                   | The VM holds a symlink, junction or OneDrive placeholder                                   | Replace it with real files, or make the files available offline                                         |
| `source_invalid`                  | No marker, or a name an archive cannot hold, such as `.emucat-manifest.json`               | Fix what the message says, and run discovery again                                                      |
| `transfer_blocked_media`          | Only from agents older than decision 0051, which waited for screenshots                    | Update the agent, then choose **Retry removal**. See the [media guide](media.md#transfers-and-removals) |
| `insufficient_staging_space`      | The staging disk may be too small. This assumes no compression at all                      | Free up space, or set `storage.staging_dir`                                                             |
| `discovery_stale`                 | The report is too old, or the agent reconnected since                                      | Run discovery again                                                                                     |
| `agent_cannot_register`           | The agent is older than the server                                                         | Update the agent                                                                                        |
| Stuck in **Recording the master** | The server could not commit. The archive is safe, and the agent keeps repeating its report | Check the database. **Retry recording it** also works with the agent away                               |
| **Registered, with a problem**    | The master is safe, but the local files were kept                                          | Follow the guidance shown. If you do not need the files, delete them yourself                           |
| A `.emucat-removing-…` directory  | A removal stopped partway. Discovery reports it as skipped                                 | Its archive is verified in the repository, so it can be deleted by hand                                 |

Problems reaching the repository are in the [repository guide](repositories.md#troubleshooting). The agent's log says more, and
`--log-level debug` adds detail. It never contains a private key, a passphrase or a credential.

### Restoring

| What you see                                      | What it means, and what to do                                                                                                                                             |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `restore_destination_exists`                      | A directory with this name is already in the base path, in some capitalization. It is yours, and was not touched. Move it away if you want to restore here                |
| `local_copy_exists`, when starting                | The server believes this agent holds a copy. If you removed it by hand, run discovery on the agent first, which notices                                                   |
| `agent_cannot_restore`                            | The agent's version predates restoring. Update it                                                                                                                         |
| `restore_integrity_failed`, `hash_mismatch`       | The archive is not what was registered. Nothing was published. Look at the repository's disk, and compare `sha256sum` of the object with the version's hash               |
| `restore_unsafe_archive`                          | The archive holds a path, a link or a special file that cannot be extracted safely. Nothing was created. A registration would not have written this, so find out what did |
| `restore_ambiguous_directory`                     | The agent stopped during publication, and cannot tell what `.emucat-restoring-…` is. It left it alone. Look at it, and delete it by hand if it is not needed              |
| `restore_insufficient_space`                      | The download and the extracted files need room, and this check errs on the side of refusing. Free some, or lower `cache_max_bytes`                                        |
| `restore_destination_unsafe`                      | The base path is a link or a junction, or something replaced a directory during the restore. Use a plain directory                                                        |
| The copy says "not verified"                      | Normal after the agent reconnects. A VM can change while nothing is watching, so verified only lasts until then                                                           |
| The copy says it differs from the master          | Its names or sizes no longer match what was restored, which is expected of a VM that has been used. Nothing happens automatically                                         |
| `.emucat-restoring-…` in discovery's skipped list | An operation is running, or the case above. Discovery never treats it as a VM                                                                                             |

## On-demand QEMU screenshots

The agent journals captures in its managed state directory, independently of VM roots and remote
workspaces. Keep this directory private to the agent account. Eight unpublished/uncertain 64 MiB slots
are reserved; new captures fail explicitly when full. Failed images are retained. The existing media
queue uploads finalized PPMs; five transient attempts per cycle and up to three administrator retries
are supported for captures. Never delete an unpublished spool image to resolve capacity silently.
After restart, complete pending/ready images can recover, but the running VM loses capture capability
because QMP stdio cannot reconnect. Start a new VM session to capture a new frame.
See [decision 0042](decisions/0042-qemu-monitor-capture.md).

For focused Windows lifecycle tests, rebuild the standalone fixture first with
`cargo build --example fake_emulator` from `agent`. Those tests copy `target/debug/examples/fake_emulator.exe`;
an older fixture cannot negotiate the ID-correlated QMP channel. `cargo test --all-targets` can build an
example test harness without refreshing that standalone executable.
