# B5f.5 — MARS release gate

**Do not install these checkpoints as the B5f.5 milestone.** There is no
qualified combined ABI 3 artifact, install SHA, private import package, or
qualification receipt for the two devices. The accepted B5f.4-R1 application and
its B5f.4 runtime remain the deployment baseline. No live MARS, MOON or VPS
changes were made.

The [B5c.3 procedure](../../b5c/b5c3-mars-runbook.md) already combines checkpoint
backup, application update, forward migrations, immutable runtime acquisition,
batch qualification and readiness. It verifies the approved scope against the
**already installed** catalog. `import-browser-construction --expect SHA256` is
an independent mutating command with its own backup. A qualification-only
package cannot create catalog definitions or associations.

For a future combined release, extend the managed operation only after the
catalog delta and exact runtime are known. Validate one digest-pinned private
bundle and the expected existing catalog without writes. After the one
approval and verified checkpoint, apply the exact idempotent imports and
associations after migration; re-export and compare the resulting scope
before qualification publication. Journal import, publication and readiness
independently so a retry verifies an ambiguous prior result rather than
reapplying unmatched input. Rehearse both success and interruption from the
accepted B5f.4-R1 state in a disposable environment. Do not bypass the existing
preflight or insert qualification records directly.

For an owner-only read-only baseline check on the verified host:

```bash
test "$(hostname -s | tr '[:lower:]' '[:upper:]')" = MARS || exit 1
sudo /opt/emucat/tooling/bin/emucatctl status --json
```

The actual release handoff must supply the immutable app revision and package
checksums and paths, one PowerShell transfer if needed, one `emucatctl` update
command, scope/health expectations and matched resume or rollback instructions.
There is no staged deployment or rollback to execute for this checkpoint.
