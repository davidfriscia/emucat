# Approved owner decisions and remaining gates

## Approved decisions

| Decision     | Approved policy                                                                                                                 | Implementation consequence                                                 | Remaining boundary                                                       |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| OD-1 / AD-01 | Dual execution, one catalog ([0067](../../decisions/0067-dual-vm-execution-model.md)).                                          | Native Agent and repository boundaries unchanged.                          | Separate authorization to implement B1.                                  |
| OD-2 / AD-08 | Owner-only first release ([0068](../../decisions/0068-private-first-browser-execution.md)).                                     | Public metadata and screenshots grant no private byte or Workbench access. | Real asset rights/isolation B2/B3; separate public player approvals B6.  |
| OD-3 / AD-09 | Current master only with backup-based historical recovery ([0069](../../decisions/0069-explicit-browser-media-persistence.md)). | Keep revision IDs and CAS/receipts; no permanent history or rollback UI.   | Protocol and cleanup qualification B5b, not a retention policy decision. |

Implementation authorization is separate from these choices. No reapproval is requested for volatile sessions, explicit Stop-gated Save, immutable library assets or unchanged Workbench interactions.

## Engineering risks and gates

| Risk                                                               | Impact                                     | Mitigation / evidence gate                                                                                                       |
| ------------------------------------------------------------------ | ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| Native types or all-VM queries accept browser rows unintentionally | High, lifecycle/cleanup/archive regression | B1 audit every boundary, explicit exclusion and populated regression suite.                                                      |
| Runtime CSP/eval, malicious input or iframe navigation             | High, data disclosure or credential reach  | B2 separate origin, no credential bridge, narrow runtime-only eval exception only if unavoidable, browser tests and fail closed. |
| Missing/imported firmware rights or untrusted format               | High, blocked delivery                     | B2/B3 exact allowlist, bounded validation, provenance and owner approval; no automatic external fetch.                           |
| Stale/missing master or ambiguity                                  | High, loss of guest data                   | Source tri-state; CAS, immutable file-first, read-back and exact receipts; B5 fault/profiles/restore acceptance.                 |
| OPFS origin/quota/eviction                                         | High for local-only data                   | Capability detection, clear warning/recovery, account isolation and optional explicitly authorized export; B5a.                  |
| Memory/upload/restore overhead and sparse files                    | High above first qualified geometry        | Initial caps, resource benchmark, sparse/dense restore validation; B2 and B5.                                                    |
| Missing R1 artifact and unresolved floppy/Upgrade runs             | Capability-specific                        | See [qualification register](../qualification/outstanding-qualification-register.md); no feature enablement by inference.        |
| Deployment update cannot be reversed against newer schema          | High                                       | Backward read projection, gated writes, paired restore drill per [operations](10-deployment-and-operations.md).                  |
