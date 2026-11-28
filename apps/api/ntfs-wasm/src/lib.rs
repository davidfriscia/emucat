//! EmuCat's read-only NTFS reader (decision 0062), compiled to `wasm32-unknown-unknown` and run by the API in a
//! bounded worker thread.
//!
//! The module has no filesystem, no network and no clock. It imports exactly two things: its linear memory, which
//! the host creates with a fixed maximum, and `host.read`, a synchronous callback that copies a byte range of the
//! volume into the module's memory. Every byte of the volume arrives through that callback, which the host checks
//! and bounds; nothing here can name anything outside the volume.
//!
//! One instance reads one volume. Its state is a single slot that `nw_open` fills and `nw_close` empties; there is
//! nothing else global and nothing leaked. Results are JSON produced by `serde_json` (proper escaping, never built by
//! hand) into one output buffer whose size is capped; the host copies it out after each call.
//!
//! Files and directories are named by their MFT record number **and** sequence number, both of which the host only
//! ever got from this module's own listings. A record whose sequence number differs (a reused record, a damaged
//! index) is refused rather than read.
//!
//! Refused, never guessed at: LZNT1-compressed and EFS-encrypted data, reparse points (never followed), named
//! streams (not exposed), and anything the `ntfs` crate reports as malformed. Nothing is ever written: the crate
//! has no write support, and the volume is only read through `host.read`.

use ntfs::structured_values::{NtfsFileAttributeFlags, NtfsFileNamespace};
use ntfs::{Ntfs, NtfsAttributeFlags, NtfsFile, NtfsReadSeek};
use serde::Serialize;
use std::cell::RefCell;
use std::io::{self, Read, Seek, SeekFrom};

#[link(wasm_import_module = "host")]
extern "C" {
    /// Copies up to `len` bytes of the volume at `offset` into `dst`. Returns the number copied (fewer only at the
    /// end of the volume), or a negative value when the read failed or the operation was cancelled.
    fn read(offset: u64, len: u32, dst: *mut u8) -> i32;
}

/// The largest single read asked of the host. Matches the host's shared buffer.
const HOST_READ_MAX: u64 = 1 << 20;
/// The largest JSON result. A listing is bounded by its entry limit well before this.
const OUTPUT_MAX: usize = 16 << 20;
/// The largest name the host may hand in (bytes of UTF-8).
const INPUT_MAX: u32 = 4096;
/// The largest read of a file's data in one call.
const READ_MAX: u32 = 1 << 20;
/// Steps of an index walk per listed entry, beyond which the index is taken to be cyclic or damaged.
const WALK_STEPS_PER_ENTRY: u64 = 4;
const WALK_STEPS_BASE: u64 = 4096;

struct HostReader {
    position: u64,
    size: u64,
}

impl Read for HostReader {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if self.position >= self.size || buf.is_empty() {
            return Ok(0);
        }
        let wanted = (buf.len() as u64).min(self.size - self.position).min(HOST_READ_MAX);
        // SAFETY: `buf` is a valid, writable slice of at least `wanted` bytes in this module's memory; the host
        // writes at most `wanted` bytes into it and never keeps the pointer.
        let got = unsafe { read(self.position, wanted as u32, buf.as_mut_ptr()) };
        if got < 0 {
            return Err(io::Error::new(io::ErrorKind::Other, "host_read_failed"));
        }
        let got = got as u64;
        if got > wanted {
            return Err(io::Error::new(io::ErrorKind::Other, "host_read_overrun"));
        }
        self.position += got;
        Ok(got as usize)
    }
}

impl Seek for HostReader {
    fn seek(&mut self, to: SeekFrom) -> io::Result<u64> {
        let target = match to {
            SeekFrom::Start(value) => Some(value),
            SeekFrom::End(delta) => offset(self.size, delta),
            SeekFrom::Current(delta) => offset(self.position, delta),
        };
        match target {
            Some(value) => {
                self.position = value;
                Ok(value)
            }
            None => Err(io::Error::new(io::ErrorKind::InvalidInput, "seek_out_of_range")),
        }
    }
}

fn offset(base: u64, delta: i64) -> Option<u64> {
    if delta >= 0 {
        base.checked_add(delta as u64)
    } else {
        base.checked_sub(delta.unsigned_abs())
    }
}

