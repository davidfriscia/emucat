use std::collections::{BTreeMap, BTreeSet};
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};

use crate::discovery::is_link_like;
use crate::emulator_package::{
    self as package, MANIFEST_MAX, MANIFEST_NAME, PackageManifest, PackageMetadata,
};
use crate::extraction::rename_no_replace;
use crate::registration::RepositoryProvider;
use crate::repository::{CancelFlag, RepositoryKey, RepositoryTransport, no_progress};
use uuid::Uuid;

const INSTALL_LIMIT: usize = 64;
const SESSION_LIMIT: usize = 64;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Acquisition {
    Persistent,
    Volatile(Uuid),
    ReuseOrTemporary(Uuid),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PackagePlacement {
    Reused,
    Installed,
    Temporary,
}

#[derive(Debug, PartialEq, Eq)]
pub struct PreparedPackage {
    pub payload: PathBuf,
    pub placement: PackagePlacement,
    pub transport: Option<RepositoryTransport>,
}

pub fn local_status(state: &Path, expected: &PackageMetadata) -> &'static str {
    if !package::is_digest(&expected.package_id) {
        return "invalid";
    }
    let path = state
        .join("emulator-packages")
        .join("86box")
        .join(&expected.package_id);
    match fs::symlink_metadata(&path) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => "missing",
        Ok(_) if validate_install(&path, expected).is_ok() => "verified",
        _ => "invalid",
    }
}

fn fail(error: impl std::fmt::Display) -> String {
    error.to_string()
}

fn ensure_child(parent: &Path, name: &str) -> Result<PathBuf, String> {
    package::checked_directory(parent).map_err(fail)?;
    let path = parent.join(name);
    match fs::create_dir(&path) {
        Ok(()) => (),
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => (),
        Err(e) => return Err(fail(e)),
    }
    package::checked_directory(&path).map_err(fail)
}

fn lock_library(root: &Path) -> Result<File, String> {
    let mut options = OpenOptions::new();
    options.write(true).create(true).truncate(false);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        use windows_sys::Win32::Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT;
        options
            .share_mode(0)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT);
    }
    let lock = options.open(root.join("install.lock")).map_err(fail)?;
    let info = lock.metadata().map_err(fail)?;
    if !info.is_file() || is_link_like(&info) {
        return Err("Invalid managed library lock".into());
    }
    Ok(lock)
}

