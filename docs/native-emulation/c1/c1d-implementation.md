# C1d — Native 86Box execution and version cloning

**Status: incomplete; not a deployment candidate.** Baseline:
`f39bf3b3cc756ea5da4fe924ad2447a0e4e4db34`. See
[ADR 0083](../../decisions/0083-native-86box-version-clones.md) for the technical choices and
the [validation report](c1d-validation-report.md) for verified evidence and remaining gates.

## Clone to Emulator Version

Under a managed 86Box VM's Version History, either a master or a single snapshot can be cloned
to a different Package ID. The paginated selector contains ready, verified packages from enabled
SFTP repositories associated with a paired, non-revoked Windows x64 Agent. Equal product versions
are allowed when the package IDs differ. The private API repeats the eligibility check under a
package lock, reserves the destination and exact source and uses the existing server clone runner.
The source repository is also the destination: that is the repository choice supported by ordinary
clone. Package bytes are neither staged nor downloaded during cloning.

The server verifies the source size, hash and manifest, checks a bounded UTF-8 `86box.cfg` from
the archived bytes, rejects absolute/drive-relative/traversing paths and requires recognized
attachment paths to be present in the archive. It does not convert the INI or resolve paths on a
workstation. This is a conservative archived-configuration check, not a runtime sandbox or
certification of every setting supported by future 86Box builds. The clone's ZIP has its own key
and manifest identity; its configuration, disk and NVRAM files are copied as-is. The new VM is
private, copies display name and description, starts with an empty Gallery and has only one master.
The provenance snapshot label is informational. Ordinary clones do not copy descriptive metadata
and still inherit the original binding. Neither path launches the destination.

Migration `0045_native_version_clones` adds an operation discriminator with a `FALSE` default,
constrained to a server-side bound 86Box clone when set. It distinguishes retries from ordinary
clones; the existing optional package column is both the reservation and the committed binding.
History, archive verification, cancellation, retry after server downtime and publication remain
owned by the existing registration and clone runner. The idempotency key cannot be reused with a
different target package or for an ordinary clone. There is no source FK or per-snapshot binding.

The clone path changes only the server, web client and shared browser contracts. It sends no new
Agent commands: an existing C1c managed Agent can launch the clone with the persistent policy.
Neither slice changes archive formats, Browser Machines, runtime pins, transfer protocol or
`emucatctl`.

## Normal volatile emulator execution

| Policy             | Persistent exact installation    | Absent exact installation                   |
| ------------------ | -------------------------------- | ------------------------------------------- |
| Persistent         | Check and reuse                  | Acquire, verify and publish persistently    |
| Volatile           | Always acquire a fresh copy      | Acquire and verify in session-owned storage |
| Reuse or Temporary | Check and reuse; never reinstall | Acquire and verify in session-owned storage |

Persistent is the default. The managed 86Box Start panel also offers Volatile when the paired
Windows Agent advertises `volatileEmulator`. The same choice is available with the persistent
local VM, the Remote Volatile VM, and Remote Snapshot. Reselecting an older Agent cannot fall back
silently. Other emulators and external 86Box do not receive the option. Source archive selection,
snapshot parent, save, local restore, and screenshot monitoring keep their existing paths.

One installer uses C1c manifest, archive and inventory checks, collision/repair protections,
and the C1c-R1 SFTP/relay provider. Persistent checks and reuses, quarantines a corrupt copy only
when no session uses it, and publishes a complete installation under the exact ID. Volatile
does not check or touch the persistent library. Reuse or Temporary is implemented in the installer:
it verifies and reuses an intact exact installation; otherwise, it downloads a temporary
copy with the same corruption protections. Dry Run is its only launch caller.

| Location under Agent state                        | Contents                                                             |
| ------------------------------------------------- | -------------------------------------------------------------------- |
| `emulator-packages\86box\<package-id>`            | Persistent installation; never removed by session cleanup            |
| `execution-packages\<allocation-id>\transfer`     | Download and extraction staging for this emulator only               |
| `execution-packages\<allocation-id>\package`      | Verified, separately published temporary package                     |
| `workspaces\<workspace-id>` or configured VM base | Independent VM working directory                                     |
| `executions\<session-id>.journal`                 | Durable allocation, process identity, Job identity and cleanup state |

