# B5.3 final qualification and release review

**A 20-scope controlled first rollout is technically justified, but not authorized for
publication or activation yet.** EmuCat started from `be0d787c3134f57a513fb8a1936818cdee0f3404`;
PCjs `master` remained at `2aecac98c856c9de56567b8a1e8ffee1f9bcf906`. Both matched their
remotes. The previously qualified production archive is unchanged. No campaign was rerun.

## Admission and exclusions

The review applied the [existing L1/L2/L3 criteria](../../assessments/b4-r1/08-qualification-strategy.md)
and ADRs [0072](../../../decisions/0072-browser-hardware-launch-eligibility.md) and
[0073](../../../decisions/0073-pcx86-machine-construction-definitions.md) to each exact
reconciled membership. It checked the proposal binding, L1 admission, actual original and
decoded firmware digests, effective topology validation, exact diagnostic media, the
firmware-to-guest handoff, recorded BIOS Enter response and release, and clean disposal.
For each positive boot record it independently rechecked the diagnostic floppy identity
and inverse tile in the retained framebuffer. The first tile and input transition were
observed by the original bounded test; only the last frame was retained. An earlier
no-media observation without a calibrated text milestone is inconclusive, not a
contradiction of the later verified boot milestone.

The deterministic boot-and-input milestone satisfies startup evidence **only in the
reviewed floppy-only scope**. The new proposals have one active native display, no HDD
controller or selectable disk, no guest mouse, and no setup or diagnostic resume in the
record used for approval. The probe used read-only drive A; drive B was empty. This is
not L3 storage, arbitrary disk or peripheral certification. The existing optional serial
and parallel components where present were checked for topology; no separate serial or
parallel user feature is claimed. The existing requirements were not reduced and no
new full L3 installation was required for the Experimental decisions.

| B3 dispositions                         |                Exact scopes | Decision                                                                                                                                                                                                 |
| --------------------------------------- | --------------------------: | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Existing reviewed evidence              | 8 Experimental; 4 Validated | Retained unchanged, including the original evidence references, disk scopes and digests.                                                                                                                 |
| New reviewed Experimental               |                           8 | Two each: IBM PC 5150 64 KiB CGA, AT&T 6300 640 KiB CGA, Columbia MPC 1600 640 KiB CGA, and COMPAQ Portable 128 KiB VDU. Each normal/debugger variant was independently observed; no family inheritance. |
| Positive bootstrap, not proposed        |                          55 | Empty-slot bootstrap did not establish functionality of an advertised writable HDD. A subset has unexercised guest mouse, a setup branch or an XT `1701` resume; see all per-scope reasons.              |
| Remaining inconclusive                  |                          10 | Three XT, three LTE 286, two Progressive Pro 386 and two Zenith Z-150; positive milestone not observed. No further testing or implied admission.                                                         |
| Outside exact historical reconciliation |                          45 | Three multiple memberships, 21 without XML match, 18 unsupported, two incomplete and one unresolved dependency.                                                                                          |

There are still 109 XML roots, 88 definitions and 130 historical tuples. All 85 exact scopes
retain their L1 and B5.2 outcomes: 75 positive bootstrap observations and ten inconclusive.
The eight new L2 review decisions are over existing evidence, not new run results. The
[coverage matrix](coverage.json) retains all prior fields and adds `finalQualificationReview`
with exact dispositions, evidence links by digest, and reasons. No newly approved operational
scope exists on MARS.

## Exact-scope batch proposal

The local canonical proposal contains **16 Experimental and 4 Validated**.
SHA-256: `f58618a18181744b65a1fb509e402078b47beaf232e1550cd3f1f72861a2db13`.
The explicit bootstrap review input SHA-256 is
`8e25ef0745c745df5f3b2e0b2be74bb65cfc516507a466b4b4ba674118533aab`.
Private session `1a5acdcd-bc61-44ab-865d-fda34975412b`, `files\b53-final`, contains
`qualification-review.json`, `reviewed-bootstrap.json`, `record-paths.json`, `added-scope-list.json`
and `dry-run.json`. Do not put original media, screenshots or target records in Git.

`pnpm --filter @emucat/api pcx86:construction prepare-qualification PROPOSAL OUTPUT RECORD... --reviewed-bootstrap REVIEW`
requires explicit selection, verifies the selected record and picture digests and refuses this
narrow route for HDD, mouse, multiple display, or setup/diagnostic resume. The existing wire,
production resolver, admin approval and database ledger are unchanged. A populated local
MariaDB dry run of the canonical package returned all 20 scopes for review and wrote no rows.
The protected publish call must still be made explicitly on the intended target after review.

Do not copy local revision decisions onto MARS: generate a fresh proposal from its census.
For each candidate keep it only if exact membership, firmware, previously qualified disk
where applicable, and current review identity match. If some do not, keep them unavailable
and take the verified subset. After rollout, additional evidence follows the existing
[qualification procedure](qualification-framework.md) and [batch review](qualification-batch.md);
do not reopen the ten inconclusive cases as release blockers.

## Readiness and next actions

The exact offline fallback in the runbook was exercised on a disposable populated
MariaDB 11.8 B4 backup. It restored a database at migration `0028`, applied only existing
`0029` and `0030` inside the isolated copy and exported 130 tuples, 133 memberships
and no existing ABI 3 construction attachments. This was a historical B4 rehearsal, not
the MARS backup. Offline reconciliation produced the earlier construction proposal
byte-for-byte (file SHA-256 `d167366b2b8955ff26527e77bf420668acf7b72721af5afb6d4a8995682c9d55`).
Target artifacts or secrets never left MARS as part of this work.

| Gate                              | Decision                                                                                                                                                                                                                                                            |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Runtime artifact                  | Staged and verified with both PCjs and EmuCat tools; no rebuild. Planned tag `pcx86-emucat-abi3-b41` and asset name match the pin. Public GitHub release and tag absent at preflight.                                                                               |
| Immutability / remote acquisition | **Open:** PCjs repository's immutable releases setting returned `enabled: false`, `enforced_by_owner: false`. An authorized owner must enable it before publishing, then verify the published download in a new cache. No hosted release, tag, or settings changed. |
| Application                       | The B5.2 verifier-image fix and actual populated rollback/restore evidence remain valid. B5.3 only changes the offline proposal-preparation command and docs; no new migration, runtime interface, Agent, service, or pin activation.                               |
| Target                            | **Open:** owner supplies only the consistent census and checksum, verifies actual HTTPS ingress, and rechecks the precise candidate list. No access to MARS or MOON was attempted.                                                                                  |

Use the [census commands and final deployment sequence](mars-deployment-runbook.md)
and the [staged release procedure](runtime-release.md). Keep unapproved scopes unavailable.

Verification: targeted Prettier and ESLint, `pnpm --filter @emucat/api check`,
`pnpm --filter @emucat/api test test/qualification-package.test.ts --maxWorkers=1`
(two passed), both artifact verifiers, exact package preservation, the 20-scope dry run,
and the documented offline B4 procedure. No earlier boot, guest, or deployment
campaign was repeated.
