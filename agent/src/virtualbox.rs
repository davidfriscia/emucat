//! Finds the virtual machines registered with the local VirtualBox installation, through `VBoxManage`.
//!
//! Unlike 86Box and QEMU, VirtualBox keeps its own list of machines, so nothing here scans a directory:
//! every VM `VBoxManage list vms` shows the account running the agent is reported, and that is all the
//! access control there is. See decision 0044.
//!
//! Discovery is strictly read-only: only `--version`, `list vms` and `showvminfo <uuid> --machinereadable`
//! are run for it. Registered machines (decision 0045) are also watched with `list runningvms`, exported
//! with `export <uuid>`, and started and stopped with `startvm` and `controlvm`; those commands are
//! built here too, so that nothing else ever composes a VBoxManage command line. The executable is started
//! directly with an argument vector, never through a shell, and a VM is always named by the UUID
//! VirtualBox gave it, never by its display name. Each command has a time limit and a limit on how much of
//! its output is read, so a slow or wedged VirtualBox cannot pile up processes or stall the agent.
//!
//! What is reported is deliberately small: identity, guest OS type, state and a few numbers. No path
//! VirtualBox prints, such as the settings file, disk images or shared folders, ever leaves this module.

use std::collections::{HashMap, HashSet};
use std::ffi::OsStr;
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use time::OffsetDateTime;
use time::format_description::well_known::Rfc3339;
use uuid::Uuid;

/// Most machines one report lists. Mirrors `VIRTUALBOX_MAX_VMS` in `@emucat/contracts`.
pub const VIRTUALBOX_MAX_VMS: usize = 128;
/// Display names are cut to this many characters. The UUID, not the name, identifies a machine.
pub const VIRTUALBOX_NAME_MAX_CHARS: usize = 128;
pub const VIRTUALBOX_OS_TYPE_MAX_CHARS: usize = 64;
pub const VIRTUALBOX_RAW_STATE_MAX_CHARS: usize = 32;
pub const VIRTUALBOX_VERSION_MAX_CHARS: usize = 64;

/// The name `VBoxManage` gives a machine whose settings it cannot read.
const INACCESSIBLE_NAME: &str = "<inaccessible>";

/// Where `VBoxManage` is. Configured, never assumed: the agent has no built-in path.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VirtualBoxConfig {
    pub vboxmanage: PathBuf,
}

/// How registered machines are exported and watched (decision 0045). Mirrors the intervals in
/// `@emucat/contracts`; tests shorten them.
#[derive(Debug, Clone)]
pub struct VirtualBoxSettings {
    pub config: VirtualBoxConfig,
    /// For every command but an export.
    pub command_timeout: Duration,
    /// An export copies every disk of the machine, so it may take hours. It is cancelled, never cut short.
    pub export_timeout: Duration,
    /// An import copies every disk of an OVA into a new machine (decision 0046). As long as an export may take.
    pub import_timeout: Duration,
    pub max_output_bytes: usize,
    /// How often `list runningvms` runs, and how often an active machine is inspected.
    pub active_poll: Duration,
    /// How often a machine that is not active is inspected.
    pub inactive_poll: Duration,
    /// After a command, how often the machine it named is inspected, and for how long.
    pub reconcile_poll: Duration,
    pub reconcile_window: Duration,
}

impl VirtualBoxSettings {
    pub fn new(config: VirtualBoxConfig) -> Self {
        Self {
            config,
            command_timeout: Duration::from_secs(30),
            export_timeout: Duration::from_secs(12 * 60 * 60),
            import_timeout: Duration::from_secs(12 * 60 * 60),
            max_output_bytes: 1024 * 1024,
            active_poll: Duration::from_secs(15),
            inactive_poll: Duration::from_secs(60),
            reconcile_poll: Duration::from_secs(2),
            reconcile_window: Duration::from_secs(120),
        }
    }

    pub fn runner(&self) -> ProcessRunner {
        ProcessRunner {
            program: self.config.vboxmanage.clone(),
            max_output_bytes: self.max_output_bytes,
        }
    }
}

/// Bounds on the work of one discovery, whatever VirtualBox does.
#[derive(Debug, Clone, Copy)]
pub struct VirtualBoxLimits {
    /// How long any one command may run before it is killed.
    pub command_timeout: Duration,
    /// When this has passed, machines not yet inspected are reported as such.
    pub time_budget: Duration,
    pub max_vms: usize,
    /// How much of a command's standard output is read. The rest is discarded.
    pub max_output_bytes: usize,
}

