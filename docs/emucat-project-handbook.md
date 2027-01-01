# EmuCat project handbook

A repository-grounded technical and functional guide to EmuCat, for human developers and coding agents (GitHub
Copilot, Claude Code, Codex and others). It is the entry point: it summarizes, links and maps the repository, and
leaves the detail to the guides, decision records and source it points to.

The native [C1b-R1 Emulator Library](native-emulation/c1/c1b-r1-implementation.md) orchestrates private 86Box
package registration, verification and deletion through the web UI and Windows Agent. It defaults off, uses
migrations `0042_emulator_packages` and `0043_emulator_package_workflow`, and shares direct SFTP and chunked
relay selection with native VM archives ([ADR 0081](decisions/0081-emulator-package-transport-parity.md)).
It does not bind VMs or change their launch, archive format or Browser Machines. The
[MARS owner guide](native-emulation/c1/c1b-r1-mars-rollout.md) covers acceptance and the separate backup subtree.

[C1c managed 86Box](native-emulation/c1/c1c-implementation.md) adds an immutable VM package binding,
the persistent verified Windows package library and session-scoped relay downloads ([ADR 0082](decisions/0082-managed-86box-execution.md)).
Legacy and managed Agent modes are separate. It does not change archive formats or authorize C1d.
[C1c-R1](native-emulation/c1/c1c-r1-implementation.md) bounds direct SFTP setup, adds an Agent-wide
transport override and attempts foreground activation for newly started interactive native VMs.
The [C1d working-tree checkpoint](native-emulation/c1/c1d-implementation.md) adds managed
86Box version clones, temporary emulator execution and isolated Dry Run with explicit clone
or discard decisions ([ADR 0083](decisions/0083-native-86box-version-clones.md)).
It is not a deployment release; see the validation report for unqualified cases.

The [C1e implementation checkpoint](native-emulation/c1/c1e-implementation.md) maps the native
Info and Run & Verify entry points, explicit notes publication and the distributed-deletion
development work. The local checkpoint includes separate native and owner-only
Browser deletion paths, but is not deployable.

[C1e-R1](native-emulation/c1/c1e-r1-implementation.md) extends the native deletion fence to
the Agent's ZIP cache, applies the existing LRU budget at daemon startup, and reports
cache usage on demand. The cache and the managed emulator package library remain separate.
[C1e-R2](native-emulation/c1/c1e-r2-deletion.md) completes 86Box and QEMU deletion without
waiting for offline cache holders or requiring Agent retirement, and removes only empty,
verified VM archive directories. Browser and VirtualBox deletion retain their existing rules.

The [C2.1 media consistency policy](native-emulation/c2/c2.1-media-consistency.md) separates
86Box launch compatibility from HDD admission for new archives and clones. It uses bounded,
operation-scoped confirmation for external media and does not backfill legacy archives.

The [C3c-R1 Hardware Inspector developer module](native-emulation/c3/c3c-r1-implementation-report.md)
generates seven pinned 86Box profiles offline and describes local CFG files without applying hardware compatibility rules, using
`pnpm hardware:inspect`. The TypeScript resolver in `apps/api/src/box86-hardware` remains independent.
[C3c native qualification](native-emulation/c3/c3c-native-qualification-report.md) compares two exact
Windows x64 builds in disposable Settings runs, without claiming runtime parity.
The [C3d review candidate](native-emulation/c3/c3d-implementation-report.md) adds an admin-only
Hardware page for published 86Box versions, selective positioned archive reads, and migration
`0056_archived_86box_cfg`. It preserves the Agent and launch/restore flows.
The [C3d-R2 refinement](native-emulation/c3/c3d-r2-implementation-report.md) presents the same
Hardware data in uniform cards and read-only dialogs without changing the backend or deployment tooling.

The native implementation assessment below remains distinct from the [approved B0.5 browser architecture](browser-emulation/README.md).
The browser closeout was checked against `develop` at `4a3e81ca26007e26cf95299eee73949fc8ba8c2f`;
it did not re-assess all implemented subsystems or authorize B1.

The separately authorized [B1 production foundation](browser-emulation/b1-completion-report.md) adds migration
`0022_browser_vm_foundation`, owner-only PCjs metadata at `/api/v1/browser/vms`, and a detail shell at the shared VM
URL. The server flag is off by default. The contracts, catalog queries and readiness check are mapped in the report;
native identities, Agent wire messages and archives are unchanged. B1 itself does not execute browser VMs.

[B1-R1](browser-emulation/b1-r1-completion-report.md) makes MARS the primary owner acceptance environment.
Windows remains the source/build/automated-test environment; no second local manual acceptance deployment
is required. Only the [approved one-record fixture](browser-emulation/b1-r1-mars-fixture-runbook.md) may be
seeded on MARS for B1, never MOON. [ADR 0070](decisions/0070-browser-runtime-release-delivery.md) and the
[delivery workflow](browser-emulation/development-and-runtime-delivery-workflow.md) govern future pinned
runtime releases from the independent PCjs fork and separate managed media import.
Apply [ADR 0071](decisions/0071-separate-technical-development-and-licensing.md) to the licensing
language in earlier decisions and procedures. Agent entry points are [AGENTS.md](../AGENTS.md)
and the [repository coding instructions](../.github/copilot-instructions.md).

The [B3 report](browser-emulation/b3-completion-report.md) tracks hardware, firmware and software
library qualification. See the [private population procedure](browser-emulation/b3-pcjs-library-import.md)
for the package format, provenance and paired recovery.
The [B4 hardware and Creator guides](browser-emulation/README.md) cover exact tuple eligibility,
private VM creation, and runtime configuration. The Creator resolver lives in
`apps/api/src/browser-workbench/hardware-resolution.ts`; migration
`0027_browser_vm_hardware_binding` adds immutable bindings for new browser VMs.

[B4-R1-B1](browser-emulation/b4-r1/completion-report.md) adds an offline PCx86 definition compiler
(`apps/api/src/browser-construction`), shared construction validation and fork-independent vectors
(`packages/contracts/fixtures/pcx86-construction`) under [ADR 0073](decisions/0073-pcx86-machine-construction-definitions.md).
It does not activate database attachments or change B4 runtime, Creator availability or qualification.

The [B4-R1-B4.2 ABI 3 integration](browser-emulation/b4-r1/b42/implementation.md) adds migration
`0029_browser_machine_construction` for reviewed offline import and immutable VM bindings, and
`0030_browser_construction_qualification` for exact runtime-scoped reviews. The existing Creator and
Workbench use `apps/api/src/browser-workbench/construction-resolution.ts` and
`apps/web/src/workbench/pcx86-abi3-adapter.ts` for verified, qualified ABI 3 bindings. An attachment
or the Linux preview alone does not enable production launch or change qualification.

[B4-R1-B5](browser-emulation/b4-r1/b5/README.md) adds a bounded read-only census
(`emucatctl export-browser-construction`), exact offline reconciliation and firmware audit,
and an opt-in production-artifact Chromium campaign. It adds no schema migration and does
not publish or activate ABI 3. Use the B5 evidence and runbook rather than inferring
target readiness from the historical import or synthetic runtime checks.
The [B5.1 continuation](browser-emulation/b4-r1/b5/continuation-report.md) adds real Workbench
guest storage evidence, an interrupted import rehearsal and an explicit
[batch review flow](browser-emulation/b4-r1/b5/qualification-batch.md). Batch reviews use the
existing qualification ledger and leave revision publication and launch checks separate.
The [B5.2 continuation](browser-emulation/b4-r1/b5/strategy-continuation-report.md) adds
an opt-in non-OCR bootstrap fixture and verifies managed populated update and rollback
after fixing the production image's ABI 3 verifier directory permissions.
The [B5.6 qualification workflow](browser-emulation/b4-r1/b5/qualification-management.md)
adds exact batch review and publication to the Hardware Library and `emucatctl`, and
the Creator uses the complete eligible inventory for its dependent selectors.

The [B5a local persistence candidate and evidence](browser-emulation/b4-r1/b5/b5a-completion-report.md)
maps the Workbench's application-origin OPFS repository, personal floppy working copies and explicit
Save Local. Migration `0031_browser_local_storage_identity` adds identity metadata only; the candidate
introduces no server-side guest image writes, runtime upgrades, or native Agent changes.

The [B5b Server/Both candidate](browser-emulation/b4-r1/b5/b5b-completion-report.md) adds one private
current master per browser HDD or personal floppy (`0032_browser_server_media`), scoped CAS/receipts,
independent Workbench source selection, and a paired quiescent backup/GC procedure. The feature defaults
off. Local and Server share the 49,090,560-byte envelope; the exact immutable runtime binding still
gates admission. See the [storage implementation](browser-emulation/b4-r1/b5/b5b-server-persistence.md) and
[capacity gate](browser-emulation/b4-r1/b5/b5b-hdd-capacity-assessment.md). No new runtime or Agent.
The [B5b.1 deployment tooling update](browser-emulation/b4-r1/b5/b5b1-completion-report.md) adds
`emucatctl reconfigure [api] [--yes]` to reconcile `app.env` on the installed release without a
new application deployment. Host tooling installation and MARS acceptance remain owner operations.
The [B5c.1 release report](browser-emulation/b5c/b5c1-non-volatile-state-persistence-completion-report.md)
maps the separate battery-state codec, Workbench and OPFS handling, and MariaDB migration
`0033_browser_nvram`. It records real guest evidence but does not activate the capability in b41
or authorize use of the private test bundle as a release.
The [B5c.2 DeskPro assessment and evidence](browser-emulation/b5c/b5c2-deskpro-expansion-report.md)
maps the exact CGA/EGA/VGA definitions and the authenticated ABI 3 drive/media table.
Follow the [owner runbook](browser-emulation/b5c/b5c2-mars-runbook.md) only for a verified
immutable release and exact qualification package; there is no new migration or Agent update.
The [B5f.3 report](browser-emulation/b5f/b5f3/b5f3-completion-report.md) documents incremental
DeskPro XML variants and the model-gated enhanced keyboard path. Structural catalog import,
runtime admission and guest qualification remain independent.
[B5f.3-R1](browser-emulation/b5f/b5f3-r1/completion-report.md) replaces the Creator's profile
selector with a two-level family/configuration view. Its DeskPro HDD choices bind to exact,
independently qualified constructions; published revisions and the runtime pins are unchanged.
[B5f.4](browser-emulation/b5f/b5f4/completion-report.md) exposes the dedicated cursor scan path
on US84 and stages an independently requalified ABI 3 runtime for owner activation. Owner-reported
physical cursor failures remain open.
[B5f.4-R1](browser-emulation/b5f/b5f4-r1/completion-report.md) replaces the generic Workbench deck
with five bound hardware geometries and adds ISO102 display-only legends per VM. The keyboard entry
points are `apps/web/src/workbench/Keyboard.tsx` and `keyboard-layout.ts`; the pinned runtimes and
qualification ledger are unchanged.
[B5f.5](browser-emulation/b5f/b5f5/integrated-validation.md) adds independently gated
Sound Blaster and ATAPI construction, Motif controls, and bounded ISO 9660 census in
`apps/api/src/browser-library/software/detection.ts`. Optical media use a session-owned
reader over the isolated ABI 3 bridge; ISO 9660 uploads and reads use independently
bounded private application routes. Use the [single MARS update](browser-emulation/b5f/b5f5/mars-handoff.md)
for the combined artifact and verified private imports.
[B5g.0](browser-emulation/b5g/README.md) assesses private firmware ingest, reusable hardware
presets, generated ABI 3 constructions and revisioned VM bindings. It includes a reproducible
firmware census and a Motif UX handover; it changes no launch, persistence or deployment policy.
[B5g.1/B5g.2](browser-emulation/b5g/b5g2-completion-report.md) add the private emulator-neutral firmware
library (`apps/api/src/firmware`) and versioned PCx86 preview/presets (`apps/api/src/hardware-configuration`).
Generated v2 construction does not launch on the current v1 wire; follow [ADR 0076](decisions/0076-generated-browser-hardware-and-firmware-library.md)
and the [MARS rollout](browser-emulation/b5g/mars-rollout.md). No existing VM is rebound.
[B5g.3](browser-emulation/b5g/b5g3a-completion-report.md) adds explicit construction v2 negotiation
under verified ABI 3, owner-generated binding/RAW authorization in `generated-machine.ts`,
and the [D12 application pages](browser-emulation/b5g/b5g3b-completion-report.md).
The [B5g.3 rollout](browser-emulation/b5g/mars-b5g3-rollout.md) starts at B5f.5-R1 and does not
rebind existing VMs. B5g.4 extends the selective CMOS codec to audited generated graphs and adds
immutable, stopped-machine revisions only for generated v2 bindings. See
See [ADR 0077](decisions/0077-generated-browser-hardware-revisions.md) and
[ADR 0078](decisions/0078-target-bound-cumulative-deployment-bundles.md), plus
[`hardware-revisions.ts`](../apps/api/src/browser-workbench/hardware-revisions.ts).
Hardware restore reauthorizes the current compatible disk; it does not restore prior disk contents.
The [B5g.4-R3 / B5g.5b report](browser-emulation/b5g/b5g5b-hardware-expansion.md) maps the
owner catalog cover fix and versioned Configurator additions, and separates exact guest
evidence from firmware availability and compatibility. Use the
[application-only runbook](browser-emulation/b5g/b5g5b-rollout.md) from schema 0041.
The [B5g.5b.1 NVRAM candidate](browser-emulation/b5g/b5g5b1-nvram-compatibility.md) maps
field-specific admission, real guest evidence and the separately pinned ABI 3 artifact.
The release requires fresh exact-archive qualification, but not a schema or record-format change.
[ADR 0079](decisions/0079-pcx86-device-level-nvram.md) governs the separate
[R1b device-level NVRAM work](browser-emulation/b5g/b5g5b1-r1b-device-nvram-implementation.md).
The original semantic record remains supported; hardware eligibility and release readiness
must be established separately in the [R1b validation record](browser-emulation/b5g/b5g5b1-r1b-validation.md).
The [B5g.5b.2a-B native Olivetti graphics implementation](browser-emulation/b5g/b5g5b2a-m24-implementation.md)
adds a distinct PCx86 device and explicit generated-v2 recipes. Existing CGA definitions
are unchanged. Native launch requires the exact private GO380 character ROM and an
ABI 3 runtime that advertises the device.
The intended B5c.2 rollout from B5c.1 uses the [B5c.3 bootstrap and owner runbook](browser-emulation/b5c/b5c3-mars-runbook.md).
[ADR 0074](decisions/0074-approved-operator-deployments.md) describes `emucatctl`'s exact-commit
CLI refresh, quiescent backup, audited qualification and recovery. The policy and disposable
rehearsal belong to the deployment tooling, not to a new emulator or persistence feature.
See the [B5c.3 completion report](browser-emulation/b5c/b5c3-completion-report.md) for the exact
rehearsal evidence and operator-work comparison.
The [MOON production handoff](browser-emulation/production/README.md) compares the exact native
baseline with the integrated browser candidate and links the owner-only deployment, recovery and
acceptance procedure. MOON's installed MariaDB 10.11.14 is retained; the
[compatibility evidence](browser-emulation/production/mariadb-10-11-validation.md) is disposable,
not deployment certification or authorization for the next milestones.
For the later B5g.4 candidate, use the [production-consolidation assessment and owner-only runbooks](browser-emulation/production-consolidation/README.md);
it supersedes historical production SHAs and explicitly distinguishes verified Git/test evidence
from the live census still required. Follow ADRs 0070–0078, especially runtime isolation, software-library
filesystem migration, operator deployment, firmware/hardware boundaries, and immutable generated revisions.

The authorized [B2 Workbench](browser-emulation/b2-completion-report.md) adds owner-only execution of the
existing IBM AT reference VM (`apps/web/src/workbench`, `apps/api/src/routes/browser-workbench.ts`),
with migration `0023_browser_reference_workbench` and managed import in `apps/api/src/browser-workbench`.
The release verifier is `deploy/bin/browser-runtime.mjs`; the runtime has a dedicated static HTTPS origin,
receives authorized bytes over a MessagePort, and never uses the Agent or persists guest disk changes.
Consult the [B2 MARS runbook](browser-emulation/b2-mars-deployment-and-acceptance-runbook.md) for prerequisites,
matched backups and remaining qualification before deployment.

## 1. Document metadata

| Field                | Value                                                                                                               |
| -------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Purpose              | Let a newcomer, human or agent, understand EmuCat and assess a future task from the repository alone                |
| Audience             | Developers and coding agents working in this repository; the project owner                                          |
| Analyzed branch      | `develop`                                                                                                           |
| Analyzed commit      | `857721e04f3491bcf7c34118c88586cec0f4ebc2` (`docs: M4 validation results, MARS release executable and MOON …`)      |
| `main` at analysis   | The same commit, `857721e` (`main` and `origin/main` were fast-forwarded to `develop` on 2026-12-01)                |
| Date of analysis     | 2026-12-01                                                                                                          |
| Scope                | Everything tracked in this repository: source, manifests, migrations, contracts, tests, deployment tooling and docs |
| Not inspected        | MARS, MOON, GitHub (CI results, pull requests), the agent PCs, any repository server, the owner's private fixtures  |
| Path and link checks | Every repository path and relative link in this file was checked to exist at the analyzed commit                    |

### Source-of-truth policy

1. **Source code, migrations and tests are authoritative** for what EmuCat does.
2. **Accepted decision records** ([`docs/decisions`](decisions)) are authoritative for _why_, and for the rules future
   changes must keep. A record that a later one supersedes is historical for the superseded part only.
