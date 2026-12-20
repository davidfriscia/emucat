# Production Infrastructure and Data Compatibility

## Verified baseline and migration path

The owner census confirms MOON runs healthy at `b8961a58b64de734e4868b9a0b0b90353682af09`, schema `0032_browser_server_media`, on `10.11.14-MariaDB-0ubuntu0.24.04.1`. The database has 32 finished migration rows. The target candidate adds exactly the following eight forward-only migrations; compare every live checksum to the exact candidate before applying.

| Version                               | SHA-256                                                            | Effect and data considerations                                                                                                                                                                                                                                                                                                                                                       |
| ------------------------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `0033_browser_nvram`                  | `dc9d8f08b475700334c8a73d6ec585965eb05f467a9889e609c37ddccbda8677` | Adds bounded `browser_nvram` targets, records and receipts per browser VM. Census found no existing NVRAM rows.                                                                                                                                                                                                                                                                      |
| `0034_browser_software_filesystem`    | `44328cb61dbd2b73336a2c95e53b9a1c4b7d8b89b27947506f0675d22ccb0e36` | Deletes legacy software titles, releases, distributions, sets, image items and software asset bytes from active DB tables, then adds filesystem locations/scans/settings. Census found 0 records, 0 assets and 0 bytes; explicit MOON reset acknowledgment remains owner-controlled. It does not delete browser bindings, personal floppies, persistent disks, screenshots or notes. |
| `0035_firmware_library`               | `a2463970b3ad998fcc0624ecbabdf02230e28ec03fc72d405e0560592445df71` | Adds firmware asset, representation and source metadata. The 19 target-required private entries are imported separately after migrations.                                                                                                                                                                                                                                            |
| `0036_hardware_configuration`         | `a3529e0f68341716c3950c369e3416c90e65b691bf1761df284909a1c4a12f8d` | Adds explicit hardware/firmware associations and owner custom-preset/revision tables. Census found no custom preset revisions; do not copy MARS presets.                                                                                                                                                                                                                             |
| `0037_generated_browser_machines`     | `729b2f6228a7b89f18e6b923f1f669cd31574afd4f7151172ef5b3f8b22c8cae` | Adds immutable generated definitions, bindings and firmware-use rows. Existing browser VM identities are preserved; census found none on MOON.                                                                                                                                                                                                                                       |
| `0038_firmware_vendor_reconciliation` | `b0d793fee31c8dd5722ad181b6f860b00460de96a742c35a957d9911a7791e2c` | Backfills vendor metadata only for unedited revision-1 records with one unambiguous exact-source vendor; increments only eligible asset revisions. It does not infer a third-party option-ROM vendor from a machine brand.                                                                                                                                                           |
| `0039_nvram_definition_identity`      | `13f53b5fea24e60bdfeedc3b008961be2d8dfb4b6d37e5f6cc561d9535fdc7dd` | Adds hardware-definition digest and codec to existing NVRAM/receipt identities, copying values from existing target JSON. Census found no records to transform.                                                                                                                                                                                                                      |
| `0040_generated_hardware_revisions`   | `41560630c03119fea3e42f0f427e41300639179b882d3d9042c66186e61dc748` | Adds immutable generated-hardware revision history, revision firmware, workbench leases and disk-write leases. No existing VM identity is intentionally regenerated.                                                                                                                                                                                                                 |

MariaDB 10.11.14 is the verified engine version on MOON and is the disposable rehearsal target. The test image `mariadb:10.11.14` is version-matched but not the exact Ubuntu package build. Do not equate MariaDB 11.8.6 testing on MARS with this compatibility check.

## MOON filesystem, capacity and persistence

The census reports approximately 1.286 TB available on the root ext4 filesystem. `/opt/emucat` is root-owned; application media and notes are `david:david` mode `0750`. Existing data include about 27.3 MB in `data/media`, 10.7 MB in `data/browser-media`, and 4 KB in notes. The protected local backup directory contains existing backups; no NAS is involved in this procedure.

