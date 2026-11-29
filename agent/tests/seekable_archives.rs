//! Seekable Deflate packaging (decision 0065) against real files: what a build writes for large and small entries,
//! that every segment decodes alone into exactly its part of the file, and that a clone keeps a valid seek index
//! byte for byte and drops one that does not describe its entry.

use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

use emucat_agent::emulators::{EmulatorType, VmName};
use emucat_agent::extraction::ExtractionLimits;
use emucat_agent::packaging::{BuildRequest, BuiltArchive, build_archive};
use emucat_agent::repository::CancelFlag;
use emucat_agent::seek_index::{self, ESI_EXTRA_ID};
use emucat_agent::vm_clone::rewrite_zip;
use emucat_agent::zip_directory::{DirectoryLimits, RawEntry, read_central_directory};
use flate2::read::DeflateDecoder;
use tempfile::TempDir;
use uuid::Uuid;

const MIB: usize = 1024 * 1024;

/// Data that compresses, unevenly, and repeats nothing across 4 MiB: a disk image more than a pattern.
fn disk_bytes(len: usize, seed: u64) -> Vec<u8> {
    let mut state = seed | 1;
    let mut out = Vec::with_capacity(len);
    while out.len() < len {
        state ^= state << 13;
        state ^= state >> 7;
        state ^= state << 17;
        let run = (state % 64) as usize + 1;
        let byte = if state % 3 == 0 {
            0
        } else {
            (state >> 24) as u8
        };
        for _ in 0..run.min(len - out.len()) {
            out.push(byte);
        }
        if state % 5 == 0 {
            out.extend_from_slice(&state.to_le_bytes()[..8.min(len - out.len())]);
        }
    }
    out
}

struct Built {
    _base: TempDir,
    _staging: TempDir,
    archive: BuiltArchive,
}

fn build(name: &str, files: &[(&str, &[u8])]) -> Built {
    let base = TempDir::new().unwrap();
    let staging = TempDir::new().unwrap();
    let root = base.path().join(name);
    for (path, contents) in files {
        let path = root.join(path);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, contents).unwrap();
    }
    let vm_name = VmName::new(name).unwrap();
    let archive = build_archive(
        &BuildRequest {
            emulator: EmulatorType::Box86,
            vm_name: &vm_name,
            root: &root,
            staging_dir: staging.path(),
            operation_id: Uuid::new_v4(),
        },
        &mut |_| {},
        &CancelFlag::new(),
    )
    .unwrap();
    Built {
        _base: base,
        _staging: staging,
        archive,
    }
}

fn central(path: &Path) -> Vec<RawEntry> {
    read_central_directory(
        &mut File::open(path).unwrap(),
        DirectoryLimits {
            max_entries: 1000,
            max_directory_bytes: 1 << 20,
        },
    )
    .unwrap()
}

fn entry<'a>(entries: &'a [RawEntry], name: &str) -> &'a RawEntry {
    entries.iter().find(|entry| entry.name == name).unwrap()
}

/// How many records with `id` an extra field holds.
fn records(extra: &[u8], id: u16) -> usize {
    let mut at = 0;
    let mut found = 0;
    while at + 4 <= extra.len() {
        let record = u16::from_le_bytes([extra[at], extra[at + 1]]);
        let length = u16::from_le_bytes([extra[at + 2], extra[at + 3]]) as usize;
        if record == id {
            found += 1;
        }
        at += 4 + length;
    }
    assert_eq!(
        at,
        extra.len(),
        "the extra field is a whole number of records"
    );
    found
}

/// The compressed bytes and CRC-32 of an entry, read with an independent reader.
fn raw_entry(path: &Path, name: &str) -> (Vec<u8>, u32) {
    let mut archive = zip::ZipArchive::new(File::open(path).unwrap()).unwrap();
    let index = archive.index_for_name(name).unwrap();
    let mut entry = archive.by_index_raw(index).unwrap();
    let crc = entry.crc32();
    let mut bytes = Vec::new();
    entry.read_to_end(&mut bytes).unwrap();
    (bytes, crc)
}

