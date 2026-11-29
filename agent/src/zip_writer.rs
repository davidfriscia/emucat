//! Writes EmuCat's ZIP archives (decision 0065).
//!
//! The `zip` crate wrote every archive until decision 0065. It cannot write a seekable Deflate entry: its writer
//! offers no full flush (only `flush()`, a sync flush, whose restart points still need the previous 32 KiB), no way to
//! write compressed bytes it did not make, and no way to add an extra field once an entry's data is written. So the
//! agent writes its archives itself, here, and still reads them with the `zip` crate. This writer does only what an
//! EmuCat archive needs:
//!
//! - directories, Stored files and Deflate files (raw Deflate from `flate2`, the same miniz_oxide compressor and levels
//!   as before), in the order they are given;
//! - for a Deflate file given a restart interval, a `Z_FULL_FLUSH` after every interval of input but the last, with the
//!   compressed offset of each restart point recorded as it is written, and the ESI v1 record of decision 0065 in the
//!   central directory;
//! - an entry copied with its compressed bytes, CRC-32 and sizes unchanged (a clone), with the central extra records it
//!   is given;
//! - sizes and CRC-32 patched into the local header once the data is written (no data descriptor), as the `zip` crate
//!   did;
//! - exactly one ZIP64 extended-information record wherever a size or offset needs one, in the local header for an
//!   entry announced as large, and the ZIP64 end records when the directory needs them.
//!
//! The header fields are those the `zip` crate (7.3) wrote, so that a reader sees the same archive as before apart from
//! the seek index: names are UTF-8, with flag 11 set only for a name that is not ASCII; "version made by" equals the
//! version needed, 2.0 (4.5 with ZIP64), host 0; the external attributes hold the modes 0o100644 for files and 0o40755
//! for directories. Memory is bounded by the buffers and one central record per
//! entry (its name, and its seek index of at most 64 KiB), whatever the sizes.

use std::io::{self, Seek, SeekFrom, Write};

use flate2::{Compress, Compression, Crc, FlushCompress, Status};

use crate::seek_index;

const SIG_LOCAL: u32 = 0x0403_4b50;
const SIG_CENTRAL: u32 = 0x0201_4b50;
const SIG_EOCD: u32 = 0x0605_4b50;
const SIG_EOCD64: u32 = 0x0606_4b50;
const SIG_LOCATOR64: u32 = 0x0706_4b50;
const ZIP64_EXTRA_ID: u16 = 0x0001;
const FLAG_UTF8: u16 = 0x0800;
const VERSION_DEFAULT: u16 = 20;
const VERSION_ZIP64: u16 = 45;
const MAX_U32: u64 = 0xFFFF_FFFF;
const MAX_U16: u64 = 0xFFFF;
const FILE_ATTRIBUTES: u32 = 0o100_644 << 16;
const DIRECTORY_ATTRIBUTES: u32 = (0o40_755 << 16) | 0x10;
const OUTPUT_CHUNK: usize = 256 * 1024;

/// The general purpose flags of a name, as the `zip` crate wrote them: the UTF-8 flag only for a name that is not ASCII.
fn name_flags(name: &str) -> u16 {
    if name.is_ascii() { 0 } else { FLAG_UTF8 }
}
/// The largest a central record's extra field can be.
const MAX_EXTRA_BYTES: usize = 65_535;

pub const METHOD_STORED: u16 = 0;
pub const METHOD_DEFLATED: u16 = 8;

/// An MS-DOS time and date, as an entry records them.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DosTime {
    pub time: u16,
    pub date: u16,
}

impl DosTime {
    pub fn from_zip(value: zip::DateTime) -> Self {
        Self {
            time: value.timepart(),
            date: value.datepart(),
        }
    }