| Host path                        | Current census         | Candidate treatment                                                                                                                                      |
| -------------------------------- | ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/opt/emucat/software-library`   | Missing                | `emucatctl install` creates the empty filesystem root and marker, owned by the application account, mode `0750`; do not bind over an existing directory. |
| `/opt/emucat/firmware-inbox`     | Missing                | `emucatctl install` creates the private staging path; Compose mounts it read-only in the API container.                                                  |
| `/opt/emucat/data/browser-media` | Present, about 10.7 MB | Keep existing directory and owner; matched SQL/Browser Media backup remains required.                                                                    |
| `/opt/emucat/data/media`         | Present, about 27.3 MB | Keep the current binding and contents.                                                                                                                   |
| `/opt/emucat/data/notes`         | Present, about 4 KB    | Keep the current binding and contents.                                                                                                                   |

The legacy DB-backed Software Library and new filesystem Software Library are distinct. Migration `0034` resets the former; the census found it empty. The new filesystem path is not a replacement for personal floppy media, Server-persistent HDD/floppy masters, Firmware Library content, screenshots or VM notes. Existing user media, archive bytes, VM identity and repository configuration remain in place; do not import test or MARS data.

MOON already has `BROWSER_EMULATION_ENABLED=true` and `BROWSER_SERVER_PERSISTENCE_ENABLED=true`; no persistence enablement or upload-limit change is required. The server caps a persisted image at 49,090,560 bytes; generated HDD templates may be larger, but Server persistence cannot exceed that cap. The app ingress is currently configured with an 80 MiB Nginx request limit, buffering off and 10/120/120-second connect/read/send timeouts. Do not raise proxy limits without a measured failure through the actual Cloudflare path. Retain the paired SQL/Browser Media checkpoint and verify it before update.

## Feature flags and one-time host configuration

The census lists the exact separate origins:

```text
PUBLIC_ORIGIN=https://emucat.dfri.info
BROWSER_RUNTIME_ORIGIN=https://emucat-runtime.dfri.info
BROWSER_CONSTRUCTION_RUNTIME_ORIGIN=https://emucat-runtime-abi3.dfri.info
```

Add only these absent/default-false settings to MOON's existing `/opt/emucat/config/app.env`:

```text
FIRMWARE_LIBRARY_ENABLED=true
HARDWARE_CONFIGURATION_ENABLED=true
GENERATED_BROWSER_EXECUTION_ENABLED=true
```

Back up the protected existing config before changing only these keys; do not copy MARS `app.env`. The app container reads this file on recreation during the managed update. Keep browser emulation and Server persistence unchanged.

## Runtime and doubu1 Nginx

Keep ABI 2 intact: archive `39b1be28e305199178adb2235ac1fb57685e37687153ebddc53d31ffc895c535`, origin `https://emucat-runtime.dfri.info`, upstream MOON port 8094. ABI 3 R2 is archive `c0786cc3333b10fbb2d10d599cd952272dafcf67c5f786386fa01310d830048c`, profile `84b4a14f13772417559701f3ffe4fdd3ec166b3d00d8d6df8eb610b65facb1d6`, manifest `9748697e6648bf202e06f5484ef597233b38873ab5ee3e37f1d58b400cf60cad`, on separate origin `https://emucat-runtime-abi3.dfri.info`, upstream MOON port 8093.

doubu1's effective config confirms the ABI 3 vhost currently allowlists only old archive `f31da9d0b3590088cca104ab41b07178b9064c8f8ab4cf71ea56944ba301e7ad`. The ABI 2 vhost retains its existing digest allowlist. The ABI 3 path restricts methods to GET, hides `Set-Cookie`, and proxies to the separate MOON runtime port. Its maintenance gate and app proxy upload/timeouts are described above. No app/runtime origin consolidation or route weakening is permitted.

The exact source filename was not included in the filtered census. On doubu1, identify it from `sudo nginx -T` comments around the old `f31...` location before editing. The only required release-specific edit is this location-pattern addition, retaining the old digest and file allowlist:

```nginx
location ~ ^/(f31da9d0b3590088cca104ab41b07178b9064c8f8ab4cf71ea56944ba301e7ad|c0786cc3333b10fbb2d10d599cd952272dafcf67c5f786386fa01310d830048c)/(LICENSE\.txt|NOTICE\.txt|manifest\.json|pcx86\.js|runtime\.css|runtime\.html)$ {
```

On doubu1, run the following just before the MOON update. It accepts exactly one matching source file and backs it up **outside** any Nginx include tree:

```bash
set -Eeuo pipefail
[[ $(hostname -s) == doubu1 ]]
old=f31da9d0b3590088cca104ab41b07178b9064c8f8ab4cf71ea56944ba301e7ad
new=c0786cc3333b10fbb2d10d599cd952272dafcf67c5f786386fa01310d830048c
match=$(sudo nginx -T | awk -v needle="^/$old/" '
  /^# configuration file / { file=$4; sub(/:$/, "", file) }
  $1=="location" && $2=="~" && index($3,needle)==1 { print file }
')
[[ -n $match && $match != *$'\n'* ]] || { echo 'Expected one ABI 3 digest location' >&2; exit 1; }
vhost=$(sudo realpath -e -- "$match")
sudo test -f "$vhost"
sudo test ! -e /run/emucat-moon-maintenance
backup_dir=$(sudo mktemp -d /var/backups/emucat-nginx.XXXXXXXX)
backup=$backup_dir/vhost.conf
sudo cp --preserve=mode,ownership,timestamps -- "$vhost" "$backup"
sudo sed -i -E "/^[[:space:]]*location[[:space:]]+~[[:space:]]+\\^\\/$old\\//s@\\^/$old/@^/($old|$new)/@" "$vhost"
sudo grep -Fq -- "^/($old|$new)/" "$vhost"
if ! sudo nginx -t || ! sudo systemctl reload nginx; then
  sudo cp --preserve=mode,ownership,timestamps -- "$backup" "$vhost"
  sudo nginx -t
  sudo systemctl reload nginx
  exit 1
fi
printf 'Nginx source: %s\nRollback copy: %s\n' "$vhost" "$backup"
curl --silent --show-error --fail --max-time 15 \
  "https://emucat-runtime-abi3.dfri.info/$old/manifest.json" >/dev/null
curl --silent --show-error --fail --max-time 15 \
  "https://emucat-runtime.dfri.info/39b1be28e305199178adb2235ac1fb57685e37687153ebddc53d31ffc895c535/manifest.json" >/dev/null
```

Verify the R2 manifest and 404 for an unknown digest/path **after** the MOON update. The runtime upstream mounts only the active ABI 3 artifact: retaining the old edge allowlist entry and cache makes it available again on rollback, not concurrently served after activation. ABI 2 remains active throughout normal service. Keep the doubu1 maintenance marker absent during ordinary `emucatctl update`; otherwise the public application postflight receives 503. If recovery is needed, use the marker to close ingress per the rollback runbook.

The census reports inherited `ssl_protocols TLSv1 TLSv1.1 TLSv1.2 TLSv1.3`; do not silently alter global TLS policy as part of this release. Any TLS hardening is a separate owner decision.

## Disposable evidence and remaining owner actions

The [validation report](04-cumulative-upgrade-validation.md) records the exact populated rehearsal and release-gate results. Its fixture starts at the census schema/catalog shape but contains synthetic records only. Final acceptance must preserve old migration checksums, native VM IDs/data, repository binding, media and notes, and verify the exact final 44 ABI 3 R2 qualification scopes. Do not copy the MOON census archive or any user records to MARS or Git.

The one-time changes are limited to candidate tooling install, the three flags above, creation of the missing empty software-library and firmware-inbox paths, and the additive ABI 3 digest allowlist. No MariaDB server upgrade, Agent update, new network origin, broader Nginx change or NAS backup dependency is required.
