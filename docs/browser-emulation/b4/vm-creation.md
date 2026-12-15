# Create a private browser VM

The Creator shows available configurations by default. Select **Show unavailable configurations**
to inspect their hardware and the reason creation is blocked. An ABI 3 construction attachment
alone does not enable VM creation. Where an [ABI 3 runtime is configured](../b4-r1/b42/implementation.md)
and the exact scope is qualified, the Creator offers that choice alongside eligible legacy choices.

Sign in as the account that will own the VM. In **Catalog**, select **Create browser VM**.
Enter a unique VM name and optional display name or description. Select a hardware family
by name, then choose a configuration and compatible storage, if
offered. Search is optional and filters all results, not just one page. Configuration
labels distinguish the revision, qualification and Legacy/ABI 3 variants. Inspect the
fixed hardware and any availability reason before creating. The revision and hardware binding
cannot be edited afterward; changing the hardware means creating another VM.

For a DeskPro with disk alternatives, the Creator shows one hardware choice for equivalent
constructions. Each storage choice identifies an exact underlying construction and exposes its
own qualification and availability. Leave empty still creates a diskless VM where supported;
the selected disk's qualification does not qualify the empty slot.

For an approved ABI 3 configuration, choose its explicit ABI 3 entry rather than the legacy
choice. For example, the synthetic preview exercised an XT EGA with one display and a 5150
with a CGA/MDA display selector. Those [examples](../b4-r1/b42/acceptance-matrix.md#representative-application-evidence)
demonstrate the interface, not production availability. The walkthroughs below describe
the historical B4 (ABI 2) guest workflow.

| Machine        | Select                                                 | Storage and first boot                                                                                                                                         |
| -------------- | ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| IBM PC 5150    | Select the 8088, 256 KiB CGA tuple with Rev 1 BIOS.    | No hard disk controller. Insert a bootable 360 KiB floppy into A and select **Start**.                                                                         |
| IBM PC XT 5160 | Select the 8088, 640 KiB CGA tuple with Xebec adapter. | Choose XT type 3 for a blank hard disk, or leave the slot empty. With no disk attached, POST reports `1701`; press F1 to continue to the bootable floppy in A. |
| IBM PC AT 5170 | Select the 8 MHz 286, 1 MiB CGA Rev 3 tuple.           | Choose AT type 2 for a blank disk or leave it empty. The drives accept supported 360 or 1,200 KiB floppies.                                                    |

On the new detail page, choose **Open Workbench**. Use **Media Bay → Browse Media**, select an
eligible image from a collection or **Image List**, choose **Drive A**, and **Insert**.
Library floppies remain read-only. If installing DOS on a blank disk, boot suitable
installation media, partition and format the disk in the guest, and eject the boot floppy
before cold booting the installed system. See the
[AT DOS procedure](../b2-mars-deployment-and-acceptance-runbook.md#4-guest-installation-and-acceptance);
do not assume every DOS version or installer can prepare a blank disk.

### 5150: floppy-only

1. Name the VM, choose the `ibm/5150` tuple above and confirm the Experimental label.
   The Creator has no fixed disk selector for this tuple. Select **Create private VM**.
2. In Workbench insert the existing PC-DOS 3.30 360 KiB install floppy in A and start.
   Focus **Guest display** and accept the date and time prompts. Run `VER`;
   `MODE CO40` and `MODE CO80` exercise the two text widths.
3. Check **Media Bay**: only the floppy bays can hold media; no fixed disk is installed.
   Save a screenshot if desired, then stop and close. The floppy original is unchanged.

### 5160: blank XT type 3

1. Choose the `ibm/5160` tuple above and select XT type 3
   (`306 × 4 × 17 × 512`, 10,653,696 bytes). Create the private VM, open Workbench,
   insert PC-DOS 3.30 in A, then start.
2. Run `FDISK`, choose the DOS partition entry, explicitly type `1` at **Create DOS
   Partition**, and accept creation and activation of the primary partition. Let the
   guest restart with A still mounted.
3. Run `FORMAT C: /S` and accept the confirmation. Once DOS has transferred the system,
   create a small marker file on C. Eject A, Stop, Start and verify the marker on C.
   Use **Capture Screenshot → Save to Gallery** to keep an image of the result.

### 5170: blank AT type 2

1. Choose the `ibm/5170` Rev 3 tuple above and select AT type 2
   (`615 × 4 × 17 × 512`, 21,411,840 bytes). Create this new VM; do not edit the B2
   reference. Start with PC-DOS 3.30 in A.
2. Use `FDISK` to create and activate the primary DOS partition, reboot from A, then
   run `FORMAT C: /S`. After system transfer, copy a file to C and eject A.
3. Stop and start without A; use `VER` and `DIR C:\` to confirm the installed guest and
   file. Close and reopen to verify that the same catalog configuration is retained
   but the disk is blank again.

### What persists

**Stop → Start** cold-boots with stable session-local disk bytes when capture succeeds.
Closing or reloading the Workbench discards those bytes and starts from the configured blank
template next time. **Capture Screenshot → Save to Gallery** is explicit and does survive
closing Workbench. The VM detail page lets the owner edit descriptive metadata or delete the
created VM and its gallery. The existing B2 reference is not a Creator-created VM.
