# C1a — Target architecture

**Status:** Owner-accepted C1a assessment, consolidated at C1b authorization. Later-milestone sections remain design, not implementation authorization. Baseline and evidence: [current state](c1a-current-state-assessment.md). Existing-VM transition: [migration strategy](c1a-migration-strategy.md). Delivery gates: [roadmap](c1a-implementation-roadmap.md).

## 1. Boundaries and invariants

- The **private, administrator-only Emulator Library** holds complete, immutable Windows 86Box packages. The package is the unit of identity, distribution and verification. Neither the Browser Firmware Library nor a new ROM service participates. Do not fetch releases or ROMs automatically, bundle them with EmuCat releases, or disclose them through public catalog routes. Follow [ADR 0071](../../decisions/0071-separate-technical-development-and-licensing.md): inventory and record technical provenance; do not infer rights or collect generic attestations.
- Each managed 86Box VM has exactly one fixed binding. Master, promoted master and every snapshot resolve the package through the VM identity. No `latest` lookup, rebinding, per-snapshot binding or package revision graph. Native archive format, bytes, identity, version graph and restoration remain independent of emulator package management. This is additive to [ADRs 0014](../../decisions/0014-archive-and-manifest.md), [0048](../../decisions/0048-master-and-snapshot-lifecycle.md) and [0067](../../decisions/0067-dual-vm-execution-model.md).
- The API authorizes and coordinates; the Windows Agent builds the native command and chooses its own absolute paths. Package bytes move directly from Agent to repository and back over SFTP. Unlike the permitted **VM archive** fallback in [ADR 0055](../../decisions/0055-server-repository-access.md), packages **never** use application HTTP relay; a relay-only Agent cannot acquire one remotely. Its behavior for existing VM archives remains unchanged. Record the package-specific policy in the C1b ADR, not a change to the existing VM transport policy.

## 2. Package v1 and repository (A05–A06)

Use ordinary ZIP (Stored/Deflate; use existing supported ZIP64 reader semantics where necessary, not a custom compression/index format). Use an exact root `emulator-package.json` and one `payload/` tree:

```text
emulator-package.json
payload/86Box.exe
payload/<approved adjacent DLLs and notices>
payload/roms/<original ROM and asset tree>
```

In v1 require the executable and base ROM tree above and preserve any approved relative layout within `payload/`. Do not invent a separate asset search path for 4.2.1; e.g. icons within `roms/icons` remain there. Permit other assets only with a documented native lookup location and a tested import rule. The canonical UTF-8 manifest contains format version, emulator ID, verified PE architecture, executable product version (or explicit operator-supplied version and separate evidence if metadata is absent), relative executable and ROM roots, and a sorted inventory of every payload file with relative path, byte length and SHA-256. No clock, workstation path, mutable label, database ID or outer ZIP hash in this manifest. Preserve exact file bytes, case and path; include meaningful empty directories if needed, otherwise forbid empty directory entries from affecting identity. Specify length/path normalization and canonical encoding once, with cross-language fixtures. Version labels such as `4.2.1` and an admin label such as `owner baseline` are not identifiers. Record display variant and optional provenance outside the ZIP.

The first 4.2.1 package includes `86Box.exe`, both adjacent DLLs (`discord_game_sdk.dll` and `gsdll64.dll`), the entire ROM collection, its assets and relevant notices. Do not remove optional components to optimize size. This is an exact-input decision, not a statement that every feature works on a clean Windows host.

| Value | Meaning |
|---|---|
| `packageId` | Lowercase SHA-256 of the canonical manifest; binds exact runtime metadata and payload inventory. Same version with different ROMs or DLLs is a different ID. Container repacking alone does not create a new logical package. |
| `archiveSha256`, `archiveSizeBytes` | SHA-256 and exact length of the **one** ZIP published for that ID. A duplicate with the same manifest but different transport bytes resolves to the already registered archive; do not overwrite or treat its ZIP hash as the canonical archive hash. |
| `expandedSizeBytes`, file count | Derived from the validated payload, with archive/container overhead separately bounded for admission. These are measurements, not limits supplied by an uploader. |

