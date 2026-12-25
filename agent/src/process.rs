//! Emulator processes: starting one without a shell, knowing it again, waiting for it, and ending it.
//!
//! A process is identified by its PID **and** its creation time. A PID alone names whatever process holds
//! it now, which after a restart may be anything, so nothing here acts on a PID without first checking that
//! the process it opens was created at the recorded instant from the recorded executable. While the agent
//! runs it also holds the process handle, which keeps the PID from being reused at all. See decision 0029.
//!
//! Only Windows is implemented. Elsewhere every operation reports [`ProcessError::Unsupported`].

use std::ffi::OsString;
use std::io;
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use thiserror::Error;

#[cfg(windows)]
#[path = "process/compatibility_scope.rs"]
pub(crate) mod compatibility_scope;
#[cfg(windows)]
#[path = "process/managed_job.rs"]
mod managed_job;

/// Who a process is: unique on one machine for as long as it runs, and never shared by a later process.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProcessIdentity {
    pub pid: u32,
    /// The creation time the operating system reports, in its own units (100 ns since 1601 on Windows).
    pub creation_time: u64,
    /// The image the process was started from, as the operating system reports it.
    pub image: PathBuf,
}

#[derive(Debug, Error)]
pub enum ProcessError {
    #[error("launching emulators is only implemented on Windows")]
    Unsupported,
    #[error("cannot start the emulator: {0}")]
    Spawn(io::Error),
    #[error("cannot examine the process: {0}")]
    Query(io::Error),
}

/// What became of a recorded process when it was looked for again.
#[derive(Debug)]
pub enum Reattached {
    /// The very process that was started, still running.
    Running(ProcessHandle),
    /// Nothing with that identity exists any more. Its exit code cannot be known.
    Gone,
    /// The operating system would not say, for example because access was denied.
    Unknown(String),
}

/// How a process ended, if it has.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WaitOutcome {
    Running,
    Exited(i64),
}

/// What to start. The program is always a checked executable, and arguments are passed as a vector: no
/// shell ever parses them.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SpawnRequest {
    pub program: PathBuf,
    pub args: Vec<OsString>,
    pub working_dir: PathBuf,
    /// Gives the process a QMP channel on its standard input and output, which only this agent holds.
    pub qmp_stdio: bool,
}

pub use crate::qmp::QmpChannel;
#[cfg(all(windows, test))]
pub(crate) use platform::spawn_scoped_managed;
pub(crate) use platform::{
    ManagedJob, cleanup_dry_run, managed_boot_marker, managed_uptime, reopen_managed_job,
    spawn_dry_run, spawn_managed_job,
};
pub use platform::{
    ProcessHandle, close_windows, managed_window_ready, reattach, spawn, spawn_managed,
};
pub(crate) use platform::{foreground, foreground_virtualbox};

#[derive(Clone, Copy)]
pub(crate) enum WindowKind<'a> {
    Box86(&'a str),
    Qemu,
    #[cfg(windows)]
    VirtualBox,
}

/// Whether this build can launch emulators at all.
pub const fn supported() -> bool {
    cfg!(windows)
}

/// Waits a little at a time, so that a stopping agent is never held up by a running emulator.
pub const WAIT_SLICE: Duration = Duration::from_secs(2);

