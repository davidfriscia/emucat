# Copilot instructions for EmuCat

EmuCat is a self-hosted catalog of emulated VMs (86Box, QEMU, VirtualBox): a Fastify API and React web app
(TypeScript, pnpm workspaces), shared Zod contracts, and a native Windows agent in Rust. Start with the
[project handbook](../docs/emucat-project-handbook.md); it maps the architecture, invariants, tests and deployment,
and links to the detailed guides and decision records.

## Before proposing a change

- Read the relevant implementation **and** its tests first. Use the handbook's
  [code navigation guide](../docs/emucat-project-handbook.md#24-code-navigation-guide) to find them.
- Identify the applicable decision records in [`docs/decisions`](../docs/decisions) and follow them. A change that
  contradicts an accepted decision needs a new superseding record, not a silent deviation.
- Source, migrations and tests are authoritative. Guides may lag; reports and runbooks describe a past milestone.
  See the handbook's [source-of-truth policy](../docs/emucat-project-handbook.md#source-of-truth-policy) and
  [known discrepancies](../docs/emucat-project-handbook.md#232-documentation-discrepancies).
- Do not assume a feature needs agent, database, protocol or deployment changes. Most do not. When one does, say
  which and why, and state the compatibility and deployment consequences (server before agents; forward-only
  migrations; `emucatctl install` for tooling changes).

## Hard rules

Follow [ADR 0071: Separate technical development and licensing responsibilities](../docs/decisions/0071-separate-technical-development-and-licensing.md)
for policy and interpretation of older browser media procedures.

Keep the [architectural guardrails](../docs/emucat-project-handbook.md#22-architectural-guardrails). In short:
native emulators run only on agent PCs and the server never supplies native commands or paths; native archives and versions are immutable;
protocol changes are additive with capabilities; every agent keeps restoring every archive; Archive and Disk Explorer
stay read-only and diskless; every reader, cache and worker is bounded; applied migrations never change; no secrets
in Git, the database, logs or the browser.

For browser work, start with the [approved architecture index](../docs/browser-emulation/README.md),
[Workbench design and addendum](../docs/browser-emulation/workbench-design/README.md),
[ADRs 0067–0069](../docs/decisions/README.md), the [roadmap](../docs/browser-emulation/architecture/12-implementation-roadmap.md)
and [qualification register](../docs/browser-emulation/qualification/outstanding-qualification-register.md).
Do not route browser VMs through the Windows Agent, native contracts or SFTP. Keep library assets immutable and
browser sessions volatile; saves are explicit while stopped. The server keeps only the current master per medium,
with backup-based historical recovery. Do not add autosaves or permanent master history. B0.5 is closed;
implement B1 or later milestones only when separately authorized.

Use Windows for development and automated tests (including disposable MariaDB), and MARS for owner manual
acceptance. The [B1-R1 fixture exception](../docs/browser-emulation/b1-r1-mars-fixture-runbook.md) is for the
owner on MARS only, never MOON. Keep the PCjs fork independent; follow [ADR 0070](../docs/decisions/0070-browser-runtime-release-delivery.md)
and the [delivery workflow](../docs/browser-emulation/development-and-runtime-delivery-workflow.md) for
future authorized B2 work. Do not package proprietary firmware or media with application or engine releases.

Follow the existing patterns: Zod schemas in `packages/contracts`, routes and `ApiError` codes in `apps/api`,
[`apps/web/src/api.ts`](../apps/web/src/api.ts) as the only API client, and
[UI conventions](../docs/ui-conventions.md) (Lucide icons, shared `components/ui` primitives).

## Analysis versus implementation

- A request to analyze, explain, review or assess is **read-only**: no source edits, commits, pushes, merges or
  deployments unless explicitly authorized.
- Never deploy to MARS or MOON, never merge into `main`, never force-push or rewrite history.
- Run targeted tests, not the full suite, unless asked. Commands and prerequisites are in the handbook's
  [testing strategy](../docs/emucat-project-handbook.md#18-testing-strategy) and [testing.md](../docs/testing.md).

## Before publishing a deployment candidate

Before pushing any commit to `develop` for deployment, run the type checks for every affected package
and execute both of the deployment's Docker `verify` targets on the exact candidate commit. Force the
verification stages to execute rather than accepting cached results. Follow the
[pre-publication gate in the handbook](../docs/emucat-project-handbook.md#deployment-verification-before-publication)
and record the commands and results in the completion report. This release gate is mandatory even for a
test-only correction; a runtime image build or a Compose smoke test does not substitute for it.

## When you implement something

End with an evidence-based summary:

- files changed and why, and the decisions followed or added;
- tests added or changed, the exact commands run, and their results (say plainly what was not run, and why);
- compatibility impact (agents, archives, protocol, database);
- any deployment-affecting change, with exact post-implementation instructions (configuration, migrations, tooling
  install, server update, agent update, rollback), as in the latest runbook under [`docs`](../docs);
- documentation updated, including the handbook if a subsystem, entry point, test suite or guardrail moved.
