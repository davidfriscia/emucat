//! Seekable packaging (decision 0065) of real VM directories, through the production `build_archive`. Opt-in: it runs
//! only with `--ignored` and `EMUCAT_M4_VMS`, and reads the VMs only: every file's size, modification time and SHA-256
//! are compared before and after. Nothing of them is committed.
//!
//! - `EMUCAT_M4_VMS`: `86box=<VM directory>;qemu=<VM directory>;…`
//! - `EMUCAT_M4_OUT`: where the archives (`<vm name>.zip`) and `summary.json` are written.
//!
//! For every archive it checks, with readers other than the writer: every seekable entry's index is valid, and every
//! segment, decoded alone, yields exactly its part of the file (their SHA-256 together is the manifest's); no entry
//! has more than one ZIP64 record; entries below one interval, Stored entries and the manifest have no index.

use std::collections::BTreeMap;
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::time::{Instant, SystemTime};

use emucat_agent::emulators::{EmulatorType, VmName};
use emucat_agent::packaging::{BuildRequest, MANIFEST_ENTRY_NAME, build_archive, hex};
use emucat_agent::repository::CancelFlag;
use emucat_agent::seek_index::{self, ESI_EXTRA_ID};
use emucat_agent::zip_directory::{DirectoryLimits, read_central_directory};
use flate2::read::DeflateDecoder;
use sha2::{Digest, Sha256};
use uuid::Uuid;