    /// Now, in UTC, as the `zip` crate stamps an entry it is given no time for.
    pub fn now() -> Self {
        Self::from_zip(zip::DateTime::default_for_write())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EntryCompression {
    Stored,
    /// Raw Deflate at `level`; with `restart_interval_log2`, seekable (decision 0065).
    Deflated {
        level: u32,
        restart_interval_log2: Option<u8>,
    },
}

#[derive(Debug, Clone)]
pub struct FileOptions {
    pub modified: DosTime,
    pub compression: EntryCompression,
    /// Whether the local header carries ZIP64 sizes: for a file whose size may reach 4 GiB once compressed.
    pub large: bool,
}

/// What was written for a file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WrittenFile {
    pub crc32: u32,
    pub compressed_size: u64,
    pub uncompressed_size: u64,
    /// Restart points written, and whether a seek index for them is in the central directory.
    pub restart_points: usize,
    pub seek_index_bytes: Option<usize>,
}

/// A copied entry: everything its central record says that a copy keeps.
#[derive(Debug, Clone)]
pub struct RawEntry {
    pub method: u16,
    pub crc32: u32,
    pub compressed_size: u64,
    pub uncompressed_size: u64,
    pub modified: DosTime,
    /// Central extra records to keep, without any ZIP64 record (this writer makes its own).
    pub central_extra: Vec<u8>,
}

struct CentralRecord {
    name: String,
    method: u16,
    modified: DosTime,
    crc32: u32,
    compressed_size: u64,
    uncompressed_size: u64,
    offset: u64,
    /// The local header announced ZIP64 sizes.
    large: bool,
    directory: bool,
    extra: Vec<u8>,
}

struct Deflating {
    compress: Compress,
    interval: Option<u64>,
    points: Vec<u64>,
    interval_log2: Option<u8>,
}

struct OpenFile {
    record: CentralRecord,
    crc: Crc,
    deflating: Option<Deflating>,
    data_start: u64,
}

/// A ZIP being written to `out`, which is written from its start and must be seekable (headers are patched).
pub struct ArchiveWriter<W: Write + Seek> {
    out: W,
    position: u64,
    records: Vec<CentralRecord>,
    open: Option<OpenFile>,
    buffer: Vec<u8>,
}

fn invalid(message: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidInput, message.to_owned())
}

fn local_header(name: &str, method: u16, modified: DosTime, large: bool) -> Vec<u8> {
    let mut header = Vec::with_capacity(30 + name.len() + 20);
    header.extend_from_slice(&SIG_LOCAL.to_le_bytes());
    header.extend_from_slice(
        &(if large {
            VERSION_ZIP64
        } else {
            VERSION_DEFAULT
        })
        .to_le_bytes(),
    );
    header.extend_from_slice(&name_flags(name).to_le_bytes());
    header.extend_from_slice(&method.to_le_bytes());
    header.extend_from_slice(&modified.time.to_le_bytes());
    header.extend_from_slice(&modified.date.to_le_bytes());
    // CRC-32 and sizes, patched once known. A large entry keeps 0xFFFFFFFF here and its sizes in the ZIP64 record.
    header.extend_from_slice(&0u32.to_le_bytes());
    let size = if large { u32::MAX } else { 0 };
    header.extend_from_slice(&size.to_le_bytes());
    header.extend_from_slice(&size.to_le_bytes());
    header.extend_from_slice(&(name.len() as u16).to_le_bytes());
    header.extend_from_slice(&(if large { 20u16 } else { 0 }).to_le_bytes());
    header.extend_from_slice(name.as_bytes());
    if large {
        header.extend_from_slice(&ZIP64_EXTRA_ID.to_le_bytes());
        header.extend_from_slice(&16u16.to_le_bytes());
        header.extend_from_slice(&[0u8; 16]);
    }
    header
}

impl<W: Write + Seek> ArchiveWriter<W> {
    pub fn new(out: W) -> Self {
        Self {
            out,
            position: 0,
            records: Vec::new(),
            open: None,
            buffer: vec![0u8; OUTPUT_CHUNK],
        }
    }

    fn emit(&mut self, bytes: &[u8]) -> io::Result<()> {
        self.out.write_all(bytes)?;
        self.position += bytes.len() as u64;
        Ok(())
    }

    fn check_name(&self, name: &str) -> io::Result<()> {
        if self.open.is_some() {
            return Err(invalid("A file is still being written"));
        }
        if name.is_empty() || name.len() > usize::from(u16::MAX) {
            return Err(invalid("An entry name is empty or too long"));
        }
        Ok(())
    }

