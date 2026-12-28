use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::{self, Read, Seek, SeekFrom};
use std::ops::Range;
use std::path::{Path, PathBuf};

use crate::packaging::open_for_reading;

pub(crate) const CONFIG_NAME: &str = "86box.cfg";
pub(crate) const CONFIG_LIMIT: u64 = 1024 * 1024;
const HDD_BUSES: &[&str] = &["mfm", "xta", "esdi", "ide", "atapi", "scsi"];
const FLOPPY_TYPES: &[&str] = &[
    "525_1dd",
    "525_2dd",
    "525_2qd",
    "525_2hd",
    "525_2hd_ps2",
    "525_2hd_dualrpm",
    "35_1dd",
    "35_2dd",
    "35_2hd",
    "35_2hd_ps2",
    "35_2hd_nec",
    "35_2hd_3mode",
    "35_2ed",
    "35_2ed_dualrpm",
];

fn may_mount_hard_disk(parameters: &str) -> bool {
    let mut fields = parameters.split(',').map(str::trim);
    let geometry =
        std::array::from_fn::<_, 3, _>(|_| fields.next().and_then(|v| v.parse::<u32>().ok()));
    if geometry.contains(&Some(0)) {
        return false;
    }
    let write_protect = fields.next().and_then(|v| v.parse::<i32>().ok());
    let bus = fields
        .next()
        .and_then(|bus| bus.split_ascii_whitespace().next());
    // A partially parsed entry is not proof of an inactive disk.
    !(geometry.iter().all(Option::is_some)
        && write_protect.is_some()
        && bus.is_some_and(|bus| !HDD_BUSES.contains(&bus)))
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum MediaKind {
    HardDisk,
    Floppy,
    CdRom,
    Cartridge,
}

impl MediaKind {
    fn label(self) -> &'static str {
        match self {
            Self::HardDisk => "Hard disk",
            Self::Floppy => "Floppy",
            Self::CdRom => "CD-ROM",
            Self::Cartridge => "Removable disk",
        }
    }
}

pub(crate) struct Reference<'a> {
    pub(crate) kind: MediaKind,
    drive: String,
    path: &'a str,
    value: Range<usize>,
}

impl Reference<'_> {
    fn diagnostic(&self, reason: &str) -> String {
        format!(
            "{} {} ({:?}): {reason}",
            self.kind.label(),
            self.drive,
            self.path
        )
    }

    fn path(&self) -> &str {
        self.path.strip_prefix("wp://").unwrap_or(self.path)
    }

    fn with_relative_path(&self, relative: &str) -> String {
        if self.path.starts_with("wp://") {
            format!("wp://{relative}")
        } else {
            relative.to_owned()
        }
    }
}

