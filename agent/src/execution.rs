//! VM execution on the agent: starting an emulator for a session, watching it, stopping it, and knowing it
//! again after a restart.
//!
//! Each session has a journal, replaced atomically before and after each step, as registration's are. The
//! emulator does not depend on the agent: it keeps running when the agent stops or loses its connection, and
//! the next start finds it again by its PID **and** creation time, so that a reused PID is never mistaken
//! for it. A session ends only when the process is seen to end. Reports of an end repeat until the server
//! acknowledges them. See decisions 0028 to 0031.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use time::OffsetDateTime;
use tokio::sync::mpsc;
use uuid::Uuid;

use crate::config::EmulatorConfig;
use crate::emulators::{EmulatorType, VmIdentity};
use crate::launcher::{GracefulStop, LaunchError, check_executable, plan_launch};
use crate::process::{
    self, ProcessHandle, ProcessIdentity, QmpChannel, Reattached, WAIT_SLICE, WaitOutcome,
};
use crate::protocol::{
    AgentExecutionState, ExecutionCapabilities, ExecutionEmulator, ExecutionMode, ExecutionSync,
    Message, VmExecutionAck, VmExecutionStatus, VmLaunchRequest, VmStopRequest,
};
use crate::repository::CancelFlag;

/// How long a stopped emulator gets to exit, and how long a new one must keep running to count as started.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ExecutionSettings {
    pub bring_to_foreground: bool,
    pub stop_timeout: Duration,
    pub start_grace: Duration,
}

impl Default for ExecutionSettings {
    fn default() -> Self {
        Self {
            bring_to_foreground: true,
            stop_timeout: Duration::from_secs(120),
            start_grace: Duration::from_secs(3),
        }
    }
}

pub struct ExecutionConfig {
    pub state_dir: PathBuf,
    pub emulators: Arc<BTreeMap<EmulatorType, EmulatorConfig>>,
    pub settings: ExecutionSettings,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Graceful {
    CloseWindow,
    QmpPowerdown,
}

impl From<GracefulStop> for Graceful {
    fn from(stop: GracefulStop) -> Self {
        match stop {
            GracefulStop::CloseWindow => Self::CloseWindow,
            GracefulStop::QmpPowerdown => Self::QmpPowerdown,
        }
    }
}

/// Everything needed to know a session again after a restart. No secret and no VM contents.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Journal {
    request: VmLaunchRequest,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    managed_descriptor: Option<(Uuid, crate::emulator_package::PackageMetadata)>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    package_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    package_placement: Option<crate::managed_package::PackagePlacement>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    package_transport: Option<crate::repository::RepositoryTransport>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    temporary_emulator: Option<TemporaryEmulator>,
    state: AgentExecutionState,
    process: Option<ProcessIdentity>,
    graceful: Option<Graceful>,
    #[serde(with = "time::serde::rfc3339::option")]
    started_at: Option<OffsetDateTime>,
    #[serde(with = "time::serde::rfc3339::option")]
    ended_at: Option<OffsetDateTime>,
    exit_code: Option<i64>,
    #[serde(with = "time::serde::rfc3339::option")]
    stop_requested_at: Option<OffsetDateTime>,
    code: Option<String>,
    message: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TemporaryEmulator {
    allocation_id: Uuid,
    #[serde(default)]
    dry_run: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    job_id: Option<Uuid>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    launched_at_uptime: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    boot_marker: Option<String>,
    #[serde(default)]
    cleaned: bool,
}

impl TemporaryEmulator {
    fn windows_restarted(&self) -> bool {
        self.launched_at_uptime
            .zip(process::managed_uptime())
            .is_some_and(|(old, now)| now < old)
            || self
                .boot_marker
                .as_ref()
                .is_some_and(|old| process::managed_boot_marker().is_some_and(|now| &now != old))
    }
}

impl Journal {
    fn identity(&self) -> VmIdentity {
        VmIdentity {
            emulator_type: self.request.emulator_type,
            vm_name: self.request.vm_name.clone(),
        }
    }

    fn is_active(&self) -> bool {
        !self.state.is_terminal()
    }
}

/// What only this run of the agent has: the process handle, and QEMU's monitor channel if it was started
/// by this run. Neither survives a restart.
struct Live {
    process: Arc<ProcessHandle>,
    qmp: Option<Arc<QmpChannel>>,
}

/// Says why a VM is in use, if it is. Shared between the workflows that must not overlap on one VM.
pub type ActivityProbe = Arc<dyn Fn(&VmIdentity) -> Option<String> + Send + Sync>;

pub struct ExecutionManager {
    config: ExecutionConfig,
    outbound: mpsc::Sender<Message>,
    journals: Mutex<HashMap<Uuid, Journal>>,
    live: Mutex<HashMap<Uuid, Live>>,
    orphan_jobs: Mutex<HashMap<Uuid, Arc<process::ManagedJob>>>,
    /// Says whether a registration, restore or verification is working on a VM.
    busy: OnceLock<ActivityProbe>,
    package_repositories: OnceLock<Arc<dyn crate::registration::RepositoryProvider>>,
    package_preparation: tokio::sync::Mutex<()>,
    managed_starts: Mutex<HashSet<Uuid>>,
    captures: Mutex<HashMap<Uuid, VmIdentity>>,
    stopping: CancelFlag,
    media_consent: OnceLock<Arc<crate::media_consent::MediaConsent>>,
}

struct ManagedStart<'a>(&'a ExecutionManager, Uuid);
impl Drop for ManagedStart<'_> {
    fn drop(&mut self) {
        self.0
            .managed_starts
            .lock()
            .expect("poisoned")
            .remove(&self.1);
    }
}

fn bounded(message: &str) -> String {
    message.chars().take(1000).collect()
}

/// A Windows creation time, in 100 ns intervals since 1601, as a timestamp.
fn creation_timestamp(filetime: u64) -> Option<OffsetDateTime> {
    let unix_100ns = i128::from(filetime) - 116_444_736_000_000_000;
    OffsetDateTime::from_unix_timestamp_nanos(unix_100ns * 100).ok()
}

fn journal_directory(state_dir: &Path) -> PathBuf {
    state_dir.join("executions")
}

async fn blocking<T: Send + 'static>(work: impl FnOnce() -> T + Send + 'static) -> Option<T> {
    tokio::task::spawn_blocking(work).await.ok()
}

impl ExecutionManager {
    /// Loads every session an earlier run left, and finds out what became of each process. Runs inside
    /// the runtime, since a process that still runs is watched again.
    pub fn load(
        config: ExecutionConfig,
        outbound: mpsc::Sender<Message>,
        stopping: CancelFlag,
    ) -> Result<Arc<Self>, String> {
        let directory = journal_directory(&config.state_dir);
        fs::create_dir_all(&directory)
            .map_err(|error| format!("Cannot create {}: {error}", directory.display()))?;
        let mut journals = HashMap::new();
        for item in fs::read_dir(&directory)
            .map_err(|error| format!("Cannot read {}: {error}", directory.display()))?
            .flatten()
        {
            let path = item.path();
            if path.extension().and_then(|text| text.to_str()) != Some("journal") {
                continue;
            }
            let text = fs::read_to_string(&path)
                .map_err(|error| format!("Cannot read {}: {error}", path.display()))?;
            // Kept for inspection. The server treats the session as interrupted, which deletes nothing.
            let Ok(journal) = serde_json::from_str::<Journal>(&text) else {
                tracing::error!(path = %path.display(), "Ignored a session journal that cannot be read");
                continue;
            };
            journals.insert(journal.request.session_id, journal);
        }
        let manager = Arc::new(Self {
            config,
            outbound,
            journals: Mutex::new(journals),
            live: Mutex::new(HashMap::new()),
            orphan_jobs: Mutex::default(),
            busy: OnceLock::new(),
            package_repositories: OnceLock::new(),
            package_preparation: tokio::sync::Mutex::new(()),
            managed_starts: Mutex::default(),
            captures: Mutex::default(),
            stopping,
            media_consent: OnceLock::new(),
        });
        manager.reconcile(None);
        Ok(manager)
    }

