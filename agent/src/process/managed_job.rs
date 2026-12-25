use std::collections::BTreeMap;
use std::ffi::{OsStr, OsString};
use std::io;
use std::mem::{size_of, size_of_val};
use std::os::windows::ffi::OsStrExt;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::ptr::{null, null_mut};

use uuid::Uuid;
use windows_sys::Win32::Foundation::{
    CloseHandle, DUPLICATE_SAME_ACCESS, DuplicateHandle, ERROR_ALREADY_EXISTS,
    ERROR_FILE_NOT_FOUND, GetLastError, HANDLE,
};
use windows_sys::Win32::System::JobObjects::{
    CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, JOBOBJECT_BASIC_ACCOUNTING_INFORMATION,
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectBasicAccountingInformation,
    JobObjectExtendedLimitInformation, OpenJobObjectW, QueryInformationJobObject,
    SetInformationJobObject, TerminateJobObject,
};
use windows_sys::Win32::System::Threading::{
    CREATE_NEW_PROCESS_GROUP, CREATE_NO_WINDOW, CREATE_SUSPENDED, CREATE_UNICODE_ENVIRONMENT,
    CreateProcessW, DeleteProcThreadAttributeList, EXTENDED_STARTUPINFO_PRESENT, GetCurrentProcess,
    InitializeProcThreadAttributeList, LPPROC_THREAD_ATTRIBUTE_LIST,
    PROC_THREAD_ATTRIBUTE_JOB_LIST, PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES,
    PROCESS_INFORMATION, ResumeThread, STARTUPINFOEXW, UpdateProcThreadAttribute,
};

use super::SpawnRequest;

#[derive(Debug)]
pub(crate) struct Job(HANDLE);

// Job handles are not thread-affine; every concurrent use has a live borrow.
unsafe impl Send for Job {}
unsafe impl Sync for Job {}

impl Drop for Job {
    fn drop(&mut self) {
        unsafe { CloseHandle(self.0) };
    }
}

fn check(result: i32) -> io::Result<()> {
    if result == 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(())
    }
}

fn name(id: Uuid) -> Vec<u16> {
    format!(r"Local\EmuCat-Managed-86Box-{id}")
        .encode_utf16()
        .chain([0])
        .collect()
}

impl Job {
    pub(super) const fn handle(&self) -> HANDLE {
        self.0
    }
    fn new(id: Uuid) -> io::Result<Self> {
        let name = name(id);
        let handle = unsafe { CreateJobObjectW(null(), name.as_ptr()) };
        if handle.is_null() {
            return Err(io::Error::last_os_error());
        }
        let job = Self(handle);
        if unsafe { GetLastError() } == ERROR_ALREADY_EXISTS {
            return Err(io::Error::new(
                io::ErrorKind::AlreadyExists,
                "This execution already has a Windows Job",
            ));
        }
        let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        check(unsafe {
            SetInformationJobObject(
                handle,
                JobObjectExtendedLimitInformation,
                (&raw const limits).cast(),
                size_of_val(&limits) as u32,
            )
        })?;
        Ok(job)
    }

    pub(super) fn reopen(id: Uuid) -> io::Result<Option<Self>> {
        const QUERY_AND_TERMINATE: u32 = 0x0004 | 0x0008;
        let handle = unsafe { OpenJobObjectW(QUERY_AND_TERMINATE, 0, name(id).as_ptr()) };
        if handle.is_null() {
            let error = io::Error::last_os_error();
            if error.raw_os_error() == Some(ERROR_FILE_NOT_FOUND as i32) {
                return Ok(None);
            }
            return Err(error);
        }
        Ok(Some(Self(handle)))
    }

    pub(crate) fn is_empty(&self) -> io::Result<bool> {
        let mut accounting = JOBOBJECT_BASIC_ACCOUNTING_INFORMATION::default();
        check(unsafe {
            QueryInformationJobObject(
                self.0,
                JobObjectBasicAccountingInformation,
                (&raw mut accounting).cast(),
                size_of_val(&accounting) as u32,
                null_mut(),
            )
        })?;
        Ok(accounting.ActiveProcesses == 0)
    }

    pub(crate) fn terminate(&self, code: u32) -> io::Result<()> {
        check(unsafe { TerminateJobObject(self.0, code) })
    }
}

struct Attributes {
    // Word alignment is required by the opaque Win32 structure.
    _storage: Vec<usize>,
    list: LPPROC_THREAD_ATTRIBUTE_LIST,
}

impl Attributes {
    fn new(count: u32) -> io::Result<Self> {
        let mut bytes = 0;
        unsafe { InitializeProcThreadAttributeList(null_mut(), count, 0, &mut bytes) };
        if bytes == 0 || bytes > 65_536 {
            return Err(io::Error::other(
                "Invalid size of Windows process attributes",
            ));
        }
        let mut storage = vec![0; bytes.div_ceil(size_of::<usize>())];
        let list = storage.as_mut_ptr().cast();
        check(unsafe { InitializeProcThreadAttributeList(list, count, 0, &mut bytes) })?;
        Ok(Self {
            _storage: storage,
            list,
        })
    }

    fn add<T>(&self, kind: u32, value: &T) -> io::Result<()> {
        check(unsafe {
            UpdateProcThreadAttribute(
                self.list,
                0,
                kind as usize,
                (value as *const T).cast(),
                size_of_val(value),
                null_mut(),
                null(),
            )
        })
    }
}