    /// A directory entry; `name` ends with `/`.
    pub fn add_directory(&mut self, name: &str, modified: DosTime) -> io::Result<()> {
        self.check_name(name)?;
        let offset = self.position;
        let header = local_header(name, METHOD_STORED, modified, false);
        self.emit(&header)?;
        self.records.push(CentralRecord {
            name: name.to_owned(),
            method: METHOD_STORED,
            modified,
            crc32: 0,
            compressed_size: 0,
            uncompressed_size: 0,
            offset,
            large: false,
            directory: true,
            extra: Vec::new(),
        });
        Ok(())
    }

    /// Starts a file; its data follows with [`Self::write_data`], and [`Self::finish_file`] ends it.
    pub fn start_file(&mut self, name: &str, options: &FileOptions) -> io::Result<()> {
        self.check_name(name)?;
        let (method, deflating) = match options.compression {
            EntryCompression::Stored => (METHOD_STORED, None),
            EntryCompression::Deflated {
                level,
                restart_interval_log2,
            } => {
                if restart_interval_log2.is_some_and(|log2| {
                    !(seek_index::MIN_INTERVAL_LOG2..=seek_index::MAX_INTERVAL_LOG2).contains(&log2)
                }) {
                    return Err(invalid("A restart interval out of range"));
                }
                (
                    METHOD_DEFLATED,
                    Some(Deflating {
                        compress: Compress::new(Compression::new(level), false),
                        interval: restart_interval_log2.map(|log2| 1u64 << log2),
                        points: Vec::new(),
                        interval_log2: restart_interval_log2,
                    }),
                )
            }
        };
        let offset = self.position;
        let header = local_header(name, method, options.modified, options.large);
        self.emit(&header)?;
        self.open = Some(OpenFile {
            record: CentralRecord {
                name: name.to_owned(),
                method,
                modified: options.modified,
                crc32: 0,
                compressed_size: 0,
                uncompressed_size: 0,
                offset,
                large: options.large,
                directory: false,
                extra: Vec::new(),
            },
            crc: Crc::new(),
            deflating,
            data_start: self.position,
        });
        Ok(())
    }

    /// Runs the compressor over `input` with `flush` until it has taken all of it and has nothing more to give.
    fn deflate(&mut self, mut input: &[u8], flush: FlushCompress) -> io::Result<Status> {
        loop {
            let open = self.open.as_mut().expect("a file is open");
            let deflating = open.deflating.as_mut().expect("a Deflate file");
            let before_in = deflating.compress.total_in();
            let before_out = deflating.compress.total_out();
            let status = deflating
                .compress
                .compress(input, &mut self.buffer, flush)
                .map_err(|error| io::Error::other(format!("Deflate failed: {error}")))?;
            let consumed = (deflating.compress.total_in() - before_in) as usize;
            let produced = (deflating.compress.total_out() - before_out) as usize;
            input = &input[consumed..];
            if produced > 0 {
                self.out.write_all(&self.buffer[..produced])?;
                self.position += produced as u64;
            }
            let done = match flush {
                FlushCompress::Finish => status == Status::StreamEnd,
                // Not done while input remains, or the output buffer was filled (more may be pending).
                _ => input.is_empty() && produced < self.buffer.len(),
            };
            if done {
                return Ok(status);
            }
            if consumed == 0 && produced == 0 && status == Status::BufError {
                return Err(io::Error::other("Deflate made no progress"));
            }
        }
    }

    /// Adds data to the open file.
    pub fn write_data(&mut self, mut data: &[u8]) -> io::Result<()> {
        let open = self
            .open
            .as_mut()
            .ok_or_else(|| invalid("No file is open"))?;
        open.crc.update(data);
        open.record.uncompressed_size += data.len() as u64;
        if open.deflating.is_none() {
            return self.emit(data);
        }
        while !data.is_empty() {
            let deflating = self
                .open
                .as_mut()
                .and_then(|open| open.deflating.as_mut())
                .expect("a Deflate file");
            let total_in = deflating.compress.total_in();
            let take = match deflating.interval {
                Some(interval) => {
                    // A restart point is written only when more input follows it, so that the stream never ends with
                    // an empty segment: the flush for a boundary is made when the first byte after it arrives.
                    if total_in > 0 && total_in % interval == 0 {
                        let expected = total_in / interval;
                        if deflating.points.len() as u64 != expected {
                            self.deflate(&[], FlushCompress::Full)?;
                            let deflating = self
                                .open
                                .as_mut()
                                .and_then(|open| open.deflating.as_mut())
                                .expect("a Deflate file");
                            let point = deflating.compress.total_out();
                            deflating.points.push(point);
                        }
                    }
                    let to_boundary = interval - total_in % interval;
                    usize::try_from(to_boundary)
                        .unwrap_or(usize::MAX)
                        .min(data.len())
                }
                None => data.len(),
            };
            self.deflate(&data[..take], FlushCompress::None)?;
            data = &data[take..];
        }
        Ok(())
    }

