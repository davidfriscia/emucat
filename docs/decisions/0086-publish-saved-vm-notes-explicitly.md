# 0086 — Publish saved VM notes explicitly

**Status:** C1e implementation decision. Supersedes the private-only rule in
[0053](0053-vm-notes.md); the Markdown file, storage identity and edit preconditions are unchanged.

- Existing notes and each new saved revision are private. An administrator may explicitly
  publish a saved revision. The server records its exact ETag under the VM identity.
- Read through the public catalog only when both the VM and the saved revision are public.
  Return no note for a private VM, private revision or missing note; never cache successful
  or refused note requests. Already-read content cannot be recalled from a user's browser.
- A changed revision does not inherit publication, and clearing the note clears publication.
  Publication and file operations serialize under the VM row lock. The public reader also
  compares the stored ETag to the file it actually read, so an interrupted filesystem/SQL
  update does not publish different bytes.
- Use the same sanitized read-only Markdown renderer as the admin view. Public responses
  contain only Markdown, not filesystem paths or admin editing metadata. No Browser VM
  storage path, runtime, or catalog qualification changes.
