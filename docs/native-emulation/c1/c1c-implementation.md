# C1c — Managed 86Box execution

Baseline: `618e5ca7b92e2081fbc63cc466cbd337db49be10`. [ADR 0082](../../decisions/0082-managed-86box-execution.md) defines the binding and operating boundaries. The [format](emulator-package-format.md) and [C1b-R1 transport](c1b-r1-implementation.md) remain unchanged.

## Reuse and data ownership

Native discovery and registration still use the configured VM base, marker files, pairing, archive manifest, direct/relay transport and existing state-machine receipts. `0044_managed_86box_execution` adds a nullable package reference on `virtual_machines`, a write-once trigger, and reservation/session witnesses on `registration_operations` and `vm_sessions`. The witnesses pin the package during operations and are not per-snapshot bindings. The owner accepts existing VM configuration as-is before associating; no master, disk, snapshot, screenshot or metadata is rewritten. Cloning captures the binding while reserving the clone and commits it with the destination VM. The source remains independent.

The private admin UI offers a one-time association with confirmation and managed registration selection, shows package details and referencing VMs, and uses the existing Start operation for acquisition and preparation. The API validates ready/verified package metadata, repository eligibility, Agent capability and conflicting operations; it protects deletion both at authorization and claim. Managed launch is a distinct capability-gated WebSocket request, with no workstation path. The current master and every remote snapshot use the same binding. The renderer and Browser Workbench are not involved.

## Windows configuration

```toml
[emulators.86box]
mode = "managed"
base_path = 'C:\Users\david\emulation\emucat-test\86box'
```

In managed mode omit `executable` and any `EMUCAT_AGENT_86BOX_EXECUTABLE` override. The existing base directory must exist. Retain `[server]`, `[state]`, repositories, credential storage, pairing, QEMU and VirtualBox unchanged. The prior TOML without mode is still external; `mode = "external"` is supported on the updated Agent. Old Agent binaries do not understand the new field. Use the old TOML only when deliberately rolling back the Agent; it cannot start a bound VM.

## Installation, authorization and recovery

The library is `<agent-state-dir>\emulator-packages\86box\<package-id>` with the canonical manifest at its root and extracted files under `payload`. No installation or download at Agent startup; the installed package is independent from the VM workspace. A shared, bounded preparation path serializes installations and verifies reuse; separate VM processes can use the same installed directory after preparation. SFTP and the existing verified relay download (including ranges and staging) use the immutable key. The relay checks active session, assigned Agent, VM, package and repository on init/status/content; presence in the catalog alone is not a download grant. `auto` falls back only on direct reachability failure.

The Agent checks ZIP length, SHA-256, canonical inventory, manifest ID, v1 safety limits, executable architecture and each extracted file before atomic no-replace publication. Every Start verifies the installed manifest, inventory, file lengths and hashes again. This deliberately pays for a local disk scan rather than trust timestamps or a marker. A valid installation causes no repeat download. Known incomplete staging is discarded on the next preparation under the library lock; no installed runtime or VM is removed by stage cleanup. A corrupt installation is refused if another recorded run still uses it; otherwise the next preparation retains the corrupt directory under a single deterministic quarantine name and fetches exact authorized bytes. A repeated corruption with an existing quarantine needs owner diagnosis. There is no automatic eviction, local removal UI or remote delete on recovery.

## Native command and readiness

The Agent runs the verified `payload\86Box.exe` directly, with `--rompath <package payload\roms> --vmpath <VM root> --vmname <configured VM name> --noconfirm <VM root\86box.cfg>`, CWD the VM directory, system-only `PATH` and common Qt overrides removed from the child. Checked VM paths and explicit ROM resolution protect the expected configuration; known conflicting VM/data ROM roots, VM-root DLLs and ambiguous Qt settings are refused. Upstream 4.2.1 still has data-root fallback and OS/loader dependencies; this is not a filesystem sandbox or a claim that arbitrary alternate user profiles, runtime features or Windows components are isolated.

The existing process identity/stop and workspace state machines still own the run. Preparation, download, checking, installing and start are reported separately from `Running`. Managed startup requires a visible, enabled 86Box window named for the VM, not merely a PID. A modal error or lack of that window is not a successful start. This signal is not proof of guest boot; a guest-side marker or operator observation is separate. C1c does not add volatile emulator installation, in-place rebinding, hardware conversion or Migrate to Version.
