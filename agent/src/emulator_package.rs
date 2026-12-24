//! The 86Box package format is deliberately independent of VM manifests and restores.

use std::collections::{BTreeMap, BTreeSet};
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use thiserror::Error;
use uuid::Uuid;

use crate::discovery::is_link_like;
use crate::emulators::is_windows_device_name;
use crate::extraction::{check_entry_kind, check_entry_path, rename_no_replace};
use crate::packaging::{hex, open_for_reading};
use crate::zip_directory::{DirectoryError, DirectoryLimits, read_central_directory};
use crate::zip_writer::{ArchiveWriter, DosTime, EntryCompression, FileOptions};

pub const MANIFEST_NAME: &str = "emulator-package.json";
pub const ARCHIVE_MAX: u64 = 1 << 30;
pub const EXPANDED_MAX: u64 = 2 << 30;
pub const FILES_MAX: usize = 10_000;
pub const MANIFEST_MAX: usize = 4 << 20;
pub const PATH_MAX: usize = 200;
const PE_HEADER_MAX: usize = 1 << 20;

#[derive(Debug, Error)]
pub enum PackageError {
    #[error("{0}")]
    Invalid(String),
    #[error(transparent)]
    Io(#[from] io::Error),
}
type Result<T> = std::result::Result<T, PackageError>;

fn invalid(message: impl Into<String>) -> PackageError {
    PackageError::Invalid(message.into())
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PackageFile {
    pub path: String,
    pub size_bytes: u64,
    pub sha256: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PackageManifest {
    pub format_version: u32,
    pub emulator: String,
    pub architecture: String,
    pub emulator_version: String,
    pub executable_path: String,
    pub roms_path: String,
    pub files: Vec<PackageFile>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PackageMetadata {
    pub package_id: String,
    pub emulator_version: String,
    pub architecture: String,
    pub format_version: u32,
    pub archive_sha256: String,
    pub archive_size_bytes: u64,
    pub expanded_size_bytes: u64,
    pub file_count: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    pub package_id: String,
    pub expanded_size_bytes: u64,
    pub manifest: PackageManifest,
    pub excluded: Vec<String>,
}

pub fn is_digest(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn is_version(value: &str) -> bool {
    value.len() <= 63
        && value.as_bytes().first().is_some_and(u8::is_ascii_digit)
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b".+-".contains(&b))
}

fn approved_payload(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    let ext = lower.rsplit_once('.').map(|(_, ext)| ext);
    if path.contains('/') {
        return path.starts_with("roms/")
            && !lower
                .split('/')
                .any(|p| matches!(p, "nvr" | "screenshot" | "screenshots"))
            && !matches!(
                ext,
                Some(
                    "cfg"
                        | "nvr"
                        | "png"
                        | "log"
                        | "img"
                        | "ima"
                        | "iso"
                        | "vhd"
                        | "vhdx"
                        | "vmdk"
                        | "qcow"
                        | "qcow2"
                        | "ova"
                        | "vdi"
                        | "exe"
                        | "dll"
                        | "sys"
                )
            );
    }
    if path == "86Box.exe" || ext == Some("dll") {
        return true;
    }
    [
        "readme", "license", "licence", "copying", "notice", "credits", "authors",
    ]
    .iter()
    .any(|stem| {
        lower.strip_prefix(stem).is_some_and(|tail| {
            let label = if matches!(ext, Some("txt" | "md" | "rst" | "license")) {
                tail.rsplit_once('.').map_or(tail, |(label, _)| label)
            } else {
                tail
            };
            label.is_empty()
                || (label.starts_with(['-', '_', ' '])
                    && label.len() > 1
                    && (!tail.contains('.')
                        || matches!(ext, Some("txt" | "md" | "rst" | "license"))))
        })
    })
}

fn check_payload_path(path: &str) -> Result<()> {
    if path.len() > PATH_MAX
        || !path
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"/-._ ()+[],!&@=%$".contains(&b))
    {
        return Err(invalid(format!("Unsupported package path: {path:?}")));
    }
    check_entry_path(path).map_err(|error| invalid(error.to_string()))?;
    // Package paths use one portable subset, including COM0/LPT0.
    if path.split('/').any(|part| {
        let stem = part.split('.').next().unwrap_or("").trim_end_matches(' ');
        is_windows_device_name(stem)
            || matches!(
                stem.to_ascii_lowercase().as_str(),
                "com0" | "lpt0" | "conin$" | "conout$"
            )
    }) || !approved_payload(path)
    {
        return Err(invalid(format!("Not a package payload path: {path:?}")));
    }
    Ok(())
}

impl PackageManifest {
    fn validate(&self) -> Result<u64> {
        if self.format_version != 1
            || self.emulator != "86box"
            || self.architecture != "x64"
            || !is_version(&self.emulator_version)
            || self.executable_path != "86Box.exe"
            || self.roms_path != "roms"
            || !(2..=FILES_MAX).contains(&self.files.len())
        {
            return Err(invalid("Unsupported 86Box package manifest"));
        }
        let mut paths = BTreeMap::<String, (&str, bool)>::new();
        let mut total = 0u64;
        let mut previous = "";
        let mut executable = false;
        let mut roms = false;
        for file in &self.files {
            check_payload_path(&file.path)?;
            if file.path.as_str() <= previous || !is_digest(&file.sha256) {
                return Err(invalid("Unsorted, duplicate or invalid manifest entry"));
            }
            previous = &file.path;
            let mut path = file.path.as_str();
            let mut directory = false;
            loop {
                let key = path.to_ascii_lowercase();
                if let Some((existing, was_dir)) = paths.get(&key) {
                    if *existing != path || !directory || !was_dir {
                        return Err(invalid("Conflicting Windows package paths"));
                    }
                } else {
                    paths.insert(key, (path, directory));
                }
                let Some((parent, _)) = path.rsplit_once('/') else {
                    break;
                };
                path = parent;
                directory = true;
            }
            total = total
                .checked_add(file.size_bytes)
                .filter(|bytes| *bytes <= EXPANDED_MAX)
                .ok_or_else(|| invalid("Expanded package limit exceeded"))?;
            executable |= file.path == self.executable_path && file.size_bytes != 0;
            roms |= file.path.starts_with("roms/") && file.size_bytes != 0;
        }
        if !executable || !roms {
            return Err(invalid(
                "A nonempty 86Box executable and ROM tree are required",
            ));
        }
        Ok(total)
    }

    pub fn canonical_bytes(&self) -> Result<Vec<u8>> {
        self.validate()?;
        let bytes = serde_json::to_vec(self).map_err(|e| invalid(e.to_string()))?;
        if bytes.len() > MANIFEST_MAX {
            return Err(invalid("Manifest exceeds the package limit"));
        }
        Ok(bytes)
    }

    pub fn id(&self) -> Result<String> {
        Ok(hex(&Sha256::digest(self.canonical_bytes()?)))
    }
}

fn plain(path: &Path, directory: bool) -> Result<fs::Metadata> {
    let metadata = fs::symlink_metadata(path)?;
    if is_link_like(&metadata)
        || (directory && !metadata.is_dir())
        || (!directory && !metadata.is_file())
    {
        return Err(invalid(format!(
            "Expected a plain filesystem entry: {}",
            path.display()
        )));
    }
    Ok(metadata)
}

pub(crate) fn checked_directory(path: &Path) -> Result<PathBuf> {
    let absolute = std::path::absolute(path)?;
    for ancestor in absolute.ancestors() {
        plain(ancestor, true)?;
    }
    Ok(absolute.canonicalize()?)
}

pub fn require_separate_staging(directory: &Path, state: &Path) -> Result<()> {
    if checked_directory(state)?.starts_with(checked_directory(directory)?) {
        return Err(invalid(
            "Agent state must not be inside the emulator source directory",
        ));
    }
    Ok(())
}

/// One package operation at a time per paired Windows state directory.
pub fn operation_staging(state: &Path, id: Uuid) -> Result<(File, PathBuf)> {
    let path = checked_directory(state)?.join("package-staging");
    match fs::create_dir(&path) {
        Ok(()) => (),
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => (),
        Err(error) => return Err(error.into()),
    }
    let path = checked_directory(&path)?;
    let lock = path.join("operation.lock");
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
    let file = options.open(&lock)?;
    if is_link_like(&file.metadata()?) || !file.metadata()?.is_file() {
        return Err(invalid("Invalid emulator package operation lock"));
    }
    Ok((file, path.join(format!("{id}.zip"))))
}

pub fn remove_staged_package(path: &Path) -> Result<()> {
    match fs::symlink_metadata(path) {
        Ok(metadata) if metadata.is_file() && !is_link_like(&metadata) => {
            Ok(fs::remove_file(path)?)
        }
        Ok(_) => Err(invalid("Staged package path is not a plain file")),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error.into()),
    }
}
pub(crate) fn source_file(root: &Path, path: &str) -> Result<File> {
    let path = root.join(path);
    for ancestor in path
        .ancestors()
        .skip(1)
        .take_while(|ancestor| *ancestor != root)
    {
        plain(ancestor, true)?;
    }
    plain(root, true)?;
    plain(&path, false)?;
    Ok(open_for_reading(&path)?)
}

pub(crate) fn read_payload(
    input: impl Read,
    size: u64,
    check_pe: bool,
    mut write: impl FnMut(&[u8]) -> io::Result<()>,
) -> Result<String> {
    let mut buffer = vec![0u8; 64 * 1024];
    let mut bytes = input.take(size + 1);
    let mut count = 0u64;
    let mut sha = Sha256::new();
    let mut header = Vec::new();
    loop {
        let n = bytes.read(&mut buffer)?;
        if n == 0 {
            break;
        }
        count += n as u64;
        if count > size {
            return Err(invalid("File exceeds its declared size"));
        }
        let block = &buffer[..n];
        if check_pe && header.len() < PE_HEADER_MAX {
            header.extend_from_slice(&block[..n.min(PE_HEADER_MAX - header.len())]);
        }
        sha.update(block);
        write(block)?;
    }
    if count != size {
        return Err(invalid("File does not match its declared size"));
    }
    if check_pe {
        require_x64_pe(&header)?;
    }
    Ok(hex(&sha.finalize()))
}

fn require_x64_pe(header: &[u8]) -> Result<()> {
    let error = || invalid("86Box.exe is not a Windows AMD64 PE32+ executable");
    if !header.starts_with(b"MZ") {
        return Err(error());
    }
    let offset = header
        .get(60..64)
        .and_then(|b| b.try_into().ok())
        .map(u32::from_le_bytes)
        .and_then(|value| usize::try_from(value).ok())
        .filter(|n| (64..PE_HEADER_MAX - 26).contains(n))
        .ok_or_else(error)?;
    let pe = header.get(offset..offset + 26).ok_or_else(error)?;
    let word = |n: usize| u16::from_le_bytes([pe[n], pe[n + 1]]);
    if pe[..4] != *b"PE\0\0"
        || word(4) != 0x8664
        || word(6) == 0
        || word(20) < 112
        || word(22) & 0x2002 != 0x0002
        || word(24) != 0x020b
        || header.len().saturating_sub(offset + 24) < usize::from(word(20))
    {
        return Err(error());
    }
    Ok(())
}

#[cfg(windows)]
fn detected_version(path: &Path) -> Result<Option<String>> {
    use std::ffi::c_void;
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{
        GetFileVersionInfoSizeW, GetFileVersionInfoW, VS_FIXEDFILEINFO, VerQueryValueW,
    };
    let path: Vec<u16> = path.as_os_str().encode_wide().chain([0]).collect();
    let mut obsolete = 0;
    let size = unsafe { GetFileVersionInfoSizeW(path.as_ptr(), &mut obsolete) };
    if size == 0 {
        let failure = io::Error::last_os_error();
        if matches!(failure.raw_os_error(), Some(1812..=1815)) {
            return Ok(None);
        }
        return Err(failure.into());
    }
    if size as usize > PE_HEADER_MAX {
        return Err(invalid("Oversized executable version resource"));
    }
    let mut data = vec![0u32; (size as usize).div_ceil(4)];
    let mut pointer: *mut c_void = std::ptr::null_mut();
    let mut length = 0;
    if unsafe { GetFileVersionInfoW(path.as_ptr(), 0, size, data.as_mut_ptr().cast()) } == 0 {
        return Err(io::Error::last_os_error().into());
    }
    if unsafe {
        VerQueryValueW(
            data.as_ptr().cast(),
            [92u16, 0].as_ptr(),
            &mut pointer,
            &mut length,
        )
    } == 0
        || pointer.is_null()
        || (length as usize) < std::mem::size_of::<VS_FIXEDFILEINFO>()
    {
        return Err(invalid("Invalid executable version resource"));
    }
    // VerQueryValueW returned the fixed version block inside the still-live resource buffer.
    let version = unsafe { pointer.cast::<VS_FIXEDFILEINFO>().read_unaligned() };
    if version.dwSignature != 0xfeef04bd {
        return Err(invalid("Invalid executable version signature"));
    }
    Ok(Some(format!(
        "{}.{}.{}",
        version.dwProductVersionMS >> 16,
        version.dwProductVersionMS & 0xffff,
        version.dwProductVersionLS >> 16
    )))
}

#[cfg(not(windows))]
fn detected_version(_path: &Path) -> Result<Option<String>> {
    Ok(None)
}

pub fn preview(
    directory: &Path,
    declared_version: Option<&str>,
    exclusions: &[String],
) -> Result<Preview> {
    let root = checked_directory(directory)?;
    let excluded_by_owner: BTreeSet<_> = exclusions.iter().map(String::as_str).collect();
    if excluded_by_owner.len() > FILES_MAX
        || excluded_by_owner
            .iter()
            .any(|path| check_payload_path(path).is_err())
    {
        return Err(invalid("Invalid explicit package exclusion"));
    }
    let mut directories = vec![(root.clone(), String::new())];
    let mut files = Vec::new();
    let mut excluded = Vec::new();
    let mut seen_entries = 0usize;
    let mut expanded = 0u64;
    while let Some((directory, prefix)) = directories.pop() {
        plain(&directory, true)?;
        for result in fs::read_dir(&directory)? {
            seen_entries += 1;
            if seen_entries > FILES_MAX * 2 {
                return Err(invalid("Source inventory limit exceeded"));
            }
            let entry = result?;
            let name = entry
                .file_name()
                .into_string()
                .map_err(|_| invalid("Non-UTF-8 filename in source"))?;
            let path = if prefix.is_empty() {
                name
            } else {
                format!("{prefix}/{name}")
            };
            let metadata = fs::symlink_metadata(entry.path())?;
            if is_link_like(&metadata) {
                return Err(invalid(format!("Reparse point or link refused: {path:?}")));
            }
            if metadata.is_dir() {
                if path == "roms"
                    || (path.starts_with("roms/")
                        && !path.split('/').any(|p| {
                            p.eq_ignore_ascii_case("nvr")
                                || p.eq_ignore_ascii_case("screenshots")
                                || p.eq_ignore_ascii_case("screenshot")
                        }))
                {
                    if path.len() >= PATH_MAX {
                        return Err(invalid("Package directory path is too long"));
                    }
                    check_entry_path(&path).map_err(|error| invalid(error.to_string()))?;
                    directories.push((entry.path(), path));
                } else {
                    excluded.push(path);
                }
            } else if excluded_by_owner.contains(path.as_str()) || !approved_payload(&path) {
                excluded.push(path);
            } else {
                check_payload_path(&path)?;
                let file = source_file(&root, &path)?;
                let size_bytes = file.metadata()?.len();
                expanded = expanded
                    .checked_add(size_bytes)
                    .filter(|bytes| *bytes <= EXPANDED_MAX)
                    .ok_or_else(|| invalid("Expanded package limit exceeded"))?;
                if files.len() == FILES_MAX {
                    return Err(invalid("Package file count exceeded"));
                }
                let sha256 = read_payload(file, size_bytes, path == "86Box.exe", |_| Ok(()))?;
                files.push(PackageFile {
                    path,
                    size_bytes,
                    sha256,
                });
            }
        }
    }
    if excluded_by_owner
        .iter()
        .any(|path| !excluded.iter().any(|item| item == path))
    {
        return Err(invalid(
            "An explicit exclusion does not exist in the source",
        ));
    }
    let detected = detected_version(&root.join("86Box.exe"))?;
    if detected
        .as_deref()
        .zip(declared_version)
        .is_some_and(|(actual, declared)| actual != declared)
    {
        return Err(invalid(
            "The declared version does not match the Windows product version",
        ));
    }
    let version = detected
        .or_else(|| declared_version.map(str::to_owned))
        .ok_or_else(|| invalid("No product version resource; specify --version explicitly"))?;
    files.sort_unstable_by(|a, b| a.path.cmp(&b.path));
    excluded.sort_unstable();
    let manifest = PackageManifest {
        format_version: 1,
        emulator: "86box".into(),
        architecture: "x64".into(),
        emulator_version: version,
        executable_path: "86Box.exe".into(),
        roms_path: "roms".into(),
        files,
    };
    Ok(Preview {
        package_id: manifest.id()?,
        expanded_size_bytes: expanded,
        manifest,
        excluded,
    })
}

pub fn build(
    directory: &Path,
    previewed: &Preview,
    output: &Path,
    exclusions: &[String],
) -> Result<PackageMetadata> {
    build_with_validation_notice(directory, previewed, output, exclusions, || {})
}

pub fn build_with_validation_notice(
    directory: &Path,
    previewed: &Preview,
    output: &Path,
    exclusions: &[String],
    validating: impl FnOnce(),
) -> Result<PackageMetadata> {
    let manifest_bytes = previewed.manifest.canonical_bytes()?;
    if previewed.package_id != hex(&Sha256::digest(&manifest_bytes)) {
        return Err(invalid("Reviewed package ID does not match the manifest"));
    }
    let root = checked_directory(directory)?;
    let output = std::path::absolute(output)?;
    let parent = checked_directory(
        output
            .parent()
            .ok_or_else(|| invalid("Output has no parent"))?,
    )?;
    if parent.starts_with(&root) {
        return Err(invalid("Package output must not be inside the source"));
    }
    let output = parent.join(
        output
            .file_name()
            .ok_or_else(|| invalid("Output has no filename"))?,
    );
    let staged = parent.join(format!(".emucat-package-{}.part", Uuid::new_v4()));
    let file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&staged)?;
    let result = (|| {
        let mut zip = ArchiveWriter::new(file);
        let options = FileOptions {
            modified: DosTime { time: 0, date: 33 },
            compression: EntryCompression::Deflated {
                level: 6,
                restart_interval_log2: None,
            },
            large: false,
        };
        for entry in &previewed.manifest.files {
            check_payload_path(&entry.path)?;
            let file = source_file(&root, &entry.path)?;
            zip.start_file(&format!("payload/{}", entry.path), &options)?;
            let digest =
                read_payload(file, entry.size_bytes, entry.path == "86Box.exe", |bytes| {
                    zip.write_data(bytes)?;
                    if fs::metadata(&staged)?.len() > ARCHIVE_MAX {
                        return Err(io::Error::other("Compressed archive limit exceeded"));
                    }
                    Ok(())
                })?;
            if digest != entry.sha256 {
                return Err(invalid("Source changed since package review"));
            }
            zip.finish_file()?;
        }
        zip.start_file(MANIFEST_NAME, &options)?;
        zip.write_data(&manifest_bytes)?;
        zip.finish_file()?;
        zip.finish()?.sync_all()?;
        validating();
        let (metadata, manifest) = inspect(&staged)?;
        if manifest != previewed.manifest
            || preview(&root, Some(&manifest.emulator_version), exclusions)?.manifest != manifest
        {
            return Err(invalid("Source changed while building the package"));
        }
        rename_no_replace(&staged, &output)?;
        Ok(metadata)
    })();
    if result.is_err()
        && let Err(error) = fs::remove_file(&staged)
    {
        tracing::warn!(%error, "Cannot remove incomplete local emulator package");
    }
    result
}

pub fn inspect(path: &Path) -> Result<(PackageMetadata, PackageManifest)> {
    plain(path, false)?;
    let mut file = open_for_reading(path)?;
    let size = file.metadata()?.len();
    if size == 0 || size > ARCHIVE_MAX {
        return Err(invalid("Compressed archive limit exceeded"));
    }
    let entries = read_central_directory(
        &mut file,
        DirectoryLimits {
            max_entries: (FILES_MAX + 1) as u64,
            max_directory_bytes: (MANIFEST_MAX * 2) as u64,
        },
    )
    .map_err(|error| match error {
        DirectoryError::Malformed(message) | DirectoryError::TooLarge(message) => invalid(message),
        DirectoryError::Io(error) => error.into(),
    })?;
    let mut names = BTreeMap::new();
    for entry in &entries {
        check_entry_kind(entry).map_err(|error| invalid(error.to_string()))?;
        if entry.name != MANIFEST_NAME {
            let path = entry
                .name
                .strip_prefix("payload/")
                .ok_or_else(|| invalid("Unexpected ZIP entry"))?;
            check_payload_path(path)?;
        }
        if entry.flags & 8 != 0 {
            return Err(invalid(
                "Package ZIP entries require complete local headers",
            ));
        }
        if names.insert(entry.name.as_str(), entry).is_some() {
            return Err(invalid("Duplicate ZIP entry"));
        }
    }
    if !names.get(MANIFEST_NAME).is_some_and(|entry| {
        entry.uncompressed_size > 0 && entry.uncompressed_size <= MANIFEST_MAX as u64
    }) {
        return Err(invalid("Missing or oversized package manifest"));
    }
    let mut zip = zip::ZipArchive::new(&mut file).map_err(|e| invalid(e.to_string()))?;
    if zip.len() != entries.len() || zip.offset() != 0 {
        return Err(invalid("ZIP reader and directory disagree"));
    }
    let mut raw = Vec::new();
    zip.by_name(MANIFEST_NAME)
        .map_err(|e| invalid(e.to_string()))?
        .take(MANIFEST_MAX as u64 + 1)
        .read_to_end(&mut raw)?;
    if raw.len() > MANIFEST_MAX {
        return Err(invalid("Manifest limit exceeded"));
    }
    let manifest: PackageManifest =
        serde_json::from_slice(&raw).map_err(|e| invalid(e.to_string()))?;
    if manifest.canonical_bytes()? != raw || manifest.files.len() + 1 != names.len() {
        return Err(invalid(
            "Noncanonical manifest or incomplete package inventory",
        ));
    }
    for entry in &manifest.files {
        let path = format!("payload/{}", entry.path);
        if !names
            .get(path.as_str())
            .is_some_and(|entry_in_zip| entry_in_zip.uncompressed_size == entry.size_bytes)
        {
            return Err(invalid("ZIP differs from the manifest"));
        }
        let input = zip.by_name(&path).map_err(|e| invalid(e.to_string()))?;
        if read_payload(input, entry.size_bytes, entry.path == "86Box.exe", |_| {
            Ok(())
        })? != entry.sha256
        {
            return Err(invalid("Payload checksum mismatch"));
        }
    }
    let mut bounds = Vec::with_capacity(entries.len());
    for (name, entry) in names {
        let member = zip
            .by_name(name)
            .map_err(|error| invalid(error.to_string()))?;
        let data = member
            .data_start()
            .ok_or_else(|| invalid("Missing ZIP member offset"))?;
        let end = data
            .checked_add(entry.compressed_size)
            .ok_or_else(|| invalid("Invalid ZIP member size"))?;
        bounds.push((
            member.header_start(),
            data,
            end,
            member.central_header_start(),
            member.crc32(),
            entry,
        ));
    }
    drop(zip);
    let first_central = bounds
        .iter()
        .map(|member| member.3)
        .min()
        .ok_or_else(|| invalid("Empty ZIP"))?;
    bounds.sort_unstable_by_key(|member| member.0);
    let mut expected = 0;
    for (header, data, end, _, crc, entry) in bounds {
        if header != expected || end > first_central {
            return Err(invalid(
                "Unexpected, overlapping or out-of-range ZIP member",
            ));
        }
        file.seek(SeekFrom::Start(header))?;
        let mut local = [0; 30];
        file.read_exact(&mut local)?;
        let word = |n: usize| u16::from_le_bytes([local[n], local[n + 1]]);
        let dword =
            |n: usize| u32::from_le_bytes(local[n..n + 4].try_into().expect("fixed ZIP header"));
        if local[..4] != *b"PK\x03\x04"
            || word(6) != entry.flags
            || word(8) != entry.method
            || dword(14) != crc
            || u64::from(dword(18)) != entry.compressed_size
            || u64::from(dword(22)) != entry.uncompressed_size
            || header + 30 + u64::from(word(26)) + u64::from(word(28)) != data
            || usize::from(word(26)) != entry.name.len()
        {
            return Err(invalid("ZIP local and central headers disagree"));
        }
        let mut name = vec![0; usize::from(word(26))];
        file.read_exact(&mut name)?;
        if name != entry.name.as_bytes() {
            return Err(invalid("ZIP local and central paths disagree"));
        }
        expected = end;
    }
    if expected != first_central {
        return Err(invalid("Unexpected data before the ZIP central directory"));
    }
    file.rewind()?;
    let metadata = PackageMetadata {
        package_id: manifest.id()?,
        emulator_version: manifest.emulator_version.clone(),
        architecture: manifest.architecture.clone(),
        format_version: manifest.format_version,
        archive_sha256: read_payload(file, size, false, |_| Ok(()))?,
        archive_size_bytes: size,
        expanded_size_bytes: manifest.validate()?,
        file_count: manifest.files.len(),
    };
    Ok((metadata, manifest))
}