impl Default for VirtualBoxLimits {
    fn default() -> Self {
        Self {
            command_timeout: Duration::from_secs(10),
            time_budget: Duration::from_secs(20),
            max_vms: VIRTUALBOX_MAX_VMS,
            max_output_bytes: 1024 * 1024,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum VirtualBoxStatus {
    Ok,
    NotConfigured,
    /// The configured `VBoxManage` does not exist, is not a file, or cannot be started.
    ExecutableMissing,
    /// `--version` printed something that is not a VirtualBox version.
    UnrecognizedVersion,
    /// `list vms` printed lines, none of which describes a machine.
    UnrecognizedOutput,
    /// A command ended with an error.
    CommandFailed,
    /// A command did not finish in time, and was killed.
    Timeout,
}

/// A machine's state, grouped into what EmuCat needs to tell apart. The state VirtualBox itself
/// reported is kept beside it, so that nothing is lost when a newer VirtualBox has a state this does
/// not know.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum VirtualBoxVmState {
    PoweredOff,
    Running,
    Paused,
    Saved,
    Starting,
    Stopping,
    Aborted,
    /// Guru meditation: the VM has stopped on an error and needs to be powered off.
    Stuck,
    /// Taking, restoring or deleting a snapshot, or another transient operation.
    Busy,
    Inaccessible,
    Unknown,
}

impl VirtualBoxVmState {
    /// Maps a `VMState` from `showvminfo --machinereadable`. Anything unknown is `Unknown`.
    pub fn from_machine_readable(value: &str) -> Self {
        match value {
            "poweroff" | "teleported" => Self::PoweredOff,
            "running"
            | "teleporting"
            | "livesnapshotting"
            | "onlinesnapshotting"
            | "deletingsnapshotlive" => Self::Running,
            "paused" | "teleportingpausedvm" | "deletingsnapshotlivepaused" => Self::Paused,
            "saved" | "aborted-saved" => Self::Saved,
            "starting" | "restoring" | "teleportingin" => Self::Starting,
            "stopping" | "saving" => Self::Stopping,
            "aborted" => Self::Aborted,
            "gurumeditation" | "stuck" => Self::Stuck,
            "settingup" | "snapshotting" | "restoringsnapshot" | "deletingsnapshot" => Self::Busy,
            _ => Self::Unknown,
        }
    }
}

/// Why a machine that was listed could not be described.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum VirtualBoxVmError {
    /// `showvminfo` ended with an error.
    InspectionFailed,
    /// `showvminfo` did not finish in time.
    Timeout,
    /// Unregistered since it was listed.
    Vanished,
    /// The time budget ran out before its turn.
    NotInspected,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VirtualBoxVm {
    /// The machine's identity. Always lowercase and hyphenated.
    pub uuid: Uuid,
    /// VirtualBox's display name, free of control characters and bounded. For display only.
    pub name: String,
    /// The guest OS type as VirtualBox describes it, such as `Windows 7 (32-bit)`.
    pub os_type: Option<String>,
    pub state: VirtualBoxVmState,
    /// The `VMState` VirtualBox reported, if any.
    pub raw_state: Option<String>,
    /// When the state last changed, in UTC.
    pub state_changed_at: Option<String>,
    /// Whether VirtualBox can read the machine's settings. Unknown when it could not be inspected.
    pub accessible: Option<bool>,
    pub memory_mb: Option<u32>,
    pub cpus: Option<u32>,
    pub error: Option<VirtualBoxVmError>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VirtualBoxReport {
    pub status: VirtualBoxStatus,
    /// What `VBoxManage --version` printed, such as `7.1.10r169112`.
    pub version: Option<String>,
    /// Some machines were not listed, or not inspected, because a limit was reached.
    pub truncated: bool,
    pub vms: Vec<VirtualBoxVm>,
}

impl VirtualBoxReport {
    pub fn not_configured() -> Self {
        Self::failed(VirtualBoxStatus::NotConfigured, None)
    }

    fn failed(status: VirtualBoxStatus, version: Option<String>) -> Self {
        Self {
            status,
            version,
            truncated: false,
            vms: Vec::new(),
        }
    }
}

// Running VBoxManage.

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CommandOutput {
    pub success: bool,
    pub stdout: String,
    pub stderr: String,
}

#[derive(Debug)]
pub enum RunError {
    /// The program does not exist, or is not something that can be started.
    NotFound,
    Spawn(io::Error),
    Timeout,
    /// Asked to stop. The process was killed.
    Cancelled,
}

/// Runs `VBoxManage` with the given arguments. Tests replace it with fixtures.
pub trait CommandRunner {
    fn run(&self, args: &[&OsStr], timeout: Duration) -> Result<CommandOutput, RunError>;

    /// As [`Self::run`], and ends the process as soon as `cancelled` says so.
    fn run_cancellable(
        &self,
        args: &[&OsStr],
        timeout: Duration,
        _cancelled: &dyn Fn() -> bool,
    ) -> Result<CommandOutput, RunError> {
        self.run(args, timeout)
    }
}

/// Starts a program directly, with an argument vector, a time limit and bounded output.
#[derive(Debug, Clone)]
pub struct ProcessRunner {
    pub program: PathBuf,
    pub max_output_bytes: usize,
}

/// How much of standard error is kept: enough to classify a failure, which is all it is used for.
const MAX_STDERR_BYTES: usize = 16 * 1024;
/// After the process exits, how long its pipes may stay open, held by something it started.
const PIPE_GRACE: Duration = Duration::from_secs(2);

/// Reads up to `limit` bytes, then keeps draining so that the writer never blocks on a full pipe.
fn read_bounded(mut source: impl Read, limit: usize) -> Vec<u8> {
    let mut kept = Vec::new();
    let mut buffer = [0_u8; 8192];
    loop {
        match source.read(&mut buffer) {
            Ok(0) | Err(_) => return kept,
            Ok(read) => {
                let room = limit.saturating_sub(kept.len());
                kept.extend_from_slice(&buffer[..read.min(room)]);
            }
        }
    }
}

fn spawn_reader(source: impl Read + Send + 'static, limit: usize) -> mpsc::Receiver<Vec<u8>> {
    let (sender, receiver) = mpsc::channel();
    std::thread::spawn(move || {
        let _ = sender.send(read_bounded(source, limit));
    });
    receiver
}

/// Text as `VBoxManage` wrote it. It writes UTF-8 when it can and the ANSI code page otherwise, in
/// which case a name with characters outside that code page has already lost them.
fn decode(bytes: Vec<u8>) -> String {
    match String::from_utf8(bytes) {
        Ok(text) => text,
        Err(error) => decode_ansi(error.into_bytes()),
    }
}

#[cfg(windows)]
fn decode_ansi(bytes: Vec<u8>) -> String {
    use windows_sys::Win32::Globalization::{CP_ACP, MultiByteToWideChar};
    let Ok(length) = i32::try_from(bytes.len()) else {
        return String::from_utf8_lossy(&bytes).into_owned();
    };
    if length == 0 {
        return String::new();
    }
    // SAFETY: the input pointer and length describe `bytes`; the first call only measures.
    let needed =
        unsafe { MultiByteToWideChar(CP_ACP, 0, bytes.as_ptr(), length, std::ptr::null_mut(), 0) };
    if needed <= 0 {
        return String::from_utf8_lossy(&bytes).into_owned();
    }
    let mut wide = vec![0_u16; needed as usize];
    // SAFETY: `wide` has exactly the room the first call asked for.
    let written = unsafe {
        MultiByteToWideChar(CP_ACP, 0, bytes.as_ptr(), length, wide.as_mut_ptr(), needed)
    };
    if written <= 0 {
        return String::from_utf8_lossy(&bytes).into_owned();
    }
    String::from_utf16_lossy(&wide[..written as usize])
}

#[cfg(not(windows))]
fn decode_ansi(bytes: Vec<u8>) -> String {
    String::from_utf8_lossy(&bytes).into_owned()
}

impl CommandRunner for ProcessRunner {
    fn run(&self, args: &[&OsStr], timeout: Duration) -> Result<CommandOutput, RunError> {
        self.run_cancellable(args, timeout, &|| false)
    }

    fn run_cancellable(
        &self,
        args: &[&OsStr],
        timeout: Duration,
        cancelled: &dyn Fn() -> bool,
    ) -> Result<CommandOutput, RunError> {
        if !self.program.is_file() {
            return Err(RunError::NotFound);
        }
        let mut command = Command::new(&self.program);
        command
            .args(args)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            // No console window flashes up for a command the agent runs in the background.
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            command.creation_flags(CREATE_NO_WINDOW);
        }
        let mut child = command.spawn().map_err(|error| match error.kind() {
            io::ErrorKind::NotFound | io::ErrorKind::PermissionDenied => RunError::NotFound,
            _ => RunError::Spawn(error),
        })?;
        let stdout = child
            .stdout
            .take()
            .map(|pipe| spawn_reader(pipe, self.max_output_bytes));
        let stderr = child
            .stderr
            .take()
            .map(|pipe| spawn_reader(pipe, MAX_STDERR_BYTES));

        let deadline = Instant::now() + timeout;
        let status = loop {
            match child.try_wait() {
                Ok(Some(status)) => break status,
                Ok(None) if Instant::now() >= deadline => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(RunError::Timeout);
                }
                Ok(None) if cancelled() => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(RunError::Cancelled);
                }
                Ok(None) => std::thread::sleep(Duration::from_millis(10)),
                Err(error) => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(RunError::Spawn(error));
                }
            }
        };
        let collect = |receiver: Option<mpsc::Receiver<Vec<u8>>>| {
            receiver
                .and_then(|receiver| receiver.recv_timeout(PIPE_GRACE).ok())
                .map(decode)
                .unwrap_or_default()
        };
        Ok(CommandOutput {
            success: status.success(),
            stdout: collect(stdout),
            stderr: collect(stderr),
        })
    }
}

