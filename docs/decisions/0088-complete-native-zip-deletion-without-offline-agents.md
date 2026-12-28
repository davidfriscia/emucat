# 0088 — Complete ZIP VM deletion without waiting for offline Agents

**Status:** Accepted for C1e-R2. Supersedes the offline/retirement rule in
[0087](0087-fence-whole-vm-deletion-before-cleanup.md) for native 86Box and QEMU
VMs only. Browser and VirtualBox deletion retain their existing rules.

- Use the existing deletion reservation as a writer fence, not as a requirement
  for fleet-wide confirmation. Protect active or uncertain sessions. On a
  capable online Agent, wait for the local-copy check before dispatching new
  archive deletions; use existing lineage and workspace identity checks.
- Finish the VM deletion after managed repository and application cleanup and
  the available Agents' local-copy and workspace work. An unavailable Agent's
  directories are not claimed removed, and no new path-based cleanup is sent
  after completion. Cache ZIP cleanup is best effort, independent of catalog
  completion, and retries on reconnect by exact version UUID and SHA-256.
- Delete the exact recognized archive objects first. Remove only the
  derived **empty** VM directory in each repository, using the existing
  server-side SFTP connection or a capable direct SFTP Agent. Do not recurse,
  follow redirected directories, remove parent directories or discard an
  unexpected file. Missing objects and directories are success.
- Advance on request, retry and receipts. Keep bounded periodic recovery for
  restart, transport failure and missing messages, not as the normal scheduler.
  Keep the existing guarded archive, local-copy and cache receipts internally;
  owners see only deletion progress, success, or a retryable failure.
