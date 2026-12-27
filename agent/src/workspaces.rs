//! Working copies: the temporary copies remote sessions run (decisions 0038 and 0040).
//!
//! A working copy is `{state_dir}/workspaces/{workspace_id}/{vm_name}`, with a small record next to it
//! saying which VM it holds and which version it is a copy of. The state directory is refused inside every
//! emulator's base path, so discovery never sees a working copy and it can never collide with, or be taken
//! for, the persistent local copy. Nothing here touches anything outside the workspaces directory.
//!
//! A working copy is created by a restore into it, run by a `remote_snapshot` session, preserved by a
//! snapshot of it, and removed only when the server asks, after checking that nothing uses the VM.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::discovery::is_link_like;
use crate::emulators::{EmulatorType, VmName};
use crate::protocol::{ExecutionMode, WorkspacePurpose};

const RECORD_SUFFIX: &str = ".workspace.json";
const REMOVING_PREFIX: &str = ".removing-";
const REMOVING_OWNED_PREFIX: &str = ".removing-owned-";

/// Where working copies live, for a state directory.
pub fn workspaces_dir(state_dir: &Path) -> PathBuf {
    state_dir.join("workspaces")
}

/// Whether the workspaces directory is a real directory, not a link or junction that could put working
/// copies, and their removal, somewhere else. A directory that does not exist yet is fine.
pub fn workspaces_dir_is_safe(state_dir: &Path) -> bool {
    match fs::symlink_metadata(workspaces_dir(state_dir)) {
        Ok(metadata) => !is_link_like(&metadata) && metadata.is_dir(),
        Err(error) => error.kind() == io::ErrorKind::NotFound,
    }
}

/// The directory that plays the part of a base path for one working copy.
pub fn workspace_base(state_dir: &Path, workspace_id: Uuid) -> PathBuf {
    workspaces_dir(state_dir).join(workspace_id.to_string())
}

fn record_path(state_dir: &Path, workspace_id: Uuid) -> PathBuf {
    workspaces_dir(state_dir).join(format!("{workspace_id}{RECORD_SUFFIX}"))
}

/// What the agent knows about a working copy. No secret, no path the server chose.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceRecord {
    pub workspace_id: Uuid,
    pub emulator_type: EmulatorType,
    pub vm_name: VmName,
    /// The version the directory is a copy of now: the restored one, then each snapshot of it.
    pub source_version_id: Uuid,
    /// The manifest that version was verified against, when it is known.
    pub manifest_sha256: Option<String>,
    /// What it is for (decision 0040). `None` for a Milestone 7 working copy, which is run in
    /// `remote_snapshot` mode and preserved by hand.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub purpose: Option<WorkspacePurpose>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dry_run_master: Option<bool>,
}

/// Whether a working copy may be run in a mode: a remote session only in its own mode, and a Milestone 7
/// working copy only as it always was, in `remote_snapshot` mode.
pub fn allows_mode(record: &WorkspaceRecord, mode: ExecutionMode) -> bool {
    allows_session(record, mode, false)
}

pub fn allows_session(record: &WorkspaceRecord, mode: ExecutionMode, dry_run: bool) -> bool {
    if dry_run {
        return record.purpose == Some(WorkspacePurpose::DryRun)
            && mode == ExecutionMode::RemoteVolatile;
    }
    matches!(
        (record.purpose, mode),
        (
            None | Some(WorkspacePurpose::RemoteSnapshot),
            ExecutionMode::RemoteSnapshot
        ) | (
            Some(WorkspacePurpose::RemoteVolatile),
            ExecutionMode::RemoteVolatile
        )
    )
}

/// Whether a working copy's state may ever become a snapshot. A Remote Volatile session's never does.
pub fn allows_snapshot(record: &WorkspaceRecord) -> bool {
    !matches!(
        record.purpose,
        Some(WorkspacePurpose::RemoteVolatile | WorkspacePurpose::DryRun)
    )
}

/// Writes the record atomically and durably. Written before a working copy's restore is published, so a
/// crash cannot leave a working copy nobody knows the identity of.
pub fn write_record(state_dir: &Path, record: &WorkspaceRecord) -> io::Result<()> {
    let directory = workspaces_dir(state_dir);
    fs::create_dir_all(&directory)?;
    let path = record_path(state_dir, record.workspace_id);
    let temporary = path.with_extension("tmp");
    {
        use std::io::Write;
        let mut file = fs::File::create(&temporary)?;
        file.write_all(&serde_json::to_vec_pretty(record).expect("a record always serializes"))?;
        file.sync_all()?;
    }
    fs::rename(&temporary, &path)
}