// Reading what VBoxManage prints.

/// A display value made safe to report: no control characters, and at most `max` characters.
pub fn clean_text(raw: &str, max: usize) -> String {
    raw.chars()
        .filter(|character| !character.is_control())
        .take(max)
        .collect()
}

/// The version from `VBoxManage --version`, such as `7.1.10r169112`. Warnings printed before it, as
/// VBoxManage does when a kernel driver is missing, are passed over.
pub fn parse_version(output: &str) -> Option<String> {
    output
        .lines()
        .map(str::trim)
        .rev()
        .find(|line| is_version(line))
        .map(str::to_owned)
}

fn is_version(line: &str) -> bool {
    if line.is_empty() || line.chars().count() > VIRTUALBOX_VERSION_MAX_CHARS {
        return false;
    }
    if !line
        .chars()
        .all(|character| character.is_ascii_alphanumeric() || "._-".contains(character))
    {
        return false;
    }
    // A numeric major version, a dot, and a minor version that starts with a digit.
    let mut parts = line.split('.');
    let major = parts
        .next()
        .is_some_and(|major| !major.is_empty() && major.bytes().all(|byte| byte.is_ascii_digit()));
    let minor = parts.next().is_some_and(|minor| {
        minor
            .bytes()
            .next()
            .is_some_and(|byte| byte.is_ascii_digit())
    });
    major && minor
}