fn inflate_alone(segment: &[u8], final_segment: bool) -> Vec<u8> {
    let mut input = segment.to_vec();
    if !final_segment {
        // An empty final stored block: what makes a non-final segment a complete stream of its own.
        input.extend_from_slice(&[0x03, 0x00]);
    }
    let mut out = Vec::new();
    DeflateDecoder::new(&input[..])
        .read_to_end(&mut out)
        .unwrap();
    out
}

#[test]
fn a_large_deflated_file_is_seekable_and_every_segment_decodes_alone() {
    // 13 MiB and a little: three restart points, and a short last segment.
    let disk = disk_bytes(13 * MIB + 12_345, 0x5eed);
    let small = disk_bytes(64 * 1024, 7);
    let exact = disk_bytes(8 * MIB, 11);
    let built = build(
        "Seekable",
        &[
            ("disk.img", &disk),
            ("86box.cfg", b"machine = x\n"),
            ("nvr/small.nvr", &small),
            ("HDDIMAGE", &exact),
            ("stored.qcow2", &disk[..5 * MIB]),
        ],
    );
    let path = &built.archive.path;
    let entries = central(path);

    for (name, contents, points) in [("disk.img", &disk, 3usize), ("HDDIMAGE", &exact, 1)] {
        let raw = entry(&entries, name);
        assert_eq!(raw.method, 8, "{name} stays Deflated");
        assert_eq!(
            records(&raw.central_extra, ESI_EXTRA_ID),
            1,
            "{name} has one index"
        );
        let payload = seek_index::find_in_extra(&raw.central_extra)
            .unwrap()
            .unwrap();
        let (compressed, crc) = raw_entry(path, name);
        let index =
            seek_index::validate(payload, compressed.len() as u64, contents.len() as u64, crc)
                .unwrap();
        assert_eq!(index.interval_log2, 22, "{name}: every 4 MiB");
        assert_eq!(index.points.len(), points, "{name}: restart points");
        let interval = 1usize << index.interval_log2;
        let mut starts = vec![0u64];
        starts.extend(&index.points);
        for (k, &start) in starts.iter().enumerate() {
            let last = k + 1 == starts.len();
            let end = if last {
                compressed.len()
            } else {
                starts[k + 1] as usize
            };
            let decoded = inflate_alone(&compressed[start as usize..end], last);
            let from = k * interval;
            let to = (from + interval).min(contents.len());
            assert_eq!(decoded.len(), to - from, "{name}: segment {k} length");
            assert!(decoded == contents[from..to], "{name}: segment {k} bytes");
        }
        // A sequential reader sees one ordinary Deflate stream.
        let mut archive = zip::ZipArchive::new(File::open(path).unwrap()).unwrap();
        let mut whole = Vec::new();
        archive
            .by_name(name)
            .unwrap()
            .read_to_end(&mut whole)
            .unwrap();
        assert!(whole == *contents, "{name} extracts whole");
    }

    // Below one interval, Stored, and the manifest: no index, and nothing else changed.
    for name in [
        "86box.cfg",
        "nvr/small.nvr",
        "stored.qcow2",
        emucat_agent::packaging::MANIFEST_ENTRY_NAME,
    ] {
        let raw = entry(&entries, name);
        assert_eq!(
            records(&raw.central_extra, ESI_EXTRA_ID),
            0,
            "{name} has no index"
        );
        assert_eq!(
            records(&raw.central_extra, 0x0001),
            0,
            "{name} needs no ZIP64"
        );
    }
    assert_eq!(entry(&entries, "stored.qcow2").method, 0);
}

fn rewrite(source: &BuiltArchive, target: &Path) {
    rewrite_zip(
        &source.path,
        target,
        EmulatorType::Box86,
        &VmName::new(&source.manifest.vm_name).unwrap(),
        &VmName::new("Clone").unwrap(),
        Some(&source.manifest_sha256),
        &ExtractionLimits::default(),
        &CancelFlag::new(),
    )
    .unwrap();
}

fn contents_of(path: &Path, name: &str) -> Vec<u8> {
    let mut archive = zip::ZipArchive::new(File::open(path).unwrap()).unwrap();
    let mut out = Vec::new();
    archive
        .by_name(name)
        .unwrap()
        .read_to_end(&mut out)
        .unwrap();
    out
}