struct Volume {
    ntfs: Ntfs,
    reader: HostReader,
}

thread_local! {
    static VOLUME: RefCell<Option<Volume>> = const { RefCell::new(None) };
    static OUTPUT: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
}

#[derive(Serialize)]
struct Failure<'a> {
    error: FailureBody<'a>,
}

#[derive(Serialize)]
struct FailureBody<'a> {
    code: &'a str,
    message: String,
}

/// The stable codes the host maps to its own errors.
mod code {
    pub const MALFORMED: &str = "malformed";
    pub const IO: &str = "io";
    pub const NOT_OPEN: &str = "not_open";
    pub const ALREADY_OPEN: &str = "already_open";
    pub const NOT_DIRECTORY: &str = "not_directory";
    pub const NOT_FILE: &str = "not_file";
    pub const STALE: &str = "stale_reference";
    pub const COMPRESSED: &str = "unsupported_compressed";
    pub const ENCRYPTED: &str = "unsupported_encrypted";
    pub const REPARSE: &str = "unsupported_reparse";
    pub const NO_DATA: &str = "no_data";
    pub const LIMIT: &str = "limit";
    pub const ARGUMENT: &str = "argument";
}

type Outcome = Result<(), (&'static str, String)>;

fn set_output<T: Serialize>(value: &T) -> Outcome {
    let bytes = serde_json::to_vec(value).map_err(|e| (code::LIMIT, e.to_string()))?;
    if bytes.len() > OUTPUT_MAX {
        return Err((code::LIMIT, "result_too_large".into()));
    }
    OUTPUT.with(|out| *out.borrow_mut() = bytes);
    Ok(())
}

/// Runs one call: 0 on success (result in the output buffer), -1 with a structured error in it otherwise.
fn finish(outcome: Outcome) -> i32 {
    match outcome {
        Ok(()) => 0,
        Err((code, message)) => {
            let failure = Failure { error: FailureBody { code, message } };
            let bytes = serde_json::to_vec(&failure).unwrap_or_else(|_| b"{\"error\":{\"code\":\"malformed\",\"message\":\"\"}}".to_vec());
            OUTPUT.with(|out| *out.borrow_mut() = bytes);
            -1
        }
    }
}

/// Classifies a crate error: a failed host read is the host's problem (cancelled, out of budget, repository); the
/// rest means the volume's structures are not what NTFS says they must be.
fn ntfs_error(error: ntfs::NtfsError) -> (&'static str, String) {
    match error {
        ntfs::NtfsError::Io(_) => (code::IO, "host_read_failed".into()),
        other => (code::MALFORMED, other.to_string()),
    }
}

fn with_volume<F>(work: F) -> Outcome
where
    F: FnOnce(&Ntfs, &mut HostReader) -> Outcome,
{
    VOLUME.with(|slot| {
        let mut slot = slot.borrow_mut();
        let volume = slot.as_mut().ok_or((code::NOT_OPEN, String::new()))?;
        work(&volume.ntfs, &mut volume.reader)
    })
}

/// A buffer of `len` bytes for the host to write an argument into. Freed with `nw_free`.
#[no_mangle]
pub extern "C" fn nw_alloc(len: u32) -> *mut u8 {
    if len == 0 || len > INPUT_MAX.max(READ_MAX) {
        return std::ptr::null_mut();
    }
    let mut buffer = Vec::<u8>::with_capacity(len as usize);
    let pointer = buffer.as_mut_ptr();
    std::mem::forget(buffer);
    pointer
}

/// Frees a buffer from `nw_alloc`, with the same length.
#[no_mangle]
pub extern "C" fn nw_free(pointer: *mut u8, len: u32) {
    if pointer.is_null() || len == 0 || len > INPUT_MAX.max(READ_MAX) {
        return;
    }
    // SAFETY: `pointer` and `len` are exactly what `nw_alloc` returned and was given; the host frees each once.
    unsafe { drop(Vec::from_raw_parts(pointer, 0, len as usize)) };
}

#[no_mangle]
pub extern "C" fn nw_output_ptr() -> *const u8 {
    OUTPUT.with(|out| out.borrow().as_ptr())
}

#[no_mangle]
pub extern "C" fn nw_output_len() -> u32 {
    OUTPUT.with(|out| out.borrow().len() as u32)
}

/// Releases the output buffer once the host has copied it.
#[no_mangle]
pub extern "C" fn nw_output_clear() {
    OUTPUT.with(|out| *out.borrow_mut() = Vec::new());
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct VolumeInfo {
    cluster_size: u32,
    file_record_size: u32,
    sector_size: u16,
    serial_number: String,
    size_bytes: u64,
    version: String,
    label: Option<String>,
    label_lossy: bool,
    /// The volume's flags; bit 0 means the volume is marked dirty (a check is due). Reported, never acted on.
    flags: u16,
    root_record: u64,
    root_sequence: u16,
}

/// Opens the volume of `size` bytes: reads its boot sector, MFT location and $UpCase table, and checks the root
/// directory can be read.
#[no_mangle]
pub extern "C" fn nw_open(size: u64) -> i32 {
    finish(open(size))
}

fn open(size: u64) -> Outcome {
    VOLUME.with(|slot| {
        if slot.borrow().is_some() {
            return Err((code::ALREADY_OPEN, String::new()));
        }
        let mut reader = HostReader { position: 0, size };
        let mut ntfs = Ntfs::new(&mut reader).map_err(ntfs_error)?;
        ntfs.read_upcase_table(&mut reader).map_err(ntfs_error)?;
        let info = ntfs.volume_info(&mut reader).map_err(ntfs_error)?;
        let (label, label_lossy) = match ntfs.volume_name(&mut reader) {
            Some(Ok(name)) => {
                let (text, lossy) = utf16_text(name.name().u16_iter());
                (Some(text), lossy)
            }
            Some(Err(error)) => return Err(ntfs_error(error)),
            None => (None, false),
        };
        let root = ntfs.root_directory(&mut reader).map_err(ntfs_error)?;
        let result = VolumeInfo {
            cluster_size: ntfs.cluster_size(),
            file_record_size: ntfs.file_record_size(),
            sector_size: ntfs.sector_size(),
            serial_number: format!("{:016X}", ntfs.serial_number()),
            size_bytes: ntfs.size(),
            version: format!("{}.{}", info.major_version(), info.minor_version()),
            label,
            label_lossy,
            flags: info.flags().bits(),
            root_record: root.file_record_number(),
            root_sequence: root.sequence_number(),
        };
        drop(root);
        set_output(&result)?;
        *slot.borrow_mut() = Some(Volume { ntfs, reader });
        Ok(())
    })
}

/// Drops the volume and everything read with it.
#[no_mangle]
pub extern "C" fn nw_close() {
    VOLUME.with(|slot| *slot.borrow_mut() = None);
    nw_output_clear();
}

/// UTF-16 to UTF-8; unpaired surrogates become U+FFFD and are reported, so that the host never confuses such a
/// name with another one that really holds U+FFFD.
fn utf16_text<I: Iterator<Item = u16>>(units: I) -> (String, bool) {
    let mut lossy = false;
    let text = char::decode_utf16(units)
        .map(|unit| {
            unit.unwrap_or_else(|_| {
                lossy = true;
                char::REPLACEMENT_CHARACTER
            })
        })
        .collect();
    (text, lossy)
}

fn file<'n>(ntfs: &'n Ntfs, reader: &mut HostReader, record: u64, sequence: u16) -> Result<NtfsFile<'n>, (&'static str, String)> {
    let file = ntfs.file(reader, record).map_err(ntfs_error)?;
    if file.sequence_number() != sequence {
        return Err((code::STALE, String::new()));
    }
    Ok(file)
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
struct DataFacts {
    /// The unnamed $DATA stream's length, from the file's own record: authoritative, unlike a directory index's copy.
    size_bytes: Option<u64>,
    resident: bool,
    compressed: bool,
    encrypted: bool,
    sparse: bool,
    named_streams: u32,
}

fn data_facts(file: &NtfsFile, reader: &mut HostReader) -> Result<DataFacts, (&'static str, String)> {
    let mut facts = DataFacts::default();
    let mut attributes = file.attributes();
    let mut steps = 0u32;
    while let Some(item) = attributes.next(reader) {
        steps += 1;
        if steps > 4096 {
            return Err((code::MALFORMED, "attribute_list_too_long".into()));
        }
        let item = item.map_err(ntfs_error)?;
        let attribute = item.to_attribute().map_err(ntfs_error)?;
        let is_data = matches!(attribute.ty(), Ok(ntfs::NtfsAttributeType::Data));
        if !is_data {
            continue;
        }
        let named = attribute.name_length() > 0;
        if named {
            facts.named_streams = facts.named_streams.saturating_add(1);
            continue;
        }
        // The first unnamed $DATA attribute describes the stream; later ones of an attribute list are its extents.
        if facts.size_bytes.is_none() {
            let flags = attribute.flags();
            facts.size_bytes = Some(attribute.value_length());
            facts.resident = attribute.is_resident();
            facts.compressed = flags.contains(NtfsAttributeFlags::COMPRESSED);
            facts.encrypted = flags.contains(NtfsAttributeFlags::ENCRYPTED);
            facts.sparse = flags.contains(NtfsAttributeFlags::SPARSE);
        }
    }
    Ok(facts)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Entry {
    name: String,
    name_lossy: bool,
    record: u64,
    sequence: u16,
    directory: bool,
    /// Windows file attribute bits (read-only, hidden, system, archive, reparse, compressed, encrypted, sparse …).
    attributes: u32,
    /// From the file's $STANDARD_INFORMATION when `exact`, else from the index; 100 ns since 1601, UTC.
    created: u64,
    modified: u64,
    accessed: u64,
    /// `exact`: the $DATA facts from the file's own record. Otherwise only the index's (possibly stale) size.
    data: Option<DataFacts>,
    index_size_bytes: u64,
    hard_links: Option<u16>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Listing {
    entries: Vec<Entry>,
    /// Entries of the index that were skipped because they name a file by its DOS 8.3 name only.
    dos_names_skipped: u32,
}

/// Lists a directory. `max` bounds the entries returned; one more is an error (`limit`), so a listing is never
/// silently cut short. With `exact`, each entry's size, attributes and times come from the file's own record.
#[no_mangle]
pub extern "C" fn nw_list(record: u64, sequence: u16, max: u32, exact: u32) -> i32 {
    finish(with_volume(|ntfs, reader| list(ntfs, reader, record, sequence, max, exact != 0)))
}

fn list(ntfs: &Ntfs, reader: &mut HostReader, record: u64, sequence: u16, max: u32, exact: bool) -> Outcome {
    let directory = file(ntfs, reader, record, sequence)?;
    if !directory.is_directory() {
        return Err((code::NOT_DIRECTORY, String::new()));
    }
    let index = directory.directory_index(reader).map_err(ntfs_error)?;
    let mut entries = index.entries();
    let mut out: Vec<Entry> = Vec::new();
    let mut dos_names_skipped = 0u32;
    let budget = WALK_STEPS_BASE + WALK_STEPS_PER_ENTRY * u64::from(max);
    let mut steps = 0u64;
    while let Some(entry) = entries.next(reader) {
        steps += 1;
        if steps > budget {
            return Err((code::MALFORMED, "index_walk_too_long".into()));
        }
        let entry = entry.map_err(ntfs_error)?;
        let key = match entry.key() {
            Some(Ok(key)) => key,
            Some(Err(error)) => return Err(ntfs_error(error)),
            None => continue,
        };
        if key.namespace() == NtfsFileNamespace::Dos {
            dos_names_skipped = dos_names_skipped.saturating_add(1);
            continue;
        }
        if out.len() as u64 >= u64::from(max) {
            return Err((code::LIMIT, "directory_entry_limit".into()));
        }
        let reference = entry.file_reference();
        let (name, name_lossy) = utf16_text(key.name().u16_iter());
        let mut item = Entry {
            name,
            name_lossy,
            record: reference.file_record_number(),
            sequence: reference.sequence_number(),
            directory: key.is_directory(),
            attributes: key.file_attributes().bits(),
            created: key.creation_time().nt_timestamp(),
            modified: key.modification_time().nt_timestamp(),
            accessed: key.access_time().nt_timestamp(),
            data: None,
            index_size_bytes: key.data_size(),
            hard_links: None,
        };
        if exact {
            let target = file(ntfs, reader, item.record, item.sequence)?;
            let info = target.info().map_err(ntfs_error)?;
            item.attributes = info.file_attributes().bits();
            item.created = info.creation_time().nt_timestamp();
            item.modified = info.modification_time().nt_timestamp();
            item.accessed = info.access_time().nt_timestamp();
            item.directory = target.is_directory();
            item.hard_links = Some(target.hard_link_count());
            if !item.directory {
                item.data = Some(data_facts(&target, reader)?);
            }
        }
        out.push(item);
    }
    set_output(&Listing { entries: out, dos_names_skipped })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Stat {
    record: u64,
    sequence: u16,
    directory: bool,
    attributes: u32,
    created: u64,
    modified: u64,
    accessed: u64,
    hard_links: u16,
    data: Option<DataFacts>,
}

/// One file's authoritative facts.
#[no_mangle]
pub extern "C" fn nw_stat(record: u64, sequence: u16) -> i32 {
    finish(with_volume(|ntfs, reader| {
        let target = file(ntfs, reader, record, sequence)?;
        let info = target.info().map_err(ntfs_error)?;
        let directory = target.is_directory();
        let data = if directory { None } else { Some(data_facts(&target, reader)?) };
        set_output(&Stat {
            record,
            sequence,
            directory,
            attributes: info.file_attributes().bits(),
            created: info.creation_time().nt_timestamp(),
            modified: info.modification_time().nt_timestamp(),
            accessed: info.access_time().nt_timestamp(),
            hard_links: target.hard_link_count(),
            data,
        })
    }))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ReadResult {
    bytes: u32,
}

/// Reads `[offset, offset + len)` of a file's unnamed $DATA stream into `dst` (from `nw_alloc(len)`). The result
/// says how many bytes were read: exactly `len` unless the stream ends first.
#[no_mangle]
pub extern "C" fn nw_read(record: u64, sequence: u16, offset: u64, len: u32, dst: *mut u8) -> i32 {
    finish(with_volume(|ntfs, reader| {
        if dst.is_null() || len == 0 || len > READ_MAX {
            return Err((code::ARGUMENT, String::new()));
        }
        let target = file(ntfs, reader, record, sequence)?;
        if target.is_directory() {
            return Err((code::NOT_FILE, String::new()));
        }
        let info = target.info().map_err(ntfs_error)?;
        if info.file_attributes().contains(NtfsFileAttributeFlags::REPARSE_POINT) {
            return Err((code::REPARSE, String::new()));
        }
        let item = match target.data(reader, "") {
            Some(Ok(item)) => item,
            Some(Err(error)) => return Err(ntfs_error(error)),
            None => return Err((code::NO_DATA, String::new())),
        };
        let attribute = item.to_attribute().map_err(ntfs_error)?;
        let flags = attribute.flags();
        if flags.contains(NtfsAttributeFlags::COMPRESSED) {
            return Err((code::COMPRESSED, String::new()));
        }
        if flags.contains(NtfsAttributeFlags::ENCRYPTED) {
            return Err((code::ENCRYPTED, String::new()));
        }
        let length = attribute.value_length();
        if offset > length {
            return Err((code::ARGUMENT, "offset_beyond_end".into()));
        }
        let mut value = attribute.value(reader).map_err(ntfs_error)?;
        value.seek(reader, SeekFrom::Start(offset)).map_err(ntfs_error)?;
        // SAFETY: `dst` came from `nw_alloc(len)`: `len` writable bytes in this module's memory.
        let buffer = unsafe { std::slice::from_raw_parts_mut(dst, len as usize) };
        let wanted = (u64::from(len)).min(length - offset) as usize;
        let mut done = 0usize;
        while done < wanted {
            match value.read(reader, &mut buffer[done..wanted]) {
                Ok(0) => break,
                Ok(count) => done += count,
                Err(error) => return Err(ntfs_error(error)),
            }
        }
        if done != wanted {
            return Err((code::MALFORMED, "stream_ended_early".into()));
        }
        set_output(&ReadResult { bytes: done as u32 })
    }))
}

/// The ABI version the host checks before using the module.
#[no_mangle]
pub extern "C" fn nw_abi_version() -> u32 {
    1
}
