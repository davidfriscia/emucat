//! Restoring real VM archives with this agent's extraction, as a restore does: inspection, extraction (every entry's
//! CRC-32 and SHA-256), and the tree compared with the manifest. Opt-in: it runs only with `--ignored` and
//! `EMUCAT_RESTORE_ARCHIVES`. It uses nothing newer than the extraction API of decision 0052, so that the same file
//! also restores with an older agent: how a fleet that mixes agents restores archives a newer one wrote (decision
//! 0065).
//!
//! - `EMUCAT_RESTORE_ARCHIVES`: `<86box|qemu>=<vm name>=<archive path>;…`
//! - `EMUCAT_RESTORE_DIR`: an empty directory to restore into; each VM is removed once it has been checked.

use std::fs::{self, File};
use std::path::PathBuf;
use std::time::Instant;

use emucat_agent::emulators::{EmulatorType, VmName};
use emucat_agent::extraction::{
    ArchiveExpectation, ExtractionLimits, extract_archive, inspect_archive, verify_tree,
};
use emucat_agent::repository::CancelFlag;

#[test]
#[ignore = "real archives: set EMUCAT_RESTORE_ARCHIVES and EMUCAT_RESTORE_DIR"]
fn restores_real_archives() {
    let list = std::env::var("EMUCAT_RESTORE_ARCHIVES").expect("EMUCAT_RESTORE_ARCHIVES");
    let base = PathBuf::from(std::env::var("EMUCAT_RESTORE_DIR").expect("EMUCAT_RESTORE_DIR"));
    fs::create_dir_all(&base).unwrap();
    let limits = ExtractionLimits::default();
    for item in list.split(';').filter(|item| !item.is_empty()) {
        let mut parts = item.splitn(3, '=');
        let (kind, name, path) = (
            parts.next().unwrap(),
            parts.next().unwrap(),
            parts.next().unwrap(),
        );
        let emulator = match kind {
            "86box" => EmulatorType::Box86,
            "qemu" => EmulatorType::Qemu,
            other => panic!("unknown emulator {other}"),
        };
        let vm_name = VmName::new(name).unwrap();
        let mut file = File::open(path).unwrap();
        let started = Instant::now();
        let inspected = inspect_archive(
            &mut file,
            &ArchiveExpectation {
                emulator,
                vm_name: &vm_name,
                manifest_sha256: None,
            },
            &limits,
        )
        .unwrap_or_else(|error| panic!("{name}: inspection refused it: {}", error.message));
        let target = base.join(name);
        extract_archive(
            &mut file,
            &inspected,
            &target,
            &limits,
            &mut |_, _| {},
            &CancelFlag::new(),
        )
        .unwrap_or_else(|error| panic!("{name}: extraction failed: {}", error.message));
        verify_tree(&target, &inspected.manifest)
            .unwrap_or_else(|error| panic!("{name}: the tree differs: {}", error.message));
        println!(
            "restored {name}: {} files, {} bytes, {:.1} s, manifest {}",
            inspected.manifest.file_count,
            inspected.manifest.total_uncompressed_bytes,
            started.elapsed().as_secs_f64(),
            inspected.manifest_sha256
        );
        fs::remove_dir_all(&target).unwrap();
    }
}
