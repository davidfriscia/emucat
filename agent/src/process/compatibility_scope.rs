use std::ffi::{OsStr, OsString};
use std::io;
use std::path::{Path, PathBuf};
use std::ptr::{null, null_mut};
use std::time::Duration;

use uuid::Uuid;
use windows_sys::Win32::Foundation::LocalFree;
use windows_sys::Win32::Security::Authorization::ConvertSidToStringSidW;
use windows_sys::Win32::Security::Isolation::{
    CreateAppContainerProfile, DeleteAppContainerProfile, DeriveAppContainerSidFromAppContainerName,
};
use windows_sys::Win32::Security::{FreeSid, PSID, SECURITY_CAPABILITIES};
use windows_sys::Win32::Storage::FileSystem::{
    BY_HANDLE_FILE_INFORMATION, GetFileInformationByHandle,
};

use crate::virtualbox::{CommandRunner, ProcessRunner};

fn profile_name(id: Uuid) -> Vec<u16> {
    format!("EmuCat.C1d.DryRun.{id}")
        .encode_utf16()
        .chain([0])
        .collect()
}

fn ok_hresult(status: i32) -> io::Result<()> {
    if status < 0 {
        Err(io::Error::other(format!(
            "Windows security operation failed (0x{:08x})",
            status as u32
        )))
    } else {
        Ok(())
    }
}

pub(crate) struct Scope(PSID);

// The profile SID is immutable and privately owned.
unsafe impl Send for Scope {}

impl Drop for Scope {
    fn drop(&mut self) {
        unsafe { FreeSid(self.0) };
    }
}

impl Scope {
    pub(crate) fn create(id: Uuid, workspace: &Path, payload: &Path) -> io::Result<Self> {
        let name = profile_name(id);
        let mut sid = null_mut();
        ok_hresult(unsafe {
            CreateAppContainerProfile(
                name.as_ptr(),
                name.as_ptr(),
                name.as_ptr(),
                null(),
                0,
                &mut sid,
            )
        })?;
        if sid.is_null() {
            return Err(io::Error::other(
                "Windows returned no Dry Run profile identity",
            ));
        }
        let scope = Self(sid);
        let acl_sid = scope.acl_sid()?;
        let mut remaining = 20_000usize;
        Self::verify_writable_tree(workspace, &mut remaining, 0)?;
        access(
            payload,
            &["/grant".into(), format!("{acl_sid}:(OI)(CI)(RX)").into()],
        )?;
        access(
            workspace,
            &[
                "/grant".into(),
                format!("{acl_sid}:(OI)(CI)(M)").into(),
                "/setintegritylevel".into(),
                "(OI)(CI)L".into(),
            ],
        )?;
        Ok(scope)
    }

    fn verify_writable_tree(root: &Path, remaining: &mut usize, depth: usize) -> io::Result<()> {
        use std::os::windows::io::AsRawHandle;
        if depth > 64 {
            return Err(io::Error::other(
                "Dry Run workspace directory nesting exceeds the local limit",
            ));
        }
        for entry in std::fs::read_dir(root)? {
            *remaining = remaining
                .checked_sub(1)
                .ok_or_else(|| io::Error::other("Dry Run workspace entry limit exceeded"))?;
            let entry = entry?;
            let metadata = std::fs::symlink_metadata(entry.path())?;
            if crate::discovery::is_link_like(&metadata) {
                return Err(io::Error::other(
                    "Dry Run workspace contains a reparse point. Restore a plain copy first.",
                ));
            }
            if metadata.is_dir() {
                Self::verify_writable_tree(&entry.path(), remaining, depth + 1)?;
            } else {
                if !metadata.is_file() {
                    return Err(io::Error::other(
                        "Dry Run workspace contains an unsupported file type",
                    ));
                }
                let file = crate::packaging::open_for_reading(&entry.path())?;
                let mut info = BY_HANDLE_FILE_INFORMATION::default();
                if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0 {
                    return Err(io::Error::last_os_error());
                }
                if info.nNumberOfLinks != 1 {
                    return Err(io::Error::other(
                        "Dry Run requires independent files with no hard links. Restore a plain copy first.",
                    ));
                }
            }
        }
        Ok(())
    }

    pub(crate) fn capabilities(&self) -> SECURITY_CAPABILITIES {
        SECURITY_CAPABILITIES {
            AppContainerSid: self.0,
            Capabilities: null_mut(),
            CapabilityCount: 0,
            Reserved: 0,
        }
    }

    fn acl_sid(&self) -> io::Result<String> {
        let mut string = null_mut();
        if unsafe { ConvertSidToStringSidW(self.0, &mut string) } == 0 {
            return Err(io::Error::last_os_error());
        }
        let length = (0..256)
            .find(|&index| unsafe { *string.add(index) } == 0)
            .unwrap_or(256);
        let result =
            String::from_utf16_lossy(unsafe { std::slice::from_raw_parts(string, length) });
        unsafe { LocalFree(string.cast()) };
        if !result.starts_with("S-1-15-2-")
            || !result
                .bytes()
                .all(|byte| matches!(byte, b'S' | b'-' | b'0'..=b'9'))
        {
            return Err(io::Error::other(
                "Windows returned an invalid Dry Run profile identity",
            ));
        }
        Ok(format!("*{result}"))
    }
}