pub fn read_record(state_dir: &Path, workspace_id: Uuid) -> Option<WorkspaceRecord> {
    let bytes = fs::read(record_path(state_dir, workspace_id)).ok()?;
    serde_json::from_slice::<WorkspaceRecord>(&bytes)
        .ok()
        .filter(|record| record.workspace_id == workspace_id)
}

/// The working copy's VM directory, if the working copy exists, holds that VM, and is not a link at any
/// level the agent controls.
pub fn existing_vm_root(
    state_dir: &Path,
    workspace_id: Uuid,
    emulator_type: EmulatorType,
    vm_name: &VmName,
) -> Option<PathBuf> {
    let record = read_record(state_dir, workspace_id)?;
    if record.emulator_type != emulator_type || record.vm_name.key() != vm_name.key() {
        return None;
    }
    let base = workspace_base(state_dir, workspace_id);
    let root = base.join(record.vm_name.as_str());
    let plain_directory = |path: &Path| {
        fs::symlink_metadata(path)
            .is_ok_and(|metadata| !is_link_like(&metadata) && metadata.is_dir())
    };
    (plain_directory(&workspaces_dir(state_dir))
        && plain_directory(&base)
        && plain_directory(&root))
    .then_some(root)
}

/// The working copies this agent holds: a record and a published VM directory, both present.
pub fn held(state_dir: &Path) -> Vec<Uuid> {
    let Ok(listing) = fs::read_dir(workspaces_dir(state_dir)) else {
        return Vec::new();
    };
    let mut ids: Vec<Uuid> = listing
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name().into_string().ok()?;
            let id = Uuid::parse_str(name.strip_suffix(RECORD_SUFFIX)?).ok()?;
            let record = read_record(state_dir, id)?;
            existing_vm_root(state_dir, id, record.emulator_type, &record.vm_name).map(|_| id)
        })
        .collect();
    ids.sort();
    ids.truncate(256);
    ids
}

/// Records that a working copy is now a copy of a new version, after a snapshot of it committed.
pub fn record_source(
    state_dir: &Path,
    workspace_id: Uuid,
    version_id: Uuid,
    manifest_sha256: Option<&str>,
) -> io::Result<()> {
    let Some(mut record) = read_record(state_dir, workspace_id) else {
        return Err(io::Error::new(
            io::ErrorKind::NotFound,
            "no such working copy",
        ));
    };
    record.source_version_id = version_id;
    record.manifest_sha256 = manifest_sha256.map(str::to_owned);
    write_record(state_dir, &record)
}