    /// Ends the open file: finishes its stream, patches its local header, and keeps its central record.
    pub fn finish_file(&mut self) -> io::Result<WrittenFile> {
        if self.open.is_none() {
            return Err(invalid("No file is open"));
        }
        if self
            .open
            .as_ref()
            .is_some_and(|open| open.deflating.is_some())
        {
            self.deflate(&[], FlushCompress::Finish)?;
        }
        let mut open = self.open.take().expect("a file is open");
        let compressed_size = self.position - open.data_start;
        let crc32 = open.crc.sum();
        let record = &mut open.record;
        record.crc32 = crc32;
        record.compressed_size = compressed_size;
        if !record.large && (compressed_size >= MAX_U32 || record.uncompressed_size >= MAX_U32) {
            return Err(invalid(
                "A file reached 4 GiB without having been announced as large",
            ));
        }
        let mut restart_points = 0;
        let mut seek_index_bytes = None;
        if let Some(deflating) = open.deflating.as_ref()
            && let Some(log2) = deflating.interval_log2
        {
            restart_points = deflating.points.len();
            let payload = seek_index::encode(log2, compressed_size, crc32, &deflating.points);
            // Checked as a reader checks it: an index this writer would not accept is not written.
            let accepted =
                seek_index::validate(&payload, compressed_size, record.uncompressed_size, crc32)
                    .is_ok();
            match seek_index::extra_record(&payload) {
                Some(extra) if accepted => {
                    seek_index_bytes = Some(payload.len());
                    record.extra = extra;
                }
                _ => tracing::warn!(
                    entry = %record.name,
                    restart_points,
                    payload_bytes = payload.len(),
                    "A seek index was not written: the entry stays an ordinary Deflate entry"
                ),
            }
        }
        // The local header, now that the sizes are known.
        let end = self.position;
        self.out.seek(SeekFrom::Start(record.offset + 14))?;
        self.out.write_all(&crc32.to_le_bytes())?;
        if record.large {
            self.out.seek(SeekFrom::Start(
                record.offset + 30 + record.name.len() as u64 + 4,
            ))?;
            self.out
                .write_all(&record.uncompressed_size.to_le_bytes())?;
            self.out.write_all(&compressed_size.to_le_bytes())?;
        } else {
            self.out
                .write_all(&(compressed_size as u32).to_le_bytes())?;
            self.out
                .write_all(&(record.uncompressed_size as u32).to_le_bytes())?;
        }
        self.out.seek(SeekFrom::Start(end))?;
        let written = WrittenFile {
            crc32,
            compressed_size,
            uncompressed_size: record.uncompressed_size,
            restart_points,
            seek_index_bytes,
        };
        self.records.push(open.record);
        Ok(written)
    }

