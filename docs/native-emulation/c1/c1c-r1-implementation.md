# C1c-R1 — Native Agent operational improvements

Baseline: `205db326d71ce7a151a6299c69281e2b163cdcec`. Scope: the Windows Agent, with no change to
the native protocol, server, web application, database, archive or package formats, or VM binding.
C1d and Browser Machine changes are out of scope.

## Repository transport

The old default allowed three 20-second SSH connection attempts plus 1- and 2-second retry delays.
That gives 63 seconds with a silent endpoint before `auto` can choose the relay. The old
authentication, channel, and SFTP initialization phases also had separate timeout windows.

The Agent now puts DNS, TCP address attempts, SSH handshake, authentication, and SFTP subsystem
initialization under one deadline, including connection retries and backoff. The default is five
seconds; `[transport].sftp_connect_timeout_seconds` accepts integer seconds from 1 to 120.
Reading/decrypting the local key precedes this network budget. Established transfer and per-request
timeouts, retry/reconciliation logic, relay chunks and archive verification retain their own limits.
The existing per-repository `connect_timeout_seconds` remains the Agent's HTTPS relay connect timeout.

Direct reachability errors can trigger the existing `auto` fallback. Host-key, protocol,
authentication, authorization, integrity and conflict failures remain errors rather than reasons to
try the relay. An exhausted deadline during authentication or authenticated subsystem setup is
reported as interrupted setup and does not fall back. The shared repository provider supplies these
semantics to VM registration, uploads, restores, downloads, snapshots and Agent-side clones, and
to package registration, verification, deletion and managed downloads. Server-side transfers do
not use the Agent override.

`--transport auto|sftp|relay` overrides `[transport].mode`, which overrides the repository's existing
choice. Explicit relay does not open a direct connection or load its key. It neither edits the
repository configuration nor grants access; the server's relay enablement, pairing, repository and
object authorization still apply. The effective mode and source, budget, outcome and fallback
duration are logged without logging credentials. This retains
[ADR 0055](../../decisions/0055-server-repository-access.md).

## Foreground activation

`[execution].bring_to_foreground` is enabled by default. A newly started interactive native session
gets a bounded window search. 86Box and QEMU use the retained launch process handle; 86Box uses
the existing VM title convention, while QEMU uses recognized graphical window classes and skips
headless launch plans. VirtualBox's controller is not the GUI: the Agent identifies the newly
created `VirtualBoxVM.exe` processes by configured installation, creation time and exact start UUID
using a bounded local Windows CIM query. The unique eligible GUI window can belong to a subprocess;
hardening helpers alone and startup dialogs are not activation targets. Ambiguous or unverified
window ownership is a no-op, not a title or process-name guess across running VMs. Managed 86Box
readiness still uses its existing check.

The Agent restores a minimized target if needed, requests foreground once, then checks the actual
foreground window. If Windows denies activation and the same window is still eligible, it requests
three taskbar flashes. No policy, keyboard/mouse input, or always-on-top state is changed.
Best-effort window handling never changes launch results, and it does not run from polling,
reattachment or reconnection. See [ADR 0029](../../decisions/0029-process-identity.md) and
the [launcher guide](../../launcher.md#configuration).
