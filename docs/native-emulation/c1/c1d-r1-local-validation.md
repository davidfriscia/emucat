# C1d-R1 — Local implementation and validation

**Baseline:** `a5f9cb95eaf517517adc6bee1a1dfc4cbe9791fd`. This report describes implementation
and development evidence; consult the session's exact-candidate receipt for the SHA, build
hash, commands and deployment gates. Neither report is authorization to deploy. Do not
treat the baseline's residual LAN, physical foreground or host acceptance checks as closed.

## C1d-DEF-01

Reproduced before changing production recovery with the published Windows x64 MSVC Release Agent
(`6639ac5285cb1165508c595df184fa8d4ed7b5128868cf8a189d66540127e928`), real 86Box and a disposable
DOS copy transferred through OpenSSH. The guest wrote a boot receipt. The test killed the Agent,
waited for disconnect, closed the recorded emulator window and waited for its process to exit, then
restarted the Agent without rebooting Windows. The session remained `unknown` with
`process_state_unknown`; the working copy and journal-owned package allocation remained on disk.
This is consistent with the owner's reported refusal to Force Stop without a verified handle.

The baseline's recovery branch stopped when it could not reopen the named Job in the same boot.
The primary had held a duplicate Job handle and it was gone by the time the Agent restarted.
The old journal had no independently durable record of the group's exit. The safe decision to
preserve uncertain resources therefore never advanced. Neither a missing Job nor the disappearance
of the primary is, by itself, proof that descendants ended. The new witness records kernel Job
accounting while it independently owns a handle. See [ADR 0084](../../decisions/0084-native-session-exit-and-clone-gallery.md).
Old journals without proof still fail closed. The manual recheck is capability-gated and does not
send any termination command. Abandoning an unverified tracked session fences publication, retains
uncertain files, and does not lift its execution reservation before verified exit. The persistent
VM directory is never removed by abandonment.

## Scope

| Workstream | Local status                                                                                                                                                                                                                           |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R1.1       | Job exit receipt, assigned-Agent recheck and controlled abandonment for a tracked session. There is no override that releases an uncertain execution.                                                                                  |
| R1.2       | Dry Run opens and focuses its durable card. Operational confirmations are click-only; existing identity fields and server checks remain.                                                                                               |
| R1.3       | Version History separates compatibility actions, wraps action groups and preserves button sizes. Chromium before/after captures were made at 1440, 1024 and 390 px. The reported overlap did not reproduce in those baseline fixtures. |
| R1.4       | All clone modes share one Gallery commit. Snapshot filtering is temporal, not reconstructed lineage.                                                                                                                                   |
| R1.5       | Change retains the master; Apply stages the tested master before committing it with the exact tested package. Existing snapshots, metadata and Gallery are untouched.                                                                  |

## Implementation and compatibility

The confirmation audit covered execution Stop/Force Stop and legacy dismissal, remote workspace
resume/abandon/discard, manual working-copy discard, local-copy remaster, VirtualBox power-off
and host-machine deletion. It retains click confirmations only where the outcome warrants a
warning. Existing wire identity values come from the displayed resource and are still checked
by the API and Agent. Password confirmation, VM name inputs, credentials and actual functional
fields are not operational confirmations. [UI conventions](../../ui-conventions.md) records the
permanent rule.

The Dry Run card is URL-addressable and groups discard, create-new and update-existing actions.
It shows the original and tested package versions, optional variants and exact identities.
Snapshot tests cannot Apply. Change and Apply each ask for one click and explain that all
snapshots will use the new package, not that all snapshots were individually tested.

`0051_dry_run_version_migration` adds workspace migration authorization and receipts, registration
links, session abandonment and a VM-wide local-copy generation. It does not rewrite existing
data or infer a master for an already-prepared Dry Run. Complete those older tests using the
existing actions, or start a new Dry Run to migrate. The trigger permits only the exact
source-to-tested-package transition authorized by the stopped test. Apply uses the existing
tested-workspace ZIP, transfer, verification and publication paths. The prior master archive
is retained, and existing snapshot parent IDs and archive bytes are immutable. History shows
branches under the current root and identifies the historic parent in version information.

The server requires the supported assigned Agent and the original administrator's Dry Run.
Active incompatible execution, clone, restore, snapshot, verification, remaster and deletion
operations are excluded per VM. If an attempt fails, the working copy is retained. Retry keeps
the same action and request ID; no other action can supersede unresolved publication. Change
does not invalidate local copies. Apply blocks pre-existing local starts and saves, even after
an offline Agent reconnects, until a normal explicit verified restore or Sync. It never
overwrites copies automatically. [ADR 0085](../../decisions/0085-native-86box-version-migration.md)
records the transition and its limits.

Recovery, the master-source attestation and tested-master publication are capability-gated.
Older Agents retain compatible ordinary operations and do not receive the new fields or
commands. No archive format, package format, credentials, tooling, TOML or pairing change.

## Local evidence

- `pnpm --filter @emucat/api test:e2e registration.e2e.test.ts -t 'C1d clones'` passed in three
  configurations: exact baseline reproduction (`EMUCAT_C1D_ORPHAN_BASELINE=1`), the updated local debug
  Agent (`EMUCAT_C1D_ORPHAN_RECOVERY=1`), and the exact old Agent against the updated server
  (`EMUCAT_C1D_ORPHAN_BASELINE=1`, `EMUCAT_C1D_ORPHAN_ABANDON=1`). With the updated Agent the
  exit receipt was written while the Agent was offline, the Dry Run returned to a decision
  without rebooting, the temporary package was removed, and the same scenario continued
  through the subsequent launches and both Dry Run clone modes. The older Agent was not sent
  a recovery command; abandonment was idempotent, refused late publication and kept both
  uncertain resources. Runs used real 86Box 4.2.1/5.3 and disposable OpenSSH and MariaDB
  services. None is exact-candidate qualification.
- `pnpm --filter @emucat/web test execution.test.tsx versions.test.tsx virtualbox-management.test.tsx virtualbox.test.tsx vm-detail.test.tsx notes-clone.test.tsx`:
  139 passed, including click confirmation, deep-link focus, manual recovery dispatch and the
  abandonment UI.
- `pnpm --filter @emucat/web test:browser version-history.browser.test.ts -t 'managed actions'`:
  passed at all three widths, with independent hit areas and minimum 32 px button bounds.
  Session evidence: `c1dr1-{before,after}-managed-actions-{1440,1024,390}.png`.
- `pnpm --filter @emucat/api test clones.test.ts media-order-tags.test.ts`:
  44 passed; the new clone deletion test initially expected HTTP 204 instead of the existing
  HTTP 200 Gallery response. After correcting the assertion, the focused
  `pnpm --filter @emucat/api test clones.test.ts -t 'clones the master into'` passed.
- `cargo test --locked --manifest-path agent/Cargo.toml --lib process::tests`: 2 passed, including
  the descendant accounting test. `cargo clippy --locked --manifest-path agent/Cargo.toml
--all-targets -- -D warnings` passed.

## Compatibility and release gates

Deploy server first, then the updated Windows Agent, only after approval. See the
[MARS rollout guide](c1d-r1-mars-rollout.md). The earlier Windows Release was used as a
baseline reference, not as an R1 candidate. Local evidence is not a true standard-user,
physical LAN or foreground qualification, a Windows reboot result, or a whole-host or NAS
backup recovery result. The candidate receipt distinguishes direct SFTP, the application
relay path, and TLS and owner-only residuals.
