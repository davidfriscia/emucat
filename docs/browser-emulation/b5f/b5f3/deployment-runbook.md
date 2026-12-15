# Owner deployment gates

Do not treat the XML commit, private hardware/crosswalk packages, or ISO-capable verifier as
authorization to publish an unqualified machine. No MARS or MOON commands have been run.
This handoff preserves the currently installed ABI 2 and ABI 3 pins. For an app update, the
approved commit must be the exact current `origin/develop` tip, as in the
[B5c.3 managed update procedure](../../b5c/b5c3-mars-runbook.md). No schema migration, Agent
update, additional config flag, or tooling reinstall is introduced by this source change.

On the Windows workstation, use the existing PCjs source checkout and the reviewed B0.3
generator (SHA-256 `b565105019782b004baa39a28f884314595b0505ba23d6f1a29e422acdf869d3`).
The command is `prepare-selected-source PCJS_REPOSITORY REVIEWED_B03_SCRIPT OUTPUT SOURCE_COMMIT ROOT...`
in `apps/api/src/browser-library/hardware/cli.ts`; supply precisely the six roots in the
[definition inventory](extended-machine-definitions.md). Use `pcx86:construction prepare-package`
with `--revision` and the six pinned projection rows, then `reconcile-inventory` on the exported
target census and the exact verified ABI 3 profile. Verify the resulting association report.
The reviewed packages are staged separately from public releases and must not be sent to GitHub.

Only after the approved application is active and the owner has staged the exact private
packages in `/home/david`, run on **MARS** as the owner:

```bash
set -Eeuo pipefail
test "$(hostname -s | tr '[:lower:]' '[:upper:]')" = MARS
cd /home/david
umask 077
sudo /opt/emucat/tooling/bin/emucatctl status
printf '%s  %s\n' db8abdc981cb06a4cd31e6c886e1b172e4a9e48dc1fa61f4d2897e527e25345c b5f3-hardware.json | sha256sum -c
sudo /opt/emucat/tooling/bin/emucatctl import-browser-library --expect db8abdc981cb06a4cd31e6c886e1b172e4a9e48dc1fa61f4d2897e527e25345c < b5f3-hardware.json
sudo /opt/emucat/tooling/bin/emucatctl export-browser-construction > b5f3-catalog-before-attachment.json
```

Compare that census to the reviewed crosswalk. If it agrees with the rehearsed B5c.2 membership,
attach using the verified private `b5f3-reviewed.json`:

```bash
set -Eeuo pipefail
test "$(hostname -s | tr '[:lower:]' '[:upper:]')" = MARS
sudo /opt/emucat/tooling/bin/emucatctl import-browser-construction --expect 7784a42ceba9029a66a8b47a6746f6495bfd658615dd1ee8ab69f108670921a8 < /home/david/b5f3-reviewed.json
sudo /opt/emucat/tooling/bin/emucatctl export-browser-construction > /home/david/b5f3-catalog-after-attachment.json
```

Attachment is not publication. Run the existing [Qualification Management](../../b4-r1/b5/qualification-management.md)
procedure only with an approved exact runtime-scoped evidence package. Verify retained ABI 2 and
ABI 3 VMs, both mixed boot orders, per-bay rejection, disposable writable floppy swaps, each
HDD's exact size and cold boot, Local/Server/Both, gallery, and keyboard acceptance. No ISO
variant becomes available with B5c.2. MOON requires a separately approved application/runtime
and qualification set plus completed MARS acceptance; never transfer disposable fixtures there.

The prepared `b5f3-b5c2-dos-l3-review.json` applies only to the four exact B5c.2 PC DOS scopes:
the two mixed type-5 variants and the two homogeneous type-1/type-2 variants. Verify its
SHA-256 `d7f8b4846a7ae55dee6af4e06afbc61f538423db96c4f0b1b07916b141c1f73d`,
review the original private evidence and run the prescribed dry run before publication.
The keyboard variants do not inherit those reviews. Do not select or pin the ISO runtime on MARS while
retained runtime qualifications and the requested physical/national layout checks are outstanding.
