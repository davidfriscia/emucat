# D12 — Implementation traceability and acceptance scope

The supplied ZIP SHA-256 is `ed4b751064b295739465107ca87d73bf8f180265b6fb8c8d38136b4b93173047`; all listed member hashes matched. The consolidated spec, F-A/C-A prototype, API traceability, implementation handover and owner checklist were used as references. Production data and state come from the contracts and authenticated API, never the demo fixtures.

| Checklist    | Implementation                                                                                                                                               | Evidence scope                                                                                       |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------- |
| A01          | Fast path for a system preset and distinct existing Creator. Exact legacy membership still requires matching reviewed topology and firmware.                 | Historical launch policy and Creator tests; see integrated guest results separately.                 |
| A02–A03, A05 | Direct category navigation, explicit firmware route and option selection, effective summary and SB2/parallel conflict details.                               | Focused frontend tests and API graph admission; native execution is a separate check.                |
| A04, A10–A13 | Firmware Library list/inspector, upload preview and expected checksums, metadata CAS, inbox staging, exact route association.                                | Focused tests plus disposable API/MariaDB coverage. No public raw firmware endpoint.                 |
| A06          | Save and append private preset revisions; view exact historical snapshot and create from it.                                                                 | CAS, exact revision and no mutation of old reference tests.                                          |
| A07–A09      | Existing machine hardware visibly fixed.                                                                                                                     | **B5g.4 excluded:** no editing, rebind, disk rekey, history or Restore Previous Hardware.            |
| A14–A15      | Authenticated generated preview has separate runtime capability and session-bound authorization. Admitted v2 machines can launch as Experimental / Untested. | Exact ABI 3 v2, negative authorization and lifecycle checks; no automatic Validated promotion.       |
| A16          | No demo localStorage or synthetic reset in production.                                                                                                       | Prototype-only scenario not applicable.                                                              |
| A17–A19      | General frontend themes, responsive F-A/C-A, focus states and direct navigation. Workbench design remains unchanged.                                         | Focused component tests and reported Chromium viewport/theme evidence; not an owner design sign-off. |
| A20          | App contracts, runtime pin and human qualification remain distinct.                                                                                          | Checked against the final design package and scoped reports.                                         |

This was not a pass of the entire prototype checklist for B5g.3. The subsequent
B5g.4 [reconfiguration report](b5g4b-reconfiguration-report.md) and
[integrated checklist](b5g4-validation.md) cover the real A07–A09 path. No
simulated lease, verification switch, disk-reset shortcut or historical disk
content restore is part of the application. Live owner acceptance remains on MARS.