fn validate_install(root: &Path, expected: &PackageMetadata) -> Result<PathBuf, String> {
    let root = package::checked_directory(root).map_err(fail)?;
    let manifest = package::source_file(&root, MANIFEST_NAME).map_err(fail)?;
    let mut bytes = Vec::new();
    manifest
        .take(MANIFEST_MAX as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(fail)?;
    if bytes.len() > MANIFEST_MAX {
        return Err("Oversized local package manifest".into());
    }
    let manifest: PackageManifest = serde_json::from_slice(&bytes).map_err(fail)?;
    if manifest.canonical_bytes().map_err(fail)? != bytes
        || manifest.id().map_err(fail)? != expected.package_id
        || manifest.emulator_version != expected.emulator_version
        || manifest.files.len() != expected.file_count
        || manifest
            .files
            .iter()
            .map(|file| file.size_bytes)
            .sum::<u64>()
            != expected.expanded_size_bytes
    {
        return Err("Installed manifest does not match the authorized package".into());
    }
    let payload = package::checked_directory(&root.join("payload")).map_err(fail)?;
    let mut listing: BTreeMap<_, _> = manifest
        .files
        .iter()
        .map(|entry| (payload.join(&entry.path), entry))
        .collect();
    let allowed_dirs: BTreeSet<_> = listing
        .keys()
        .flat_map(|file| {
            file.ancestors()
                .skip(1)
                .take_while(|path| *path != payload)
                .map(Path::to_owned)
        })
        .collect();
    let mut dirs = vec![payload.clone()];
    let mut seen = 0;
    while let Some(dir) = dirs.pop() {
        for item in fs::read_dir(dir).map_err(fail)? {
            seen += 1;
            if seen > 20_000 {
                return Err("Managed installation has too many entries".into());
            }
            let item = item.map_err(fail)?;
            let path = item.path();
            let info = fs::symlink_metadata(&path).map_err(fail)?;
            if is_link_like(&info) {
                return Err("Managed installation contains a reparse point".into());
            }
            if info.is_dir() {
                if !allowed_dirs.contains(&path) {
                    return Err("Unexpected managed package directory".into());
                }
                dirs.push(path);
            } else {
                let expected = listing
                    .remove(&path)
                    .ok_or("Unexpected managed package file")?;
                let file = package::source_file(&payload, &expected.path).map_err(fail)?;
                let digest = package::read_payload(
                    file,
                    expected.size_bytes,
                    expected.path == "86Box.exe",
                    |_| Ok(()),
                )
                .map_err(fail)?;
                if digest != expected.sha256 {
                    return Err("Managed package file failed integrity verification".into());
                }
            }
        }
    }
    if !listing.is_empty() || fs::read_dir(&root).map_err(fail)?.take(3).count() != 2 {
        return Err("Managed package installation is incomplete or modified".into());
    }
    Ok(payload)
}

fn extract(stage: &Path, archive: &Path, expected: &PackageMetadata) -> Result<(), String> {
    // Keep a Windows deny-write handle while validating and extracting the same archive.
    let locked = crate::packaging::open_for_reading(archive).map_err(fail)?;
    let (observed, manifest) = package::inspect(archive).map_err(fail)?;
    if &observed != expected {
        return Err("Downloaded archive does not match the authorized package".into());
    }
    let mut zip = zip::ZipArchive::new(locked).map_err(fail)?;
    let payload = ensure_child(stage, "payload")?;
    for member in &manifest.files {
        let target = payload.join(&member.path);
        fs::create_dir_all(target.parent().ok_or("Invalid package member parent")?)
            .map_err(fail)?;
        let mut output = OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(target)
            .map_err(fail)?;
        let input = zip
            .by_name(&format!("payload/{}", member.path))
            .map_err(fail)?;
        let digest = package::read_payload(input, member.size_bytes, false, |block| {
            output.write_all(block)
        })
        .map_err(fail)?;
        if digest != member.sha256 {
            return Err("Package member changed during extraction".into());
        }
    }
    OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(stage.join(MANIFEST_NAME))
        .and_then(|mut file| file.write_all(&manifest.canonical_bytes().map_err(io::Error::other)?))
        .map_err(fail)
}

fn validate_expected(expected: &PackageMetadata) -> Result<(), String> {
    if expected.format_version != 1
        || expected.architecture != "x64"
        || !package::is_digest(&expected.package_id)
        || !package::is_digest(&expected.archive_sha256)
        || !(1..=package::ARCHIVE_MAX).contains(&expected.archive_size_bytes)
        || !(1..=package::EXPANDED_MAX).contains(&expected.expanded_size_bytes)
        || !(2..=package::FILES_MAX).contains(&expected.file_count)
    {
        return Err("Invalid managed 86Box package descriptor".into());
    }
    Ok(())
}

async fn existing_install(
    root: &Path,
    expected: &PackageMetadata,
    can_quarantine: impl FnOnce() -> bool,
) -> Result<Option<PreparedPackage>, String> {
    let path = root.join(&expected.package_id);
    match fs::symlink_metadata(&path) {
        Ok(_) => {
            let (installed, expectation) = (path.clone(), expected.clone());
            match tokio::task::spawn_blocking(move || validate_install(&installed, &expectation))
                .await
                .map_err(fail)?
            {
                Ok(payload) => {
                    return Ok(Some(PreparedPackage {
                        payload,
                        placement: PackagePlacement::Reused,
                        transport: None,
                    }));
                }
                Err(error) if !can_quarantine() => {
                    return Err(format!(
                        "{error}. Stop sessions using this package before retrying."
                    ));
                }
                Err(error) => {
                    package::checked_directory(&path).map_err(fail)?;
                    let quarantine = root.join(format!(".damaged-{}", expected.package_id));
                    rename_no_replace(&path, &quarantine).map_err(|failure| {
                        format!("{error}. Could not retain the damaged installation: {failure}")
                    })?;
                    tracing::warn!(package_id = %expected.package_id, "Retained corrupt managed package; exact bytes are required for recovery");
                }
            }
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => (),
        Err(error) => return Err(fail(error)),
    }
    Ok(None)
}

struct PackageTransfer<'a> {
    expected: &'a PackageMetadata,
    repository_id: Uuid,
    provider: &'a dyn RepositoryProvider,
    cancel: &'a CancelFlag,
    stage_changed: &'a (dyn Fn(&'static str) + Sync),
}