/// A UUID only in the form VirtualBox prints, with hyphens.
fn parse_uuid(text: &str) -> Option<Uuid> {
    (text.len() == 36)
        .then(|| Uuid::try_parse(text).ok())
        .flatten()
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ListedVm {
    pub uuid: Uuid,
    pub name: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct VmList {
    pub vms: Vec<ListedVm>,
    /// Lines that did not describe a machine.
    pub unrecognized: usize,
}

/// Reads `VBoxManage list vms`: one `"name" {uuid}` per line. A name may itself hold quotes or braces,
/// so the UUID is read from the end of the line and the name is whatever lies between the outer quotes.
pub fn parse_vm_list(output: &str) -> VmList {
    let mut list = VmList::default();
    let mut seen = HashSet::new();
    for line in output.lines() {
        let line = line.trim_end();
        if line.trim().is_empty() {
            continue;
        }
        let Some(vm) = parse_vm_line(line) else {
            list.unrecognized += 1;
            continue;
        };
        if seen.insert(vm.uuid) {
            list.vms.push(vm);
        }
    }
    list
}

fn parse_vm_line(line: &str) -> Option<ListedVm> {
    let rest = line.strip_prefix('"')?;
    let rest = rest.strip_suffix('}')?;
    let (name, uuid) = rest.rsplit_once(" {")?;
    let name = name.strip_suffix('"')?;
    Some(ListedVm {
        uuid: parse_uuid(uuid)?,
        name: name.to_owned(),
    })
}

/// Undoes the escaping of `showvminfo --machinereadable`, which writes `\"`, `\\` and `\n`.
fn unescape(value: &str) -> String {
    let mut result = String::with_capacity(value.len());
    let mut characters = value.chars();
    while let Some(character) = characters.next() {
        if character != '\\' {
            result.push(character);
            continue;
        }
        match characters.next() {
            Some('n') => result.push('\n'),
            Some(other) => result.push(other),
            None => result.push('\\'),
        }
    }
    result
}

/// `key="value"` or `key=value` lines. The first occurrence of a key wins: a key only ever appears
/// once, and an older VirtualBox that printed a multi-line description cannot override one with it.
pub fn parse_machine_readable(output: &str) -> HashMap<String, String> {
    let mut values = HashMap::new();
    for line in output.lines() {
        let line = line.trim_end_matches('\r');
        let Some((key, value)) = split_key_value(line) else {
            continue;
        };
        values.entry(key).or_insert(value);
    }
    values
}

fn split_key_value(line: &str) -> Option<(String, String)> {
    let (key, rest) = if let Some(quoted) = line.strip_prefix('"') {
        let end = quoted.find('"')?;
        (
            quoted[..end].to_owned(),
            quoted[end + 1..].strip_prefix('=')?,
        )
    } else {
        let (key, rest) = line.split_once('=')?;
        (key.to_owned(), rest)
    };
    if key.is_empty() {
        return None;
    }
    let value = match rest
        .strip_prefix('"')
        .and_then(|inner| inner.strip_suffix('"'))
    {
        Some(inner) => unescape(inner),
        None => rest.to_owned(),
    };
    Some((key, value))
}

/// `VMStateChangeTime`, which VirtualBox prints in UTC without saying so: `2025-07-18T05:33:15.000000000`.
pub fn parse_state_time(value: &str) -> Option<String> {
    let seconds = value.get(..19)?;
    if seconds.as_bytes()[10] != b'T' {
        return None;
    }
    let rest = &value[19..];
    let fraction_ok = rest.is_empty()
        || rest == "Z"
        || rest.strip_prefix('.').is_some_and(|digits| {
            let digits = digits.strip_suffix('Z').unwrap_or(digits);
            !digits.is_empty() && digits.bytes().all(|byte| byte.is_ascii_digit())
        });
    if !fraction_ok {
        return None;
    }
    // Whole seconds only: the fraction VirtualBox prints is always zero.
    let utc = OffsetDateTime::parse(&format!("{seconds}Z"), &Rfc3339).ok()?;
    utc.format(&Rfc3339).ok()
}

fn bounded_number(value: Option<&String>, max: u32) -> Option<u32> {
    value
        .and_then(|value| value.trim().parse::<u32>().ok())
        .filter(|number| *number <= max)
}

/// What `showvminfo --machinereadable` says about the machine it was asked about.
pub fn describe(listed: &ListedVm, output: &str) -> VirtualBoxVm {
    let values = parse_machine_readable(output);
    let name = values
        .get("name")
        .cloned()
        .unwrap_or_else(|| listed.name.clone());
    let raw_state = values
        .get("VMState")
        .map(|state| clean_text(state, VIRTUALBOX_RAW_STATE_MAX_CHARS));
    // For a machine it cannot read, VirtualBox prints only this name and the UUID.
    let accessible = !(raw_state.is_none() && name == INACCESSIBLE_NAME);
    let state = match &raw_state {
        _ if !accessible => VirtualBoxVmState::Inaccessible,
        Some(state) => VirtualBoxVmState::from_machine_readable(state),
        None => VirtualBoxVmState::Unknown,
    };
    VirtualBoxVm {
        uuid: listed.uuid,
        name: clean_text(&name, VIRTUALBOX_NAME_MAX_CHARS),
        os_type: values
            .get("ostype")
            .map(|os| clean_text(os, VIRTUALBOX_OS_TYPE_MAX_CHARS))
            .filter(|os| !os.is_empty()),
        state,
        raw_state,
        state_changed_at: values
            .get("VMStateChangeTime")
            .and_then(|time| parse_state_time(time)),
        accessible: Some(accessible),
        memory_mb: bounded_number(values.get("memory"), 16 * 1024 * 1024),
        cpus: bounded_number(values.get("cpus"), 1024),
        error: None,
    }
}

/// A listed machine that could not be described. Nothing about it is guessed.
fn undescribed(listed: &ListedVm, error: VirtualBoxVmError) -> VirtualBoxVm {
    let inaccessible = listed.name == INACCESSIBLE_NAME;
    VirtualBoxVm {
        uuid: listed.uuid,
        name: clean_text(&listed.name, VIRTUALBOX_NAME_MAX_CHARS),
        os_type: None,
        state: if inaccessible {
            VirtualBoxVmState::Inaccessible
        } else {
            VirtualBoxVmState::Unknown
        },
        raw_state: None,
        state_changed_at: None,
        accessible: inaccessible.then_some(false),
        memory_mb: None,
        cpus: None,
        error: Some(error),
    }
}

/// Whether `showvminfo` failed because the machine is no longer registered.
fn is_not_found(stderr: &str) -> bool {
    stderr.contains("VBOX_E_OBJECT_NOT_FOUND")
}

fn status_for(error: &RunError) -> VirtualBoxStatus {
    match error {
        RunError::NotFound => VirtualBoxStatus::ExecutableMissing,
        RunError::Spawn(_) | RunError::Cancelled => VirtualBoxStatus::CommandFailed,
        RunError::Timeout => VirtualBoxStatus::Timeout,
    }
}

/// Discovers with the configured executable. This blocks; call it from a blocking thread.
pub fn discover(config: Option<&VirtualBoxConfig>, limits: &VirtualBoxLimits) -> VirtualBoxReport {
    let Some(config) = config else {
        return VirtualBoxReport::not_configured();
    };
    let runner = ProcessRunner {
        program: config.vboxmanage.clone(),
        max_output_bytes: limits.max_output_bytes,
    };
    discover_with(&runner, limits)
}

/// Discovers with any runner. Every failure is reported in the result, never raised.
pub fn discover_with(runner: &dyn CommandRunner, limits: &VirtualBoxLimits) -> VirtualBoxReport {
    let deadline = Instant::now() + limits.time_budget;
    let run = |args: &[&str]| {
        let args: Vec<&OsStr> = args.iter().map(OsStr::new).collect();
        runner.run(&args, limits.command_timeout)
    };

    let version = match run(&["--version"]) {
        Err(error) => {
            tracing::warn!(?error, "VBoxManage --version failed");
            return VirtualBoxReport::failed(status_for(&error), None);
        }
        Ok(output) if !output.success => {
            return VirtualBoxReport::failed(VirtualBoxStatus::CommandFailed, None);
        }
        Ok(output) => match parse_version(&output.stdout) {
            Some(version) => version,
            None => return VirtualBoxReport::failed(VirtualBoxStatus::UnrecognizedVersion, None),
        },
    };

    let listing = match run(&["list", "vms"]) {
        Err(error) => {
            tracing::warn!(?error, "VBoxManage list vms failed");
            return VirtualBoxReport::failed(status_for(&error), Some(version));
        }
        Ok(output) if !output.success => {
            return VirtualBoxReport::failed(VirtualBoxStatus::CommandFailed, Some(version));
        }
        Ok(output) => parse_vm_list(&output.stdout),
    };
    if listing.vms.is_empty() && listing.unrecognized > 0 {
        return VirtualBoxReport::failed(VirtualBoxStatus::UnrecognizedOutput, Some(version));
    }
    if listing.unrecognized > 0 {
        tracing::warn!(
            lines = listing.unrecognized,
            "Ignored lines of VBoxManage list vms that describe no machine"
        );
    }

    let mut truncated = listing.vms.len() > limits.max_vms;
    let mut vms = Vec::new();
    // One at a time: VirtualBox serializes much of this anyway, and it bounds the processes started.
    for listed in listing.vms.iter().take(limits.max_vms) {
        if Instant::now() >= deadline {
            truncated = true;
            vms.push(undescribed(listed, VirtualBoxVmError::NotInspected));
            continue;
        }
        let uuid = listed.uuid.hyphenated().to_string();
        let vm = match run(&["showvminfo", &uuid, "--machinereadable"]) {
            Ok(output) if output.success => describe(listed, &output.stdout),
            Ok(output) if is_not_found(&output.stderr) => {
                undescribed(listed, VirtualBoxVmError::Vanished)
            }
            Ok(_) | Err(RunError::NotFound | RunError::Spawn(_) | RunError::Cancelled) => {
                undescribed(listed, VirtualBoxVmError::InspectionFailed)
            }
            Err(RunError::Timeout) => undescribed(listed, VirtualBoxVmError::Timeout),
        };
        vms.push(vm);
    }
    VirtualBoxReport {
        status: VirtualBoxStatus::Ok,
        version: Some(version),
        truncated,
        vms,
    }
}

/// Whether a configured executable looks usable, for `check-config`. Only metadata is read.
pub fn executable_problem(path: &Path) -> Option<String> {
    if !path.is_absolute() {
        Some(format!(
            "VBoxManage path must be absolute: {}",
            path.display()
        ))
    } else if !path.is_file() {
        Some(format!("VBoxManage not found: {}", path.display()))
    } else {
        None
    }
}

// Registered machines (decision 0045).

/// What `showvminfo <uuid>` said about one machine.
#[derive(Debug)]
pub enum Inspection {
    Found(VirtualBoxVm),
    /// VirtualBox does not know this UUID, or no longer does.
    Missing,
    /// Nothing can be concluded: the command failed, timed out, or could not be started.
    Failed(RunError),
}

fn args<'a>(values: &'a [&'a str]) -> Vec<&'a OsStr> {
    values.iter().map(OsStr::new).collect()
}

/// Inspects one machine, by UUID.
pub fn inspect(runner: &dyn CommandRunner, uuid: Uuid, timeout: Duration) -> Inspection {
    let text = uuid.hyphenated().to_string();
    let listed = ListedVm {
        uuid,
        name: String::new(),
    };
    match runner.run(&args(&["showvminfo", &text, "--machinereadable"]), timeout) {
        Ok(output) if output.success => Inspection::Found(describe(&listed, &output.stdout)),
        Ok(output) if is_not_found(&output.stderr) => Inspection::Missing,
        Ok(_) => Inspection::Failed(RunError::Spawn(io::Error::other("showvminfo failed"))),
        Err(error) => Inspection::Failed(error),
    }
}

/// The machines `list runningvms` shows: those with a VM process. Absence says nothing about what a machine
/// is doing, since a machine that is starting, saving or aborting may be missing from it; only
/// `showvminfo` says that.
pub fn running_vms(
    runner: &dyn CommandRunner,
    timeout: Duration,
) -> Result<HashSet<Uuid>, RunError> {
    let output = runner.run(&args(&["list", "runningvms"]), timeout)?;
    if !output.success {
        return Err(RunError::Spawn(io::Error::other("list runningvms failed")));
    }
    Ok(parse_vm_list(&output.stdout)
        .vms
        .into_iter()
        .map(|vm| vm.uuid)
        .collect())
}

/// `export <uuid> --output=<file> --manifest`: an OVA of the machine's current state, with a manifest of
/// its own files inside. VirtualBox only reads the machine for this.
pub fn export(
    runner: &dyn CommandRunner,
    uuid: Uuid,
    output: &Path,
    timeout: Duration,
    cancelled: &dyn Fn() -> bool,
) -> Result<CommandOutput, RunError> {
    let uuid = uuid.hyphenated().to_string();
    let mut destination = std::ffi::OsString::from("--output=");
    destination.push(output.as_os_str());
    let arguments: Vec<&OsStr> = vec![
        OsStr::new("export"),
        OsStr::new(&uuid),
        destination.as_os_str(),
        OsStr::new("--manifest"),
    ];
    runner.run_cancellable(&arguments, timeout, cancelled)
}

/// What a control command runs: `startvm <uuid> --type gui`, `controlvm <uuid> acpipowerbutton` or
/// `controlvm <uuid> poweroff`.
pub fn control_arguments(
    uuid: Uuid,
    action: crate::protocol::VirtualBoxControlAction,
) -> Vec<String> {
    use crate::protocol::VirtualBoxControlAction as Action;
    let uuid = uuid.hyphenated().to_string();
    match action {
        Action::Start => vec!["startvm".into(), uuid, "--type".into(), "gui".into()],
        Action::AcpiShutdown => vec!["controlvm".into(), uuid, "acpipowerbutton".into()],
        Action::Poweroff => vec!["controlvm".into(), uuid, "poweroff".into()],
    }
}

// Imports, deletions and screenshots (decision 0046). Every command names an OVA, an output file in the agent's
// own directories, or a machine by UUID. None names a machine by its display name.

/// `list vms`: every machine VirtualBox has registered, by UUID. What an import is found by: the machines after
/// it, less those before it.
pub fn list_vms(runner: &dyn CommandRunner, timeout: Duration) -> Result<VmList, RunError> {
    let output = runner.run(&args(&["list", "vms"]), timeout)?;
    if !output.success {
        return Err(RunError::Spawn(io::Error::other("list vms failed")));
    }
    Ok(parse_vm_list(&output.stdout))
}

/// `import <ova> --dry-run` to check an OVA, or `import <ova> --vsys=0 --vmname=<name>` to create one new machine
/// from it. VirtualBox never replaces a machine on import: a name already in use makes it fail.
pub fn import_arguments(ova: &Path, target_name: &str, dry_run: bool) -> Vec<std::ffi::OsString> {
    let mut arguments: Vec<std::ffi::OsString> = vec!["import".into(), ova.as_os_str().to_owned()];
    if dry_run {
        arguments.push("--dry-run".into());
    }
    arguments.push("--vsys=0".into());
    arguments.push(format!("--vmname={target_name}").into());
    arguments
}

pub fn import(
    runner: &dyn CommandRunner,
    ova: &Path,
    target_name: &str,
    dry_run: bool,
    timeout: Duration,
    cancelled: &dyn Fn() -> bool,
) -> Result<CommandOutput, RunError> {
    let arguments = import_arguments(ova, target_name, dry_run);
    let arguments: Vec<&OsStr> = arguments.iter().map(|value| value.as_os_str()).collect();
    runner.run_cancellable(&arguments, timeout, cancelled)
}

/// Refuse whole-VM deletion unless VirtualBox identifies its disk files and the only machine using them.
pub(crate) fn verify_owned_delete_storage(
    runner: &dyn CommandRunner,
    machine: Uuid,
    timeout: Duration,
) -> Result<Vec<PathBuf>, &'static str> {
    let deadline = Instant::now() + timeout;
    let run = |values: &[&str]| {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return None;
        }
        runner.run(&args(values), remaining).ok()
    };
    let read = |values: &[&str]| {
        run(values)
            .filter(|result| result.success)
            .map(|result| result.stdout)
    };
    let uuid = machine.to_string();
    let info = read(&["showvminfo", &uuid, "--machinereadable"])
        .ok_or("The machine configuration could not be inspected.")?;
    let settings = parse_machine_readable(&info);
    if settings
        .get("UUID")
        .and_then(|value| Uuid::parse_str(value).ok())
        != Some(machine)
        || settings.get("VMState").map(String::as_str) != Some("poweroff")
    {
        return Err("The machine identity or power state changed.");
    }
    let config = settings
        .get("CfgFile")
        .map(Path::new)
        .ok_or("The machine settings path is unknown.")?;
    let folder = config.parent().ok_or("The machine directory is unknown.")?;
    if config.extension().and_then(OsStr::to_str) != Some("vbox") {
        return Err("The machine settings do not identify a supported VirtualBox file.");
    }
    if !safe_owned_path(config, true) {
        return Err("The machine settings are not in a verified local directory.");
    }
    let mut expected_removed = vec![config.to_owned(), config.with_extension("vbox-prev")];
    for key in ["SnapFldr", "LogFldr"] {
        let path = settings
            .get(key)
            .map(Path::new)
            .ok_or("A machine data directory is unknown.")?;
        if path == folder || !path.starts_with(folder) || !safe_owned_path(path, false) {
            return Err("A machine data directory is outside the verified machine directory.");
        }
    }
    for name in ["VBox.log", "VBox.log.1", "VBox.log.2", "VBox.log.3"] {
        if let Some(log_folder) = settings.get("LogFldr") {
            expected_removed.push(Path::new(log_folder).join(name));
        }
    }
    let snapshots = run(&["snapshot", &uuid, "list", "--machinereadable"])
        .ok_or("The machine snapshot state could not be verified.")?;
    let empty = "This machine does not have any snapshots";
    if !((snapshots.stdout.trim() == empty && snapshots.stderr.trim().is_empty())
        || (snapshots.stderr.trim() == empty && snapshots.stdout.trim().is_empty()))
    {
        return Err("Local VirtualBox snapshot storage is not verified for whole-VM deletion.");
    }
    let controllers: Vec<_> = settings
        .iter()
        .filter_map(|(key, value)| {
            let index = key.strip_prefix("storagecontrollername")?;
            (!index.is_empty() && index.bytes().all(|byte| byte.is_ascii_digit())).then_some(value)
        })
        .collect();
    let mut count = 0;
    let mut verified_ids = HashSet::new();
    for controller in controllers {
        let prefix = format!("{controller}-");
        for (key, value) in &settings {
            let Some(suffix) = key.strip_prefix(&prefix) else {
                continue;
            };
            let Some((port, unit)) = suffix.split_once('-') else {
                continue;
            };
            if port.parse::<u32>().is_err()
                || unit.parse::<u32>().is_err()
                || matches!(value.as_str(), "none" | "emptydrive")
            {
                continue;
            }
            count += 1;
            if count > 64 {
                return Err("Too many storage attachments to verify.");
            }
            let attachment = settings
                .get(&format!("{controller}-ImageUUID-{suffix}"))
                .and_then(|id| Uuid::parse_str(id).ok())
                .ok_or("An attached medium UUID could not be verified.")?;
            verified_ids.insert(attachment);
            let id = attachment.to_string();
            let Some(medium) = read(&["showmediuminfo", "disk", &id]) else {
                // `--delete` does not remove removable media. Confirm its type rather than guessing from its name.
                if ["dvd", "floppy"].iter().any(|kind| {
                    read(&["showmediuminfo", kind, &id])
                        .is_some_and(|report| medium_field(&report, "UUID") == Some(id.as_str()))
                }) {
                    continue;
                }
                return Err("An attached medium's type could not be verified.");
            };
            let location = medium_field(&medium, "Location")
                .map(Path::new)
                .ok_or("The location of an attached hard disk is unknown.")?;
            if medium_field(&medium, "UUID") != Some(id.as_str())
                || medium_field(&medium, "Parent UUID") != Some("base")
                || medium_field(&medium, "State") != Some("created")
                || medium_field(&medium, "Type") != Some("normal (base)")
                || medium_field(&medium, "Child UUIDs").is_some()
                || medium_field(&medium, "Storage format") != Some("VDI")
                || location != Path::new(value)
                || !location.starts_with(folder)
                || !safe_owned_path(location, true)
                || medium_users(&medium).as_deref() != Some(&[machine])
            {
                return Err(
                    "An attached hard disk is shared or is not verified inside this machine's directory.",
                );
            }
            expected_removed.push(location.to_owned());
        }
    }
    if settings.iter().any(|(key, value)| {
        key.contains("-ImageUUID-")
            && Uuid::parse_str(value).is_ok_and(|id| !id.is_nil() && !verified_ids.contains(&id))
    }) {
        return Err(
            "Not every attached medium could be associated with a verified controller slot.",
        );
    }
    Ok(expected_removed)
}

fn medium_field<'a>(report: &'a str, key: &str) -> Option<&'a str> {
    report.lines().find_map(|line| {
        let (name, value) = line.split_once(':')?;
        (name == key).then(|| value.trim())
    })
}