    /// Copies an entry whose compressed bytes `data` yields, exactly `entry.compressed_size` of them.
    pub fn copy_raw(
        &mut self,
        name: &str,
        entry: &RawEntry,
        data: &mut dyn io::Read,
        mut on_bytes: impl FnMut(u64) -> io::Result<()>,
    ) -> io::Result<()> {
        self.check_name(name)?;
        if entry.method != METHOD_STORED && entry.method != METHOD_DEFLATED {
            return Err(invalid("An entry with another compression method"));
        }
        if entry.central_extra.len() > MAX_EXTRA_BYTES - 28 {
            return Err(invalid("An entry's extra field is too large"));
        }
        let large = entry.compressed_size >= MAX_U32 || entry.uncompressed_size >= MAX_U32;
        let offset = self.position;
        let mut header = local_header(name, entry.method, entry.modified, large);
        header[14..18].copy_from_slice(&entry.crc32.to_le_bytes());
        if large {
            let at = 30 + name.len() + 4;
            header[at..at + 8].copy_from_slice(&entry.uncompressed_size.to_le_bytes());
            header[at + 8..at + 16].copy_from_slice(&entry.compressed_size.to_le_bytes());
        } else {
            header[18..22].copy_from_slice(&(entry.compressed_size as u32).to_le_bytes());
            header[22..26].copy_from_slice(&(entry.uncompressed_size as u32).to_le_bytes());
        }
        self.emit(&header)?;
        let mut remaining = entry.compressed_size;
        while remaining > 0 {
            let want = usize::try_from(remaining)
                .unwrap_or(usize::MAX)
                .min(self.buffer.len());
            let count = data.read(&mut self.buffer[..want])?;
            if count == 0 {
                return Err(io::Error::new(
                    io::ErrorKind::UnexpectedEof,
                    "The entry ended early",
                ));
            }
            self.out.write_all(&self.buffer[..count])?;
            self.position += count as u64;
            remaining -= count as u64;
            on_bytes(count as u64)?;
        }
        self.records.push(CentralRecord {
            name: name.to_owned(),
            method: entry.method,
            modified: entry.modified,
            crc32: entry.crc32,
            compressed_size: entry.compressed_size,
            uncompressed_size: entry.uncompressed_size,
            offset,
            large,
            directory: false,
            extra: entry.central_extra.clone(),
        });
        Ok(())
    }