fn sha256_file(path: &Path) -> String {
    let mut file = File::open(path).unwrap();
    let mut hasher = Sha256::new();
    let mut buffer = vec![0u8; 1 << 20];
    loop {
        let read = file.read(&mut buffer).unwrap();
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    hex(&hasher.finalize())
}

/// Every file under `root`: size, modification time, SHA-256.
fn fingerprint(root: &Path) -> BTreeMap<PathBuf, (u64, SystemTime, String)> {
    let mut found = BTreeMap::new();
    let mut pending = vec![root.to_path_buf()];
    while let Some(directory) = pending.pop() {
        for entry in fs::read_dir(directory).unwrap() {
            let entry = entry.unwrap();
            let metadata = fs::symlink_metadata(entry.path()).unwrap();
            if metadata.is_dir() {
                pending.push(entry.path());
            } else if metadata.is_file() {
                found.insert(
                    entry.path(),
                    (
                        metadata.len(),
                        metadata.modified().unwrap(),
                        sha256_file(&entry.path()),
                    ),
                );
            }
        }
    }
    found
}

fn records(extra: &[u8], id: u16) -> usize {
    let mut at = 0;
    let mut found = 0;
    while at + 4 <= extra.len() {
        let record = u16::from_le_bytes([extra[at], extra[at + 1]]);
        let length = u16::from_le_bytes([extra[at + 2], extra[at + 3]]) as usize;
        found += usize::from(record == id);
        at += 4 + length;
    }
    found
}

/// Decodes every segment of a seekable entry alone, in order, and returns the SHA-256 of what they yield together.
fn segments_sha256(compressed: &[u8], starts: &[u64], interval: u64, size: u64) -> String {
    let mut hasher = Sha256::new();
    for (k, &start) in starts.iter().enumerate() {
        let last = k + 1 == starts.len();
        let end = if last {
            compressed.len()
        } else {
            starts[k + 1] as usize
        };
        let mut input = compressed[start as usize..end].to_vec();
        if !last {
            input.extend_from_slice(&[0x03, 0x00]);
        }
        let mut out = Vec::new();
        DeflateDecoder::new(&input[..])
            .read_to_end(&mut out)
            .unwrap();
        let expected = if last {
            size - k as u64 * interval
        } else {
            interval
        };
        assert_eq!(out.len() as u64, expected, "segment {k} length");
        hasher.update(&out);
    }
    hex(&hasher.finalize())
}

#[test]
#[ignore = "real VM directories: set EMUCAT_M4_VMS and EMUCAT_M4_OUT"]
fn packages_real_vms_seekable() {
    let vms = std::env::var("EMUCAT_M4_VMS").expect("EMUCAT_M4_VMS");
    let out = PathBuf::from(std::env::var("EMUCAT_M4_OUT").expect("EMUCAT_M4_OUT"));
    fs::create_dir_all(&out).unwrap();
    let mut summary = Vec::new();
    for item in vms.split(';').filter(|item| !item.is_empty()) {
        let (kind, directory) = item.split_once('=').unwrap();
        let emulator = match kind {
            "86box" => EmulatorType::Box86,
            "qemu" => EmulatorType::Qemu,
            other => panic!("unknown emulator {other}"),
        };
        let root = PathBuf::from(directory);
        let name = root.file_name().unwrap().to_string_lossy().into_owned();
        let vm_name = VmName::new(&name).unwrap();
        let before = fingerprint(&root);

        let started = Instant::now();
        let built = build_archive(
            &BuildRequest {
                emulator,
                vm_name: &vm_name,
                root: &root,
                staging_dir: &out,
                operation_id: Uuid::new_v4(),
            },
            &mut |_| {},
            &CancelFlag::new(),
        )
        .unwrap();
        let build_seconds = started.elapsed().as_secs_f64();
        let target = out.join(format!("{name}.zip"));
        let _ = fs::remove_file(&target);
        fs::rename(&built.path, &target).unwrap();

        assert_eq!(fingerprint(&root), before, "{name}: the VM was not changed");

        let central = read_central_directory(
            &mut File::open(&target).unwrap(),
            DirectoryLimits {
                max_entries: 100_000,
                max_directory_bytes: 64 << 20,
            },
        )
        .unwrap();
        let mut archive = zip::ZipArchive::new(File::open(&target).unwrap()).unwrap();
        let mut entries = Vec::new();
        for raw in &central {
            assert!(
                records(&raw.central_extra, 0x0001) <= 1,
                "{}: one ZIP64 record at most",
                raw.name
            );
            if raw.name.ends_with('/') {
                continue;
            }
            let esi = seek_index::find_in_extra(&raw.central_extra).unwrap();
            let listed = built
                .manifest
                .entries
                .iter()
                .find(|entry| entry.path == raw.name);
            let mut row = serde_json::json!({
                "name": raw.name,
                "method": raw.method,
                "sizeBytes": raw.uncompressed_size,
                "compressedBytes": raw.compressed_size,
            });
            if let Some(payload) = esi {
                assert_eq!(raw.method, 8, "{}: only Deflate is seekable", raw.name);
                let index = archive.index_for_name(&raw.name).unwrap();
                let mut entry = archive.by_index_raw(index).unwrap();
                let crc = entry.crc32();
                let mut compressed = Vec::with_capacity(raw.compressed_size as usize);
                entry.read_to_end(&mut compressed).unwrap();
                drop(entry);
                let index =
                    seek_index::validate(payload, raw.compressed_size, raw.uncompressed_size, crc)
                        .unwrap();
                let interval = 1u64 << index.interval_log2;
                let mut starts = vec![0u64];
                starts.extend(&index.points);
                let started = Instant::now();
                let digest = segments_sha256(&compressed, &starts, interval, raw.uncompressed_size);
                let decode_seconds = started.elapsed().as_secs_f64();
                assert_eq!(
                    Some(&digest),
                    listed.and_then(|entry| entry.sha256.as_ref()),
                    "{}: segments decoded alone are the file",
                    raw.name
                );
                assert_eq!(records(&raw.central_extra, ESI_EXTRA_ID), 1);
                row["seekIndex"] = serde_json::json!({
                    "intervalBytes": interval,
                    "restartPoints": index.points.len(),
                    "payloadBytes": payload.len(),
                    "segmentsDecodeSeconds": decode_seconds,
                });
            } else {
                assert!(
                    raw.method == 0
                        || raw.name == MANIFEST_ENTRY_NAME
                        || seek_index::interval_for(raw.uncompressed_size).is_none(),
                    "{}: a large Deflate entry without an index",
                    raw.name
                );
            }
            entries.push(row);
        }
        let size = fs::metadata(&target).unwrap().len();
        summary.push(serde_json::json!({
            "vm": name,
            "emulator": kind,
            "archive": target.file_name().unwrap().to_string_lossy(),
            "archiveBytes": size,
            "archiveSha256": built.sha256,
            "manifestSha256": built.manifest_sha256,
            "buildSeconds": build_seconds,
            "entries": entries,
        }));
    }
    File::create(out.join("summary.json"))
        .unwrap()
        .write_all(serde_json::to_string_pretty(&summary).unwrap().as_bytes())
        .unwrap();
}
