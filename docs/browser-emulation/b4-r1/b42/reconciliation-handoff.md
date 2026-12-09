# B4-R1-B4.2 handoff to B5 (not authorization to execute)

**Stop before production reconciliation.** This milestone does not integrate ABI 3 into the
application launch path. Do not deploy this partial delivery, enable additional configurations,
or use the preview pin in a normal deployment. The original B3 package, populated production
inventory, private firmware/media, and qualified Windows build environment were not available
for this verification. Fixtures do not reconcile the real inventory.

## Finish B4.2 before operational acceptance

1. Feed the exact revision attachment and independently authenticated profile into
   `apps/api/src/browser-workbench/hardware-resolution.ts`. Keep unsupported, unresolved, invalid,
   missing-asset, retired, and qualification states distinct from operational eligibility. Preserve
   the ABI 1 and ABI 2 resolver paths and allow verified artifact coexistence without downgrades.
2. Use the explicit ABI 3 member in `packages/contracts/src/browser-workbench.ts`, bind it atomically
   in the existing Creator transaction, and issue exact launch descriptors and owner-only,
   same-origin, no-store private asset responses from `routes/browser-workbench.ts`. Verify original
   and decoded firmware identity, precise ROM mapping, exact media geometry, and aggregate budgets.
3. Connect the separate ABI 3 transport in `apps/web/src/workbench/pcx86-abi3-transport.ts` to an
   application adapter and dynamic topology in the existing Creator and Workbench. The transport
   serializes commands and retires unexpected frames. Use the shared initialization validator
   to reject mismatched topology, distinguish CPU stop from
   terminal capture, and retain only completely verified volatile media. Preserve the approved
   Workbench and screenshot-gallery path.
4. Run a new authenticated application E2E from Creator to Workbench against the verified preview,
   including private assets, a non-B4 configuration, dual displays, allowed media operations and
   rollback/error paths. Repeat the legacy ABI 1 and ABI 2 application scenarios. Run the applicable
   qualification gates separately; synthetic evidence is never ROM, guest-media, or production
   qualification.

## Once separately authorized for B5

1. Preserve matched database and browser-media backups and record the running application, runtime
   pin and migration state. Follow the [private B3 import and backup procedure](../../b3-pcjs-library-import.md).
2. Export and review the actual revision membership, source provenance, firmware-use associations,
   controller tables and exact CHS geometry. Cover all actual candidates for each root. Do not
   substitute the 109 historical XML roots for the 130 B3 tuples. Run the [B4.2 offline review](implementation.md)
   and retain both the accepted digest and unresolved cases. Re-review conflicts or omissions;
   do not issue manual SQL or guess identifiers.
3. Rehearse the reviewed import on a private restored copy. Verify the existing VM and asset
   counts, qualification records, immutable attachments, exact retry, and rollback procedures.
   Only then use the managed command in the separately approved target environment.
4. Use a separately qualified production runtime artifact and the published rollout and recovery
   procedures. Do not infer eligibility from a construction attachment, the preview or the
   static capability profile. Qualification changes require independent evidence and approval.
