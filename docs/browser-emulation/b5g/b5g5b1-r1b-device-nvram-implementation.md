# B5g.5b.1-R1b — Device-level NVRAM

**Status: release candidate; owner deployment is separate.** [ADR 0079](../../decisions/0079-pcx86-device-level-nvram.md)
records the approved decision. See the [validation record](b5g5b1-r1b-validation.md) for what has
actually been observed and the [rollout gates](b5g5b1-r1b-rollout.md) before considering deployment.
The [R1a assessment](b5g5b1-r1a-device-nvram-assessment.md) describes the previous runtime in detail.

## Device and lifecycle

The layout is `pcx86-at-cmos-ram-v1`: addresses `0x10..0x31` and `0x33..0x3f`, in address order.
The 47-byte record includes the original firmware checksum bytes, reserved and unnamed bytes.
An unwritten entry reads back as `0xff`. The record cannot set RTC/calendar/alarm state, control
or status, diagnostic or shutdown bytes, century, address/NMI, IRQ/timing, CPU, RAM, controllers
or disks. No machinery for serializing a device or machine snapshot is involved.

Construction and native power-on precede restore. The synchronous hook checks powered components,
effective topology and the selected record with the CPU suspended. The CPU may start only after
the hook returns successfully. Capture takes place at the stable paused export boundary. Raw
capture does not update the BIOS sum. A refusal must be visible and must not change saved NVRAM;
when the media export boundary is safe, disk exports remain available to the Workbench.

Guest warm reset can preserve the native array while the BIOS changes bytes. Machine Reset does
not reapply the persisted seed: PCjs can reseed hardware defaults and recompute its checksum.
Stop/Start can replay the captured working copy in a fresh frame, but browser reload requires
an explicit save. Workbench Reset changes the stopped NVRAM working copy to Initial; it is not
a machine reset and does not change disks.

## Record, negotiation and storage

The raw record has `codec`, `deviceModel`, `definitionVersion`, `definitionDigest`, `biosSha256`,
`byteLength`, `payloadHex` and `sha256`. Hash the compact UTF-8 JSON array of those fields in
that order, excluding `sha256` itself. `definitionVersion` is `2`, `byteLength` is `47` and
`payloadHex` is 94 lowercase hexadecimal digits. Record SHA-256 integrity does not prove that
the raw bytes are compatible with the powered device or that the BIOS checksum is valid.
The longest serialized target is 293 bytes, the record 449 bytes, and the receipt 862 bytes.
An OPFS first-save manifest measured 899 bytes in Chromium; a fully populated replacement
manifest is 933 bytes. The raw scope uses the existing codec SQL key under schema 0041.

ABI 3 remains paired to construction versions 1 and 2. A verified manifest may advertise
`generatedRawNvram` with the raw codec and a bounded list of exact definition/device/BIOS
bindings. The client must explicitly negotiate `nvramMode` to use the raw initialize/export
shapes. Initial supplies no seed. A single compatible raw or semantic record can seed a raw
session. The per-machine initialize response must acknowledge the raw codec. With raw
negotiated, an NVRAM-only capture refusal carries `nvramError` alongside safe media exports,
not a null record. Legacy peers do not receive the new fields.

The new app can use the previous verified archive with legacy message shapes. The older
app's closed manifest schema is not an authorization to replace its runtime in place with
the new archive. Roll back to the retained app/runtime pair; older app binaries continue
using the legacy Server route and Local ledger. Re-upgrade reads the untouched raw copies.

The application must match the verified runtime tuple and the effective launch, including a
single authorized primary HDD with exact geometry or a genuine no-HDC/no-HDD definition.
A declared controller without its disk is not a raw target. Topology guards compare the
captured bytes with the powered hardware where validated; they must not rewrite them.
At Server save, the active definition and attachment must still match under the VM lock.
Restoring previous hardware can select a compatible record in that scope; it cannot rewind
the current disk master.

The record identities are separate internally so old clients retain their data. The user
sees one logical NVRAM resource. Explicit adoption runs the guest with the selected semantic
seed first, captures the device and saves only when requested. A raw Reset does not revive a
retained semantic copy for the same destination. Divergence requires a selection, each save
destination commits independently, and retries must reconcile the destination's actual revision.
No autosave, legacy deletion, or synthesized offline conversion is permitted.

The raw Server route ends in `/nvram/:id/raw`; the original route remains semantic. Raw
Local data uses a separate bounded 64-entry ledger so an older browser app can still read
the unchanged 256-entry legacy ledger after rollback. Re-upgrade does not migrate either ledger.

The initial policy refuses an invalid guest BIOS checksum. This is not a corrupt
EmuCat record finding or an automatic repair: a physical battery could keep the same
invalid bytes. No raw image becomes durable from the refused capture. Independent floppy
and HDD exports remain available when their capture is safe.
