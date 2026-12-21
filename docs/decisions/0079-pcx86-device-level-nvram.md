# 0079 — Persist PCx86 battery-backed device memory

**Status:** Accepted for B5g.5b.1-R1b. This decision does not qualify hardware or approve a deployment.

## Context

The existing `pcx86-at-cmos-v1` codec retains two demonstrated BIOS settings, not the
contents of the emulated battery-backed memory. Another setup field or BIOS revision
should not require a new semantic codec. The [R1a assessment](../browser-emulation/b5g/b5g5b1-r1a-device-nvram-assessment.md)
identifies an AT-class device layout, the synchronous pre-CPU restore boundary and a
topology hazard: a disk can be detached without changing the construction digest.

## Decision

- Persist `pcx86-at-cmos-ram-v1`: exactly 47 bytes at `0x10..0x31` and `0x33..0x3f`, in
  address order. Keep all those bytes, including unnamed/vendor bytes and the stored
  BIOS checksum. Normalize unwritten native entries to the guest-visible `0xff`
  and refuse malformed data. Clock, alarms, status/control, diagnostic, shutdown,
  century, address/NMI, interrupt/timing and other machine state remain native.
- Restore only after power-on and hardware verification with the CPU suspended,
  before the first BIOS instruction. Apply only after all checks pass. Capture at
  the stable paused boundary. Do not repair BIOS checksums or rewrite topology bytes.
  Record integrity, compatibility and BIOS checksum validation are separate. A
  refused NVRAM capture must not erase saved NVRAM or strand dirty disk exports.
- Qualify exact generated construction v2 bindings against an exact runtime, not
  BIOS families or chipset names. Match model, layout, definition, normalized BIOS
  and effective topology. Admit only an authorized primary HDD with exact geometry,
  or genuine no-HDC/no-HDD hardware. Detach must not erase or overwrite a record;
  Server writes must recheck the effective attachment and definition under the VM lock.
- Keep ABI 3 and negotiate the capability explicitly. Preserve ABI 2 and unnegotiated
  ABI 3 behavior, including the semantic codec for construction v1 and legacy v2.
  Separate verified raw and semantic records by format and definition. Reuse schema
  0041 and existing OPFS and Server durability mechanisms where the bounds permit.
- Expose one NVRAM resource. Use raw for qualified bindings and fall back to semantic
  on other supported bindings. Adoption applies a selected legacy seed to newly
  initialized hardware and saves a later raw capture only by explicit action. Do
  not convert or delete legacy records. A saved raw Reset suppresses implicit legacy
  adoption for that copy. Users choose between divergent sources, not between
  permanent codec modes.

## Consequences

[ADR 0069](0069-explicit-browser-media-persistence.md) still governs stopped-only saves
and independent destinations. [ADR 0077](0077-generated-browser-hardware-revisions.md)
still governs hardware and disk isolation. Restoring a previous definition does not
restore past disk contents. Native Agent, archive and backup-based disk history rules
are unchanged. There are no device or machine snapshots and no RTC persistence.

[ADR 0070](0070-browser-runtime-release-delivery.md) still requires a new immutable
paired runtime/app release and exact-archive replay. A firmware or device boot alone
is not raw NVRAM qualification. The owner-approved R1b scope supersedes the R1a
proposal's persistent mode chooser and requires concrete COMPAQ expansion trials.
