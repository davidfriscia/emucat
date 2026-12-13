# 0075 — Filesystem-backed private Software Library

**Status:** Accepted in the B5d owner brief. This decision replaces the ordinary Software
Library asset-storage and publication proposals in WS05–WS06. It does not supersede
[0068](0068-private-first-browser-execution.md), [0069](0069-explicit-browser-media-persistence.md),
[0071](0071-separate-technical-development-and-licensing.md), or the rollout safeguards in
[0074](0074-approved-operator-deployments.md).

Collection, Release, Distribution and Media Set each map to one directory. A Media Item maps
to one regular file in its Media Set; two files with identical bytes remain separate logical
items. An item has exactly one set. MariaDB owns logical IDs, descriptions, order, verified
SHA-256, availability and scan results; the mounted repository owns names, layout and bytes.
The database stores only paths relative to the configured root.

The API is the sole application writer. It serializes catalog mutations and scanning, admits
only safe, anchored paths, and publishes complete uploads without overwriting a destination.
Filesystem discovery publishes catalog entries privately. Publication is neither a guarantee of
availability nor permission to mount an image; the protected byte read still checks identity and
the exact launch geometry. Originals are never written by the Workbench.

Updating from the legacy model resets only the existing Software Library rows once. Binding-owned
ABI2 reference assets and independent persistent media are not library catalog rows and must
survive. The deployment checkpoint retains the former database and managed bytes. Back up the
new content tree separately from the application checkpoint. See the
[operating specification](../browser-emulation/b5d-b5e/filesystem-library.md).