    /// Writes the central directory and the end records, and returns the output.
    pub fn finish(mut self) -> io::Result<W> {
        if self.open.is_some() {
            return Err(invalid("A file is still being written"));
        }
        let directory_offset = self.position;
        let records = std::mem::take(&mut self.records);
        for record in &records {
            let big_sizes = record.large
                || record.compressed_size >= MAX_U32
                || record.uncompressed_size >= MAX_U32;
            let big_offset = record.offset >= MAX_U32;
            let mut zip64 = Vec::new();
            if big_sizes {
                zip64.extend_from_slice(&record.uncompressed_size.to_le_bytes());
                zip64.extend_from_slice(&record.compressed_size.to_le_bytes());
            }
            if big_offset {
                zip64.extend_from_slice(&record.offset.to_le_bytes());
            }
            let mut extra = Vec::with_capacity(4 + zip64.len() + record.extra.len());
            if !zip64.is_empty() {
                extra.extend_from_slice(&ZIP64_EXTRA_ID.to_le_bytes());
                extra.extend_from_slice(&(zip64.len() as u16).to_le_bytes());
                extra.extend_from_slice(&zip64);
            }
            extra.extend_from_slice(&record.extra);
            if extra.len() > MAX_EXTRA_BYTES {
                return Err(invalid("A central record's extra field is too large"));
            }
            let mut header = Vec::with_capacity(46 + record.name.len() + extra.len());
            header.extend_from_slice(&SIG_CENTRAL.to_le_bytes());
            let needed = if zip64.is_empty() {
                VERSION_DEFAULT
            } else {
                VERSION_ZIP64
            };
            // "Made by" as the `zip` crate wrote it: the version needed, host 0 (the Unix mode is in the attributes).
            header.extend_from_slice(&needed.to_le_bytes());
            header.extend_from_slice(&needed.to_le_bytes());
            header.extend_from_slice(&name_flags(&record.name).to_le_bytes());
            header.extend_from_slice(&record.method.to_le_bytes());
            header.extend_from_slice(&record.modified.time.to_le_bytes());
            header.extend_from_slice(&record.modified.date.to_le_bytes());
            header.extend_from_slice(&record.crc32.to_le_bytes());
            let (compressed, uncompressed) = if big_sizes {
                (u32::MAX, u32::MAX)
            } else {
                (
                    record.compressed_size as u32,
                    record.uncompressed_size as u32,
                )
            };
            header.extend_from_slice(&compressed.to_le_bytes());
            header.extend_from_slice(&uncompressed.to_le_bytes());
            header.extend_from_slice(&(record.name.len() as u16).to_le_bytes());
            header.extend_from_slice(&(extra.len() as u16).to_le_bytes());
            header.extend_from_slice(&0u16.to_le_bytes()); // comment
            header.extend_from_slice(&0u16.to_le_bytes()); // disk
            header.extend_from_slice(&0u16.to_le_bytes()); // internal attributes
            let attributes = if record.directory {
                DIRECTORY_ATTRIBUTES
            } else {
                FILE_ATTRIBUTES
            };
            header.extend_from_slice(&attributes.to_le_bytes());
            let offset = if big_offset {
                u32::MAX
            } else {
                record.offset as u32
            };
            header.extend_from_slice(&offset.to_le_bytes());
            header.extend_from_slice(record.name.as_bytes());
            header.extend_from_slice(&extra);
            self.emit(&header)?;
        }
        let directory_size = self.position - directory_offset;
        let count = records.len() as u64;
        let needs_zip64 =
            count >= MAX_U16 || directory_offset >= MAX_U32 || directory_size >= MAX_U32;
        if needs_zip64 {
            let record_offset = self.position;
            let mut end = Vec::with_capacity(56 + 20);
            end.extend_from_slice(&SIG_EOCD64.to_le_bytes());
            end.extend_from_slice(&44u64.to_le_bytes());
            end.extend_from_slice(&VERSION_ZIP64.to_le_bytes());
            end.extend_from_slice(&VERSION_ZIP64.to_le_bytes());
            end.extend_from_slice(&0u32.to_le_bytes());
            end.extend_from_slice(&0u32.to_le_bytes());
            end.extend_from_slice(&count.to_le_bytes());
            end.extend_from_slice(&count.to_le_bytes());
            end.extend_from_slice(&directory_size.to_le_bytes());
            end.extend_from_slice(&directory_offset.to_le_bytes());
            end.extend_from_slice(&SIG_LOCATOR64.to_le_bytes());
            end.extend_from_slice(&0u32.to_le_bytes());
            end.extend_from_slice(&record_offset.to_le_bytes());
            end.extend_from_slice(&1u32.to_le_bytes());
            self.emit(&end)?;
        }
        let mut end = Vec::with_capacity(22);
        end.extend_from_slice(&SIG_EOCD.to_le_bytes());
        end.extend_from_slice(&0u16.to_le_bytes());
        end.extend_from_slice(&0u16.to_le_bytes());
        let short_count = count.min(MAX_U16) as u16;
        end.extend_from_slice(&short_count.to_le_bytes());
        end.extend_from_slice(&short_count.to_le_bytes());
        end.extend_from_slice(&(directory_size.min(MAX_U32) as u32).to_le_bytes());
        end.extend_from_slice(&(directory_offset.min(MAX_U32) as u32).to_le_bytes());
        end.extend_from_slice(&0u16.to_le_bytes());
        self.emit(&end)?;
        self.out.flush()?;
        Ok(self.out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Cursor, Read};

    fn options(compression: EntryCompression) -> FileOptions {
        FileOptions {
            modified: DosTime {
                time: 0x6000,
                date: 0x5b21,
            },
            compression,
            large: false,
        }
    }

    fn seekable() -> EntryCompression {
        EntryCompression::Deflated {
            level: 6,
            restart_interval_log2: Some(16),
        }
    }

    fn data(size: usize) -> Vec<u8> {
        (0..size)
            .map(|i| {
                if (i / 4096) % 3 == 0 {
                    0
                } else {
                    (i * 31 % 251) as u8
                }
            })
            .collect()
    }

    fn read_back(bytes: Vec<u8>, name: &str) -> Vec<u8> {
        let mut archive = zip::ZipArchive::new(Cursor::new(bytes)).unwrap();
        let mut entry = archive.by_name(name).unwrap();
        let mut out = Vec::new();
        entry.read_to_end(&mut out).unwrap();
        out
    }

    fn write_one(
        content: &[u8],
        compression: EntryCompression,
        chunk: usize,
    ) -> (Vec<u8>, WrittenFile) {
        let mut writer = ArchiveWriter::new(Cursor::new(Vec::new()));
        writer
            .start_file("disk.img", &options(compression))
            .unwrap();
        for piece in content.chunks(chunk.max(1)) {
            writer.write_data(piece).unwrap();
        }
        let written = writer.finish_file().unwrap();
        (writer.finish().unwrap().into_inner(), written)
    }

    #[test]
    fn restart_points_sit_at_every_interval_but_the_end() {
        let interval = 1usize << 16;
        for size in [
            0,
            1,
            interval - 1,
            interval,
            interval + 1,
            3 * interval,
            3 * interval + 7,
        ] {
            for chunk in [1000, interval, 3 * interval + 11] {
                let content = data(size);
                let (bytes, written) = write_one(&content, seekable(), chunk);
                let expected = seek_index::restart_count(size as u64, 16) as usize;
                assert_eq!(
                    written.restart_points, expected,
                    "size {size} chunk {chunk}"
                );
                assert!(written.seek_index_bytes.is_some());
                assert_eq!(read_back(bytes, "disk.img"), content, "size {size}");
            }
        }
    }

    #[test]
    fn without_an_interval_the_stream_is_what_flate2_writes() {
        let content = data(300_000);
        let (bytes, written) = write_one(
            &content,
            EntryCompression::Deflated {
                level: 6,
                restart_interval_log2: None,
            },
            1 << 20,
        );
        assert_eq!(written.restart_points, 0);
        assert_eq!(written.seek_index_bytes, None);
        let mut encoder =
            flate2::write::DeflateEncoder::new(Vec::new(), flate2::Compression::new(6));
        encoder.write_all(&content).unwrap();
        let reference = encoder.finish().unwrap();
        assert_eq!(written.compressed_size, reference.len() as u64);
        let mut archive = zip::ZipArchive::new(Cursor::new(bytes)).unwrap();
        let index = archive.index_for_name("disk.img").unwrap();
        let mut raw = Vec::new();
        archive
            .by_index_raw(index)
            .unwrap()
            .read_to_end(&mut raw)
            .unwrap();
        assert_eq!(raw, reference);
    }

    #[test]
    fn each_segment_decodes_without_a_dictionary() {
        let content = data(5 * (1 << 16) + 123);
        let (bytes, written) = write_one(&content, seekable(), 7777);
        let mut archive = zip::ZipArchive::new(Cursor::new(bytes.clone())).unwrap();
        let mut raw = Vec::new();
        let index = archive.index_for_name("disk.img").unwrap();
        archive
            .by_index_raw(index)
            .unwrap()
            .read_to_end(&mut raw)
            .unwrap();
        let payload = seek_index_of(&bytes);
        let index = seek_index::validate(
            &payload,
            written.compressed_size,
            written.uncompressed_size,
            written.crc32,
        )
        .unwrap();
        let mut starts = vec![0u64];
        starts.extend(&index.points);
        for (k, &start) in starts.iter().enumerate() {
            let end = starts.get(k + 1).copied().unwrap_or(raw.len() as u64);
            let mut segment = raw[start as usize..end as usize].to_vec();
            let last = k + 1 == starts.len();
            if !last {
                // A non-final segment ends on a byte boundary after non-final blocks: an empty final block completes it.
                assert_eq!(&segment[segment.len() - 4..], &[0, 0, 0xff, 0xff]);
                segment.extend_from_slice(&[3, 0]);
            }
            let mut decoded = Vec::new();
            flate2::read::DeflateDecoder::new(&segment[..])
                .read_to_end(&mut decoded)
                .unwrap();
            let from = k << 16;
            let to = ((k + 1) << 16).min(content.len());
            assert_eq!(decoded, content[from..to], "segment {k}");
        }
    }

    /// The ESI payload of the first entry of a small archive, read with the agent's own directory reader.
    fn seek_index_of(bytes: &[u8]) -> Vec<u8> {
        let path = std::env::temp_dir().join(format!("esi-{}.zip", uuid::Uuid::new_v4()));
        std::fs::write(&path, bytes).unwrap();
        let mut file = std::fs::File::open(&path).unwrap();
        let entries = crate::zip_directory::read_central_directory(
            &mut file,
            crate::zip_directory::DirectoryLimits {
                max_entries: 10,
                max_directory_bytes: 1 << 20,
            },
        )
        .unwrap();
        drop(file);
        std::fs::remove_file(&path).unwrap();
        seek_index::find_in_extra(&entries[0].central_extra)
            .unwrap()
            .unwrap()
            .to_vec()
    }

    #[test]
    fn stored_and_directories_and_copies_read_back() {
        let content = data(100_000);
        let mut writer = ArchiveWriter::new(Cursor::new(Vec::new()));
        writer.add_directory("nvr/", DosTime::now()).unwrap();
        writer
            .start_file("a.vdi", &options(EntryCompression::Stored))
            .unwrap();
        writer.write_data(&content).unwrap();
        let stored = writer.finish_file().unwrap();
        assert_eq!(stored.compressed_size, content.len() as u64);
        let bytes = writer.finish().unwrap().into_inner();
        // A copy of a.vdi under another name, with an unknown central extra kept.
        let mut archive = zip::ZipArchive::new(Cursor::new(bytes.clone())).unwrap();
        let index = archive.index_for_name("a.vdi").unwrap();
        let mut raw = archive.by_index_raw(index).unwrap();
        let mut writer = ArchiveWriter::new(Cursor::new(Vec::new()));
        writer
            .copy_raw(
                "b.vdi",
                &RawEntry {
                    method: METHOD_STORED,
                    crc32: stored.crc32,
                    compressed_size: stored.compressed_size,
                    uncompressed_size: stored.uncompressed_size,
                    modified: DosTime::now(),
                    central_extra: vec![0x99, 0x99, 1, 0, 7],
                },
                &mut raw,
                |_| Ok(()),
            )
            .unwrap();
        drop(raw);
        let copied = writer.finish().unwrap().into_inner();
        assert_eq!(read_back(bytes, "a.vdi"), content);
        assert_eq!(read_back(copied, "b.vdi"), content);
    }

    /// Every record starting with `signature`: (version made by or needed, flags), and for central headers the
    /// external attributes.
    fn headers(bytes: &[u8], signature: [u8; 4]) -> Vec<(u16, u16, u16, u32)> {
        let u16_at = |at: usize| u16::from_le_bytes([bytes[at], bytes[at + 1]]);
        (0..bytes.len().saturating_sub(46))
            .filter(|&at| bytes[at..at + 4] == signature)
            .map(|at| {
                if signature == [0x50, 0x4b, 3, 4] {
                    (0, u16_at(at + 4), u16_at(at + 6), 0)
                } else {
                    let attributes =
                        u32::from_le_bytes(bytes[at + 38..at + 42].try_into().unwrap());
                    (u16_at(at + 4), u16_at(at + 6), u16_at(at + 8), attributes)
                }
            })
            .collect()
    }

    #[test]
    fn header_fields_are_those_the_zip_crate_wrote() {
        let mut writer = ArchiveWriter::new(Cursor::new(Vec::new()));
        writer.add_directory("nvr/", DosTime::now()).unwrap();
        for name in ["disk.img", "caffè.txt"] {
            writer.start_file(name, &options(seekable())).unwrap();
            writer.write_data(&data(1000)).unwrap();
            writer.finish_file().unwrap();
        }
        let bytes = writer.finish().unwrap().into_inner();
        // Made by = needed = 2.0, host 0; the UTF-8 flag for the name that is not ASCII only.
        assert_eq!(
            headers(&bytes, [0x50, 0x4b, 1, 2]),
            vec![
                (20, 20, 0, 0o40755 << 16 | 0x10),
                (20, 20, 0, 0o100644 << 16),
                (20, 20, FLAG_UTF8, 0o100644 << 16),
            ]
        );
        assert_eq!(
            headers(&bytes, [0x50, 0x4b, 3, 4]),
            vec![(0, 20, 0), (0, 20, 0), (0, 20, FLAG_UTF8)]
                .into_iter()
                .map(|(a, b, c)| (a, b, c, 0))
                .collect::<Vec<_>>()
        );
        assert_eq!(read_back(bytes, "caffè.txt"), data(1000));
    }

    #[test]
    fn refuses_misuse() {
        let mut writer = ArchiveWriter::new(Cursor::new(Vec::new()));
        assert!(writer.write_data(b"x").is_err());
        assert!(writer.finish_file().is_err());
        writer
            .start_file("a", &options(EntryCompression::Stored))
            .unwrap();
        assert!(writer.add_directory("b/", DosTime::now()).is_err());
        assert!(
            writer
                .start_file(
                    "c",
                    &options(EntryCompression::Deflated {
                        level: 6,
                        restart_interval_log2: Some(40)
                    })
                )
                .is_err()
        );
    }
}