#[test]
fn a_clone_keeps_a_valid_seek_index_byte_for_byte() {
    let disk = disk_bytes(9 * MIB + 3, 99);
    let built = build("Source", &[("disk.img", &disk), ("86box.cfg", b"x\n")]);
    let out = TempDir::new().unwrap();
    let target = out.path().join("clone.zip");
    rewrite(&built.archive, &target);

    let before = central(&built.archive.path);
    let after = central(&target);
    let source_extra = &entry(&before, "disk.img").central_extra;
    let clone_extra = &entry(&after, "disk.img").central_extra;
    assert_eq!(records(source_extra, ESI_EXTRA_ID), 1);
    assert_eq!(
        seek_index::find_in_extra(clone_extra).unwrap(),
        seek_index::find_in_extra(source_extra).unwrap(),
        "the same index"
    );
    assert_eq!(
        raw_entry(&target, "disk.img"),
        raw_entry(&built.archive.path, "disk.img"),
        "the same compressed bytes and CRC"
    );
    assert!(contents_of(&target, "disk.img") == disk);
}

/// Where the ESI payload of the only seekable entry sits in an archive: inside the central directory, after its magic.
fn esi_offset(bytes: &[u8]) -> usize {
    let magic = b"ESI\x01";
    let found: Vec<usize> = bytes
        .windows(4)
        .enumerate()
        .filter(|(_, window)| window == magic)
        .map(|(at, _)| at)
        .collect();
    // Compressed data could hold the magic by chance; the central directory's copy is the last one.
    *found.last().expect("an ESI record")
}

#[test]
fn a_clone_drops_a_seek_index_that_does_not_describe_its_entry() {
    let disk = disk_bytes(9 * MIB, 5);
    let built = build("Source", &[("disk.img", &disk), ("86box.cfg", b"x\n")]);
    let out = TempDir::new().unwrap();

    // Damaged in two ways the index's own checks see: its checksum, and (checksum recomputed) an entry CRC-32 that is
    // not this entry's. The clone copies compressed bytes unchanged and decodes none of them, so an index whose offsets
    // are wrong but whose record is consistent is the server's to reject when it reads a segment (`seekable-source.ts`).
    let original = fs::read(&built.archive.path).unwrap();
    let at = esi_offset(&original);
    let payload_len = {
        let entries = central(&built.archive.path);
        seek_index::find_in_extra(&entry(&entries, "disk.img").central_extra)
            .unwrap()
            .unwrap()
            .len()
    };
    let mut damaged_checksum = original.clone();
    damaged_checksum[at + payload_len - 1] ^= 0xff;
    let mut wrong_crc = original.clone();
    wrong_crc[at + 18] ^= 0x01;
    let crc = {
        let mut hasher = flate2::Crc::new();
        hasher.update(&wrong_crc[at..at + payload_len - 4]);
        hasher.sum()
    };
    wrong_crc[at + payload_len - 4..at + payload_len].copy_from_slice(&crc.to_le_bytes());

    for (label, bytes) in [("checksum", damaged_checksum), ("entry", wrong_crc)] {
        let source_path: PathBuf = out.path().join(format!("{label}-source.zip"));
        File::create(&source_path)
            .unwrap()
            .write_all(&bytes)
            .unwrap();
        let source = BuiltArchive {
            path: source_path,
            ..clone_of(&built.archive)
        };
        let target = out.path().join(format!("{label}-clone.zip"));
        rewrite(&source, &target);
        let after = central(&target);
        let extra = &entry(&after, "disk.img").central_extra;
        assert_eq!(
            records(extra, ESI_EXTRA_ID),
            0,
            "{label}: dropped, not copied"
        );
        assert!(
            contents_of(&target, "disk.img") == disk,
            "{label}: the entry is intact"
        );
    }
}

fn clone_of(archive: &BuiltArchive) -> BuiltArchive {
    BuiltArchive {
        path: archive.path.clone(),
        size_bytes: archive.size_bytes,
        sha256: archive.sha256.clone(),
        manifest: archive.manifest.clone(),
        manifest_sha256: archive.manifest_sha256.clone(),
    }
}