fn medium_users(report: &str) -> Option<Vec<Uuid>> {
    let mut lines = report
        .lines()
        .skip_while(|line| !line.starts_with("In use by VMs:"));
    let first = lines.next()?.split_once(':')?.1;
    std::iter::once(first)
        .chain(
            lines.take_while(|line| {
                line.starts_with(char::is_whitespace) && !line.trim().is_empty()
            }),
        )
        .map(|line| {
            let (_, rest) = line.rsplit_once("(UUID: ")?;
            Uuid::parse_str(rest.trim().strip_suffix(')')?).ok()
        })
        .collect()
}

#[cfg(test)]
#[test]
#[ignore = "requires a local Windows VirtualBox installation and creates a disposable VM"]
fn whole_vm_virtualbox_real_owned_storage_probe() {
    let executable = std::env::var_os("EMUCAT_E2E_VBOXMANAGE")
        .expect("Set EMUCAT_E2E_VBOXMANAGE to the verified VBoxManage executable");
    let runner = ProcessRunner {
        program: PathBuf::from(executable),
        max_output_bytes: 256 * 1024,
    };
    let temp = tempfile::tempdir().unwrap();
    let machine = Uuid::new_v4();
    let uuid = machine.to_string();
    let name = format!("EmuCat-owned-delete-{uuid}");
    let base = temp.path().to_str().unwrap();
    let timeout = Duration::from_secs(30);
    let run = |arguments: &[&str]| runner.run(&args(arguments), timeout).unwrap();
    let created = run(&[
        "createvm",
        "--name",
        &name,
        "--uuid",
        &uuid,
        "--basefolder",
        base,
        "--register",
    ]);
    assert!(created.success, "{}", created.stderr);
    struct Unregister<'a>(&'a ProcessRunner, Uuid);
    impl Drop for Unregister<'_> {
        fn drop(&mut self) {
            let _ = unregister_delete(self.0, self.1, Duration::from_secs(30));
        }
    }
    let cleanup = Unregister(&runner, machine);
    let path = temp.path().join(&name).join("fixture.vdi");
    let file = path.to_str().unwrap();
    for command in [
        vec![
            "createmedium",
            "disk",
            "--filename",
            file,
            "--size",
            "32",
            "--format",
            "VDI",
        ],
        vec![
            "storagectl",
            &uuid,
            "--name",
            "EmuCat SATA",
            "--add",
            "sata",
            "--controller",
            "IntelAhci",
        ],
        vec![
            "storageattach",
            &uuid,
            "--storagectl",
            "EmuCat SATA",
            "--port",
            "0",
            "--device",
            "0",
            "--type",
            "hdd",
            "--medium",
            file,
        ],
    ] {
        let result = run(&command);
        assert!(result.success, "{}", result.stderr);
    }
    assert!(
        matches!(inspect(&runner, machine, timeout), Inspection::Found(vm) if vm.state == VirtualBoxVmState::PoweredOff)
    );
    let expected = verify_owned_delete_storage(&runner, machine, timeout).unwrap();
    assert!(expected.contains(&path));
    let removed = unregister_delete(&runner, machine, timeout).unwrap();
    assert!(removed.success, "{}", removed.stderr);
    assert!(expected.iter().all(|file| !file.exists()));
    drop(cleanup);
}