Use the ZIP central-directory limits, Windows path/reparse checks, streaming CRC and file SHA validation, atomic same-volume publication and disk-space checks from `zip_directory.rs`, `extraction.rs`, `packaging.rs` and `filesystem.rs`. Extract generic primitives rather than weakening the VM-specific `inspect_archive` / `ArchiveExpectation` or using the VM manifest. Reject an unknown format, member/case or file/directory collisions, unsafe path or link, incomplete inventory, excess bytes/files/path length, unexpected executable/architecture, and discrepancies between the authoritative manifest and ZIP entries. No partial extraction is runnable. Test the final path length against the emulator and Windows, not only the ZIP reader. Set separate finite package caps (provisional starting point: 1 GiB compressed, 2 GiB expanded, 10,000 files, 4 MiB manifest; measure and approve before shipping). Accept only operator-selected, trusted inputs; an archive hash is not publisher trust or a signature.

Keep the existing configured SFTP repository UUID and root. Proposed relative keys:

```text
archives/<emulator>/<vm-name>/<version-id>.zip          # unchanged
archives/.staging/<operation-id>.part                  # unchanged (VM staging)
emulator-packages/86box/<package-id>.zip
emulator-packages/.staging/<operation-id>.part
```

`RepositoryKey::new` already permits these fixed segments; `is_staging()` and upload/publish guards do not. Add exact, typed, scope-specific staging/final keys derived and rechecked at both ends; do not broaden them into arbitrary path access. Use `ArchiveRepository::{stat,free_space,upload,verify,publish,download,delete}`, `SftpArchiveRepository`, strict host keys, bounded progress and cancellation. The current direct implementation replaces an owned unfinished `.part` on retry and restarts failed downloads; keep that, with bounded retries for transient errors, rather than adding resumption now. Reuse typed errors and no-replace publication; do not fall back on auth/host-key/integrity errors or try HTTP on connection failure. Package inventory is the paginated DB catalog, not a recursive SFTP scan. For reconciliation check known operation keys and catalog keys by exact stat/verification; consider a separately bounded owner census for unknown orphans, not runtime auto-adoption or GC.