fn same_image(left: &Path, right: &Path) -> bool {
    let normalize = |path: &Path| {
        let text = path.to_string_lossy().replace('/', "\\");
        let text = text.strip_prefix(r"\\?\").unwrap_or(&text).to_owned();
        text.to_lowercase()
    };
    normalize(left) == normalize(right)
}

#[cfg(windows)]
mod platform {
    use std::ffi::OsString;
    use std::io;
    use std::os::windows::io::IntoRawHandle;
    use std::os::windows::process::CommandExt;
    use std::path::{Path, PathBuf};
    use std::process::{Command, Stdio};
    use std::time::{Duration, Instant};

    use windows_sys::Win32::Foundation::{
        CloseHandle, ERROR_INVALID_PARAMETER, FILETIME, HANDLE, HWND, LPARAM, WAIT_OBJECT_0,
        WAIT_TIMEOUT,
    };
    use windows_sys::Win32::System::JobObjects::IsProcessInJob;
    use windows_sys::Win32::System::SystemInformation::GetTickCount64;
    use windows_sys::Win32::System::Threading::{
        CREATE_NEW_PROCESS_GROUP, CREATE_NO_WINDOW, GetExitCodeProcess, GetProcessTimes,
        OpenProcess, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SYNCHRONIZE,
        PROCESS_TERMINATE, QueryFullProcessImageNameW, TerminateProcess, WaitForSingleObject,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GW_OWNER, GetWindow, GetWindowThreadProcessId, IsWindowVisible, PostMessageW,
        WM_CLOSE,
    };

    pub(crate) use super::managed_job::Job as ManagedJob;
    use super::{
        ProcessError, ProcessIdentity, QmpChannel, Reattached, SpawnRequest, WaitOutcome,
        same_image,
    };

    /// An open handle to a process. Holding it keeps the PID from being given to anything else.
    #[derive(Debug)]
    pub struct ProcessHandle {
        handle: HANDLE,
        identity: ProcessIdentity,
        job: Option<ManagedJob>,
    }

    // A process handle can be used from any thread, and every call made on it here is thread safe.
    unsafe impl Send for ProcessHandle {}
    unsafe impl Sync for ProcessHandle {}

    impl Drop for ProcessHandle {
        fn drop(&mut self) {
            unsafe { CloseHandle(self.handle) };
        }
    }

    fn creation_time(handle: HANDLE) -> io::Result<u64> {
        let zero = FILETIME {
            dwLowDateTime: 0,
            dwHighDateTime: 0,
        };
        let (mut created, mut exited, mut kernel, mut user) = (zero, zero, zero, zero);
        let ok =
            unsafe { GetProcessTimes(handle, &mut created, &mut exited, &mut kernel, &mut user) };
        if ok == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok((u64::from(created.dwHighDateTime) << 32) | u64::from(created.dwLowDateTime))
    }

    fn image_path(handle: HANDLE) -> io::Result<PathBuf> {
        let mut buffer = vec![0u16; 32_768];
        let mut length = buffer.len() as u32;
        let ok = unsafe {
            QueryFullProcessImageNameW(handle, PROCESS_NAME_WIN32, buffer.as_mut_ptr(), &mut length)
        };
        if ok == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(PathBuf::from(String::from_utf16_lossy(
            &buffer[..length as usize],
        )))
    }

    impl ProcessHandle {
        fn from_raw(handle: HANDLE, pid: u32) -> io::Result<Self> {
            let mut this = Self {
                handle,
                identity: ProcessIdentity {
                    pid,
                    creation_time: 0,
                    image: PathBuf::new(),
                },
                job: None,
            };
            this.identity.creation_time = creation_time(handle)?;
            this.identity.image = image_path(handle)?;
            Ok(this)
        }

        pub fn identity(&self) -> &ProcessIdentity {
            &self.identity
        }

        /// Waits at most `timeout` for the process to end.
        pub fn wait(&self, timeout: Duration) -> io::Result<WaitOutcome> {
            let start = Instant::now();
            let millis = u32::try_from(timeout.as_millis()).unwrap_or(u32::MAX - 1);
            match unsafe { WaitForSingleObject(self.handle, millis) } {
                WAIT_OBJECT_0 => {
                    if let Some(job) = &self.job {
                        while !job.is_empty()? {
                            let remaining = timeout.saturating_sub(start.elapsed());
                            if remaining.is_zero() {
                                return Ok(WaitOutcome::Running);
                            }
                            std::thread::sleep(remaining.min(Duration::from_millis(50)));
                        }
                    }
                    let mut code = 0u32;
                    if unsafe { GetExitCodeProcess(self.handle, &mut code) } == 0 {
                        return Err(io::Error::last_os_error());
                    }
                    Ok(WaitOutcome::Exited(i64::from(code)))
                }
                WAIT_TIMEOUT => Ok(WaitOutcome::Running),
                _ => Err(io::Error::last_os_error()),
            }
        }

        /// Whether it is still running, without waiting.
        /// A process can exit with code 259, which is also what "still active" reads as, so only the
        /// handle's own state is conclusive.
        pub fn poll(&self) -> io::Result<WaitOutcome> {
            self.wait(Duration::ZERO)
        }

        /// Ends the process at once. Through this handle, so it can only ever be this process.
        pub fn terminate(&self, exit_code: u32) -> io::Result<()> {
            if let Some(job) = &self.job {
                return job.terminate(exit_code);
            }
            if unsafe { TerminateProcess(self.handle, exit_code) } == 0 {
                let error = io::Error::last_os_error();
                // Access is denied to a process that has already exited.
                if matches!(self.poll(), Ok(WaitOutcome::Exited(_))) {
                    return Ok(());
                }
                return Err(error);
            }
            Ok(())
        }

        pub(crate) fn attach_job(mut self, job: ManagedJob) -> io::Result<Self> {
            let mut member = 0;
            if unsafe { IsProcessInJob(self.handle, job.handle(), &mut member) } == 0 {
                return Err(io::Error::last_os_error());
            }
            if member == 0 {
                return Err(io::Error::other(
                    "Recorded emulator is not in its Windows Job",
                ));
            }
            self.job = Some(job);
            Ok(self)
        }
    }

    /// Starts the program directly, with no shell, in its own process group and with no console window, so
    /// that a Ctrl+C meant for the agent never reaches a VM.
    pub fn spawn(
        request: &SpawnRequest,
    ) -> Result<(ProcessHandle, Option<QmpChannel>), ProcessError> {
        spawn_inner(request, false)
    }

    pub fn spawn_managed(
        request: &SpawnRequest,
    ) -> Result<(ProcessHandle, Option<QmpChannel>), ProcessError> {
        spawn_inner(request, true)
    }

    pub(crate) fn spawn_managed_job(
        request: &SpawnRequest,
        id: uuid::Uuid,
    ) -> Result<(ProcessHandle, Option<QmpChannel>), ProcessError> {
        spawn_scoped_managed(request, id, None)
    }

    pub(crate) fn spawn_scoped_managed(
        request: &SpawnRequest,
        id: uuid::Uuid,
        scope: Option<&super::compatibility_scope::Scope>,
    ) -> Result<(ProcessHandle, Option<QmpChannel>), ProcessError> {
        let system = managed_search_path()?;
        let (mut primary, job) = super::managed_job::spawn(
            request,
            id,
            &system,
            QT_OVERRIDES,
            scope,
            ProcessHandle::from_raw,
        )
        .map_err(ProcessError::Spawn)?;
        primary.job = Some(job);
        Ok((primary, None))
    }

    pub(crate) fn spawn_dry_run(
        request: &SpawnRequest,
        job_id: uuid::Uuid,
        profile_id: uuid::Uuid,
        payload: &Path,
    ) -> Result<(ProcessHandle, Option<QmpChannel>), ProcessError> {
        let scope =
            super::compatibility_scope::Scope::create(profile_id, &request.working_dir, payload)
                .map_err(ProcessError::Spawn)?;
        spawn_scoped_managed(request, job_id, Some(&scope))
    }

    pub(crate) fn cleanup_dry_run(id: uuid::Uuid, payload: Option<&Path>) -> io::Result<()> {
        super::compatibility_scope::cleanup(id, payload)
    }

    pub(crate) fn reopen_managed_job(id: uuid::Uuid) -> io::Result<Option<ManagedJob>> {
        ManagedJob::reopen(id)
    }

    pub(crate) fn managed_uptime() -> Option<u64> {
        Some(unsafe { GetTickCount64() })
    }

    pub(crate) fn managed_boot_marker() -> Option<String> {
        use crate::virtualbox::{CommandRunner, ProcessRunner};
        use std::ffi::OsStr;
        use std::sync::OnceLock;
        static BOOT: OnceLock<Option<String>> = OnceLock::new();
        BOOT.get_or_init(|| {
            let system = PathBuf::from(std::env::var_os("SystemRoot")?);
            if !system.is_absolute() {
                return None;
            }
            let runner = ProcessRunner {
                program: system.join(r"System32\WindowsPowerShell\v1.0\powershell.exe"),
                max_output_bytes: 128,
            };
            let arguments = [
                "-NoLogo",
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                "$ErrorActionPreference='Stop'; \
                 $event=Get-WinEvent -FilterHashtable @{LogName='System';ProviderName='Microsoft-Windows-Kernel-General';Id=12} -MaxEvents 1; \
                 '{0}/{1}' -f $event.RecordId,$event.TimeCreated.ToFileTimeUtc()",
            ];
            let output = runner.run(&arguments.map(OsStr::new), Duration::from_secs(3)).ok()?;
            let observed = output.stdout.trim();
            let (record, time) = observed.split_once('/')?;
            (output.success && record.parse::<u64>().ok()? > 0 && time.parse::<u64>().ok()? > 0)
                .then(|| observed.to_owned())
        }).clone()
    }

    fn vm_window(
        pids: &[u32],
        kind: super::WindowKind<'_>,
        for_activation: bool,
    ) -> Option<(HWND, u32)> {
        use windows_sys::Win32::Foundation::{HWND, LPARAM};
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            GWL_STYLE, GetClassNameW, GetWindowLongW, GetWindowTextW, WS_DISABLED,
        };
        use windows_sys::core::BOOL;
        struct Find<'a> {
            pids: &'a [u32],
            kind: super::WindowKind<'a>,
            for_activation: bool,
            window: Option<(HWND, u32)>,
            ambiguous: bool,
        }
        unsafe extern "system" fn inspect(window: HWND, data: LPARAM) -> BOOL {
            // EnumWindows calls synchronously, with the live Find value passed below.
            let find = unsafe { &mut *(data as *mut Find<'_>) };
            let mut pid = 0;
            unsafe { GetWindowThreadProcessId(window, &mut pid) };
            if find.pids.contains(&pid)
                && unsafe {
                    IsWindowVisible(window) != 0
                        && (!find.for_activation || GetWindow(window, GW_OWNER).is_null())
                        && GetWindowLongW(window, GWL_STYLE) as u32 & WS_DISABLED == 0
                }
            {
                let mut title = [0u16; 512];
                let len = unsafe { GetWindowTextW(window, title.as_mut_ptr(), title.len() as i32) };
                let title = String::from_utf16_lossy(&title[..len.max(0) as usize]);
                let mut class = [0u16; 128];
                let len = unsafe { GetClassNameW(window, class.as_mut_ptr(), class.len() as i32) };
                let class = String::from_utf16_lossy(&class[..len.max(0) as usize]);
                let matches = match find.kind {
                    super::WindowKind::Box86(name) => title
                        .strip_prefix(name)
                        .is_some_and(|suffix| suffix.starts_with(" - 86Box ")),
                    super::WindowKind::Qemu => {
                        !title.is_empty()
                            && matches!(class.as_str(), "SDL_app" | "gdkWindowToplevel")
                    }
                    super::WindowKind::VirtualBox => {
                        title.ends_with(" - Oracle VirtualBox")
                            || title.ends_with(" - Oracle VM VirtualBox")
                    }
                };
                if matches {
                    find.ambiguous |= find.window.is_some();
                    find.window = Some((window, pid));
                }
            }
            1
        }
        let mut find = Find {
            pids,
            kind,
            for_activation,
            window: None,
            ambiguous: false,
        };
        unsafe { EnumWindows(Some(inspect), (&mut find as *mut Find<'_>) as LPARAM) };
        if for_activation && find.ambiguous {
            None
        } else {
            find.window
        }
    }

    pub fn managed_window_ready(process: &ProcessHandle, vm_name: &str) -> bool {
        vm_window(
            &[process.identity().pid],
            super::WindowKind::Box86(vm_name),
            false,
        )
        .is_some()
    }

    pub(crate) fn foreground(process: &ProcessHandle, kind: super::WindowKind<'_>, wait: Duration) {
        foreground_processes(&[process], kind, wait);
    }

    fn foreground_processes(
        processes: &[&ProcessHandle],
        kind: super::WindowKind<'_>,
        wait: Duration,
    ) {
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            FLASHW_TRAY, FLASHWINFO, FlashWindowEx, GetForegroundWindow, IsIconic, SW_RESTORE,
            SetForegroundWindow, ShowWindowAsync,
        };
        let deadline = std::time::Instant::now() + wait;
        let live_pids = || {
            processes
                .iter()
                .filter_map(|process| {
                    matches!(process.poll(), Ok(WaitOutcome::Running))
                        .then_some(process.identity.pid)
                })
                .collect::<Vec<_>>()
        };
        let target = loop {
            let pids = live_pids();
            if pids.is_empty() {
                return;
            }
            if let Some(target) = vm_window(&pids, kind, true) {
                break target;
            }
            if std::time::Instant::now() >= deadline {
                tracing::debug!(?pids, "No unambiguous VM window to activate");
                return;
            }
            std::thread::sleep(Duration::from_millis(100));
        };
        if vm_window(&live_pids(), kind, true) != Some(target) {
            return;
        }
        let (window, pid) = target;
        unsafe {
            let activation_requested = GetForegroundWindow() != window;
            if activation_requested {
                if IsIconic(window) != 0 {
                    ShowWindowAsync(window, SW_RESTORE);
                }
                SetForegroundWindow(window);
                std::thread::sleep(Duration::from_millis(120));
            }
            let activated = GetForegroundWindow() == window;
            let flashed = if !activated && vm_window(&live_pids(), kind, true) == Some(target) {
                FlashWindowEx(&FLASHWINFO {
                    cbSize: std::mem::size_of::<FLASHWINFO>() as u32,
                    hwnd: window,
                    dwFlags: FLASHW_TRAY,
                    uCount: 3,
                    dwTimeout: 0,
                });
                true
            } else {
                false
            };
            tracing::info!(
                pid,
                activation_requested,
                activated,
                taskbar_flash_requested = flashed,
                "VM foreground attempt finished"
            );
        }
    }

    pub(crate) fn foreground_virtualbox(
        vboxmanage: &Path,
        uuid: uuid::Uuid,
        requested_at: std::time::SystemTime,
    ) {
        use crate::virtualbox::{CommandRunner, ProcessRunner};
        use std::ffi::OsStr;
        use windows_sys::Win32::Foundation::LocalFree;
        use windows_sys::Win32::UI::Shell::CommandLineToArgvW;
        let Some(system) = std::env::var_os("SystemRoot")
            .map(std::path::PathBuf::from)
            .filter(|path| path.is_absolute())
        else {
            return;
        };
        let expected = vboxmanage.with_file_name("VirtualBoxVM.exe");
        let Ok(since_epoch) = requested_at.duration_since(std::time::UNIX_EPOCH) else {
            return;
        };
        let Ok(earliest) = u64::try_from(since_epoch.as_nanos() / 100 + 116_444_736_000_000_000)
        else {
            return;
        };
        // VBoxManage is only the short-lived controller. The GUI is a separate process whose
        // Win32_Process command line identifies the exact UUID passed with --startvm.
        // Nothing from the VM or server is interpolated into this fixed local query.
        let runner = ProcessRunner {
            program: system.join(r"System32\WindowsPowerShell\v1.0\powershell.exe"),
            max_output_bytes: 32 * 1024,
        };
        let args = [
            "-NoLogo",
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            "$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[Text.Encoding]::UTF8; \
             ConvertTo-Json -Compress -InputObject @(Get-CimInstance -ClassName Win32_Process \
             -Filter 'Name = ''VirtualBoxVM.exe''' | Select-Object -First 65 ProcessId,CommandLine,\
             @{Name='Created';Expression={$_.CreationDate.ToFileTimeUtc()}})",
        ];
        let args = args.map(OsStr::new);
        let find = || {
            #[derive(serde::Deserialize)]
            #[serde(rename_all = "PascalCase")]
            struct Gui {
                process_id: u32,
                command_line: Option<String>,
                created: u64,
            }
            let output = runner.run(&args, Duration::from_secs(3)).ok()?;
            if !output.success {
                return None;
            }
            let rows: Vec<Gui> = serde_json::from_str(&output.stdout).ok()?;
            if rows.len() > 64 {
                return None;
            }
            let candidates = rows
                .into_iter()
                .filter_map(|row| {
                    let raw: Vec<u16> = row.command_line?.encode_utf16().chain([0]).collect();
                    let mut count = 0;
                    let argv = unsafe { CommandLineToArgvW(raw.as_ptr(), &mut count) };
                    if argv.is_null() {
                        return None;
                    }
                    let arguments: &[windows_sys::core::PWSTR] =
                        unsafe { std::slice::from_raw_parts(argv, count.max(0) as usize) };
                    let text = |ptr: windows_sys::core::PWSTR| {
                        let mut n = 0;
                        // Shell returns NUL-terminated arguments in one allocated block.
                        while unsafe { *ptr.add(n) } != 0 {
                            n += 1;
                        }
                        String::from_utf16_lossy(unsafe { std::slice::from_raw_parts(ptr, n) })
                    };
                    let matching = arguments.windows(2).any(|p| {
                        text(p[0]) == "--startvm"
                            && uuid::Uuid::parse_str(&text(p[1])).ok() == Some(uuid)
                    });
                    unsafe { LocalFree(argv.cast()) };
                    if !matching {
                        return None;
                    }
                    let raw = unsafe {
                        OpenProcess(
                            PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE,
                            0,
                            row.process_id,
                        )
                    };
                    if raw.is_null() {
                        return None;
                    }
                    let process = ProcessHandle::from_raw(raw, row.process_id).ok()?;
                    // CIM rounds the native FILETIME to microseconds. A reused PID is not the queried process.
                    (process.identity.creation_time >= earliest
                        && process.identity.creation_time / 10 == row.created / 10
                        && same_image(&process.identity.image, &expected))
                    .then_some(process)
                })
                .collect::<Vec<_>>();
            (!candidates.is_empty()).then_some(candidates)
        };
        if let Some(processes) = find() {
            // VirtualBox's hardening helpers may share the image and UUID. Only the unique
            // eligible VM window across those processes can be activated.
            foreground_processes(
                &processes.iter().collect::<Vec<_>>(),
                super::WindowKind::VirtualBox,
                Duration::from_secs(3),
            );
        } else {
            tracing::debug!(%uuid, "No uniquely identified VirtualBox GUI to activate");
        }
    }
    const QT_OVERRIDES: &[&str] = &[
        "QT_PLUGIN_PATH",
        "QT_QPA_PLATFORM_PLUGIN_PATH",
        "QT_QPA_PLATFORMTHEME",
        "QT_QPA_PLATFORM",
        "QT_STYLE_OVERRIDE",
    ];

    fn managed_search_path() -> Result<OsString, ProcessError> {
        let system = std::env::var_os("SystemRoot")
            .map(std::path::PathBuf::from)
            .filter(|root| root.is_absolute())
            .ok_or_else(|| {
                ProcessError::Spawn(std::io::Error::other(
                    "Windows system directory is unavailable",
                ))
            })?;
        std::env::join_paths([system.join("System32"), system])
            .map_err(|e| ProcessError::Spawn(std::io::Error::other(e)))
    }

    fn spawn_inner(
        request: &SpawnRequest,
        managed: bool,
    ) -> Result<(ProcessHandle, Option<QmpChannel>), ProcessError> {
        let mut command = Command::new(&request.program);
        if managed {
            command.env("PATH", managed_search_path()?);
            for variable in QT_OVERRIDES {
                command.env_remove(variable);
            }
        }
        command
            .args(&request.args)
            .current_dir(&request.working_dir)
            .stderr(Stdio::null())
            .creation_flags(CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW);
        if request.qmp_stdio {
            command.stdin(Stdio::piped()).stdout(Stdio::piped());
        } else {
            command.stdin(Stdio::null()).stdout(Stdio::null());
        }
        let mut child = command.spawn().map_err(ProcessError::Spawn)?;
        let pid = child.id();
        let channel = match (child.stdin.take(), child.stdout.take()) {
            (Some(input), Some(output)) => Some(QmpChannel::start(input, output)),
            _ => None,
        };
        let raw = child.into_raw_handle();
        let handle = ProcessHandle::from_raw(raw, pid).map_err(ProcessError::Query)?;
        if let Some(channel) = &channel
            && let Err(message) = channel.negotiate()
        {
            tracing::warn!(pid, %message, "QEMU's monitor did not answer; graceful stop is unavailable");
            return Ok((handle, None));
        }
        Ok((handle, channel))
    }

    /// Opens the process recorded as `identity`, and only if it is the same one: same creation time, same
    /// executable. A different process holding a reused PID is reported as gone, and never touched.
    pub fn reattach(identity: &ProcessIdentity) -> Reattached {
        let access = PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE | PROCESS_TERMINATE;
        let handle = unsafe { OpenProcess(access, 0, identity.pid) };
        if handle.is_null() {
            let error = io::Error::last_os_error();
            return if error.raw_os_error() == Some(ERROR_INVALID_PARAMETER as i32) {
                Reattached::Gone
            } else {
                Reattached::Unknown(format!("Cannot open process {}: {error}", identity.pid))
            };
        }
        // An exited process can still be named by a live handle, but its image may no longer be readable.
        if unsafe { WaitForSingleObject(handle, 0) } == WAIT_OBJECT_0 {
            unsafe { CloseHandle(handle) };
            return Reattached::Gone;
        }
        let opened = match ProcessHandle::from_raw(handle, identity.pid) {
            Ok(opened) => opened,
            Err(error) => {
                return Reattached::Unknown(format!(
                    "Cannot examine process {}: {error}",
                    identity.pid
                ));
            }
        };
        if opened.identity.creation_time != identity.creation_time
            || !same_image(&opened.identity.image, &identity.image)
        {
            return Reattached::Gone;
        }
        match opened.poll() {
            Ok(super::WaitOutcome::Running) => Reattached::Running(opened),
            Ok(super::WaitOutcome::Exited(_)) => Reattached::Gone,
            Err(error) => Reattached::Unknown(format!("Cannot examine the process: {error}")),
        }
    }

    struct Search {
        pid: u32,
        windows: Vec<HWND>,
    }

    unsafe extern "system" fn collect(window: HWND, parameter: LPARAM) -> i32 {
        let search = unsafe { &mut *(parameter as *mut Search) };
        let mut owner_pid = 0u32;
        unsafe { GetWindowThreadProcessId(window, &mut owner_pid) };
        let top_level = unsafe { GetWindow(window, GW_OWNER) }.is_null();
        if owner_pid == search.pid && top_level && unsafe { IsWindowVisible(window) } != 0 {
            search.windows.push(window);
        }
        1
    }

    /// Asks the process's visible top-level windows to close, as clicking their close button would. Only
    /// windows of this exact process, through its verified handle. Returns how many were asked.
    pub fn close_windows(process: &ProcessHandle) -> usize {
        let mut search = Search {
            pid: process.identity.pid,
            windows: Vec::new(),
        };
        unsafe { EnumWindows(Some(collect), &mut search as *mut Search as LPARAM) };
        // The windows belong to the process the handle names only while it runs.
        if !matches!(process.poll(), Ok(WaitOutcome::Running)) {
            return 0;
        }
        search
            .windows
            .iter()
            .filter(|window| unsafe { PostMessageW(**window, WM_CLOSE, 0, 0) } != 0)
            .count()
    }
}

#[cfg(not(windows))]
mod platform {
    use std::io;
    use std::path::Path;
    use std::time::Duration;

    use super::{ProcessError, ProcessIdentity, QmpChannel, Reattached, SpawnRequest, WaitOutcome};

    #[derive(Debug)]
    pub(crate) struct ManagedJob;
    impl ManagedJob {
        pub(crate) fn is_empty(&self) -> io::Result<bool> {
            Err(io::ErrorKind::Unsupported.into())
        }
        pub(crate) fn terminate(&self, _code: u32) -> io::Result<()> {
            Err(io::ErrorKind::Unsupported.into())
        }
    }

    #[derive(Debug)]
    pub struct ProcessHandle {
        identity: ProcessIdentity,
    }

    impl ProcessHandle {
        pub fn identity(&self) -> &ProcessIdentity {
            &self.identity
        }
        pub fn wait(&self, _timeout: Duration) -> io::Result<WaitOutcome> {
            Err(io::Error::from(io::ErrorKind::Unsupported))
        }
        pub fn poll(&self) -> io::Result<WaitOutcome> {
            Err(io::Error::from(io::ErrorKind::Unsupported))
        }
        pub fn terminate(&self, _exit_code: u32) -> io::Result<()> {
            Err(io::Error::from(io::ErrorKind::Unsupported))
        }
        pub(crate) fn attach_job(self, _job: ManagedJob) -> io::Result<Self> {
            Err(io::ErrorKind::Unsupported.into())
        }
    }

    pub fn spawn(
        _request: &SpawnRequest,
    ) -> Result<(ProcessHandle, Option<QmpChannel>), ProcessError> {
        Err(ProcessError::Unsupported)
    }

    pub fn spawn_managed(
        request: &SpawnRequest,
    ) -> Result<(ProcessHandle, Option<QmpChannel>), ProcessError> {
        spawn(request)
    }
    pub(crate) fn spawn_managed_job(
        _request: &SpawnRequest,
        _id: uuid::Uuid,
    ) -> Result<(ProcessHandle, Option<QmpChannel>), ProcessError> {
        Err(ProcessError::Unsupported)
    }
    pub(crate) fn spawn_dry_run(
        _request: &SpawnRequest,
        _job_id: uuid::Uuid,
        _profile_id: uuid::Uuid,
        _payload: &Path,
    ) -> Result<(ProcessHandle, Option<QmpChannel>), ProcessError> {
        Err(ProcessError::Unsupported)
    }
    pub(crate) fn cleanup_dry_run(_id: uuid::Uuid, _payload: Option<&Path>) -> io::Result<()> {
        Err(io::ErrorKind::Unsupported.into())
    }
    pub(crate) fn reopen_managed_job(_id: uuid::Uuid) -> io::Result<Option<ManagedJob>> {
        Err(io::ErrorKind::Unsupported.into())
    }
    pub(crate) fn managed_uptime() -> Option<u64> {
        None
    }

    pub(crate) fn managed_boot_marker() -> Option<String> {
        None
    }
    pub fn managed_window_ready(_process: &ProcessHandle, _vm_name: &str) -> bool {
        false
    }

    pub(crate) fn foreground(
        _process: &ProcessHandle,
        kind: super::WindowKind<'_>,
        _wait: Duration,
    ) {
        if let super::WindowKind::Box86(name) = kind {
            let _ = name;
        }
    }
    pub(crate) fn foreground_virtualbox(
        _vboxmanage: &std::path::Path,
        _uuid: uuid::Uuid,
        _requested_at: std::time::SystemTime,
    ) {
    }

    pub fn reattach(_identity: &ProcessIdentity) -> Reattached {
        Reattached::Unknown("Launching is only implemented on Windows".to_owned())
    }

    pub fn close_windows(_process: &ProcessHandle) -> usize {
        0
    }
}

#[cfg(test)]
mod tests {
    use super::same_image;
    use std::path::Path;

    #[test]
    fn images_compare_without_case_or_verbatim_prefix() {
        assert!(same_image(
            Path::new(r"\\?\C:\Emu\86Box.exe"),
            Path::new(r"c:\emu\86box.EXE")
        ));
        assert!(!same_image(
            Path::new(r"C:\Emu\86Box.exe"),
            Path::new(r"C:\Other\86Box.exe")
        ));
    }

    #[cfg(windows)]
    #[test]
    fn volatile_job_survives_agent_handle_loss_and_waits_for_descendants() {
        use super::{Reattached, SpawnRequest, WaitOutcome, reopen_managed_job, spawn_managed_job};
        use std::path::PathBuf;
        use std::time::{Duration, Instant};
        let temp = tempfile::tempdir().unwrap();
        let parent = temp.path().join("parent script.ps1");
        let child = temp.path().join("child script.ps1");
        std::fs::write(
            &parent,
            "$arg = '-NoProfile -File \"' + (Join-Path $PSScriptRoot 'child script.ps1') + '\"'\n\
             Start-Process powershell.exe -ArgumentList $arg -WindowStyle Hidden | Out-Null\n\
             while (-not (Test-Path (Join-Path $PSScriptRoot 'parent-exit'))) { Start-Sleep -Milliseconds 25 }",
        )
        .unwrap();
        std::fs::write(
            &child,
            "Set-Content -LiteralPath (Join-Path $PSScriptRoot 'child-ready') -Value $PID\n\
             while (-not (Test-Path (Join-Path $PSScriptRoot 'child-exit'))) { Start-Sleep -Milliseconds 25 }",
        )
        .unwrap();
        let powershell = PathBuf::from(std::env::var_os("SystemRoot").unwrap())
            .join(r"System32\WindowsPowerShell\v1.0\powershell.exe");
        let id = uuid::Uuid::new_v4();
        let (root, _) = spawn_managed_job(
            &SpawnRequest {
                program: powershell,
                args: vec!["-NoProfile".into(), "-File".into(), parent.into_os_string()],
                working_dir: temp.path().to_owned(),
                qmp_stdio: false,
            },
            id,
        )
        .unwrap();
        let deadline = Instant::now() + Duration::from_secs(10);
        while !temp.path().join("child-ready").is_file() {
            assert!(Instant::now() < deadline, "The descendant did not start");
            assert_eq!(root.poll().unwrap(), WaitOutcome::Running);
            std::thread::sleep(Duration::from_millis(20));
        }
        let identity = root.identity().clone();
        drop(root);
        let recovered_job = reopen_managed_job(id)
            .unwrap()
            .expect("Job held by the live emulator");
        let Reattached::Running(root) = super::reattach(&identity) else {
            panic!("Emulator did not survive loss of the original Agent handles");
        };
        let root = root.attach_job(recovered_job).unwrap();
        std::fs::write(temp.path().join("parent-exit"), "").unwrap();
        let deadline = Instant::now() + Duration::from_secs(10);
        loop {
            if matches!(super::reattach(&identity), Reattached::Gone) {
                break;
            }
            assert!(
                Instant::now() < deadline,
                "The parent emulator did not exit"
            );
            std::thread::sleep(Duration::from_millis(20));
        }
        assert_eq!(root.poll().unwrap(), WaitOutcome::Running);
        root.terminate(1).unwrap();
        assert_eq!(
            root.wait(Duration::from_secs(10)).unwrap(),
            WaitOutcome::Exited(0)
        );
    }
}
