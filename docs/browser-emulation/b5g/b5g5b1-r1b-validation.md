# B5g.5b.1-R1b — Validation record

This record distinguishes exact guest qualification evidence from release publication
and owner acceptance. Historical reports describe their own archives, not fresh runs
on R1b. Only the exact bindings documented below are enabled in the R1b manifest.

## Exact runtime candidate

| Identity                     | Value                                                                             |
| ---------------------------- | --------------------------------------------------------------------------------- |
| PCjs source                  | `e141bc9a84e3825f5efbe64399845297806d7690`                                        |
| Release identifier           | `pcx86-emucat-abi3-b5g5b1-r1b`                                                    |
| Archive size and SHA-256     | 737,280 bytes; `f2e4ad715eb6986062b351a08a08fc06995ab2130e2a933aa39ec7593a2edd35` |
| Manifest SHA-256             | `6740780bbb68d1dca5506dc16f7a3563d1ee96115c83d56f2930057709076d5c`                |
| Construction profile SHA-256 | `84b4a14f13772417559701f3ffe4fdd3ec166b3d00d8d6df8eb610b65facb1d6`                |

Two independent Windows builds from the clean PCjs commit matched byte for byte. The
EmuCat production verifier and API loader accepted the archive (six allowed files,
ABI 3, construction versions 1 and 2, seven exact raw bindings). The exact PCjs commit
matches all eight shared ABI 3 schema and fixture files.

The historical qualification replay for the first candidate (`658f35a0565fecf227347de288ef73aa7366015c`)
was stopped after the two additional bindings were admitted by the follow-up commit. Its partial
results are not carried over to the expanded archive.

All 44 historical scopes were executed again against the exact expanded archive: eight
firmware observations, eight bootstraps and 28 L3 guests. The Windows campaign recorded
EmuCat source `dfb5db62419c9e4dda7bc76d6808bc5c24c886a8` and working-source snapshot
SHA-256 `4129cd8f95af4c385fb3d63badd6ba19c97833c065f41096a837c1a396bdc1a6`.

The private 46,516-byte review has SHA-256
`bc9706bcd69fa51525c3dc2031dc2f699a7206bbeba825a3ca1ace089cf5b484`.
The disposable catalog dry-run verified 16 Experimental and 28 Validated scopes, with
no conflicts or membership changes (impact SHA-256
`edbd550661a3bf66d50e16b4b67e58e44c5e805c8350f18e63cf2ff6f4eeb1e3`).
The prior B5g.5b.1 and new R1b reviews were also rehearsed side by side in a populated
disposable catalog: both sets of 44 remained verified and the prior review digest was unchanged.
This runtime-scoped replay is independent of the exact application Docker verification gate.

## Baseline

- EmuCat `develop` started at `57c6034` with the R1a documentation and has functional
  ancestor `691ea0bdd88e24bac8843ea32cadb2138c378c0c` (schema 0041).
- PCjs `master` started at `f82ae534122c2be4c1d3dade1c226a439637cf80`.
- The prior private review package contains 44 entries for archive
  `2182cde80f6919abc89323859d464eaf1434968fdbb9ed3637e203c3627a83ca`; its SHA-256 matches
  `deploy/release-qualification.json`. The historical evidence map has 8 firmware, 8
  bootstrap and 28 L3 cases. This verifies the inherited scope count, not a replay.