/// 86Box looks up the first exact section and the first exact key in it. Media history
/// and unrelated settings are not paths considered by this policy.
pub(crate) fn references(config: &str) -> Vec<Reference<'_>> {
    let mut groups = [HashMap::new(), HashMap::new(), HashMap::new()];
    let mut seen = [false; 3];
    let mut group = None;
    let mut offset = 0;
    for raw in config.split_inclusive('\n') {
        let line = raw.trim_end_matches(['\r', '\n']);
        let text = line.trim_start_matches('\u{feff}').trim_start();
        if let Some(name) = text.strip_prefix('[').and_then(|s| s.split_once(']')) {
            group = match name.0 {
                "Hard disks" => Some(0),
                "Floppy and CD-ROM drives" => Some(1),
                "Other removable devices" => Some(2),
                _ => None,
            }
            .filter(|&i| !std::mem::replace(&mut seen[i], true));
        } else if let Some(i) = group
            && !text.starts_with(['#', ';'])
            && let Some((key, raw_value)) = text.split_once('=')
        {
            let value = raw_value.trim();
            let end = offset + line.len() - (raw_value.len() - raw_value.trim_end().len());
            groups[i]
                .entry(key.trim_end())
                .or_insert((value, end.saturating_sub(value.len())..end));
        }
        offset += raw.len();
    }

    let mut result = Vec::new();
    for (kind, prefix, count, group) in [
        (MediaKind::HardDisk, "hdd", 88, &groups[0]),
        (MediaKind::Floppy, "fdd", 4, &groups[1]),
        (MediaKind::CdRom, "cdrom", 8, &groups[1]),
        (MediaKind::Cartridge, "mo", 4, &groups[2]),
        (MediaKind::Cartridge, "zip", 4, &groups[2]),
        (MediaKind::Cartridge, "rdisk", 4, &groups[2]),
    ] {
        for index in 1..=count {
            let drive = format!("{prefix}_{index:02}");
            let suffix = if matches!(kind, MediaKind::CdRom | MediaKind::Cartridge) {
                "image_path"
            } else {
                "fn"
            };
            let Some((path, value)) = group.get(format!("{drive}_{suffix}").as_str()) else {
                continue;
            };
            if path.is_empty() {
                continue;
            }
            let parameters = group
                .get(format!("{drive}_parameters").as_str())
                .map(|entry| entry.0);
            let enabled = match kind {
                MediaKind::HardDisk => parameters.is_some_and(may_mount_hard_disk),
                MediaKind::Floppy => group
                    .get(format!("{drive}_type").as_str())
                    .map_or(index <= 2, |(value, _)| FLOPPY_TYPES.contains(value)),
                MediaKind::CdRom => parameters.is_some_and(|parameters| {
                    parameters
                        .split_once(',')
                        .and_then(|(_, bus)| bus.split_ascii_whitespace().next())
                        .is_some_and(|bus| {
                            matches!(bus, "ide" | "atapi" | "scsi" | "xta" | "mitsumi" | "mke")
                        })
                }),
                MediaKind::Cartridge => parameters.is_some_and(|parameters| {
                    parameters
                        .split_once(',')
                        .and_then(|(_, bus)| bus.split_ascii_whitespace().next())
                        .is_some_and(|bus| matches!(bus, "atapi" | "scsi" | "ide"))
                }),
            };
            if enabled {
                result.push(Reference {
                    kind,
                    drive,
                    path,
                    value: value.clone(),
                });
            }
        }
    }
    result
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum PathForm {
    Relative(String),
    ExternalRelative,
    Absolute,
    Unresolved,
}

pub(crate) fn path_form(path: &str) -> PathForm {
    let path = path.replace('\\', "/");
    if path.starts_with("//?/") || path.starts_with("//./") || path.starts_with('<') {
        return PathForm::Unresolved;
    }
    let bytes = path.as_bytes();
    if path.starts_with("//")
        || (bytes
            .get(0..3)
            .is_some_and(|b| b[0].is_ascii_alphabetic() && b[1..] == *b":/"))
        || (cfg!(unix) && path.starts_with('/'))
    {
        return PathForm::Absolute;
    }
    if path.starts_with('/') || path.contains(':') || path.contains('\0') {
        return PathForm::Unresolved;
    }
    let mut parts = Vec::new();
    let mut escaped = false;
    for part in path.split('/') {
        match part {
            "" | "." => (),
            ".." if parts.pop().is_none() => escaped = true,
            ".." => (),
            part if crate::extraction::check_entry_path(part).is_err() => {
                return PathForm::Unresolved;
            }
            part => parts.push(part),
        }
    }
    if escaped {
        PathForm::ExternalRelative
    } else if parts.is_empty() {
        PathForm::Unresolved
    } else {
        PathForm::Relative(parts.join("/"))
    }
}

#[derive(Debug, PartialEq, Eq)]
enum Location {
    InternalRelative(String),
    InternalAbsolute(String),
    ExternalRelative,
    ExternalAbsolute,
    Missing,
    Unresolved,
}