3. **Guides** ([`docs/*.md`](.)) describe intended behavior and operations. Most are accurate; where they disagree with
   the source, the source wins, and [section 23.2](#232-documentation-discrepancies) lists the disagreements found.
4. **Reports** ([`docs/reports`](reports)) are snapshots of a milestone: what was built, measured and validated then.
   Never read a report's "current state" as today's.
5. **Runbooks** (`docs/runbook-00NN-mars.md`) are procedures for one release. They tell how a change was meant to be
   deployed, not what is deployed now.

Status words used in this handbook:

| Word                  | Meaning                                                                                              |
| --------------------- | ---------------------------------------------------------------------------------------------------- |
| **Implemented**       | Present and wired up in the source at the analyzed commit                                            |
| **Locally validated** | A report records passing tests or measurements on the development workstation or in local containers |
| **Released**          | Reachable from `main` (at this analysis, everything on `develop` is)                                 |
| **Deployed**          | Running on MARS or MOON. **Never asserted here**: no live environment was inspected                  |
| **Planned**           | Named as future work in a guide or decision, with no implementation                                  |
| **Historical**        | Superseded by a later decision, or describing a state that no longer exists                          |

### Maintaining this handbook

- Update it in the same change as anything that moves an entry point, adds a subsystem, an ADR, a migration, a test
  suite, a deployment step or a guardrail.
- Keep it a map: link to the guide, ADR or file that holds the detail rather than copying it.
- Prefer file paths and symbol names over line numbers.
- When the source and a document disagree, record the discrepancy in [section 23.2](#232-documentation-discrepancies)
  (or fix the document), never silently.
- Refresh the metadata table (analyzed commit and date) when the handbook is reviewed against a new revision.

## 2. Executive overview

**What EmuCat is.** A self-hosted web catalog of emulated virtual machines (86Box, QEMU and VirtualBox), with a native
Windows agent that discovers, archives, restores and runs those VMs on the owner's own PCs. The server keeps the
catalog, history, screenshots and notes; immutable archives of each VM version live in an SSH/SFTP repository; the
agent owns native emulator execution. Approved browser execution is future work in the same application, not a second catalog.

**The problem.** Collections of retro and test VMs live as loose directories on several PCs, with no history, no
safe way to keep snapshots, no shared record of what each VM is, and no way to browse what is inside an archived disk.
EmuCat turns them into a catalog with immutable, verified versions, branching snapshot history, restores onto any
agent, and a public showcase of selected VMs.

**Users.** One administrator (the owner) in practice: only the `admin` role is ever created
([authentication](authentication.md#roles)). Anonymous visitors see the public catalog.

**Primary use cases.**

- Register a VM found by an agent, as a **master** archive ([decision 0015](decisions/0015-registration-state-machine.md)).
- Take **snapshots**, restore any version onto any agent, run it locally or as a temporary remote session
  ([0037](decisions/0037-snapshots-as-registrations.md), [0040](decisions/0040-temporary-remote-sessions.md)).
- Curate the catalog: titles, tags, notes, screenshots, publication.
- Inspect an archive, and the guest filesystems of disk images inside it, from the browser without downloading it
  ([0056](decisions/0056-archive-explorer.md), [0062](decisions/0062-disk-image-explorer.md)).

**Self-hosted.** The server runs in Docker on the owner's Linux hosts (MARS for test, MOON for production), with the
host's MariaDB. There is no cloud service, registry, telemetry or external identity provider
([deployment](deployment.md)).

**Public versus administrative.** The public catalog (`/`, native `/vms/:emulatorType/:vmName`,
Browser `/catalog/vms/pcjs/:vmName`) shows only VMs whose
`visibility` is `public`, with their screenshots ([0036](decisions/0036-vm-level-publication.md)).
[Browser publication](browser-emulation/b5g/b5g4-r2-public-browser-catalog.md) does not grant
Workbench access, private hardware bindings or private media. Everything else
(agents, registrations, repositories, version history, local copies, notes, Archive Explorer, updates) is behind an
administrator session, enforced by the API on every request ([0039](decisions/0039-version-history-is-administrative.md)).

**Why native emulators run on agent PCs.** Native emulators need the user's display, input and fast local disks.
The server never launches an emulator or chooses native executable paths or arguments. The agent connects out
(no listener, works behind NAT), builds every native emulator command line itself, and has the final say on native
execution ([0028](decisions/0028-launcher-architecture.md),
[architecture](architecture.md#principles)). "Remote" execution modes mean _a version fetched from the repository_, not
a streamed display ([launcher](launcher.md#remote-modes)).

## 3. Functional capabilities

Status is at the analyzed commit. "Validated" refers to the latest report covering the area; nothing is claimed about
MARS or MOON.

| Capability                     | Status                                                                                                                                                                  | Primary references                                                                                                                                                                      |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| VM catalog (public and admin)  | Implemented. Listing, search by text and `#tag`, detail page, covers                                                                                                    | [`public-catalog.ts`](../apps/api/src/routes/public-catalog.ts), [`CatalogPage.tsx`](../apps/web/src/pages/CatalogPage.tsx), [0027](decisions/0027-catalog-detail-and-public-covers.md) |
| Emulator integrations          | 86Box and QEMU (directory VMs), VirtualBox (machines by UUID, OVA exports)                                                                                              | [section 11](#11-emulator-integrations)                                                                                                                                                 |
| Agent pairing and connection   | Implemented. Device-style pairing, DPAPI credential, outbound WebSocket, presence in memory                                                                             | [protocol](protocol.md), [0009](decisions/0009-agent-pairing-and-credentials.md), [0010](decisions/0010-agent-connections-and-discovery.md)                                             |
| Local VM discovery             | Implemented, on demand, read-only, results held in memory                                                                                                               | [`discovery.rs`](../agent/src/discovery.rs), [`discovery.ts`](../apps/api/src/agents/discovery.ts)                                                                                      |
| Registration (Copy / Transfer) | Implemented. Transfer removes the local VM only after a verified master commits                                                                                         | [0015](decisions/0015-registration-state-machine.md), [`registration.rs`](../agent/src/registration.rs)                                                                                 |
| VM execution                   | Implemented on the Windows agent: `local`, `remote_volatile`, `remote_snapshot`; graceful and forced stop                                                               | [launcher](launcher.md), [0028](decisions/0028-launcher-architecture.md)–[0033](decisions/0033-remote-execution-modes.md), [0040](decisions/0040-temporary-remote-sessions.md)          |
| Master and snapshot lifecycle  | Implemented. Snapshots, branching history, titles, promotion of a snapshot to master, remaster from a local copy, deletion of a leaf snapshot                           | [0037](decisions/0037-snapshots-as-registrations.md), [0041](decisions/0041-storage-cleanup.md), [0048](decisions/0048-master-and-snapshot-lifecycle.md)                                |
| Local copy management          | Implemented. Restore, replace, verify (hashes every file), remove one agent's copy                                                                                      | [0021](decisions/0021-restore-lifecycle.md), [0032](decisions/0032-local-verification.md), [0041](decisions/0041-storage-cleanup.md)                                                    |
| Remote archive repositories    | Implemented. One active SSH/SFTP repository; agent direct access; optional server access; HTTPS relay                                                                   | [repositories](repositories.md), [0013](decisions/0013-ssh-provider.md), [0055](decisions/0055-server-repository-access.md)                                                             |
| Restore                        | Implemented for 86Box and QEMU, any version; cached, verified, atomic, journaled                                                                                        | [`restore.rs`](../agent/src/restore.rs), [architecture](architecture.md#restoring)                                                                                                      |
| Clone                          | Implemented, **performed by the server** since 0055 (needs the server's repository key)                                                                                 | [0052](decisions/0052-vm-clones.md), [0055 §7](decisions/0055-server-repository-access.md), [`clones/`](../apps/api/src/clones)                                                         |
| Archive transfers (relay)      | Implemented. Resumable, hashed chunks over HTTPS when an agent cannot reach the repository                                                                              | [`transfers/`](../apps/api/src/transfers), [`relay.rs`](../agent/src/relay.rs)                                                                                                          |
| Screenshots and media          | Implemented. Agent watcher and durable queue, server conversion, order, deletion with suppression, QEMU (QMP) and VirtualBox on-demand capture                          | [media](media.md), [0051](decisions/0051-screenshots-are-not-vm-state.md), [0042](decisions/0042-qemu-monitor-capture.md)                                                               |
| Tags                           | Implemented. One catalog for VMs, versions and screenshots                                                                                                              | [0050](decisions/0050-media-order-deletion-and-tags.md), [`tags.ts`](../packages/contracts/src/tags.ts)                                                                                 |
| Notes                          | Implemented. One Markdown file per VM, Vditor editor, `ETag` checks                                                                                                     | [0053](decisions/0053-vm-notes.md), [`notes/storage.ts`](../apps/api/src/notes/storage.ts)                                                                                              |
| Publication and visibility     | Implemented. VM-level `private`/`public`; media public exactly while the VM is                                                                                          | [0036](decisions/0036-vm-level-publication.md)                                                                                                                                          |
| Administration                 | Implemented. Agents, Registrations (paginated history), Repositories (incl. server connection test), Appearance, Application Updates                                    | [`pages/admin`](../apps/web/src/pages/admin), [0043](decisions/0043-registration-history-and-discovery-page.md)                                                                         |
| Application updates            | Implemented. Admin page relays to a host deployment service; disabled by default on MOON                                                                                | [0034](decisions/0034-deployment-and-admin-updates.md), [deployment §11](deployment.md#11-updating-from-admin--application-updates)                                                     |
| OVA import (CLI)               | Implemented. `emucat-agent import-ova` creates a VirtualBox master from an existing OVA                                                                                 | [0049](decisions/0049-ova-repository-import.md)                                                                                                                                         |
| Operation visibility           | Implemented. One read-only route per VM, polled by the VM Manage layout                                                                                                 | [0060](decisions/0060-operation-visibility.md)                                                                                                                                          |
| Archive Explorer               | Implemented. ZIP/ZIP64 and OVA (TAR), logical and physical views, text/Markdown/image/PDF/hex preview, single-file download; diskless                                   | [0056](decisions/0056-archive-explorer.md), [0057](decisions/0057-ova-tar-compatibility.md), [0061](decisions/0061-zip64-duplicate-records.md)                                          |
| Nested archive exploration     | Implemented in a browser worker: ZIP, JAR, TAR, OVA, GZIP/TGZ inside a version's archive, several levels deep                                                           | [0058](decisions/0058-browser-local-nested-archives.md), [`archive-local/`](../apps/web/src/archive-local)                                                                              |
| Disk Image Explorer            | Implemented on the server: RAW, VHD, QCOW2, VDI, VMDK (M5), ISO; MBR/GPT; FAT, NTFS, ISO 9660. Deflated images via a prepared index (M2) or an Embedded Seek Index (M4) | [0062](decisions/0062-disk-image-explorer.md)–[0066](decisions/0066-vmdk-disk-image-support.md), [section 15](#15-archive-explorer-and-disk-image-explorer)                             |

### Unsupported or partial

| Area                   | Limitation (source-verified unless noted)                                                                                                                                                                                                                  |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| VirtualBox             | Runs in place, local mode only; no restore onto a directory or remote modes; versions are OVA exports; an import creates a new machine ([0045](decisions/0045-virtualbox-masters-and-local-execution.md), [0046](decisions/0046-virtualbox-management.md)) |
| Agent platforms        | Pairing and running need DPAPI: Windows only. Elsewhere the agent builds and `discover` works, but `pair`/`run` refuse (`platform_store` in [`credentials.rs`](../agent/src/credentials.rs))                                                               |
| VM deletion            | No route deletes a catalog VM; versions and local copies can be removed ([README](../README.md#known-limitations))                                                                                                                                         |
| Disk formats           | VHDX recognized and refused (`disk_format_unsupported`); VMDK read for Stream Optimized and Monolithic Sparse with one embedded extent (M5, 0066), other VMDK variants refused; differencing/backing chains refused                                        |
| Filesystems            | exFAT, UDF, ext2/3/4, HFS recognized at most, not read; NTFS compressed/encrypted files, ADS and reparse points shown as unsupported                                                                                                                       |
| Nested archive formats | 7z, RAR, BZIP2, XZ, Zstandard, CAB, ARJ, LHA and non-stored/deflate ZIP methods are named and not opened ([0058 §3](decisions/0058-browser-local-nested-archives.md))                                                                                      |
| Repositories           | One active SSH repository; no HTTPS provider, replication or migration                                                                                                                                                                                     |
| Users                  | Single role, no user management, no password recovery other than the database ([authentication](authentication.md))                                                                                                                                        |
| Media                  | Implemented baseline: agent screenshots only; browser framebuffer uploads are future Workbench work                                                                                                                                                        |
| Scale-out              | One API process (presence, discovery, rate limits and caches are in memory, [0010](decisions/0010-agent-connections-and-discovery.md))                                                                                                                     |

## 4. Domain model and terminology

The terminology and constraints below describe the implemented native model. The approved
[unified VM model](browser-emulation/architecture/03-unified-vm-domain-model.md) extends the catalog, not the native contracts.

Definitions use the source's own names. The full rules are in [domain-model.md](domain-model.md); the schema is
[`apps/api/migrations`](../apps/api/migrations).

| Term                    | Definition                                                                                                                                                                                                                                                                                                                   |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Virtual machine**     | A catalog entry, `virtual_machines`, identified by `(emulator_type, vm_name)`. Private by default (`visibility`).                                                                                                                                                                                                            |
| **Emulator type**       | `86box`, `qemu` or `virtualbox` (`EMULATOR_TYPES` in [`emulator.ts`](../packages/contracts/src/emulator.ts); a `CHECK` constraint in the schema). `FILESYSTEM_EMULATOR_TYPES` are the directory-based ones.                                                                                                                  |
| **VM identity**         | `(emulator_type, vm_name)`. Never changes. Names are a conservative ASCII subset, compared ignoring case, original spelling kept ([0002](decisions/0002-vm-names.md), [`vm-name.ts`](../packages/contracts/src/vm-name.ts)). For 86Box/QEMU the name is the directory name; for VirtualBox a slug, linked to a machine UUID. |
| **Version**             | A row of `vm_versions`: one immutable, full, standalone archive, identified by UUID ([0003](decisions/0003-version-identity.md)). `kind` is `master` or `snapshot`.                                                                                                                                                          |
| **Master**              | The one current root version of a VM (a generated `master_marker` column keeps it unique). Can be replaced only by a remaster.                                                                                                                                                                                               |
| **Snapshot**            | A version whose `parent_version_id` is the version its files came from. History branches. Label `VM_NAME_YYYYMMDDhhmm` (UTC), not unique.                                                                                                                                                                                    |
| **Archive**             | The bytes of a version in the repository: a ZIP with an `.emucat-manifest.json` last entry (86Box/QEMU), or an OVA (VirtualBox). Key `archives/<type>/<name key>/<version id>.zip\|.ova`.                                                                                                                                    |
| **Manifest**            | The deterministic list of files, sizes and SHA-256 inside a ZIP; the authority for what a version restores ([0014](decisions/0014-archive-and-manifest.md)).                                                                                                                                                                 |
| **Repository**          | An archive store (`repositories`, `kind` SFTP). Which agents may use it: `agent_repositories`. Secrets never in the database.                                                                                                                                                                                                |
| **Agent**               | A paired `emucat-agent` installation (`agents`). Revoking keeps the row and drops the credential digest; re-pairing creates a new identity.                                                                                                                                                                                  |
| **Registration**        | A `registration_operations` row: one durable attempt to publish an archive. `mode`: `copy`, `transfer`, `snapshot`, `remaster`, `import`, `clone` (`REGISTRATION_MODES` in [`registration.ts`](../packages/contracts/src/registration.ts)).                                                                                  |
| **Local copy**          | A VM directory on an agent, tracked in `agent_vm_state` (source version, `contentStatus` `unverified`/`verified`/`modified`).                                                                                                                                                                                                |
| **Restore**             | A `restore_operations` row: one version extracted onto one agent, verified, published by a non-replacing rename.                                                                                                                                                                                                             |
| **Execution session**   | A `vm_sessions` row: one run of a VM on an agent, in `local`, `remote_volatile` or `remote_snapshot` mode (`EXECUTION_MODES` in [`execution.ts`](../packages/contracts/src/execution.ts)).                                                                                                                                   |
| **Working copy**        | A `vm_workspaces` row: the temporary copy behind a remote session, outside every base path.                                                                                                                                                                                                                                  |
| **Clone**               | A new VM whose master is the exact content of one version of another VM of the same type; keeps only informational `vm_clone_provenance`.                                                                                                                                                                                    |
| **Remaster**            | `vm_remaster_operations`: promote a snapshot to master (keeping its lineage) or replace the whole history with a local copy.                                                                                                                                                                                                 |
| **Publication**         | `virtual_machines.visibility = 'public'`. Version history is never public.                                                                                                                                                                                                                                                   |
| **Media**               | `vm_media`: screenshots (original, full JPEG, thumbnail), unique per VM and content hash, ordered, taggable; `vm_media_suppressions` remembers deleted bytes.                                                                                                                                                                |
| **Operation lifecycle** | Durable rows on the server mirrored by agent journals; reports repeat until acknowledged; terminal rows are kept as history.                                                                                                                                                                                                 |

```mermaid
classDiagram
  direction LR
  class VirtualMachine {
    emulator_type
    vm_name
    visibility
  }
  class Version {
    id UUID
    kind master or snapshot
    archive_key
    archive_sha256
  }
  class Repository
  class Agent
  class LocalCopy {
    source version
    contentStatus
  }
  class Registration {
    mode
    state
  }
  class Restore
  class Session {
    mode
    state
  }
  class Workspace
  class Media
  class Tag
  class Notes
  class CloneProvenance

  VirtualMachine "1" --> "1..*" Version : owns
  Version "0..1" <-- "0..*" Version : parent of
  Version "*" --> "1" Repository : stored in
  Agent "*" --> "*" Repository : may use
  Agent "1" --> "*" LocalCopy : holds
  LocalCopy "*" --> "0..1" Version : came from
  Registration "*" --> "0..1" Version : commits
  Restore "*" --> "1" Version : extracts
  Session "*" --> "1" Agent : runs on
  Workspace "1" --> "0..1" Session : runs
  VirtualMachine "1" --> "*" Media : screenshots
  VirtualMachine "*" --> "*" Tag : tagged
  Version "*" --> "*" Tag : tagged
  Media "*" --> "*" Tag : tagged
  VirtualMachine "1" --> "0..1" Notes : file on server
  VirtualMachine "1" --> "0..1" CloneProvenance : if cloned
```

### Invariants and lifecycle rules

- **Identity is immutable** and case-insensitive; renaming a directory makes a different VM.
- **One master per VM** (schema constraint, [0004](decisions/0004-schema-invariants.md)); a snapshot's parent belongs
  to the same VM.
- **Versions are immutable.** Archive, hash, size and creation time never change; only title, description and tags
  are editable; promotion and retirement are the two remaster transitions ([0048](decisions/0048-master-and-snapshot-lifecycle.md)).
- **Archives are never overwritten.** Uploads go to `archives/.staging/…`; publication is a hard link that cannot
  replace an existing object ([0012](decisions/0012-direct-agent-repository.md), [0013](decisions/0013-ssh-provider.md)).
- **A failed operation owns nothing.** A retry is a new operation with a new version UUID
  ([domain-model](domain-model.md#registration)).
- **Local content is trusted only if verified since the agent's latest connection** (`isLocalContentTrusted`).
- **Source preservation first.** A Transfer deletes a local VM only after a positive, matching confirmation of a
  verified, committed master.
- **Screenshots are not VM state** ([0051](decisions/0051-screenshots-are-not-vm-state.md)): they are excluded from
  archives, never block a transfer or removal, and are not restored.
- **A clone shares nothing** operational with its source ([0052](decisions/0052-vm-clones.md)).
  Independent clone Galleries may reference the same immutable image files
  ([0084](decisions/0084-native-session-exit-and-clone-gallery.md)).
- **A managed 86Box VM has one exact package binding.** Only an accounted-for Dry Run migration can
  change it. Apply moves the master and binding atomically and requires older local copies to be
  explicitly synced ([0085](decisions/0085-native-86box-version-migration.md)).
- **Notes belong to the identity**: no version operation touches them; a clone starts with none.

## 5. System architecture

### Browser foundation and approved future execution

The same catalog, immutable `(emulator_type, vm_name)` identity, user sessions and screenshot gallery serve both
models; B1 adds explicit browser ownership without widening native contracts. Pinned runtime configuration is later.
86Box, QEMU and VirtualBox remain native. The future PCjs runtime will run in a dedicated browser origin hosted by
the EmuCat Workbench, with no Windows Agent, server-side emulator or native archive/relay access. The Workbench
operates a session; EmuCat administers hardware, firmware, disk templates and immutable software/media libraries.
The first release is owner-only; public catalog and screenshots grant no private byte or execution rights.

The browser cold-boots a volatile session; Safe Stop captures working copies into RAM only. Explicit stopped Save
Local uses OPFS; Save Server uses authorized HTTP and a separate app-owned filesystem repository under `/opt/emucat`,
indexed by MariaDB. Save Both has independent destination results. For each machine disk and personal medium,
keep only the current server master, with checked revisions, CAS, receipts and historical recovery via matched backups.
The planned runtime vhost and storage volume fit existing Compose/proxy tooling. See [0067](decisions/0067-dual-vm-execution-model.md),
[0068](decisions/0068-private-first-browser-execution.md), [0069](decisions/0069-explicit-browser-media-persistence.md),
the [roadmap](browser-emulation/architecture/12-implementation-roadmap.md) and [qualification register](browser-emulation/qualification/outstanding-qualification-register.md).
B1 awaits separate authorization. The component and storage tables below describe the implemented system.

| Component               | Responsibility                                                                                                             | Where                                                                                                                          |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Web frontend            | React SPA: public catalog, administration, VM management, Archive Explorer UI and the nested-archive worker                | [`apps/web`](../apps/web)                                                                                                      |
| Backend API             | Fastify: REST under `/api/v1`, agent WebSocket, coordinators, media, notes, archive and disk reading, relay, clones        | [`apps/api`](../apps/api)                                                                                                      |
| Shared contracts        | Zod schemas, types, pure rules, protocol messages, language-neutral fixtures (read by Rust tests too)                      | [`packages/contracts`](../packages/contracts)                                                                                  |
| Windows agent           | Rust/Tokio headless executable: discovery, packaging, repository I/O, restore, launch, media sync                          | [`agent`](../agent)                                                                                                            |
| Database                | MariaDB: catalog, operations, users, sessions. No archive or media bytes                                                   | [`apps/api/migrations`](../apps/api/migrations)                                                                                |
| Repository access layer | Agent: `ArchiveRepository` (`sftp.rs`, `relay.rs`). Server: `RepositoryAccess` (`repository-access/ssh.ts`, via `ssh2`)    | [section 13](#13-repository-access-and-transfer-architecture)                                                                  |
| Media and notes storage | Server filesystem: `STORAGE_PATH/media`, `NOTES_PATH`                                                                      | [`storage/media-storage.ts`](../apps/api/src/storage/media-storage.ts), [`notes/storage.ts`](../apps/api/src/notes/storage.ts) |
| Deployment tooling      | `emucatctl` (Bash), the host deployment service (`apps/deployer`), Dockerfiles, Compose                                    | [`deploy`](../deploy), [`apps/deployer`](../apps/deployer)                                                                     |
| Reverse proxy           | External, TLS-terminating, not in this repository (an nginx example is)                                                    | [`deploy/nginx/emucat.example.conf`](../deploy/nginx/emucat.example.conf)                                                      |
| External dependencies   | 86Box, QEMU, VirtualBox (`VBoxManage`) on agent PCs; an OpenSSH server for the repository; GitHub (deploy key) for updates | —                                                                                                                              |

```mermaid
flowchart LR
  subgraph Client["Browser (untrusted)"]
    SPA["Web SPA + archive worker"]
  end
  subgraph Proxy["External reverse proxy (TLS)"]
    RP["nginx or similar"]
  end
  subgraph Server["Linux server, Docker (MARS / MOON)"]
    WEB["web: nginx, UID 101"]
    API["api: Fastify, UID 1000"]
    MEDIA[("data/media, data/notes")]
    STAGE[("data/transfers")]
  end
  subgraph Host["Server host, outside Docker"]
    DEP["emucat-deployer (Unix socket)"]
    CTL["emucatctl"]
    DB[("MariaDB")]
  end
  subgraph AgentPC["Windows PC (agent host)"]
    AG["emucat-agent"]
    VMS[("VM directories, state dir")]
    EMU["86Box / QEMU / VirtualBox"]
  end
  subgraph Repo["Repository host"]
    SFTP[("OpenSSH / SFTP archives")]
  end

  SPA -->|"HTTPS /, /api"| RP --> WEB -->|"internal network"| API
  API --> DB
  API --> MEDIA
  API --> STAGE
  API -->|"Unix socket + bearer token"| DEP --> CTL
  AG -->|"WSS /api/v1/agent/ws (control)"| RP
  AG -->|"HTTPS: media PUT, OVA import, relay chunks"| RP
  AG -->|"SFTP, agent key (data plane, preferred)"| SFTP
  API -->|"SFTP, server key, strict known_hosts (optional)"| SFTP
  AG --> VMS
  AG -->|"argv, no shell"| EMU
```

**Trust boundaries.** The browser is untrusted (every request is authenticated and validated by the API; the UI's
guards are cosmetic). Agents are authenticated by a bearer credential and their messages are strictly validated;
commands from the server carry identities, never paths ([protocol](protocol.md#messages)). The API container has no
deployment privilege; only the host deployment service and `emucatctl` do ([deployment §19](deployment.md#19-security-boundaries)).
Archives, disk images and guest filesystems are untrusted input everywhere.

**Control plane versus data plane.**

| Plane          | What travels                                                      | Path                                                                                                                                               |
| -------------- | ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Control        | Requests, identities, states, progress, results, acknowledgements | Browser ⇄ API (REST); API ⇄ agent (WebSocket, ≤ 64 KiB)                                                                                            |
| Data: archives | Version archives                                                  | Agent ⇄ repository (SFTP) by default; relay through the API only when the repository is unreachable; server ⇄ repository for clones and inspection |
| Data: media    | Screenshot originals                                              | Agent → API (`PUT`, by hash) → server media storage                                                                                                |
| Data: notes    | Markdown                                                          | Browser ⇄ API ⇄ `NOTES_PATH`                                                                                                                       |
| Data: explore  | One archive entry's bytes, or guest blocks                        | Repository → API (memory only) → browser                                                                                                           |

## 6. Repository map

```text
.
├── README.md                     product summary, quick start, commands, known limitations
├── package.json                  root scripts (pnpm); pnpm-workspace.yaml: apps/*, packages/*
├── compose.yaml                  development MariaDB only (127.0.0.1:3307)
├── .env.example                  development configuration; scripts/init-env.mjs writes .env
├── .github/workflows/ci.yml      CI: push to main and pull requests only
├── packages/contracts/           shared vocabulary
│   ├── src/                      one module per subject (protocol.ts, registration.ts, disk-explorer.ts, …); index.ts re-exports
│   ├── fixtures/                 language-neutral test vectors, also read by agent tests
│   └── test/
├── apps/api/                     Fastify API
│   ├── src/server.ts, app.ts     entry point; dependency-injected app builder
│   ├── src/routes/               one file per route group; browser.ts wires them
│   ├── src/<domain>/             coordinators and services (registration, restore, execution, workspaces, …)
│   ├── src/archives/             archive inspection, Archive Explorer, ZIP/TAR readers, previews
│   ├── src/disk/                 Disk Image Explorer: formats/, fs/, deflate/, partitions, sessions
│   ├── migrations/               forward-only SQL (0001–0022)
│   ├── ntfs-wasm/, deflate-wasm/ Rust crates compiled to the committed wasm/*.wasm
│   ├── scripts/                  reproducible WebAssembly builds, disk fixture generator
│   ├── test/                     Vitest unit and integration tests (MariaDB-backed)
│   └── e2e/                      end-to-end tests with the real agent (Windows)
├── apps/web/                     React SPA
│   ├── src/main.tsx, App.tsx     data router; declarative routes
│   ├── src/api.ts                the only API client
│   ├── src/components/           feature components; ui/ primitives; operations/; archive-explorer/
│   ├── src/pages/                public pages; admin/; admin/vm/ (VM Manage sections)
│   ├── src/archive-local/        browser worker for nested archives
│   ├── test/                     Vitest + Testing Library (jsdom)
│   └── e2e/                      real-browser tests (Playwright core, installed Edge/Chrome)
├── apps/deployer/                host deployment service (Unix socket); integration/ tests
├── agent/                        Rust agent (crate emucat-agent)
│   ├── src/main.rs, cli.rs       executable and commands; lib.rs documents module boundaries
│   ├── tests/                    integration tests (sftp, packaging, restore, … real_* opt-in)
│   └── examples/                 fake_emulator, fake_vboxmanage used by tests
├── deploy/                       bin/emucatctl, compose.yaml, docker/, config/*.example, nginx/, sql/, systemd/, test/
├── infra/docker/sftp-test/       OpenSSH container for SFTP and e2e tests
└── docs/
    ├── *.md                      guides (architecture, domain model, agent, protocol, api, testing, deployment, …)
    ├── decisions/                ADRs 0001–0066
    ├── reports/                  milestone implementation and assessment reports
    └── runbook-00NN-mars.md      per-release deployment runbooks
```

### Entry points per subsystem

| Subsystem       | Start here                                                                                                                                                         |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| API process     | [`server.ts`](../apps/api/src/server.ts) → [`app.ts`](../apps/api/src/app.ts) (`buildApp`) → [`routes/browser.ts`](../apps/api/src/routes/browser.ts)              |
| Agent WebSocket | [`routes/agent-ws.ts`](../apps/api/src/routes/agent-ws.ts) → [`agents/hub.ts`](../apps/api/src/agents/hub.ts)                                                      |
| Configuration   | [`config.ts`](../apps/api/src/config.ts), [`env.ts`](../apps/api/src/env.ts)                                                                                       |
| Migrations      | [`db/migrate.ts`](../apps/api/src/db/migrate.ts), [`db/migrate-cli.ts`](../apps/api/src/db/migrate-cli.ts)                                                         |
| Web app         | [`main.tsx`](../apps/web/src/main.tsx), [`App.tsx`](../apps/web/src/App.tsx), [`navigation.ts`](../apps/web/src/navigation.ts), [`api.ts`](../apps/web/src/api.ts) |
| Agent           | [`main.rs`](../agent/src/main.rs), [`cli.rs`](../agent/src/cli.rs), [`lib.rs`](../agent/src/lib.rs), [`connectivity.rs`](../agent/src/connectivity.rs)             |
| Contracts       | [`index.ts`](../packages/contracts/src/index.ts), [`protocol.ts`](../packages/contracts/src/protocol.ts)                                                           |
| Deployment      | [`deploy/bin/emucatctl`](../deploy/bin/emucatctl), [`deploy/compose.yaml`](../deploy/compose.yaml), [`apps/deployer/src/main.ts`](../apps/deployer/src/main.ts)    |
| CI              | [`.github/workflows/ci.yml`](../.github/workflows/ci.yml)                                                                                                          |

## 7. Technology stack and toolchain

Versions are from manifests and lockfiles at the analyzed commit. "Observed" versions come from reports describing the
owner's workstation and are not requirements.

| Technology        | Required / pinned                                                                                                                                                                 | Observed (workstation, [testing](testing.md#prerequisites-on-windows-11)) |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Node.js           | `engines` `>=22.22.2 <23`; `.node-version` `22.22.3`; images `node:22.22.3-bookworm-slim`                                                                                         | 22.22.3                                                                   |
| pnpm              | `packageManager` `pnpm@12.10.1` (via Corepack)                                                                                                                                    | 12.10.1                                                                   |
| TypeScript        | `~6.0.3`; strict, `noUncheckedIndexedAccess`, `verbatimModuleSyntax`, NodeNext ([`tsconfig.base.json`](../tsconfig.base.json))                                                    | —                                                                         |
| React             | `react`/`react-dom` `^19.3.1`; `react-router` `^8.5.1` (data router)                                                                                                              | —                                                                         |
| Build (web)       | Vite `^8.3.5`, `@vitejs/plugin-react` `^6.2.1`                                                                                                                                    | —                                                                         |
| Backend           | Fastify `^5.12.8`, `@fastify/websocket`, `@fastify/cookie`, Zod `^4.6.7`, `mysql2`, `sharp` `~0.34.5`, `ssh2`, `@node-rs/argon2`, pino                                            | —                                                                         |
| UI                | Bootstrap `^5.3.8`; `lucide-react` `1.69.0` (only icon library); `@dnd-kit/*`; `react-select`; Vditor `4.0.1`; DOMPurify `3.4.17`; `pdfjs-dist` `6.5.438`; `fflate` `0.8.3`       | —                                                                         |
| Rust (agent)      | Edition 2024, `rust-version = "1.85"`; CI uses `stable`; `Cargo.lock` committed                                                                                                   | Rust 1.99.0                                                               |
| Agent crates      | Tokio (current-thread), `tokio-tungstenite`, `reqwest` (native-tls/SChannel), `russh` + `russh-sftp`, `zip` 7.3 (reading), own `zip_writer.rs` (writing), `notify`, `windows-sys` | —                                                                         |
| WebAssembly       | `apps/api/ntfs-wasm` and `apps/api/deflate-wasm`, Rust `1.99.0` pinned by `rust-toolchain.toml`, target `wasm32-unknown-unknown`; outputs committed in `apps/api/wasm/`           | —                                                                         |
| MariaDB           | Development and CI image `mariadb:11.8`; MOON host 10.11.14 validated for this release; `utf8mb4_uca1400_ai_ci`                                                                   | MariaDB in Docker Desktop                                                 |
| Docker / Compose  | Docker Engine 24+ with Compose v2 and BuildKit on servers                                                                                                                         | Docker Desktop 29.9.3, Compose 5.7.0                                      |
| Web runtime image | `nginxinc/nginx-unprivileged:1.28.0-alpine`                                                                                                                                       | —                                                                         |
| Tests             | Vitest `^5.1.0`, Testing Library, jsdom; `playwright-core` `1.56.1` driving an installed browser; `cargo test`; cargo-fuzz (nightly, opt-in)                                      | —                                                                         |
| Lint / format     | ESLint 10 + typescript-eslint + react-hooks; Prettier 3; rustfmt; Clippy `-D warnings`                                                                                            | —                                                                         |

Conventions: pnpm workspaces (`apps/*`, `packages/*`), `--frozen-lockfile` everywhere, `allowBuilds` limited to
`esbuild` and `sharp` ([`pnpm-workspace.yaml`](../pnpm-workspace.yaml)). There is no root `install` script on purpose.
Dependency versions and their reasons: [0001](decisions/0001-technology-choices.md).

## 8. Backend architecture

**Initialization.** [`server.ts`](../apps/api/src/server.ts) loads `.env` (`loadDotEnv`), validates configuration
(`loadConfig`, failing with the variable's name), creates the pool, loads migrations for readiness, builds
`BrowserDependencies`, calls `buildApp`, announces the setup token if setup is pending, checks media storage, listens,
and shuts down on `SIGINT`/`SIGTERM`/`SIGBREAK` with a 10 s forced exit. The API never migrates on startup.

**`buildApp`** ([`app.ts`](../apps/api/src/app.ts)) is dependency-injected so tests can build it without a database.
It installs the Zod validator compiler and the common error handler, registers the WebSocket plugin, then, when
`browser` dependencies are given, constructs the coordinators and wires them to the `AgentHub`: registrations,
VirtualBox, restores, execution, captures, workspaces, removals, deletions, remasters, transfers, server clones,
archive inspection, Archive Explorer and Disk Explorer. Background sweeps start here and stop in `onClose` hooks.

**Configuration.** Environment only ([`config.ts`](../apps/api/src/config.ts)); every numeric limit has a range and a
default, and an invalid value stops startup. Development values: [`.env.example`](../.env.example); server values:
[`deploy/config/app.env.example`](../deploy/config/app.env.example) and [deployment §5](deployment.md#5-configuration-files-and-environment-variables).

**Routes.** One file per group in [`src/routes`](../apps/api/src/routes), each a `register…Routes(parent, deps, …)`
function that opens an encapsulated Fastify scope, adds guard hooks, and declares Zod schemas from
`@emucat/contracts` for `params`, `querystring` and `body`. [`admin-clones.ts`](../apps/api/src/routes/admin-clones.ts)
is a compact representative. Agent-facing HTTP routes (`agent-media.ts`, `agent-ova-imports.ts`,
`agent-repository-relay.ts`, `agent-pairing.ts`) authenticate the agent's bearer credential instead.

**Authentication and authorization.** [`auth/guards.ts`](../apps/api/src/auth/guards.ts): `requireSameOrigin`
(Origin / `Sec-Fetch-Site`, also on sign-in), `requireSession` (cookie → `user_sessions` digest, idle and absolute
TTL), CSRF header `X-CSRF-Token` on state-changing session routes, `requireAdmin`, `noStore`. Passwords: Argon2id.
Agents: [`auth/agent-auth.ts`](../apps/api/src/auth/agent-auth.ts), credential digest lookup before the WebSocket
handshake. Rate limits are in memory ([`rate-limiter.ts`](../apps/api/src/auth/rate-limiter.ts)).

**Validation.** Zod schemas from contracts, unknown fields rejected; [`validation.ts`](../apps/api/src/validation.ts).

**Errors.** [`errors.ts`](../apps/api/src/errors.ts): throw `ApiError(status, code, message)`; every failure has the
shape `{ error: { code, message, requestId, details? } }`; 5xx causes go to the log only. Codes are stable and the web
app maps them to text (e.g. `DISK_EXPLORER_ERROR_TEXT`, `CLONE_REFUSAL_TEXT` in contracts).

**Services and database access.** Coordinators own their SQL (`registration/coordinator.ts`, `restore/coordinator.ts`,
`agents/pairing.ts`, `catalog/repository.ts`, …) with `mysql2` prepared statements on one pool; multi-statement mode
exists only on the migration runner's connection ([0005](decisions/0005-migrations.md)). Invariants are enforced by
constraints wherever possible ([0004](decisions/0004-schema-invariants.md)); state transitions use row locks and
transactions, and duplicate-key errors are mapped to domain refusals (see `CloneCoordinator`).

**Operations and background work.** Long work is a durable row driven by the agent's repeated reports
([0015](decisions/0015-registration-state-machine.md), [0030](decisions/0030-session-durability.md)) or by the
server's own runners (`ServerCloneRunner`, `TransferService`). Periodic sweeps: `WorkspaceCoordinator.start`,
`VersionDeletionCoordinator.start`, `RemasterCoordinator.start`, `CaptureCoordinator.start`; recovery of relays and
server clones runs `onReady`. Capability checks (`hub.isCloneCapable`, `restoreCapabilities`, …) gate dispatch to
agents that announced support.

**Resource admission.** Bounded concurrency with explicit refusals rather than unbounded queues: archive inspection
(`inspection_busy`), previews (`preview_busy`), single-file downloads (`download_busy`), open disks (4, `disk_busy`),
Deflate workers (3) and NTFS workers (2) with memory reservations, segment decodes (2 running, 32 waiting), relayed
transfers and clones (`TRANSFER_MAX_CONCURRENT`, `transfer_busy`, `transfer_staging_full`), media uploads
(`MEDIA_MAX_CONCURRENT_UPLOADS`). Limits: [`archives/policy.ts`](../apps/api/src/archives/policy.ts),
[`disk/policy.ts`](../apps/api/src/disk/policy.ts), [`transfers/policy.ts`](../apps/api/src/transfers/policy.ts).

**Cancellation.** `AbortSignal` is threaded from the request through `RepositorySession`/`ObjectReader` reads and the
disk `ReadContext` ([0056 §2](decisions/0056-archive-explorer.md), [0062](decisions/0062-disk-image-explorer.md)); a
closed request releases SFTP handles. Agent operations are cancelled with `server.*_cancel` messages.

**Concurrency control.** One API process by design. Per-VM and per-agent serialization (one registration or restore
per agent; remaster `exporting` at most one per VM), row locks for pairing and deletions, the history `revision`
checked against what the browser showed ([0048](decisions/0048-master-and-snapshot-lifecycle.md)).

**Cleanup and reconciliation.** Agents send `*_sync` messages on every connection; the server reconciles operations,
removals and deletions ([`cleanup/`](../apps/api/src/cleanup)). Staging directories are adopted or removed at start
([0055 §3](decisions/0055-server-repository-access.md)). Media staging older than an hour is removed at start; orphan
media files are only reported ([media](media.md#recovery-and-cleanup)).

**Logging.** pino with `authorization` and `cookie` headers redacted; `RequestLogController`
([`request-logging.ts`](../apps/api/src/request-logging.ts)) keeps routine reads out of `info`; `LOG_PRETTY` for
development, JSON in production. Never log secrets, credentials, keys or archive contents.

**Read before changing backend behavior:** `app.ts`, `routes/browser.ts`, `errors.ts`, `auth/guards.ts`, the
coordinator of the area, the matching contract module, the ADRs it cites in its comments, and the closest test file in
`apps/api/test` (helpers: `test-database.ts`, `server-world.ts`, `version-world.ts`, `agent-helpers.ts`,
`sftp-server.ts`).

## 9. Frontend architecture

**Initialization.** [`main.tsx`](../apps/web/src/main.tsx) imports Bootstrap and `styles.css`, creates a data router
with one splat route rendering [`App.tsx`](../apps/web/src/App.tsx) (so the notes editor can block navigation), under
`StrictMode`. `App` provides theme and auth and declares the routes.

**Routing and navigation** ([0054](decisions/0054-navigation.md), [architecture](architecture.md#navigation)). Two
levels, defined in [`navigation.ts`](../apps/web/src/navigation.ts): the header ([`Layout.tsx`](../apps/web/src/components/Layout.tsx))
with **Catalog** and, for administrators, **Admin**, plus the GitHub link and theme and account menus; and one
contextual sidebar ([`SidebarLayout.tsx`](../apps/web/src/components/SidebarLayout.tsx)) used by
[`AdminLayout.tsx`](../apps/web/src/pages/admin/AdminLayout.tsx) or [`VmManageLayout.tsx`](../apps/web/src/pages/admin/vm/VmManageLayout.tsx).
The catalog is the only way into a VM's management. Navigation state is in the URL. Old addresses redirect.

**Public and administrative areas.** Public: `/`, `/vms/:emulatorType/:vmName`, `/login`, `/setup`. Guarded:
`RequireSession`, `RequireAdmin` in [`Guards.tsx`](../apps/web/src/components/Guards.tsx); guards only decide what
renders, the API enforces.

**API client.** [`api.ts`](../apps/web/src/api.ts) is the only file that calls the API; it validates every response
with contract schemas, keeps the CSRF token in memory, and throws `ApiRequestError` carrying the server's `code`.

**State management.** No global store. Auth in [`auth.tsx`](../apps/web/src/auth.tsx), theme in
[`theme.tsx`](../apps/web/src/theme.tsx) (`auto`/`light`/`dark`), data in hooks: [`useAsync.ts`](../apps/web/src/useAsync.ts),
[`usePolledData.ts`](../apps/web/src/usePolledData.ts) (pauses when the tab is hidden), and per-VM context from the VM
Manage layout. Server state is authoritative: the UI tracks operations from the server's record, not local flags.

**Shared components to reuse.**

| Need                         | Reuse                                                                                                                                                                                              |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Actions, toolbars            | `IconButton`, `IconToggleButton`, `IconLink`, `Toolbar*` in [`components/ui/IconButton.tsx`](../apps/web/src/components/ui/IconButton.tsx)                                                         |
| Metadata                     | `InfoPopover` in [`ui/Popover.tsx`](../apps/web/src/components/ui/Popover.tsx)                                                                                                                     |
| Status                       | `StatusChip` in [`ui/StatusChip.tsx`](../apps/web/src/components/ui/StatusChip.tsx)                                                                                                                |
| File icons                   | `FileTypeIcon`, `fileIconKind` in [`ui/FileTypeIcon.tsx`](../apps/web/src/components/ui/FileTypeIcon.tsx)                                                                                          |
| Confirmation dialogs         | `ConfirmDialog`, `ConfirmByName`, `InfoDialog` in [`Dialogs.tsx`](../apps/web/src/components/Dialogs.tsx)                                                                                          |
| Loading, empty, error states | `LoadingState`, `EmptyState`, `ErrorState`, `FormError`, `describeError` in [`States.tsx`](../apps/web/src/components/States.tsx)                                                                  |
| Operation feedback           | `VmOperationsProvider`, `useVmOperations`, `OperationIndicator`, `OperationsSummary`, `OperationNotices`, `VersionOperations` in [`components/operations/`](../apps/web/src/components/operations) |
| Tags                         | [`Tags.tsx`](../apps/web/src/components/Tags.tsx), [`TagList.tsx`](../apps/web/src/components/TagList.tsx)                                                                                         |

**Conventions** ([ui-conventions](ui-conventions.md)). Lucide is the only icon library, imported by name; four rules
(actions as icon buttons in toolbars, navigation with icon and label, one Info popover per subject, status as chips);
unavailable actions are hidden if inapplicable, disabled **with a reason** if temporarily unavailable; destructive
actions confirm; Bootstrap variables for colors so both themes work; ≥ 32 px targets (44 px coarse pointers);
breakpoint 992 px for the sidebar, 768 px for Archive Explorer's two panes, 576 px for popover sheets. Accessibility
is tested by role and name.

**Areas.**

- **VM management**: `pages/admin/vm/` — General (`VmGeneralPage`), Version History (`VmVersionsPage` +
  [`Versions.tsx`](../apps/web/src/components/Versions.tsx), [`Snapshots.tsx`](../apps/web/src/components/Snapshots.tsx),
  [`Remaster.tsx`](../apps/web/src/components/Remaster.tsx), [`Clone.tsx`](../apps/web/src/components/Clone.tsx),
  [`Restore.tsx`](../apps/web/src/components/Restore.tsx)), Local copies (`VmCopiesPage`, `Cleanup.tsx`,
  `VirtualBoxSource.tsx`), Notes (`VmNotesPage`, `VmNotes.tsx`, `MarkdownEditor.tsx`), Screenshots
  (`VmScreenshotsPage`, `Gallery.tsx`, `ReorderScreenshots.tsx`, `CaptureScreenshot.tsx`). Run and verify:
  [`Execution.tsx`](../apps/web/src/components/Execution.tsx).
- **Version History** ([0059](decisions/0059-version-history-icon-toolbars.md)): compact cards with one icon toolbar
  (run and restore, management, lifecycle, information), branch collapse, Info on demand, operations inline.
- **Archive Explorer** ([archive-explorer.md](archive-explorer.md)): [`ArchiveExplorer.tsx`](../apps/web/src/components/ArchiveExplorer.tsx)
  dialog, [`archive-explorer/`](../apps/web/src/components/archive-explorer) (`Tree.tsx`, `FilePanel.tsx`,
  `viewers.tsx`, `PdfViewer.tsx`, `chrome.tsx`, `source.ts`), and the worker in [`archive-local/`](../apps/web/src/archive-local).
- **Disk Image Explorer**: same dialog; [`DiskPanel.tsx`](../apps/web/src/components/archive-explorer/DiskPanel.tsx)
  (Disk and Partition overviews, Hex mode), disk/partition/guest rows in `Tree.tsx`, `guestSource` in `source.ts`.

## 10. Agent architecture

The module map is the doc comment of [`agent/src/lib.rs`](../agent/src/lib.rs); `main.rs` is thin.

| Concern                | Implementation                                                                                                                                                                                                                                                                                             |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Initialization         | [`main.rs`](../agent/src/main.rs) builds a current-thread Tokio runtime; [`cli.rs`](../agent/src/cli.rs) (clap) commands: `run` (default), `pair`, `unpair`, `discover`, `media-status`, `cache-status`, `repository-check`, `repository-passphrase`, `launch-check`, `import-ova`, `check-config`, `info` |
| Configuration          | [`config.rs`](../agent/src/config.rs); TOML ([`agent.example.toml`](../agent/agent.example.toml)), env `EMUCAT_AGENT_*`, CLI; precedence CLI > env > file; unknown keys are errors; holds no secrets                                                                                                       |
| Registration (pairing) | [`pairing.rs`](../agent/src/pairing.rs): device code, polling secret, one-time credential ([protocol](protocol.md#pairing))                                                                                                                                                                                |
| Credentials            | [`credentials.rs`](../agent/src/credentials.rs): `CredentialStore`, DPAPI (`credential.dpapi` in the state dir); repository key passphrases also DPAPI; refuses elsewhere                                                                                                                                  |
| Server communication   | [`connectivity.rs`](../agent/src/connectivity.rs): outbound WSS with bearer header, heartbeats, reconnection, `*_sync` on connect; HTTPS only (HTTP only to loopback); no redirects; [`protocol.rs`](../agent/src/protocol.rs) mirrors contracts                                                           |
| Emulator adapters      | [`emulators.rs`](../agent/src/emulators.rs), [`launcher.rs`](../agent/src/launcher.rs), [`process.rs`](../agent/src/process.rs), [`qmp.rs`](../agent/src/qmp.rs), `virtualbox*.rs`                                                                                                                         |
| Local discovery        | [`discovery.rs`](../agent/src/discovery.rs) (markers, bounded, read-only), [`virtualbox.rs`](../agent/src/virtualbox.rs) (`VBoxManage`)                                                                                                                                                                    |
| VM lifecycle           | [`execution.rs`](../agent/src/execution.rs) (sessions journaled before start), [`verification.rs`](../agent/src/verification.rs), [`removal.rs`](../agent/src/removal.rs), [`workspaces.rs`](../agent/src/workspaces.rs)                                                                                   |
| Packaging              | [`packaging.rs`](../agent/src/packaging.rs) + [`zip_writer.rs`](../agent/src/zip_writer.rs) + [`seek_index.rs`](../agent/src/seek_index.rs); [`archives.rs`](../agent/src/archives.rs) (exclusions, keys); [`ova.rs`](../agent/src/ova.rs)                                                                 |
| Restore                | [`restore.rs`](../agent/src/restore.rs), [`extraction.rs`](../agent/src/extraction.rs) (untrusted input, [0022](decisions/0022-safe-zip-extraction.md)), [`archive_cache.rs`](../agent/src/archive_cache.rs)                                                                                               |
| Transfers              | [`repository.rs`](../agent/src/repository.rs) (`ArchiveRepository`, safe keys), [`sftp.rs`](../agent/src/sftp.rs), [`relay.rs`](../agent/src/relay.rs), [`archive_deletion.rs`](../agent/src/archive_deletion.rs)                                                                                          |
| Screenshots and media  | [`media.rs`](../agent/src/media.rs), [`media_queue.rs`](../agent/src/media_queue.rs) (durable JSON queue, spool ≤ 1 GiB), [`media_sync.rs`](../agent/src/media_sync.rs), [`capture.rs`](../agent/src/capture.rs), [`virtualbox_capture.rs`](../agent/src/virtualbox_capture.rs)                            |
| Background tasks       | Media watcher and reconciliation (every 300 s by default), VirtualBox monitor, session watchers, operation workers                                                                                                                                                                                         |
| Recovery               | Every operation is journaled in the state dir (registration, restore, removals, sessions, workspaces); on restart it completes or rolls back, and reports again until acknowledged ([0015](decisions/0015-registration-state-machine.md), [0030](decisions/0030-session-durability.md))                    |
| Logging                | [`logging.rs`](../agent/src/logging.rs): `tracing`, `text` or `json`; transport crates capped at `info` so headers never print                                                                                                                                                                             |

**Platform assumptions.** Windows x64 is the product target. Platform code is confined to `platform.rs`,
`shutdown.rs`, `process.rs` (Windows module), `credentials.rs` and default paths. Linux builds and runs nearly all
tests (CI does), but cannot pair or launch. Junctions stand in for directory links in Windows tests
([testing](testing.md#platform-specific-filesystem-semantics)).

**Protocol versioning and compatibility.** `PROTOCOL_VERSION = 1` in both
[`protocol.ts`](../packages/contracts/src/protocol.ts) and [`protocol.rs`](../agent/src/protocol.rs), tested against
[`wire-examples.json`](../packages/contracts/fixtures/wire-examples.json). New features are **additive messages**
plus a **capability** the agent announces (`agent.registration_sync`, `agent.restore_sync` capabilities, execution
capabilities such as `qemuScreenshot`, VirtualBox flags); the server dispatches only to capable agents. The server
refuses unknown message types from agents, so **the server must be deployed before an agent that sends something
new**. A breaking change increments `PROTOCOL_VERSION` in both languages with fixtures and docs
([protocol](protocol.md#versioning)).

**Release executable.** `cargo build --release` (thin LTO, stripped). CI's Windows job uploads
`emucat-agent-windows-x64` (on pushes to `main` and PRs). The crate version stays `0.1.0` across milestones, so a
build is identified by the executable's **SHA-256** and, for M4, by its "Archive built" log fields
([M4 report §10](reports/emucat-m4-seekable-archive-packaging-report.md)). Agents are updated **by hand**, keeping
`emucat-agent.previous.exe` ([runbook 0065 §3.2](runbook-0065-mars.md)). On the owner's workstation a live agent runs
from `agent\target\release`: build release artifacts with a separate `CARGO_TARGET_DIR` so it is never overwritten.

## 11. Emulator integrations

This table covers native integrations. Browser engines are planned separately; do not add them to the native Agent or protocol.

| Aspect          | 86Box                                                                                      | QEMU                                                                                                                                                                         | VirtualBox                                                                                                                       |
| --------------- | ------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Discovery       | Directory under `[emulators.86box] base_path` with a root `86box.cfg`                      | Directory under the QEMU base path with `run.bat`, `run.cmd`, `run-win.bat`, `run-win.cmd`, `run-mac.sh` or `run-linux.sh` ([0011](decisions/0011-qemu-launcher-markers.md)) | `VBoxManage list vms` + `showvminfo` per UUID, bounded; read-only ([0044](decisions/0044-virtualbox-discovery.md))               |
| VM identity     | `vm_name` = directory name                                                                 | `vm_name` = directory name                                                                                                                                                   | `vm_name` = catalog slug; `virtualbox_sources` links one `(agent, machine UUID)`, changed only by an administrator               |
| Configuration   | `86box.cfg`                                                                                | `emucat-launch.json` profile, else a plain-QEMU `run*.bat/.cmd` **parsed, never executed**                                                                                   | VirtualBox's own machine settings                                                                                                |
| Execution       | `86Box.exe --vmpath … --vmname … --noconfirm …\86box.cfg`, no shell                        | `qemu-system-<system>.exe` next to the configured executable, checked arguments, `-qmp stdio` appended                                                                       | `VBoxManage` start, ACPI shutdown, power off, by UUID; in place, `local` mode only                                               |
| State detection | Process identity: PID + creation time + image ([0029](decisions/0029-process-identity.md)) | Same, plus QMP over stdio while attached                                                                                                                                     | Polled machine state ([0047](decisions/0047-virtualbox-import-links-and-polling.md))                                             |
| Screenshots     | Files under `screenshots/` (any depth): png, jpg, bmp, ppm                                 | `.ppm` in the VM root; on-demand capture via QMP ([0042](decisions/0042-qemu-monitor-capture.md))                                                                            | `controlvm <uuid> screenshotpng` on demand                                                                                       |
| Archive format  | ZIP + manifest                                                                             | ZIP + manifest                                                                                                                                                               | OVA export (TAR) ([0045](decisions/0045-virtualbox-masters-and-local-execution.md))                                              |
| Packaging       | `packaging.rs`; `screenshots/` excluded                                                    | `packaging.rs`; root `.ppm` excluded                                                                                                                                         | `virtualbox_registration.rs` (powered-off machine exported)                                                                      |
| Restore         | Extract to `base_path/vm_name` (or a workspace)                                            | Same                                                                                                                                                                         | Import creates a new machine, offered for linking ([0046](decisions/0046-virtualbox-management.md))                              |
| Limitations     | Graceful stop via window close                                                             | Graceful stop needs guest ACPI; after an agent restart only force-stop; complex scripts need a profile                                                                       | No remote modes; OVA disks browsable read-only when their VMDK is one of the three profiles of 0066; other VMDK variants refused |

**Common abstractions.** `EmulatorType` and `VmName` ([`emulators.rs`](../agent/src/emulators.rs)), the shared rules
and fixtures in contracts (`vm-roots.json`, `discovery-rules.json`, `archive-paths.json`), `ArchiveRepository`, the
registration state machine, the launcher's `SpawnRequest`/process identity, and media rules per emulator
([`media.rs`](../agent/src/media.rs)). VirtualBox-specific code is isolated in `virtualbox*.rs` (agent) and
[`apps/api/src/virtualbox`](../apps/api/src/virtualbox) (server).

## 12. Persistence and storage architecture

The table describes implemented storage. The future [Browser Media Repository](browser-emulation/architecture/07-browser-storage-and-persistence.md)
keeps current masters separately from native archive/version storage.

| Data                                     | Owner                                   | Location                                                                                                                 |
| ---------------------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Catalog, versions, operations, users     | API                                     | MariaDB (`emucat` locally, `emucat-db` on servers)                                                                       |
| Screenshots (original, full, thumbnail)  | API                                     | `STORAGE_PATH/media/{originals,full,thumbnails}/<xx>/<uuid>.<ext>`, `media/staging/` ([media](media.md#storage))         |
| Notes                                    | API                                     | `NOTES_PATH/<emulator>/<vm name>/<vm name> - notes.md`; the only copy                                                    |
| Relay and clone staging                  | API                                     | `TRANSFER_STAGING_PATH` (`data/transfers` on servers), one UUID directory per transfer; rows in `repository_transfers*`  |
| Version archives                         | Repository (written by agent or server) | `archives/<type>/<name key>/<version id>.zip\|.ova`; staging `archives/.staging/`                                        |
| Agent credential, journals, queue, spool | Agent                                   | Agent state directory (`credential.dpapi`, operation journals, media queue and spool, `virtualbox-captures`, workspaces) |
| Agent build/download staging, cache      | Agent                                   | `[storage] staging_dir`, `cache_dir` (LRU, default 20 GiB), both outside every VM directory                              |
| Local VM copies                          | Agent PC                                | `base_path/vm_name`; transient `.emucat-restoring-{id}`, `.emucat-replaced-{id}`, `.emucat-removing-{id}`                |
| Deployment state, backups                | `emucatctl` / deployer                  | `/opt/emucat/{state,releases,repo.git,backups}` ([deployment §1](deployment.md#1-architecture))                          |
| Explorer caches                          | API memory only                         | Archive index cache, block caches, Deflate indexes and segments; never on disk                                           |

```mermaid
erDiagram
  virtual_machines ||--|{ vm_versions : "owns"
  vm_versions ||--o{ vm_versions : "parent of"
  repositories ||--o{ vm_versions : "stores"
  agents ||--o{ agent_repositories : "may use"
  repositories ||--o{ agent_repositories : "granted"
  agents ||--o{ agent_vm_state : "local copies"
  virtual_machines ||--o{ agent_vm_state : "held as"
  virtual_machines ||--o{ registration_operations : "registered by"
  vm_versions ||--o{ restore_operations : "restored by"
  agents ||--o{ vm_sessions : "runs"
  vm_workspaces ||--o| vm_sessions : "runs"
  virtual_machines ||--o{ vm_media : "screenshots"
  tags ||--o{ vm_tags : ""
  tags ||--o{ vm_version_tags : ""
  tags ||--o{ vm_media_tags : ""
  virtual_machines ||--o| vm_clone_provenance : "cloned from"
  virtual_machines ||--o| virtualbox_sources : "linked machine"
  vm_versions ||--o| vm_version_deletions : "being deleted"
  virtual_machines ||--o{ vm_remaster_operations : "remastered"
  repository_transfers ||--o{ repository_transfer_chunks : "chunks"
```

Tables not drawn: `users`, `user_sessions`, `system_bootstrap`, `agent_pairing_requests`, `vm_verifications`,
`local_copy_removals`, `qemu_captures`, `virtualbox_operations`, `vm_media_suppressions`, `repository_server_checks`,
`schema_migrations`; view `public_catalog_card_media`.

**Migration conventions** ([0005](decisions/0005-migrations.md)). Plain SQL in `apps/api/migrations`, named
`NNNN_description.sql`, applied in order by `pnpm db:migrate` (servers: `emucatctl update`). Forward-only, checksummed
(an applied file must never change), serialized with `GET_LOCK`, recorded before and marked after; a failed DDL stops
further runs. Readiness is 503 until every migration of the build is applied. The next number is `0022`.
`apps/api/test/migrations.test.ts` and the `*-schema.test.ts` files test them.

**Temporary data and cleanup.** Agent staging is removed with its operation; the archive cache evicts by LRU; server
staging is bounded and swept; media staging older than an hour is removed at start; orphan media are reported only;
repository staging objects are deleted by their operation; a rare crash window can leave an unreferenced archive
([README](../README.md#known-limitations)).

**Backups.** `emucatctl` dumps the database before every update. Media, notes and `config/` are **not** in dumps and
need host backups ([deployment §12](deployment.md#12-backups-and-recovery)). Repository archives are the owner's to
back up; the database refers to them by key and hash.

## 13. Repository access and transfer architecture

This section describes native archives only. Browser media must never use these repositories, credentials or relays.

**Configuration.** Repository metadata lives in `repositories` (Repositories page). Each agent's access is in its
`agent.toml` section `[repositories."<uuid>"]`: host, port, username, remote root, private key path, host key
fingerprints and/or `known_hosts`, timeouts, `transport` (`auto` | `sftp` | `relay`). The server's own access is
`REPOSITORY_SSH_PRIVATE_KEY_PATH`, `REPOSITORY_SSH_KNOWN_HOSTS_PATH`, optional passphrase file, and an optional
`serverHost`/`serverPort` per repository ([repositories](repositories.md)).

| Path                           | Used for                                                                               | Implementation                                                                                                                                                  |
| ------------------------------ | -------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Agent → repository (SFTP)      | Registration upload, verify, publish; restore download; archive deletion               | [`sftp.rs`](../agent/src/sftp.rs) (`russh`), behind `ArchiveRepository`                                                                                         |
| Agent → API relay → repository | Same, only when SFTP is `Unreachable` (or `transport = "relay"`)                       | [`relay.rs`](../agent/src/relay.rs), [`agent-repository-relay.ts`](../apps/api/src/routes/agent-repository-relay.ts), [`transfers/`](../apps/api/src/transfers) |
| API → repository (SFTP)        | Server clones, archive inspection, Archive/Disk Explorer reads, relay, connection test | [`repository-access/ssh.ts`](../apps/api/src/repository-access/ssh.ts) (`ssh2`), `test-connection.ts`                                                           |

- **Host verification** is mandatory on both sides: unknown or changed keys fail; no auto-accept
  ([0013](decisions/0013-ssh-provider.md), [`known-hosts.ts`](../apps/api/src/repository-access/known-hosts.ts)).
- **Fallback rule.** Only an unreachable repository falls back to the relay; authentication, host-key, permission,
  space and integrity failures are reported as they are. The choice is made once per job ([0055 §1](decisions/0055-server-repository-access.md)).
- **Integrity.** SHA-256 of the archive is computed while building, verified remotely after upload, recorded at
  commit, and checked again on every download (restore, relay staging, clone). Relay chunks carry hashes, and the
  whole-object hash is compared end to end.
- **Archive identity.** Keys derive from the version UUID; the server's readers also bind to (repository, key, size,
  SHA-256, modification time) and answer `409 archive_changed` if the object changed under an open session.
- **Connection reuse.** Agent: one opened repository per job. Server: sessions per open archive or disk, reconnected
  once on loss ([0064 §4](decisions/0064-disk-overview-and-production-hardening.md)).
- **Retry.** Agent `connect_retries`, `upload_attempts`; relay chunks and downloads resume (`Range`); a restore
  download that fails outright starts over; server clones retry up to three attempts after a restart.
- **Cleanup.** Staging keys are deleted by their operation; server staging is adopted or removed at start and swept
  by inactivity and retention.
- **Limits.** Server staging bytes and free space, concurrent transfers, chunk size (8 MiB default, within proxy body
  limits), inspection/preview/download concurrency.

```mermaid
sequenceDiagram
  autonumber
  actor Admin
  participant Web
  participant API
  participant DB as MariaDB
  participant Agent
  participant Repo as SFTP repository
  Admin->>Web: Register VM (Copy or Transfer)
  Web->>API: POST registration (CSRF, session)
  API->>DB: insert registration_operations (version UUID, archive key)
  API->>Agent: server.registration_request (identities only)
  Agent->>Agent: journal, validate VM, build ZIP and manifest in staging
  Agent->>Repo: upload to archives/.staging/...
  Agent->>Repo: read back, verify SHA-256
  Agent->>Repo: publish by hard link (never overwrites)
  Agent-->>API: agent.registration_progress / agent.registration_result
  API->>DB: commit vm + master version (one transaction)
  API->>Agent: server.registration_ack (removeLocal only for Transfer)
  opt Transfer
    Agent->>Agent: re-check, remove local directory
    Agent-->>API: agent.registration_cleanup
  end
```

```mermaid
sequenceDiagram
  autonumber
  actor Admin
  participant API
  participant DB as MariaDB
  participant Agent
  participant Repo as SFTP repository
  Admin->>API: POST restore (version, agent)
  API->>DB: insert restore_operations (key, size, SHA-256 frozen)
  API->>Agent: server.restore_request
  alt archive in local cache
    Agent->>Agent: cache hit, re-verify
  else not cached
    Agent->>Repo: download to staging (or via relay)
    Agent->>Agent: verify size and SHA-256 against the catalog
  end
  Agent->>Agent: extract to .emucat-restoring-id, check every file against the manifest
  Agent->>Agent: rename into base_path/vm_name (refuses to replace)
  Agent-->>API: agent.restore_result
  API->>DB: record local copy (idle, verified)
  API->>Agent: server.restore_ack
```

## 14. Archive and packaging architecture

| Topic             | Implementation                                                                                                                                                                                                                                                |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ZIP               | Standalone ZIP of the VM directory; `.emucat-manifest.json` last ([0014](decisions/0014-archive-and-manifest.md)). Written by the agent's own streaming writer [`zip_writer.rs`](../agent/src/zip_writer.rs) since M4 (headers matching what `zip` 7.3 wrote) |
| Stored vs Deflate | Packaging policy in [`packaging.rs`](../agent/src/packaging.rs): known incompressible/disk-image extensions Stored; others Deflate level 6, level 1 from 256 MiB. Files without a known disk extension (e.g. 86Box extensionless disks) end up Deflated       |
| ZIP64             | Agent writes exactly **one** ZIP64 record per header that needs one (M4). Earlier `zip`-crate archives have two; the server resolves duplicates ([0061](decisions/0061-zip64-duplicate-records.md)) and so does the browser reader                            |
| OVA/TAR           | VirtualBox exports; agent and server read TAR by one policy (endings, ustar/GNU/PAX) ([0057](decisions/0057-ova-tar-compatibility.md)); regular files only                                                                                                    |
| Manifests         | Deterministic; per-file size and SHA-256; `manifestSha256` recorded and used as a local copy's `lastVerifiedSha256`                                                                                                                                           |
| Exclusions        | 86Box `screenshots/`, QEMU root `.ppm`; links fail the archive as unsafe except junctions at/below the 86Box screenshots dir                                                                                                                                  |
| Archive identity  | Version UUID → key; immutable; hash recorded                                                                                                                                                                                                                  |
| Server-side clone | [`clones/server-runner.ts`](../apps/api/src/clones/server-runner.ts): download to staging, verify, rewrite the ZIP for the new name (`rewriteZip`, central extras kept, one ZIP64 record), verify, publish, commit                                            |
| Agent-side clone  | [`vm_clone.rs`](../agent/src/vm_clone.rs), `server.clone_request`. Since 0055 new clones are made by the server (`agent_id` NULL); the agent path remains for operations bound to an agent                                                                    |
| Restore           | Safe extraction ([0022](decisions/0022-safe-zip-extraction.md)), atomic publication ([0023](decisions/0023-atomic-local-publication.md)), cache ([0024](decisions/0024-local-archive-cache.md))                                                               |
| Compatibility     | Every agent restores every archive; new fields/extras are ignored by older readers                                                                                                                                                                            |

### M4: Seekable Deflate and the Embedded Seek Index ([0065](decisions/0065-seekable-archive-packaging.md))

- **Restart points.** A Deflate entry of at least one interval (4 MiB) gets a `Z_FULL_FLUSH` before each interval
  after the first, so each segment decodes alone; `count = ceil(size/interval) − 1`. The interval doubles beyond
  64 GiB, up to 2^30.
- **Embedded Seek Index v1.** Extra field `0x4345` in the **central** directory record only: `"ESI"` + version,
  flags (bit 0 required), `interval_log2`, count, compressed size, CRC-32, minimal LEB128 deltas, trailing CRC-32.
  Validated by the agent before attaching; omitted with a warning if invalid. Encoder: [`seek_index.rs`](../agent/src/seek_index.rs).
- **Index validation (server).** [`disk/deflate/esi.ts`](../apps/api/src/disk/deflate/esi.ts) checks the record
  against the central entry (size, CRC, count, minimal varints, strictly increasing offsets, segment bounds, nothing
  trailing). It never decides size, method, CRC or identity.
- **Access.** Entries > 16 MiB with a valid ESI are read `seekable` by
  [`seekable-source.ts`](../apps/api/src/disk/deflate/seekable-source.ts) with Node's zlib; each segment is checked for
  completeness and exact length; decodes are bounded (2 running, 32 waiting, 20 s).
- **Legacy fallback.** Unsupported or invalid ESI → the 0063 prepared-index path; a segment that fails at run time
  rejects that entry's index once (up to 256 remembered until restart), logged once, never retried.
- **ZIP compatibility.** No new method, entry, sidecar or manifest change. Python `zipfile`, 7-Zip and the previous
  agent read M4 archives (locally validated, [M4 report §6](reports/emucat-m4-seekable-archive-packaging-report.md)).
- **Integrity guarantee and limit.** A seekable read checks each segment it decodes (`integrity: segments`); the whole
  image's CRC-32 is **not** checked by exploration. Restore and verification still check every CRC-32 and SHA-256.
- **Clones.** Server clones copy central extras byte for byte (ESI survives); agent clones keep an ESI only if valid
  for the exact bytes.
- **No migration.** Existing archives remain valid plain ZIPs read through the legacy path; an index appears only on
  versions or clones written after an M4 agent is installed. No database, protocol or configuration change.

## 15. Archive Explorer and Disk Image Explorer

```mermaid
flowchart TB
  subgraph Browser
    UI["ArchiveExplorer dialog: Tree, FilePanel, DiskPanel, viewers"]
    W["archive-local worker: ZIP/ZIP64, TAR/OVA, GZIP (fflate), limits, 128 MiB cache"]
  end
  subgraph API["API (memory only)"]
    R["routes: admin-archives.ts, admin-disks.ts (GET only, admin)"]
    AI["ArchiveInspection: central directory + manifest index, locators, LRU cache"]
    AE["ArchiveExplorer: previews, single-file download"]
    DE["DiskExplorer: sessions (max 4, 60 s idle)"]
    ES["entry source: stored ZIP | TAR member | small deflate in memory | prepared index (wasm) | seekable ESI (zlib)"]
    BC["block cache 64 KiB LRU + ReadBudget + AbortSignal"]
    VD["virtual disk: RAW | VHD | QCOW2 | VDI"]
    PT["partitions: MBR+EBR | GPT | superfloppy | optical | whole"]
    FS["filesystems: FAT12/16/32 | NTFS (wasm worker) | ISO 9660 / Joliet / Rock Ridge"]
  end
  SFTP[("Repository over SFTP (server key)")]

  UI -->|"listings, details, previews, downloads"| R
  UI -->|"nested archive bytes (one download)"| W
  R --> AI --> SFTP
  R --> AE --> AI
  R --> DE --> ES --> BC --> VD --> PT --> FS
  ES --> SFTP
```

- **Remote archive inspection** ([0056](decisions/0056-archive-explorer.md)): the server indexes a ZIP's central
  directory and manifest (or an OVA's TAR headers) into per-file **locators** that never leave the server; requests
  name a path exactly as listed; offsets come only from the index. Code: [`archives/`](../apps/api/src/archives)
  (`inspection.ts`, `explorer.ts`, `zip.ts`, `tar.ts`, `preview-image.ts`, `legacy-images.ts`).
- **Previews.** Type comes from bytes. Text (browser decodes UTF-8/16, 1252, CP437, CP850), Markdown (Lute + strict
  DOMPurify), images (PNG/JPEG/GIF/WebP/BMP/ICO passed; PPM/TIFF/PCX/TGA re-encoded as PNG), PDF (PDF.js), hex
  (bounded windows; deflated entries only up to `ARCHIVE_PREVIEW_SEEK_BYTES` in).
- **Browser-local nested archives** ([0058](decisions/0058-browser-local-nested-archives.md)): one entry is
  downloaded once through the verified single-file download, then parsed in a module worker
  ([`archive-local/`](../apps/web/src/archive-local)); deeper levels never hit the server; bounded memory, depth and
  ratios.
- **Random-access sources.** Every layer is a `ByteSource` with exact reads ([`disk/io.ts`](../apps/api/src/disk/io.ts),
  [`entry-source.ts`](../apps/api/src/disk/entry-source.ts)). Access kinds: `direct`, `memory`, `index`, `seekable`,
  `unsupported` ([0063](decisions/0063-deflate-random-access.md), [0065](decisions/0065-seekable-archive-packaging.md)).
- **Disk detection.** By name (`isDiskImageCandidate`) or on request (**Explore as disk image**, files ≥ 64 KiB); the
  server decides from structure, never a bare signature; a 36 KiB head hint (`diskCandidate`) in entry details
  ([0064](decisions/0064-disk-overview-and-production-hardening.md), [`head-probe.ts`](../apps/api/src/disk/deflate/head-probe.ts)).
- **Decoders.** [`disk/formats/`](../apps/api/src/disk/formats) (`vhd.ts`, `qcow2.ts`, `vdi.ts`, `index.ts` detection);
  [`partitions.ts`](../apps/api/src/disk/partitions.ts); [`disk/fs/`](../apps/api/src/disk/fs) (`fat.ts`, `iso.ts`,
  `ntfs.ts` + `ntfs-worker.ts`, `probe.ts`).
- **NTFS WebAssembly.** `ntfs` crate in [`apps/api/ntfs-wasm`](../apps/api/ntfs-wasm), committed
  `apps/api/wasm/ntfs-reader.wasm` (hash checked in `ntfs-artifact.ts`), ≤ 2 workers, synchronous reads via
  `SharedArrayBuffer` + `Atomics.wait`, 30 s timeout, worker terminated on trap or overrun.
- **Legacy Deflate indexing (M2).** zlib-rs in [`apps/api/deflate-wasm`](../apps/api/deflate-wasm) →
  `apps/api/wasm/deflate-index.wasm` (hash checked in `deflate-artifact.ts`); one sequential pass with CRC check builds a
  checkpoint index kept in memory (budgeted cache, 15 min idle); auto-prepared up to 64 MiB compressed, otherwise
  **Prepare** ([`preparations.ts`](../apps/api/src/disk/deflate/preparations.ts)).
- **Seekable Deflate access (M4).** See [section 14](#m4-seekable-deflate-and-the-embedded-seek-index-0065).
- **Worker isolation.** Deflate and NTFS pools are separate (no cross-deadlock), with V8 heap limits, WebAssembly page
  limits and memory reservations.
- **Memory caches.** Archive index cache (count, TTL, bytes), block cache, Deflate index cache (64 MiB), segment pools;
  all in memory, all bounded, nothing persisted.
- **Preview, download, hex.** Guest files use the same viewers (`guestSource`, integrity `guest-none`: "read whole,
  not verified"); downloads stream in ≤ 1 MiB pieces; hex is a mode loaded on request.

**Supported**: RAW (incl. floppies, extensionless), VHD fixed/dynamic, QCOW2 v2/v3 (incl. compressed clusters), VDI
fixed/dynamic, VMDK (Stream Optimized footer/front, Monolithic Sparse; one embedded extent; M5), ISO; MBR with EBR chain, GPT (+ backup), superfloppy, optical; FAT12/16/32 with LFN, NTFS (read-only
subset), ISO 9660 / High Sierra / Joliet / Rock Ridge. **Not supported**: other VMDK variants (split, flat, external or multiple extents, encrypted, snapshots, RDM), VHDX, differencing/backing chains,
encrypted QCOW2, external data files, extended L2, zstd; exFAT, UDF-only, ext2/3/4, HFS; NTFS compressed/encrypted
data, alternate streams, reparse points. VMDK is read by
[`formats/vmdk.ts`](../apps/api/src/disk/formats/vmdk.ts) ([0066](decisions/0066-vmdk-disk-image-support.md)).

**Diskless requirement.** Archive and Disk Explorer never write anything: no temporary image, extracted file, index
on disk, `/tmp`, staging or browser storage; no mount, loop device, FUSE, qemu-nbd, libguestfs or external command.
This is distinct from **legitimate staging** used by other workflows: agent build/download staging, the agent archive
cache, server relay and clone staging in `data/transfers`, and media staging. The M4 container stress validated
diskless behavior in the production image ([M4 report §8.4](reports/emucat-m4-seekable-archive-packaging-report.md)).

## 16. Security architecture

| Area                        | Mechanism                                                                                                                                                                             |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Authentication              | Local accounts, Argon2id, first administrator via one-time setup token, no default credentials ([0007](decisions/0007-local-authentication.md))                                       |
| Sessions                    | 256-bit token in `HttpOnly`, `SameSite=Strict` cookie (`__Host-` when secure); only its SHA-256 stored; idle and absolute TTL                                                         |
| CSRF                        | Origin/`Sec-Fetch-Site` check on every state change (incl. sign-in) + `X-CSRF-Token` on session routes; `PUBLIC_ORIGIN` behind proxies                                                |
| Authorization               | `requireAdmin` on every administrative route; UI guards are cosmetic; private items 404 like missing ones                                                                             |
| Public visibility           | VM-level; public catalog reads through `public_catalog_card_media`; version history never public                                                                                      |
| Agent credentials           | Device pairing, digests only on the server, DPAPI on the agent, never in URLs or logs; revocation is immediate; re-pairing = new identity                                             |
| Repository credentials      | Agent private keys stay on agent PCs (path in config, passphrase in DPAPI); the server's key is a mounted file, never in DB, API, logs or images                                      |
| Secret handling             | `.env`, `app.env`, `deploy.env`, tokens and keys are never committed; deployment logs are sanitized; `config/` is not mounted into containers except the token                        |
| Archive path validation     | Safe keys (`RepositoryKey`), VM names validated on both sides, extraction refuses traversal, links, devices, oversize and ratio bombs ([0022](decisions/0022-safe-zip-extraction.md)) |
| Filesystem safety (agent)   | Destinations derived from the agent's own base path and identity; non-replacing renames; deletion only after confirmed transfer or explicit removal                                   |
| Untrusted archive parsing   | Locators re-checked against bytes; deflate ratio limit; exact-size inflation; ZIP64 contradictions refused; TAR regular files only                                                    |
| Untrusted guest filesystems | `ByteSource` exact reads, `ReadBudget`, loop and bound checks, typed `*_malformed` errors, fuzzing of the Deflate engine and ESI parser                                               |
| Resource exhaustion         | Concurrency slots with `*_busy` refusals, timeouts, memory budgets, worker termination, bounded caches and staging                                                                    |
| Container isolation         | Read-only root, `cap_drop: ALL`, `no-new-privileges`, init, tmpfs `/tmp`, memory and PID limits, non-root users; no Docker socket in containers                                       |
| Network boundaries          | API port never published; `internal` network web↔api; MariaDB firewalled to loopback and the database subnet; agents connect out only, HTTPS required off-host                        |
| Deployment privilege        | Only `emucat-deployer` (Unix socket, bearer token, fixed operations) and root-owned `emucatctl`; commit IDs validated; no shell from the browser                                      |
| Logging restrictions        | Redacted auth headers and cookies; agent transport crates capped at `info`; no secrets, tokens, keys or credential values in logs                                                     |

**Security invariants to preserve.** No default credentials. The API checks every request itself. Server→agent
commands carry identities only; the agent refuses extra fields and derives every path. Archives are immutable and
never overwritten. Host keys are always verified and never auto-accepted. A relay never hides an authentication,
host-key, permission or integrity failure. Explorers are read-only and diskless. Nothing from a request becomes a
file name or offset. Secrets never reach the database, the browser, logs, images or Git.

## 17. Architectural decisions

The full list is [`docs/decisions`](decisions). The table below describes the historical analysis; the subsequent
[B0.5 decisions](browser-emulation/architecture/13-architecture-decisions.md) are approved future architecture.

| ADR                                                                                                            | Title (short)                 | Decision                                                                     | Why                                          | Affects              | Constraint for future changes                               |
| -------------------------------------------------------------------------------------------------------------- | ----------------------------- | ---------------------------------------------------------------------------- | -------------------------------------------- | -------------------- | ----------------------------------------------------------- |
| [0002](decisions/0002-vm-names.md)                                                                             | VM names                      | Conservative, case-insensitive ASCII subset                                  | Portable directories and keys                | contracts, agent, DB | Validate with `vm-name.ts` / `VmName`; never widen silently |
| [0003](decisions/0003-version-identity.md)                                                                     | Version identity              | UUIDs, not snapshot names                                                    | Names collide                                | all                  | Never key anything on a snapshot name                       |
| [0004](decisions/0004-schema-invariants.md)                                                                    | Schema invariants             | Invariants as constraints                                                    | Defense in depth                             | DB                   | Add constraints with new invariants                         |
| [0005](decisions/0005-migrations.md)                                                                           | Migrations                    | Forward-only, checksummed, explicit                                          | Simple, safe                                 | API, deploy          | Never edit an applied migration                             |
| [0006](decisions/0006-shared-fixtures.md)                                                                      | Shared fixtures               | TS and Rust test against the same JSON                                       | No codegen drift                             | contracts, agent     | Update fixtures with rule changes                           |
| [0007](decisions/0007-local-authentication.md)                                                                 | Local auth                    | Sessions, setup token, no defaults                                           | Self-hosted                                  | API, web             | No default credentials                                      |
| [0009](decisions/0009-agent-pairing-and-credentials.md)                                                        | Pairing                       | Device flow, digests, DPAPI                                                  | No inbound listener                          | agent, API           | Credentials never readable by the server                    |
| [0010](decisions/0010-agent-connections-and-discovery.md)                                                      | Presence                      | In memory, newest wins, discovery not stored                                 | Simplicity                                   | API                  | Single API process                                          |
| [0012](decisions/0012-direct-agent-repository.md)                                                              | Direct repository             | Agent ⇄ repository bytes                                                     | Keep server out of data path                 | agent, API           | Amended by 0055 (relay, server access)                      |
| [0013](decisions/0013-ssh-provider.md)                                                                         | SSH provider                  | Strict host keys, hard-link publish                                          | Integrity, no overwrite                      | agent                | Fail closed without `hardlink@openssh.com`                  |
| [0014](decisions/0014-archive-and-manifest.md)                                                                 | Archive format                | Immutable ZIP + deterministic manifest                                       | Self-describing versions                     | agent, API           | Manifest stays last and deterministic                       |
| [0015](decisions/0015-registration-state-machine.md)                                                           | Registration                  | Durable state machine both sides                                             | Survive restarts                             | agent, API           | Reports repeat until acked; idempotent                      |
| [0021](decisions/0021-restore-lifecycle.md)–[0024](decisions/0024-local-archive-cache.md)                      | Restore                       | Durable, safe extraction, atomic rename, cache                               | Never damage a VM                            | agent                | Never replace without explicit replacement flow             |
| [0028](decisions/0028-launcher-architecture.md)–[0031](decisions/0031-graceful-and-forced-shutdown.md)         | Launching                     | Agent builds argv; process identity; durable sessions; graceful by default   | No remote code execution                     | agent                | No shell, no command from server or browser                 |
| [0034](decisions/0034-deployment-and-admin-updates.md), [0035](decisions/0035-self-contained-opt-emucat.md)    | Deployment                    | Build on server; separate deployer; `/opt/emucat`                            | API holds no privilege                       | deploy               | No push-triggered deploy                                    |
| [0036](decisions/0036-vm-level-publication.md)                                                                 | Publication                   | VM-level visibility                                                          | One rule                                     | API, web             | Supersedes per-media visibility (0008, 0027 parts)          |
| [0037](decisions/0037-snapshots-as-registrations.md), [0040](decisions/0040-temporary-remote-sessions.md)      | Snapshots and remote sessions | Snapshot = registration; remote modes use temporary copies                   | Reuse machinery                              | agent, API           | 0040 supersedes 0038's manual lifecycle                     |
| [0041](decisions/0041-storage-cleanup.md)                                                                      | Storage cleanup               | Remove a local copy; delete a leaf snapshot                                  | Narrow and safe                              | agent, API           | No cascades, GC or retention                                |
| [0048](decisions/0048-master-and-snapshot-lifecycle.md)                                                        | Master lifecycle              | Promote, remaster, titles                                                    | Fresh starting points                        | API, web             | Apply only to the history the browser saw (revision)        |
| [0051](decisions/0051-screenshots-are-not-vm-state.md)                                                         | Screenshot volatility         | Media independent of VM lifecycle                                            | Transfers never blocked                      | agent, API           | Supersedes 0020                                             |
| [0052](decisions/0052-vm-clones.md)                                                                            | Clones                        | New VM with provenance only                                                  | Independence                                 | API                  | Performer amended by 0055                                   |
| [0053](decisions/0053-vm-notes.md)                                                                             | Notes                         | One Markdown file per VM                                                     | Simple, portable                             | API, web             | Back up `NOTES_PATH`                                        |
| [0054](decisions/0054-navigation.md)                                                                           | Navigation                    | Two levels; catalog is the entry to a VM                                     | Clarity                                      | web                  | Do not add other entries to VM management                   |
| [0055](decisions/0055-server-repository-access.md)                                                             | Server access                 | Server SFTP key; HTTPS relay; server clones                                  | Agents behind firewalls; no agent for clones | API, agent, deploy   | Relay only on unreachability                                |
| [0056](decisions/0056-archive-explorer.md), [0057](decisions/0057-ova-tar-compatibility.md)                    | Archive Explorer              | Server reads one file, diskless, read-only                                   | Inspect without download                     | API, web             | No writes; locators server-side                             |
| [0058](decisions/0058-browser-local-nested-archives.md)                                                        | Nested archives               | Browser worker; Lucide primitives                                            | No server load or disk                       | web                  | Bounded parsing; disk images never treated as archives      |
| [0059](decisions/0059-version-history-icon-toolbars.md), [0060](decisions/0060-operation-visibility.md)        | UI and operations             | Icon toolbars; operations from server records                                | Consistency, accuracy                        | web, API             | Indicators only from server state                           |
| [0061](decisions/0061-zip64-duplicate-records.md)                                                              | ZIP64                         | Resolve duplicate records; refuse contradictions                             | Agent archives compatibility                 | API, web             | Same policy server and browser                              |
| [0062](decisions/0062-disk-image-explorer.md)–[0064](decisions/0064-disk-overview-and-production-hardening.md) | Disk Image Explorer           | Server-side layered reader; wasm NTFS; prepared Deflate index; Disk overview | Diskless guest browsing                      | API, web             | Reproducible wasm; budgets; no external tools               |
| [0065](decisions/0065-seekable-archive-packaging.md)                                                           | Seekable packaging            | Restart points + ESI; server reads directly                                  | Instant access                               | agent, API           | Plain ZIP; validate before use; one-time fallback           |
| [0066](decisions/0066-vmdk-disk-image-support.md)                                                              | VMDK                          | Three hosted sparse profiles, embedded descriptor, one member-named extent   | Browse OVA disks in place                    | API                  | Refuse every other variant; budgets; no new dependency      |

**Superseded or amended.** 0020 superseded by 0051. 0038 superseded in part by 0040. 0008 and 0027 partly superseded
by 0036. 0017 amended by 0026; 0019 by 0025. 0033's refusal of remote modes is now implemented by 0038/0040 (the
"refuse, never replace" rule stands). 0012 and 0052 amended by 0055. 0021 extended by 0038/0040. 0011 supersedes part
of 0010. Others listed in [`docs/decisions`](decisions) not in the table (0016–0019, 0025–0027, 0029–0032, 0039,
0042–0047, 0049–0050) remain accepted and apply to their areas.

## 18. Testing strategy

Full guide: [testing.md](testing.md). Do not run the full suite to answer a question; pick the targeted command.

| Suite                       | Purpose                                                                      | Command                                                                                                                                  | Prerequisites                                                              | Environment                     | Side effects                                              | When                                        |
| --------------------------- | ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- | ------------------------------- | --------------------------------------------------------- | ------------------------------------------- |
| Contracts unit              | Schemas, rules, fixtures                                                     | `pnpm --filter @emucat/contracts test`                                                                                                   | none                                                                       | Win, Linux                      | none                                                      | Any contracts change                        |
| API unit + integration      | Routes, coordinators, migrations, archives, disks                            | `pnpm --filter @emucat/api test` (after `pnpm build:contracts`)                                                                          | MariaDB (`pnpm db:up`), `.env`                                             | Win (2 workers), Linux (4)      | Creates/drops `emucat_test_*` DBs, temp dirs              | Any API change                              |
| Web unit                    | Components, worker, API client (jsdom)                                       | `pnpm --filter @emucat/web test`                                                                                                         | none                                                                       | Win, Linux                      | none                                                      | Any web change                              |
| Deployer unit               | Deployment service                                                           | `pnpm --filter @emucat/deployer test`                                                                                                    | none                                                                       | Win, Linux                      | none                                                      | Deployer change                             |
| Agent                       | Unit and integration                                                         | `cargo test --manifest-path agent/Cargo.toml`                                                                                            | Rust                                                                       | Win (all), Linux (some ignored) | Temp dirs                                                 | Any agent change                            |
| All of the above            | Everything except opt-in                                                     | `pnpm test`                                                                                                                              | MariaDB                                                                    | Win, Linux                      | as above                                                  | Before integration                          |
| SFTP                        | Agent provider, packaging, restore vs real OpenSSH, ZIP64                    | `pnpm test:sftp`                                                                                                                         | Docker, `ssh-keygen`                                                       | Win, Linux                      | Containers (removed), image `emucat-sftp-test:local` kept | Repository/packaging changes                |
| Server SFTP reads           | Server-side reads over a real SFTP server                                    | included in API tests (`test/sftp-server.ts`, e.g. `disk-seekable.test.ts`)                                                              | MariaDB                                                                    | Win, Linux                      | none                                                      | Repository-access changes                   |
| End-to-end                  | Real agent + API + OpenSSH + browser                                         | `pnpm test:e2e`                                                                                                                          | MariaDB, Docker, `ssh-keygen`, Edge/Chrome; optional QEMU/86Box/VirtualBox | **Windows only**                | Temp dirs, `emucat-e2e-*` containers                      | Cross-component changes                     |
| Browser                     | Archive/Disk Explorer, Version History, operations, layout in a real browser | `pnpm --filter @emucat/web test:browser`                                                                                                 | Edge/Chrome or `EMUCAT_BROWSER_PATH`                                       | Win, Linux                      | `apps/web/e2e/dist*` builds                               | UI changes in those areas                   |
| Deployment                  | `emucatctl`, deployer, sandbox on disposable hosts                           | `pnpm test:deploy`                                                                                                                       | Docker, Git Bash on Windows                                                | Win, Linux                      | Image `emucat-deploy-test`                                | Any `deploy/` or deployer change            |
| Compose                     | Production images under `deploy/compose.yaml`                                | `pnpm test:compose`                                                                                                                      | Docker, Git Bash on Windows                                                | Win, Linux                      | `emucat-smoke-*` project (removed)                        | Dockerfile/Compose/nginx changes            |
| WebAssembly reproducibility | Committed `.wasm` equals rebuild                                             | `node apps/api/scripts/build-ntfs-wasm.mjs --check`, `node apps/api/scripts/build-deflate-wasm.mjs --check`                              | Rust 1.99.0 + wasm target, or Docker                                       | Win, Linux                      | Build dirs                                                | Any change under `ntfs-wasm`/`deflate-wasm` |
| Fuzzing                     | Deflate engine differential fuzzing                                          | `cd apps/api/deflate-wasm && cargo +nightly fuzz run -O build_extract -- -max_total_time=1200 -max_len=65536`                            | Linux/WSL/Docker, nightly, cargo-fuzz                                      | Linux                           | Corpus/artifacts (ignored)                                | Release hardening of the engine             |
| Stress                      | Combined disk load, memory bounds                                            | `EMUCAT_STRESS=1` + `vitest run test/disk-stress.test.ts`; container: `EMUCAT_CONTAINER_STRESS=1` + `test/disk-container-stress.test.ts` | MariaDB; Docker + built image for the container run                        | Win; container needs Docker     | Container removed                                         | Disk/Deflate changes                        |
| Real-image fixtures         | Owner's private images and archives                                          | `EMUCAT_DISK_FIXTURES=1`, `EMUCAT_REAL_ARCHIVES=1` (+ `_SEEKABLE=1`), agent `real_*` tests with `--ignored`                              | Private files (not in repo)                                                | Owner's workstation             | Read-only, checked before/after                           | Disk or packaging changes, by the owner     |
| Lint / types                | Static checks                                                                | `pnpm lint`, `pnpm check`                                                                                                                | Rust for the cargo parts                                                   | Win, Linux                      | none                                                      | Every change                                |

**CI** ([`ci.yml`](../.github/workflows/ci.yml)) runs only on pushes to `main` and on pull requests: TypeScript
(Ubuntu + MariaDB 11.8: ESLint, Prettier, `pnpm -r check`, `pnpm -r test`, build), both WebAssembly reproducibility
checks, Rust on Windows and Ubuntu (fmt, clippy `-D warnings`, tests, Linux SFTP tests, release build, Windows
artifact). **Pushes to `develop` run no CI.** CI does not run e2e, browser, deploy, compose, stress or real-image suites.

**Windows versus Linux.** The agent and e2e suites are Windows-first (DPAPI, junctions, NTFS file IDs); a few agent
tests are ignored on Linux with a reason. API platform helpers are in [`apps/api/test/platform.ts`](../apps/api/test/platform.ts).
Linux validation from Windows uses Docker commands in [testing.md](testing.md#linux-validation-from-windows) (run
from Git Bash, not Windows PowerShell 5.1).

**Environmental pitfalls (not product defects).** Shared or overloaded MariaDB causes API timeouts; too many workers
exhaust connections; Docker Desktop can stop responding; long local load can exhaust Windows socket buffers
(`net::ERR_NO_BUFFER_SPACE`); WSL's `bash.exe` shadowing Git Bash breaks `test:deploy`/`test:compose`; an old SFTP
test image without `PerSourcePenalties no` causes `Disconnected`. Never run `docker system prune` or `docker volume
prune` on the workstation ([testing](testing.md#troubleshooting)).

**Test rules** ([testing](testing.md#rules-for-a-test)): no sleeps as synchronization; hold operations
deterministically (e.g. `holdReads`); rewrite tests when behavior changes by decision, never loosen them; browser tests
find elements by role and name; await effects; clean up in `finally`/`afterAll`.

### Deployment verification before publication

Before publishing a `develop` commit intended for deployment, run the type checks for every affected
package and run **both** Docker `verify` targets on the exact commit to be published. This is a gate for
the developer, not another step for the deployment operator. Local unit tests, Docker `runtime` builds,
and Compose smoke tests do not replace either target.

Use the [same source export and build invocation as `emucatctl update`](../deploy/bin/emucatctl):
export the committed tree with a temporary Git index (`read-tree` and `checkout-index --all`) into a
fresh Linux directory under `umask 027`. Use that directory as the build context with the candidate's
Dockerfiles. The `verify` invocations do not pass the runtime image's commit/time build arguments.
With BuildKit, force the verification stage to run for each build:

```bash
for component in api web; do
  docker build --progress=plain --no-cache-filter verify \
    --file "$source/deploy/docker/$component.Dockerfile" --target verify "$source" || exit 1
done
```

Inspect the plain log to confirm the verification `RUN` executed successfully, not as `CACHED`.
Earlier layers may use the cache. Record the verified commit, affected-package type checks and both
Docker results in the completion report. Fix any failure before publication and repeat the gate
on the corrected commit.

The API verify stage also runs the Linux deployment package regression: it sends a release-sized
bundle over a nonblocking, fragmented pipe with backpressure. When preparing or changing a private
deployment bundle, additionally rehearse the exact approved bundle through the **owner**
`emucatctl update` entry point in a disposable Linux environment. That covers opening the file as
the invoking owner and forwarding it to the deployment account. A direct regular-file check, a small
stdin fixture, or a successful SCP checksum cannot substitute for this handoff. For a required
restore rehearsal, match the installed MariaDB patch version.

## 19. Local development

Required tools (Windows 11 x64): Node.js 22 (`.node-version`), pnpm via Corepack, Rust stable with the MSVC target
and Visual Studio C++ Build Tools, Docker Desktop with Compose, Git for Windows (Git Bash), OpenSSH client
(`ssh-keygen`), Edge or Chrome for browser tests. Optional: 86Box, QEMU, VirtualBox.

PowerShell, from the repository root:

```powershell
pnpm install
pnpm env:init
pnpm db:up
pnpm db:migrate
pnpm dev
```

`pnpm env:init` writes `.env` with random passwords (never commit it). `pnpm dev` runs the contracts watcher, the API
(`tsx watch`, `http://127.0.0.1:4000`) and Vite (`http://127.0.0.1:5173`, proxying `/api`). First run: open
**Sign in**, use the setup token printed in the API log. MariaDB listens on `127.0.0.1:3307`.

Agent (PowerShell):

```powershell
cargo build --manifest-path agent/Cargo.toml
.\agent\target\debug\emucat-agent.exe info
.\agent\target\debug\emucat-agent.exe check-config --config agent\agent.toml
.\agent\target\debug\emucat-agent.exe pair --config agent\agent.toml
.\agent\target\debug\emucat-agent.exe run --config agent\agent.toml
```

Copy [`agent/agent.example.toml`](../agent/agent.example.toml) to `agent/agent.toml` (ignored by Git) first. For a
release build next to a running agent, set a separate target directory, e.g. `$env:CARGO_TARGET_DIR =
"$env:TEMP\emucat-target"` before `cargo build --release`.

Targeted tests (PowerShell; after changing contracts, run `pnpm build:contracts` first):

```powershell
pnpm --filter @emucat/api exec vitest run test/clones.test.ts
pnpm --filter @emucat/web exec vitest run test/versions.test.tsx
cargo test --manifest-path agent/Cargo.toml --test packaging
```

Production artifacts: `pnpm build` (contracts, API, web, deployer and the release agent), or the images as in
[deployment §6](deployment.md#6-docker-images) (Linux shell or Git Bash).

Stopping: `Ctrl+C` for `pnpm dev`; `pnpm db:down` keeps data; `pnpm db:reset` **deletes** the development database.

| Problem                                          | Fix                                                                        |
| ------------------------------------------------ | -------------------------------------------------------------------------- |
| `Database tests need MARIADB_ROOT_PASSWORD`      | `pnpm env:init`, then `pnpm db:up`                                         |
| API tests time out / `Too many connections`      | Run one suite at a time; keep default `EMUCAT_API_TEST_WORKERS`            |
| Web or API types out of date                     | `pnpm build:contracts`                                                     |
| `test:deploy`/`test:compose` cannot reach Docker | Put `C:\Program Files\Git\bin` first on `PATH` (not WSL's `bash.exe`)      |
| Linux Docker commands mangled                    | Run them in Git Bash with `MSYS_NO_PATHCONV=1`, not Windows PowerShell 5.1 |
| Readiness 503                                    | Run `pnpm db:migrate`; the API never migrates by itself                    |

## 20. Deployment and operations

| Host     | Role              | Branch    | Updates from Admin                                  |
| -------- | ----------------- | --------- | --------------------------------------------------- |
| **MARS** | Test / acceptance | `develop` | Enabled                                             |
| **MOON** | Production        | `main`    | Disabled unless `EMUCAT_ADMIN_UPDATES_ENABLED=true` |

- **Model.** Images built on the server from the exact commit, two containers (`api`, `web`) under
  [`deploy/compose.yaml`](../deploy/compose.yaml), host MariaDB, external TLS proxy, everything under `/opt/emucat`
  ([0034](decisions/0034-deployment-and-admin-updates.md), [0035](decisions/0035-self-contained-opt-emucat.md)).
- **`emucatctl`** ([`deploy/bin/emucatctl`](../deploy/bin/emucatctl)): `init`, `install`, `check`, `status`,
  `check-update`, `update [--expect <commit>]`, `backup`, `rollback-app [--to <commit>]`, `logs`.
- **Application update** (`update`): lock → fetch → build → `verify` stage → verified backup → migrations →
  `compose up` → health checks (readiness, shell, API, WebSocket, image revision) → record. Same pipeline from
  **Admin › Application Updates** through the deployment service.
- **Database migrations** run inside `update`, after the backup and before the new containers.
- **Configuration changes** (`app.env`, repository SSH key) take effect when containers are created (next `update`).
- **Deployment tooling updates** (anything in `deploy/` or `apps/deployer`) need `sudo deploy/bin/emucatctl install`
  from a checkout of the new revision **before** `update`; Admin updates run the _installed_ tooling.
- **Agent updates** are manual on each Windows PC, keeping the previous executable ([runbook 0065 §3.2](runbook-0065-mars.md)).
- **Backup**: automatic dump before each update; `emucatctl backup`; media, notes, `config/` need host backups.
- **Rollback**: automatic only if no migration was applied; `rollback-app --to <commit>` refuses if the database is
  newer (exit 3); across migrations, restore the dump or fix forward ([deployment §13](deployment.md#13-rolling-back-and-its-limits)).

**Deployment order when components must stay compatible:** (1) tooling `install` if `deploy/`/deployer changed;
(2) server (`update`: migrations, API, web together); (3) agents, one at a time, after the server accepts what they
send. Each per-release runbook (`docs/runbook-00NN-mars.md`) states which of these a release needs; the latest is
[runbook-0065-mars.md](runbook-0065-mars.md).

**Not assumed.** That the latest `develop` runs on MARS, or that `main` runs on MOON. Check `emucatctl status` on the
host (owner only). Coding agents must not access or change MARS or MOON.

## 21. Development workflow

- **Branches.** Work is integrated on `develop`. MARS deploys `develop` for acceptance. The owner alone promotes
  `develop` to `main` (historically by fast-forward), after MARS acceptance and green CI on the pull request or push.
  MOON deploys `main` after that. No autonomous production deployment, no unauthorized merge into `main`, no
  force-push, no history rewriting.
- **Git identity.** Author and committer: name `david`, email `davidfriscia@gmail.com`.
- **Scope control.** Do what the task asks; record unrelated defects instead of fixing them in passing.
- **Implementation plans.** For non-trivial work, state the plan, affected components and ADRs before coding;
  justify any change to the agent, protocol, database or deployment tooling.
- **Regression tests.** Every behavior change comes with tests at the right level; tests that pinned old behavior are
  rewritten to prove the new one.
- **ADRs.** A decision that is costly to reverse or not obvious from the code gets a new numbered record in
  `docs/decisions` (next: **0066**); to change one, add a record that supersedes it ([decisions README](decisions/README.md)).
- **Implementation reports.** Milestones end with a report in `docs/reports` using evidence markers
  (`[verified-…]`, `[source]`, `[not run]`), test counts, failures reported as failures, and a readiness table.
- **Deployment runbooks.** Any change that affects deployment ships `docs/runbook-<adr>-mars.md` with exact,
  actionable post-implementation instructions: prerequisites, commands, configuration, migrations, tooling updates,
  agent updates, acceptance tests, rollback, and the prospective MOON steps.
- **Backward compatibility.** Mixed fleets are normal: old agents with new servers, old archives with new readers.
  Additive protocol changes with capabilities; optional response fields; no archive migrations.
- **Release artifacts.** The agent executable is built from a recorded commit with a separate target directory; its
  path, size and SHA-256 are reported.
- **Reporting incomplete validation.** Say what was not run and why; never claim MARS/MOON or CI results that were not
  observed.

## 22. Architectural guardrails

### Hard invariants (must not be broken without a superseding ADR)

1. **Native emulators run only on agent PCs.** Neither server nor browser executes them or supplies a native
   command, path or argument; the agent builds and checks each command line without a shell. [0067](decisions/0067-dual-vm-execution-model.md)
   allows browser engines only in the Workbench's isolated browser runtime. The server never launches either kind.
2. **Native control plane and data plane stay separate.** WebSocket messages carry identities and states (≤ 64 KiB), never
   archive bytes. Archive bytes go agent ⇄ repository, or through the relay only when unreachable.
3. **VM identity `(emulator_type, vm_name)` is immutable** and validated by shared rules. Catalog identity may include
   browser engines; native API, Agent and Rust contracts remain native-only.
4. **Native versions and archives are immutable.** Publish never overwrites; only title, description and tags change;
   remaster transitions follow 0048.
5. **Native masters and snapshots keep their integrity.** One master per VM; parents in the same VM; hashes recorded and
   re-checked on every download and restore.
6. **Repository ownership.** Each component writes only its own staging keys and the keys of its own operations;
   repository secrets never leave the machine that holds them.
7. **Source preservation.** A local VM is removed only by a confirmed transfer after a verified commit, or an explicit
   removal; restores never replace without the explicit replacement flow.
8. **Backward compatibility.** Every agent must keep restoring every archive; existing archives are never migrated;
   protocol changes are additive under `PROTOCOL_VERSION = 1` unless deliberately versioned.
9. **Diskless exploration.** Archive and Disk Explorer write nothing anywhere and use no external tools.
10. **Bounded resources.** Every new reader, cache, worker or queue has a limit and a refusal code.
11. **Security.** No default credentials; the API authorizes every request; host keys always verified; no secrets in
    Git, DB, logs, images or browser.
12. **Migrations are forward-only** and applied files never change.
13. **Deployment safety.** Nothing deploys automatically; MOON only from `main`; coding agents never touch MARS/MOON.
14. **Browser execution is private first.** Enforce owner authorization, asset rights and runtime isolation;
    public catalog and screenshots do not grant execution or access to bytes ([0068](decisions/0068-private-first-browser-execution.md)).
15. **Browser storage is separate and explicit.** No native Agent/SFTP or autosaves, no CPU/RAM state or automatic
    snapshots. Save selected writable copies only while Stopped. Immutable library assets stay unchanged.
    Server keeps one current master per disk/personal medium, verifies revisions and recovers history only from backups
    ([0069](decisions/0069-explicit-browser-media-persistence.md)).

### Conventions (follow unless there is a reason, and say why)

- New API routes: a `register…Routes` file in `apps/api/src/routes`, Zod schemas from contracts, `ApiError` codes,
  wiring in `routes/browser.ts`, documentation in [api.md](api.md).
- New shared types and rules go in `packages/contracts` (Zod first); Rust mirrors them and tests against fixtures.
- Web UI follows [ui-conventions](ui-conventions.md): Lucide only, `IconButton`/`Toolbar`/`InfoPopover`/`StatusChip`,
  disabled actions with reasons, operations from server records, both themes, narrow widths.
- Cross-platform: tests pass on Windows and Linux or say why not; use the platform helpers.
- Document behavior in the relevant guide; record decisions as ADRs; ship runbooks for deployable changes.

### Preferences

- Small, explicit code over frameworks (see the migration runner, ZIP writer, TAR reader).
- Plain, precise English in docs and UI text; state what a value rests on (declared, verified, recorded).

## 23. Known limitations and technical debt

### 23.1 Limitations and open defects

Status: **Verified** = checked in source at the analyzed commit; **Documented** = stated in current docs, not
re-verified; **Open** = an unresolved defect.

| Item                                                                     | Subsystem     | Evidence                                                                               | Reference                                                                                                                                        | Impact                                                                           | Status     |
| ------------------------------------------------------------------------ | ------------- | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------- | ---------- |
| Agent pairs and runs only on Windows                                     | Agent         | `platform_store` refuses off Windows                                                   | [`credentials.rs`](../agent/src/credentials.rs)                                                                                                  | Linux/macOS agents unusable                                                      | Verified   |
| One API process                                                          | API           | Presence, discovery, rate limits, caches in memory                                     | [0010](decisions/0010-agent-connections-and-discovery.md)                                                                                        | No horizontal scaling                                                            | Verified   |
| No catalog VM deletion                                                   | API           | No route deletes `virtual_machines`                                                    | [README](../README.md#known-limitations)                                                                                                         | VMs accumulate                                                                   | Verified   |
| VHDX and VMDK variants outside 0066 not explorable                       | Disk Explorer | Refused in `formats/index.ts` and `formats/vmdk.ts`                                    | [0066](decisions/0066-vmdk-disk-image-support.md)                                                                                                | Only Stream Optimized and Monolithic Sparse with one embedded extent are browsed | Verified   |
| Seekable reads check segments, not whole-image CRC                       | Disk Explorer | `integrity: segments`                                                                  | [0065](decisions/0065-seekable-archive-packaging.md)                                                                                             | Exploration integrity is partial by design                                       | Verified   |
| Old archives need preparation for large Deflated disks                   | Disk Explorer | Legacy path of 0063                                                                    | [0063](decisions/0063-deflate-random-access.md)                                                                                                  | Wait on first open; index lost on restart                                        | Documented |
| Agent version string never changes (`0.1.0`)                             | Agent         | `Cargo.toml`, `APP_VERSION`                                                            | [M4 report §10](reports/emucat-m4-seekable-archive-packaging-report.md)                                                                          | Builds identified only by SHA-256 / logs                                         | Verified   |
| Linux Clippy warning `process::same_image` unused                        | Agent / CI    | `same_image` is not `cfg(windows)`-gated but used only in the Windows module and tests | [`process.rs`](../agent/src/process.rs), [testing](testing.md#known-environment-limitations)                                                     | CI's Ubuntu `clippy -D warnings` is expected to fail (CI result not observed)    | Open       |
| Snapshot deletion racing a restore answered 500 once after commit        | API cleanup   | Not reproduced alone                                                                   | [M4 report §8.5](reports/emucat-m4-seekable-archive-packaging-report.md), [`version-deletions.ts`](../apps/api/src/cleanup/version-deletions.ts) | A committed deletion may report an error                                         | Open       |
| Interrupted restore download restarts                                    | Agent         | —                                                                                      | [0021](decisions/0021-restore-lifecycle.md)                                                                                                      | Time on large VMs                                                                | Documented |
| Remote HTTPS media upload not integration-tested                         | Agent / API   | Only loopback HTTP in e2e                                                              | [README](../README.md#known-limitations)                                                                                                         | Deferred by decision                                                             | Documented |
| Unreferenced archive possible after rare crash windows                   | Repository    | —                                                                                      | [README](../README.md#known-limitations)                                                                                                         | Wasted space, harmless                                                           | Documented |
| Orphan media files only reported                                         | API media     | Startup warning                                                                        | [media](media.md#recovery-and-cleanup)                                                                                                           | Manual cleanup                                                                   | Documented |
| QEMU graceful stop needs guest ACPI; force-stop only after agent restart | Agent         | —                                                                                      | [launcher](launcher.md)                                                                                                                          | Operator choice                                                                  | Documented |
| Some QEMU launch scripts need `emucat-launch.json`                       | Agent         | Script parser                                                                          | [launcher](launcher.md#launching)                                                                                                                | Extra setup                                                                      | Documented |
| Single role, no password recovery                                        | Auth          | Schema allows `user`; only `admin` created                                             | [authentication](authentication.md)                                                                                                              | —                                                                                | Documented |
| Vditor diagram renderers not shipped                                     | Web notes     | —                                                                                      | [README](../README.md#known-limitations)                                                                                                         | Mermaid etc. shown as code                                                       | Documented |
| No license specified                                                     | Repository    | README "Not yet specified"                                                             | [README](../README.md#license)                                                                                                                   | Distribution unclear                                                             | Verified   |
| CI does not run on `develop`                                             | CI            | `on: push: [main]`, `pull_request`                                                     | [`ci.yml`](../.github/workflows/ci.yml)                                                                                                          | Regressions surface only at promotion                                            | Verified   |

### 23.2 Documentation discrepancies

Found during this analysis; historical documents were not edited.

| Document                                                                              | Says                                                                                        | Source at `857721e`                                                                                                                                                                                                |
| ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [README](../README.md), root `package.json` description                               | "Status: Milestone 7"; a catalog and launcher "for 86Box and QEMU"                          | VirtualBox is supported (0044–0047); later milestones (M6, M6.1, M0.2–M4) exist                                                                                                                                    |
| [README](../README.md#deploying-to-a-server), [deployment.md](deployment.md) intro    | "No server has been installed from it yet"; "Nothing here has been run on MARS or MOON yet" | deployment.md §16 itself describes MARS incidents (e.g. the `198adf9` update) and runbooks 0055–0065 target MARS                                                                                                   |
| [deployment.md](deployment.md) intro                                                  | "This repository contains no workflow … There is no GitHub Actions"                         | [`ci.yml`](../.github/workflows/ci.yml) exists (CI only; the no-deploy-workflow part remains true)                                                                                                                 |
| [architecture.md](architecture.md#cloning), [domain-model.md](domain-model.md#clones) | Clones are made by an agent                                                                 | Since 0055 new clones are made by the server (`ServerCloneRunner`, `performedBy: 'server'`, `agent_id` NULL)                                                                                                       |
| [architecture.md](architecture.md#components) agent module table                      | "Later: Launching, Extraction, HTTPS provider, Uploading"                                   | Launcher, extraction, relay and media upload are implemented; many modules (restore, execution, relay, virtualbox*, seek_index, zip_writer) are missing from the table                                             |
| [architecture.md](architecture.md#components) API file table                          | Lists early modules only                                                                    | `archives/`, `disk/`, `transfers/`, `repository-access/`, `versions/`, `cleanup/`, `execution/`, `restore/`, `virtualbox/` are absent                                                                              |
| [domain-model.md](domain-model.md#database-tables) table list                         | 22 tables                                                                                   | Migrations also create `vm_verifications`, `local_copy_removals`, `qemu_captures`, `virtualbox_sources`, `virtualbox_operations`, `repository_transfers`, `repository_transfer_chunks`, `repository_server_checks` |
| [api.md](api.md#conventions)                                                          | `:emulatorType` is `86box` or `qemu`                                                        | Also `virtualbox`                                                                                                                                                                                                  |
| [protocol.md](protocol.md#transport)                                                  | "Media will use authenticated HTTP"                                                         | Media already uses authenticated HTTP (`agent-media.ts`)                                                                                                                                                           |
| [protocol.md](protocol.md#typed-qemu-screenshot-operations)                           | "attempt (1?3)"                                                                             | Encoding glitch; read as 1–3                                                                                                                                                                                       |
| [README](../README.md#license)                                                        | A QEMU-capture paragraph after "License"                                                    | Content belongs with the media section; harmless                                                                                                                                                                   |
| [M4 report §13](reports/emucat-m4-seekable-archive-packaging-report.md)               | `main` at `79981c5`; MOON NO-GO pending MARS acceptance                                     | `main` was fast-forwarded to `857721e` on 2026-12-01. MARS acceptance and MOON deployment status are not recorded in the repository and were not inspected                                                         |
| [0065](decisions/0065-seekable-archive-packaging.md) §2                               | "Agent clones copy every entry's compressed bytes …"                                        | True of `vm_clone.rs`, but new clones are server-made (0055); the agent clone path serves only agent-bound operations                                                                                              |

## 24. Code navigation guide

For the private, filesystem-backed Software Library, see [ADR 0075](decisions/0075-filesystem-software-library.md)
and the [B5d operating specification](browser-emulation/b5d-b5e/filesystem-library.md). Scan,
reconciliation and mutations are in `apps/api/src/browser-library/software`; the real database
and filesystem suites are `browser-software-library.test.ts` and `software-filesystem.test.ts`.

| Task                                        | Source                                                                                                                                                                                                                       | Tests                                                                                                                                        | ADRs / docs                                                                   |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Add or modify an API endpoint               | `apps/api/src/routes/<group>.ts` (guards, schemas), service in `apps/api/src/<domain>/`, wire in [`routes/browser.ts`](../apps/api/src/routes/browser.ts); client in [`apps/web/src/api.ts`](../apps/web/src/api.ts)         | `apps/api/test/<area>.test.ts` (`test-database.ts`, `route-paths.ts`); `apps/web/test/mock-api.tsx`                                          | [api.md](api.md), [authentication](authentication.md)                         |
| Modify a shared contract                    | `packages/contracts/src/<subject>.ts`, export in `index.ts`; Rust mirror in `agent/src/protocol.rs` if on the wire; fixtures in `packages/contracts/fixtures`                                                                | `packages/contracts/test`, `agent/tests/contract_fixtures.rs`                                                                                | [0006](decisions/0006-shared-fixtures.md), [protocol](protocol.md#versioning) |
| Agent protocol message                      | `packages/contracts/src/protocol.ts` + domain module; `agent/src/protocol.rs`; `apps/api/src/agents/hub.ts`; capability in a `*_sync` payload                                                                                | `packages/contracts/test/protocol.test.ts`, `apps/api/test/agent-ws.test.ts`, `agent/tests/connectivity.rs`                                  | [protocol](protocol.md); deploy server before agents                          |
| VM lifecycle (register, snapshot, remaster) | `apps/api/src/registration/coordinator.ts`, `versions/remaster.ts`, `versions/graph.ts`; `agent/src/registration.rs`, `packaging.rs`                                                                                         | `apps/api/test/registration.test.ts`, `snapshots.test.ts`, `remaster.test.ts`; `agent/tests/registration.rs`                                 | 0015, 0037, 0048                                                              |
| Restore, local copies, cleanup              | `apps/api/src/restore/coordinator.ts`, `cleanup/`; `agent/src/restore.rs`, `extraction.rs`, `removal.rs`, `restore/local_removal.rs`                                                                                         | `apps/api/test/restore.test.ts`, `storage-cleanup.test.ts`; `agent/tests/restore.rs`                                                         | 0021–0024, 0041                                                               |
| Execution and remote sessions               | `apps/api/src/execution/`, `workspaces/coordinator.ts`; `agent/src/launcher.rs`, `execution.rs`, `process.rs`, `qmp.rs`, `workspaces.rs`                                                                                     | `apps/api/test/execution.test.ts`, `remote-sessions.test.ts`; `agent/tests/execution.rs`                                                     | 0028–0033, 0040, 0042, [launcher](launcher.md)                                |
| Add emulator support                        | Contracts `emulator.ts` (`EMULATOR_TYPES`), migration updating the `CHECK` constraints, `agent/src/emulators.rs`, `discovery.rs`, `launcher.rs`, `media.rs`, `archives.rs`, fixtures `vm-roots.json`, `discovery-rules.json` | `packages/contracts/test/emulator.test.ts`, `agent/tests/discovery.rs`, `packaging.rs`                                                       | 0002, 0011, 0044 (VirtualBox as a model of a non-directory platform)          |
| Archive packaging                           | `agent/src/packaging.rs`, `zip_writer.rs`, `seek_index.rs`, `archives.rs`; server rewrite in `apps/api/src/archives/zip.ts`, `clones/server-runner.ts`                                                                       | `agent/tests/packaging.rs`, `seekable_archives.rs`, `pnpm test:sftp`; `apps/api/test/zip64.test.ts`, `clones.test.ts`, `deflate-esi.test.ts` | 0014, 0061, 0065; keep old agents restoring                                   |
| Add a disk image decoder                    | `apps/api/src/disk/formats/<format>.ts`, detection in `formats/index.ts`, `head-probe.ts` for hints; web candidates (`isDiskImageCandidate`) in contracts `disk-explorer.ts`                                                 | `apps/api/test/disk-synthetic.test.ts`, `disk-malformed.test.ts` (fixtures via `apps/api/scripts/generate-disk-fixtures.mjs`)                | 0062, 0064                                                                    |
| Filesystem exploration                      | `apps/api/src/disk/fs/` (`probe.ts`, `fat.ts`, `iso.ts`, `ntfs.ts`), `partitions.ts`, `session.ts`; NTFS crate `apps/api/ntfs-wasm` (rebuild + `--check`)                                                                    | `disk-synthetic`, `disk-malformed`, `disk-explorer`; web `test/disk-explorer.test.tsx`, `e2e/disk-explorer.browser.test.ts`                  | 0062; diskless rule                                                           |
| Archive Explorer (server)                   | `apps/api/src/archives/`, `routes/admin-archives.ts`                                                                                                                                                                         | `archive-explorer.test.ts`, `archive-inspection.test.ts`, `tar-termination.test.ts`                                                          | 0056, 0057, 0061                                                              |
| Nested archives (browser)                   | `apps/web/src/archive-local/`, `components/archive-explorer/`                                                                                                                                                                | `apps/web/test/archive-local/*`, `archive-nested.test.tsx`, `e2e/archive-explorer.browser.test.ts`                                           | 0058, [archive-explorer](archive-explorer.md)                                 |
| Frontend navigation                         | `apps/web/src/navigation.ts`, `App.tsx`, `components/Layout.tsx`, `SidebarLayout.tsx`, `pages/admin/AdminLayout.tsx`, `pages/admin/vm/VmManageLayout.tsx`                                                                    | `apps/web/test/navigation.test.tsx`                                                                                                          | 0054                                                                          |
| UI action or status                         | `components/ui/*`, `components/operations/*`                                                                                                                                                                                 | `test/ui-primitives.test.tsx`, `test/operations.test.tsx`, `e2e/operations.browser.test.ts`                                                  | [ui-conventions](ui-conventions.md), 0059, 0060                               |
| Media / screenshots                         | `apps/api/src/media/`, `storage/`, `routes/agent-media.ts`, `execution/captures.ts`; `agent/src/media*.rs`, `capture.rs`                                                                                                     | `media-uploads.test.ts`, `media-order-tags.test.ts`, `captures.test.ts`; `agent/tests/media.rs`                                              | 0016–0019, 0025, 0026, 0042, 0050, 0051                                       |
| Database migration                          | `apps/api/migrations/0022_<name>.sql` (next number); update queries; document in [domain-model](domain-model.md)                                                                                                             | `apps/api/test/migrations.test.ts`, a `*-schema.test.ts`                                                                                     | 0004, 0005; runbook must mention it                                           |
| Configuration variable (API)                | `apps/api/src/config.ts`; `.env.example`; `deploy/config/app.env.example`; [deployment §5](deployment.md#5-configuration-files-and-environment-variables)                                                                    | `apps/api/test/config.test.ts`                                                                                                               | Runbook must say when it takes effect                                         |
| Deployment tooling                          | `deploy/bin/emucatctl`, `deploy/compose.yaml`, `deploy/docker/*`, `apps/deployer/src/`                                                                                                                                       | `pnpm test:deploy`, `pnpm test:compose`, `apps/deployer/test`                                                                                | 0034, 0035; `install` before `update`                                         |
| Regression tests                            | Next to the area as above; e2e in `apps/api/e2e` for cross-component behavior                                                                                                                                                | —                                                                                                                                            | [testing](testing.md#rules-for-a-test)                                        |

## 25. Recommended onboarding reading order

1. **Essential understanding** (about 1 hour): this handbook §§2–6; [README](../README.md);
   [architecture.md](architecture.md) (principles, navigation); [domain-model.md](domain-model.md).
2. **Architecture and invariants:** §§16, 17, 22 here; ADRs 0012, 0014, 0015, 0051, 0055, 0062, 0065 (decision
   sections); [protocol.md](protocol.md) (envelope, versioning); [ui-conventions.md](ui-conventions.md).
3. **Task-specific source:** the row of §24 for the task; the ADRs it names; the closest tests; the relevant guide
   ([agent](agent.md), [launcher](launcher.md), [media](media.md), [repositories](repositories.md),
   [archive-explorer](archive-explorer.md), [api](api.md)). Read a report only for the milestone that built the area.
4. **Testing and deployment:** §§18–21 here; [testing.md](testing.md) (rules, platform notes, targeted commands);
   [deployment.md](deployment.md) §§1, 5, 10–13; the latest runbook as a template.

Skip by default: older runbooks, superseded ADRs, and milestone reports other than the one for the area at hand.
