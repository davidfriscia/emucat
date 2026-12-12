# Production technical and Media Management UX backlog

## Technical backlog

These items reproduce on the exact production baseline; neither is introduced by
this server-only release. See the [baseline CI evidence](ci-validation.md#production-baseline-reproduction).
Proposed **non-blocking for MOON with unchanged Windows Agents**, subject to owner
disposition; the Linux CI lane is not green. Neither correction is authorized
in the release candidate.

| Item                                                              | Separate follow-up                                                                                                                                                                                                                                                     | Acceptance                                                                                                                                                                                                                       |
| ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Linux Clippy rejects unused `same_image` in non-test Agent code   | Scope the helper to its real Windows and test consumers (or remove dead code where appropriate). Do not disable `-D warnings`.                                                                                                                                         | Strict Linux and Windows Clippy pass; Windows image comparison and Linux build/tests retain their existing coverage.                                                                                                             |
| CI forces a Linux-ignored restore test with inode-reuse ambiguity | Run the eligible Linux SFTP/ZIP64 cases explicitly rather than forcing every ignored restore test; retain and review the directory-identity invariant separately. Revisit the fixture or recovery guarantee on Linux if native Linux recovery for this case is needed. | SFTP and ZIP64 still run on Linux. Keep the foreign-directory protection check on Windows and require deterministic Linux coverage before changing the Linux recovery guarantee; no test deletion or broad lint/test relaxation. |

## Media Management UX backlog

**Non-blocking UX debt, explicitly deferred until after MOON deployment and owner
production acceptance.** The owner reported that the combined workflows are not
intuitive. No redesign or implementation is authorized as part of readiness.
If a workflow actually cannot complete safely or puts data at risk, capture steps,
expected vs observed result, affected source/destination and recovery evidence;
classify that separately as a defect, not backlog polish.

| Area                    | Observation to validate with owner workflows                                                                                                   | Later design question                                                                                                                 |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Storage Manager         | It is hard to tell what is mounted, what changed, and what is saved versus only in the running guest.                                          | Can the view explain disk identity, dirty state, storage location and durable revision without losing needed diagnostics?             |
| Media Browser           | Moving between library selection, mounting, ejection and saving does not read as one workflow.                                                 | Can media selection and device/slot context stay visible, with consistent attach/switch/protect actions?                              |
| Personal Floppy Library | The distinction between a read-only library asset, a writable personal clone and a shared-across-private-VMs personal identity is not obvious. | Can users see which item they are editing, where it lives, and what rename/delete affects?                                            |
| Persistent sources      | Baseline, Local and Server selection is particularly difficult when sources differ, disappear or are unavailable.                              | Can exact source identity, stale/absent/unavailable state, and why automatic selection is unsafe be explained at the point of choice? |
| Save workflow           | The relationship between stop/capture, select media, Save Local/Server/Both, partial success and retry is hard to follow.                      | Can the result name each destination, distinguish unknown from failed, and guide retry without resaving the successful side?          |

After acceptance, replay actual owner tasks at the target desktop size and report
where users hesitate, make wrong selections, or cannot recover. Start from the
[approved D1–D11 Workbench design and addendum](../workbench-design/README.md)
and [explicit persistence policy](../../decisions/0069-explicit-browser-media-persistence.md);
do not silently change private access, immutable library media, explicit stopped
saves, current-master/CAS semantics, or runtime and app separation. Prioritize an
end-to-end media story and measurable comprehension before visual changes. The
[roadmap](../architecture/12-implementation-roadmap.md) places this work before
B6 Public Player, then B7 v86 Assessment & PoC and B8 v86 Integration.