    /// Lets launching refuse a VM that other work is using.
    pub fn set_package_repositories(
        &self,
        repositories: Arc<dyn crate::registration::RepositoryProvider>,
    ) {
        if self.package_repositories.set(repositories).is_err() {
            tracing::error!("The package repository provider was set twice");
        }
    }

    pub(crate) fn set_media_consent(&self, consent: Arc<crate::media_consent::MediaConsent>) {
        if self.media_consent.set(consent).is_err() {
            tracing::error!("The 86Box media confirmation channel was already configured");
        }
    }

    fn fail_preparation(&self, session_id: Uuid, code: &str, message: &str) {
        self.update(session_id, |journal| {
            journal.state = AgentExecutionState::Failed;
            journal.ended_at = Some(OffsetDateTime::now_utc());
            journal.code = Some(code.into());
            journal.message = Some(message.into());
        });
    }

    pub fn set_busy_probe(&self, probe: ActivityProbe) {
        let _ = self.busy.set(probe);
    }

    fn journal_path(&self, session_id: Uuid) -> PathBuf {
        journal_directory(&self.config.state_dir).join(format!("{session_id}.journal"))
    }

    fn persist(&self, journal: &Journal) -> std::io::Result<()> {
        let path = self.journal_path(journal.request.session_id);
        let temporary = path.with_extension("tmp");
        let bytes = serde_json::to_vec_pretty(journal).expect("a journal always serializes");
        {
            use std::io::Write;
            let mut file = fs::File::create(&temporary)?;
            file.write_all(&bytes)?;
            file.sync_all()?;
        }
        fs::rename(&temporary, &path)?;
        self.journals
            .lock()
            .expect("poisoned")
            .insert(journal.request.session_id, journal.clone());
        Ok(())
    }

    fn journal(&self, session_id: Uuid) -> Option<Journal> {
        self.journals
            .lock()
            .expect("poisoned")
            .get(&session_id)
            .cloned()
    }

    fn send(&self, message: Message) {
        // Nobody may be connected. What matters is in a journal, and is sent again after the welcome.
        let _ = self.outbound.try_send(message);
    }

    fn status(&self, journal: &Journal) -> VmExecutionStatus {
        let session_id = journal.request.session_id;
        let live = self.live.lock().expect("poisoned");
        let graceful_stop_available = journal.is_active()
            && live
                .get(&session_id)
                .is_some_and(|live| match journal.graceful {
                    Some(Graceful::QmpPowerdown) => {
                        live.qmp.as_ref().is_some_and(|qmp| qmp.is_connected())
                    }
                    Some(Graceful::CloseWindow) => true,
                    None => false,
                });
        VmExecutionStatus {
            session_id,
            emulator_type: journal.request.emulator_type,
            vm_name: journal.request.vm_name.clone(),
            state: journal.state,
            pid: journal.process.as_ref().map(|process| process.pid),
            process_started_at: journal
                .process
                .as_ref()
                .and_then(|process| creation_timestamp(process.creation_time)),
            started_at: journal.started_at,
            ended_at: journal.ended_at,
            exit_code: journal.exit_code,
            stop_requested: journal.stop_requested_at.is_some(),
            graceful_stop_available,
            screenshot_available: Some(
                journal.state == AgentExecutionState::Running
                    && journal.request.emulator_type == EmulatorType::Qemu
                    && live.get(&session_id).is_some_and(|live| {
                        live.qmp.as_ref().is_some_and(|qmp| qmp.is_connected())
                    }),
            ),
            code: journal.code.clone(),
            message: journal.message.clone(),
            package_placement: journal.package_placement,
            package_transport: journal.package_transport,
        }
    }

    /// Records a change and says so. If it cannot be recorded it is still said, and the journal on disk
    /// keeps the older state, which errs towards "still running".
    fn update(&self, session_id: Uuid, change: impl FnOnce(&mut Journal)) {
        let Some(mut journal) = self.journal(session_id) else {
            return;
        };
        change(&mut journal);
        if !journal.is_active()
            && journal
                .temporary_emulator
                .as_ref()
                .is_some_and(|temp| !temp.cleaned)
        {
            self.cleanup_temporary(&mut journal);
        }
        if let Err(error) = self.persist(&journal) {
            tracing::error!(%error, %session_id, "Cannot record a session's state");
            self.journals
                .lock()
                .expect("poisoned")
                .insert(session_id, journal.clone());
        }
        self.send(Message::AgentVmExecutionStatus(self.status(&journal)));
    }

    fn cleanup_temporary(&self, journal: &mut Journal) {
        let session_id = journal.request.session_id;
        let Some(allocation) = &mut journal.temporary_emulator else {
            return;
        };
        let result = crate::managed_package::cleanup_session(
            &self.config.state_dir,
            allocation.allocation_id,
        );
        match result {
            Ok(()) => {
                allocation.cleaned = true;
                if journal.code.as_deref() == Some("emulator_cleanup_failed") {
                    journal.code = None;
                    journal.message = None;
                }
            }
            Err(error) => {
                tracing::warn!(%session_id, %error, "Temporary emulator cleanup needs recovery");
                if journal.state == AgentExecutionState::Failed && journal.code.is_some() {
                    let message = journal.message.get_or_insert_with(String::new);
                    if !message.contains("Temporary emulator cleanup is pending.") {
                        *message =
                            bounded(&format!("{message} Temporary emulator cleanup is pending."));
                    }
                } else {
                    journal.code = Some("emulator_cleanup_failed".into());
                    journal.message = Some(bounded(&error));
                }
            }
        }
    }

    fn wait_for_recovered_job(self: &Arc<Self>, session_id: Uuid, job: process::ManagedJob) {
        let job = Arc::new(job);
        self.orphan_jobs
            .lock()
            .expect("poisoned")
            .insert(session_id, Arc::clone(&job));
        let this = Arc::clone(self);
        tokio::spawn(async move {
            while !this.stopping.is_cancelled() {
                match job.is_empty() {
                    Ok(true) => {
                        this.orphan_jobs
                            .lock()
                            .expect("poisoned")
                            .remove(&session_id);
                        this.record_recovered_exit(session_id);
                        return;
                    }
                    Ok(false) => (),
                    Err(error) => {
                        tracing::warn!(%session_id, %error, "Cannot query the recovered emulator Job")
                    }
                }
                tokio::time::sleep(WAIT_SLICE).await;
            }
        });
    }