Reserve ID/idempotency and expected size/digest before publishing. Agent verifies the staged ZIP by SFTP read-back, publishes without replacement, verifies final identity if success is ambiguous, then reports; API checks Agent, operation, keys and expected result, commits metadata and acknowledges. Reconcile lost acknowledgements and crashes using the same operation and exactly matched final bytes. A missing/mismatched final object for a ready row is an integrity incident: refuse new acquisition, report it, and restore the exact object from backup; do not silently substitute another package or invalidate a running process. An orphan is not visible as ready. Never delete an unclassified conflicting key. For deletion, lock the package row, check no VM bindings and no in-flight imports/bindings/migrations or transfers, mark `deleting`, then perform exact-key idempotent SFTP removal via an authorized Agent. A failed removal stays pending and non-selectable until reconciled. Keep a minimal deleted-ID receipt with the exact archive identity so an old grant cannot acquire it, and a later reintroduction requires explicit restoration of identical bytes, not replacement under that ID. Use backup coordination in the [migration strategy](c1a-migration-strategy.md#3-rollout-and-recovery-a14).

## 3. Data and control-plane surface (A07)

| Scope | Proposed minimum |
|---|---|
| MariaDB package catalog | `emulator_packages`: `package_id`, emulator (`86box`), version, architecture, format, variant label/provenance, repository ID with FK, immutable exact key, archive hash/size, expanded size/count, creation actor/time and lifecycle state. One physical object per ID in an environment; no replica or automatic relocation feature. |
| Binding | Nullable `virtual_machines.emulator_package_id` with restrictive FK and 86Box-only constraint. `NULL` means transitional external for 86Box, not “resolve default”; other native types stay `NULL`. New managed registration commits VM, master and package together. Authorize one audited `NULL → ID` path for existing 86Box records; refuse any `ID → anything` in application and enforce write-once at the DB boundary. Lock package admission against deletion. No table keyed by `versionId`. |
| Durable operation state | Hold request/operation identity, authorized Agent, kind/phase, object expectations, result/error and timestamps for import/delete. Use existing registration operation patterns, not VM rows for packages. C1d needs a durable migration operation/reservation until the destination commits. Neither an unreviewed working directory nor an unfinished package is a catalog entry. |
| Agent-only | Observed availability, progress, checks, local paths, pins, tombstone/cleanup journal and session roots; expose status on demand through bounded, paginated Agent reports. Offline or stale is **unknown**, never available or absent inferred from an old report. API may keep ephemeral presence/operation progress, not an authoritative SQL local inventory. |
| Provenance | Reuse `vm_clone_provenance` and its shape: source emulator/VM (implicit type is 86Box), version ID, kind, descriptive labels, operation, actor/time captured as values before copying. No FK to source VM, version or package, no live dependency. Display **Clone of**; optional navigation only if the matching source still exists and is visible, not to an unrelated reused name. |

Proposed private API surface under `/api/v1/admin`: `GET /emulator-packages`, `GET /emulator-packages/:id` (associated VMs, paginated), import/delete operation endpoints and status; agent-scoped inventory, download and local removal actions. Existing registration options and execution options add package choice/binding, readiness and concrete refusal reasons. Start requests select Agent, state/mode and emulator persistence, **not** package ID for an existing VM. Add a dedicated migration action under the exact version, with target package, destination name, Agent and request ID, followed by preview/approve/cancel/retry. Do not make a generic writable VM binding field or accept workstation paths, commands or arguments in these APIs.

Keep Agent protocol v1. Extend Zod and Rust fixtures together; gate new typed messages and payloads behind explicit capabilities (catalog import, managed launch, volatile package execution/migration as they ship). Carry exact IDs, repository UUID, sizes/digests, compatibility, bounded summaries, operation receipts and refusals, never archive bytes, full file inventories or absolute paths. Derive and validate package keys locally. Do not send expanded fields to agents that strictly decode only old shapes; use capability-gated additions or dedicated messages. Make checks in both the API and Agent and on reconnect; stale capabilities never authorize a fallback launch. Restore and verify of VM archive bytes remain package-agnostic for mixed fleets.

## 4. Agent configuration and registration (A02, A08)

Keep `[emulators.86box]` for local VM discovery and persistent restores, and split package placement from discovery. Recommended defaults when managed 86Box is enabled: VM base `%LOCALAPPDATA%\EmuCat\agent\vms\86box` (or `state.dir\vms\86box`), installed packages `<state-dir>\emulator-packages\86box`, sessions `%TEMP%\EmuCat\sessions\<per-Agent namespace>\<session-id>`. `%...%` here describes defaults resolved by the Agent; it is not TOML string interpolation. Keep existing storage staging/cache settings for VM archives. Store the journals for new temporary runs under durable Agent state; old workspaces defaulting to the state volume remain recoverable in place. Host temp directories can be purged by Windows or utilities: when a user requested publication, move the stopped VM state from the session directory to an Agent recovery area on durable storage before attempting upload. Any move across volumes must copy/verify/switch in a journaled sequence; keep the old copy until the new one is proven and retain it if promotion fails. Unsaved running state cannot survive an external purge or disk failure; expose this explicitly and let the owner select a normal temporary root with suitable retention.

Proposed minimal fully operational 86Box-only installation (all paths and IDs in examples are placeholders):

```toml
[server]
api_url = "https://emucat.example.test"

[emulators.86box]
mode = "managed"

[repositories."11111111-2222-4333-8444-555555555555"]
kind = "sftp"
transport = "sftp"
host = "repository.example.test"
username = "emucat-agent"
remote_root = "/emucat"
private_key_path = 'C:\Keys\emucat_ed25519'
known_hosts_path = 'C:\Keys\known_hosts'
```

Proposed mixed workstation with optional placement overrides:

```toml
[server]
api_url = "https://emucat.example.test"

[emulators.86box]
mode = "managed"
base_path = 'D:\EmuCat\86box-vms'
packages_dir = 'D:\EmuCat\packages\86box'
sessions_dir = 'E:\EmuCat\temporary-runs'

[emulators.qemu]
base_path = 'D:\EmuCat\qemu-vms'
executable = 'C:\Program Files\qemu\qemu-system-x86_64.exe'

[platforms.virtualbox]
vboxmanage = 'C:\Program Files\Oracle\VirtualBox\VBoxManage.exe'

[repositories."11111111-2222-4333-8444-555555555555"]
kind = "sftp"
transport = "auto"
host = "repository.example.test"
username = "emucat-agent"
remote_root = "/emucat"
private_key_path = 'C:\Keys\emucat_ed25519'
known_hosts_path = 'C:\Keys\known_hosts'
```

`auto` in the mixed example still permits VM archive relay only; package operations explicitly require direct SFTP. The persistent package root and scratch root must be private, absolute, disjoint from all discovery roots and existing user/installation trees, validated for reparse points, containment, writability, capacity and path length. Apply existing precedence to applicable overrides. Keep loading old TOML and env settings during rollout: an existing 86Box pair with no mode is implicit `external`, valid only for unbound 86Box VMs during transition. Explicit `managed` plus a legacy configured executable (including an environment override) is an actionable conflict, not a shadow fallback. Old binaries cannot parse the new strict TOML: retain an external-format rollback copy and leave QEMU/VirtualBox sections untouched. Retire External Emulator after the small fleet is reconciled and a separate compatibility decision, not a permanent second 86Box product. Pairing, DPAPI, transport setup, host checks and credentials stay unchanged. `info` / `validate-config` report roots and capability without looking for a system 86Box. A paired Agent can use managed 86Box with zero installed packages; discover VM folders by markers, not by exe availability. Restore into a persistent base can create its managed default safely on demand; install/setup may pre-create it but does not need to copy an executable.

**Directory import first.** On the Windows Agent, use an owner-run local command to select the source directory (no browser input of trusted filesystem paths), create a bounded, read-only inventory, identify exact PE version/architecture and dependencies, show default exclusions and explain unexpected files. Let the owner review an explicit path list before packaging; do not archive the whole folder blindly. Reject VM configs, state, disk images, screenshot roots, logs, linked/special paths and missing mandatory runtime entries. Freeze the reviewed content via file identity/size/hash, build in local staging, and reject if source changes during build. Publish via the above operation and show its receipt in Emulator Library. Pair the command to the approved administrator operation and Agent using existing identity/operation patterns (`import-ova` is UX precedent, not a schema to copy). A local dry run never uploads; nothing is removed from the original directory. Mark imported **content verified**, not all hardware and assets qualified. Import of manually prepared ZIPs is deferred.

## 5. Local lifecycle and execution (A09–A10)

On inventory, inspect only Agent-owned package IDs, completion markers and the expected archive/manifest identity. Treat any unexpected contents as unavailable until verified. On download, deduplicate per ID on that Agent (one bounded job, waiters can cancel without discarding another run's download), verify ZIP size/hash and file inventory, extract under a unique sibling, then no-replace publish complete directory plus marker. A loser verifies the winner rather than overwriting it. Check manifest and full file integrity before launch initially; avoid a new unproven integrity shortcut or inventory-as-verification. Corrupt copies are refused and may be quarantined and re-fetched, not repaired in place. Serialize install/remove/quarantine with durable run claims. Use explicit local removal via identity and no active/unknown process or preparation; remove only Agent-owned validated paths. Local removal leaves catalog, VM bindings and remote bytes untouched. Set capacity ceilings and return actionable out-of-space errors; no automatic deletion of installed packages initially.

Use the existing checked spawn, start grace, stop, process-identity journal, restore and workspace state machines. Acquire/pin exact package before spawn, validate relative paths inside pinned extraction, and keep the package selection in durable *run* bookkeeping, not a version association. The launcher owns the build-specific invocation. A 4.2.1 candidate is `--rompath <package-roms> --vmpath <VM-root> --vmname <display-name> --noconfirm <VM-root\86box.cfg>` with a controlled CWD and search environment (no original-installation path). The arguments above are semantic placeholders, never server-supplied values. Prefer a neutral per-session CWD if acceptance confirms all required paths; use a writable VM CWD only with the same checks and no DLL aliasing. 4.2.1 tries **other** ROM roots when a file is missing. Require approved package/VM layouts and a preflight that rejects competing VM-local ROM trees and external fallback roots on supported hosts wherever they could be consulted, including Windows Qt data locations. Qualify this with file-open traces and missing-ROM canaries; do not declare explicit `--rompath` to be an isolation switch. Measure readiness beyond process survival: this baseline kept running with a ROM error dialog and no guest. Add a bounded, qualified 86Box startup check or keep the state explicitly unconfirmed; never start post-run publication on the strength of the startup grace alone. Reject unsupported path/device configurations rather than selecting a different package. Keep immutable bytes apart from mutable VM state; verify protected package contents before/after qualification, and test read/execute-only runtime access where feasible. If a necessary feature writes beside its binary or relies on external state, do not enable shared execution for it until a tested VM-root redirection or explicit qualification restriction exists. This is not a sandbox against hostile executable content or a claim that the OS makes no traces.

| VM state | Emulator | Start and finish |
|---|---|---|
| Local | Local | Start verified/bound package from managed install (install exact package if missing and authorized); use selected Agent's current persistent VM copy. Stop retains local changes; snapshots remain explicit. Selecting a different version requires existing explicit restore/replace safeguards, never silent replacement. |
| Local | Volatile | Same persistent VM state and stop/save behavior; fetch exact package to a new session directory even if installed. Remove only the session package after confirmed process exit. |
| Volatile | Local | Restore the explicitly selected master or snapshot to the session workspace using existing verification (archive cache allowed). Use installed bound package. Existing **Volatile Start** discards VM changes; existing **Remote Snapshot** publishes a snapshot whose parent is the chosen version, then cleans up. |
| Volatile | Volatile | **Fully Volatile**: fetch and verify both artifacts into operation-owned temporary storage (no reuse of or mutation to the installed package; bypass persistent VM ZIP cache for this path). Discard or publish VM state with the same semantics as above; retained publish-failure workspace is the documented exception, not lost changes. |

Extend the existing start flow with an independent, capability-gated emulator placement field; do not fork a second run state machine. Track archive download, extraction, process and pending media/publication explicitly. Cleanup only after confirmed exit (identity not PID alone), and, for state preservation, after acknowledged archive commit or explicit typed abandon. The volatile emulator may be removed after exit if no step still needs it; keep the VM data through upload/retry. Files to preserve on future restart must be in durable, contained, Agent-owned storage; do not rely on Windows keeping `%TEMP%`. For screenshots from temporary roots, current base watches do not cover them: if kept, detach eligible captures into existing bounded spool before VM cleanup and report any refusal/loss per ADR 0051; never turn screenshots into VM state or block ordinary VM discard indefinitely on their upload. Do not attach trial migration captures to the source catalog entry.

On launch/download failure before spawn, clean staging owned by the operation; after spawn, treat an ambiguous start/crash as potentially modified until process is accounted for. After restart reconcile persisted process identity and root identity before deleting; defer when unknown, including silent Agent/host outage. A verified reboot can prove old process death but cannot prove saved data; recover request/retry state before cleanup. Sweep only known abandoned stages with bounded age/space and durable proof of no owner; quarantine and report unexplained directories. Never sweep a user-selected parent path, a package still in use, or a failed-save VM by age alone.

## 6. Migrate to Version (A11)

1. Select exact source master or snapshot and a **different ready package**. Show source/target digests, destination name and compatible Agent. Lock/pin a usable, unretired source version while its bytes are read; capture its provenance as values. Reserve new identity using registration-style idempotency/name conflict guards and protect the required target package while the operation is active.
2. Favor the existing clone pipeline: obtain and verify the exact source archive, retain immutable entries where safe, rewrite its VM identity and publish a standalone master under the new identity. An ordinary managed clone still inherits the original package; **Migrate to Version** explicitly selects a different destination package. Do not start from a dirty local copy.
3. Before commit, check `86box.cfg` and associated files from the exact selected state. Writable media must belong to, and stay inside, the independent destination. Refuse uncontained absolute/UNC/parent/device paths, host passthrough and dependencies on the source. If adaptation is explicitly chosen, only adjust verified paths in a separate copy or use the ordinary post-registration workflow; never rewrite source bytes. Report known target hardware, media and NVRAM compatibility concerns. Do not implement generic conversion or assume cross-version compatibility. A boot trial and separate pre-registration approval are **not required**.
4. Reuse no-replace publish and clone commit to register a private VM with one master, immutable target binding and `Clone of` atomically. No inherited snapshots, media, notes, tags, sessions, publication, shared disks or lineage. A failed transfer/commit is reconciled by the same operation ID; it does not leave a second VM or mutate the source. After commit the owner may launch, verify and correct the destination using normal workflows. A failed first boot does not undo registration or change the source.

## 7. UI/UX (A13)

Follow [general UI conventions](../../ui-conventions.md), not Browser Workbench styling. Use existing operation visibility, dialogs, `StatusChip`, `InfoPopover` and icon primitives. Emulator Library lists/filter by version/architecture/variant, shows full immutable identity and verification state, repository and referencing VMs, import status/retry, and delete/refusal. Package detail or Agent detail shows selected Agent's readiness and independent **Download** / **Remove local copy** actions; stale/offline states and SFTP/path/capacity refusals are explicit. New VM registration selects a ready package (no implicit `latest`); VM detail shows its binding or transitional external status read-only. Start presents exact VM state and separate emulator placement, with clear retain/discard/publish language and package preparation progress. Show held/retry/discard transitions and explain that local and remote removal are different. Version History exposes **Migrate to Version** from eligible versions, current clone stays separate, and destination detail shows **Clone of** even if the source cannot be opened. Agent setup/status shows mode, relevant capabilities and actionable config conflicts, not workstation paths in public UI. No prototype is required.
