# MOON — One cumulative update to C1e-R2

Owner only, after MARS acceptance and explicit MOON approval. Expected installed
baseline: `720311bfcc03f25e4e696692f60c8431592fe0be`, schema
`0041_browser_vm_publication`, MariaDB `10.11.14`. This is the documented
baseline, not a live check. The update applies `0042`–`0055` in one operation
and retains ABI 2. Use the full C1e-R2 commit from the exact-candidate receipt
after it has been published and accepted on MARS.

## 1. Release workstation — promote the accepted commit (PowerShell)

From the EmuCat checkout, after acceptance:

```powershell
$Approved = '<C1e-R2 published commit SHA>'
$Baseline = '720311bfcc03f25e4e696692f60c8431592fe0be'
git fetch origin main develop
if ($LASTEXITCODE -ne 0) { throw 'Fetch failed' }
if ((git rev-parse origin/main) -cne $Baseline -or
    (git rev-parse origin/develop) -cne $Approved) { throw 'Unexpected release refs' }
git merge-base --is-ancestor $Baseline $Approved
if ($LASTEXITCODE -ne 0) { throw 'Not a fast-forward' }
git push origin "${Approved}:refs/heads/main"
if ($LASTEXITCODE -ne 0) { throw 'Promotion not confirmed; inspect remote main' }
```

## 2. MOON preparation — baseline, configuration and private inputs

Run `sudo /opt/emucat/tooling/bin/emucatctl status --json` once. Proceed only from
the baseline above with no incomplete deployment. Confirm there is space for the
managed checkpoint and that native repository archives are recoverable from a
known backup. The deployer creates and rehearses its matched local checkpoint;
do not assume it also backs up the NAS.

### Consolidated configuration delta

| File / setting                                                         | Action                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| MOON `/opt/emucat/config/app.env`: Browser                             | **Preserve** `PUBLIC_ORIGIN=https://emucat.dfri.info`, `BROWSER_RUNTIME_ORIGIN=https://emucat-runtime.dfri.info`, `BROWSER_CONSTRUCTION_RUNTIME_ORIGIN=https://emucat-runtime-abi3.dfri.info`, `BROWSER_EMULATION_ENABLED=true`, `BROWSER_SERVER_PERSISTENCE_ENABLED=true`, `FIRMWARE_LIBRARY_ENABLED=true`, `HARDWARE_CONFIGURATION_ENABLED=true` and `GENERATED_BROWSER_EXECUTION_ENABLED=true` from the documented production baseline. Do not copy MARS settings or change live secrets, mounts, inbox or relay settings. Do not add a runtime pin override. |
| MOON `/opt/emucat/config/app.env`: managed 86Box                       | **Optional:** add or set `EMULATOR_LIBRARY_ENABLED=true` if MOON will use managed 86Box. Otherwise leave unset or `false`. Preserve `TRANSFER_RELAY_ENABLED` as configured; no transport change is required.                                                                                                                                                                                                                                                                                                                                                     |
| MOON `/opt/emucat/config/deploy.env`                                   | **Preserve** `EMUCAT_ENVIRONMENT=production`, `EMUCAT_BRANCH=main` and the existing deployment and database settings. No removals or new settings.                                                                                                                                                                                                                                                                                                                                                                                                               |
| Windows Agent's existing TOML (normally `%APPDATA%\EmuCat\agent.toml`) | **No required change.** Preserve pairing, storage paths, cache limit, repositories and transport settings. Only when opting a workstation into managed 86Box, set `mode = "managed"` under `[emulators.86box]`, keep `base_path`, and remove that section's external `executable` setting (and any `EMUCAT_AGENT_86BOX_EXECUTABLE` override on that workstation). Keep external Agents unchanged.                                                                                                                                                                |
| `doubu1` Nginx                                                         | **Only if the ABI 3 allowlist is present:** add the new digest in step 3. Preserve existing digest entries, methods, filenames, upstreams and ABI 2. No app ingress change.                                                                                                                                                                                                                                                                                                                                                                                      |

