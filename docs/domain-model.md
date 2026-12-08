# Domain model

This is the implemented model. The [approved browser extension](browser-emulation/architecture/03-unified-vm-domain-model.md)
keeps the same native identities and adds a browser-only configuration record without changing native session or version semantics.

The rules here are implemented in [`packages/contracts`](../packages/contracts) and
[`agent/src`](../agent/src), and enforced by the
[database schema](../apps/api/migrations/0001_initial_schema.sql) where possible.

## Virtual machine identity

B1 keeps the composite identity and adds `virtual_machines.execution_model`: `native` (default) for `86box`, `qemu`
and `virtualbox`, or `browser` for private `pcjs`. Existing PK, name collation, metadata, tags and gallery associations
are unchanged. See [ADR 0067](decisions/0067-dual-vm-execution-model.md).

`browser_vms` specializes that same identity one-to-one and references its owner in `users`. Its discriminator FK
rejects native parents. B1 has no production writer: the disposable test fixture inserts both rows atomically,
and readiness rejects orphan browser parents. Only the owner can read the private browser projection; administrator
role does not bypass ownership. Versions, Agent inventory and native sessions cannot attach to a browser VM.

A VM is identified by `(emulator_type, vm_name)`.

- `emulator_type` is `86box`, `qemu`, `virtualbox`, or `pcjs`. PCjs uses the same validated ASCII handle;
  it does not identify a native directory or an Agent-managed machine.
- For `86box` and `qemu`, `vm_name` equals the local directory name. The directory is `BASE_PATH/VM_NAME`,
  with one base path per emulator on each agent.
- For `virtualbox`, `vm_name` is a catalog slug chosen at registration, and the machine is VirtualBox's,
  named by its UUID. The catalog VM owns its versions (OVA exports) and its screenshots. `virtualbox_sources` links
  it to at most one `(agent, machine UUID)`, the machine it runs from now, and one machine is linked to at most one
  VM. The link changes only when an administrator links, relinks or unlinks, never by name and never on a
  disconnection; importing a version creates a new machine that is offered for linking, and deleting a machine from
  VirtualBox unlinks it and keeps every version and screenshot. It runs in place, locally only, and has no restore
  or remote modes. `virtualbox_operations` records imports, deletions and link changes. See decisions
  [0045](decisions/0045-virtualbox-masters-and-local-execution.md) and
  [0046](decisions/0046-virtualbox-management.md).
- The same name under different emulators is two different VMs.
- Identity never changes. Renaming a directory makes it a different VM.
- `display_name` is the catalog title, and can be changed freely. Without one, the title is `vm_name`.

