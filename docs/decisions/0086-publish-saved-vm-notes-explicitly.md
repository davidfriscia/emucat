# 0086 — Publish saved VM notes explicitly

**Status:** C1e implementation decision. Supersedes the private-only rule in
[0053](0053-vm-notes.md); the Markdown file, storage identity and edit preconditions are unchanged.

- Existing notes are private. An administrator may explicitly set persistent Public or
  Private visibility under the native VM identity.
- Read through the public catalog only when both the VM and its notes are public.
  Return no note for a private VM, private notes or missing content; never cache successful
  or refused note requests. Already-read content cannot be recalled from a user's browser.
- Editing or clearing the Markdown does not change visibility. A public empty note does not
  return content, and the administrator can still make it private. Publication changes and
  file operations serialize under the VM row lock; writes and visibility changes retain their
  ETag precondition. Whole-VM deletion clears visibility before name reuse.
- Use the same sanitized read-only Markdown renderer as the admin view. Public responses
  contain only Markdown, not filesystem paths or admin editing metadata. No Browser VM
  storage path, runtime, or catalog qualification changes.