fn contained_path<'a>(root: &Path, file: &'a Path) -> Option<&'a Path> {
    if cfg!(windows) {
        use std::path::{Component, Prefix};
        let mut components = file.components();
        for part in root.components() {
            let candidate = components.next()?;
            let same = match (part, candidate) {
                (Component::Normal(a), Component::Normal(b)) => {
                    a.to_str()?.to_lowercase() == b.to_str()?.to_lowercase()
                }
                (Component::Prefix(a), Component::Prefix(b)) => match (a.kind(), b.kind()) {
                    (
                        Prefix::Disk(a) | Prefix::VerbatimDisk(a),
                        Prefix::Disk(b) | Prefix::VerbatimDisk(b),
                    ) => a.eq_ignore_ascii_case(&b),
                    _ => a == b,
                },
                (a, b) => a == b,
            };
            if !same {
                return None;
            }
        }
        Some(components.as_path())
    } else {
        file.strip_prefix(root).ok()
    }
}

fn resolve(root: &Path, reference: &Reference<'_>) -> Location {
    let path = reference.path();
    let form = path_form(path);
    let absolute = form == PathForm::Absolute;
    let candidate = match &form {
        PathForm::Unresolved => return Location::Unresolved,
        // A UNC name is not proven to be part of a local VM, and probing it would
        // contact a remote host during ordinary local validation.
        PathForm::Absolute if path.starts_with("//") || path.starts_with("\\\\") => {
            return Location::ExternalAbsolute;
        }
        PathForm::Absolute => PathBuf::from(path),
        PathForm::ExternalRelative => root.join(path.replace('\\', "/")),
        PathForm::Relative(path) => root.join(path),
    };
    match candidate.canonicalize() {
        Ok(file) => {
            let Some(relative) = contained_path(root, &file) else {
                return if absolute {
                    Location::ExternalAbsolute
                } else {
                    Location::ExternalRelative
                };
            };
            let Some(relative) = relative.to_str() else {
                return Location::Unresolved;
            };
            if relative.is_empty()
                || !(file.is_file() || reference.kind == MediaKind::CdRom && file.is_dir())
            {
                return Location::Unresolved;
            }
            let relative = relative.replace('\\', "/");
            if absolute {
                Location::InternalAbsolute(relative)
            } else if matches!(form, PathForm::ExternalRelative) {
                // This path goes through the original directory's parent. Moving the VM
                // can change what it refers to, even when it happens to come back today.
                Location::Unresolved
            } else {
                Location::InternalRelative(relative)
            }
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            if form == PathForm::ExternalRelative {
                return Location::ExternalRelative;
            }
            if fs::symlink_metadata(&candidate).is_ok() {
                return Location::Unresolved;
            }
            for ancestor in candidate.ancestors().skip(1) {
                if let Ok(existing) = ancestor.canonicalize() {
                    if contained_path(root, &existing).is_none() {
                        return if absolute {
                            Location::ExternalAbsolute
                        } else {
                            Location::ExternalRelative
                        };
                    }
                    return Location::Missing;
                }
                if fs::symlink_metadata(ancestor).is_ok() {
                    return Location::Unresolved;
                }
            }
            Location::Unresolved
        }
        Err(_) => Location::Unresolved,
    }
}

