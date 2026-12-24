# 86Box emulator package format, version 1

This is the native C1b format ([ADR 0080](../../decisions/0080-native-86box-emulator-packages.md)). It is not a VM archive, a Browser Machine asset, an installer, or a claim of runtime compatibility. The supported ingress is an owner-reviewed local directory, not manually prepared ZIP import.

## Members and manifest

The ZIP contains exactly `emulator-package.json` and one `payload/` member per file declared by the manifest. Paths in the manifest are relative to `payload/`; e.g. `86Box.exe` maps to `payload/86Box.exe`, and `roms/machines/example.bin` maps to the corresponding ROM member. Required: nonempty `86Box.exe` (Windows AMD64 PE32+ executable, not a DLL) and a nonempty `roms/` tree. Adjacent DLLs and named documentation/notices are included; other root content is excluded and reported. The command can exclude an explicit allowed file by exact path; exclusions cannot produce an invalid package. ROMs and resources keep their original bytes and spelling. VM cfg/state, writable media, screenshot directories and logs are not package files. Symlinks/reparse points in scanned source paths are refused. No explicit directory ZIP entries, including empty directories.

Canonical v1 is UTF-8 compact JSON with no trailing newline, BOM, extra whitespace or fields. Top-level field order is `formatVersion`, `emulator`, `architecture`, `emulatorVersion`, `executablePath`, `romsPath`, `files`. Fixed values are `1`, `"86box"`, `"x64"`, `"86Box.exe"` and `"roms"` respectively where applicable. `emulatorVersion` is the Windows fixed product version's major/minor/build (not the fourth numeric build revision), or a declared version only when the executable has no version resource. Linux offline tools require that declared value because they do not call the Windows version API. File objects are in order `path`, `sizeBytes`, `sha256` and sorted strictly by ASCII path. Published catalog metadata records the variant separately. The [shared fixture](../../../packages/contracts/fixtures/emulator-package-v1.json) fixes the exact preimage and digest in both TypeScript and Rust.

| Limit                                   |                                   Value |
| --------------------------------------- | --------------------------------------: |
| ZIP transport length                    |                                   1 GiB |
| Expanded payload                        |                                   2 GiB |
| Files in payload                        |                                  10,000 |
| Manifest length / ZIP central directory |                           4 MiB / 8 MiB |
| Manifest path                           |   200 ASCII bytes, excluding `payload/` |
| Source census                           | 20,000 inspected file/directory entries |

Use `/` separators. The allowed pathname characters are ASCII letters, digits, space, and `-._()+[],!&@=%$`. No traversal, empty component, drive/stream names, Windows device names, trailing dot/space, links, special members, case collisions or differently cased ancestors. ZIP uses Stored or Deflate, no encryption or data descriptors; v1 uses ordinary local size fields within the above limits. Refuse ambiguous, noncanonical or incomplete ZIPs, overlapping or mismatched member headers, unlisted data and payload hash/size/CRC discrepancies. The current writer uses deterministic timestamps and deflate settings. A matching manifest does not authorize replacing an existing ZIP with a different ZIP byte stream.

## Identity and transfer

`packageId = SHA-256(canonical UTF-8 manifest)`. `archiveSha256` hashes the complete ZIP as bytes; `archiveSizeBytes` is its exact transport length. `expandedSizeBytes` and `fileCount` are measured from the verified manifest. The same manifest deduplicates to the first ready row even when another ZIP has the same logical contents. A different byte in the emulator or any asset changes its file digest and package ID. A deleted ID is retained as a tombstone; reintroduction with different transport bytes is refused. No automatic orphan adoption.

All keys are derived: `emulator-packages/.staging/<operation-id>.part` and `emulator-packages/86box/<package-id>.zip`. Direct SFTP and the [authorized chunked HTTPS relay](../../decisions/0081-emulator-package-transport-parity.md) verify staged and final bytes at those exact keys. A leftover staging hard link is unlinked, never truncated in place. Catalog routes do not accept ZIPs or whole manifests. Only the Agent's operation-scoped relay can receive archive bytes; the paired Agent validates the format locally and reports bounded metadata and receipts.
