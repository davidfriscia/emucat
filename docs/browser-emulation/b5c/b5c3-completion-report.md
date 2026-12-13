# B5c.3 — Deployment simplification and automation

## Scope

The [deployment assessment and policy](b5c3-deployment-policy.md), [ADR 0074](../../decisions/0074-approved-operator-deployments.md)
and [first MARS runbook](b5c3-mars-runbook.md) cover the integrated B5c.2 rollout from B5c.1.
The publication descriptor pins the original private package
`d37631fe97a6f82fd030d9d1d5178d9b4875bd95f3bd13427caafcd2f0482232` and the exact
revision-membership impact; no private package, fixture, credential, backup or runtime bytes are
included. The approved application SHA is supplied in the delivery handoff.

The update does not require a Windows Agent upgrade, an archive change, a deployment protocol
change, a schema migration or a new PCjs release. The existing ABI 2 pin is unchanged. It adds no
host service and does not install or restart the deployment service for routine CLI changes.
No live deployment, VPS modification, or `main` merge was performed.

## Operator work: before and after

Counts use owner invocations (one pasteable block, one separate editor/CLI action), not shell
subcommands inside a block. SSH login and ordinary `sudo` elevation are existing access
prerequisites; the authentication row counts EmuCat application logins only. B5c.2 counts
the happy path with publication needed and the prescriptive checkpoint restore.

| Work                                 |                                                                                                                        B5c.2 procedure |              First B5c.3 on MARS |                                                       Later ordinary update |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------: | -------------------------------: | --------------------------------------------------------------------------: |
| Manual invocations                   |                                            At least 14: nine happy-path blocks, one restore block, two flag edits and two reconfigures | 2: transfer and bootstrap/update |                          1; add one transfer only for a new private package |
| Manual transfers/copies              |                                                           2: private review transfer and independent checkpoint copy outside retention |                1: private review |                                          0 unless a new package is required |
| Deployment approvals                 |                                                                      2: update confirmation and explicit qualification digest approval |                                1 |                                                                           1 |
| Application password submissions     |                                                                                            3: dry run, publish and repeat verification |                                1 |                                                 0 without new qualification |
| Manual configuration edits           |                                                                                                        2 flag edits; proxy conditional |                                0 |                                                      0 for ordinary updates |
| Manual technical verification groups | At least 10: branch/commit, tool version, package, catalog, runtime download, backup, restore, qualification, health/headers and flags |              0 in the happy path |                                                         0 in the happy path |
| Windows work                         |                                                                                       Checkout/fetch, runtime acquisition and transfer |                    Transfer only |                                                   None for application-only |
| VPS work                             |                                                                              Maintenance coordination; digest amendment if allowlisted | None on the unchanged MARS proxy |            Conditional on production proxy policy or infrastructure changes |
| Disposable restore                   |                                                                                                                               Required |                         Optional | Optional except for production schema or declared persistent-layout changes |

The owner still selects the exact commit, finishes active guest work, transfers private inputs
when required, confirms the plan, authenticates for qualification and runs functional acceptance.
Keep separate protected copies of host credentials and configuration according to the normal
backup policy. Destructive recovery and live infrastructure changes remain explicit.

## Validation

The executable rehearsal is `deploy/test/managed-b5c3.sh`, run in the Docker Desktop controller
with a dedicated `emucat-b5c3-rehearsal-*` volume, Docker socket and host network, read-only `/repo`
and `/inputs` mounts, and the volume's actual mount path plus the approved candidate SHA as
arguments. Use the existing local controller image with Bash, Git, Node, curl, the Docker client
and Compose, and MariaDB client tools. The inputs are a private matched B3 SQL/media snapshot
containing the B5 construction catalog, the original `b5c1.json` and `b5c2.json`, and a
disposable TLS cert/key for the three `.invalid` origins. The optional `proposal.json` was verified
as a no-op against the restored catalog. The controller runs B5c.1's own CLI and images, creates an
administrator and a persistent floppy through its API, and publishes the original 20 B5c.1 reviews
before attempting B5c.3. It uses a local TLS proxy, **not** live VPS or Cloudflare.
