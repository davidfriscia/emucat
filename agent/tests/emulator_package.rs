use std::fs;
use std::io::Write;
use std::path::Path;

use emucat_agent::emulator_package::{self as package, MANIFEST_NAME, PackageManifest};
use serde::Deserialize;
use tempfile::tempdir;
use zip::write::SimpleFileOptions;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Fixture {
    manifest: PackageManifest,
    canonical: String,
    package_id: String,
}

fn fixture() -> Fixture {
    serde_json::from_str(include_str!(
        "../../packages/contracts/fixtures/emulator-package-v1.json"
    ))
    .unwrap()
}

// Sufficient PE headers for identification. Never executed.
fn synthetic_exe() -> Vec<u8> {
    let mut image = vec![0; 1024];
    image[..2].copy_from_slice(b"MZ");
    image[60] = 128;
    image[128..132].copy_from_slice(b"PE\0\0");
    for (offset, value) in [
        (132, 0x8664u16),
        (134, 1),
        (148, 240),
        (150, 0x22),
        (152, 0x20b),
        (220, 3),
    ] {
        image[offset..offset + 2].copy_from_slice(&value.to_le_bytes());
    }
    for (offset, value) in [
        (184, 0x1000u32),
        (188, 512),
        (208, 0x2000),
        (212, 512),
        (260, 16),
    ] {
        image[offset..offset + 4].copy_from_slice(&value.to_le_bytes());
    }
    image[392..397].copy_from_slice(b".text");
    image
}

fn source(root: &Path) {
    fs::create_dir_all(root.join("roms")).unwrap();
    fs::write(root.join("86Box.exe"), synthetic_exe()).unwrap();
    fs::write(root.join("roms/example.bin"), b"synthetic firmware").unwrap();
    fs::write(root.join("86box.cfg"), b"not a runtime file").unwrap();
}

#[test]
fn manifest_has_the_same_bytes_and_id_as_typescript() {
    let fixture = fixture();
    assert_eq!(
        fixture.manifest.canonical_bytes().unwrap(),
        fixture.canonical.as_bytes()
    );
    assert_eq!(fixture.manifest.id().unwrap(), fixture.package_id);
}

#[test]
fn build_is_repeatable_and_refuses_a_changed_reviewed_source() {
    let scratch = tempdir().unwrap();
    let root = scratch.path().join("source");
    source(&root);
    let inventory = package::preview(&root, Some("4.2.1"), &[]).unwrap();
    assert_eq!(inventory.excluded, ["86box.cfg"]);
    let first = scratch.path().join("one.zip");
    let second = scratch.path().join("two.zip");
    let first_info = package::build(&root, &inventory, &first, &[]).unwrap();
    assert_eq!(
        package::build(&root, &inventory, &second, &[]).unwrap(),
        first_info
    );
    assert_eq!(package::inspect(&first).unwrap().0, first_info);
    assert!(package::build(&root, &inventory, &root.join("never.zip"), &[]).is_err());
    assert!(package::build(&root, &inventory, &first, &[]).is_err());
    fs::write(root.join("roms/example.bin"), b"synthetic changed!").unwrap();
    let failed = scratch.path().join("stale.zip");
    assert!(package::build(&root, &inventory, &failed, &[]).is_err());
    assert!(!failed.exists());
    let changed = package::preview(&root, Some("4.2.1"), &[]).unwrap();
    assert_ne!(changed.package_id, first_info.package_id);
    assert_eq!(
        changed.manifest.emulator_version,
        first_info.emulator_version
    );
}

#[test]
fn verifier_refuses_corrupt_incomplete_and_unsafe_archives() {
    let tmp = tempdir().unwrap();
    let fixture = fixture();
    let malformed = tmp.path().join("malformed.zip");
    fs::write(&malformed, b"not a zip").unwrap();
    assert!(package::inspect(&malformed).is_err());
    for entries in [
        vec![("payload/86Box.exe", synthetic_exe())],
        vec![("payload/roms/../private.bin", vec![0; 32])],
        vec![
            ("payload/86Box.exe", vec![0; 512]),
            ("payload/roms/machines/Example%$.ROM", vec![0; 32]),
        ],
        vec![
            ("payload/86Box.exe", vec![0; 512]),
            ("payload/roms/machines/Example%$.ROM", vec![0; 32]),
            ("payload/roms/machines/example%$.ROM", vec![0; 32]),
        ],
    ] {
        let archive = tmp.path().join("bad.zip");
        let mut writer = zip::ZipWriter::new(fs::File::create(&archive).unwrap());
        writer
            .start_file(MANIFEST_NAME, SimpleFileOptions::default())
            .unwrap();
        writer.write_all(fixture.canonical.as_bytes()).unwrap();
        for (path, data) in entries {
            writer
                .start_file(path, SimpleFileOptions::default())
                .unwrap();
            writer.write_all(&data).unwrap();
        }
        writer.finish().unwrap();
        assert!(package::inspect(&archive).is_err());
    }
}

#[test]
fn canonical_validation_rejects_case_aliases_and_limits_without_allocating_payloads() {
    let mut manifest = fixture().manifest;
    manifest.files[1].size_bytes = package::EXPANDED_MAX;
    assert!(manifest.id().is_err());
    manifest.files[1].size_bytes = 32;
    let mut other = manifest.files[1].clone();
    other.path = "roms/Machines/other.bin".into();
    manifest.files.insert(1, other);
    assert!(manifest.id().is_err());
    manifest.files.remove(1);
    manifest.files[1].path = format!("roms/{}.bin", "x".repeat(package::PATH_MAX));
    assert!(manifest.id().is_err());
}