Migration `0046_volatile_emulator_sessions` stores placement on the existing session and workspace
rows. Admission, restore completion, redispatch and retries preserve that choice. `server.vm_launch_managed`
carries only the optional `volatileEmulator: true` to capable Agents. Normal Start still cannot override
the VM binding. Update the server/web before the Agent; no TOML changes are required.

The Agent journals the startup boundary before launching 86Box in a Windows Job. The Job owns
descendants, not just the primary PID. A live primary keeps the Job reopenable across an Agent
restart. On a normal close or force stop, only a confirmed empty Job permits cleanup.
An interrupted preparation that never crossed the spawn boundary is cleaned without a process
claim. If the Agent cannot prove Job completion, it retains the package and any affected VM
workspace; a terminal PID by itself is insufficient. A verified new Windows boot also proves
that the old group's processes have ended. A cleanup I/O error is recorded and retried without
touching the persistent library. Browser presence is not a prerequisite and this is not a
promise that the operating system leaves no traces.

## Dry Run and completion

From either a master or snapshot, the administrator picks a different exact package and a
capable managed Windows x64 Agent. The existing restore phase prepares an independent
working copy and records the archive SHA-256. Relay grants are limited to the assigned
Agent, the active launch and its reserved package. An ordinary launch cannot name a
Dry Run workspace; preserving a Dry Run as a snapshot of the original is also refused.
The source VM still owns its original binding and the screenshot watch does not include
the Dry Run workspace.

Dry Run launches as the same standard Windows user as normal managed execution, using the
same executable, ROM path, working-directory, arguments, DLL search, environment and
foreground conventions. It has no additional audio, video, network or device restrictions.
AppContainer was removed because it changed the context being tested and added profile and ACL
recovery. Neither the Agent nor any native launch mode requires Windows elevation, a service
or a security policy change. An individually installed emulator or host feature may have its
own prerequisites; in particular, VirtualBox's host drivers are not installed or configured
by EmuCat.

The Agent checks the bounded tree before launch and again before tested-state packaging:
reparse points and hard links are refused. It keeps contained relative attachments and
normalizes recognized absolute file paths only when they resolve to ordinary files in the
copy. Missing, ambiguous and external active references (including read-only media the Agent
cannot prove safe or portable) are refused; copy an allowed resource into the VM or eject it.
EmuCat does not rewrite hardware or auto-attach external files. The native GUI can still open
files accessible to the user's account; the Job does not restrict filesystem access. A named
emulator window is not evidence of guest boot or of device compatibility.

When the process group ends, the existing workspace stays **Stopped — Awaiting decision**.
No destructive timeout applies. **Discard** removes the test copy without creating a VM.
**Clone Original to Version** copies the exact archived source and checks its recorded
SHA-256 before reservation; it never substitutes the latest master. **Clone Tested VM to
Version** reuses the Agent's registration packaging, checksum, SFTP/relay publication and
receipt reconciliation for the recovered stopped workspace. It applies the archive
identity and metadata rules of a version clone. It rewrites only recognized absolute
attachments proven to be within the test copy into relative paths; out-of-copy attachments
block publication. Neither action converts the emulated hardware or requires a boot receipt.

Completion records its operation request before dispatch. A repeated request returns the
same choice; errors keep the working copy available for a corrected explicit retry or discard.
The server cleans the workspace only after confirmed publication or explicit discard.
The Agent removes temporary emulator files separately, never the shared package. If Windows
refuses Job assignment, no untracked fallback starts. Upgrade order remains server before
Agent. Additive migrations `0047`–`0050`
store Dry Run reservations, completion intent, tested-clone source identity and acquisition
receipts. There are no new VM archive formats, repository namespaces or Agent TOML settings.