fn safe_owned_path(path: &Path, file: bool) -> bool {
    if !path.is_absolute()
        || path.components().any(|part| {
            matches!(
                part,
                std::path::Component::ParentDir | std::path::Component::CurDir
            )
        })
    {
        return false;
    }
    #[cfg(windows)]
    if !matches!(
        path.components().next(),
        Some(std::path::Component::Prefix(prefix)) if matches!(
            prefix.kind(), std::path::Prefix::Disk(_) | std::path::Prefix::VerbatimDisk(_)
        )
    ) {
        return false;
    }
    for (index, component) in path.ancestors().filter(|part| part.has_root()).enumerate() {
        match std::fs::symlink_metadata(component) {
            Ok(metadata)
                if !crate::discovery::is_link_like(&metadata)
                    && (if index == 0 && file {
                        metadata.is_file()
                    } else {
                        metadata.is_dir()
                    }) => {}
            Err(error) if index == 0 && !file && error.kind() == io::ErrorKind::NotFound => {}
            _ => return false,
        }
    }
    true
}

/// `--delete` removes managed machine files. Never use `--delete-all`, which includes removable media.
pub fn delete_arguments(uuid: Uuid) -> Vec<String> {
    vec![
        "unregistervm".into(),
        uuid.hyphenated().to_string(),
        "--delete".into(),
    ]
}