    fn record_recovered_exit(&self, session_id: Uuid) {
        self.update(session_id, |journal| {
                journal.state = if journal.stop_requested_at.is_some() {
                    AgentExecutionState::Stopped
                } else {
                    AgentExecutionState::Exited
                };
                journal.ended_at = Some(OffsetDateTime::now_utc());
                journal.exit_code = None;
                journal.code = Some("exited_while_agent_away".into());
                journal.message = Some(
                    "The emulator ended while the agent was not watching; its exit code and end time are unknown."
                        .into(),
                );
            });
    }

    fn job_unknown(&self, session_id: Uuid, message: String) {
        self.update(session_id, |journal| {
            journal.state = AgentExecutionState::Unknown;
            journal.code = Some("process_state_unknown".into());
            journal.message = Some(bounded(&message));
        });
    }

    fn job_exit_verified(&self, job_id: Uuid) -> bool {
        use std::io::Read;
        let path = process::managed_job_receipt(&self.config.state_dir, job_id);
        let mut bytes = Vec::new();
        matches!(
            fs::File::open(path).and_then(|file| file.take(37).read_to_end(&mut bytes)),
            Ok(36)
        ) && bytes == job_id.to_string().as_bytes()
    }

    /// What became of each process an earlier run started. A process is only ever recognized by its
    /// recorded identity, and an identity that cannot be checked leaves the session `unknown`.
    fn reconcile(self: &Arc<Self>, only: Option<Uuid>) {
        let journals: Vec<Journal> = self
            .journals
            .lock()
            .expect("poisoned")
            .values()
            .filter(|journal| only.is_none_or(|id| journal.request.session_id == id))
            .filter(|journal| {
                journal.is_active()
                    || journal
                        .temporary_emulator
                        .as_ref()
                        .is_some_and(|temp| !temp.cleaned)
            })
            .cloned()
            .collect();
        for journal in journals {
            let session_id = journal.request.session_id;
            if !journal.is_active() {
                self.update(session_id, |_| ());
                continue;
            }
            if self
                .managed_starts
                .lock()
                .expect("poisoned")
                .contains(&session_id)
            {
                continue;
            }
            if self
                .live
                .lock()
                .expect("poisoned")
                .contains_key(&session_id)
            {
                continue;
            }
            if self
                .orphan_jobs
                .lock()
                .expect("poisoned")
                .contains_key(&session_id)
            {
                continue;
            }
            let recovered_job = match journal
                .temporary_emulator
                .as_ref()
                .and_then(|value| value.job_id)
            {
                None => None,
                Some(job_id) if self.job_exit_verified(job_id) => {
                    self.record_recovered_exit(session_id);
                    continue;
                }
                Some(job_id) => match process::reopen_managed_job(job_id) {
                    Ok(Some(job)) if matches!(job.is_empty(), Ok(true)) => {
                        self.record_recovered_exit(session_id);
                        continue;
                    }
                    Ok(Some(job)) => Some(job),
                    Ok(None)
                        if journal
                            .temporary_emulator
                            .as_ref()
                            .is_some_and(TemporaryEmulator::windows_restarted) =>
                    {
                        self.record_recovered_exit(session_id);
                        continue;
                    }

                    Ok(None) => {
                        self.job_unknown(session_id, "Cannot prove the temporary emulator's process group has ended. The package and VM working copy are retained.".into());
                        continue;
                    }
                    Err(error) => {
                        self.job_unknown(session_id, format!("Cannot reopen the temporary emulator's process group: {error}. No files were removed."));
                        continue;
                    }
                },
            };
            let Some(identity) = journal.process.clone() else {
                if let Some(job) = recovered_job {
                    self.job_unknown(session_id, "A temporary emulator process group was recovered without its startup receipt. Force stop the group or wait for it to exit.".into());
                    self.wait_for_recovered_job(session_id, job);
                    continue;
                }
                if journal.package_id.is_some()
                    && journal.code.as_deref().is_some_and(|code| {
                        matches!(
                            code,
                            "preparing_emulator"
                                | "downloading_emulator"
                                | "verifying_emulator"
                                | "installing_emulator"
                        )
                    })
                {
                    self.update(session_id, |journal| {
                        journal.state = AgentExecutionState::Failed;
                        journal.code = Some("emulator_preparation_interrupted".into());
                        journal.message = Some(
                            "Package preparation was interrupted. Start the VM again to retry."
                                .into(),
                        );
                        journal.ended_at = Some(OffsetDateTime::now_utc());
                    });
                    continue;
                }
                // Stopped between recording the session and recording its process. It may be running.
                self.update(session_id, |journal| {
                    journal.state = AgentExecutionState::Unknown;
                    journal.code = Some("agent_restarted".to_owned());
                    journal.message = Some(
                        "The agent stopped while it was starting this emulator, so it cannot tell whether \
                         it is running. Check the computer, then dismiss this session"
                            .to_owned(),
                    );
                });
                continue;
            };
            match process::reattach(&identity) {
                Reattached::Running(handle) => {
                    let handle = if let Some(job) = recovered_job {
                        match handle.attach_job(job) {
                            Ok(handle) => handle,
                            Err(error) => {
                                self.job_unknown(session_id, format!("Cannot establish the recorded temporary emulator process group: {error}"));
                                continue;
                            }
                        }
                    } else {
                        handle
                    };
                    tracing::info!(%session_id, pid = identity.pid, "Found a running emulator again");
                    let managed_ready = journal.package_id.is_none()
                        || process::managed_window_ready(&handle, journal.request.vm_name.as_str());
                    self.live.lock().expect("poisoned").insert(
                        session_id,
                        Live {
                            process: Arc::new(handle),
                            qmp: None,
                        },
                    );
                    self.update(session_id, |journal| {
                        if journal.state == AgentExecutionState::Unknown
                            || journal.state == AgentExecutionState::Starting
                        {
                            journal.state = if managed_ready { AgentExecutionState::Running } else { AgentExecutionState::Unknown };
                            if journal.package_id.is_some() {
                                journal.code = (!managed_ready).then(|| "managed_start_unconfirmed".into());
                                journal.message = (!managed_ready).then(|| "The managed process exists, but its VM window is not confirmed.".into());
                            }
                        }
                        if journal.graceful == Some(Graceful::QmpPowerdown) {
                            journal.code = Some("graceful_stop_unavailable".to_owned());
                            journal.message = Some(
                                "The agent restarted, and QEMU's monitor belonged to the earlier run, so \
                                 only a forced stop is possible for this session"
                                    .to_owned(),
                            );
                        }
                    });
                    self.watch(session_id);
                }
                Reattached::Gone => {
                    tracing::info!(%session_id, pid = identity.pid, "An emulator ended while the agent was away");
                    if let Some(job) = recovered_job {
                        self.job_unknown(session_id, "The original emulator exited, but its Windows Job may still contain children.".into());
                        self.wait_for_recovered_job(session_id, job);
                    } else {
                        self.record_recovered_exit(session_id);
                    }
                }
                Reattached::Unknown(message) => {
                    self.job_unknown(session_id, message);
                    if let Some(job) = recovered_job {
                        self.wait_for_recovered_job(session_id, job);
                    }
                }
            }
        }
    }

