# C1c-R1 — Validation report

Baseline: clean `develop` and live `origin/develop` both at `205db326d71ce7a151a6299c69281e2b163cdcec`.
All runs described here are local Windows tests with disposable fixtures. MARS, MOON, the operational
NAS and VPS were not accessed. Direct SFTP from MARS on the owner's LAN is still pending.

## Connection timing

| Setup                                       | Measured interval               | Elapsed   |
| ------------------------------------------- | ------------------------------- | --------- |
| C1c Release; loopback TCP accepts, no reply | First TCP accept to CLI failure | 63,037 ms |
| C1c-R1; default 5 s; loopback without reply | TCP accept to first relay HTTP  | 4,984 ms  |
| C1c-R1; 2 s; banner then stalled handshake  | TCP accept to first relay HTTP  | 2,008 ms  |
| C1c-R1; OpenSSH upload, 2 s setup budget    | Start to successful upload      | 2,894 ms  |

The original unpaired `repository-check` run could not relay; it measured failure of the old
direct path, not an actual relay request. It accepted three sockets, approximately at 0.07, 21.09,
and 43.10 seconds after invocation. The owner's independent logs showed the actual 63-second
fallback. The new loopback integration drives the shared Agent provider through to the first
relay HTTP request, including the client-side delay after the fallback decision. TCP accept is
sampled after the network deadline starts, so an accept-to-relay sample can be below the configured
budget. Both stalled sockets were closed after expiry. The OpenSSH test intentionally delays
progress after writing starts and verifies the uploaded bytes.

## Acceptance criteria

| AC  | Result                      | Observed evidence                                                                                                                                                                                                           |
| --- | --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 01  | Pass                        | A legacy TOML without the new table parses and uses the five-second timeout.                                                                                                                                                |
| 02  | Pass                        | Silent TCP listener receives one direct connection; the Agent starts relay after the measured default budget.                                                                                                               |
| 03  | Pass                        | The two-second configuration reduces the observed wait; out-of-range values are rejected.                                                                                                                                   |
| 04  | Partial                     | Real OpenSSH health and transfer succeeded. The direct application run is recorded separately when completed.                                                                                                               |
| 05  | Pass                        | Verified real OpenSSH upload took longer than its two-second setup budget.                                                                                                                                                  |
| 06  | Pass                        | OpenSSH refused incorrect host/user keys and read-only access. Relay routing tests did not fall back on key, authentication, permission, integrity or conflict errors.                                                      |
| 07  | Pass                        | The loopback relay integration made no TCP connection to the direct listener in explicit relay mode.                                                                                                                        |
| 08  | Pass                        | The real CLI accepted `--transport relay`, reached the unpaired relay error instead of the direct settings error, and did not alter the TOML.                                                                               |
| 09  | Pass                        | CLI/TOML/repository precedence exercised with the real executable and repository provider.                                                                                                                                  |
| 10  | Pass                        | Explicit relay did not bypass the disabled relay; authorization rejection exercised in relay client and API regression suites.                                                                                              |
| 11  | Partial                     | Archive upload, download, verification and snapshot object deletion passed on OpenSSH; native application regressions passed.                                                                                               |
| 12  | Partial                     | Package staging/publication and API package operation regressions passed; no new claim about managed download until an application-level run completes.                                                                     |
| 13  | Open                        | Headed browser fixture reached the VM page. In the repeated run, Windows kept Copilot in foreground instead of Edge before Start. That attempt is not evidence of foreground activation from a browser.                     |
| 14  | Partial                     | External 86Box activated the new VM PID in the real Windows test. Managed execution is checked separately.                                                                                                                  |
| 15  | Partial                     | Real graphical QEMU foreground matched both launches. An isolated VirtualBox 7.1.10 GUI start timed out before acceptance, opening an error dialog rather than a guest window. The fixture VM was unregistered and removed. |
| 16  | Pass (external 86Box, QEMU) | For each pair, the foreground PID moved from the first running guest to the second guest's PID.                                                                                                                             |
| 17  | Partial                     | The disabled setting parses. Foreground is guarded at the two launch call sites; a browser-driven disabled-mode run is still open.                                                                                          |
| 18  | Partial                     | Real headless QEMU lifecycle and automated startup failure checks passed. The isolated VirtualBox refusal did not trigger a foreground attempt.                                                                             |
| 19  | Partial                     | Real QEMU reattachment, forced stop and screendump passed. External 86Box graceful stop initially reported `graceful_stop_unavailable`; the isolated repeat passed with exit code 0.                                        |
| 20  | Partial                     | API Browser Construction/Catalog/Persistence regressions passed. No changes were made to the Browser Machines runtime.                                                                                                      |
| 21  | Open                        | Candidate-specific publication evidence is required; passing source-level checks are not a substitute.                                                                                                                      |

Observed foreground PIDs were `20248 → 31360` for external 86Box and `19508 → 19396` for QEMU.
These were real windows launched through the Agent's `ExecutionManager`, not through a browser.
Windows can independently foreground a newly created window; those observations alone do not prove
Windows granted the Agent a focus transfer from the browser or that a taskbar flash was visible.

## Qualification commands

- `corepack pnpm check`: passed shared contracts, API, web and deployer type checks and Windows Rust
  target checks on the working candidate.
- `cargo test --manifest-path agent/Cargo.toml --locked --test cli --test config --test relay --test sftp -- --include-ignored --test-threads=1 --nocapture`:
  10 CLI, 37 configuration, 10 relay and 23 real OpenSSH tests passed in the final measured run.
- `cargo test --manifest-path agent/Cargo.toml --locked --test real_emulators -- --ignored --nocapture --test-threads=1`:
  three real QEMU cases passed; the first real external 86Box graceful-stop case failed as described above.
- `cargo test --manifest-path agent/Cargo.toml --locked --test real_emulators foreground_observation_with_two_real_emulator_windows -- --ignored --nocapture --test-threads=1`:
  observed the real Windows foreground PIDs above.
- `cargo test --manifest-path agent/Cargo.toml --locked --test real_emulators foreground_observation_with_real_virtualbox -- --ignored --nocapture`:
  ran only an isolated disposable machine; VBoxManage timed out and no GUI guest was qualified.
- `corepack pnpm --filter @emucat/contracts test`: 493 tests passed.
- `corepack pnpm --filter @emucat/web test --maxWorkers 1`: 783 tests passed.
- `corepack pnpm --filter @emucat/api test emulator-packages.test.ts relay.test.ts migrations.test.ts browser-construction-import.test.ts browser-catalog.test.ts browser-persistence.test.ts registration.test.ts execution.test.ts remote-sessions.test.ts restore.test.ts clones.test.ts virtualbox.test.ts virtualbox-management.test.ts --maxWorkers 1`:
  287 passed, 3 skipped on disposable MariaDB.

Publication and any Release artifact identifier must come from the exact-commit delivery handoff.
Do not treat this report's working-tree runs as proof that an uncached deployment verification ran.