/// Removes only this run's read grant from the exact package and its disposable Windows profile.
pub(crate) fn cleanup(id: Uuid, payload: Option<&Path>) -> io::Result<()> {
    let name = profile_name(id);
    if let Some(payload) = payload {
        if payload.try_exists()? {
            let mut sid = null_mut();
            ok_hresult(unsafe {
                DeriveAppContainerSidFromAppContainerName(name.as_ptr(), &mut sid)
            })?;
            if sid.is_null() {
                return Err(io::Error::other(
                    "Cannot recover the Dry Run security identity",
                ));
            }
            let scope = Scope(sid);
            access(payload, &["/remove:g".into(), scope.acl_sid()?.into()])?;
        }
    }
    let status = unsafe { DeleteAppContainerProfile(name.as_ptr()) };
    // Not found is normal if the Agent stopped before creating the profile.
    if matches!(status as u32, 0x8007_0002 | 0x8007_0490) {
        return Ok(());
    }
    ok_hresult(status)
}

fn access(root: &Path, args: &[OsString]) -> io::Result<()> {
    static ACL_EDIT: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _edit = ACL_EDIT
        .lock()
        .map_err(|_| io::Error::other("Dry Run access editor is unavailable"))?;
    let root = crate::emulator_package::checked_directory(root).map_err(io::Error::other)?;
    let system = std::env::var_os("SystemRoot")
        .map(PathBuf::from)
        .filter(|path| path.is_absolute())
        .ok_or_else(|| io::Error::other("Windows system directory is unavailable"))?;
    let runner = ProcessRunner {
        program: system.join(r"System32\icacls.exe"),
        max_output_bytes: 8192,
    };
    let arguments: Vec<&OsStr> = std::iter::once(root.as_os_str())
        .chain(args.iter().map(OsString::as_os_str))
        .chain([OsStr::new("/q")])
        .collect();
    let result = runner
        .run(&arguments, Duration::from_secs(30))
        .map_err(|error| {
            io::Error::other(format!("Cannot apply the Dry Run file scope: {error:?}"))
        })?;
    if !result.success {
        return Err(io::Error::other(
            "Windows could not scope access to the Dry Run files",
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[ignore = "Starts only in a disposable scoped Windows child"]
    fn scope_canary() {
        let cwd = std::env::current_dir().unwrap();
        assert!(
            cwd.parent()
                .and_then(Path::file_name)
                .is_some_and(|name| name.to_string_lossy().starts_with("emucat-dry-scope-"))
        );
        assert_eq!(
            std::fs::read_to_string("scope-boundary").unwrap(),
            "child probe"
        );
        assert_eq!(
            std::fs::read_to_string("../package/package.txt").unwrap(),
            "package"
        );
        std::fs::write("written.txt", "workspace").unwrap();
        assert!(std::fs::write("../original/original.txt", "unsafe").is_err());
        assert!(std::fs::write("../package/package.txt", "unsafe").is_err());
    }

    #[test]
    fn dry_run_scope_can_write_only_in_its_workspace() {
        let root = tempfile::Builder::new()
            .prefix("emucat-dry-scope-")
            .tempdir()
            .unwrap();
        let work = root.path().join("workspace");
        let original = root.path().join("original");
        let payload = root.path().join("package");
        for dir in [&work, &original, &payload] {
            std::fs::create_dir(dir).unwrap();
        }
        let original_file = original.join("original.txt");
        let package_file = payload.join("package.txt");
        std::fs::write(&original_file, "original").unwrap();
        std::fs::write(&package_file, "package").unwrap();
        std::fs::write(work.join("scope-boundary"), "child probe").unwrap();
        let program = payload.join("probe.exe");
        std::fs::copy(std::env::current_exe().unwrap(), &program).unwrap();
        let write = work.join("written.txt");
        let id = Uuid::new_v4();
        let scope = Scope::create(id, &work, &payload).unwrap();
        let launched = crate::process::spawn_scoped_managed(
            &crate::process::SpawnRequest {
                program,
                args: vec![
                    "--exact".into(),
                    "process::compatibility_scope::tests::scope_canary".into(),
                    "--ignored".into(),
                ],
                working_dir: work.clone(),
                qmp_stdio: false,
            },
            Uuid::new_v4(),
            Some(&scope),
        );
        let observation = launched.and_then(|(child, _)| {
            child
                .wait(Duration::from_secs(10))
                .map_err(crate::process::ProcessError::Query)
        });
        let cleanup = cleanup(id, Some(&payload));
        cleanup.unwrap();
        assert!(
            matches!(observation, Ok(crate::process::WaitOutcome::Exited(0))),
            "{observation:?}"
        );
        assert!(write.is_file());
        assert_eq!(std::fs::read_to_string(original_file).unwrap(), "original");
        assert_eq!(std::fs::read_to_string(package_file).unwrap(), "package");
    }

    #[test]
    fn hard_link_into_an_original_is_refused_before_granting_write_access() {
        let root = tempfile::tempdir().unwrap();
        let work = root.path().join("workspace");
        let payload = root.path().join("payload");
        std::fs::create_dir(&work).unwrap();
        std::fs::create_dir(&payload).unwrap();
        let original = root.path().join("original.img");
        std::fs::write(&original, b"unchanged").unwrap();
        std::fs::hard_link(&original, work.join("disk.img")).unwrap();
        let id = Uuid::new_v4();
        let error = Scope::create(id, &work, &payload)
            .err()
            .expect("a hard link is unsafe");
        cleanup(id, None).unwrap();
        assert!(error.to_string().contains("no hard links"));
        assert_eq!(std::fs::read(original).unwrap(), b"unchanged");
    }
}