pub fn unregister_delete(
    runner: &dyn CommandRunner,
    uuid: Uuid,
    timeout: Duration,
) -> Result<CommandOutput, RunError> {
    let arguments = delete_arguments(uuid);
    let arguments: Vec<&OsStr> = arguments.iter().map(OsStr::new).collect();
    runner.run(&arguments, timeout)
}

/// `controlvm <uuid> screenshotpng <file>`: the first display of a running machine, as a PNG.
pub fn screenshot_arguments(uuid: Uuid, output: &Path) -> Vec<std::ffi::OsString> {
    vec![
        "controlvm".into(),
        uuid.hyphenated().to_string().into(),
        "screenshotpng".into(),
        output.as_os_str().to_owned(),
    ]
}

pub fn screenshot(
    runner: &dyn CommandRunner,
    uuid: Uuid,
    output: &Path,
    timeout: Duration,
) -> Result<CommandOutput, RunError> {
    let arguments = screenshot_arguments(uuid, output);
    let arguments: Vec<&OsStr> = arguments.iter().map(|value| value.as_os_str()).collect();
    runner.run(&arguments, timeout)
}

/// The error VirtualBox named, such as `VBOX_E_INVALID_VM_STATE`, for a message. Only this token is kept:
/// the rest of what VBoxManage prints can hold paths, which never leave this module.
pub fn error_token(stderr: &str) -> Option<String> {
    stderr
        .split(|character: char| !(character.is_ascii_alphanumeric() || character == '_'))
        .find(|word| {
            (word.starts_with("VBOX_E_") || word.starts_with("E_") || word.starts_with("NS_ERROR_"))
                && word.len() <= 48
        })
        .map(str::to_owned)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn whole_vm_virtualbox_storage_requires_a_single_owner_and_plain_paths() {
        struct Reports {
            configuration: String,
            medium: String,
        }
        impl CommandRunner for Reports {
            fn run(&self, arguments: &[&OsStr], _: Duration) -> Result<CommandOutput, RunError> {
                let stdout = match arguments.first().and_then(|value| value.to_str()) {
                    Some("showvminfo") => self.configuration.clone(),
                    Some("snapshot") => "This machine does not have any snapshots".to_owned(),
                    Some("showmediuminfo") => self.medium.clone(),
                    _ => panic!("unexpected command"),
                };
                Ok(CommandOutput {
                    success: true,
                    stdout,
                    stderr: String::new(),
                })
            }
        }
        let temp = tempfile::tempdir().unwrap();
        let config = temp.path().join("machine.vbox");
        let disk = temp.path().join("disk.vdi");
        std::fs::write(&config, b"test fixture").unwrap();
        std::fs::write(&disk, b"test fixture").unwrap();
        let machine = Uuid::new_v4();
        let disk_id = Uuid::new_v4();
        let value = |path: &Path| path.to_string_lossy().replace('\\', "\\\\");
        let mut reports = Reports {
            configuration: format!(
                "UUID=\"{machine}\"\nVMState=\"poweroff\"\nCfgFile=\"{}\"\nSnapFldr=\"{}\"\nLogFldr=\"{}\"\n\
                storagecontrollername0=\"SATA\"\n\"SATA-0-0\"=\"{}\"\n\"SATA-ImageUUID-0-0\"=\"{disk_id}\"\n",
                value(&config),
                value(&temp.path().join("Snapshots")),
                value(&temp.path().join("Logs")),
                value(&disk),
            ),
            medium: format!(
                "UUID: {disk_id}\nParent UUID: base\nState: created\nType: normal (base)\nStorage format: VDI\nLocation: {}\nIn use by VMs: Only machine (UUID: {machine})",
                disk.display(),
            ),
        };
        assert!(
            verify_owned_delete_storage(&reports, machine, Duration::from_secs(2))
                .unwrap()
                .contains(&disk)
        );
        reports.medium.push_str(&format!(
            "\n                Another VM (UUID: {})",
            Uuid::new_v4()
        ));
        assert!(verify_owned_delete_storage(&reports, machine, Duration::from_secs(2)).is_err());
        assert!(disk.is_file());
    }

    #[test]
    fn an_error_token_is_found_and_nothing_else_is_kept() {
        let stderr = "VBoxManage: error: Could not open C:\\Users\\x\\vm.vbox\nVBoxManage: error: \
                      Details: code VBOX_E_INVALID_OBJECT_STATE (0x80bb0007), component SessionMachine";
        assert_eq!(
            error_token(stderr).as_deref(),
            Some("VBOX_E_INVALID_OBJECT_STATE")
        );
        assert_eq!(error_token("nothing useful"), None);
    }

    #[test]
    fn imports_deletions_and_screenshots_are_argument_vectors() {
        let ova = Path::new("C:\\EmuCat\\staging\\virtualbox-import-x\\x.ova");
        let strings = |values: Vec<std::ffi::OsString>| {
            values
                .into_iter()
                .map(|value| value.to_string_lossy().into_owned())
                .collect::<Vec<_>>()
        };
        // A name with spaces and quotes is one argument, never split or interpreted.
        assert_eq!(
            strings(import_arguments(ova, "Xenix \"386\" & co", true)),
            vec![
                "import",
                "C:\\EmuCat\\staging\\virtualbox-import-x\\x.ova",
                "--dry-run",
                "--vsys=0",
                "--vmname=Xenix \"386\" & co",
            ]
        );
        assert_eq!(
            strings(import_arguments(ova, "Xenix", false)),
            vec![
                "import",
                "C:\\EmuCat\\staging\\virtualbox-import-x\\x.ova",
                "--vsys=0",
                "--vmname=Xenix",
            ]
        );
        let uuid = Uuid::parse_str("2acda0fc-cea6-406b-8a55-746fac380687").unwrap();
        assert_eq!(
            delete_arguments(uuid),
            vec![
                "unregistervm",
                "2acda0fc-cea6-406b-8a55-746fac380687",
                "--delete"
            ]
        );
        assert_eq!(
            strings(screenshot_arguments(uuid, Path::new("out.png"))),
            vec![
                "controlvm",
                "2acda0fc-cea6-406b-8a55-746fac380687",
                "screenshotpng",
                "out.png"
            ]
        );
    }

    #[test]
    fn control_commands_name_the_machine_by_uuid() {
        use crate::protocol::VirtualBoxControlAction as Action;
        let uuid = Uuid::parse_str("01234567-89ab-cdef-0123-456789abcdef").unwrap();
        assert_eq!(
            control_arguments(uuid, Action::Start),
            [
                "startvm",
                "01234567-89ab-cdef-0123-456789abcdef",
                "--type",
                "gui"
            ]
        );
        assert_eq!(
            control_arguments(uuid, Action::AcpiShutdown),
            [
                "controlvm",
                "01234567-89ab-cdef-0123-456789abcdef",
                "acpipowerbutton"
            ]
        );
        assert_eq!(
            control_arguments(uuid, Action::Poweroff),
            [
                "controlvm",
                "01234567-89ab-cdef-0123-456789abcdef",
                "poweroff"
            ]
        );
    }

    #[test]
    fn an_escaped_value_is_read_back() {
        assert_eq!(unescape(r#"a \"b\" c\\d\ne"#), "a \"b\" c\\d\ne");
    }

    #[test]
    fn a_quoted_key_is_read() {
        let values = parse_machine_readable("\"SATA-0-0\"=\"x\"\nmemory=4\n");
        assert_eq!(values["SATA-0-0"], "x");
        assert_eq!(values["memory"], "4");
    }
}