    pub fn capabilities(&self) -> ExecutionCapabilities {
        ExecutionCapabilities {
            session_recovery: process::supported().then_some(true),
            qemu_screenshot: Some(true),
            volatile_emulator: process::supported().then_some(true),
            dry_run: cfg!(all(windows, target_arch = "x86_64")).then_some(true),
            emulators: self
                .config
                .emulators
                .iter()
                .map(|(emulator, config)| {
                    match (
                        config.managed_86box(*emulator),
                        check_executable(*emulator, &config.executable),
                    ) {
                        (true, _) | (false, Ok(_)) => ExecutionEmulator {
                            emulator_type: *emulator,
                            launchable: true,
                            problem: None,
                        },
                        (false, Err(error)) => ExecutionEmulator {
                            emulator_type: *emulator,
                            launchable: false,
                            problem: Some(bounded(&error.message)),
                        },
                    }
                })
                .collect(),
            modes: vec![
                ExecutionMode::Local,
                ExecutionMode::RemoteVolatile,
                ExecutionMode::RemoteSnapshot,
            ],
        }
    }

    /// What a new connection must say. Sessions in `unknown` are looked at again first.
    pub fn sync_message(self: &Arc<Self>, verifications: Vec<Uuid>) -> Message {
        self.reconcile(None);
        let sessions = {
            let journals = self.journals.lock().expect("poisoned");
            journals.values().cloned().collect::<Vec<_>>()
        };
        Message::AgentExecutionSync(ExecutionSync {
            sessions: sessions
                .iter()
                .take(64)
                .map(|journal| self.status(journal))
                .collect(),
            capabilities: self.capabilities(),
            verifications,
        })
    }

    /// Ends that have not been acknowledged. Sent again on each heartbeat.
    pub fn pending_reports(self: &Arc<Self>) -> Vec<Message> {
        let unknown: Vec<(Uuid, Uuid)> = self
            .journals
            .lock()
            .expect("poisoned")
            .values()
            .filter(|journal| journal.state == AgentExecutionState::Unknown)
            .filter_map(|journal| {
                Some((
                    journal.request.session_id,
                    journal.temporary_emulator.as_ref()?.job_id?,
                ))
            })
            .collect();
        for (session, job) in unknown {
            if self.job_exit_verified(job) {
                self.reconcile(Some(session));
            }
        }
        let journals: Vec<Journal> = self
            .journals
            .lock()
            .expect("poisoned")
            .values()
            .filter(|journal| !journal.is_active())
            .cloned()
            .collect();
        journals
            .iter()
            .map(|journal| Message::AgentVmExecutionStatus(self.status(journal)))
            .collect()
    }

    pub fn handle(self: &Arc<Self>, message: Message) {
        match message {
            Message::ServerVmLaunch(request) => self.launch(request, None, false, false),
            Message::ServerManagedPackageCheck(request) => {
                let manager = Arc::clone(self);
                tokio::spawn(async move {
                    let status = match manager.package_preparation.try_lock() {
                        Ok(_guard) => {
                            let state = manager.config.state_dir.clone();
                            blocking(move || {
                                crate::managed_package::local_status(&state, &request.package)
                            })
                            .await
                            .unwrap_or("unknown")
                        }
                        Err(_) => "preparing",
                    };
                    manager.send(Message::AgentManagedPackageChecked(
                        crate::protocol::ManagedPackageChecked {
                            request_id: request.request_id,
                            status: status.into(),
                        },
                    ));
                });
            }
            Message::ServerVmLaunchManaged(request) => self.launch(
                request.launch,
                Some((request.repository_id, request.package)),
                request.volatile_emulator == Some(true),
                request.dry_run == Some(true),
            ),
            Message::ServerVmStop(request) => self.stop(request),
            Message::ServerVmExecutionAck(ack) => self.acknowledged(&ack),
            Message::ServerVmRecover(request)
                if self.journal(request.session_id).is_some_and(|journal| {
                    journal.state == AgentExecutionState::Unknown
                        && journal.temporary_emulator.is_some()
                }) =>
            {
                self.reconcile(Some(request.session_id));
            }
            _ => {}
        }
    }

    /// Why a VM must not be touched by anything destructive now, if it must not. The process is asked
    /// directly, rather than trusting the last recorded state.
    pub fn activity(&self, vm: &VmIdentity) -> Option<String> {
        if self
            .captures
            .lock()
            .expect("poisoned")
            .values()
            .any(|held| held == vm)
        {
            return Some("A screenshot capture is finishing".to_owned());
        }
        let sessions: Vec<Journal> = self
            .journals
            .lock()
            .expect("poisoned")
            .values()
            .filter(|journal| journal.is_active() && journal.identity() == *vm)
            .cloned()
            .collect();
        for journal in sessions {
            let live = self
                .live
                .lock()
                .expect("poisoned")
                .get(&journal.request.session_id)
                .map(|live| Arc::clone(&live.process));
            match live {
                Some(process) if matches!(process.poll(), Ok(WaitOutcome::Exited(_))) => continue,
                Some(_) => return Some(format!("{} is running", vm.vm_name)),
                None if journal.state == AgentExecutionState::Unknown => {
                    return Some(format!(
                        "Whether {} is running cannot be told, so it is treated as running",
                        vm.vm_name
                    ));
                }
                None => {
                    return Some(format!("{} has a session that has not ended", vm.vm_name));
                }
            }
        }
        None
    }

    /// Whether any session on this agent is active, for tests and diagnostics.
    pub fn active_sessions(&self) -> Vec<Uuid> {
        self.journals
            .lock()
            .expect("poisoned")
            .values()
            .filter(|journal| journal.is_active())
            .map(|journal| journal.request.session_id)
            .collect()
    }

    /// Runs only on the blocking pool. The capture claim also protects remote cleanup after exit.
    pub fn capture_screen(
        self: &Arc<Self>,
        request: &crate::capture::CaptureCommand,
        filename: PathBuf,
    ) -> Result<(), crate::capture::CaptureFailure> {
        let mut captures = self.captures.lock().expect("poisoned");
        if captures.contains_key(&request.session_id) {
            return Err("A capture is already active".into());
        }
        let journal = self
            .journal(request.session_id)
            .ok_or("The session is unknown")?;
        if request.emulator_type != EmulatorType::Qemu
            || journal.request.emulator_type != EmulatorType::Qemu
            || journal.request.vm_name != request.vm_name
            || journal.state != AgentExecutionState::Running
        {
            return Err("The exact QEMU session is not running or is stopping".into());
        }
        if !filename.is_absolute() {
            return Err("Capture output must be an agent-generated absolute path".into());
        }
        let (process, qmp) = {
            let live = self.live.lock().expect("poisoned");
            let live = live
                .get(&request.session_id)
                .ok_or("The session has no verified process")?;
            if journal.process.as_ref() != Some(live.process.identity()) {
                return Err("Process identity mismatch".into());
            }
            (
                live.process.clone(),
                live.qmp
                    .clone()
                    .ok_or("QMP is unavailable after agent restart; start a new session")?,
            )
        };
        if !matches!(process.poll(), Ok(WaitOutcome::Running)) {
            return Err("QEMU exited".into());
        }
        if !qmp.is_connected() {
            self.send(Message::AgentVmExecutionStatus(self.status(&journal)));
            return Err("QMP is disconnected; start a new VM session".into());
        }
        captures.insert(request.session_id, journal.identity());
        drop(captures);
        let result = qmp
            .execute(
                crate::qmp::Command::Screendump { filename },
                Duration::from_secs(10),
            )
            .map(|_| ())
            .map_err(|error| {
                tracing::warn!(session_id = %request.session_id, %error, "QEMU screenshot command failed; output retained");
                let message = match error {
                    crate::qmp::QmpError::Refused { class, .. } => format!("QEMU refused screenshot capture ({class}); see the agent log"),
                    other => other.to_string(),
                };
                crate::capture::CaptureFailure { message, uncertain: true }
            });
        self.captures
            .lock()
            .expect("poisoned")
            .remove(&request.session_id);
        if !qmp.is_connected()
            && let Some(journal) = self.journal(request.session_id)
        {
            self.send(Message::AgentVmExecutionStatus(self.status(&journal)));
        }
        result
    }

