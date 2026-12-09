# B4-R1-B4.2 handoff to B5 (not authorization to execute)

**Stop before production reconciliation.** B4.2 integrates the ABI 3 application path and tests
it with the pinned Linux preview and synthetic assets. The original B3 package, populated
production inventory, private firmware/media, and qualified Windows build environment were
not available. Fixtures do not reconcile the real inventory or qualify it for production.

## Qualification evidence still required

- An independently qualified production artifact with its own exact source and manifest pin
  is required for the [optional production activation](implementation.md#optional-production-activation).
  Never put the preview in the deployment configuration.
- Run the applicable private firmware POST, guest boot, disk-write, and product qualification
  scenarios for each exact configuration and artifact. Include the existing ABI 2 private-guest
  regression where private population is available. The synthetic preview verifies the app
  path, not hardware behavior under a real guest or production qualification.
- Review each exact definition/runtime scope independently. Do not convert previous
  qualification from ABI 1 or ABI 2 or reinterpret historical candidate declarations as evidence.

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
