# Decision records

Short records of decisions that are costly to reverse or not obvious from the code. Add a new numbered
file for a new decision. To change one, add a new record that supersedes it.

| No.                                                             | Decision                                                                       |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| [0001](0001-technology-choices.md)                              | Technology choices and dependency versions                                     |
| [0002](0002-vm-names.md)                                        | VM names are a conservative, case-insensitive ASCII subset                     |
| [0003](0003-version-identity.md)                                | Versions are identified by UUID, not by snapshot name                          |
| [0004](0004-schema-invariants.md)                               | Invariants live in the schema, including main media                            |
| [0005](0005-migrations.md)                                      | A small, forward-only migration runner                                         |
| [0006](0006-shared-fixtures.md)                                 | TypeScript and Rust share test fixtures, not generated code                    |
| [0007](0007-local-authentication.md)                            | Local authentication, sessions and first-run setup                             |
| [0008](0008-public-reads-and-media-lifecycle.md)                | Public reads, and the lifecycle of media files                                 |
| [0009](0009-agent-pairing-and-credentials.md)                   | Device-style pairing, with credentials the server cannot read                  |
| [0010](0010-agent-connections-and-discovery.md)                 | Presence in memory, newest connection wins, discovery is not stored            |
| [0011](0011-qemu-launcher-markers.md)                           | QEMU launcher markers include `run.bat` and its variants                       |
| [0012](0012-direct-agent-repository.md)                         | Archives travel directly between agent and repository                          |
| [0013](0013-ssh-provider.md)                                    | SSH/SFTP provider, mandatory host keys, no-overwrite publication               |
| [0014](0014-archive-and-manifest.md)                            | Immutable ZIP archives, with a deterministic manifest inside them              |
| [0015](0015-registration-state-machine.md)                      | Registration as a durable state machine, on both sides                         |
| [0016](0016-screenshot-watcher.md)                              | One watch per base path, and notifications are only hints                      |
| [0017](0017-durable-media-queue.md)                             | The media queue is one JSON file, and a cache of what the server says          |
| [0018](0018-agent-media-upload.md)                              | Screenshots are a PUT addressed by hash, and the WebSocket only reports        |
| [0019](0019-media-processing-and-storage.md)                    | `sharp`, two small decoders, and files named by UUID                           |
| [0020](0020-transfer-media-preservation.md)                     | A transfer deletes a screenshot only if the server holds exactly that content  |
| [0021](0021-restore-lifecycle.md)                               | Restoring as a durable operation, with nothing to undo                         |
| [0022](0022-safe-zip-extraction.md)                             | An archive is untrusted input, even when its hash matches                      |
| [0023](0023-atomic-local-publication.md)                        | Publishing a restored VM is one rename that refuses to replace anything        |
| [0024](0024-local-archive-cache.md)                             | A small cache of verified ZIPs, with the file system as its index              |
| [0025](0025-bounded-image-decoders.md)                          | The hand-written decoders are limited by input, by allocation and by time      |
| [0026](0026-media-retry-classification.md)                      | Refusals about authorization wait for a change, not a timer                    |
| [0027](0027-catalog-detail-and-public-covers.md)                | Why a public VM can have no cover, and saying so                               |
| [0028](0028-launcher-architecture.md)                           | Only the agent builds a command line                                           |
| [0029](0029-process-identity.md)                                | A process is its PID, its creation time and its image                          |
| [0030](0030-session-durability.md)                              | Sessions are durable on both sides, and the agent's word wins                  |
| [0031](0031-graceful-and-forced-shutdown.md)                    | Graceful by default, forced only when an administrator confirms                |
| [0032](0032-local-verification.md)                              | Verifying a local copy hashes every file on the agent                          |
| [0033](0033-remote-execution-modes.md)                          | Remote modes exist in the contract, and a mode is refused, never replaced      |
| [0034](0034-deployment-and-admin-updates.md)                    | Images built on the server, updated on demand by a separate service            |
| [0035](0035-self-contained-opt-emucat.md)                       | Everything a server keeps lives under /opt/emucat                              |
| [0036](0036-vm-level-publication.md)                            | Publication is decided by the VM alone                                         |
| [0037](0037-snapshots-as-registrations.md)                      | A snapshot is a further registration of a registered VM                        |
| [0038](0038-remote-snapshot-working-copies.md)                  | Remote Snapshot runs a disposable working copy, and keeps changes when asked   |
| [0039](0039-version-history-is-administrative.md)               | Version history is for administrators only                                     |
| [0040](0040-temporary-remote-sessions.md)                       | Remote modes run a temporary copy, and finish on their own                     |
| [0041](0041-storage-cleanup.md)                                 | A local copy is removed on request, and only a leaf snapshot is ever deleted   |
| [0042](0042-qemu-monitor-capture.md)                            | Typed QMP stdio commands and durable on-demand screenshots                     |
| [0043](0043-registration-history-and-discovery-page.md)         | The agent page is for discovery; registrations are a paginated history         |
| [0044](0044-virtualbox-discovery.md)                            | VirtualBox machines are discovered through VBoxManage, by UUID                 |
| [0045](0045-virtualbox-masters-and-local-execution.md)          | A VirtualBox master is an OVA export, and the original machine runs in place   |
| [0046](0046-virtualbox-management.md)                           | VirtualBox snapshots, imports, deletions and links, each by UUID               |
| [0047](0047-virtualbox-import-links-and-polling.md)             | An import links the machine it creates; pages poll at the pace they show       |
| [0048](0048-master-and-snapshot-lifecycle.md)                   | A snapshot can become the master, a local copy can replace the history         |
| [0049](0049-ova-repository-import.md)                           | An existing OVA is imported into the repository from the agent's command line  |
| [0050](0050-media-order-deletion-and-tags.md)                   | Screenshots keep an administrator's order, stay deleted, and can be tagged     |
| [0051](0051-screenshots-are-not-vm-state.md)                    | Screenshots are volatile media, not VM state                                   |
| [0052](0052-vm-clones.md)                                       | A clone is a new VM made by an agent from one version, keeping only provenance |
| [0053](0053-vm-notes.md)                                        | Per-VM notes are one Markdown file on the server, edited with Vditor           |
| [0054](0054-navigation.md)                                      | Two navigation levels, and the catalog as the only way into a VM's management  |
| [0055](0055-server-repository-access.md)                        | The server's own repository connection, an HTTPS relay, server-made clones     |
| [0056](0056-archive-explorer.md)                                | Archive Explorer reads one file of an archive through the server, diskless     |
| [0057](0057-ova-tar-compatibility.md)                           | The agent and the server read an OVA's TAR by one policy                       |
| [0058](0058-browser-local-nested-archives.md)                   | Archive Explorer opens nested archives in the browser, in a compact viewer     |
| [0059](0059-version-history-icon-toolbars.md)                   | Version History shows compact cards with icon toolbars, metadata on demand     |
| [0060](0060-operation-visibility.md)                            | A VM's operations are shown from the registration record; General uses icons   |
| [0061](0061-zip64-duplicate-records.md)                         | The server resolves the agent's duplicated ZIP64 records                       |
| [0062](0062-disk-image-explorer.md)                             | Disk Image Explorer reads guest filesystems on the server, in place            |
| [0063](0063-deflate-random-access.md)                           | Large Deflated disk images are read through a checkpoint index in memory       |
| [0064](0064-disk-overview-and-production-hardening.md)          | Disk images open on a Disk overview; candidates hinted; the disk path hardened |
| [0065](0065-seekable-archive-packaging.md)                      | Agents write large Deflate entries seekable; the server reads them directly    |
| [0066](0066-vmdk-disk-image-support.md)                         | VMDK disk images are read in place, for three hosted sparse profiles only      |
| [0067](0067-dual-vm-execution-model.md)                         | One catalog with separate native and browser execution paths                   |
| [0068](0068-private-first-browser-execution.md)                 | Browser execution is owner-only; public catalog and screenshots are unchanged  |
| [0069](0069-explicit-browser-media-persistence.md)              | Explicit browser media saves and one current server master per medium          |
| [0070](0070-browser-runtime-release-delivery.md)                | Pinned runtime releases and MARS-first manual acceptance                       |
| [0071][tech-licensing]                                          | Separate technical development and licensing responsibilities                  |
| [0072](0072-browser-hardware-launch-eligibility.md)             | Separate browser hardware qualification from launch eligibility                |
| [0073](0073-pcx86-machine-construction-definitions.md)          | Separate PCx86 construction from hardware catalog identity                     |
| [0074](0074-approved-operator-deployments.md)                   | Approved host CLI refresh, one managed checkpoint and controlled publication   |
| [0075](0075-filesystem-software-library.md)                     | Filesystem-backed private Software Library and separate content backups        |
| [0076](0076-generated-browser-hardware-and-firmware-library.md) | Emulator-neutral firmware and private generated PCx86 construction             |
| [0077](0077-generated-browser-hardware-revisions.md)            | Immutable generated PCx86 revisions with stable compatible disk identity       |
| [0078](0078-target-bound-cumulative-deployment-bundles.md)      | One target-bound private bundle per approved managed deployment                |
| [0079](0079-pcx86-device-level-nvram.md)                        | Persist PCx86 battery-backed device memory, not new BIOS-specific fields       |
| [0080](0080-native-86box-emulator-packages.md)                  | Immutable native Windows 86Box packages                                        |
| [0081](0081-emulator-package-transport-parity.md)               | Native package workflow and transport parity                                   |
| [0082](0082-managed-86box-execution.md)                         | Immutable VM package bindings and managed 86Box execution                      |
| [0083](0083-native-86box-version-clones.md)                     | Clone a managed 86Box archive into a new VM with a different immutable package |
| [0084](0084-native-session-exit-and-clone-gallery.md)           | Verify native process-group exit and inherit independent clone Galleries       |
| [0085](0085-native-86box-version-migration.md)                  | Allow exact-package migration only after an accounted-for native Dry Run       |
| [0086](0086-publish-saved-vm-notes-explicitly.md)               | Explicit persistent visibility for native VM notes                             |
| [0087](0087-fence-whole-vm-deletion-before-cleanup.md)          | Fence whole-VM deletion before distributed cleanup                             |
| [0088](0088-86box-media-execution-and-publication.md)           | Separate 86Box execution compatibility from persistent HDD consistency         |

[tech-licensing]: 0071-separate-technical-development-and-licensing.md
