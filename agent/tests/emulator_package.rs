use std::fs;
use std::io::Write;
use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};

use emucat_agent::emulator_package::{self as package, MANIFEST_NAME, PackageManifest};
use emucat_agent::managed_package::{self, Acquisition, PackagePlacement};
use emucat_agent::protocol::RepositoryConfigSummary;
use emucat_agent::registration::RepositoryProvider;
use emucat_agent::repository::{
    ArchiveRepository, CancelFlag, RepositoryError, RepositoryErrorKind, RepositoryResult,
};
use serde::Deserialize;
use tempfile::tempdir;
use uuid::Uuid;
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

struct InterruptedRepository(AtomicUsize);

impl RepositoryProvider for InterruptedRepository {
    fn repository_ids(&self) -> Vec<Uuid> {
        Vec::new()
    }
    fn open(&self, _: Uuid) -> RepositoryResult<Arc<dyn ArchiveRepository>> {
        self.0.fetch_add(1, Ordering::Relaxed);
        Err(RepositoryError::new(
            RepositoryErrorKind::Unreachable,
            "Test transfer interruption",
        ))
    }
    fn summary(&self, _: Uuid) -> Option<RepositoryConfigSummary> {
        None
    }
    fn upload_attempts(&self, _: Uuid) -> u32 {
        1
    }
}

#[tokio::test]
async fn temporary_policy_does_not_reuse_and_reuse_policy_protects_an_in_use_corrupt_install() {
    let scratch = tempdir().unwrap();
    let original = scratch.path().join("source");
    source(&original);
    let inventory = package::preview(&original, Some("4.2.1"), &[]).unwrap();
    let expected = package::build(
        &original,
        &inventory,
        &scratch.path().join("package.zip"),
        &[],
    )
    .unwrap();
    let state = scratch.path().join("state");
    let library = state.join("emulator-packages").join("86box");
    let installed = library.join(&expected.package_id);
    let payload = installed.join("payload");
    fs::create_dir_all(payload.join("roms")).unwrap();
    fs::copy(original.join("86Box.exe"), payload.join("86Box.exe")).unwrap();
    fs::copy(
        original.join("roms/example.bin"),
        payload.join("roms/example.bin"),
    )
    .unwrap();
    fs::write(
        installed.join(MANIFEST_NAME),
        inventory.manifest.canonical_bytes().unwrap(),
    )
    .unwrap();

    let provider = InterruptedRepository(AtomicUsize::new(0));
    let cancel = CancelFlag::new();
    let acquire = |policy, in_use: bool| {
        managed_package::prepare(
            &state,
            &expected,
            Uuid::nil(),
            &provider,
            &cancel,
            policy,
            |_| (),
            move || !in_use,
        )
    };
    let reused = acquire(Acquisition::ReuseOrTemporary(Uuid::new_v4()), true)
        .await
        .unwrap();
    assert_eq!(reused.placement, PackagePlacement::Reused);
    assert_eq!(reused.payload, fs::canonicalize(&payload).unwrap());
    assert_eq!(provider.0.load(Ordering::Relaxed), 0);

    let temporary = Uuid::new_v4();
    let failed = acquire(Acquisition::Volatile(temporary), true)
        .await
        .unwrap_err();
    assert!(failed.contains("Test transfer interruption"));
    assert!(installed.exists());
    assert!(
        !state
            .join("execution-packages")
            .join(temporary.to_string())
            .exists()
    );

    fs::write(payload.join("roms/example.bin"), b"not verified").unwrap();
    let refused = acquire(Acquisition::ReuseOrTemporary(Uuid::new_v4()), true)
        .await
        .unwrap_err();
    assert!(refused.contains("Stop sessions using this package"));
    assert!(installed.exists());
    assert_eq!(provider.0.load(Ordering::Relaxed), 1);

    let temporary = Uuid::new_v4();
    let failed = acquire(Acquisition::ReuseOrTemporary(temporary), false)
        .await
        .unwrap_err();
    assert!(failed.contains("Test transfer interruption"));
    assert!(!installed.exists());
    assert!(
        library
            .join(format!(".damaged-{}", expected.package_id))
            .exists()
    );
    assert!(
        !state
            .join("execution-packages")
            .join(temporary.to_string())
            .exists()
    );
    assert_eq!(provider.0.load(Ordering::Relaxed), 2);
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
