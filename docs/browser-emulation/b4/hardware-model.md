# Browser hardware model

The [ABI 3 construction foundation](../b4-r1/b42/implementation.md) adds an optional immutable
definition to an existing revision and tuple. It is not a second hardware catalog and does not
replace configuration identity or launch qualification.

The tuple identifies a catalog configuration; a construction definition describes its exact
component graph, source closure and mapped firmware uses. A verified runtime capability
profile describes what that artifact can construct, not what is qualified. The resolver can
offer an ABI 3 configuration only when the audited attachment, exact runtime review, assets and
storage topology all agree. A new ABI 3 VM pins both its catalog membership and definition digest.

The Hardware Library is a catalog of observed PCjs hardware, not a menu of interchangeable
parts. An IBM AT configuration does not become an XT configuration by changing the ROM or
disk size. [ADR 0072](../../decisions/0072-browser-hardware-launch-eligibility.md) separates
historical qualification from current technical availability.

| Entity                            | Meaning                                                                                                                                                                           |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Family                            | Manufacturer/model grouping for browsing, such as `ibm/5160`.                                                                                                                     |
| Profile                           | Stable normalized identity for a group of related observed configurations.                                                                                                        |
| Revision                          | Named membership list and default tuple for a profile. Drafts can change; published revisions are immutable and can be retired.                                                   |
| Tuple                             | An exact observed hardware combination, including CPU, memory, video and the source associations. It is not a free-form list of component choices.                                |
| Firmware record and asset         | The record describes the source, role and integrity metadata. The asset is the private original on disk. A record can exist without a usable original.                            |
| Firmware binding                  | A tuple-to-record association. The adapter maps each known source role to a specific ROM address or device; an association alone does not permit arbitrary ROM mapping.           |
| Storage controller and type table | A controller interprets its own numbered drive types. IBM XT and IBM AT type numbers are not interchangeable, and COMPAQ uses its own table even for AT-style I/O.                |
| Hard disk template                | A controller/type plus exact cylinders, heads, sectors and bytes per sector. Two equal-size disks may have incompatible geometry. The template contains no guest content.         |
| VM binding                        | The selected profile, published revision, exact tuple and optional disk template. VM name and owner identify a private catalog entry; descriptive metadata can change separately. |

CPU, RAM layout, video, ROMs, keyboard and floppy drive hardware are fixed by the exact tuple and
its runtime mapping. The owner selects a tuple and, for a supported controller, decides whether
to attach its compatible blank drive. Floppy contents are selected separately in Workbench.
Display state, guest RAM and written sectors belong to the current Workbench session only.

The B3 snapshot recorded 12 machine families plus diagnostics, 81 profiles, 130 tuples,
104 local firmware originals and one missing source, 72 controller/type templates representing
54 exact geometries, 357 firmware links and 96 resolved disk links. These are historical counts,
not limits on future imports. See [compatibility](compatibility-matrix.md) for exact executable
configurations.

## From inventory to a VM binding

The profile `profile-211262136c2282682169` groups observed configurations under `ibm/5160`.
The B4 baseline's revision 2 publishes `config-82fd7b5061557fcf79ef`, with the
Xebec controller and its corresponding option ROM. The controller defines type 3 as
306 cylinders, 4 heads and 17 sectors per track; the sector size is 512 bytes. Choosing
that template persists its identity in the VM; it does not copy the catalog's historic
demo disk. Choosing an empty slot does not remove the Xebec adapter or its firmware.
Publishing revision 3 later does not change a VM bound to revision 2.

The [conceptual entity diagram](runtime-configuration.md) shows ownership independently
of storage. In MariaDB the family is an attribute of `browser_hardware_profiles`, not a
separate table; `browser_hardware_revision_tuples` joins revisions to tuples.
`browser_hardware_tuple_firmware` and `browser_hardware_tuple_disks` are ordered associations.
`browser_firmware_assets` stores provenance and digests, not ROM bytes;
originals are stored separately under the private firmware root.
`browser_vm_hardware` pins a published membership at creation, and the VM continues to
reference the same membership even if it is retired. Qualification review history is
separate from revisions and from firmware file availability.

## Glossary

- **CHS:** cylinders, heads and sectors per track; include bytes per sector for an exact
  logical layout. A raw image's byte count is not a geometry identifier.
- **Controller type:** the numbered drive entry in that controller's table, not a global ID.
- **Original / decoded:** the verified source representation and the bytes obtained from
  decoding it. Both have recorded lengths and SHA-256 digests.
- **Representability:** the pinned bridge can instantiate the exact hardware without
  substitution, independently of whether required files are present.
- **Technical availability:** the current tuple, qualification, runtime and dependency
  checks permit the operation. **Qualification** is the recorded level of evidence.
- **Cold boot:** a new frame initializes from configured ROM and media; no CPU or RAM
  snapshot is restored.