No parameters need to be removed for the ordinary update.

### PCjs prerequisites (prepare once)

- Use **`--qualification-package`**, with the reviewed private
  `b5g5b2a-qualification-review.json` (SHA-256
  `6d28b5998134cde89618a10343648fdcddaf8ae1a96cccbfa6ede2cb7bbda702`).
  Transfer it privately to the MOON operator's home directory and keep it mode
  `0600`. The [target descriptor](../../../deploy/release-qualification.json)
  approves this standalone review for the existing 44 scopes (no additions).
  The pin and descriptor differ from 0041, so a new qualification import is
  required. Do **not** supply `--cumulative-bundle`: the older target-bound
  package was for an earlier baseline and is neither needed nor approved by this
  descriptor. The deployer refuses a mismatch in existing scope or asset identities.
- Keep the existing private BIOS 1.43 (normalized SHA-256
  `708e321b6638ae26918d85ea2156af56b3aa098db41b723a5e2eb4b5d856982b`). For the
  native Olivetti/AT&T OGC presets, import the original 4096-byte GO380 character
  ROM if that representation is absent (SHA-256
  `2e0388c9e5c53432679a4a87fbe7705f55585420a55d2004ad2c1ea78119fda8`).
  Place it in the configured private firmware inbox (default
  `/opt/emucat/firmware-inbox/olivetti-go380-258-pqbq.bin`, mode `0640` with the
  existing inbox ownership) and use **Firmware Library → Scan inbox → Inspect
  inbox → Commit**. This font is needed for OGC, not an extra input to the
  existing 44-scope review. Do not import an older corpus or substitute files.
- The new ABI 3 verifier is needed, but **no separate `emucatctl install`**:
  the documented baseline already supports root `update`, which selects the
  approved commit's tooling before running the managed update. The deployer
  obtains and verifies the already published runtime, checks the existing
  catalog, rehearses the checkpoint, applies migrations and the review, and runs
  postflight. No manual SQL, container rebuild or runtime publication.

## 3. VPS `doubu1` — only if the ABI 3 allowlist is present (Bash)

Find the source file for `emucat-runtime-abi3.dfri.info` using `sudo nginx -T`
(the filename is host-specific). Back it up outside the include tree, then
`sudoedit` that file. Add
`e7a1cb937dc02205035f6f0eb8204b06c5104a2d753593b72d9945131867852d`
as an alternative in the existing digest match, alongside
`c0786cc3333b10fbb2d10d599cd952272dafcf67c5f786386fa01310d830048c`
and any retained rollback digests. Leave the six-file allowlist intact. Apply:

```bash
sudo nginx -t && sudo systemctl reload nginx
```

## 4. MOON — run one managed update (Bash)

```bash
sudo /opt/emucat/tooling/bin/emucatctl update --yes \
  --expect '<C1e-R2 published commit SHA>' \
  --qualification-package "$HOME/b5g5b2a-qualification-review.json" --admin david \
  --restore-image mariadb:10.11.14
```

Enter the administrator password at the prompt. The documented `10.11.14`
restore image matches the production MariaDB patch version; stop if that baseline
differs. No `--allow-infrastructure` is needed for this baseline-to-target diff.
Expect `0055_native_vm_deletion_progress` and ABI 3 `pcx86-emucat-abi3-b5g5b2a`.

## 5. Windows Agents and smoke test

After the server update, stop each retained Agent, verify the Release executable
with `Get-FileHash -Algorithm SHA256` against the receipt, replace the executable
and restart. No re-pairing. For direct-only repository setups, the updated
Agent is required to remove empty VM archive directories. Offline cache cleanup
does not hold the catalog deletion open; no retirement is required for ZIP VMs.

Boot one existing Browser VM and an OGC VM if enabled. Restore and start one
native VM with its bound package and refresh the Agent cache reading. If the
managed update fails, follow its operation report or the
[matched recovery procedure](../../deployment.md); do not roll back only the
application over the newer schema.