impl Drop for Attributes {
    fn drop(&mut self) {
        unsafe { DeleteProcThreadAttributeList(self.list) };
    }
}

fn utf16(text: &OsStr) -> io::Result<Vec<u16>> {
    let text: Vec<_> = text.encode_wide().collect();
    if text.contains(&0) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "NUL in a Windows launch path or argument",
        ));
    }
    Ok(text)
}

fn append_argument(line: &mut Vec<u16>, arg: &OsStr) -> io::Result<()> {
    const QUOTE: u16 = b'"' as u16;
    const SLASH: u16 = b'\\' as u16;
    if !line.is_empty() {
        line.push(b' ' as u16);
    }
    line.push(QUOTE);
    let mut slashes = 0;
    for unit in utf16(arg)? {
        if unit == SLASH {
            slashes += 1;
            continue;
        }
        line.extend(std::iter::repeat_n(
            SLASH,
            if unit == QUOTE {
                2 * slashes + 1
            } else {
                slashes
            },
        ));
        slashes = 0;
        line.push(unit);
    }
    line.extend(std::iter::repeat_n(SLASH, 2 * slashes));
    line.push(QUOTE);
    Ok(())
}

fn environment(path: &OsStr, removed: &[&str], scoped: bool) -> io::Result<Vec<u16>> {
    let mut entries = BTreeMap::new();
    for (key, value) in std::env::vars_os() {
        let folded = key.to_string_lossy().to_uppercase();
        if folded != "PATH"
            && !removed.iter().any(|item| *item == folded)
            && (!scoped
                || matches!(
                    folded.as_str(),
                    "SYSTEMROOT"
                        | "WINDIR"
                        | "SYSTEMDRIVE"
                        | "OS"
                        | "NUMBER_OF_PROCESSORS"
                        | "PROCESSOR_ARCHITECTURE"
                        | "USERPROFILE"
                        | "LOCALAPPDATA"
                        | "APPDATA"
                        | "HOMEDRIVE"
                        | "HOMEPATH"
                        | "TEMP"
                        | "TMP"
                ))
        {
            entries.insert(folded, (key, value));
        }
    }
    entries.insert("PATH".into(), (OsString::from("PATH"), path.to_owned()));
    let mut result = Vec::new();
    for (key, value) in entries.into_values() {
        result.extend(utf16(&key)?);
        result.push(b'=' as u16);
        result.extend(utf16(&value)?);
        result.push(0);
    }
    result.push(0);
    Ok(result)
}

/// Assign before the first instruction. The emulator holds one duplicated Job handle so that an
/// ordinary Agent restart does not lose custody of an active emulator.
pub(super) fn spawn<T>(
    request: &SpawnRequest,
    id: Uuid,
    system_path: &OsStr,
    removed_environment: &[&str],
    scope: Option<&super::compatibility_scope::Scope>,
    initialize: impl FnOnce(HANDLE, u32) -> io::Result<T>,
) -> io::Result<(T, Job)> {
    if request.qmp_stdio {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "A managed 86Box Job cannot carry QMP",
        ));
    }
    let mut image = utf16(request.program.as_os_str())?;
    image.push(0);
    let mut directory = utf16(request.working_dir.as_os_str())?;
    directory.push(0);
    let mut command = Vec::new();
    append_argument(&mut command, request.program.as_os_str())?;
    for argument in &request.args {
        append_argument(&mut command, argument)?;
    }
    command.push(0);
    let environment = environment(system_path, removed_environment, scope.is_some())?;
    let job = Job::new(id)?;
    let handles = [job.0];
    let security = scope.map(super::compatibility_scope::Scope::capabilities);
    let attributes = Attributes::new(if security.is_some() { 2 } else { 1 })?;
    attributes.add(PROC_THREAD_ATTRIBUTE_JOB_LIST, &handles)?;
    if let Some(security) = &security {
        attributes.add(PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES, security)?;
    }
    let mut startup = STARTUPINFOEXW::default();
    startup.StartupInfo.cb = size_of::<STARTUPINFOEXW>() as u32;
    startup.lpAttributeList = attributes.list;
    let mut info = PROCESS_INFORMATION::default();
    check(unsafe {
        CreateProcessW(
            image.as_ptr(),
            command.as_mut_ptr(),
            null(),
            null(),
            0,
            CREATE_NEW_PROCESS_GROUP
                | CREATE_NO_WINDOW
                | CREATE_SUSPENDED
                | CREATE_UNICODE_ENVIRONMENT
                | EXTENDED_STARTUPINFO_PRESENT,
            environment.as_ptr().cast(),
            directory.as_ptr(),
            &startup.StartupInfo,
            &mut info,
        )
    })?;
    let thread = unsafe { OwnedHandle::from_raw_handle(info.hThread) };
    // Record and validate the primary while it still cannot exit or start a descendant.
    let primary = initialize(info.hProcess, info.dwProcessId)?;
    let mut remote_handle = null_mut();
    let prepared = check(unsafe {
        DuplicateHandle(
            GetCurrentProcess(),
            job.0,
            info.hProcess,
            &mut remote_handle,
            0,
            0,
            DUPLICATE_SAME_ACCESS,
        )
    })
    .and_then(|()| {
        if unsafe { ResumeThread(thread.as_raw_handle()) } == u32::MAX {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    });
    if let Err(error) = prepared {
        let _ = job.terminate(1);
        return Err(error);
    }
    Ok((primary, job))
}