impl PackageTransfer<'_> {
    async fn install(
        &self,
        scratch: &Path,
        final_path: PathBuf,
        placement: PackagePlacement,
    ) -> Result<PreparedPackage, String> {
        let Self {
            expected,
            repository_id,
            provider,
            cancel,
            stage_changed,
        } = *self;
        let archive = scratch.join("archive.zip");
        package::remove_staged_package(&archive).map_err(fail)?;
        let extracted = scratch.join("install");
        if !crate::extraction::remove_staged_directory(&extracted) {
            return Err("Cannot clear the interrupted package extraction".into());
        }
        let extracted = ensure_child(scratch, "install")?;
        let attempt = async {
            let repository = provider.open(repository_id).map_err(fail)?;
            let key = RepositoryKey::package_archive(&expected.package_id).map_err(fail)?;
            stage_changed("downloading_emulator");
            let object = repository
                .stat(&key)
                .await
                .map_err(fail)?
                .ok_or("The exact emulator package is missing from its repository")?;
            if object.size_bytes != expected.archive_size_bytes {
                return Err("The repository package has the wrong length".into());
            }
            let available = crate::packaging::available_disk_bytes(scratch)
                .ok_or("Cannot check free disk space for the emulator package")?;
            if available < expected.archive_size_bytes + expected.expanded_size_bytes {
                return Err("Not enough disk space for the managed package".into());
            }
            // A direct provider's stat will select the transport. Relay requires a session-scoped
            // download grant rather than the package operation's separate stat permission.
            let received = repository
                .download(&key, &archive, no_progress(), cancel)
                .await
                .map_err(fail)?;
            if received.size_bytes != expected.archive_size_bytes
                || received.sha256 != expected.archive_sha256
            {
                return Err("Downloaded emulator archive failed integrity verification".into());
            }
            stage_changed("installing_emulator");
            let transport = repository.transport();
            let (archive, target, final_path, expected) = (
                archive.clone(),
                extracted.clone(),
                final_path.clone(),
                expected.clone(),
            );
            tokio::task::spawn_blocking(move || {
                extract(&target, &archive, &expected)?;
                validate_install(&target, &expected)?;
                rename_no_replace(&target, &final_path).map_err(fail)?;
                Ok(PreparedPackage {
                    payload: final_path.join("payload"),
                    placement,
                    transport: Some(transport),
                })
            })
            .await
            .map_err(fail)?
        }
        .await;
        if let Err(error) = package::remove_staged_package(&archive) {
            tracing::warn!(%error, "Cannot clean emulator archive staging");
        }
        if !crate::extraction::remove_staged_directory(&extracted) {
            tracing::warn!("Cannot clean interrupted emulator extraction");
        }
        attempt
    }
}

fn session_packages(state: &Path) -> PathBuf {
    state.join("execution-packages")
}

/// Removes only a journal-owned allocation known to be finished or unstarted.
pub fn cleanup_session(state: &Path, allocation_id: Uuid) -> Result<(), String> {
    let parent = session_packages(state);
    match fs::symlink_metadata(&parent) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(fail(error)),
        Ok(_) => (),
    }
    package::checked_directory(state).map_err(fail)?;
    let parent = package::checked_directory(&parent).map_err(fail)?;
    if !crate::extraction::remove_staged_directory(&parent.join(allocation_id.to_string())) {
        return Err(
            "Cannot remove the temporary emulator package; the directory was retained".into(),
        );
    }
    Ok(())
}

async fn temporary(
    state: &Path,
    session_id: Uuid,
    transfer: &PackageTransfer<'_>,
) -> Result<PreparedPackage, String> {
    let parent = ensure_child(state, "execution-packages")?;
    if fs::read_dir(&parent)
        .map_err(fail)?
        .take(SESSION_LIMIT)
        .count()
        >= SESSION_LIMIT
    {
        return Err(
            "Too many temporary emulator packages. Resolve existing sessions first.".into(),
        );
    }
    let root = parent.join(session_id.to_string());
    fs::create_dir(&root).map_err(fail)?;
    let result = async {
        let scratch = ensure_child(&root, "transfer")?;
        transfer
            .install(&scratch, root.join("package"), PackagePlacement::Temporary)
            .await
    }
    .await;
    if let Err(error) = result {
        return match cleanup_session(state, session_id) {
            Ok(()) => Err(error),
            Err(cleanup_error) => Err(format!("{error}. {cleanup_error}.")),
        };
    }
    result
}

#[allow(clippy::too_many_arguments)]
pub async fn prepare(
    state: &Path,
    expected: &PackageMetadata,
    repository_id: Uuid,
    provider: &dyn RepositoryProvider,
    cancel: &CancelFlag,
    acquisition: Acquisition,
    stage_changed: impl Fn(&'static str) + Sync,
    can_quarantine: impl FnOnce() -> bool,
) -> Result<PreparedPackage, String> {
    validate_expected(expected)?;
    let transfer = PackageTransfer {
        expected,
        repository_id,
        provider,
        cancel,
        stage_changed: &stage_changed,
    };
    if let Acquisition::Volatile(session_id) = acquisition {
        return temporary(state, session_id, &transfer).await;
    }
    let root = ensure_child(&ensure_child(state, "emulator-packages")?, "86box")?;
    let lock = lock_library(&root)?;
    stage_changed("verifying_emulator");
    if let Some(package) = existing_install(&root, expected, can_quarantine).await? {
        return Ok(package);
    }
    if let Acquisition::ReuseOrTemporary(session_id) = acquisition {
        drop(lock);
        return temporary(state, session_id, &transfer).await;
    }
    if fs::read_dir(&root)
        .map_err(fail)?
        .take(INSTALL_LIMIT + 2)
        .count()
        > INSTALL_LIMIT
    {
        return Err("Managed emulator library has reached its local installation limit".into());
    }
    // The fixed library-owned stage is used only while holding the cross-process lock.
    let scratch = ensure_child(&root, ".preparing")?;
    transfer
        .install(
            &scratch,
            root.join(&expected.package_id),
            PackagePlacement::Installed,
        )
        .await
}
