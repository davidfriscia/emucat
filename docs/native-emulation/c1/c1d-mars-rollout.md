# C1d — MARS rollout hold and owner checklist

**NO-GO. Do not deploy or replace the Agent.** A local candidate or Release binary is not a
publication receipt or approval. The steps below are release prerequisites and owner-only
instructions after a **new GO** with an exact published commit and qualifying evidence.

## Preflight and update

1. Record the live server commit and current schema, readiness and repository health on MARS.
   The reported server baseline is C1c `205db326d71ce7a151a6299c69281e2b163cdcec`; C1c-R1 develop
   baseline is `f39bf3b3cc756ea5da4fe924ad2447a0e4e4db34`. Do not infer the installed Windows
   Agent's build from that branch. C1c-R1 is Agent-compatible with the C1c server. Existing
   Windows browser-to-foreground and owner LAN acceptance remain open.
2. Obtain the full exact candidate SHA, uncached API/Web verification receipts, migration and
   restore rehearsal, and Release artifact checksum. Quiesce native work and retain a matched
   database and repository checkpoint, including the `archives` and `emulator-packages` subtrees.
   The owner's MARS-only NAS backup exception is not a successful backup or restore test, and
   cannot authorize MOON rollout. Record any assets exposed by that exception before proceeding.
3. The current slice changes no tooling files. Recheck that for the approved candidate; install
   tooling only if the final handoff identifies an exact tooling change. With an approved SHA in
   `APPROVED_C1D_SHA`, use one managed application update:

   ```bash
   sudo /opt/emucat/tooling/bin/emucatctl update --expect "$APPROVED_C1D_SHA"
   ```

   This is a template, not an executable instruction for the current checkpoint. The managed
   update applies the forward-only C1d migrations `0045`–`0050` if retained in the final
   candidate. Verify the exact application commit, migration readiness, `/api/v1/ready`, private
   Emulator Library and normal C1c operation before updating any Agent. No manual SQL, ingress,
   Cloudflare, WireGuard, or NAS reconfiguration is indicated by the clone slice.

4. Compare `Get-FileHash -Algorithm SHA256 -LiteralPath $newAgent` against the exact Release
   handoff. Stop only the existing Agent, back up the executable and
   `C:\Users\david\emulation\emucat-test\lib\agent.test.toml`, replace the executable, and run
   `check-config` with that TOML. Preserve the Windows account, managed mode, base paths, Agent
   state, pairing, transport settings, foreground settings, and other emulators. Do not add TOML
   fields unless the final compatibility report requires them. Restart the same Agent without
   re-pairing and check advertised capabilities. Verify an old Agent can still use C1c flows.

## Owner acceptance after a qualified rollout

1. In Emulator Library, register and verify a second distinct real 86Box package with a reviewed
   private Windows x64 source. Use disposable test VMs and compare immutable IDs, not product
   version strings or executable names.
2. Start all four VM/emulator persistence combinations, with the exact package present and absent
   where applicable. Record actual direct SFTP and HTTPS relay separately, observe process exit
   and package cleanup, and verify the existing save, restore, snapshot, sync and screenshot flows.
3. Clone from a master and a snapshot to a different package without a trial. Check provenance,
   binding, private visibility, Gallery, independent master and no automatic launch.
4. Dry Run from both archive types with the exact target installed and absent. Verify correct
   reuse/download, source checksums and Gallery, no save to the original, safe attachment
   handling, and the distinction between startup, guest boot and observed compatibility.
   For the standard-user qualification, use an existing interactive Windows account that is
   not an Administrators member (including nested membership). In its unelevated PowerShell, run
   `whoami /groups` and record that `S-1-5-32-545` is enabled, `S-1-5-32-544` is absent and
   `S-1-16-8192` reports medium integrity. Use a disposable paired Agent with user-owned state,
   staging and VM roots; run `check-config` and `run` directly as that account. Do not modify
   workstation group membership, policy, firewall or privileges to qualify a run. A non-elevated
   administrator with the Administrators SID marked deny-only does not satisfy this test.
   Verify both Agent and emulator tokens and complete download, Dry Run, tested-clone
   publication, normal relaunch and cleanup.
5. Exercise **Discard**, **Clone Original to Version** (including a changed/deleted source archive),
   and **Clone Tested VM to Version**. Relaunch the tested clone and inspect its independent disk,
   NVRAM and hardware edits. Interrupt preparation and publication, lose a receipt, reconnect and
   restart the Agent/Windows. Verify retry does not duplicate VMs, working copies are retained
   until a decision, and a package shared by active sessions is never removed.
6. Repeat the open LAN and foreground checks separately from the local laboratory results. Check
   older Agent refusals, external 86Box, QEMU, VirtualBox, Browser Machines, runtime pins, Gallery,
   public catalog and both modes of Browser persistence.

## Rollback

Quiesce writers and preserve post-checkpoint data and any recoverable test working copies before
replacing binaries. For Agent-only rollback, restore the backed-up executable and matching TOML
with the same pairing/state and account, then check stopped/running sessions before retrying.
Do not roll back an application over a newer schema without the documented compatibility gate.
For a schema rollback, use the [managed coordinated recovery procedure](../../deployment.md)
with a matched database and repository checkpoint in clean targets before cutover. Do not delete
bindings, package files or pending operations by hand. No rollback action is needed for this
unpublished working tree.