    pub fn shutdown(&self) {
        // Emulators keep running. Their journals say so, and the next start finds them.
        self.stopping.cancel();
    }

    fn fail_new(&self, request: VmLaunchRequest, code: &str, message: String) {
        let session_id = request.session_id;
        tracing::warn!(%session_id, %code, %message, "Launch refused");
        let journal = Journal {
            request,
            managed_descriptor: None,
            package_id: None,
            package_placement: None,
            package_transport: None,
            temporary_emulator: None,
            state: AgentExecutionState::Failed,
            process: None,
            graceful: None,
            started_at: None,
            ended_at: Some(OffsetDateTime::now_utc()),
            exit_code: None,
            stop_requested_at: None,
            code: Some(code.to_owned()),
            message: Some(bounded(&message)),
        };
        if let Err(error) = self.persist(&journal) {
            tracing::error!(%error, %session_id, "Cannot record a refused launch");
        }
        self.send(Message::AgentVmExecutionStatus(self.status(&journal)));
    }

    fn launch(
        self: &Arc<Self>,
        request: VmLaunchRequest,
        package: Option<(Uuid, crate::emulator_package::PackageMetadata)>,
        volatile_emulator: bool,
        dry_run: bool,
    ) {
        let session_id = request.session_id;
        let package_id = package
            .as_ref()
            .map(|(_, package)| package.package_id.clone());
        if let Some(existing) = self.journal(session_id) {
            if existing.request == request
                && existing.package_id == package_id
                && existing
                    .managed_descriptor
                    .as_ref()
                    .is_none_or(|previous| package.as_ref() == Some(previous))
                && existing.temporary_emulator.is_some() == (volatile_emulator || dry_run)
                && existing
                    .temporary_emulator
                    .as_ref()
                    .is_some_and(|temp| temp.dry_run)
                    == dry_run
            {
                tracing::debug!(%session_id, "A repeated launch request; repeating the state");
                self.send(Message::AgentVmExecutionStatus(self.status(&existing)));
            } else {
                tracing::error!(%session_id, "Refused a repeated launch request with other identities");
            }
            return;
        }
        let vm = VmIdentity {
            emulator_type: request.emulator_type,
            vm_name: request.vm_name.clone(),
        };
        if dry_run
            && (volatile_emulator
                || request.version_id.is_none()
                || request.mode != ExecutionMode::RemoteVolatile
                || request.emulator_type != EmulatorType::Box86
                || package.is_none()
                || !cfg!(all(windows, target_arch = "x86_64")))
        {
            return self.fail_new(request, "dry_run_unavailable", "Dry Run requires a managed Windows x64 Agent and a prepared isolated working copy.".into());
        }
        // Each mode runs from exactly one place, and never from another one instead.
        let workspace_base = match (request.mode, request.workspace_id) {
            (ExecutionMode::Local, None) => None,
            (ExecutionMode::RemoteVolatile | ExecutionMode::RemoteSnapshot, Some(workspace_id)) => {
                if crate::workspaces::existing_vm_root(
                    &self.config.state_dir,
                    workspace_id,
                    request.emulator_type,
                    &request.vm_name,
                )
                .is_none()
                {
                    return self.fail_new(
                        request,
                        "workspace_unavailable",
                        "The working copy is not on this agent. Nothing was launched".to_owned(),
                    );
                }
                // A working copy prepared for one mode is never run in another.
                let allowed = crate::workspaces::read_record(&self.config.state_dir, workspace_id)
                    .is_some_and(|record| {
                        crate::workspaces::allows_session(&record, request.mode, dry_run)
                            && (!dry_run || request.version_id == Some(record.source_version_id))
                    });
                if !allowed {
                    return self.fail_new(
                        request,
                        "workspace_purpose_mismatch",
                        "This working copy was prepared for another mode. Nothing was launched"
                            .to_owned(),
                    );
                }
                Some(crate::workspaces::workspace_base(
                    &self.config.state_dir,
                    workspace_id,
                ))
            }
            _ => {
                return self.fail_new(
                    request,
                    "execution_mode_unavailable",
                    "A remote session runs a working copy, and only a remote session names one"
                        .to_owned(),
                );
            }
        };
        if let Some(reason) = self.activity(&vm) {
            return self.fail_new(request, "vm_already_running", reason);
        }
        if let Some(reason) = self.busy.get().and_then(|probe| probe(&vm)) {
            return self.fail_new(request, "vm_busy", reason);
        }
        let Some(emulator) = self.config.emulators.get(&request.emulator_type).cloned() else {
            return self.fail_new(
                request,
                "emulator_not_configured",
                format!("{} is not configured on this agent", vm.emulator_type),
            );
        };
        if emulator.managed_86box(request.emulator_type) != package.is_some() {
            return self.fail_new(
                request,
                "emulator_package_mode",
                "This 86Box operation needs a matching Agent mode. No fallback is allowed.".into(),
            );
        }
        let allocation_id = (volatile_emulator || dry_run).then(Uuid::new_v4);
        let journal = Journal {
            request,
            managed_descriptor: package.clone(),
            package_id: package_id.clone(),
            package_placement: None,
            package_transport: None,
            temporary_emulator: allocation_id.map(|allocation_id| TemporaryEmulator {
                allocation_id,
                dry_run,
                job_id: None,
                launched_at_uptime: None,
                boot_marker: None,
                cleaned: false,
            }),
            state: AgentExecutionState::Starting,
            process: None,
            graceful: None,
            started_at: None,
            ended_at: None,
            exit_code: None,
            stop_requested_at: None,
            code: package_id.as_ref().map(|_| "preparing_emulator".into()),
            message: package_id
                .as_ref()
                .map(|_| "Preparing emulator package".into()),
        };
        if let Err(error) = self.persist(&journal) {
            tracing::error!(%error, %session_id, "Cannot create a session journal");
            self.send(Message::AgentVmExecutionStatus(VmExecutionStatus {
                state: AgentExecutionState::Failed,
                code: Some("state_unwritable".to_owned()),
                message: Some("The agent cannot write to its state directory".to_owned()),
                ..self.status(&journal)
            }));
            self.journals.lock().expect("poisoned").remove(&session_id);
            return;
        }
        self.send(Message::AgentVmExecutionStatus(self.status(&journal)));

        let this = Arc::clone(self);
        if package.is_some() {
            this.managed_starts
                .lock()
                .expect("poisoned")
                .insert(session_id);
        }
        tokio::spawn(async move {
            let vm_name = vm.vm_name.clone();
            let base_path = workspace_base.unwrap_or_else(|| emulator.base_path.clone());
            let managed = package.is_some();
            let mut job_id = None;
            let _managed_start = managed.then_some(ManagedStart(&this, session_id));
            let volatile_vm = this
                .journal(session_id)
                .is_some_and(|journal| journal.request.mode == ExecutionMode::RemoteVolatile);
            let media_review = if vm.emulator_type == EmulatorType::Box86 {
                let base = base_path.clone();
                let source_base = emulator.base_path.clone();
                let name = vm_name.clone();
                let inspected = blocking(move || {
                    if volatile_vm {
                        crate::launcher::prepare_box86_workspace(
                            &base,
                            &source_base,
                            &name,
                            session_id,
                            dry_run,
                        )?;
                    }
                    let root = crate::launcher::vm_root(&base, &name, EmulatorType::Box86)?;
                    Ok::<_, LaunchError>(crate::launcher::review_box86_media(
                        &root,
                        volatile_vm,
                        session_id,
                    ))
                })
                .await;
                let review = match inspected {
                    Some(Ok(review)) => review,
                    Some(Err(error)) => {
                        this.fail_preparation(session_id, error.kind.code(), &error.message);
                        return;
                    }
                    None => {
                        this.fail_preparation(
                            session_id,
                            "launch_failed",
                            "The 86Box workspace could not be prepared.",
                        );
                        return;
                    }
                };
                if !review.warnings.is_empty() {
                    this.update(session_id, |journal| {
                        journal.code = Some("awaiting_media_confirmation".into());
                        journal.message = Some("Waiting for media confirmation".into());
                    });
                    let choice = match this.media_consent.get() {
                        Some(consent) => {
                            consent
                                .confirm(
                                    &this.outbound,
                                    session_id,
                                    crate::protocol::MediaChallengeKind::Launch,
                                    &review.warnings,
                                    &this.stopping,
                                )
                                .await
                        }
                        None => Err(crate::media_consent::ConsentError::Unavailable),
                    };
                    if let Err(cause) = choice {
                        this.fail_preparation(session_id, cause.code(), cause.message());
                        return;
                    }
                    this.update(session_id, |journal| {
                        journal.code = managed.then(|| "preparing_emulator".into());
                        journal.message = managed.then(|| "Preparing emulator package".into());
                    });
                }
                Some(review)
            } else {
                None
            };
            let payload = if let Some((repository, expected)) = package {
                let stage = |phase: &'static str| {
                    this.update(session_id, |journal| {
                        journal.code = Some(phase.into());
                        journal.message = Some(
                            match phase {
                                "downloading_emulator" => "Downloading emulator package",
                                "installing_emulator" => "Installing emulator package",
                                _ => "Verifying emulator package",
                            }
                            .into(),
                        );
                    })
                };
                let _guard = this.package_preparation.lock().await;
                let result = match this.package_repositories.get() {
                    Some(provider) => {
                        crate::managed_package::prepare(
                            &this.config.state_dir,
                            &expected,
                            repository,
                            provider.as_ref(),
                            &this.stopping,
                            if let Some(allocation_id) = allocation_id.filter(|_| dry_run) {
                                crate::managed_package::Acquisition::ReuseOrTemporary(allocation_id)
                            } else if let Some(allocation_id) = allocation_id {
                                crate::managed_package::Acquisition::Volatile(allocation_id)
                            } else {
                                crate::managed_package::Acquisition::Persistent
                            },
                            stage,
                            || {
                                !this
                                    .journals
                                    .lock()
                                    .expect("poisoned")
                                    .values()
                                    .any(|journal| {
                                        journal.request.session_id != session_id
                                        && journal.is_active()
                                        && journal.package_placement
                                            != Some(
                                                crate::managed_package::PackagePlacement::Temporary,
                                            )
                                        && journal.package_id.as_deref()
                                            == Some(expected.package_id.as_str())
                                        && (journal.process.is_some()
                                            || !journal.code.as_deref().is_some_and(|code| {
                                                matches!(
                                                    code,
                                                    "preparing_emulator"
                                                        | "downloading_emulator"
                                                        | "installing_emulator"
                                                        | "verifying_emulator"
                                                )
                                            }))
                                    })
                            },
                        )
                        .await
                    }
                    None => Err("Managed repository provider is not available".into()),
                };
                match result {
                    Ok(payload) => {
                        let boot_marker = if allocation_id.is_some() {
                            blocking(process::managed_boot_marker).await.flatten()
                        } else {
                            None
                        };
                        let Some(mut spawn_boundary) = this.journal(session_id) else {
                            return;
                        };
                        if spawn_boundary.state != AgentExecutionState::Starting {
                            return;
                        }
                        spawn_boundary.code = Some("starting_managed_vm".into());
                        spawn_boundary.message = Some("Starting VM".into());
                        spawn_boundary.package_placement = Some(payload.placement);
                        spawn_boundary.package_transport = payload.transport;
                        if let Some(temporary) = &mut spawn_boundary.temporary_emulator {
                            temporary.job_id = Some(Uuid::new_v4());
                            temporary.launched_at_uptime = process::managed_uptime();
                            temporary.boot_marker = boot_marker;
                            job_id = temporary.job_id;
                        }
                        if let Err(error) = this.persist(&spawn_boundary) {
                            tracing::error!(%session_id, %error, "Cannot record managed spawn boundary");
                            this.update(session_id, |journal| {
                                journal.state = AgentExecutionState::Failed;
                                journal.ended_at = Some(OffsetDateTime::now_utc());
                                journal.code = Some("state_unwritable".into());
                                journal.message = Some(
                                    "Cannot record managed launch. No process was started.".into(),
                                );
                            });
                            return;
                        }
                        this.send(Message::AgentVmExecutionStatus(
                            this.status(&spawn_boundary),
                        ));
                        Some(payload.payload)
                    }
                    Err(error) => {
                        this.update(session_id, |journal| {
                            journal.state = AgentExecutionState::Failed;
                            journal.ended_at = Some(OffsetDateTime::now_utc());
                            journal.code = Some("emulator_preparation_failed".into());
                            journal.message = Some(bounded(&error));
                        });
                        return;
                    }
                }
            } else {
                None
            };
            let state_dir = this.config.state_dir.clone();
            let planned = blocking(move || {
                let plan = if let Some(payload) = payload.as_ref() {
                    crate::launcher::plan_managed_box86(payload, &base_path, &vm.vm_name)?
                } else {
                    plan_launch(
                        vm.emulator_type,
                        &emulator.executable,
                        &base_path,
                        &vm.vm_name,
                    )?
                };
                if let Some(review) = media_review
                    && review != crate::launcher::review_box86_media(&plan.spawn.working_dir, volatile_vm, session_id)
                {
                    return Err(LaunchError {
                        kind: crate::launcher::LaunchErrorKind::MediaSourceChanged,
                        message: "The 86Box media changed after inspection. Start again to review the current media.".into(),
                    });
                }
                tracing::info!(
                    %session_id,
                    program = %plan.spawn.program.display(),
                    args = ?plan.spawn.args,
                    directory = %plan.spawn.working_dir.display(),
                    source = %plan.source,
                    "Starting an emulator"
                );
                let started = if let Some(job_id) = job_id {
                    process::spawn_managed_job_with_witness(
                        &plan.spawn,
                        job_id,
                        Some((&state_dir, session_id)),
                    )
                } else if dry_run {
                    return Err(LaunchError {
                        kind: crate::launcher::LaunchErrorKind::ExecutableInvalid,
                        message: "Cannot start Dry Run without a tracked Windows process group"
                            .into(),
                    });
                } else if managed {
                    process::spawn_managed(&plan.spawn)
                } else {
                    process::spawn(&plan.spawn)
                };
                let (handle, qmp) = started.map_err(|error| LaunchError {
                    kind: crate::launcher::LaunchErrorKind::ExecutableInvalid,
                    message: error.to_string(),
                })?;
                Ok::<_, LaunchError>((plan.graceful, handle, qmp, plan.interactive_window))
            })
            .await;
            let (graceful, handle, qmp, interactive_window) = match planned {
                Some(Ok(started)) => started,
                Some(Err(error)) => {
                    let code = if matches!(
                        error.kind,
                        crate::launcher::LaunchErrorKind::ExecutableInvalid
                    ) && error.message.starts_with("cannot start")
                    {
                        "launch_failed"
                    } else {
                        error.kind.code()
                    };
                    tracing::warn!(%session_id, %vm_name, code, message = %error.message, "Launch failed");
                    this.update(session_id, |journal| {
                        journal.state = AgentExecutionState::Failed;
                        journal.ended_at = Some(OffsetDateTime::now_utc());
                        journal.code = Some(code.to_owned());
                        journal.message = Some(bounded(&error.message));
                    });
                    return;
                }
                None => {
                    if job_id.is_some() {
                        this.job_unknown(session_id, "Temporary emulator startup ended without a process receipt. No files were removed.".into());
                        return;
                    }
                    this.update(session_id, |journal| {
                        journal.state = AgentExecutionState::Failed;
                        journal.ended_at = Some(OffsetDateTime::now_utc());
                        journal.code = Some("internal_error".to_owned());
                    });
                    return;
                }
            };
            let identity = handle.identity().clone();
            let graceful_kind = Graceful::from(graceful);
            this.live.lock().expect("poisoned").insert(
                session_id,
                Live {
                    process: Arc::new(handle),
                    qmp: qmp.map(Arc::new),
                },
            );
            this.update(session_id, |journal| {
                journal.process = Some(identity.clone());
                journal.graceful = Some(graceful_kind);
                journal.started_at = Some(OffsetDateTime::now_utc());
                if graceful_kind == Graceful::QmpPowerdown && journal.message.is_none() {
                    let connected = this
                        .live
                        .lock()
                        .expect("poisoned")
                        .get(&session_id)
                        .is_some_and(|live| live.qmp.is_some());
                    if !connected {
                        journal.code = Some("graceful_stop_unavailable".to_owned());
                        journal.message = Some(
                            "QEMU's monitor did not answer, so only a forced stop is possible"
                                .to_owned(),
                        );
                    }
                }
            });
            tracing::info!(%session_id, pid = identity.pid, "Emulator started");

            // A process that ends at once failed to start, whatever its exit code says.
            let process = this.process(session_id);
            let grace = this.config.settings.start_grace;
            let early = match process {
                Some(process) => blocking(move || process.wait(grace)).await,
                None => None,
            };
            match early {
                Some(Ok(WaitOutcome::Exited(code))) => {
                    this.live.lock().expect("poisoned").remove(&session_id);
                    this.update(session_id, |journal| {
                        journal.state = AgentExecutionState::Failed;
                        journal.ended_at = Some(OffsetDateTime::now_utc());
                        journal.exit_code = Some(code);
                        journal.code = Some("launch_exited_early".to_owned());
                        journal.message = Some(format!(
                            "The emulator exited with code {code} within {} seconds of starting. Check \
                             its configuration by starting it by hand",
                            grace.as_secs()
                        ));
                    });
                }
                _ => {
                    if managed {
                        let process = this.process(session_id);
                        let readiness_name = vm_name.clone();
                        let ready = blocking(move || {
                            let process = process?;
                            let deadline = std::time::Instant::now() + Duration::from_secs(12);
                            while std::time::Instant::now() < deadline {
                                if process::managed_window_ready(&process, readiness_name.as_str())
                                {
                                    return Some(true);
                                }
                                if let Ok(WaitOutcome::Exited(_)) =
                                    process.wait(Duration::from_millis(150))
                                {
                                    return Some(false);
                                }
                            }
                            process.terminate(1).ok()?;
                            matches!(
                                process.wait(Duration::from_secs(5)),
                                Ok(WaitOutcome::Exited(_))
                            )
                            .then_some(false)
                        })
                        .await
                        .flatten();
                        if ready != Some(true) {
                            if ready == Some(false) {
                                this.live.lock().expect("poisoned").remove(&session_id);
                            }
                            this.update(session_id, |journal| {
                                journal.state = if ready == Some(false) { AgentExecutionState::Failed } else { AgentExecutionState::Unknown };
                                journal.ended_at = (ready == Some(false)).then(OffsetDateTime::now_utc);
                                journal.code = Some("managed_start_unconfirmed".into());
                                journal.message = Some("86Box did not present a usable VM window. Check the configuration and required ROMs; guest boot was not confirmed.".into());
                            });
                            if ready.is_none() {
                                this.watch(session_id);
                            }
                            return;
                        }
                    }
                    this.update(session_id, |journal| {
                        if journal.state == AgentExecutionState::Starting {
                            journal.state = AgentExecutionState::Running;
                            if managed {
                                journal.code = None;
                                journal.message = None;
                            }
                        }
                    });
                    this.watch(session_id);
                    if interactive_window
                        && this.config.settings.bring_to_foreground
                        && this
                            .journal(session_id)
                            .is_some_and(|journal| journal.state == AgentExecutionState::Running)
                        && let Some(process) = this.process(session_id)
                    {
                        let box86 = graceful_kind == Graceful::CloseWindow;
                        let _ = blocking(move || {
                            let kind = if box86 {
                                process::WindowKind::Box86(vm_name.as_str())
                            } else {
                                process::WindowKind::Qemu
                            };
                            process::foreground(&process, kind, Duration::from_secs(3));
                        })
                        .await;
                    }
                }
            }
        });
    }

    fn process(&self, session_id: Uuid) -> Option<Arc<ProcessHandle>> {
        self.live
            .lock()
            .expect("poisoned")
            .get(&session_id)
            .map(|live| Arc::clone(&live.process))
    }

    /// Waits for the process to end, a slice at a time, and records how it ended.
    fn watch(self: &Arc<Self>, session_id: Uuid) {
        let this = Arc::clone(self);
        tokio::spawn(async move {
            loop {
                if this.stopping.is_cancelled() {
                    return;
                }
                let Some(process) = this.process(session_id) else {
                    return;
                };
                match blocking(move || process.wait(WAIT_SLICE)).await {
                    Some(Ok(WaitOutcome::Running)) => continue,
                    Some(Ok(WaitOutcome::Exited(code))) => {
                        this.live.lock().expect("poisoned").remove(&session_id);
                        tracing::info!(%session_id, code, "Emulator ended");
                        this.update(session_id, |journal| {
                            let stopped = journal.stop_requested_at.is_some();
                            journal.state = if stopped {
                                AgentExecutionState::Stopped
                            } else {
                                AgentExecutionState::Exited
                            };
                            journal.ended_at = Some(OffsetDateTime::now_utc());
                            journal.exit_code = Some(code);
                            if journal.code.as_deref() != Some("forced") {
                                journal.code = None;
                                journal.message = None;
                            }
                        });
                        return;
                    }
                    Some(Err(error)) => {
                        tracing::warn!(%error, %session_id, "Cannot wait for an emulator");
                        tokio::time::sleep(WAIT_SLICE).await;
                    }
                    None => return,
                }
            }
        });
    }

    fn stop(self: &Arc<Self>, request: VmStopRequest) {
        let session_id = request.session_id;
        let captures = self.captures.lock().expect("poisoned");
        let Some(journal) = self.journal(session_id) else {
            tracing::warn!(%session_id, "A stop request for a session this agent does not know");
            return;
        };
        if journal.request.emulator_type != request.emulator_type
            || journal.request.vm_name != request.vm_name
        {
            tracing::error!(%session_id, "Refused a stop request that names another VM");
            return;
        }
        if !journal.is_active() {
            self.send(Message::AgentVmExecutionStatus(self.status(&journal)));
            return;
        }
        if self
            .media_consent
            .get()
            .is_some_and(|consent| consent.cancel_operation(session_id))
        {
            return;
        }
        let live = {
            let live = self.live.lock().expect("poisoned");
            live.get(&session_id)
                .map(|live| (Arc::clone(&live.process), live.qmp.clone()))
        };
        let Some((process, qmp)) = live else {
            let job = self
                .orphan_jobs
                .lock()
                .expect("poisoned")
                .get(&session_id)
                .cloned();
            if let Some(job) = job {
                if request.force {
                    match job.terminate(1) {
                        Ok(()) => self.update(session_id, |journal| {
                            journal.stop_requested_at = Some(OffsetDateTime::now_utc());
                            journal.state = AgentExecutionState::Stopping;
                        }),
                        Err(error) => self.job_unknown(
                            session_id,
                            format!("Cannot terminate the recovered process group: {error}"),
                        ),
                    }
                } else {
                    self.job_unknown(
                        session_id,
                        "The original window is not available. Force stop is required.".into(),
                    );
                }
                return;
            }
            self.update(session_id, |journal| {
                journal.code = Some("stop_unavailable".to_owned());
                journal.message = Some(
                    "The agent has no verified handle on this emulator, so it will not stop anything"
                        .to_owned(),
                );
            });
            return;
        };
        let graceful = journal.graceful;
        let timeout = self.config.settings.stop_timeout;
        self.update(session_id, |journal| {
            journal
                .stop_requested_at
                .get_or_insert_with(OffsetDateTime::now_utc);
            journal.state = AgentExecutionState::Stopping;
            journal.code = request.force.then(|| "forced".to_owned());
            journal.message = None;
        });

        drop(captures);
        let this = Arc::clone(self);
        tokio::spawn(async move {
            if request.force {
                tracing::warn!(%session_id, pid = process.identity().pid, "Forced stop requested");
                let terminated = blocking(move || {
                    // QEMU can still be asked to quit at once, which closes its disk images properly.
                    if let Some(qmp) = qmp
                        && qmp
                            .execute(crate::qmp::Command::Quit, Duration::from_secs(2))
                            .is_ok()
                        && matches!(
                            process.wait(Duration::from_secs(5)),
                            Ok(WaitOutcome::Exited(_))
                        )
                    {
                        return Ok(());
                    }
                    process.terminate(1)
                })
                .await;
                if let Some(Err(error)) = terminated {
                    this.update(session_id, |journal| {
                        journal.state = AgentExecutionState::Running;
                        journal.code = Some("stop_failed".to_owned());
                        journal.message = Some(bounded(&format!(
                            "The emulator could not be ended: {error}"
                        )));
                    });
                }
                return;
            }

            let asked = blocking(move || match graceful {
                Some(Graceful::CloseWindow) => {
                    if process::close_windows(&process) > 0 {
                        Ok(())
                    } else {
                        Err("The emulator has no window that can be asked to close".to_owned())
                    }
                }
                Some(Graceful::QmpPowerdown) => match qmp {
                    Some(qmp) => qmp
                        .execute(crate::qmp::Command::Powerdown, Duration::from_secs(5))
                        .map(|_| ())
                        .map_err(|error| error.to_string()),
                    None => {
                        Err("QEMU's monitor is not connected to this run of the agent".to_owned())
                    }
                },
                None => Err("This session has no way to be stopped gracefully".to_owned()),
            })
            .await
            .unwrap_or_else(|| Err("internal error".to_owned()));
            if let Err(message) = asked {
                this.update(session_id, |journal| {
                    if journal.state == AgentExecutionState::Stopping {
                        journal.state = AgentExecutionState::Running;
                    }
                    journal.code = Some("graceful_stop_unavailable".to_owned());
                    journal.message =
                        Some(bounded(&format!("{message}. A forced stop is possible")));
                });
                return;
            }
            tracing::info!(%session_id, "Graceful stop requested");
            tokio::time::sleep(timeout).await;
            if this
                .journal(session_id)
                .is_some_and(|journal| journal.state == AgentExecutionState::Stopping)
            {
                this.update(session_id, |journal| {
                    journal.state = AgentExecutionState::Running;
                    journal.code = Some("stop_timeout".to_owned());
                    journal.message = Some(format!(
                        "The emulator was asked to stop and is still running after {} seconds. The guest \
                         may be waiting for someone, or may not support it. A forced stop is possible",
                        timeout.as_secs()
                    ));
                });
            }
        });
    }

    /// The server has recorded the end. An `unknown` session can be dismissed too, by an administrator.
    fn acknowledged(&self, ack: &VmExecutionAck) {
        let session_id = ack.session_id;
        let Some(mut journal) = self.journal(session_id) else {
            return;
        };
        let dismissable = journal.state == AgentExecutionState::Unknown
            && !self
                .live
                .lock()
                .expect("poisoned")
                .contains_key(&session_id);
        if journal.is_active() && (!dismissable || journal.temporary_emulator.is_some()) {
            tracing::warn!(%session_id, "Ignored an acknowledgement for a session that is still running");
            return;
        }
        if journal
            .temporary_emulator
            .as_ref()
            .is_some_and(|temp| !temp.cleaned)
        {
            self.cleanup_temporary(&mut journal);
            if journal
                .temporary_emulator
                .as_ref()
                .is_some_and(|temp| !temp.cleaned)
            {
                if let Err(error) = self.persist(&journal) {
                    tracing::error!(%session_id, %error, "Cannot persist temporary package cleanup failure");
                }
                return;
            }
        }
        if let Err(error) = fs::remove_file(self.journal_path(session_id))
            && error.kind() != std::io::ErrorKind::NotFound
        {
            tracing::warn!(%session_id, %error, "Cannot remove the acknowledged session journal");
            return;
        }
        self.journals.lock().expect("poisoned").remove(&session_id);
        if let Some(job) = journal.temporary_emulator.and_then(|temp| temp.job_id) {
            let _ = fs::remove_file(process::managed_job_receipt(&self.config.state_dir, job));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::creation_timestamp;

    #[test]
    fn windows_creation_times_become_timestamps() {
        // 2024-01-01T00:00:00Z
        let time = creation_timestamp(133_485_408_000_000_000).unwrap();
        assert_eq!(time.unix_timestamp(), 1_704_067_200);
    }
}
