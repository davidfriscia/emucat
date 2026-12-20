# Loaded by emucatctl. Managed releases use the existing update's lock, build and activation.

deployment_helper() { node "$TOOLING_DIR/bin/deployment.mjs" "$@"; }

fail_private_package() {
  local status=$1 category=$2 invalid_message=$3
  # deployment.mjs uses exit 2 for input/output failures, 1 for invalid package data.
  if [[ $status == 2 ]]; then
    fail "${category}_io" "Could not read or stage the private package; see the I/O diagnostic"
  fi
  fail "${category}_invalid" "$invalid_message"
}

verify_qualification_input() {
  local invalid_message=$1; shift
  deployment_helper "$@" ||
    fail_private_package "$?" qualification_package "$invalid_message"
}

forward_update() {
  local -a args=()
  local input='' firmware_input='' cumulative_input='' arg helper
  while (($#)); do
    arg=$1; shift
    if [[ $arg == --qualification-package && $# -gt 0 && $1 == /* ]]; then
      input=$1; shift
      args+=(--qualification-package /dev/fd/8)
    elif [[ $arg == --firmware-bundle && $# -gt 0 && $1 == /* ]]; then
      firmware_input=$1; shift
      args+=(--firmware-bundle /dev/fd/7)
    elif [[ $arg == --cumulative-bundle && $# -gt 0 && $1 == /* ]]; then
      cumulative_input=$1; shift
      args+=(--cumulative-bundle /dev/fd/6)
    else
      args+=("$arg")
    fi
  done
  if [[ -n $firmware_input ]]; then
    helper=$(dirname -- "$(readlink -f -- "$TOOLING/bin/emucatctl")")/deployment.mjs
    if [[ -n ${SUDO_USER:-} ]]; then
      exec 7< <(runuser -u "$SUDO_USER" -- node "$helper" input "$firmware_input")
    else
      exec 7< <(deployment_helper input "$firmware_input")
    fi
  fi
  if [[ -n $cumulative_input ]]; then
    helper=$(dirname -- "$(readlink -f -- "$TOOLING/bin/emucatctl")")/deployment.mjs
    if [[ -n ${SUDO_USER:-} ]]; then
      exec 6< <(runuser -u "$SUDO_USER" -- node "$helper" input "$cumulative_input" cumulative)
    else
      exec 6< <(deployment_helper input "$cumulative_input" cumulative)
    fi
  fi
  if [[ -n $input ]]; then
    # Read as the invoking owner, never lend root's file access to a package path.
    helper=$(dirname -- "$(readlink -f -- "$TOOLING/bin/emucatctl")")/deployment.mjs
    if [[ -n ${SUDO_USER:-} ]]; then
      exec 8< <(runuser -u "$SUDO_USER" -- node "$helper" input "$input")
    else
      exec 8< <(deployment_helper input "$input")
    fi
  fi
  cd /
  exec runuser -u "$EMUCAT_DEPLOY_USER" -- env HOME="$DEPLOY_HOME" \
    EMUCAT_DEPLOY_CONFIG="$CONFIG_PATH" "$TOOLING/bin/emucatctl" update "${args[@]}"
}

approved_fetch() {
  git_repo config remote.origin.url "$EMUCAT_GIT_URL" &&
    git_repo fetch --no-tags --prune --quiet origin \
      "+refs/heads/$EMUCAT_BRANCH:refs/remotes/origin/$EMUCAT_BRANCH" &&
    git_repo rev-parse --verify --quiet "refs/remotes/origin/$EMUCAT_BRANCH^{commit}"
}

root_update() (
  local expect='' arg tree target staged selected link provision old
  while (($#)); do
    arg=$1; shift
    if [[ $arg == --expect ]]; then expect=${1:-}; break; fi
  done
  [[ $expect =~ $COMMIT_RE ]] || abort "owner update requires --expect with the approved full commit ID"
  as_deploy() { runuser -u "$EMUCAT_DEPLOY_USER" -- env HOME="$DEPLOY_HOME" "$@"; }
  git_repo() {
    local ssh='ssh -o BatchMode=yes'
    if [[ -n $EMUCAT_GIT_SSH_KEY ]]; then
      ssh="ssh -i $EMUCAT_GIT_SSH_KEY -o IdentitiesOnly=yes -o BatchMode=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile=$KNOWN_HOSTS"
    fi
    as_deploy env GIT_TERMINAL_PROMPT=0 GIT_SSH_COMMAND="$ssh" git -C "$REPO" "$@"
  }
  # The deployment account owns the existing lock; opening it here must not create a root-owned file.
  as_deploy bash -c 'umask 027; : >>"$1"' bash "$LOCK_FILE"
  acquire_lock || exit "$EXIT_BUSY"
  target=$(approved_fetch) || abort "cannot fetch the configured branch"
  [[ $target == "$expect" ]] || abort "configured branch head does not match the approved commit"
  tree=$(git_repo rev-parse "$target:deploy/bin") || abort "target has no CLI bundle"
  [[ $tree =~ $COMMIT_RE ]] || abort "invalid CLI tree identity"
  if declare -F prepare_software_library >/dev/null &&
    git_repo cat-file -e "$target:apps/api/migrations/0034_browser_software_filesystem.sql" 2>/dev/null; then
    provision=no
    old=$(current_commit)
    if [[ -z $old ]] || ! grep -Fxq 0034_browser_software_filesystem "$RELEASES/$old/migrations.txt"; then
      provision=yes
    fi
    prepare_software_library "$provision"
  fi
  selected=$TOOLING/cli/$tree
  if [[ ! -d $selected ]]; then
    install -d -m 0755 -- "$TOOLING/cli"
    staged=$(mktemp -d "$TOOLING/cli/.install.XXXXXXXX")
    trap '[[ -z ${staged:-} ]] || rm -rf -- "$staged"; [[ -z ${link:-} ]] || rm -f -- "$link"' EXIT
    local modes
    modes=$(git_repo ls-tree -r "$target" -- deploy/bin) || abort "cannot inspect CLI bundle"
    [[ -n $modes ]] && ! grep -qvE '^100(644|755) blob ' <<<"$modes" ||
      abort "CLI bundle contains a non-regular file"
    install -d -m 0755 -- "$staged/bin"
    git_repo archive "$target:deploy/bin" | tar -xf - -C "$staged/bin" --no-same-owner --no-same-permissions ||
      abort "cannot extract the approved CLI bundle"
    [[ -f $staged/bin/deployment.sh && -f $staged/bin/deployment.mjs ]] ||
      abort "target does not support managed updates"
    bash -n "$staged/bin/emucatctl" && bash -n "$staged/bin/deployment.sh" ||
      abort "approved CLI bundle is not valid Bash"
    chmod -R u=rwX,go=rX -- "$staged"
    chmod 0755 -- "$staged/bin/emucatctl"
    printf '%s\n' "$tree" >"$staged/cli-tree"
    chmod 0644 -- "$staged/cli-tree"
    mv -T -- "$staged" "$selected"
    staged=
  fi
  if [[ $(readlink -- "$TOOLING/bin/emucatctl" || true) != "$selected/bin/emucatctl" ]]; then
    link=$TOOLING/bin/.emucatctl.$$
    ln -s -- "$selected/bin/emucatctl" "$link"
    mv -Tf -- "$link" "$TOOLING/bin/emucatctl"
    link=
  fi
)

event_value() {
  awk -F '\t' -v key="$2" '$2 == key {value=$3} END {print value}' "$1"
}

deployment_check() {
  local status=$1
  shift
  emit check "$status" "$*"
  say "$status: $*"
}

managed_build() {
  if [[ -n $requested_operation ]]; then
    docker build "$@" </dev/null
  elif [[ -f $TOOLING/deployer/sanitize.js ]]; then
    local log=$OPERATIONS/$OPERATION_ID.log
    emit log "${log##*/}"
    docker build "$@" </dev/null 2>&1 | node --input-type=module -e '
      import { readFileSync } from "node:fs";
      import { pathToFileURL } from "node:url";
      const { createSanitizer, secretValues } = await import(pathToFileURL(process.argv[1]));
      const values = new Map(readFileSync(process.argv[2], "utf8").split(/\r?\n/)
        .filter((line) => /^[A-Z_][A-Z0-9_]*=/.test(line))
        .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]));
      const sanitize = createSanitizer(secretValues(values));
      const chunks = [];
      const limit = 4 * 1024 * 1024;
      let size = 0;
      for await (const chunk of process.stdin) {
        if (size < limit) chunks.push(chunk.subarray(0, limit - size));
        size += chunk.length;
      }
      console.log(sanitize(Buffer.concat(chunks).toString("utf8")));
      if (size > limit) console.log("Build log truncated");
    ' "$TOOLING/deployer/sanitize.js" "$EMUCAT_APP_ENV_FILE" >>"$log"
  else
    docker build --quiet "$@" </dev/null >/dev/null
  fi
}

record_verification_failure() {
  local component=$1 log='' details
  if [[ -s $OPERATIONS/$OPERATION_ID.log ]]; then log=$OPERATIONS/$OPERATION_ID.log; fi
  if ! details=$(deployment_helper verification-failure "$component" "$log"); then
    warn "Could not read structured verification diagnostics; see the build log"
    details=$(deployment_helper verification-failure "$component" '') || return 0
  fi
  emit verificationFailure "$details"
  say "Failed target: $component:verify"
  if [[ -n $log ]]; then say "Detailed log: $log"; fi
}

record_running_after_failure() {
  local installed api web
  installed=$(current_commit)
  emit installedCommit "$installed"
  # The target may not even have a Compose file yet. Inspect the existing project's live services.
  api=$(running_revision api "$installed")
  web=$(running_revision web "$installed")
  if [[ $api =~ $COMMIT_RE && $api == "$web" ]]; then
    emit runningCommit "$api"
    emit runningCommitStatus verified
  else
    emit runningCommit ''
    emit runningCommitStatus unknown
  fi
}

managed_init() {
  local current=$1 requested_operation=$2 descriptor=$3
  local tree host
  tree=$(git_repo rev-parse "$TARGET:deploy/bin")
  if [[ -f $TOOLING_DIR/cli-tree ]]; then
    [[ -r $TOOLING_DIR/cli-tree && $(<"$TOOLING_DIR/cli-tree") == "$tree" ]] ||
      fail tooling_update_required "Run the exact approved update with sudo to refresh the host CLI"
  elif [[ -n $current ]] && ! git_repo diff --quiet "$current" "$TARGET" -- deploy/bin; then
    fail tooling_update_required "Run the exact approved update with sudo to refresh the host CLI"
  fi
  [[ -n $expect ]] || fail approval_required "Managed updates require --expect with the approved commit"
  if [[ -n $current ]]; then
    git_repo merge-base --is-ancestor "$current" "$TARGET" ||
      fail unauthorized_target "The target does not descend from the installed release"
  fi
  host=$(hostname -s)
  case ${host^^} in
    MARS) [[ $EMUCAT_ENVIRONMENT == test && $EMUCAT_BRANCH == develop && -n $PUBLIC_ORIGIN ]] ||
      fail environment_mismatch "MARS requires the test policy and develop branch" ;;
    MOON) [[ $EMUCAT_ENVIRONMENT == production && $EMUCAT_BRANCH == main && -n $PUBLIC_ORIGIN ]] ||
      fail environment_mismatch "MOON requires the production policy and main branch" ;;
  esac
  [[ -z $PUBLIC_ORIGIN || $PUBLIC_ORIGIN =~ ^https://[a-z0-9.-]+(:[0-9]{1,5})?$ ]] ||
    fail configuration_invalid "PUBLIC_ORIGIN must be an HTTPS origin without credentials or a path"
  emit environment "$EMUCAT_ENVIRONMENT"
  emit hostname "$host"
  emit branch "$EMUCAT_BRANCH"
  emit operationId "$OPERATION_ID"
  deployment_check PASS "Host environment and approved branch tip"

  local durable=$STATE/deployment.pending
  if [[ -f $durable ]]; then
    local pending
    pending=$(<"$durable")
    [[ $pending =~ $UUID_RE && $resume == "$pending" ]] ||
      fail recovery_required "An incomplete deployment is recorded; resume operation $pending or use the recovery guide"
    RESUME_EVENTS=$OPERATIONS/$pending.events
    [[ $(event_value "$RESUME_EVENTS" target) == "$TARGET" ]] ||
      fail target_changed "Resume requires the same approved branch head"
    PREVIOUS_RELEASE=$(event_value "$RESUME_EVENTS" from)
    [[ $PREVIOUS_RELEASE =~ $COMMIT_RE && ( $current == "$PREVIOUS_RELEASE" || $current == "$TARGET" ) ]] ||
      fail recovery_required "Installed release does not match the interrupted operation"
    emit from "$PREVIOUS_RELEASE"
  elif [[ -n $resume ]]; then
    fail recovery_required "No matching incomplete deployment"
  fi

  local d=$DEPLOYMENT_TMP/descriptor.json
  if [[ -n $descriptor ]]; then
    printf '%s\n' "$descriptor" | write_atomic "$d"
    DESCRIPTOR=$d
    local info
    info=$(deployment_helper descriptor "$d") ||
      fail qualification_descriptor_invalid "Invalid release qualification descriptor"
    mapfile -t QUALIFICATION < <(printf '%s\n' "$info")
    local receipt=$RELEASES/$PREVIOUS_RELEASE/verified-release-qualification.json
    if [[ -n $PREVIOUS_RELEASE && -f $receipt ]] && cmp -s -- "$d" "$receipt" &&
      git_repo diff --quiet "$PREVIOUS_RELEASE" "$TARGET" -- deploy/browser-construction-runtime-pin.json; then
      if [[ -z $package ]]; then QUALIFICATION_REQUIRED=0; fi
    else
      QUALIFICATION_REQUIRED=1
    fi
    if [[ -n $package || -n $cumulative_bundle ]]; then QUALIFICATION_REQUIRED=1; fi
  elif [[ -n $package ]]; then
    fail qualification_descriptor_invalid "This release does not accept a qualification package"
  fi
  if [[ -n $cumulative_bundle && -z ${QUALIFICATION[0]:-} ]]; then
    fail cumulative_bundle_unapproved "This release does not approve a cumulative deployment bundle"
  fi
  if [[ -n ${QUALIFICATION[0]:-} && $QUALIFICATION_REQUIRED -eq 1 ]]; then
    local approved_cumulative approved_integration
    approved_cumulative=$(deployment_helper cumulative-approvals "$DESCRIPTOR") ||
      fail qualification_descriptor_invalid "Invalid cumulative bundle descriptor"
    approved_integration=$(deployment_helper integration-digest "$DESCRIPTOR") ||
      fail qualification_descriptor_invalid "Invalid integration bundle descriptor"
    if [[ -n $approved_cumulative && -z $cumulative_bundle ]]; then
      [[ $EMUCAT_ENVIRONMENT == test && -n $approved_integration ]] ||
        fail cumulative_bundle_required "This release requires its target-bound --cumulative-bundle"
    fi
  fi
  if [[ $QUALIFICATION_REQUIRED -eq 1 ]]; then
    [[ ( -n $package || -n $cumulative_bundle ) && -n $admin ]] ||
      fail qualification_package_required "Provide an approved private bundle and --admin USER; browser updates cannot publish private packages"
    [[ -n $PREVIOUS_RELEASE ]] ||
      fail qualification_catalog_mismatch "The approved package requires an installed catalog"
    [[ ! -e $CONFIG_DIR/browser-construction-runtime-pin.json &&
       ! -L $CONFIG_DIR/browser-construction-runtime-pin.json ]] ||
      fail qualification_runtime_override "Qualification deployment requires the tracked ABI 3 pin"
    [[ $BROWSER_CONSTRUCTION_RUNTIME_ORIGIN != '' && $BROWSER_EMULATION_ENABLED == true ]] ||
      fail qualification_runtime_inactive "Qualification deployment requires enabled browser emulation and an ABI 3 origin"
  fi
}

managed_plan() {
  local source=$1 old=$2 pin committed
  local migrations=("$source/apps/api/migrations/"*.sql)
  [[ ${#migrations[@]} -gt 0 ]] || fail schema_unknown "The target has no schema head"
  SCHEMA_EXPECTED=${migrations[-1]##*/}
  SCHEMA_EXPECTED=${SCHEMA_EXPECTED%.sql}
  [[ -n $SCHEMA_EXPECTED ]] || fail schema_unknown "The target has no schema head"
  if [[ -n $old ]]; then
    if [[ -n $RESUME_EVENTS ]]; then
      SCHEMA_BEFORE=$(event_value "$RESUME_EVENTS" schemaBefore)
    else
      local applied
      applied=$(applied_migrations) || fail schema_unknown "Cannot read the database schema"
      SCHEMA_BEFORE=$(tail -n 1 <<<"$applied")
      committed=$(tail -n 1 "$RELEASES/$old/migrations.txt")
      [[ $SCHEMA_BEFORE == "$committed" ]] ||
        fail schema_unknown "Database schema does not match the installed release"
    fi
  fi
  emit schemaBefore "${SCHEMA_BEFORE:-empty}"
  emit schemaExpected "$SCHEMA_EXPECTED"

  local migration='no' infrastructure='no' storage='no' agent='unchanged' abi2 abi3
  local software_library=no software_reset=no
  if [[ -f $source/apps/api/migrations/0034_browser_software_filesystem.sql ]]; then
    software_library=yes
    if [[ -n $old ]] && ! grep -Fxq 0034_browser_software_filesystem "$RELEASES/$old/migrations.txt"; then
      software_reset=yes
      storage=yes
    fi
  fi
  [[ -z $old || $SCHEMA_BEFORE == "$SCHEMA_EXPECTED" ]] || migration=yes
  if [[ -n $old ]]; then
    [[ -z $(git_repo diff --name-only --diff-filter=DMRTUXB "$old" "$TARGET" -- apps/api/migrations) ]] ||
      fail schema_changed "Applied migrations must not be modified, removed or renamed"
    git_repo diff --quiet "$old" "$TARGET" -- deploy/compose.yaml deploy/nginx deploy/docker deploy/systemd apps/deployer/src ||
      infrastructure=yes
    # Explicitly declared data-layout changes supplement the schema-based risk detection.
    [[ $persistent_change == 0 ]] || storage=yes
    git_repo diff --quiet "$old" "$TARGET" -- agent apps/agent ||
      agent='changed; evaluate a separate Agent rollout'
  fi
  if [[ $infrastructure == yes && $allow_infrastructure == 0 ]]; then
    fail infrastructure_approval_required "Target changes deployment infrastructure; review it and pass --allow-infrastructure"
  fi
  emit infrastructureChange "$infrastructure"
  emit schemaMigration "$migration"
  emit persistentStorageChange "$storage"
  emit softwareLibraryReset "$software_reset"
  emit windowsAgent "$agent"
  local flags="${BROWSER_EMULATION_ENABLED:-false}/${BROWSER_SERVER_PERSISTENCE_ENABLED:-false}"
  if [[ -n $old && -z $RESUME_EVENTS ]]; then
    [[ $(running_revision api "$old") == "$old" && $(runtime_flags "$old") == "$flags" ]] ||
      fail feature_flag_failed "The running API and saved browser configuration differ; reconcile the installed release first"
  fi
  emit featureFlagsBefore "$flags" "browser emulation/server persistence"
  if [[ -n $old && $EMUCAT_ENVIRONMENT == production &&
    ( $migration == yes || $storage == yes ) && -z $restore_image ]]; then
    fail restore_required "Production schema/storage migrations require --restore-image with a matching disposable MariaDB image"
  fi

  CATALOG_STAGED=''
  if [[ $QUALIFICATION_REQUIRED -eq 1 ]]; then
    PACKAGE_STAGED=$DEPLOYMENT_TMP/package.json
    pin=$source/deploy/browser-construction-runtime-pin.json
    local import_digests
    local combined_firmware
    combined_firmware=$(deployment_helper integration-digest "$DESCRIPTOR") ||
      fail qualification_descriptor_invalid "Invalid integration bundle descriptor"
    import_digests=$(deployment_helper catalog-imports "$DESCRIPTOR") ||
      fail qualification_descriptor_invalid "Invalid catalog import descriptor"
    if [[ -n $cumulative_bundle ]]; then
      local cumulative_approvals
      cumulative_approvals=$(deployment_helper cumulative-approvals "$DESCRIPTOR") ||
        fail qualification_descriptor_invalid "Invalid cumulative bundle descriptor"
      mapfile -t CUMULATIVE_APPROVALS < <(printf '%s\n' "$cumulative_approvals")
      [[ ${#CUMULATIVE_APPROVALS[@]} -eq 4 && -n ${CUMULATIVE_APPROVALS[0]} ]] ||
        fail qualification_descriptor_invalid "Invalid cumulative bundle approval fields"
      CUMULATIVE_BUNDLE_SHA256=${CUMULATIVE_APPROVALS[0]}
      CUMULATIVE_FIRMWARE_DIGEST=${CUMULATIVE_APPROVALS[3]}
      CUMULATIVE_RELEASE=${QUALIFICATION[0]}
      CUMULATIVE_TARGET_HOST=$(hostname -s | tr '[:upper:]' '[:lower:]')
      CUMULATIVE_STAGED=$DEPLOYMENT_TMP/cumulative-input
      mkdir -m 700 -- "$CUMULATIVE_STAGED"
      if [[ $cumulative_bundle == /dev/fd/6 ]]; then
        verify_qualification_input "Cumulative bundle does not match the approved host and baseline" \
          cumulative-bundle "$DESCRIPTOR" - "$pin" "$EMUCAT_ENVIRONMENT" "$CUMULATIVE_TARGET_HOST" \
          "$PREVIOUS_RELEASE" "$SCHEMA_BEFORE" "$CUMULATIVE_STAGED" <&6
        exec 6<&-
      else
        verify_qualification_input "Cumulative bundle does not match the approved host and baseline" \
          cumulative-bundle "$DESCRIPTOR" "$cumulative_bundle" "$pin" "$EMUCAT_ENVIRONMENT" \
          "$CUMULATIVE_TARGET_HOST" "$PREVIOUS_RELEASE" "$SCHEMA_BEFORE" "$CUMULATIVE_STAGED"
      fi
      PACKAGE_STAGED=$CUMULATIVE_STAGED/qualification.json
      CATALOG_IMPORT_DIGESTS=("${CUMULATIVE_APPROVALS[1]}" "${CUMULATIVE_APPROVALS[2]}")
      if [[ -n ${CUMULATIVE_APPROVALS[1]} || -n ${CUMULATIVE_APPROVALS[2]} ]]; then
        CATALOG_STAGED=$CUMULATIVE_STAGED
        emit catalogImports planned "Missing hardware and construction imports before qualification"
      fi
      if [[ -n $CUMULATIVE_FIRMWARE_DIGEST ]]; then
        CUMULATIVE_TARGET_ARGS=(
          --target "$EMUCAT_ENVIRONMENT" "$CUMULATIVE_TARGET_HOST" "$PREVIOUS_RELEASE"
          "$SCHEMA_BEFORE" "$CUMULATIVE_RELEASE"
        )
      fi
      emit cumulativeBundle "$CUMULATIVE_BUNDLE_SHA256" "Bound to target, baseline and approved release"
    elif [[ -n $combined_firmware ]]; then
      [[ $EMUCAT_ENVIRONMENT == test && -z $firmware_digest ]] ||
        fail firmware_bundle_environment "The integrated B5g bundle is for MARS and cannot be combined with a standalone firmware import"
      local firmware_approval=$source/deploy/firmware-library-bundle.json
      if [[ $package == /dev/fd/8 ]]; then
        verify_qualification_input "The approved private integration bundle failed verification" \
          integration-bundle "$DESCRIPTOR" - "$pin" "$firmware_approval" "$DEPLOYMENT_TMP" <&8
        exec 8<&-
      else
        verify_qualification_input "The approved private integration bundle failed verification" \
          integration-bundle "$DESCRIPTOR" "$package" "$pin" "$firmware_approval" "$DEPLOYMENT_TMP"
      fi
      firmware_digest=$combined_firmware
    elif [[ -n $import_digests ]]; then
      mapfile -t CATALOG_IMPORT_DIGESTS < <(printf '%s\n' "$import_digests")
      CATALOG_STAGED=$DEPLOYMENT_TMP/catalog-input
      mkdir -m 700 -- "$CATALOG_STAGED"
      if [[ $package == /dev/fd/8 ]]; then
        verify_qualification_input "Private catalog bundle does not match the approved release" \
          catalog-bundle "$DESCRIPTOR" - "$pin" "$CATALOG_STAGED" <&8
        exec 8<&-
      else
        verify_qualification_input "Private catalog bundle does not match the approved release" \
          catalog-bundle "$DESCRIPTOR" "$package" "$pin" "$CATALOG_STAGED"
      fi
      PACKAGE_STAGED=$CATALOG_STAGED/qualification.json
      emit catalogImports planned "Exact hardware and construction imports before qualification"
    elif [[ $package == /dev/fd/8 ]]; then
      verify_qualification_input "Qualification package does not match the approved descriptor and runtime" \
        package "$DESCRIPTOR" - "$pin" <&8 >"$PACKAGE_STAGED"
      exec 8<&-
    else
      verify_qualification_input "Qualification package does not match the approved descriptor and runtime" \
        package "$DESCRIPTOR" "$package" "$pin" >"$PACKAGE_STAGED"
    fi
    local catalog=$DEPLOYMENT_TMP/catalog.json
    if [[ -n $RESUME_EVENTS ]]; then
      # After maintenance began the running API may be stopped, and the source schema may have changed.
      deployment_check SKIP "Resume uses the prior catalog preflight and repeats the authoritative dry run"
    else
      compose_for "$old" exec -T api node dist/browser-construction/inventory-export-cli.js \
        </dev/null >"$catalog" ||
        fail qualification_catalog_mismatch "Cannot export the installed construction catalog"
      deployment_helper catalog "$DESCRIPTOR" "$PACKAGE_STAGED" "$pin" "$catalog" \
        "${CATALOG_STAGED:+before-imports}" "${CUMULATIVE_STAGED:-}" ||
        fail qualification_catalog_mismatch "The installed catalog differs from the approved qualification package"
      deployment_check PASS "Qualification package identity and installed catalog"
    fi
  fi
  abi2=$(runtime_plan browser-runtime-pin.json "$source" "$old")
  abi3='not enabled'
  if [[ -n $BROWSER_CONSTRUCTION_RUNTIME_ORIGIN ]]; then
    abi3=$(runtime_plan browser-construction-runtime-pin.json "$source" "$old")
  fi
  say ""
  say "EmuCat deployment plan"
  say "Environment:        $(hostname -s) / $EMUCAT_ENVIRONMENT ($EMUCAT_BRANCH)"
  say "Current release:    ${old:-none}"
  say "Target release:     $TARGET${QUALIFICATION[0]:+ (${QUALIFICATION[0]})}"
  say "Database schema:    ${SCHEMA_BEFORE:-empty} -> $SCHEMA_EXPECTED"
  say "Runtime ABI 2:      $abi2"
  say "Runtime ABI 3:      $abi3"
  if [[ $QUALIFICATION_REQUIRED -eq 1 ]]; then
    say "Qualifications:     $((${QUALIFICATION[3]} + ${QUALIFICATION[4]} - ${#QUALIFICATION[@]} + 5)) retained scopes, $((${#QUALIFICATION[@]} - 5)) added"
  else
    say "Qualifications:     No publication required"
  fi
  say "Windows Agent:      $agent"
  say "Backup:             $([[ -n $old ]] && echo required || echo 'not applicable to an empty installation')"
  say "Disposable restore: ${restore_image:-not required by policy}"
  say "Infrastructure:     $infrastructure"
  if [[ -n ${firmware_digest:-} ]]; then
    say "Firmware Library:   Reconcile the reviewed private bundle after migrations"
  fi
  if [[ $software_library == yes ]]; then
    say "Software Library:   $EMUCAT_SOFTWARE_LIBRARY_DIR -> /data/software-library (private bind mount)"
    say "Library reset:      $([[ $software_reset == yes ]] && echo 'one time: legacy catalog only; legacy bytes retained' || echo 'not required')"
  fi
  say "Server persistence: ${BROWSER_SERVER_PERSISTENCE_ENABLED:-false} (unchanged)"
  [[ -z $RESUME_EVENTS ]] || say "Resuming operation: $resume"
  [[ $yes == 1 || -n $requested_operation ]] || confirm "Proceed with deployment?"
  if [[ $QUALIFICATION_REQUIRED -eq 1 ]]; then
    { set +x; } 2>/dev/null
    if [[ $password_stdin == 1 ]]; then
      IFS= read -r ADMIN_PASSWORD || fail qualification_auth_required "Cannot read the administrator password"
    else
      [[ -t 0 ]] || fail qualification_auth_required "Use a terminal or --password-stdin with --yes"
      IFS= read -rs -p 'EmuCat administrator password: ' ADMIN_PASSWORD
      printf '\n'
    fi
    [[ -n $ADMIN_PASSWORD && ${#ADMIN_PASSWORD} -le 1024 ]] ||
      fail qualification_auth_required "Invalid administrator password input"
  fi
}

runtime_plan() {
  local pin=$1 source=$2 previous=$3
  if [[ ! -f $source/deploy/$pin ]]; then say 'not applicable'
  elif [[ -n $previous && -f $RELEASES/$previous/$pin ]] &&
    cmp -s -- "$source/deploy/$pin" "$RELEASES/$previous/$pin"; then say unchanged
  else say 'update required'
  fi
}

verify_checkpoint() {
  local file=$1 release=$2 schema=$3 name=${1##*/} base=${1%.sql.gz}
  [[ -f $file && ! -L $file ]] && gzip -t -- "$file" &&
    gzip -dc -- "$file" | tail -n 1 | grep -q '^-- Dump completed' || return 1
  if has_persistent_browser_media "$release"; then
    local set=${base##*/} expected
    expected=$(printf '%s\n' "$name" "$set.browser-media.tar.gz" "$set.app-media.tar.gz" "$set.browser-media.ndjson")
    [[ $(cut -c67- "$base.sha256") == "$expected" ]] &&
      (cd "$BACKUP_DIR" && sha256sum --check --strict --status -- "$set.sha256") &&
      gzip -t -- "$base.browser-media.tar.gz" "$base.app-media.tar.gz" &&
      tar -tzf "$base.browser-media.tar.gz" >/dev/null &&
      tar -tzf "$base.app-media.tar.gz" >/dev/null &&
      head -n 1 "$base.browser-media.ndjson" | node -e '
        const record = JSON.parse(require("fs").readFileSync(0, "utf8"));
        if (record.version !== 1 || record.release !== process.argv[1] ||
            record.schema.at(-1) !== process.argv[2]) process.exit(1);
      ' "$release" "$schema" || return 1
  else
    (cd "$BACKUP_DIR" && sha256sum --check --strict --status -- "${base##*/}.sha256") || return 1
    if [[ -f $base.browser-media.tar.gz ]]; then
      gzip -t -- "$base.browser-media.tar.gz" && tar -tzf "$base.browser-media.tar.gz" >/dev/null || return 1
    fi
  fi
}

managed_checkpoint() {
  local old=$1 name running
  [[ -n $old ]] || { deployment_check SKIP "Empty installation: pre-deployment checkpoint"; return; }
  running=$(compose_for "$old" ps --status running -q api) ||
    fail backup_failed "Cannot determine whether the current API is running"
  if [[ -n $running ]]; then
    compose_for "$old" stop -t 75 api ||
      fail backup_failed "Cannot quiesce the current API"
  fi
  if [[ -n $RESUME_EVENTS ]]; then
    name=$(event_value "$RESUME_EVENTS" backup)
    if [[ $name =~ ^emucat-db-[0-9]{8}T[0-9]{9}Z-${old:0:12}\.sql\.gz$ ]]; then BACKUP_FILE=$BACKUP_DIR/$name; fi
  fi
  local new_checkpoint=0
  if [[ -z $BACKUP_FILE ]]; then
    backup_database_contents "${old:0:12}" "$old" ||
      fail backup_failed "Managed checkpoint failed; no migration was attempted"
    if ! has_persistent_browser_media "$old"; then
      local base=${BACKUP_FILE%.sql.gz}
      (
        cd "$BACKUP_DIR"
        local files=("${BACKUP_FILE##*/}")
        if [[ -f ${base##*/}.browser-media.tar.gz ]]; then files+=("${base##*/}.browser-media.tar.gz"); fi
        sha256sum -- "${files[@]}"
      ) | write_atomic "$base.sha256" ||
        fail backup_failed "Cannot record the checkpoint checksums"
    fi
    new_checkpoint=1
  fi
  local metadata=${BACKUP_FILE%.sql.gz}.deployment.json expected
  expected=$(node -e '
    const [commit, schema, flags, appOrigin, abi2Origin, abi3Origin] = process.argv.slice(1);
    console.log(JSON.stringify({version: 1, commit, schema, flags, appOrigin, abi2Origin, abi3Origin}));
  ' "$old" "$SCHEMA_BEFORE" "${BROWSER_EMULATION_ENABLED:-false}/${BROWSER_SERVER_PERSISTENCE_ENABLED:-false}" \
    "$PUBLIC_ORIGIN" "$BROWSER_RUNTIME_ORIGIN" "$BROWSER_CONSTRUCTION_RUNTIME_ORIGIN")
  if [[ $new_checkpoint == 1 ]]; then
    write_atomic "$metadata" <<<"$expected" ||
      fail backup_failed "Cannot record the checkpoint release and configuration identity"
  fi
  [[ -f $metadata && $(<"$metadata") == "$expected" ]] ||
    fail backup_verification_failed "The checkpoint does not match the original release or browser configuration"
  emit backup "${BACKUP_FILE##*/}"
  verify_checkpoint "$BACKUP_FILE" "$old" "$SCHEMA_BEFORE" ||
    fail backup_verification_failed "The checkpoint components, archive integrity or release identity could not be verified"
  deployment_check PASS "Checkpoint checksums and archive integrity (not a restore)"
}

managed_restore() (
  if [[ -z $restore_image || -z $BACKUP_FILE ]]; then
    deployment_check SKIP "Disposable restore: not requested or no previous data"
    return
  fi
  if [[ -n $RESUME_EVENTS && $(event_value "$RESUME_EVENTS" restoreVerified) == true &&
    $(event_value "$RESUME_EVENTS" restoreImage) == "$restore_image" ]]; then
    emit restoreVerified true
    emit restoreImage "$restore_image"
    deployment_check SKIP "Disposable restore already verified for the reused checkpoint"
    return
  fi
  local db="emucat-restore-$OPERATION_ID" id='' rows base version remote_version
  # The isolated restore never trusts an operator-supplied database endpoint or publishes a port.
  trap '[[ -z $id ]] || docker rm -fv "$id" >/dev/null 2>&1' EXIT
  load_app_database
  write_db_option_file
  version=$(mariadb --defaults-extra-file="$DB_OPTION_FILE" --batch --skip-column-names -e 'SELECT VERSION()') ||
    return 1
  remove_db_option_file
  [[ $version == "${restore_image#*:}"-* && $APP_DB_NAME =~ ^[a-zA-Z0-9_-]+$ ]] || return 1
  if [[ -n $RESUME_EVENTS ]]; then
    local interrupted="emucat-restore-$resume" label
    label=$(docker inspect --format '{{index .Config.Labels "emucat.disposable-restore"}}' "$interrupted" 2>/dev/null) || label=''
    if [[ $label == true ]]; then docker rm -fv "$interrupted" >/dev/null || return 1; fi
  fi
  id=$(docker run --detach --name "$db" --network none --label emucat.disposable-restore=true \
    --env MARIADB_ALLOW_EMPTY_ROOT_PASSWORD=1 --env "MARIADB_DATABASE=$APP_DB_NAME" "$restore_image") || return 1
  local deadline=$((SECONDS + 90))
  until docker exec "$id" healthcheck.sh --connect --innodb_initialized >/dev/null 2>&1; do
    ((SECONDS < deadline)) || return 1
    sleep 1
  done
  remote_version=$(docker exec "$id" mariadb -uroot -BN -e 'SELECT VERSION()') || return 1
  [[ $remote_version == "${restore_image#*:}"-* ]] || return 1
  gzip -dc -- "$BACKUP_FILE" | docker exec -i "$id" mariadb -uroot --database="$APP_DB_NAME" || return 1
  rows=$(docker exec "$id" mariadb -uroot --database="$APP_DB_NAME" -BN \
    -e 'SELECT version FROM schema_migrations WHERE finished_at IS NOT NULL ORDER BY version') || return 1
  [[ $rows == "$(<"$RELEASES/$PREVIOUS_RELEASE/migrations.txt")" ]] || return 1
  base=${BACKUP_FILE%.sql.gz}
  local part
  for part in browser-media app-media; do
    [[ -f $base.$part.tar.gz ]] || continue
    mkdir -- "$DEPLOYMENT_TMP/$part" &&
      tar -xzf "$base.$part.tar.gz" -C "$DEPLOYMENT_TMP/$part" --no-same-owner --no-same-permissions ||
      return 1
  done
  if [[ -f $base.browser-media.ndjson ]]; then
    deployment_helper restore-media "$base.browser-media.ndjson" "$DEPLOYMENT_TMP/browser-media" || return 1
  fi
  emit restoreVerified true
  emit restoreImage "$restore_image"
  deployment_check PASS "Restored SQL to isolated MariaDB and extracted matched media into staging"
)

managed_qualification() {
  local output reason index file expected catalog final_catalog
  local -a qualification_additions=()
  if [[ $QUALIFICATION_REQUIRED -eq 0 ]]; then
    if [[ -n $DESCRIPTOR ]]; then
      emit qualifications previously_verified "Receipt matches the unchanged release descriptor; no new publication"
      deployment_check SKIP "Qualification publication: descriptor already applied"
    else
      deployment_check SKIP "Qualification publication: no release descriptor"
    fi
    return
  fi
  if [[ -n $CATALOG_STAGED ]]; then
    if [[ -f $CATALOG_STAGED/hardware-0.json ]]; then
      for ((index = 0; ; index++)); do
        file=$CATALOG_STAGED/hardware-$index.json
        [[ -f $file ]] || break
        expected=$(<"$CATALOG_STAGED/hardware-$index.sha256")
        [[ $expected =~ ^[a-f0-9]{64}$ ]] ||
          fail catalog_import_failed "Cumulative hardware receipt is invalid"
        compose_for "$TARGET" run --rm --no-deps -T --entrypoint node api \
          dist/browser-library/hardware/cli.js import --expect "$expected" \
          <"$file" >/dev/null ||
          fail catalog_import_failed "Hardware import was refused; resume with the same private bundle"
      done
    elif [[ -f $CATALOG_STAGED/hardware.json ]]; then
      compose_for "$TARGET" run --rm --no-deps -T --entrypoint node api \
        dist/browser-library/hardware/cli.js import --expect "${CATALOG_IMPORT_DIGESTS[0]}" \
        <"$CATALOG_STAGED/hardware.json" >/dev/null ||
        fail catalog_import_failed "Hardware import was refused; resume with the same private bundle"
    fi
    if [[ -f $CATALOG_STAGED/construction-0.json ]]; then
      for ((index = 0; ; index++)); do
        file=$CATALOG_STAGED/construction-$index.json
        [[ -f $file ]] || break
        expected=$(<"$CATALOG_STAGED/construction-$index.sha256")
        [[ $expected =~ ^[a-f0-9]{64}$ ]] ||
          fail catalog_import_failed "Cumulative construction receipt is invalid"
        compose_for "$TARGET" run --rm --no-deps -T --entrypoint node api \
          dist/browser-construction/import-cli.js --expect "$expected" \
          <"$file" >/dev/null ||
          fail catalog_import_failed "Construction import was refused; resume with the same private bundle"
      done
    elif [[ -f $CATALOG_STAGED/construction.json ]]; then
      compose_for "$TARGET" run --rm --no-deps -T --entrypoint node api \
        dist/browser-construction/import-cli.js --expect "${CATALOG_IMPORT_DIGESTS[1]}" \
        <"$CATALOG_STAGED/construction.json" >/dev/null ||
        fail catalog_import_failed "Construction import was refused; resume with the same private bundle"
    fi
    catalog=$DEPLOYMENT_TMP/catalog-after-import.json
    compose_for "$TARGET" run --rm --no-deps -T --entrypoint node api \
      dist/browser-construction/inventory-export-cli.js </dev/null >"$catalog" ||
      fail qualification_catalog_mismatch "Cannot export the catalog after managed import"
    deployment_helper catalog "$DESCRIPTOR" "$PACKAGE_STAGED" \
      "$RELEASES/$TARGET/browser-construction-runtime-pin.json" "$catalog" \
      after-catalog-imports "$CATALOG_STAGED" ||
      fail qualification_catalog_mismatch "The imported catalog does not match all approved scopes"
    emit catalogImports verified "Hardware and construction scope verified before publication"
    deployment_check PASS "Exact hardware and construction imports"
  fi
  if [[ -n $CUMULATIVE_FIRMWARE_DIGEST ]]; then
    compose_for "$TARGET" run --rm --no-deps -T --entrypoint node api \
      dist/firmware/bundle-cli.js import --expect "$CUMULATIVE_FIRMWARE_DIGEST" \
      "${CUMULATIVE_TARGET_ARGS[@]}" <"$CUMULATIVE_STAGED/firmware.json" >/dev/null ||
      fail firmware_import_failed "Cumulative firmware reconciliation failed; resume with the same bundle"
    emit firmwareImport "$CUMULATIVE_FIRMWARE_DIGEST" "Target-bound Firmware Library reconciliation completed"
    deployment_check PASS "Firmware Library reconciliation for the approved target"
  fi
  if [[ -n $CATALOG_STAGED ]]; then
    final_catalog=$DEPLOYMENT_TMP/catalog-after-all-imports.json
    compose_for "$TARGET" run --rm --no-deps -T --entrypoint node api \
      dist/browser-construction/inventory-export-cli.js </dev/null >"$final_catalog" ||
      fail qualification_catalog_mismatch "Cannot export the catalog after all managed imports"
    deployment_helper catalog "$DESCRIPTOR" "$PACKAGE_STAGED" \
      "$RELEASES/$TARGET/browser-construction-runtime-pin.json" "$final_catalog" \
      after-imports "$CATALOG_STAGED" ||
      fail qualification_catalog_mismatch "The fully imported catalog does not match all approved scopes"
    if [[ -n $CUMULATIVE_STAGED ]]; then
      output=$(deployment_helper cumulative-additions "$DESCRIPTOR" "$PACKAGE_STAGED" \
        "$RELEASES/$TARGET/browser-construction-runtime-pin.json" "$final_catalog" "$CUMULATIVE_STAGED") ||
        fail qualification_catalog_mismatch "Cannot verify the cumulative qualification transitions"
      if [[ -n $output ]]; then mapfile -t qualification_additions <<<"$output"; fi
    else
      qualification_additions=("${QUALIFICATION[@]:5}")
    fi
  else
    qualification_additions=("${QUALIFICATION[@]:5}")
  fi
  if ! output=$(
    { printf '%s\n' "$ADMIN_PASSWORD"; cat -- "$PACKAGE_STAGED"; } |
      compose_for "$TARGET" run --rm --no-deps -T --entrypoint sh api -eu -c '
        export API_HOST=127.0.0.1 LOG_LEVEL=silent
        node dist/server.js </dev/null >/tmp/emucat-deployment-api.log 2>&1 &
        pid=$!
        trap '\''kill "$pid" 2>/dev/null || :; wait "$pid" || :'\'' EXIT
        n=0
        until node -e "fetch(\"http://127.0.0.1:4000/api/v1/ready\").then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"; do
          kill -0 "$pid" && [ "$n" -lt 30 ] || exit 1
          n=$((n + 1))
          sleep 1
        done
        node dist/browser-workbench/qualification-cli.js deploy "$@"
      ' qualification "$admin" --approve "${QUALIFICATION[1]}" --impact "${QUALIFICATION[2]}" \
        "${qualification_additions[@]}"
  ); then
    reason=$(node -e '
      const raw = require("fs").readFileSync(0, "utf8");
      const code = raw ? JSON.parse(raw).error?.code : "";
      if (/^[a-z_]{1,80}$/.test(code ?? "")) console.log(code);
    ' <<<"$output" 2>/dev/null) || reason=''
    fail qualification_failed "Qualification was refused or unconfirmed${reason:+ ($reason)}; resume with the same package"
  fi
  unset ADMIN_PASSWORD
  node -e '
    const r = JSON.parse(process.argv[1]);
    if (r.verified !== true || r.entries !== Number(process.argv[2])) process.exit(1)
  ' "$output" "$((${QUALIFICATION[3]} + ${QUALIFICATION[4]}))" ||
    fail qualification_failed "The qualification result did not confirm the expected scopes"
  emit qualifications "$((${QUALIFICATION[3]} + ${QUALIFICATION[4]}))" "Verified against exact approved package and revision impact"
  deployment_check PASS "Exact qualification publication and repeat verification"
}

runtime_flags() {
  compose_for "$1" exec -T api node --input-type=module -e '
    import {loadConfig} from "./dist/config.js";
    const c = loadConfig();
    console.log(`${Boolean(c.browserEmulationEnabled)}/${Boolean(c.browserServerPersistenceEnabled)}`);
  ' </dev/null
}

managed_postflight() {
  local component file origin ingress digest manifest total=2
  for component in api web; do
    [[ $(running_revision "$component" "$TARGET") == "$TARGET" ]] ||
      fail verification_failed "The running $component does not match the approved release"
  done
  emit runningCommit "$TARGET"
  local applied
  applied=$(applied_migrations) || fail schema_unknown "Cannot verify the deployed schema"
  [[ $applied == "$(<"$RELEASES/$TARGET/migrations.txt")" ]] ||
    fail schema_unknown "The deployed schema does not match the release migration list"
  emit schemaAfter "$SCHEMA_EXPECTED"
  deployment_check PASS "Installed images, API readiness and database schema $SCHEMA_EXPECTED"
  verify_cached_runtime "$TARGET" ||
    fail runtime_acquisition_failed "Installed cache does not match the release runtime pins"

  local origins=()
  for component in browser-runtime browser-construction-runtime; do
    file=$RELEASES/$TARGET/$component-pin.json
    if [[ ! -f $file ]]; then deployment_check SKIP "$component: no active pin"; continue; fi
    if [[ $component == browser-runtime ]]; then
      origin=$BROWSER_RUNTIME_ORIGIN
      ingress=$RUNTIME_INGRESS
    else
      origin=$BROWSER_CONSTRUCTION_RUNTIME_ORIGIN
      ingress=$CONSTRUCTION_RUNTIME_INGRESS
    fi
    digest=$(<"$RELEASES/$TARGET/$component.digest")
    manifest=$(sha256sum -- "$EMUCAT_RUNTIME_CACHE/$digest/static/manifest.json") ||
      fail runtime_acquisition_failed "Installed runtime manifest is missing"
    manifest=${manifest%% *}
    emit "$component" "$digest"
    emit "$component-manifest" "$manifest"
    origins+=("$origin")
    ((total += 1))
    deployment_helper probe-runtime "$ingress" "$origin" "$PUBLIC_ORIGIN" "$file" "$manifest" ||
      fail infrastructure_failed "$component internal origin did not meet the runtime policy"
    deployment_check PASS "$component internal origin, CSP, immutable delivery and route isolation"
    deployment_helper probe-runtime "$origin" "$origin" "$PUBLIC_ORIGIN" "$file" "$manifest" ||
      fail infrastructure_failed "$component public origin did not meet the runtime policy"
    deployment_check PASS "$component public origin, CSP, immutable delivery and route isolation"
  done
  deployment_helper probe-app "$INGRESS" "${origins[@]}" ||
    fail infrastructure_failed "Internal application ingress or frame-src failed"
  if [[ -n $PUBLIC_ORIGIN ]]; then
    deployment_helper probe-app "$PUBLIC_ORIGIN" "${origins[@]}" ||
      fail infrastructure_failed "Public application readiness or frame-src failed"
    deployment_check PASS "Public and internal application readiness and frame-src"
  else
    deployment_check SKIP "Public application ingress: no PUBLIC_ORIGIN configured"
  fi
  local flags
  flags=$(runtime_flags "$TARGET") || fail feature_flag_failed "Cannot check the running API's feature flags"
  [[ $flags == "${BROWSER_EMULATION_ENABLED:-false}/${BROWSER_SERVER_PERSISTENCE_ENABLED:-false}" ]] ||
    fail feature_flag_failed "The running API's feature flags differ from the approved starting configuration"
  emit featureFlags "$flags" "browser emulation/server persistence"
  emit services "$total/$total" "Compose wait and active ingress checks"
  deployment_check PASS "Browser and Server persistence settings unchanged"
}

render_deployment_report() {
  local report=$OPERATIONS/$OPERATION_ID.report.json json
  json=$(deployment_helper report "$EVENTS_FILE") && write_atomic "$report" <<<"$json" ||
    { warn "Cannot write report; recover it from $EVENTS_FILE with deployment-report"; return; }
  say "Deployment report: $report"
  if [[ $(event_value "$EVENTS_FILE" done) == succeeded ]]; then
    say "Environment:      $(event_value "$EVENTS_FILE" hostname) / $EMUCAT_ENVIRONMENT"
    say "Commit:           $TARGET"
    say "Database schema:  $(event_value "$EVENTS_FILE" schemaAfter)"
    local qualifications
    qualifications=$(event_value "$EVENTS_FILE" qualifications)
    if [[ $qualifications =~ ^[0-9]+$ ]]; then
      say "Qualifications:   $qualifications/$qualifications verified"
    fi
    say "Services:         $(event_value "$EVENTS_FILE" services) healthy"
    say "Server storage:   $([[ $(event_value "$EVENTS_FILE" featureFlags) == */true ]] && echo Enabled || echo Disabled)"
    say "Owner acceptance: Pending"
  fi
}

cmd_deployment_report() {
  [[ $# == 1 && $1 =~ $UUID_RE ]] || abort "deployment-report takes one operation UUID"
  local file=$OPERATIONS/$1.events
  [[ -r $file ]] || abort "Operation $1 was not found"
  local state='' pid
  if [[ -z $(event_value "$file" done) ]] &&
    flock --nonblock --shared "$LOCK_FILE" true 2>/dev/null; then
    pid=$(event_value "$file" pid)
    if [[ $pid =~ ^[0-9]+$ ]] && ! kill -0 "$pid" 2>/dev/null; then state=interrupted; fi
  fi
  deployment_helper report "$file" "$state"
}