- The private IBM Diagnostics 2.00 and COMPAQ SETUP 5.05 inputs were checked against
  the [recorded source and decoded-media SHA-256 values](../b5c/b5c1-web-to-local-handover.md#8-private-test-inputs).
  They are test inputs, not evidence that a guest has run or the utility works with
  any additional firmware.

## Verification completed outside the release gates

| Command                                                                                                                                                          | Observed result                                                                                    |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `cargo fmt --manifest-path agent/Cargo.toml --check`                                                                                                             | Passed on Windows                                                                                  |
| `cargo test --manifest-path agent/Cargo.toml --all-targets --quiet`                                                                                              | 634 passed, 30 ignored, no failures. The opt-in real-archive and real-VM cases were not enabled.   |
| `cargo clippy --manifest-path agent/Cargo.toml --all-targets --quiet -- -D warnings`                                                                             | Passed on Windows                                                                                  |
| `pnpm test:deploy`                                                                                                                                               | Disposable Linux hosts: 79 passed, 2 skipped; 3 more passed in the full tooling installation suite |
| `pnpm --filter @emucat/deployer check` and `pnpm --filter @emucat/deployer test`                                                                                 | Type check passed; 51 tests passed                                                                 |
| `pnpm --filter @emucat/api exec vitest run test/archives.test.ts test/archive-explorer.test.ts test/registration.test.ts test/migrations.test.ts --maxWorkers=2` | 147 passed on disposable MariaDB 10.11.14                                                          |
| `bash deploy/bin/emucatctl help`                                                                                                                                 | Verified the current deployment and rollback CLI syntax without calling a host                     |
| `node scripts/check-pcx86-abi3-contracts.mjs PCJS_CHECKOUT f82ae534122c2be4c1d3dade1c226a439637cf80`                                                             | Eight matches from the exact published EmuCat source export, not a check of the new pair           |
| `pnpm --filter @emucat/api exec vitest run --config e2e/vitest.config.ts e2e/browser-workbench.e2e.test.ts -t "pinned ABI 2"`                                    | 1 passed, 1 filtered out, on the exact published B5g.5b.1 app baseline                             |

The PCjs test-only compiled Chromium canary observed the power-on and restore barrier at
zero guest CPU cycles, with no guest instruction on topology or native readiness refusal.
An invalid guest BIOS checksum produced an explicit NVRAM error and exported a modified
floppy sector and the HDD. The isolated IBM and COMPAQ CGA prototypes ran real Setup,
changed two additional guest-visible bytes (`0x34` and `0x3f`), then restored all 47 bytes
before POST and observed the two markers again in DOS 3.30. Those prototype graphs are not
proof that the exact generated application bindings passed.

For the application change at `dfb5db62419c9e4dda7bc76d6808bc5c24c886a8`:

- `pnpm build:contracts` and `pnpm --filter @emucat/contracts --filter @emucat/api --filter @emucat/web check`
  passed. The contracts suite (`pnpm --filter @emucat/contracts test`) passed 486.
- `pnpm --filter @emucat/web test --maxWorkers=2 --testTimeout=20000` passed 781 after
  stabilizing a test that previously proceeded before the save was verified.
  `pnpm --filter @emucat/web test:browser browser-local-media.browser.test.ts` passed 8 in Chromium,
  including a byte-identical legacy ledger after raw Reset and the 933-byte replacement manifest.
- `pnpm --filter @emucat/api exec vitest run test/browser- test/generated-machine.test.ts test/hardware-configuration.test.ts test/migrations.test.ts --testTimeout=60000`
  passed 98 with 7 opt-in skips against disposable MariaDB and the exact local runtime candidate.
  The earlier broad API run was not a pass. A historical B1 migration test timed out under concurrent load;
  its isolated retry and the final targeted run passed. The persistence test demonstrated same-definition
  detach rejecting a receipt replay after waiting on the VM row lock.
- `pnpm --filter @emucat/api exec vitest run --maxWorkers=2 --testTimeout=60000` with
  the exact expanded archive and matching application pin: 1,535 passed, 58 skipped
  (79 files passed, 11 skipped) on disposable MariaDB 11.8.6. An earlier full run
  paired the provisional archive with the previous checked-in pin; the hardware test
  correctly refused the mismatch. The run with the matching pin passed.
- `node --test deploy/test/browser-runtime.test.mjs deploy/test/deployment.test.mjs`
  passed 19 with 5 opt-in or platform skips.

The paired Workbench on the seven-binding archive used the full 47-byte record and saved
Local, Server, Both and Reset on all four IBM Rev 3 application graphs. The actual Diagnostics floppy changed the Setup
marker. The disposable port writer changed `0x34` and `0x3f`; the read-only observer saw
both bytes in cold frames, including a separate browser profile with no Local copy.
The same flow read the raw Server record, validated its SHA-256, booted real DOS, and
proved a saved raw Reset was not bypassed by a retained legacy Server record. The upgraded
Workbench also passed the IBM CGA semantic lane against the previous runtime after fixing
a parser that incorrectly required the optional `nvramError` field. An initial baseline
EGA cold-restore timeout did not recur in the isolated baseline rerun.

On a second disposable IBM CGA VM, the owner explicitly started with the compatible
Server legacy copy. The guest read the Setup-completed marker. Stop did not create a
raw Server revision; the subsequent explicit Save Server did. The legacy revision was
unchanged. This exercised the actual paired runtime and Workbench, not an offline translation.

The PCjs Machine Reset control preserved a live marker, stayed paused and resumed
the guest without replaying the old seed. Ctrl+Alt+Del and a separate 8042 warm-reset
probe did not demonstrate a second guest callback. They are inconclusive, not passing
warm-reset tests or evidence of changed native reset behavior.

The populated backup rehearsal on MariaDB 10.11.14 included a Type 2 Server master written
and read by DOS. It restored the raw record and the matching Browser Media files, ran the
exact previous EmuCat API binary with the previous verified runtime, wrote a semantic
record through its normal endpoint, then recovered both exact NVRAM records and the
unchanged disk master after re-upgrade. Saving Reset in the original app session also
left the disk master's revision and identity unchanged. This was an isolated backup/restore
and previous-binary rehearsal, not a live `emucatctl rollback-app`.

The exact previous browser OPFS implementation was also loaded in the same Chromium
origin and profile. It read and reset the legacy record; on re-upgrade the new
implementation recovered the original raw record. All eight real-browser storage tests
passed with that rollback lane enabled.

The current application also reran the pinned ABI 2 Workbench guest with
`pnpm --filter @emucat/api exec vitest run --config e2e/vitest.config.ts e2e/browser-workbench.e2e.test.ts -t "pinned ABI 2"`;
1 passed and the unrelated test was filtered out.

## Guest lanes

See the [existing exact BIOS and ROM identities](b5g5b1-nvram-compatibility.md#compatibility-matrix)
and [historical boot evidence](b5g5b-hardware-expansion.md). The following table distinguishes
that evidence from R1b guest tests. A historical DOS boot is not proof of Setup or persistence.

| Priority    | Family             | BIOS                 | Video                              | Boot and Setup baseline                   | Raw NVRAM / Local / Server |
| ----------- | ------------------ | -------------------- | ---------------------------------- | ----------------------------------------- | -------------------------- |
| Mandatory   | IBM AT 5170        | Rev 3                | IBM CGA                            | DOS and IBM Diagnostics 2.00              | Paired Workbench passed    |
| Mandatory   | IBM AT 5170        | Rev 3                | IBM EGA                            | DOS and IBM Diagnostics 2.00              | Paired Workbench passed    |
| Mandatory   | IBM AT 5170        | Rev 3                | IBM VGA, standard and mixed no-HDC | DOS and IBM Diagnostics 2.00              | Paired Workbench passed    |
| Mandatory   | COMPAQ DeskPro 386 | Rev F, 1986-09-04-HI | IBM CGA                            | DOS and COMPAQ SETUP 5.05 at 40 columns   | Paired Workbench passed    |
| High        | COMPAQ DeskPro 386 | Rev F, 1986-09-04-HI | IBM EGA                            | DOS; SETUP 5.05 saved the current monitor | Paired Workbench passed    |
| High        | COMPAQ DeskPro 386 | Rev F, 1986-09-04-HI | IBM VGA                            | DOS; SETUP 5.05 saved the current monitor | Paired Workbench passed    |
| High        | COMPAQ DeskPro 386 | Rev E                | IBM EGA                            | DOS; SETUP 5.05 reached its memory screen | Probe only; not admitted   |
| High        | COMPAQ DeskPro 386 | Rev J.4              | IBM VGA                            | DOS; SETUP 5.05 reached its memory screen | Probe only; not admitted   |
| High        | COMPAQ DeskPro 386 | Rev K.2              | IBM VGA                            | DOS; SETUP 5.05 reached its memory screen | Probe only; not admitted   |
| High        | COMPAQ DeskPro 386 | Rev N.1              | IBM VGA                            | Setup reached after Initial F1            | Not admitted               |
| Best effort | IBM AT 5170        | Rev 1                | IBM EGA                            | DOS and disposable probe                  | Probe only; not admitted   |
| Best effort | IBM AT 5170        | Rev 2                | IBM EGA                            | Did not reach the probe                   | Unresolved; not admitted   |
| Best effort | COMPAQ LTE/286     | B.1                  | IBM CGA                            | DOS after 304/F1, not clean POST          | Not admitted               |
| Best effort | COMPAQ LTE/286     | B.3                  | IBM CGA                            | DOS after 304/F1, not clean POST          | Not admitted               |

The exact B5g.5b.1 Workbench baseline and its verified runtime archive were rerun with
`EMUCAT_B5G5B_CASES=deskpro-cga,deskpro-cga/ega,deskpro-cga/vga,deskpro-ega,deskpro-vga,deskpro-vga:K.2,deskpro-vga:N.1,compaq-lte286,compaq-lte286:B.3`
using `pnpm --filter @emucat/api exec vitest run --config e2e/vitest.config.ts e2e/generated-machine.e2e.test.ts --disableConsoleIntercept`.
All nine boot/Gallery controls passed. K.2 additionally passed VGA pixels after cold boot
and Machine Reset. Both LTE runs required the explicit 304/F1 acknowledgement. These are
non-raw baseline controls and do not enroll a graph or claim clean LTE POST.

Additional device probes reached cold DOS with both markers on DeskPro F EGA/VGA, E
EGA, J.4 VGA, K.2 VGA and IBM AT Rev 1 EGA on a test-only build. The DeskPro utility
started SETUP 5.05 and reached its memory path on all six high-priority video lanes,
including N.1 after an explicit initial F1. Starting the utility is not evidence that
it saved a usable configuration. Rev 2 EGA did not reach the probe within 45 seconds;
LTE B.1/B.3 stopped at diagnostic 304. Those controls are unqualified.

The two exact DeskPro F option-ROM graphs went further. SETUP 5.05 used the current
monitor and saved successfully; `0x19` changed from `0x00` to `0x05` and `0x2f` from
`0x35` to `0x3a`. `0x19` is an inactive extended drive byte for the existing Type 5
geometry, and the utility updated the low checksum byte. None of the protected topology
bytes changed. A subsequent cold replay, guest port writes and DOS `VER` all passed.
These are the two additional exact bindings admitted by the locally reproduced archive,
not new semantic codecs or a relaxation of the topology checks. The expanded archive
negotiated raw and captured actual port writes on both and refused E/J.4/K.2/N.1. The
remaining DeskPro revisions are not admitted merely because Setup started.

The Workbench on the seven-binding archive also persisted those EGA and VGA saves through
Local, Server in a new browser profile, Both and Reset, with a guest DOS readback. The CGA
anchor passed the same workflow with the saved 40-column configuration. The first combined
run did not complete CGA's DOS check because its observer still decoded 80 columns; the
40-column observer corrected that test without changing runtime behavior.

For the Workbench guest checks, use the [private fixture recipe](b5g5b1-nvram-compatibility.md#windows-guest-recipe)
with the exact expanded pin and archive. Set `EMUCAT_B5G5B1_R1B_EXPECT_RAW=1` to prevent
an unnoticed fallback to the semantic codec. The IBM cases are
`ibm-at-cga,ibm-at-cga/ega,ibm-at-cga/vga,ibm-at-cga/vga/mixed`. The DeskPro cases are
`deskpro-cga,deskpro-cga/ega,deskpro-cga/vga` with `EMUCAT_B5G5B1_R1B_COMPAQ_SETUP_RAW`
pointing to the verified 360 KiB Diagnostics 5.08 image. The command for both is
`pnpm --filter @emucat/api exec vitest run --config e2e/vitest.config.ts e2e/generated-machine.e2e.test.ts --disableConsoleIntercept`.

The generated launch identity was also exported through the baseline API with the actual
disk selection. The stock IBM AT lanes have 640 KiB conventional RAM, US84, two 1200 KiB
floppies and an attached AT type 2 disk (`615/4/17/512`). The mixed IBM VGA lane uses
512+384 KiB, US101, 1200/1440 KiB floppies and no HDC/HDD. The DeskPro F lanes use
640 KiB conventional RAM plus 384 KiB high mapped RAM; E/J.4/K.2/N.1 also have
1 MiB extended RAM. All seven DeskPro graph exports have US84, two 1200 KiB floppies,
and an attached COMPAQ type 5 disk (`940/6/17/512`). Both LTE graphs have 640 KiB,
US84, one 1440 KiB floppy, and no attached disk.

| App lane            | Exact definition SHA-256                                           |
| ------------------- | ------------------------------------------------------------------ |
| IBM Rev 3 CGA       | `8f070e341e6ac2b2da6c71bb2570fbc2e8de2b056b1fc2638164f44a3710513c` |
| IBM Rev 3 EGA       | `53d9d94c86b730183cef50f7a95296210ebe4669168566c96b3eb3c7422952fa` |
| IBM Rev 3 VGA       | `131c91fb1729baf83facf0ef9be9a26517480aef619d14137189e3f017b2a710` |
| IBM Rev 3 VGA mixed | `040703e0ba4076b7f68276943f4055d76dacfa6eaf847e8607cf2d4f0b681589` |
| DeskPro F CGA       | `aac46734bd298eb25cb310b27d1e669e778f581e16adc4d143149937c30235d7` |
| DeskPro F EGA       | `a7ffcbf830771c7a06f044ef0077261e46fa7cf9b222b89cb192d21180ca5138` |
| DeskPro F VGA       | `431184496f9c6cd8f4bfb19ccccc98c8ae69e302233c5ab47ba8a961ae5e137c` |
| DeskPro E EGA       | `fdd75a3a50ade95bc8a981ca05b79faac14a913f65fbb44fb2df703923302fe3` |
| DeskPro J.4 VGA     | `cc8da955817f44f8be24d54a97906f523dfedd152c3c6b8db62b74f5d4f486d1` |
| DeskPro K.2 VGA     | `c4d17c738f1940e16ef68a1486b057c3bccdf02d054c8755b9a57ea277fe1a23` |
| DeskPro N.1 VGA     | `e2d8ca94bc3cf159ed8631b7a8ff826f2911cac85082e86bdd111a0e7d89cc85` |
| LTE/286 B.1 CGA     | `d85a65c7f674994afdfb87f9e701d1aec7f59fbe29ce8622b6aefa73ded9248d` |
| LTE/286 B.3 CGA     | `3273762d7cecc3629e386b41fd11e9d2d8bc6445b7d9008df0bc6796d2cf3fff` |

These graphs have the exact IBM CGA font (`37527f661580e5a09710051cec67422abfadf31c61b841537a91e7f27be19304`),
IBM EGA option ROM (`bf1583dd387d6e078ab3f5039bcb3f7020a66a63d5f0e57039883c5081dbbf9c`)
or IBM VGA option ROM (`14b8506381837caa7b1b99be671fa5fac650cc74cf1de28b2d13ad1101f51a3d`),
matching their graph. The private firmware bundle contains normalized Rev 1 and Rev 2
IBM images (`74e7b36b4ec0adc5ac3277a887579996c1d2aa755b9892ef3afe7485c10ce04f` and
`6fb653b58e678cb69b0f943a105c6c803b18a6db23d13c0abccec5b66c6ee652`). Availability is
not evidence of an executable or qualified R1b graph.

For each mandatory lane, record the effective graph, normalized ROMs, Setup utility identity,
changed CMOS addresses, the before-POST restore, what POST rewrites, what DOS reads, and disk
I/O. At least two independently changed non-legacy bytes (one unnamed/vendor byte) must
survive the explicit-save and cold-restore workflow. Report Local, independent-profile
Server, Both and Reset separately from raw byte round-trip. Include RAM, US84/US101, mixed
floppies and the genuine no-HDC/no-HDD case. For COMPAQ, verify that the utility accepts each
revision before relying on its observations.

Qualification also requires negative tests (wrong record/device/definition, native malformed
data, stale and concurrent detach/write, save isolation and retries), guest versus machine
reset, restore of previous hardware without rewinding the disk, legacy adoption, and populated
downgrade/re-upgrade across both stores. Synthetic tests do not replace these observations.
