# B5f.3-R1 — VM Creator and DeskPro HDD parity

The VM Creator now presents **Hardware family → Configuration**. Search and unavailable
inspection still span the full paginated inventory. For DeskPro, configurations that differ
only by primary HDD constraint share one hardware choice. Each disk option selects its own
exact membership, construction digest and storage template, and reports its own qualification.
Existing customers' VMs, historical profile revisions, qualifications and persistence
identities are unchanged. ISO102 and the runtime consolidation remain outside R1.

The [assessment](assessment.md) explains why fixed per-geometry definitions are necessary
on B5c.2. The [before and after matrix](hdd-compatibility.md) covers seven hardware
topologies and all three historical geometries. The twelve missing definitions are in
[the PCjs fork's R1 branch](https://github.com/davidfriscia/pcjs/tree/b5f3-r1-deskpro-disks).
The ABI 2 and ABI 3 pins, the native Agent, SQL schema and installed tooling are unchanged.

All twelve new scopes passed on real PC DOS 3.30 and have exact L3 records in a single private
review package. The seven topologies have Type 1, Type 2 and Type 5 parity once the owner
publishes the six new revisions. Local, Server and Both passed for each capacity on the
representative configurations recorded in the test report.

See [regression results](test-report.md) and the [MARS runbook](deployment-runbook.md)
for private package checksums, setup, reconciliation, acceptance and recovery.
No live installation or publication of qualifications was performed by the implementation.

The [CGA Creator follow-up](creator-cga-fix.md) restores the 640 KiB identification
without changing the exact R1 hardware and HDD bindings.
