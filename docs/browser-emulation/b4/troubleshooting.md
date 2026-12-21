# Troubleshoot browser VM creation and launch

An ABI 3 attachment marked **Runtime unavailable** has no enabled verified ABI 3 artifact.
**Qualification pending** means that the exact definition and runtime have no approved matching
review. Do not substitute a legacy selector or change the production pin to a preview.
See the [ABI 3 integration and activation guide](../b4-r1/b42/implementation.md).

| Symptom                                 | Check and response                                                                                                                                                                                                                            |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| No Creator or Workbench                 | Confirm sign-in and browser feature availability. An administrator who does not own an existing browser VM cannot launch it or read its assets.                                                                                               |
| Configuration cannot be selected        | Check its qualification, whether its revision is published and the exact runtime mapping. Use a published supported tuple rather than changing the inventory label.                                                                           |
| Firmware missing, retired or mismatched | Inspect its library record and original/decoded digests. Restore the matching private original using the verified package procedure, or restore a deliberately retired record only if intended. Do not replace it with a similarly named ROM. |
| Runtime unavailable or bridge mismatch  | Verify the deployed application's pin, manifest digest, bridge and adapter versions, and the isolated origin's CSP. Do not change the frame URL or permit a weaker CSP.                                                                       |
| Desired hard disk is absent             | The IBM PC 5150 has no controller in the supported tuple. On XT/AT, check the exact controller/type and CHS binding and whether the template is retired. Equal byte length does not make a substitute compatible.                             |
| XT displays `1701` and waits            | If no hard disk is attached, this is the expected Xebec POST behavior. Put a compatible boot floppy in A and press F1. With a disk attached, investigate its controller and geometry.                                                         |
| Blank disk does not boot                | Boot compatible installation media from A. Use guest tools to partition and format an attached blank disk; a template is not a preinstalled image.                                                                                            |
| Swap or Stop is refused as busy         | Let the guest finish its I/O, then retry. No forced capture or media replacement is attempted while controller state is uncertain.                                                                                                            |
| Files disappear after reload            | Guest sectors and RAM are volatile by design. Only explicitly saved gallery screenshots survive the Workbench session.                                                                                                                        |

Record the VM identity, exact tuple, chosen disk geometry, runtime digest, error code and
guest-visible symptom when diagnosing an issue. Keep private media and credentials out of reports.

If **Insert** is unavailable, inspect the target bay and the media item's format, size
and availability in **Media Browser**. B4 accepts supported, verified read-only RAW
floppies for that bay, not a compressed image, another disk format, or an equal-size
unverified substitute. `browser_media_unavailable` points to a missing or failed
integrity check; `browser_configuration_unavailable` lists the failed hardware gates.

If initialization, display or POST fails with a verified pin, inspect **Machine Control**
and the network/frame diagnostics. Compare the declared bridge version, resolved tuple,
ROM roles, isolated runtime response and framebuffer status against the
[compatibility matrix](compatibility-matrix.md). A correctly mounted floppy does not
guarantee a particular guest can boot. When the failure is repeatable on an exact
qualified tuple with verified assets, record the diagnostic details for an agent;
do not change the ROM mapping, allow an untrusted iframe or disable integrity checks.

## ABI 3-specific failures

| Symptom                                              | Check and response                                                                                                                                                                                                                                                                                      |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Missing construction, or ambiguous crosswalk         | Check the exact membership and review report in the [construction import guide](../b4-r1/b42/implementation.md#reproduce-and-review-an-import). Re-export the same-root census and review source, firmware and storage evidence. Leave incomplete or conflicting matches unattached.                    |
| Capability or resource budget refusal                | Compare the verified runtime profile and effective definition with [coverage data](../b4-r1/b42/coverage.json). Check the exact selected geometry, combined firmware/media and capture budget. Do not override the profile or substitute a similar tuple.                                               |
| Handshake, initialization or terminal protocol fault | Record the application build, origin, archive/profile/definition digests and refusal code. Check the exact runtime URL, frame policy and private asset verification before a new session. Do not reuse a retired frame or downgrade the binding.                                                        |
| Capture busy or uncertain                            | A refusal does not confirm new writes were retained. Let the guest finish I/O, then retry Stop. If the frame is retired, only the previously verified volatile media (if any) is reusable.                                                                                                              |
| Update or runtime readiness failure                  | Stop activation. Verify the app and runtime digest URLs separately, the migration state and matched backup. Use the [managed recovery instructions](../b4-r1/b42/reconciliation-handoff.md#4-separate-owner-authorization-for-mars); do not switch to the preview or repair applied migrations by hand. |

### NVRAM in a Workbench with device-level support

For an [admitted binding](../b5g/b5g5b1-r1b-validation.md), Storage Manager shows one NVRAM
resource. Select a verified Local, Server, or Initial source before Start. A session can start
from an explicitly selected legacy copy without updating it. Stop and save the new capture to
Local, Server, or Both when you want it to survive a reload. Reset NVRAM applies to this
resource only; save the reset explicitly if it should survive a reload.

If Stop reports that NVRAM was not captured, the existing NVRAM copies are unchanged.
Save any safely captured disk changes separately. To recover the NVRAM configuration,
review the saved copies or boot from Initial and use the guest's Setup utility; a failed
capture does not automatically replace a stored copy with Initial. Reconnect the compatible
disk or explicitly restore the matching hardware revision if the current hardware is ineligible.