pub(crate) fn read_config(reader: impl Read) -> io::Result<String> {
    let mut bytes = Vec::new();
    reader.take(CONFIG_LIMIT + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > CONFIG_LIMIT {
        return Err(io::Error::other(
            "86box.cfg exceeds the configuration inspection limit",
        ));
    }
    String::from_utf8(bytes).map_err(|_| io::Error::other("86box.cfg is not UTF-8"))
}

pub(crate) fn read_local_config(root: &Path) -> io::Result<String> {
    let metadata = fs::symlink_metadata(root.join(CONFIG_NAME))?;
    if !metadata.is_file() || crate::discovery::is_link_like(&metadata) {
        return Err(io::Error::other("86box.cfg is not a plain file"));
    }
    read_config(open_for_reading(&root.join(CONFIG_NAME))?)
}

pub(crate) fn has_vhd_parent(footer: &[u8]) -> bool {
    footer.len() == 512 && &footer[..8] == b"conectix" && footer[60..64] == [0, 0, 0, 4]
}

pub(crate) fn check_disk(file: &mut File) -> io::Result<bool> {
    let mut footer = [0; 512];
    let len = file.metadata()?.len();
    if len < 512 {
        return Ok(false);
    }
    file.seek(SeekFrom::Start(len - 512))?;
    file.read_exact(&mut footer)?;
    file.rewind()?;
    Ok(has_vhd_parent(&footer))
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Inspection {
    OrdinaryStart,
    VolatileStart,
    Publication,
}

fn cue_files(text: &str) -> impl Iterator<Item = &str> {
    text.lines().filter_map(|line| {
        let line = line.trim();
        let (command, fields) = line.split_once(char::is_whitespace)?;
        if !command.eq_ignore_ascii_case("FILE") {
            return None;
        }
        let fields = fields.trim_start();
        let (filename, kind) = match fields.strip_prefix('"') {
            Some(quoted) => quoted.split_once('"')?,
            None => fields.split_once(char::is_whitespace)?,
        };
        let kind = kind.split_ascii_whitespace().next()?.to_ascii_uppercase();
        matches!(
            kind.as_str(),
            "BINARY" | "MOTOROLA" | "WAVE" | "AIFF" | "MP3"
        )
        .then_some(filename)
    })
}

pub(crate) fn media_warnings(
    root: &Path,
    config: &str,
    inspection: Inspection,
    files: Option<&HashSet<String>>,
) -> io::Result<Vec<String>> {
    let root = root.canonicalize()?;
    let mut warnings = Vec::new();
    for media in references(config) {
        if media.kind == MediaKind::HardDisk && inspection != Inspection::VolatileStart {
            continue;
        }
        let location = resolve(&root, &media);
        let description = match &location {
            Location::ExternalRelative | Location::ExternalAbsolute => Some("external media"),
            Location::Unresolved => Some("media containment could not be established"),
            Location::Missing if inspection != Inspection::OrdinaryStart => {
                Some("active media is missing")
            }
            Location::InternalAbsolute(_) if inspection != Inspection::OrdinaryStart => {
                Some("absolute media reference can continue to use the original location")
            }
            Location::InternalRelative(path)
                if files.is_some_and(|files| !files.contains(&path.to_lowercase())) =>
            {
                Some("active media is not included in the archive")
            }
            _ => None,
        };
        if let Some(reason) = description {
            warnings.push(media.diagnostic(reason));
        }
        let (Location::InternalRelative(relative) | Location::InternalAbsolute(relative)) =
            location
        else {
            continue;
        };
        let path = root.join(&relative);
        if media.kind == MediaKind::HardDisk {
            match open_for_reading(&path).and_then(|mut file| check_disk(&mut file)) {
                Ok(true) => warnings
                    .push(media.diagnostic("differencing VHD parent chain was not verified")),
                Ok(false) => (),
                Err(_) => {
                    warnings.push(media.diagnostic("hard disk parent chain could not be inspected"))
                }
            }
        } else if media.kind == MediaKind::CdRom
            && path
                .extension()
                .is_some_and(|extension| extension.eq_ignore_ascii_case("mds"))
        {
            warnings.push(media.diagnostic("MDS track dependencies were not inspected"));
        } else if media.kind == MediaKind::CdRom
            && path
                .extension()
                .is_some_and(|extension| extension.eq_ignore_ascii_case("cue"))
        {
            let cue = match open_for_reading(&path).and_then(read_config) {
                Ok(cue) => cue,
                Err(_) => {
                    warnings.push(media.diagnostic("CUE tracks could not be inspected"));
                    continue;
                }
            };
            let parent = relative.rsplit_once('/').map_or("", |(parent, _)| parent);
            for (index, name) in cue_files(&cue).enumerate() {
                if index == 1000 {
                    warnings.push(media.diagnostic("additional CUE tracks were not inspected"));
                    break;
                }
                let track = match path_form(name) {
                    PathForm::Relative(_) | PathForm::ExternalRelative if !parent.is_empty() => {
                        format!("{parent}/{name}")
                    }
                    _ => name.to_owned(),
                };
                let reference = Reference {
                    path: &track,
                    value: 0..0,
                    drive: media.drive.clone(),
                    kind: media.kind,
                };
                let reason = match resolve(&root, &reference) {
                    Location::ExternalAbsolute | Location::ExternalRelative => {
                        Some("external CUE track")
                    }
                    Location::Unresolved => Some("CUE track containment could not be established"),
                    Location::InternalAbsolute(_) if inspection != Inspection::OrdinaryStart => {
                        Some("absolute CUE track reference may not follow the VM")
                    }
                    Location::Missing if inspection != Inspection::OrdinaryStart => {
                        Some("CUE track is missing")
                    }
                    Location::InternalRelative(path)
                        if files.is_some_and(|files| !files.contains(&path.to_lowercase())) =>
                    {
                        Some("CUE track is not included in the archive")
                    }
                    _ => None,
                };
                if let Some(reason) = reason {
                    warnings.push(reference.diagnostic(reason));
                }
            }
        }
    }
    Ok(warnings)
}

pub(crate) struct Publication {
    pub(crate) archived_config: String,
    pub(crate) disks: HashMap<String, String>,
}

pub(crate) fn archived_disks(
    config: &str,
    files: &HashSet<String>,
) -> Result<HashMap<String, String>, String> {
    let mut disks = HashMap::new();
    let mut reasons = Vec::new();
    for media in references(config) {
        if media.kind != MediaKind::HardDisk {
            continue;
        }
        let reason = match path_form(media.path()) {
            PathForm::Relative(path) if files.contains(&path.to_lowercase()) => {
                disks.insert(
                    path.to_lowercase(),
                    media.diagnostic("differencing VHD parent chain is not qualified for cloning"),
                );
                continue;
            }
            PathForm::Relative(_) => "hard disk image is missing from this archive",
            PathForm::ExternalRelative => "external hard disk reference",
            PathForm::Absolute => {
                "the archive cannot establish where this absolute hard disk reference originally resolved"
            }
            PathForm::Unresolved => "hard disk containment could not be established",
        };
        reasons.push(media.diagnostic(reason));
    }
    if reasons.is_empty() {
        Ok(disks)
    } else {
        Err(reasons.join("\n"))
    }
}

pub(crate) fn archived_warnings(
    config: &str,
    mut contains: impl FnMut(&str, MediaKind) -> bool,
    mut read_cue: impl FnMut(&str) -> io::Result<String>,
) -> Vec<String> {
    let mut warnings = Vec::new();
    for media in references(config) {
        if media.kind == MediaKind::HardDisk {
            continue;
        }
        let relative = match path_form(media.path()) {
            PathForm::Relative(path) if contains(&path, media.kind) => path,
            form => {
                let reason = match form {
                    PathForm::Relative(_) => "active media is not included in the archive",
                    PathForm::ExternalRelative => "external media",
                    _ => "media location could not be established from the archive",
                };
                warnings.push(media.diagnostic(reason));
                continue;
            }
        };
        if media.kind != MediaKind::CdRom {
            continue;
        }
        if relative.to_ascii_lowercase().ends_with(".mds") {
            warnings.push(media.diagnostic("MDS track dependencies were not inspected"));
        }
        if !relative.to_ascii_lowercase().ends_with(".cue") {
            continue;
        }
        let cue = match read_cue(&relative) {
            Ok(cue) => cue,
            Err(_) => {
                warnings.push(media.diagnostic("CUE tracks could not be inspected"));
                continue;
            }
        };
        let parent = relative.rsplit_once('/').map_or("", |(parent, _)| parent);
        for (index, name) in cue_files(&cue).enumerate() {
            if index == 1000 {
                warnings.push(media.diagnostic("additional CUE tracks were not inspected"));
                break;
            }
            let track = match path_form(name) {
                PathForm::Relative(_) | PathForm::ExternalRelative if !parent.is_empty() => {
                    format!("{parent}/{name}")
                }
                _ => name.to_owned(),
            };
            let reason = match path_form(&track) {
                PathForm::Relative(path) if contains(&path, media.kind) => continue,
                PathForm::Relative(_) => "CUE track is not included in the archive",
                PathForm::ExternalRelative => "external CUE track",
                _ => "CUE track location could not be established from the archive",
            };
            warnings.push(format!("{} ({name:?}): {reason}", media.drive));
        }
    }
    warnings
}

/// Check the exact file set selected by packaging. Any normalized text is for the archive only.
pub(crate) fn publication(
    root: &Path,
    config: &str,
    files: &HashSet<String>,
    normalize_absolute: bool,
) -> Result<Publication, String> {
    let root = root
        .canonicalize()
        .map_err(|error| format!("Cannot verify the VM directory: {error}"))?;
    let mut disks = HashMap::new();
    let mut reasons = Vec::new();
    let mut replacements = Vec::new();
    for media in references(config) {
        if media.kind != MediaKind::HardDisk {
            continue;
        }
        let location = resolve(&root, &media);
        let (relative, normalize) = match location {
            Location::InternalRelative(path) => (path, false),
            Location::InternalAbsolute(path) if normalize_absolute => (path, true),
            _ => {
                reasons.push(media.diagnostic(match location {
                    Location::InternalAbsolute(_) => {
                        "absolute hard disk reference; use a relative path"
                    }
                    Location::ExternalAbsolute | Location::ExternalRelative => {
                        "external hard disk reference"
                    }
                    Location::Missing => "missing hard disk image",
                    Location::Unresolved => "hard disk containment could not be established",
                    Location::InternalRelative(_) => unreachable!(),
                }));
                continue;
            }
        };
        let key = relative.to_lowercase();
        let configured_entry = match path_form(media.path()) {
            PathForm::Relative(path) => path.to_lowercase(),
            _ => key.clone(),
        };
        if !files.contains(&key) || !files.contains(&configured_entry) {
            reasons.push(media.diagnostic("hard disk image is not included in the archive"));
            continue;
        }
        match open_for_reading(&root.join(&relative)).and_then(|mut file| check_disk(&mut file)) {
            Ok(false) => (),
            Ok(true) => {
                reasons.push(
                    media.diagnostic(
                        "differencing VHD parent chain is not qualified for publication",
                    ),
                );
                continue;
            }
            Err(error) => {
                reasons.push(media.diagnostic(&format!("cannot verify hard disk image: {error}")));
                continue;
            }
        }
        disks.insert(
            key,
            media.diagnostic("differencing VHD parent chain is not qualified for publication"),
        );
        if normalize {
            let replacement = media.with_relative_path(&relative);
            replacements.push((media.value, replacement));
        }
    }
    if !reasons.is_empty() {
        return Err(reasons.join("\n"));
    }
    Ok(Publication {
        archived_config: replace_values(config, replacements),
        disks,
    })
}

fn replace_values(config: &str, mut replacements: Vec<(Range<usize>, String)>) -> String {
    replacements.sort_by_key(|(range, _)| range.start);
    let mut output = config.to_owned();
    for (value, replacement) in replacements.into_iter().rev() {
        output.replace_range(value, &replacement);
    }
    output
}

/// A tested workspace can have absolute paths pointing to itself. For a newly extracted
/// workspace, only a proven match to both the source tree and the destination is rewritten.
pub(crate) fn normalize_copy(
    config: &str,
    source: &Path,
    destination: &Path,
) -> io::Result<Option<String>> {
    let canonical_source = source.canonicalize()?;
    let destination = destination.canonicalize()?;
    let mut replacements = Vec::new();
    for media in references(config) {
        let configured = PathBuf::from(media.path().replace('\\', "/"));
        let stored_relative = contained_path(source, &configured)
            .or_else(|| contained_path(&canonical_source, &configured))
            .and_then(Path::to_str)
            .map(path_form);
        if let Location::InternalAbsolute(relative) = resolve(&canonical_source, &media)
            && let Some(PathForm::Relative(stored)) = stored_relative
            // A live junction or alias cannot establish which archived file an old path meant.
            && (stored == relative || cfg!(windows) && stored.to_lowercase() == relative.to_lowercase())
            && let Ok(target) = destination.join(&relative).canonicalize()
            && contained_path(&destination, &target).is_some()
            && (target.is_file() || media.kind == MediaKind::CdRom && target.is_dir())
        {
            // Passing an alternate filename to a differencing disk is not qualified.
            if media.kind == MediaKind::HardDisk {
                match open_for_reading(&target).and_then(|mut file| check_disk(&mut file)) {
                    Ok(false) => (),
                    _ => continue,
                }
            }
            let replacement = media.with_relative_path(&relative);
            replacements.push((media.value, replacement));
        }
    }
    Ok((!replacements.is_empty()).then(|| replace_values(config, replacements)))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hdd(path: &str) -> String {
        format!("[Hard disks]\nhdd_01_parameters = 63, 16, 200, 0, scsi\nhdd_01_fn = {path}\n")
    }

    #[test]
    fn classifies_windows_paths_without_treating_every_parent_segment_as_an_escape() {
        assert_eq!(
            path_form(r"disks\..\disk with spaces.vhd"),
            PathForm::Relative("disk with spaces.vhd".into())
        );
        assert_eq!(
            path_form(r"disks/../../disk.vhd"),
            PathForm::ExternalRelative
        );
        assert_eq!(path_form(r"C:disk.vhd"), PathForm::Unresolved);
        assert_eq!(
            path_form(r"\disk.vhd"),
            if cfg!(windows) {
                PathForm::Unresolved
            } else {
                PathForm::Absolute
            }
        );
        assert_eq!(path_form(r"\\nas\share\disk.vhd"), PathForm::Absolute);
        assert_eq!(path_form(r"\\.\physicaldrive0"), PathForm::Unresolved);
        assert_eq!(path_form("<exe_path>/disk.vhd"), PathForm::Unresolved);
    }

    #[test]
    fn discovers_only_enabled_mounted_media_and_checks_cue_track_paths() {
        let vm = tempfile::tempdir().unwrap();
        fs::create_dir(vm.path().join("optical")).unwrap();
        fs::create_dir(vm.path().join("optical/Directory Disc")).unwrap();
        fs::write(
            vm.path().join("optical/disc.cue"),
            concat!(
                "FILE \"../../external track.bin\" BINARY\n",
                "FILE \"local track.bin\" BINARY\n",
                "CDTEXTFILE \"../../ignored.txt\"\n",
            ),
        )
        .unwrap();
        fs::write(vm.path().join("optical/local track.bin"), [0]).unwrap();
        let config = concat!(
            "[Hard disks]\n",
            "hdd_01_fn = ../disabled.img\n",
            "hdd_02_parameters = 0, 0, 0, 0, ide\nhdd_02_fn = ../bad geometry.img\n",
            "[Floppy and CD-ROM drives]\n",
            "fdd_01_type = none\nfdd_01_fn = C:/disabled.img\n",
            "fdd_02_image_history_01 = C:/history.img\n",
            "fdd_02_fn = wp://../shared with spaces.img\n",
            "fdd_02_fn = ../shadowed.img\n",
            "cdrom_01_parameters = 0, none\ncdrom_01_image_path = ../disabled.iso\n",
            "cdrom_02_parameters = 0, scsi\ncdrom_02_host_drive = 0\n",
            "cdrom_02_image_path = optical/disc.cue\n",
            "cdrom_02_image_history_01 = arbitrary text\n",
            "cdrom_03_parameters = 1, scsi\ncdrom_03_image_path = optical/Directory Disc\n",
        );
        let listed = references(config);
        assert_eq!(
            listed.iter().map(|media| media.path).collect::<Vec<_>>(),
            [
                "wp://../shared with spaces.img",
                "optical/disc.cue",
                "optical/Directory Disc"
            ]
        );
        let warnings = media_warnings(vm.path(), config, Inspection::OrdinaryStart, None).unwrap();
        assert_eq!(warnings.len(), 2, "{warnings:?}");
        assert!(warnings[0].contains("shared with spaces.img"));
        assert!(warnings[1].contains("external track.bin"));
    }

    #[test]
    fn does_not_treat_a_redirected_file_as_internal() {
        let base = tempfile::tempdir().unwrap();
        let vm = base.path().join("VM");
        let external = base.path().join("External");
        fs::create_dir(&vm).unwrap();
        fs::create_dir(&external).unwrap();
        fs::write(external.join("disk.vhd"), [0]).unwrap();
        #[cfg(windows)]
        assert!(
            std::process::Command::new("cmd.exe")
                .args(["/d", "/c", "mklink", "/J"])
                .arg(vm.join("linked"))
                .arg(&external)
                .output()
                .unwrap()
                .status
                .success()
        );
        #[cfg(unix)]
        std::os::unix::fs::symlink(&external, vm.join("linked")).unwrap();
        let cfg = hdd("linked/disk.vhd");
        let root = vm.canonicalize().unwrap();
        assert_eq!(
            resolve(&root, &references(&cfg)[0]),
            Location::ExternalRelative
        );
    }

    #[test]
    fn clone_normalizes_only_proven_local_disks_and_refuses_differencing_vhds() {
        let vm = tempfile::tempdir().unwrap();
        let disk = vm.path().join("disk.vhd");
        fs::write(&disk, [0]).unwrap();
        let files = HashSet::from(["disk.vhd".to_owned()]);
        let cfg = hdd(disk.to_str().unwrap());
        let published = publication(vm.path(), &cfg, &files, true).unwrap();
        assert_eq!(published.archived_config, hdd("disk.vhd"));
        assert!(publication(vm.path(), &cfg, &files, false).is_err());
        let mut footer = [0; 512];
        footer[..8].copy_from_slice(b"conectix");
        footer[60..64].copy_from_slice(&4u32.to_be_bytes());
        fs::write(disk, footer).unwrap();
        let refusal = publication(vm.path(), &hdd("disk.vhd"), &files, false)
            .err()
            .unwrap();
        assert!(refusal.contains("differencing VHD"));
    }

    #[test]
    fn publication_rechecks_the_configuration_after_external_media_consent() {
        use crate::emulators::{EmulatorType, VmName};
        use crate::packaging::{
            BuildRequest, SourceErrorKind, build_persistent_archive, staging_path,
        };
        use crate::repository::CancelFlag;
        use uuid::Uuid;
        let base = tempfile::tempdir().unwrap();
        let stage = tempfile::tempdir().unwrap();
        let name = VmName::new("Reviewed VM").unwrap();
        let vm = base.path().join(name.as_str());
        fs::create_dir(&vm).unwrap();
        let external = b"synthetic external floppy";
        fs::write(base.path().join("shared.img"), external).unwrap();
        fs::write(vm.join("disk.img"), b"synthetic HDD").unwrap();
        let config = format!(
            "{}[Floppy and CD-ROM drives]\nfdd_01_fn = ../shared.img\n",
            hdd("disk.img")
        );
        let cfg = vm.join(CONFIG_NAME);
        fs::write(&cfg, &config).unwrap();
        let request = BuildRequest {
            emulator: EmulatorType::Box86,
            vm_name: &name,
            root: &vm,
            staging_dir: stage.path(),
            operation_id: Uuid::new_v4(),
        };
        let refused = build_persistent_archive(
            &request,
            &mut |_| {},
            &CancelFlag::new(),
            false,
            &mut |warnings| {
                assert_eq!(warnings.len(), 1);
                assert!(warnings[0].contains("../shared.img"));
                fs::write(&cfg, config.replace("../shared.img", "../another.img")).unwrap();
                Ok(())
            },
        )
        .unwrap_err();
        assert_eq!(refused.kind, SourceErrorKind::Changed);
        assert!(!staging_path(stage.path(), request.operation_id).exists());
        assert_eq!(fs::read(base.path().join("shared.img")).unwrap(), external);
    }
}