/// Tidies after a restore into a working copy that published nothing: its record and its empty directory.
/// A published VM, or anything else in the directory, keeps both, since it is not this function's to judge.
pub fn forget_unpublished(state_dir: &Path, workspace_id: Uuid) {
    let base = workspace_base(state_dir, workspace_id);
    let holds_anything = fs::read_dir(&base).is_ok_and(|mut listing| listing.next().is_some());
    if holds_anything {
        return;
    }
    let _ = fs::remove_dir(&base);
    let _ = fs::remove_file(record_path(state_dir, workspace_id));
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DiscardError {
    pub code: &'static str,
    pub message: String,
}

/// Removes a working copy: renamed first, so that a crash midway leaves nothing that looks like one, then
/// deleted, then its record. Only an immediate child of the workspaces directory, named by its UUID, and
/// not a link, is ever touched. Removing one that is already gone succeeds.
pub fn discard(
    state_dir: &Path,
    workspace_id: Uuid,
    emulator_type: EmulatorType,
    vm_name: &VmName,
) -> Result<(), DiscardError> {
    discard_checked(state_dir, workspace_id, emulator_type, vm_name, None)
}

/// Whole-VM cleanup must prove the workspace's ownership even after a lost response.
pub fn discard_owned(
    state_dir: &Path,
    workspace_id: Uuid,
    emulator_type: EmulatorType,
    vm_name: &VmName,
    expected_version_id: Uuid,
) -> Result<(), DiscardError> {
    discard_checked(
        state_dir,
        workspace_id,
        emulator_type,
        vm_name,
        Some(expected_version_id),
    )
}

fn discard_checked(
    state_dir: &Path,
    workspace_id: Uuid,
    emulator_type: EmulatorType,
    vm_name: &VmName,
    expected_version_id: Option<Uuid>,
) -> Result<(), DiscardError> {
    let directory = workspaces_dir(state_dir);
    let base = workspace_base(state_dir, workspace_id);
    let prefix = if expected_version_id.is_some() {
        REMOVING_OWNED_PREFIX
    } else {
        REMOVING_PREFIX
    };
    let removing = directory.join(format!("{prefix}{workspace_id}"));
    if expected_version_id.is_some()
        && !fs::symlink_metadata(state_dir)
            .is_ok_and(|metadata| !is_link_like(&metadata) && metadata.is_dir())
    {
        return Err(DiscardError {
            code: "workspace_unsafe",
            message: "The Agent state directory is not a real directory".to_owned(),
        });
    }
    if !workspaces_dir_is_safe(state_dir) {
        return Err(DiscardError {
            code: "workspace_unsafe",
            message:
                "The workspaces directory is a link or not a directory, so nothing was removed"
                    .to_owned(),
        });
    }
    if expected_version_id.is_some()
        && !fs::symlink_metadata(record_path(state_dir, workspace_id))
            .is_ok_and(|metadata| !is_link_like(&metadata) && metadata.is_file())
    {
        return Err(DiscardError {
            code: "workspace_lineage_unknown",
            message: "The working copy has no verifiable ownership record".to_owned(),
        });
    }
    let record = read_record(state_dir, workspace_id);
    if record.as_ref().is_some_and(|record| {
        record.emulator_type != emulator_type || record.vm_name.key() != vm_name.key()
    }) {
        return Err(DiscardError {
            code: "workspace_mismatch",
            message: "This working copy holds another VM".to_owned(),
        });
    }
    if expected_version_id.is_some_and(|expected| {
        !record
            .as_ref()
            .is_some_and(|record| record.source_version_id == expected)
    }) {
        return Err(DiscardError {
            code: "workspace_lineage_unknown",
            message: "The working copy does not have the expected recorded version".to_owned(),
        });
    }
    match fs::symlink_metadata(&base) {
        Ok(metadata) if is_link_like(&metadata) || !metadata.is_dir() => {
            return Err(DiscardError {
                code: "workspace_unsafe",
                message: "The working copy is a link or not a directory, so it was kept".to_owned(),
            });
        }
        Ok(_) => fs::rename(&base, &removing).map_err(|error| DiscardError {
            code: "workspace_in_use",
            message: format!("The working copy could not be moved aside, so it was kept: {error}"),
        })?,
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(error) => {
            return Err(DiscardError {
                code: "workspace_unreadable",
                message: format!("Cannot examine the working copy: {error}"),
            });
        }
    }
    let incomplete = |error| DiscardError {
        code: "workspace_incomplete",
        message: format!("Removing the working copy stopped partway: {error}"),
    };
    finish_removal(&removing).map_err(incomplete)?;
    // Keep the exact workspace record so the same command can prove ownership on reconnect.
    if expected_version_id.is_some() {
        finish_removal(&directory.join(format!("{REMOVING_PREFIX}{workspace_id}")))
            .map_err(incomplete)?;
        return Ok(());
    }
    match fs::remove_file(record_path(state_dir, workspace_id)) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(DiscardError {
            code: "workspace_incomplete",
            message: format!("Cannot remove the working copy's record: {error}"),
        }),
    }
}

fn finish_removal(removing: &Path) -> io::Result<()> {
    match fs::symlink_metadata(removing) {
        // `remove_dir_all` removes links themselves rather than following them.
        Ok(metadata) if !is_link_like(&metadata) && metadata.is_dir() => {
            fs::remove_dir_all(removing)
        }
        Ok(_) => fs::remove_file(removing),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error),
    }
}

/// Finishes removals a crash interrupted. Only `.removing-{uuid}` entries are touched.
pub fn recover(state_dir: &Path) {
    let Ok(listing) = fs::read_dir(workspaces_dir(state_dir)) else {
        return;
    };
    for entry in listing.flatten() {
        let Ok(name) = entry.file_name().into_string() else {
            continue;
        };
        let Some(id) = name
            .strip_prefix(REMOVING_PREFIX)
            .and_then(|id| Uuid::parse_str(id).ok())
        else {
            continue;
        };
        if let Err(error) = finish_removal(&entry.path()) {
            tracing::warn!(%error, workspace_id = %id, "Cannot finish removing a working copy");
        } else {
            let _ = fs::remove_file(record_path(state_dir, id));
        }
    }
}
