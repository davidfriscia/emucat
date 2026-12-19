#!/usr/bin/env bash
#
# Read-only, host-local census. Compatible with the main baseline
# 48b5590cadd23375e7c94631b277669144c8b98e. It never contacts another host,
# writes to the host filesystem, changes configuration, or prints credentials,
# user names, notes, firmware bytes, or disk contents.
#
# Run once on each verified target and capture stdout in a private file:
#   sudo bash production-census.sh moon
#   sudo bash production-census.sh doubu1
set -Eeuo pipefail
umask 077

readonly EXPECTED_MAIN=48b5590cadd23375e7c94631b277669144c8b98e
readonly EXPECTED_MOON_SHORT=moon
readonly EXPECTED_MOON_IPS='192.168.1.203 10.0.0.3'
readonly EXPECTED_PROXY_SHORT=doubu1

usage() {
  echo "Usage: sudo bash production-census.sh moon|doubu1" >&2
  exit 2
}

[[ $# == 1 && ( $1 == moon || $1 == doubu1 ) ]] || usage
[[ $EUID == 0 ]] || { echo "Run the census with sudo." >&2; exit 2; }

need() {
  command -v "$1" >/dev/null 2>&1 || {
    echo "Required command is missing: $1" >&2
    exit 1
  }
}

section() { printf '\n## %s\n' "$1"; }

short_host=$(hostname -s | tr '[:upper:]' '[:lower:]')
case $1 in
  moon)
    [[ $short_host == "$EXPECTED_MOON_SHORT" ]] || {
      echo "Target mismatch: expected host moon, found $short_host." >&2
      exit 1
    }
    need ip
    host_addresses=$(ip -o -4 addr show | awk '{sub(/\/.*/, "", $4); print $4}')
    matched_address=
    for expected in $EXPECTED_MOON_IPS; do
      if grep -Fxq "$expected" <<<"$host_addresses"; then
        matched_address+="${matched_address:+,}$expected"
      fi
    done
    [[ -n $matched_address ]] || {
      echo "Target mismatch: moon must own 192.168.1.203 or WireGuard 10.0.0.3." >&2
      exit 1
    }
    ;;
  doubu1)
    [[ $short_host == "$EXPECTED_PROXY_SHORT" ]] || {
      echo "Target mismatch: expected host doubu1, found $short_host." >&2
      exit 1
    }
    ;;
esac

section "Verified census target"
printf 'requested_target=%s\n' "$1"
printf 'hostname=%s\n' "$(hostname -f 2>/dev/null || hostname)"
printf 'hostname_short=%s\n' "$short_host"
printf 'utc=%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
if [[ $1 == moon ]]; then
  printf 'matched_expected_address=%s\n' "$matched_address"
  printf 'known_main_baseline=%s\n' "$EXPECTED_MAIN"
fi