A native VM enters the catalog through agent discovery followed by user registration, an OVA import from an agent's command
line ([0049](decisions/0049-ova-repository-import.md)), or a clone of a version of another VM
([0052](decisions/0052-vm-clones.md), [below](#clones)). A directory is a
candidate when its root contains, as a regular file:

| Emulator | Marker                                                                                           |
| -------- | ------------------------------------------------------------------------------------------------ |
| `86box`  | `86box.cfg`                                                                                      |
| `qemu`   | At least one of `run.bat`, `run.cmd`, `run-win.bat`, `run-win.cmd`, `run-mac.sh`, `run-linux.sh` |

Marker names are matched exactly, on every system. Scripts are never executed. See
[decision 0011](decisions/0011-qemu-launcher-markers.md).

Discovery reports candidates without registering them. A discovered VM is an observation, held in memory, and is
not a catalog entry. A QEMU VM is _compatible_ with a host if it has one of that host's scripts: `run.bat`, `run.cmd`,
`run-win.bat` or `run-win.cmd` on Windows, `run-mac.sh` on macOS, `run-linux.sh` on Linux. See
[the agent guide](agent.md#discovery).

### VM names

A name must work as a directory on Windows, macOS and Linux, and in remote object keys.

| Rule                                                    | Rejects, for example                     | Why                                                 |
| ------------------------------------------------------- | ---------------------------------------- | --------------------------------------------------- |
| At most 64 characters                                   |                                          | Long base paths on Windows; the snapshot suffix     |
| Only ASCII letters, digits, `.`, `_`, `-`, and space    | `a/b`, `C:`, `a*b`, `café`, `Аdmin`      | Separators, reserved punctuation, Unicode ambiguity |
| Starts and ends with a letter or digit                  | `..`, `.hidden`, `-rf`, `name.`, `name ` | Traversal, hidden files, options, Windows stripping |
| No `..`, no consecutive spaces                          | `a..b`, `a  b`                           | Naive traversal checks, visual ambiguity            |
| Not a Windows device name, with or without an extension | `CON`, `nul.txt`, `COM1`, `LPT0`         | These cannot be files on Windows                    |
| Does not end in `_` and twelve digits                   | `foo_202601010000`                       | Would be indistinguishable from a snapshot of `foo` |

Names are **case-insensitive for comparison** and keep their original spelling. `Win98` and `win98` are
one VM, because they would be one directory on Windows and on default macOS volumes. The database has
the same behavior through its collation.

## Versions

Every VM has one immutable **master** and any number of **snapshots**.

- Each version is a **full, standalone archive**. Snapshots are not incremental: the parent records
  origin and is never needed for a restore.
- A snapshot's parent is the version it originated from. Parents can have many children, so history
  can branch. A parent must be a version of the same VM.
- Versions never change after creation, except their optional **title** and **description**, which are plain
  text and can be edited, and two remaster transitions ([decision 0048](decisions/0048-master-and-snapshot-lifecycle.md)):
  a snapshot **promoted** to master loses its parent and records when and from which parent it was promoted, and
  the master it replaces is **retired**. Archive, hash, size and creation time never change.
- A **remaster** makes a new starting point: promoting a snapshot keeps it and its descendants, chosen by lineage
  only, and removes everything else; remastering from a local copy exports a new master and replaces the whole
  history once it is uploaded and verified. Removed versions' archives are deleted afterwards, by exact key.

```
master ──▶ snapshot A ──▶ snapshot C
   └─────▶ snapshot B
```

### Identifiers and names

| Concept       | Example                                | Purpose                  | Unique? |
| ------------- | -------------------------------------- | ------------------------ | ------- |
| Version ID    | `018f47a0-7c2b-4f7e-9a3d-1b2c3d4e5f60` | The identity (UUID)      | Yes     |
| Snapshot name | `Win98_202601311530`                   | Label for people         | **No**  |
| Archive key   | `archives/qemu/win98/<version id>.zip` | Location in a repository | Yes     |

A snapshot name is `VM_NAME_YYYYMMDDhhmm` in UTC. Two snapshots within the same minute share a name, so
nothing may use it as a key. Archive keys are derived from the ID so that they can never collide.

## Agents

An agent is created when it collects its credential after an administrator approved its pairing request. See the
[protocol](protocol.md#pairing). Revoking keeps the row, because catalog history refers to it, and removes the
credential's digest. Re-pairing makes a new agent, so a revoked identity never returns.

Online or offline is not stored. It is whether this API process holds a live connection on which the agent has said
hello. `last_connected_at` and `last_seen_at` are stored.

## Local agent state

For each VM it holds, an agent tracks:

| Field                                  | Meaning                                |
| -------------------------------------- | -------------------------------------- |
| `emulatorType`, `vmName`               | VM identity                            |
| `localSourceVersionId`                 | The version the local copy came from   |
| `executionState`                       | See below                              |
| `contentStatus`                        | `unverified`, `verified` or `modified` |
| `lastVerifiedAt`, `lastVerifiedSha256` | The last content verification          |
| `pendingOperations`                    | Operations queued or in progress       |

`contentStatus` starts as `unverified`. A cached VM may change while its agent is offline, so
`isLocalContentTrusted` only accepts a verification made since the agent's latest connection.

Registration sets the first of these: a copy makes the master the VM's local source version, as `idle` and `verified`. A
completed transfer leaves `absent`, with no source version. A transfer whose local cleanup failed leaves `error` and
`unverified`. `lastVerifiedSha256` is the manifest's hash, since that is what describes a local copy.

A **restore** sets the same fields a copy does, because it means the same thing: this directory came from this master, and was verified at this moment. After that:

| What is known                                     | `executionState`    | `contentStatus` | How it is known                                   |
| ------------------------------------------------- | ------------------- | --------------- | ------------------------------------------------- |
| A registered master, and no local copy here       | No row, or `absent` |                 | Registration, or a discovery that did not find it |
| A verified local copy, as of a moment             | `idle`              | `verified`      | A restore or a copy that just finished            |
| A local copy, not checked since it last connected | `idle` or `unknown` | `unverified`    | The next connection, or a discovery that found it |
| A local copy that differs from what was restored  | `idle`              | `modified`      | Names or sizes differ from its manifest           |

Nothing is ever reported as unchanged without having been verified. See [decision 0021](decisions/0021-restore-lifecycle.md#local-state).

The rest are declared for future use, with no behavior yet:

- **Execution states:** `unknown`, `absent`, `idle`, `downloading`, `extracting`, `verifying`,
  `starting`, `running`, `stopping`, `archiving`, `uploading`, `error`.
- **Operation types:** `discover_vms`, `register_vm`, `download_version`, `verify_content`, `launch_vm`,
  `stop_vm`, `create_snapshot`, `upload_snapshot`, `upload_media`, `remove_local_copy`.
- **Operation states:** `queued`, `running`, `succeeded`, `failed`, `cancelled`.

## Media

Media are independent of VM archives and versions.

| Emulator | Watched                                              | Excluded from archives              |
| -------- | ---------------------------------------------------- | ----------------------------------- |
| `86box`  | Supported images anywhere in the `screenshots/` tree | The entire `screenshots/` directory |
| `qemu`   | `.ppm` files in the VM root                          | `.ppm` files in the VM root         |

Files elsewhere, such as a `.ppm` in a subdirectory, are ordinary VM content. Matching ignores case, so
a media file cannot end up in an archive because of how a host spelled its name.

The agent uploads the original over authenticated HTTP(S). The server validates it from its bytes, keeps it unchanged, and makes a
full-resolution JPEG and a thumbnail with its longest side at about 400 pixels. A row in `vm_media` holds the original's hash,
filename, type, size, dimensions and the storage keys of all three, and is unique per VM and content hash. Files never live in the
database, and a screenshot can never create a VM. See [the media guide](media.md).

Each VM's screenshots have an administrator's order (`sort_order`), and a deleted screenshot's bytes are remembered per VM
(`vm_media_suppressions`) so that the agent, which still has the file, cannot bring it back. See
[decision 0050](decisions/0050-media-order-deletion-and-tags.md).

## Tags

A tag is a short label from one central catalog, reused by VMs, versions (masters and snapshots) and screenshots. It is
stored without `#` and always shown with one: `#retro`, `#windows-95`.

| Rule        | What it means                                                                                            |
| ----------- | -------------------------------------------------------------------------------------------------------- |
| Normalized  | NFKC; surrounding whitespace and leading `#` removed; inner whitespace becomes `-`                       |
| Unique      | Ignoring case: `Retro`, `retro` and `#RETRO` are one tag, shown as first typed                           |
| Shape       | 1 to 48 characters: a letter or digit, then letters, digits, marks, `.`, `_`, `+` or `-`                 |
| Per entity  | At most 32 tags on one VM, version or screenshot                                                         |
| Independent | Never inherited: a snapshot's tags are not its parent's or its VM's, and a screenshot's are not its VM's |

`normalizeTagInput` in `@emucat/contracts` is the one implementation, used by the browser and the API.

| Entity     | Table             | Public                                   | Goes away with                            |
| ---------- | ----------------- | ---------------------------------------- | ----------------------------------------- |
| VM         | `vm_tags`         | While the VM is public                   | Nothing (VMs are not removed)             |
| Version    | `vm_version_tags` | Never: version history is administrative | Nothing; a deleted version stops counting |
| Screenshot | `vm_media_tags`   | While its VM is public                   | The screenshot, when it is deleted        |

A promoted snapshot is the same version, and keeps its tags. Search finds a VM through its own tags, its screenshots' tags
and, for administrators, its live versions' tags, without giving the VM those tags. `#name` matches one tag exactly; plain
text matches any tag that contains it.

## Repositories

A repository stores version archives. Agents reach it directly. `ArchiveRepository`, in the agent, is the
provider-independent interface: `health_check`, `stat`, `upload`, `download`, `verify`, `publish` and `delete`, with
`SftpArchiveRepository` as its one implementation. Archives are immutable: an upload can only write to a staging key, and
publishing can never replace an object. See [decision 0012](decisions/0012-direct-agent-repository.md).

The `repositories` table holds connection details and no secrets. `agent_repositories` says which agents may use which
repository, and holds each one's last health check. Private keys stay on the agents. There is one active SSH repository for
now, which a unique index enforces. See [the repository guide](repositories.md).

## Registration

Registration turns a discovered VM into a catalog entry with a master version. An administrator asks for it explicitly: nothing
registers automatically, and the new entry is private. **Copy** keeps the local VM. **Transfer** removes it, once a verified
master is committed and every local check has passed again.

A `registration_operations` row is the durable record of one attempt, kept after it ends. It is bound to the administrator, the
agent, the VM's identity, the repository, the mode, and a version UUID and archive key issued when it is created. Its states
are in [decision 0015](decisions/0015-registration-state-machine.md). A failed attempt owns nothing: trying again is a new
operation, with a new version UUID.

Operations are never deleted. Whether one still needs an administrator is `attention_marker`: set while it runs, and for a
`partial_success` until someone acknowledges it (`acknowledged_at`, `acknowledged_by_user_id`). Everything else is history, listed
newest first with keyset pagination. See [decision 0043](decisions/0043-registration-history-and-discovery-page.md).

An archive is a complete standalone ZIP of the VM's directory, ending with a deterministic manifest. Media are excluded. See
[decision 0014](decisions/0014-archive-and-manifest.md).

## Restore

An operation restores one immutable version, the master or any snapshot, onto one agent. It holds the operation's UUID, the VM's identity, the version's UUID, the repository's and the agent's UUIDs, the administrator who asked, its state and its
progress, and it keeps the archive's key, size and hash as they were when it was created. The destination is not in the request: the agent derives it from its own base path, as `{base_path}/{vm_name}`, or for a working copy from its state directory.
See [decision 0021](decisions/0021-restore-lifecycle.md).

## Snapshots

A snapshot is a `registration_operations` row with `mode = 'snapshot'`, naming its parent and its label, which commits one `vm_versions` row with `kind = 'snapshot'`. Its parent is the version the archived files came from: the agent's `local_source_version_id`, or a working copy's `source_version_id`. A commit moves that source to the new snapshot. See [decision 0037](decisions/0037-snapshots-as-registrations.md).

## Remasters

A `vm_remaster_operations` row is one remaster of a VM: `kind` `snapshot` (a promotion) or `local_copy`, `state`
`exporting` (local copies only, until the new master commits), `cleaning`, `completed` or `failed`, the revision of the
history it was confirmed against, the previous and new masters, and for a local copy its agent and registration
(`mode = 'remaster'`). Its deletion manifest is the `vm_version_deletions` rows that name it. At most one is
`exporting` per VM. See [decision 0048](decisions/0048-master-and-snapshot-lifecycle.md).

## Clones

A clone is a new VM whose master is the exact content of one version (master or snapshot) of another VM of the same
emulator type. It is a `registration_operations` row with `mode = 'clone'` for the **new** VM, which reserves the name
(ignoring case) while it runs, and copies what the source was as values (`clone_source_*`, never foreign keys). An agent
downloads the source archive, writes it again under the new identity (a ZIP's manifest names the VM, so its entries
are copied and its manifest rewritten; an OVA is copied as it is), verifies it and publishes it at the new VM's own
key. The commit creates the VM (private), its master, and one `vm_clone_provenance` row.

A clone shares nothing operational with its source: no archive, version, tag, screenshot, note, session, agent state
or link. `vm_clone_provenance` records the source VM's name and title, the source version's ID, kind, snapshot name and
title, who cloned it and when. It refers only to the clone (and is deleted with it), so it stays readable after the
source is gone. See [decision 0052](decisions/0052-vm-clones.md).

## Notes

Each VM has at most one Markdown notes file, `NOTES_PATH/<emulator>/<vm name>/<vm name> - notes.md`, in the registered
spelling of the identity. The file is the only copy: no table holds notes, and a missing file is empty notes. Notes
belong to the identity, so no version operation touches them, and a clone starts with none. Administrators only. See
[decision 0053](decisions/0053-vm-notes.md).

## Working copies

A `vm_workspaces` row is a working copy of one VM on one agent, with a `purpose`: `remote_volatile` or `remote_snapshot` for a remote session, or `manual` for one prepared by hand in Milestone 7. A remote session moves through `preparing`, `ready`, `running`, then `held` when its emulator was not accounted for, `publishing` and `publish_failed` for Remote Snapshot, `discarding`, and ends `discarded`, `failed` or `lost`; manual ones keep their old lifecycle. It records the version chosen (`base_version_id`, a Remote Snapshot's parent), its session, its current publication attempt and their count, the version it published, and when an administrator abandoned it. Restores, snapshots and sessions that concern it name it. A restore that replaced a persistent copy records `replace_existing`, the version replaced and whether local changes were discarded. See decisions [0038](decisions/0038-remote-snapshot-working-copies.md) and [0040](decisions/0040-temporary-remote-sessions.md).

## Database tables

| Table                     | Holds                                    | Key                                         |
| ------------------------- | ---------------------------------------- | ------------------------------------------- |
| `users`                   | Accounts. None are seeded.               | `id`                                        |
| `user_sessions`           | Browser sessions, as token digests       | `id`                                        |
| `agents`                  | Paired agents, as credential digests     | `id`                                        |
| `repositories`            | Archive storage locations                | `id`                                        |
| `virtual_machines`        | Registered VMs                           | `(emulator_type, vm_name)`                  |
| `vm_versions`             | Masters and snapshots                    | `id`                                        |
| `agent_vm_state`          | Each agent's view of its local copy      | `(agent_id, emulator_type, vm_name)`        |
| `vm_sessions`             | Runs of a VM on an agent                 | `id`                                        |
| `vm_media`                | Media metadata, and the gallery order    | `id`                                        |
| `vm_media_suppressions`   | Deleted screenshots' bytes, per VM       | `(emulator_type, vm_name, original_sha256)` |
| `tags`                    | The central tag catalog                  | `id`; unique `normalized_name`              |
| `vm_tags`                 | VMs' tags                                | `(emulator_type, vm_name, tag_id)`          |
| `vm_version_tags`         | Masters' and snapshots' tags             | `(version_id, tag_id)`                      |
| `vm_media_tags`           | Screenshots' tags                        | `(media_id, tag_id)`                        |
| `agent_pairing_requests`  | Pairing requests, as digests             | `id`                                        |
| `agent_repositories`      | Which agents may use which repository    | `(agent_id, repository_id)`                 |
| `registration_operations` | Registrations, kept after they end       | `id`                                        |
| `restore_operations`      | Restores, kept after they end            | `id`                                        |
| `vm_workspaces`           | Remote sessions and working copies       | `id`                                        |
| `vm_version_deletions`    | Versions being deleted, and deleted      | `version_id`                                |
| `vm_remaster_operations`  | Remasters, kept after they end           | `id`                                        |
| `vm_clone_provenance`     | Where a cloned VM came from, as text     | `(emulator_type, vm_name)`                  |
| `system_bootstrap`        | That first-run setup has happened        | `id`, always 1                              |
| `schema_migrations`       | Migration history, managed by the runner | `version`                                   |

The view `public_catalog_card_media` is the public read path for card images.