if [[ $1 == moon ]]; then
  root=/opt/emucat
  ctl=$root/tooling/bin/emucatctl
  [[ -x $ctl ]] || { echo "Installed emucatctl not found at $ctl." >&2; exit 1; }
  for command in docker git stat find timeout du df awk grep sed sort wc; do need "$command"; done

  section "Installed and running application release"
  "$ctl" status --json
  "$ctl" check

  section "Local release mirror refs"
  if [[ -f $root/repo.git/HEAD ]]; then
    git --git-dir="$root/repo.git" for-each-ref \
      --format='%(refname:short) %(objectname)' refs/heads
  else
    echo "Bare mirror missing."
  fi

  section "Non-secret application settings"
  app_env=$root/config/app.env
  if [[ -r $app_env ]]; then
    grep -E '^(PUBLIC_ORIGIN|BROWSER_RUNTIME_ORIGIN|BROWSER_CONSTRUCTION_RUNTIME_ORIGIN|BROWSER_EMULATION_ENABLED|BROWSER_SERVER_PERSISTENCE_ENABLED|FIRMWARE_LIBRARY_ENABLED|HARDWARE_CONFIGURATION_ENABLED|GENERATED_BROWSER_EXECUTION_ENABLED|BROWSER_RUNTIME_PROTOCOL|BROWSER_SOFTWARE_LIBRARY_PATH)=' "$app_env" ||
      echo "No matching non-secret settings are explicitly set."
  else
    echo "Application environment file is not readable."
  fi

  deploy_env=$root/config/deploy.env
  [[ -r $deploy_env ]] || { echo "Deployment environment file is not readable." >&2; exit 1; }
  deploy_value() {
    awk -F= -v key="$1" '$1 == key {sub(/^[^=]*=/, ""); print; exit}' "$deploy_env"
  }
  project=$(deploy_value EMUCAT_PROJECT)
  project=${project:-emucat}
  [[ $project =~ ^[A-Za-z0-9][A-Za-z0-9_-]*$ ]] || {
    echo "EMUCAT_PROJECT is not a plain Compose project name; refusing to guess." >&2
    exit 1
  }
  software_library=$(deploy_value EMUCAT_SOFTWARE_LIBRARY_DIR)
  software_library=${software_library:-$root/software-library}
  firmware_inbox=$(deploy_value EMUCAT_FIRMWARE_STAGING_DIR)
  firmware_inbox=${firmware_inbox:-$root/firmware-inbox}
  for path in "$software_library" "$firmware_inbox"; do
    [[ $path =~ ^/[A-Za-z0-9._/@+-]+$ && $path != *..* ]] || {
      echo "A configured data path is not a plain absolute path; refusing to inspect it." >&2
      exit 1
    }
  done

  section "Running API database and migration checksums"
  mapfile -t api_ids < <(docker ps \
    --filter "label=com.docker.compose.project=$project" \
    --filter 'label=com.docker.compose.service=api' --format '{{.ID}}')
  [[ ${#api_ids[@]} == 1 ]] || {
    echo "Expected exactly one running API container for Compose project $project; found ${#api_ids[@]}." >&2
    exit 1
  }
  api_id=${api_ids[0]}

  section "Catalog snapshot: emucatctl export-browser-construction when supported"
  if "$ctl" help 2>&1 | grep -Fq 'export-browser-construction'; then
    catalog_snapshot=$("$ctl" export-browser-construction) || {
      echo "The installed exporter is present but failed; refusing to substitute an incomplete catalog." >&2
      exit 1
    }
    printf '%s' "$catalog_snapshot" |
      docker exec -i "$api_id" node --input-type=module -e '
        let text = "";
        for await (const chunk of process.stdin) text += chunk;
        const source = JSON.parse(text);
        const snapshot = {
          format: source.format,
          version: source.version,
          sourceSnapshotSha256: source.snapshotSha256,
          imports: source.imports,
          tuples: source.tuples.map(({ sourceRoot, ...tuple }) => tuple),
          memberships: source.memberships,
          firmware: source.firmware,
          disks: source.disks,
          redactions: ["tuple sourceRoot paths"]
        };
        console.log(JSON.stringify(snapshot, null, 2));
      '
  else
    echo "Exporter is unavailable on this installed tooling; bounded, schema-detected SQL inventory follows."
  fi

  section "Read-only database census"
  docker exec -i "$api_id" node --input-type=module <<'NODE'
import mysql from "mysql2/promise";

const rowLimit = 20000;
const connection = await mysql.createConnection({
  host: process.env.DB_HOST,
  port: Number(process.env.DB_PORT || 3306),
  database: process.env.DB_NAME,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD
});

const output = {};
const tables = new Set();
const columns = new Map();
const present = (table, required = []) =>
  tables.has(table) && required.every((column) => columns.get(table)?.has(column));
const query = async (label, table, required, sql) => {
  if (!tables.has(table)) {
    output[label] = { available: false };
    return;
  }
  const missing = required.filter((column) => !columns.get(table)?.has(column));
  if (missing.length) {
    output[label] = { available: true, incompleteSchema: missing };
    return;
  }
  const [[countRow]] = await connection.query(`SELECT COUNT(*) AS count FROM \`${table}\``);
  const [rows] = await connection.query(`${sql} LIMIT ${rowLimit}`);
  output[label] = {
    available: true,
    count: Number(countRow.count),
    truncated: Number(countRow.count) > rows.length,
    rows
  };
};
const aggregate = async (label, table, required, sql) => {
  if (!tables.has(table)) {
    output[label] = { available: false };
    return;
  }
  const missing = required.filter((column) => !columns.get(table)?.has(column));
  if (missing.length) {
    output[label] = { available: true, incompleteSchema: missing };
    return;
  }
  const [rows] = await connection.query(sql);
  output[label] = { available: true, rows };
};

try {
  await connection.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
  await connection.query("START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY");
  const [serverRows] = await connection.query(
    "SELECT VERSION() AS version, DATABASE() AS schemaName"
  );
  const [tableRows] = await connection.query(
    "SELECT TABLE_NAME AS tableName FROM information_schema.tables " +
    "WHERE TABLE_SCHEMA = DATABASE() AND TABLE_TYPE = 'BASE TABLE' ORDER BY TABLE_NAME"
  );
  const [columnRows] = await connection.query(
    "SELECT TABLE_NAME AS tableName, COLUMN_NAME AS columnName " +
    "FROM information_schema.columns WHERE TABLE_SCHEMA = DATABASE()"
  );
  for (const { tableName } of tableRows) tables.add(tableName);
  for (const { tableName, columnName } of columnRows) {
    if (!columns.has(tableName)) columns.set(tableName, new Set());
    columns.get(tableName).add(columnName);
  }
  output.database = { server: serverRows[0], tableCount: tables.size };
  await query(
    "migrationChecksums",
    "schema_migrations",
    ["version", "checksum", "finished_at"],
    "SELECT version, checksum, finished_at FROM schema_migrations ORDER BY version"
  );
  const [sizeRows] = await connection.query(
    "SELECT COALESCE(SUM(data_length + index_length), 0) AS bytes " +
    "FROM information_schema.tables WHERE table_schema = DATABASE()"
  );
  output.database.databaseBytes = sizeRows[0].bytes;

  await query(
    "hardwareProfiles",
    "browser_hardware_profiles",
    ["id", "package_sha256", "family", "evidence"],
    "SELECT id, package_sha256 AS packageSha256, family, " +
      "LOWER(SHA2(CAST(evidence AS BINARY), 256)) AS evidenceSha256 " +
      "FROM browser_hardware_profiles ORDER BY id"
  );
  await query(
    "hardwareRevisions",
    "browser_hardware_revisions",
    ["profile_id", "revision", "state", "default_tuple_id"],
    "SELECT profile_id AS profileId, revision, state, default_tuple_id AS defaultTupleId " +
      "FROM browser_hardware_revisions ORDER BY profile_id, revision"
  );
  await query(
    "hardwareMemberships",
    "browser_hardware_revision_tuples",
    ["profile_id", "revision", "tuple_id"],
    "SELECT profile_id AS profileId, revision, tuple_id AS tupleId " +
      "FROM browser_hardware_revision_tuples ORDER BY profile_id, revision, tuple_id"
  );
  await query(
    "diskTemplates",
    "browser_disk_templates",
    ["id", "package_sha256", "controller", "drive_type", "cylinders", "heads",
      "sectors_per_track", "bytes_per_sector", "logical_bytes", "retired"],
    "SELECT id, package_sha256 AS packageSha256, controller, drive_type AS driveType, " +
      "cylinders, heads, sectors_per_track AS sectorsPerTrack, bytes_per_sector AS bytesPerSector, " +
      "logical_bytes AS logicalBytes, retired FROM browser_disk_templates ORDER BY id"
  );
  await query(
    "constructionDefinitions",
    "browser_machine_construction_definitions",
    ["definition_digest", "schema_version", "engine_revision", "compiler_version", "canonical_content"],
    "SELECT LOWER(HEX(definition_digest)) AS definitionDigest, schema_version AS schemaVersion, " +
      "engine_revision AS engineRevision, compiler_version AS compilerVersion, " +
      "OCTET_LENGTH(canonical_content) AS canonicalBytes FROM browser_machine_construction_definitions " +
      "ORDER BY definition_digest"
  );
  await query(
    "constructionImports",
    "browser_machine_construction_imports",
    ["package_digest", "source_revision", "compiler_version"],
    "SELECT LOWER(HEX(package_digest)) AS packageDigest, source_revision AS sourceRevision, " +
      "compiler_version AS compilerVersion FROM browser_machine_construction_imports ORDER BY package_digest"
  );
  await query(
    "constructionMemberships",
    "browser_hardware_membership_construction",
    ["profile_id", "revision", "tuple_id", "definition_digest", "package_digest"],
    "SELECT profile_id AS profileId, revision, tuple_id AS tupleId, " +
      "LOWER(HEX(definition_digest)) AS definitionDigest, LOWER(HEX(package_digest)) AS packageDigest " +
      "FROM browser_hardware_membership_construction ORDER BY profile_id, revision, tuple_id"
  );
  await query(
    "constructionFirmwareUses",
    "browser_hardware_construction_asset_uses",
    ["profile_id", "revision", "tuple_id", "definition_digest", "use_id", "firmware_id",
      "original_sha256", "decoded_sha256", "decoded_bytes"],
    "SELECT profile_id AS profileId, revision, tuple_id AS tupleId, " +
      "LOWER(HEX(definition_digest)) AS definitionDigest, use_id AS useId, firmware_id AS firmwareId, " +
      "LOWER(HEX(original_sha256)) AS originalSha256, LOWER(HEX(decoded_sha256)) AS decodedSha256, " +
      "decoded_bytes AS decodedBytes FROM browser_hardware_construction_asset_uses " +
      "ORDER BY profile_id, revision, tuple_id, use_id"
  );
  await query(
    "hardwareQualifications",
    "browser_hardware_qualification_reviews",
    ["id", "tuple_id", "previous_status", "qualification", "evidence_kind", "reviewed_at"],
    "SELECT tuple_id AS tupleId, previous_status AS previousStatus, qualification, evidence_kind AS evidenceKind, " +
      "reviewed_at AS reviewedAt FROM browser_hardware_qualification_reviews ORDER BY id"
  );
  await query(
    "constructionQualifications",
    "browser_construction_qualification_reviews",
    ["id", "profile_id", "revision", "tuple_id", "definition_digest", "archive_digest",
      "capability_digest", "qualification", "evidence_kind"],
    "SELECT profile_id AS profileId, revision, tuple_id AS tupleId, " +
      "LOWER(HEX(definition_digest)) AS definitionDigest, LOWER(HEX(archive_digest)) AS archiveDigest, " +
      "LOWER(HEX(capability_digest)) AS capabilityDigest, qualification, evidence_kind AS evidenceKind " +
      "FROM browser_construction_qualification_reviews ORDER BY id"
  );
  await query(
    "firmwareAssets",
    "firmware_library_assets",
    ["id", "state", "decoded_sha256", "decoded_bytes", "revision"],
    "SELECT id, state, decoded_sha256 AS decodedSha256, decoded_bytes AS decodedBytes, revision " +
      "FROM firmware_library_assets ORDER BY id"
  );
  await query(
    "firmwareRepresentations",
    "firmware_library_representations",
    ["asset_id", "original_sha256", "format", "original_bytes"],
    "SELECT asset_id AS assetId, original_sha256 AS originalSha256, format, " +
      "original_bytes AS originalBytes FROM firmware_library_representations " +
      "ORDER BY asset_id, original_sha256, format"
  );
  await query(
    "firmwareSources",
    "firmware_library_sources",
    ["id", "asset_id", "original_sha256", "format"],
    "SELECT id AS sourceId, asset_id AS assetId, original_sha256 AS originalSha256, format " +
      "FROM firmware_library_sources ORDER BY asset_id, id"
  );
  await query(
    "browserVmIdentities",
    "browser_vms",
    ["emulator_type", "vm_name", "storage_id"],
    "SELECT emulator_type AS emulatorType, " +
      "LOWER(SHA2(CONCAT(emulator_type, '/', vm_name), 256)) AS vmKeySha256, " +
      "storage_id AS storageId FROM browser_vms ORDER BY vmKeySha256"
  );
  await query(
    "referenceBindings",
    "browser_reference_bindings",
    ["emulator_type", "vm_name", "package_sha256", "bios_sha256", "cga_sha256", "install_sha256"],
    "SELECT LOWER(SHA2(CONCAT(b.emulator_type, '/', b.vm_name), 256)) AS vmKeySha256, " +
      "package_sha256 AS packageSha256, bios_sha256 AS biosSha256, cga_sha256 AS cgaSha256, " +
      "install_sha256 AS installSha256 FROM browser_reference_bindings b ORDER BY vmKeySha256"
  );
  await query(
    "hardwareVmBindings",
    "browser_vm_hardware",
    ["emulator_type", "vm_name", "profile_id", "revision", "tuple_id",
      "disk_template_id", "creation_sha256"],
    "SELECT LOWER(SHA2(CONCAT(emulator_type, '/', vm_name), 256)) AS vmKeySha256, " +
      "profile_id AS profileId, revision, tuple_id AS tupleId, disk_template_id AS diskTemplateId, " +
      "creation_sha256 AS creationSha256 FROM browser_vm_hardware ORDER BY vmKeySha256"
  );
  await query(
    "constructionVmBindings",
    "browser_vm_construction_binding",
    ["emulator_type", "vm_name", "profile_id", "revision", "tuple_id", "definition_digest"],
    "SELECT LOWER(SHA2(CONCAT(emulator_type, '/', vm_name), 256)) AS vmKeySha256, " +
      "profile_id AS profileId, revision, tuple_id AS tupleId, " +
      "LOWER(HEX(definition_digest)) AS definitionDigest FROM browser_vm_construction_binding " +
      "ORDER BY vmKeySha256"
  );
  await query(
    "generatedVmBindings",
    "browser_generated_vm_bindings",
    ["emulator_type", "vm_name", "definition_digest", "blank_disk", "creation_sha256"],
    "SELECT LOWER(SHA2(CONCAT(emulator_type, '/', vm_name), 256)) AS vmKeySha256, " +
      "LOWER(HEX(definition_digest)) AS definitionDigest, blank_disk AS blankDisk, " +
      "creation_sha256 AS creationSha256 " +
      "FROM browser_generated_vm_bindings ORDER BY vmKeySha256"
  );
  await query(
    "generatedHardwareRevisions",
    "browser_generated_hardware_revisions",
    ["vm_id", "revision", "definition_digest", "disk_attached"],
    "SELECT LOWER(SHA2(CAST(vm_id AS CHAR), 256)) AS vmStorageKeySha256, revision, " +
      "definition_digest AS definitionDigest, disk_attached AS diskAttached " +
      "FROM browser_generated_hardware_revisions ORDER BY vmStorageKeySha256, revision"
  );
  await query(
    "nvramMetadata",
    "browser_nvram",
    ["vm_id", "definition_digest", "codec", "target", "record"],
    "SELECT LOWER(SHA2(CAST(vm_id AS CHAR), 256)) AS vmStorageKeySha256, " +
      "LOWER(HEX(definition_digest)) AS definitionDigest, codec, OCTET_LENGTH(target) AS targetBytes, " +
      "IF(record IS NULL, NULL, OCTET_LENGTH(record)) AS recordBytes " +
      "FROM browser_nvram ORDER BY vmStorageKeySha256"
  );
  await query(
    "customPresetRevisions",
    "hardware_user_preset_revisions",
    ["preset_id", "revision", "construction_digest"],
    "SELECT LOWER(SHA2(CAST(preset_id AS CHAR), 256)) AS presetKeySha256, revision, " +
      "construction_digest AS constructionDigest FROM hardware_user_preset_revisions " +
      "ORDER BY presetKeySha256, revision"
  );

  await aggregate(
    "persistentUsers",
    "users",
    ["id", "role"],
    "SELECT role, COUNT(*) AS count FROM users GROUP BY role ORDER BY role"
  );
  await aggregate(
    "persistentNativeAndBrowserVms",
    "virtual_machines",
    ["execution_model", "emulator_type"],
    "SELECT execution_model AS executionModel, emulator_type AS emulatorType, COUNT(*) AS count " +
      "FROM virtual_machines GROUP BY execution_model, emulator_type ORDER BY execution_model, emulator_type"
  );
  await aggregate(
    "persistentVmArchives",
    "vm_versions",
    ["emulator_type", "kind", "archive_size_bytes"],
    "SELECT emulator_type AS emulatorType, kind, COUNT(*) AS count, " +
      "COALESCE(SUM(archive_size_bytes), 0) AS archiveBytes FROM vm_versions " +
      "GROUP BY emulator_type, kind ORDER BY emulator_type, kind"
  );
  await aggregate(
    "persistentScreenshots",
    "vm_media",
    ["emulator_type", "visibility", "original_size_bytes"],
    "SELECT emulator_type AS emulatorType, visibility, COUNT(*) AS count, " +
      "COALESCE(SUM(original_size_bytes), 0) AS originalBytes FROM vm_media " +
      "GROUP BY emulator_type, visibility ORDER BY emulator_type, visibility"
  );
  await aggregate(
    "persistentBrowserMedia",
    "browser_server_media",
    ["kind", "byte_length"],
    "SELECT kind, COUNT(*) AS count, " +
      "COALESCE(SUM(byte_length), 0) AS publishedBytes FROM browser_server_media " +
      "GROUP BY kind ORDER BY kind"
  );
  await aggregate(
    "persistentNvram",
    "browser_nvram",
    ["target", "record"],
    "SELECT COUNT(*) AS count, COALESCE(SUM(OCTET_LENGTH(target)), 0) AS targetBytes, " +
      "COALESCE(SUM(OCTET_LENGTH(record)), 0) AS recordBytes FROM browser_nvram"
  );
  await aggregate(
    "persistentRepositories",
    "repositories",
    ["id"],
    "SELECT COUNT(*) AS count FROM repositories"
  );
  await aggregate(
    "persistentAgentCount",
    "agents",
    ["id"],
    "SELECT COUNT(*) AS count FROM agents"
  );

  const legacyTables = ["browser_software_records", "browser_software_assets", "browser_software_set_items"];
  output.legacyDatabaseSoftwareLibrary = {
    schemaTablesPresent: legacyTables.filter((table) => tables.has(table)),
    tablesAbsentAfterFilesystemMigration: legacyTables.every((table) => !tables.has(table))
  };
  if (present("browser_software_records", ["kind", "status"]) &&
      present("browser_software_assets", ["size_bytes"])) {
    const [records] = await connection.query(
      "SELECT kind, status, COUNT(*) AS count FROM browser_software_records " +
      "GROUP BY kind, status ORDER BY kind, status"
    );
    const [[assets]] = await connection.query(
      "SELECT COUNT(*) AS count, COALESCE(SUM(size_bytes), 0) AS bytes " +
      "FROM browser_software_assets"
    );
    output.legacyDatabaseSoftwareLibrary.recordsByKindAndStatus = records;
    output.legacyDatabaseSoftwareLibrary.assets = assets;
  } else {
    output.legacyDatabaseSoftwareLibrary.recordsByKindAndStatus = [];
    output.legacyDatabaseSoftwareLibrary.assets = { count: 0, bytes: 0 };
  }
  if (present("browser_software_locations", ["id"])) {
    const [[locations]] = await connection.query(
      "SELECT COUNT(*) AS count FROM browser_software_locations"
    );
    output.filesystemSoftwareLibraryLocations = locations;
  } else {
    output.filesystemSoftwareLibraryLocations = { available: false };
  }

  await connection.commit();
  console.log(JSON.stringify(output, null, 2));
} catch (error) {
  await connection.rollback();
  console.error("Read-only census query failed; no data was written.");
  process.exitCode = 1;
} finally {
  await connection.end();
}
NODE

  section "Filesystem metadata, mounts and capacity"
  paths=(
    "$root" "$root/backups" "$root/data/media" "$root/data/notes"
    "$root/data/browser-media" "$software_library" "$firmware_inbox"
    "$root/state/browser-runtimes"
  )
  df_paths=()
  for path in "${paths[@]}"; do
    if [[ -e $path ]]; then
      printf '\npath=%s\n' "$path"
      stat -c 'owner=%U:%G uid=%u gid=%g mode=%a type=%F' -- "$path"
      findmnt -T "$path" -n -o TARGET,FSTYPE 2>/dev/null || true
      if [[ -d $path ]]; then
        printf 'files_at_depth_2='
        find "$path" -xdev -maxdepth 2 -type f -printf . 2>/dev/null | wc -c
        printf 'bytes='
        timeout 30s du -sx --block-size=1 -- "$path" 2>/dev/null | awk '{print $1}' ||
          echo "unavailable_or_timed_out"
      fi
      df_paths+=("$path")
    else
      printf '\npath=%s\nmissing\n' "$path"
    fi
  done
  df -B1 -- "${df_paths[@]}"

  section "Runtime cache digest directory names"
  runtime_cache=$root/state/browser-runtimes
  if [[ -d $runtime_cache ]]; then
    find "$runtime_cache" -mindepth 1 -maxdepth 1 -type d -printf '%f\n' | sort
  else
    echo "Runtime cache directory missing."
  fi
  exit 0
fi

need nginx
section "Nginx syntax validation and EmuCat virtual hosts"
nginx -t

# Read only the three named EmuCat virtual hosts, inherited HTTP directives, and used upstreams.
# Credential headers, key material, unrelated vhosts and unrelated upstreams are omitted.
nginx -T 2>/dev/null | awk '
  function structural(text, copy) {
    copy = text
    sub(/[[:space:]]*#.*/, "", copy)
    gsub(/"[^"]*"/, "", copy)
    return copy
  }
  function braces(text, copy, opens, closes) {
    copy = structural(text)
    opens = gsub(/\{/, "", copy)
    closes = gsub(/\}/, "", copy)
    return opens - closes
  }
  { all[NR] = $0; total = NR }
  END {
    in_server = 0
    for (n = 1; n <= total; n++) {
      line = all[n]
      shape = structural(line)
      if (shape ~ /^[[:space:]]*server[[:space:]]*\{/) {
        in_server = 1
        depth = 0
        count = 0
        matched = 0
        delete block
      }
      if (in_server) {
        block[++count] = line
        if (line ~ /server_name/) {
          if (line ~ /emucat[.]dfri[.]info/) seen_app = 1
          if (line ~ /emucat-runtime[.]dfri[.]info/) seen_abi2 = 1
          if (line ~ /emucat-runtime-abi3[.]dfri[.]info/) seen_abi3 = 1
          if (line ~ /(emucat[.]dfri[.]info|emucat-runtime[.]dfri[.]info|emucat-runtime-abi3[.]dfri[.]info)/)
            matched = 1
        }
        depth += braces(line)
        if (depth <= 0) {
          if (matched) {
            host_count++
            host_size[host_count] = count
            for (i = 1; i <= count; i++) {
              host_block[host_count, i] = block[i]
              if (block[i] ~ /^[[:space:]]*proxy_pass[[:space:]]+/ &&
                  match(block[i], /https?:\/\/[A-Za-z0-9._-]+/)) {
                target = substr(block[i], RSTART, RLENGTH)
                sub(/^https?:\/\//, "", target)
                if (target !~ /^[0-9]/) used_upstream[target] = 1
              }
            }
          }
          in_server = 0
        }
      }
    }

    print "## inherited_http_directives"
    in_http = 0
    http_depth = 0
    for (n = 1; n <= total; n++) {
      line = all[n]
      shape = structural(line)
      if (shape ~ /^[[:space:]]*http[[:space:]]*\{/) {
        in_http = 1
        http_depth = 0
      }
      if (in_http && http_depth == 1) {
        if (line ~ /^[[:space:]]*(client_max_body_size|client_body_timeout|send_timeout|proxy_connect_timeout|proxy_read_timeout|proxy_send_timeout|proxy_buffering|proxy_request_buffering|ssl_protocols|ssl_ciphers|ssl_prefer_server_ciphers|ssl_session_tickets)[[:space:]]/)
          print line
        else if (line ~ /^[[:space:]]*add_header[[:space:]]/ &&
                 line ~ /(Content-Security-Policy|X-Content-Type-Options|X-Frame-Options|Referrer-Policy|Cache-Control)/)
          print line
        else if (line ~ /^[[:space:]]*proxy_set_header[[:space:]]+(Host|X-Forwarded-Proto|X-Forwarded-For|X-Real-IP|Upgrade|Connection)[[:space:]]/)
          print line
      }
      if (in_http) {
        http_depth += braces(line)
        if (http_depth <= 0) in_http = 0
      }
    }

    print "## emucat_vhosts"
    if (!host_count) print "No server blocks for the three expected production domains were found."
    for (h = 1; h <= host_count; h++) {
      print "-- vhost " h " --"
      for (i = 1; i <= host_size[h]; i++) {
        line = host_block[h, i]
        if (line ~ /^[[:space:]]*(listen|server_name|location|limit_except|allow|deny|root|alias|try_files|proxy_pass|proxy_redirect|proxy_buffering|proxy_request_buffering|client_max_body_size|client_body_timeout|send_timeout|proxy_connect_timeout|proxy_read_timeout|proxy_send_timeout|ssl_protocols|ssl_ciphers|ssl_prefer_server_ciphers|ssl_session_tickets)[[:space:]]/)
          print line
        else if (line ~ /^[[:space:]]*ssl_certificate[[:space:]]/)
          print "  tls_certificate configured"
        else if (line ~ /^[[:space:]]*ssl_certificate_key[[:space:]]/)
          print "  tls_private_key configured"
        else if (line ~ /^[[:space:]]*add_header[[:space:]]/ &&
                 line ~ /(Content-Security-Policy|X-Content-Type-Options|X-Frame-Options|Referrer-Policy|Cache-Control)/)
          print line
        else if (line ~ /^[[:space:]]*proxy_set_header[[:space:]]+(Host|X-Forwarded-Proto|X-Forwarded-For|X-Real-IP|Upgrade|Connection)[[:space:]]/)
          print line
        else if (line ~ /^[[:space:]]*(proxy_hide_header|proxy_pass_header)[[:space:]]/ &&
                 line ~ /(Cookie|Set-Cookie)/)
          print line
        else if (line ~ /^[[:space:]]*if[[:space:]]/ && line ~ /(maintenance|503)/) {
          maintenance_found = 1
          print line
        }
        else if (line ~ /^[[:space:]]*return[[:space:]]/ && line ~ /(maintenance|503)/) {
          maintenance_found = 1
          print line
        }
        else if (line ~ /(sha256|digest|pcx86-emucat|immutable|runtime[.]html)/)
          print line
      }
    }

    print "## emucat_upstreams"
    in_upstream = 0
    for (n = 1; n <= total; n++) {
      line = all[n]
      shape = structural(line)
      if (shape ~ /^[[:space:]]*upstream[[:space:]]+[A-Za-z0-9_-]+[[:space:]]*\{/) {
        name = shape
        sub(/^[[:space:]]*upstream[[:space:]]+/, "", name)
        sub(/[[:space:]]*\{.*/, "", name)
        in_upstream = 1
        depth = 0
        matched = used_upstream[name]
        if (matched) print "-- upstream " name " --"
      }
      if (in_upstream) {
        depth += braces(line)
        if (matched && line ~ /^[[:space:]]*(server|keepalive|zone|least_conn|ip_hash)[[:space:]]/)
          print line
        if (depth <= 0) in_upstream = 0
      }
    }
    print "## maintenance_gate"
    if (!maintenance_found) print "No maintenance directive detected in the selected vhosts."
    print "## expected_domain_presence"
    if (!seen_app) print "missing emucat.dfri.info"
    if (!seen_abi2) print "missing emucat-runtime.dfri.info"
    if (!seen_abi3) print "missing emucat-runtime-abi3.dfri.info"
  }
' | sed -E 's#([Pp]roxy-[Ss]et-[Hh]eader[[:space:]]+)(Authorization|Cookie|Set-Cookie)([[:space:]]+).*#\1\2 [value redacted]#'
