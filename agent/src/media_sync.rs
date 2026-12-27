//! Keeps a VM's screenshots on the server, for as long as the agent runs, whether the VM is running or not.
//!
//! What it knows comes from three places. The server says which VMs this agent is responsible for, and
//! which hashes it already holds. The disk says which files exist. [`MediaQueue`] remembers the rest, so
//! that a restart does not read every screenshot again. Bytes go over authenticated HTTP(S) to the API:
//! never through the archive repository, and never in a WebSocket message.
//!
//! Filesystem notifications make this quick, and are not trusted: a periodic reconciliation repeats
//! everything, so a missed event only costs time. Notifications only ever mark a VM as worth scanning.
//! All the decisions, and every safety check, are in the scan.
//!
//! One recursive watch is held on each emulator's base path, rather than one on each VM. A handle inside
//! a VM directory would stop that directory from being renamed on Windows, which a transfer depends on.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use futures_util::future::BoxFuture;
use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use serde::Deserialize;
use time::OffsetDateTime;
use time::format_description::well_known::Rfc3339;
use tokio::sync::{Notify, mpsc};
use url::Url;
use uuid::Uuid;

use crate::config::{EmulatorConfig, MediaSettings};
use crate::credentials::Secret;
use crate::emulators::{EmulatorType, VmIdentity, VmName};
use crate::media::{
    MediaFileProblem, MediaScan, MediaScanLimits, MediaStamp, hash_media_file, open_media_file,
    scan_vm_media,
};
use crate::media_queue::{
    EntryError, EntryState, MediaQueue, QueueEntry, RetryPolicy, spool_dir, vm_key,
};
use crate::packaging::resolve_vm_root;
use crate::protocol::{
    AGENT_MAX_MESSAGE_BYTES, MEDIA_STATUS_MAX_VMS, MediaSyncStatus, MediaSyncVmStatus, Message,
    PROTOCOL_VERSION,
};
use crate::repository::CancelFlag;

/// How many hashes one question to the server can ask about. Mirrors `MEDIA_ACK_QUERY_MAX`.
pub const ACK_QUERY_MAX: usize = 256;
const EVENT_CAPACITY: usize = 256;
const DEBOUNCE: Duration = Duration::from_millis(250);
const API_RETRY_INITIAL: Duration = Duration::from_secs(1);
const API_RETRY_CEILING: Duration = Duration::from_secs(60);
/// The most the media spool holds at once. Screenshots are volatile: past this, copies of a removed VM's
/// pending screenshots are not made, and the removal says how many were lost (decision 0051).
pub const SPOOL_MAX_BYTES: u64 = 1024 * 1024 * 1024;

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |elapsed| elapsed.as_millis() as u64)
}

/// What has to change before a blocked request is worth repeating.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BlockReason {
    /// The credential was refused. Nothing can succeed until the connection proves it works again.
    Credential,
    /// This VM is unknown to the server, or is not this agent's. It may become so later.
    Vm,
}

/// What became of a request to the server.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ApiFailure {
    /// Trying again later may work: the network, or a server that is busy or restarting.
    Transient { code: String, message: String },
    /// These bytes were refused for what they are. Sending them again cannot help.
    Permanent { code: String, message: String },
    /// Authorization or the VM's registration is the problem. Repeating the request on a timer would do
    /// nothing but load the server, so it waits for a real change. Nothing is discarded.
    Blocked {
        code: String,
        message: String,
        reason: BlockReason,
    },
}

impl ApiFailure {
    pub fn entry_error(&self) -> EntryError {
        match self {
            Self::Transient { code, message }
            | Self::Permanent { code, message }
            | Self::Blocked { code, message, .. } => EntryError {
                code: code.clone(),
                message: message.clone(),
            },
        }
    }

    pub fn block_reason(&self) -> Option<BlockReason> {
        match self {
            Self::Blocked { reason, .. } => Some(*reason),
            _ => None,
        }
    }

    pub fn is_permanent(&self) -> bool {
        matches!(self, Self::Permanent { .. })
    }
}

/// What an answer means for trying again. See decision 0026.
///
/// - 400, 413, 415 and 422: the bytes themselves were refused, permanently, unless the file changes.
/// - 401: the credential was refused. A revoked agent stops on its connection, and a recoverable problem
///   recovers there too, so uploads wait for the connection to prove itself again.
/// - 403 and a 404 from the API: the association is the problem, and only the server listing the VM again
///   makes another attempt worth anything. A 404 with no API error code is a proxy, not an answer.
/// - Everything else, such as 408, 429 and 5xx: passing, with backoff.
pub fn classify_response(status: u16, code: &str, message: &str) -> ApiFailure {
    let failure = |permanent: bool| {
        let code = code.to_owned();
        let message = message.to_owned();
        if permanent {
            ApiFailure::Permanent { code, message }
        } else {
            ApiFailure::Transient { code, message }
        }
    };
    let blocked = |reason: BlockReason| ApiFailure::Blocked {
        code: code.to_owned(),
        message: message.to_owned(),
        reason,
    };
    match (status, code) {
        // Bytes changed on the way or on the disk. The next scan notices if it was the disk.
        (_, "hash_mismatch") => failure(false),
        (400 | 413 | 415 | 422, _) => failure(true),
        (401, _) => blocked(BlockReason::Credential),
        (403, _) => blocked(BlockReason::Vm),
        (404, "vm_not_registered" | "vm_not_found") => blocked(BlockReason::Vm),
        _ => failure(false),
    }
}

/// The server's side of synchronization. Tests use a stand-in whose failures can be chosen.
pub trait MediaApi: Send + Sync {
    /// The VMs this agent is responsible for, and the server's size limit.
    fn list_vms(&self) -> BoxFuture<'_, Result<AgentMediaVms, ApiFailure>>;

    /// Which of these hashes the server holds for this VM.
    fn acknowledged<'a>(
        &'a self,
        vm: &'a VmIdentity,
        hashes: &'a [String],
    ) -> BoxFuture<'a, Result<BTreeSet<String>, ApiFailure>>;

    fn upload<'a>(
        &'a self,
        vm: &'a VmIdentity,
        entry: &'a QueueEntry,
        file: std::fs::File,
    ) -> BoxFuture<'a, Result<(), ApiFailure>>;
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AgentMediaVms {
    pub vms: Vec<VmIdentity>,
    pub max_upload_bytes: u64,
}

/// The real server, over HTTP(S). Redirects are not followed, since one could carry the credential to
/// another host or from https down to http, and the address was checked when the agent started.
pub struct HttpMediaApi {
    client: reqwest::Client,
    base: Url,
    credential: Secret,
}

#[derive(Deserialize)]
struct ErrorEnvelope {
    error: ErrorBody,
}

#[derive(Deserialize)]
struct ErrorBody {
    code: String,
    message: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct VmListBody {
    vms: Vec<VmListEntry>,
    max_upload_bytes: u64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct VmListEntry {
    emulator_type: EmulatorType,
    vm_name: VmName,
}

#[derive(Deserialize)]
struct AckBody {
    acknowledged: Vec<String>,
}

fn network_failure(error: &reqwest::Error) -> ApiFailure {
    // Without the URL: it holds nothing secret, but a message should say what happened and no more.
    let message = if error.is_timeout() {
        "The server took too long to answer".to_owned()
    } else if error.is_connect() {
        "Cannot connect to the server".to_owned()
    } else {
        "The connection to the server failed".to_owned()
    };
    ApiFailure::Transient {
        code: "server_unreachable".to_owned(),
        message,
    }
}

async fn failure_from(response: reqwest::Response) -> ApiFailure {
    let status = response.status().as_u16();
    match response.json::<ErrorEnvelope>().await {
        Ok(body) => classify_response(status, &body.error.code, &body.error.message),
        Err(_) => classify_response(
            status,
            "server_error",
            &format!("The server answered {status}"),
        ),
    }
}

/// Keeps a path readable in a header: everything but the characters that need no escaping is encoded.
fn percent_encode(text: &str) -> String {
    let mut encoded = String::with_capacity(text.len());
    for byte in text.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~' | b'/') {
            encoded.push(byte as char);
        } else {
            encoded.push_str(&format!("%{byte:02X}"));
        }
    }
    encoded
}

impl HttpMediaApi {
    pub fn new(api_url: &Url, credential: Secret) -> Result<Self, String> {
        let client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(15))
            .build()
            .map_err(|error| error.without_url().to_string())?;
        Ok(Self {
            client,
            base: api_url.clone(),
            credential,
        })
    }

    fn endpoint(&self, segments: &[&str]) -> Url {
        let mut url = self.base.clone();
        if let Ok(mut path) = url.path_segments_mut() {
            path.pop_if_empty()
                .extend(["api", "v1", "agent", "media"])
                .extend(segments);
        }
        url
    }

    fn authorized(&self, request: reqwest::RequestBuilder) -> reqwest::RequestBuilder {
        // Built separately from the URL, and never printed: the header is the only place the token goes.
        let mut value =
            reqwest::header::HeaderValue::from_str(&format!("Bearer {}", self.credential.expose()))
                .unwrap_or_else(|_| reqwest::header::HeaderValue::from_static("Bearer invalid"));
        value.set_sensitive(true);
        request
            .header(reqwest::header::AUTHORIZATION, value)
            .header("x-emucat-protocol-version", PROTOCOL_VERSION.to_string())
    }
}

/// A VirtualBox screenshot (decision 0046): the same upload, under the catalog VM, with the capture's own label.
impl crate::virtualbox_capture::CaptureUploader for HttpMediaApi {
    fn upload<'a>(
        &'a self,
        vm_name: &'a VmName,
        capture_id: Uuid,
        sha256: &'a str,
        file: &'a Path,
    ) -> BoxFuture<'a, Result<(), ApiFailure>> {
        Box::pin(async move {
            let opened = std::fs::File::open(file).map_err(|error| ApiFailure::Permanent {
                code: "capture_unreadable".to_owned(),
                message: format!("Cannot read the screenshot: {}", error.kind()),
            })?;
            let size = opened
                .metadata()
                .map_err(|_| ApiFailure::Permanent {
                    code: "capture_unreadable".to_owned(),
                    message: "Cannot read the screenshot".to_owned(),
                })?
                .len();
            let url =
                self.endpoint(&["vms", "virtualbox", vm_name.as_str(), "screenshots", sha256]);
            let captured_at = OffsetDateTime::now_utc()
                .format(&Rfc3339)
                .unwrap_or_default();
            let mut request = self
                .authorized(self.client.put(url))
                .header(reqwest::header::CONTENT_TYPE, "application/octet-stream")
                .header(reqwest::header::CONTENT_LENGTH, size)
                .header(
                    "x-emucat-source-path",
                    percent_encode(&crate::virtualbox_capture::source_label(capture_id)),
                )
                .header("x-emucat-capture-id", capture_id.to_string());
            if !captured_at.is_empty() {
                request = request.header("x-emucat-captured-at", captured_at);
            }
            let response = request
                .body(reqwest::Body::from(tokio::fs::File::from_std(opened)))
                .timeout(Duration::from_secs(600))
                .send()
                .await
                .map_err(|error| network_failure(&error))?;
            if response.status().is_success() {
                Ok(())
            } else {
                Err(failure_from(response).await)
            }
        })
    }
}

impl MediaApi for HttpMediaApi {
    fn list_vms(&self) -> BoxFuture<'_, Result<AgentMediaVms, ApiFailure>> {
        Box::pin(async move {
            let response = self
                .authorized(self.client.get(self.endpoint(&["vms"])))
                .timeout(Duration::from_secs(30))
                .send()
                .await
                .map_err(|error| network_failure(&error))?;
            if !response.status().is_success() {
                return Err(failure_from(response).await);
            }
            let body: VmListBody = response
                .json()
                .await
                .map_err(|error| network_failure(&error))?;
            Ok(AgentMediaVms {
                vms: body
                    .vms
                    .into_iter()
                    .map(|vm| VmIdentity {
                        emulator_type: vm.emulator_type,
                        vm_name: vm.vm_name,
                    })
                    .collect(),
                max_upload_bytes: body.max_upload_bytes,
            })
        })
    }

    fn acknowledged<'a>(
        &'a self,
        vm: &'a VmIdentity,
        hashes: &'a [String],
    ) -> BoxFuture<'a, Result<BTreeSet<String>, ApiFailure>> {
        Box::pin(async move {
            let mut held = BTreeSet::new();
            for chunk in hashes.chunks(ACK_QUERY_MAX) {
                let emulator = vm.emulator_type.to_string();
                let url =
                    self.endpoint(&["vms", &emulator, vm.vm_name.as_str(), "acknowledgements"]);
                let response = self
                    .authorized(self.client.post(url))
                    .json(&serde_json::json!({ "sha256": chunk }))
                    .timeout(Duration::from_secs(30))
                    .send()
                    .await
                    .map_err(|error| network_failure(&error))?;
                if !response.status().is_success() {
                    return Err(failure_from(response).await);
                }
                let body: AckBody = response
                    .json()
                    .await
                    .map_err(|error| network_failure(&error))?;
                held.extend(body.acknowledged);
            }
            Ok(held)
        })
    }

    fn upload<'a>(
        &'a self,
        vm: &'a VmIdentity,
        entry: &'a QueueEntry,
        file: std::fs::File,
    ) -> BoxFuture<'a, Result<(), ApiFailure>> {
        Box::pin(async move {
            let emulator = vm.emulator_type.to_string();
            let url = self.endpoint(&[
                "vms",
                &emulator,
                vm.vm_name.as_str(),
                "screenshots",
                &entry.sha256,
            ]);
            let captured_at = OffsetDateTime::from(entry.stamp.modified())
                .format(&Rfc3339)
                .unwrap_or_default();
            let mut request = self
                .authorized(self.client.put(url))
                .header(reqwest::header::CONTENT_TYPE, "application/octet-stream")
                .header(reqwest::header::CONTENT_LENGTH, entry.stamp.size_bytes)
                .header("x-emucat-source-path", percent_encode(&entry.source_path));
            if let Some(id) = entry.capture_id {
                request = request.header("x-emucat-capture-id", id.to_string());
            }
            if !captured_at.is_empty() {
                request = request.header("x-emucat-captured-at", captured_at);
            }
            let response = request
                .body(reqwest::Body::from(tokio::fs::File::from_std(file)))
                .timeout(Duration::from_secs(600))
                .send()
                .await
                .map_err(|error| network_failure(&error))?;
            if response.status().is_success() {
                Ok(())
            } else {
                Err(failure_from(response).await)
            }
        })
    }
}

/// What a transfer needs from synchronization, in order to prove that nothing would be lost. Implemented
/// here, and by a stand-in in tests of the registration workflow.
pub trait MediaPreservation: Send + Sync {
    fn set_capture_reporter(&self, _reporter: Arc<dyn Fn() + Send + Sync>) {}
    fn enqueue_capture(&self, _id: Uuid, _vm: &VmIdentity, _hash: &str, _stamp: MediaStamp) {}
    fn capture_error(&self, _id: Uuid, _vm: &VmIdentity) -> Option<EntryError> {
        None
    }
    fn retry_capture(&self, _id: Uuid, _vm: &VmIdentity) {}
    fn forget_capture(&self, _id: Uuid, _vm: &VmIdentity) {}

    /// Looks at this VM now, rather than at the next reconciliation.
    fn request_sync(&self, vm: &VmIdentity);

    /// Stops or resumes touching this VM's files, so that a removal can move the directory.
    fn hold(&self, vm: &VmIdentity, held: bool);

    /// Called with the directory that is about to be deleted, once nothing can reach it any more. Every
    /// screenshot in it that is not already known to be on the server (or refused by it) is copied into the
    /// agent's media spool and queued, so that it is still uploaded after the directory is gone. Nothing is
    /// claimed to be uploaded, and nothing here can stop the removal: what cannot be copied is reported as
    /// lost. Blocking. See decision 0051.
    fn detach_pending(&self, _vm: &VmIdentity, _root: &Path) -> DetachReport {
        DetachReport::default()
    }

    fn purge_vm_queue(&self, _vm: &VmIdentity) -> Result<(), String> {
        Err("The media synchronizer cannot verify removal of this VM's queued media".to_owned())
    }
}

/// What became of a removed directory's screenshots.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct DetachReport {
    /// Copied into the spool, and queued for upload.
    pub spooled: usize,
    /// Already on the server, or deleted there on purpose, or refused by it: nothing to keep.
    pub settled: usize,
    /// Screenshots that will not be uploaded, with the reason. They go with the directory.
    pub lost: Vec<String>,
}

impl DetachReport {
    /// One sentence for an operation's result, or nothing when every screenshot was accounted for.
    pub fn summary(&self) -> Option<String> {
        if self.lost.is_empty() {
            return None;
        }
        let shown: Vec<&str> = self.lost.iter().take(3).map(String::as_str).collect();
        Some(format!(
            "{} screenshot(s) that had not reached the server were deleted with the directory: {}",
            self.lost.len(),
            shown.join("; ")
        ))
    }
}

struct UploadDone {
    emulator: EmulatorType,
    vm_name: VmName,
    source_path: String,
    /// The entry's key within its VM: the source path, or the spool name of a spooled copy.
    key_path: String,
    spool: Option<String>,
    sha256: String,
    short_hash: String,
    attempt: u32,
    outcome: UploadOutcome,
}

enum UploadOutcome {
    Uploaded,
    Failed(ApiFailure),
    /// The file is not what was hashed any more. A scan decides what it is now.
    FileChanged,
    Cancelled,
}

struct Candidate {
    stamp: MediaStamp,
    since: Instant,
}

struct State {
    queue: MediaQueue,
    /// The VMs the server says this agent is responsible for.
    registered: BTreeMap<String, VmIdentity>,
    /// VMs to scan, and when.
    dirty: BTreeMap<String, Instant>,
    /// Files seen but not yet known to be finished.
    candidates: HashMap<(String, String), Candidate>,
    /// Entries the server has been asked about since they were queued or since the last reconnection.
    asked: BTreeSet<(String, String)>,
    held: BTreeSet<String>,
    /// The server refused this agent's credential. Nothing is sent until a connection proves it works.
    credential_refused: bool,
    in_flight: usize,
    max_upload_bytes: u64,
    full_requested: bool,
    api_failures: u32,
    next_api_attempt: Option<Instant>,
    status_version: u64,
    status_sent: Option<u64>,
}

pub struct MediaSyncConfig {
    pub agent_id: Uuid,
    pub state_dir: std::path::PathBuf,
    pub emulators: Arc<BTreeMap<EmulatorType, EmulatorConfig>>,
    pub settings: MediaSettings,
    pub api: Arc<dyn MediaApi>,
    pub scan_limits: MediaScanLimits,
}

pub struct MediaSync {
    capture_reporter: Mutex<Option<Arc<dyn Fn() + Send + Sync>>>,
    config: MediaSyncConfig,
    state: Mutex<State>,
    wake: Notify,
    overflowed: AtomicBool,
    stopping: CancelFlag,
}

/// Keeps a status message well inside the protocol's limit, whatever is in it. VMs with something to
/// say go first, in case they do not all fit.
pub fn bounded_status(mut vms: Vec<MediaSyncVmStatus>) -> MediaSyncStatus {
    vms.sort_by_key(|vm| vm.pending == 0 && vm.uploading == 0 && vm.failed == 0);
    let mut truncated = vms.len() > MEDIA_STATUS_MAX_VMS;
    vms.truncate(MEDIA_STATUS_MAX_VMS);
    let limit = AGENT_MAX_MESSAGE_BYTES * 3 / 4;
    let size =
        |vm: &MediaSyncVmStatus| serde_json::to_string(vm).map_or(usize::MAX, |json| json.len());
    let mut total = 0usize;
    let mut fits = 0;
    for vm in &vms {
        total = total.saturating_add(size(vm) + 1);
        if total > limit {
            break;
        }
        fits += 1;
    }
    if fits < vms.len() {
        truncated = true;
        vms.truncate(fits);
    }
    MediaSyncStatus { vms, truncated }
}

enum FsEvent {
    Vm(EmulatorType, String),
    Everything,
}

/// Whether a changed path could mean something for a VM's screenshots, and which VM. This runs on the
/// watcher's thread for everything happening under a base path, including a running VM's disk writes, so
/// it decides from the path alone and touches no disk.
pub fn relevant_vm(emulator: EmulatorType, base: &Path, path: &Path) -> Option<String> {
    let relative = path.strip_prefix(base).ok()?;
    let mut segments = relative.components().filter_map(|part| match part {
        std::path::Component::Normal(name) => name.to_str(),
        _ => None,
    });
    let vm = segments.next()?;
    let first = segments.next();
    let second = segments.next();
    let relevant = match emulator {
        EmulatorType::Box86 => first.is_none_or(|name| name.eq_ignore_ascii_case("screenshots")),
        EmulatorType::Qemu => {
            second.is_none() && first.is_none_or(|name| name.to_ascii_lowercase().ends_with(".ppm"))
        }
    };
    relevant.then(|| vm.to_owned())
}

impl MediaSync {
    pub fn new(config: MediaSyncConfig) -> Result<Arc<Self>, String> {
        let queue = MediaQueue::load(&config.state_dir, config.agent_id)
            .map_err(|error| format!("Cannot open the media queue: {error}"))?;
        remove_orphaned_spool(&config.state_dir, &queue.spool_names());
        let max_upload_bytes = config.settings.max_upload_bytes;
        Ok(Arc::new(Self {
            capture_reporter: Mutex::default(),
            state: Mutex::new(State {
                queue,
                registered: BTreeMap::new(),
                dirty: BTreeMap::new(),
                candidates: HashMap::new(),
                asked: BTreeSet::new(),
                held: BTreeSet::new(),
                credential_refused: false,
                in_flight: 0,
                max_upload_bytes,
                full_requested: true,
                api_failures: 0,
                next_api_attempt: None,
                status_version: 1,
                status_sent: None,
            }),
            config,
            wake: Notify::new(),
            overflowed: AtomicBool::new(false),
            stopping: CancelFlag::new(),
        }))
    }

    pub fn shutdown(&self) {
        self.stopping.cancel();
        self.wake.notify_one();
    }

    /// The connection to the server is back. What had been waiting for it goes now, the server is asked
    /// again what it holds, and the next status message goes out whatever it says.
    pub fn on_connected(&self) {
        {
            let mut state = self.lock();
            state.full_requested = true;
            state.next_api_attempt = None;
            state.api_failures = 0;
            state.status_sent = None;
            state.asked.clear();
            state.queue.retry_now();
            // A working connection is the proof a refused credential was waiting for.
            state.credential_refused = false;
            state.queue.unblock(None);
        }
        self.wake.notify_one();
    }

    /// What to tell the server, if anything changed since it was last told.
    pub fn status_message(&self) -> Option<Message> {
        let mut state = self.lock();
        if state.status_sent == Some(state.status_version) {
            return None;
        }
        state.status_sent = Some(state.status_version);
        let registered: Vec<(EmulatorType, VmName)> = state
            .registered
            .values()
            .map(|vm| (vm.emulator_type, vm.vm_name.clone()))
            .collect();
        Some(Message::AgentMediaSyncStatus(bounded_status(
            state.queue.status(registered),
        )))
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, State> {
        self.state.lock().expect("poisoned")
    }

    fn base_path(&self, emulator: EmulatorType) -> Option<&Path> {
        self.config
            .emulators
            .get(&emulator)
            .map(|config| config.base_path.as_path())
    }

    /// Starts one watch for each base path that exists now. A base path that is missing is not an error:
    /// it is tried again at each reconciliation, and periodic scanning covers it in the meantime.
    fn ensure_watchers(
        self: &Arc<Self>,
        watchers: &mut BTreeMap<EmulatorType, RecommendedWatcher>,
        events: &mpsc::Sender<FsEvent>,
    ) {
        for (&emulator, config) in self.config.emulators.iter() {
            if watchers.contains_key(&emulator) {
                continue;
            }
            let base = config.base_path.clone();
            let sender = events.clone();
            let this = Arc::downgrade(self);
            let handler = move |result: notify::Result<notify::Event>| {
                let send = |event: FsEvent| {
                    if sender.try_send(event).is_err()
                        && let Some(sync) = this.upgrade()
                    {
                        // Nothing is lost by this: it only means looking everywhere next time.
                        sync.overflowed.store(true, Ordering::Relaxed);
                        sync.wake.notify_one();
                    }
                };
                match result {
                    Ok(event) if event.need_rescan() => send(FsEvent::Everything),
                    Ok(event) => {
                        for path in &event.paths {
                            if let Some(vm) = relevant_vm(emulator, &base, path) {
                                send(FsEvent::Vm(emulator, vm));
                            }
                        }
                    }
                    Err(_) => send(FsEvent::Everything),
                }
            };
            let started = notify::recommended_watcher(handler).and_then(|mut watcher| {
                watcher.watch(&config.base_path, RecursiveMode::Recursive)?;
                Ok(watcher)
            });
            match started {
                Ok(watcher) => {
                    tracing::info!(%emulator, path = %config.base_path.display(), "Watching for screenshots");
                    watchers.insert(emulator, watcher);
                }
                Err(error) => {
                    tracing::warn!(%emulator, %error, "Cannot watch the base path; relying on periodic scans");
                }
            }
        }
    }

    /// Runs until [`Self::shutdown`]. Every wait is on an event or a deadline, so an idle agent does
    /// nothing at all between reconciliations.
    pub async fn run(self: Arc<Self>) {
        let (event_sender, mut event_receiver) = mpsc::channel(EVENT_CAPACITY);
        let (done_sender, mut done_receiver) = mpsc::channel(EVENT_CAPACITY);
        let mut watchers = BTreeMap::new();
        self.ensure_watchers(&mut watchers, &event_sender);

        let mut reconcile = tokio::time::interval(self.config.settings.reconcile_interval);
        reconcile.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        tracing::info!(
            interval_seconds = self.config.settings.reconcile_interval.as_secs(),
            max_concurrent_uploads = self.config.settings.max_concurrent_uploads,
            "Media synchronization started"
        );

        loop {
            self.step(&done_sender).await;
            let deadline = self.next_deadline();
            let timer = async {
                match deadline {
                    Some(when) => tokio::time::sleep_until(when.into()).await,
                    None => std::future::pending().await,
                }
            };
            tokio::select! {
                () = self.stopping.cancelled() => break,
                _ = reconcile.tick() => {
                    self.lock().full_requested = true;
                    self.ensure_watchers(&mut watchers, &event_sender);
                }
                () = self.wake.notified() => {}
                () = timer => {}
                Some(event) = event_receiver.recv() => {
                    self.note_event(event);
                    while let Ok(event) = event_receiver.try_recv() {
                        self.note_event(event);
                    }
                }
                Some(done) = done_receiver.recv() => self.finish_upload(done),
            }
        }

        // Dropping the watchers ends the notifications. What was running is pending again when loaded.
        drop(watchers);
        let mut state = self.lock();
        if let Err(error) = state.queue.save() {
            tracing::warn!(%error, "Cannot save the media queue");
        }
        tracing::info!("Media synchronization stopped");
    }

    fn note_event(&self, event: FsEvent) {
        let mut state = self.lock();
        let when = Instant::now() + DEBOUNCE;
        match event {
            FsEvent::Vm(emulator, name) => {
                if let Ok(vm_name) = VmName::new(&name) {
                    let key = vm_key(emulator, &vm_name);
                    if state.registered.contains_key(&key) {
                        state.dirty.entry(key).or_insert(when);
                    }
                }
            }
            FsEvent::Everything => {
                let keys: Vec<String> = state.registered.keys().cloned().collect();
                for key in keys {
                    state.dirty.entry(key).or_insert(when);
                }
            }
        }
    }

    fn next_deadline(&self) -> Option<Instant> {
        let state = self.lock();
        let mut soonest: Option<Instant> = state.next_api_attempt;
        let mut consider = |when: Instant| {
            soonest = Some(soonest.map_or(when, |current| current.min(when)));
        };
        for when in state.dirty.values() {
            consider(*when);
        }
        // Only what could actually be sent: a deadline for anything else would wake this for nothing,
        // again and again. A slot that frees up wakes this by itself, and so does the end of a hold.
        if state.in_flight < self.config.settings.max_concurrent_uploads
            && state.next_api_attempt.is_none()
        {
            let now = now_ms();
            let next = state
                .queue
                .entries()
                .filter(|entry| {
                    let key = vm_key(entry.emulator_type, &entry.vm_name);
                    entry.state == EntryState::RetryWait
                        && (is_detached(entry)
                            || (state.registered.contains_key(&key) && !state.held.contains(&key)))
                })
                .map(|entry| entry.next_attempt_ms)
                .min();
            if let Some(next) = next {
                consider(Instant::now() + Duration::from_millis(next.saturating_sub(now)));
            }
        }
        soonest
    }

    /// Does everything that can be done now, and saves. Nothing here waits for an upload to finish.
    async fn step(self: &Arc<Self>, done: &mpsc::Sender<UploadDone>) {
        if self.overflowed.swap(false, Ordering::Relaxed) {
            self.lock().full_requested = true;
        }
        {
            // A wait that is over is no longer a deadline.
            let mut state = self.lock();
            if state
                .next_api_attempt
                .is_some_and(|when| when <= Instant::now())
            {
                state.next_api_attempt = None;
            }
        }
        self.refresh_registered().await;
        self.scan_dirty().await;
        self.ask_server().await;
        self.dispatch(done);
        self.save().await;
    }

    fn api_available(&self) -> bool {
        let state = self.lock();
        !state.credential_refused
            && state
                .next_api_attempt
                .is_none_or(|when| when <= Instant::now())
    }

    fn api_failed(&self, what: &str, failure: &ApiFailure) {
        let mut state = self.lock();
        if failure.block_reason() == Some(BlockReason::Credential) {
            state.credential_refused = true;
        }
        state.api_failures = state.api_failures.saturating_add(1);
        let delay = crate::media_queue::retry_delay(
            state.api_failures,
            API_RETRY_INITIAL,
            API_RETRY_CEILING,
        );
        state.next_api_attempt = Some(Instant::now() + delay);
        let error = failure.entry_error();
        tracing::warn!(what, code = %error.code, message = %error.message, retry_in_ms = delay.as_millis() as u64, "Cannot reach the media API");
    }

    fn api_succeeded(&self) {
        let mut state = self.lock();
        state.api_failures = 0;
        state.next_api_attempt = None;
    }

    /// Asks which VMs count, which also makes each of them worth scanning. A VM nobody asked to register
    /// is never touched, whatever is on the disk, and neither is one the server stopped listing.
    async fn refresh_registered(&self) {
        if !self.lock().full_requested || !self.api_available() {
            return;
        }
        match self.config.api.list_vms().await {
            Ok(listed) => {
                self.api_succeeded();
                let mut state = self.lock();
                state.full_requested = false;
                state.max_upload_bytes = self
                    .config
                    .settings
                    .max_upload_bytes
                    .min(listed.max_upload_bytes);
                let registered: BTreeMap<String, VmIdentity> = listed
                    .vms
                    .into_iter()
                    .map(|vm| (vm_key(vm.emulator_type, &vm.vm_name), vm))
                    .collect();
                let keys: BTreeSet<String> = registered.keys().cloned().collect();
                state.queue.retain_vms(&keys);
                // The server says these are this agent's, which is the change a refusal waited for.
                state.queue.unblock(Some(&keys));
                state.registered = registered;
                state.status_version += 1;
                let now = Instant::now();
                for key in keys {
                    state.dirty.entry(key).or_insert(now);
                }
            }
            Err(failure) => self.api_failed("listing VMs", &failure),
        }
    }

    /// Scans what is due, on the blocking pool, so that heartbeats and uploads carry on.
    async fn scan_dirty(&self) {
        let due: Vec<VmIdentity> = {
            let mut state = self.lock();
            let now = Instant::now();
            let keys: Vec<String> = state
                .dirty
                .iter()
                .filter(|(_, when)| **when <= now)
                .map(|(key, _)| key.clone())
                .collect();
            let mut vms = Vec::new();
            for key in keys {
                state.dirty.remove(&key);
                if state.held.contains(&key) {
                    continue;
                }
                if let Some(vm) = state.registered.get(&key) {
                    vms.push(vm.clone());
                }
            }
            vms
        };
        for vm in due {
            if self.stopping.is_cancelled() {
                return;
            }
            self.scan_vm(&vm).await;
        }
    }

    async fn scan_vm(&self, vm: &VmIdentity) {
        let Some(base) = self.base_path(vm.emulator_type).map(Path::to_path_buf) else {
            return;
        };
        let (vm_name, emulator, limits) = (
            vm.vm_name.clone(),
            vm.emulator_type,
            self.config.scan_limits,
        );
        let found = tokio::task::spawn_blocking(move || {
            let root = resolve_vm_root(&base, &vm_name, emulator).map_err(|error| error.message)?;
            let scan =
                scan_vm_media(&root, emulator, &limits).map_err(|error| error.to_string())?;
            Ok::<_, String>((root, scan))
        })
        .await;
        let (root, scan): (std::path::PathBuf, MediaScan) = match found {
            Ok(Ok(found)) => found,
            // A directory that is away says nothing about its screenshots. The entries stay.
            Ok(Err(reason)) => {
                tracing::debug!(vm = %vm.vm_name, %reason, "Nothing to scan");
                return;
            }
            Err(_) => return,
        };
        for refused in &scan.refused {
            tracing::warn!(vm = %vm.vm_name, source_path = %refused, "Ignored a link or special file among the screenshots");
        }
        if scan.truncated {
            tracing::warn!(vm = %vm.vm_name, "This VM has more screenshots than one scan covers");
        }

        let key = vm_key(vm.emulator_type, &vm.vm_name);
        let window = self.config.settings.stability_window;
        let mut to_hash = Vec::new();
        {
            let mut state = self.lock();
            let present: BTreeSet<String> = scan
                .files
                .iter()
                .map(|file| file.source_path.clone())
                .collect();
            if !scan.truncated {
                let removed = state
                    .queue
                    .forget_missing(vm.emulator_type, &vm.vm_name, &present);
                for entry in &removed {
                    tracing::info!(
                        vm = %vm.vm_name,
                        source_path = %entry.source_path,
                        sha256 = %entry.short_hash(),
                        "A local screenshot is gone. The server keeps its copy"
                    );
                }
                if !removed.is_empty() {
                    state.status_version += 1;
                }
            }
            state
                .candidates
                .retain(|(vm_key, path), _| vm_key != &key || present.contains(path));

            let now = Instant::now();
            let mut wait: Option<Duration> = None;
            for file in &scan.files {
                if state.queue.is_unchanged(
                    vm.emulator_type,
                    &vm.vm_name,
                    &file.source_path,
                    file.stamp,
                ) {
                    state
                        .candidates
                        .remove(&(key.clone(), file.source_path.clone()));
                    continue;
                }
                let candidate = state
                    .candidates
                    .entry((key.clone(), file.source_path.clone()))
                    .or_insert(Candidate {
                        stamp: file.stamp,
                        since: now,
                    });
                if candidate.stamp != file.stamp {
                    candidate.stamp = file.stamp;
                    candidate.since = now;
                }
                let waited = now.duration_since(candidate.since);
                if waited >= window {
                    to_hash.push(file.clone());
                } else {
                    let left = window - waited;
                    wait = Some(wait.map_or(left, |current| current.min(left)));
                }
            }
            if let Some(left) = wait {
                let when = now + left;
                let entry = state.dirty.entry(key.clone()).or_insert(when);
                *entry = (*entry).min(when);
            }
        }

        for file in to_hash {
            let (hash_root, source_path) = (root.clone(), file.source_path.clone());
            let hashed =
                tokio::task::spawn_blocking(move || hash_media_file(&hash_root, &source_path))
                    .await;
            let mut state = self.lock();
            let candidate_key = (key.clone(), file.source_path.clone());
            match hashed {
                Ok(Ok(hashed)) => {
                    state.candidates.remove(&candidate_key);
                    if hashed.stamp.size_bytes > state.max_upload_bytes {
                        let limit = state.max_upload_bytes;
                        state.queue.record_failed(
                            vm.emulator_type,
                            &vm.vm_name,
                            &file.source_path,
                            &hashed.sha256,
                            hashed.stamp,
                            EntryError {
                                code: "upload_too_large".to_owned(),
                                message: format!("This file is over the limit of {limit} bytes"),
                            },
                        );
                        state.status_version += 1;
                        tracing::warn!(vm = %vm.vm_name, source_path = %file.source_path, "A screenshot is too large to upload");
                    } else if state.queue.record(
                        vm.emulator_type,
                        &vm.vm_name,
                        &file.source_path,
                        &hashed.sha256,
                        hashed.stamp,
                    ) {
                        state.status_version += 1;
                        state.asked.remove(&(key.clone(), file.source_path.clone()));
                        tracing::info!(
                            vm = %vm.vm_name,
                            source_path = %file.source_path,
                            sha256 = hashed.sha256.get(..12).unwrap_or_default(),
                            size_bytes = hashed.stamp.size_bytes,
                            "Screenshot queued"
                        );
                    }
                }
                // Still being written, or changed while it was read. It gets another full wait.
                Ok(Err(MediaFileProblem::InUse | MediaFileProblem::Changed)) => {
                    state.candidates.remove(&candidate_key);
                    let when = Instant::now() + window.max(DEBOUNCE);
                    state.dirty.entry(key.clone()).or_insert(when);
                }
                Ok(Err(MediaFileProblem::Unsafe(reason))) => {
                    state.candidates.remove(&candidate_key);
                    tracing::warn!(vm = %vm.vm_name, source_path = %file.source_path, %reason, "Refused a screenshot");
                }
                Ok(Err(MediaFileProblem::Unreadable(reason))) => {
                    state.candidates.remove(&candidate_key);
                    tracing::warn!(vm = %vm.vm_name, source_path = %file.source_path, %reason, "Cannot read a screenshot");
                }
                Err(_) => {}
            }
        }
    }

    /// Asks about queued content before sending it. After a lost state directory, or for a copy of
    /// something already uploaded under another name, this saves sending anything at all.
    async fn ask_server(&self) {
        if !self.api_available() {
            return;
        }
        let mut questions: BTreeMap<String, (VmIdentity, BTreeSet<String>)> = BTreeMap::new();
        {
            let mut state = self.lock();
            for entry in state.queue.due(u64::MAX) {
                // A capture or a spooled copy is sent as it is: the server deduplicates and suppresses.
                if is_detached(&entry) {
                    state.asked.insert((
                        vm_key(entry.emulator_type, &entry.vm_name),
                        entry.key_path(),
                    ));
                    continue;
                }
                let key = vm_key(entry.emulator_type, &entry.vm_name);
                if state
                    .asked
                    .contains(&(key.clone(), entry.source_path.clone()))
                    || state.held.contains(&key)
                {
                    continue;
                }
                if entry.capture_id.is_some() {
                    continue;
                }
                let Some(vm) = state.registered.get(&key) else {
                    continue;
                };
                questions
                    .entry(key)
                    .or_insert_with(|| (vm.clone(), BTreeSet::new()))
                    .1
                    .insert(entry.sha256);
            }
        }
        for (key, (vm, hashes)) in questions {
            let list: Vec<String> = hashes.iter().cloned().collect();
            match self.config.api.acknowledged(&vm, &list).await {
                Ok(held) => {
                    self.api_succeeded();
                    let mut state = self.lock();
                    let entries: Vec<QueueEntry> = state
                        .queue
                        .entries()
                        .filter(|entry| {
                            vm_key(entry.emulator_type, &entry.vm_name) == key
                                && hashes.contains(&entry.sha256)
                        })
                        .cloned()
                        .collect();
                    for entry in entries {
                        if !matches!(entry.state, EntryState::Pending | EntryState::RetryWait) {
                            continue;
                        }
                        state.asked.insert((key.clone(), entry.source_path.clone()));
                        if held.contains(&entry.sha256) {
                            tracing::info!(
                                vm = %vm.vm_name,
                                source_path = %entry.source_path,
                                sha256 = %entry.short_hash(),
                                "The server already has this screenshot"
                            );
                            state.queue.set_state(
                                entry.emulator_type,
                                &entry.vm_name,
                                &entry.source_path,
                                EntryState::Completed,
                            );
                            state.status_version += 1;
                        }
                    }
                }
                Err(failure) => {
                    self.api_failed("asking about screenshots", &failure);
                    return;
                }
            }
        }
    }

    fn dispatch(self: &Arc<Self>, done: &mpsc::Sender<UploadDone>) {
        let now = now_ms();
        let mut state = self.lock();
        if state.credential_refused
            || state
                .next_api_attempt
                .is_some_and(|when| when > Instant::now())
        {
            return;
        }
        let slots = self
            .config
            .settings
            .max_concurrent_uploads
            .saturating_sub(state.in_flight);
        if slots == 0 {
            return;
        }
        let ready: Vec<QueueEntry> = state
            .queue
            .due(now)
            .into_iter()
            .filter(|entry| {
                let key = vm_key(entry.emulator_type, &entry.vm_name);
                state.asked.contains(&(key.clone(), entry.key_path()))
                    && (is_detached(entry)
                        || (!state.held.contains(&key) && state.registered.contains_key(&key)))
            })
            .take(slots)
            .collect();
        for entry in ready {
            state.in_flight += 1;
            state.queue.set_state(
                entry.emulator_type,
                &entry.vm_name,
                &entry.key_path(),
                EntryState::Uploading,
            );
            state.status_version += 1;
            let this = Arc::clone(self);
            let done = done.clone();
            tokio::spawn(async move {
                let outcome = tokio::select! {
                    outcome = this.upload_one(&entry) => outcome,
                    () = this.stopping.cancelled() => UploadOutcome::Cancelled,
                };
                let _ = done
                    .send(UploadDone {
                        emulator: entry.emulator_type,
                        vm_name: entry.vm_name.clone(),
                        source_path: entry.source_path.clone(),
                        key_path: entry.key_path(),
                        spool: entry.spool.clone(),
                        sha256: entry.sha256.clone(),
                        short_hash: entry.short_hash().to_owned(),
                        attempt: entry.attempts + 1,
                        outcome,
                    })
                    .await;
            });
        }
    }

    async fn upload_one(&self, entry: &QueueEntry) -> UploadOutcome {
        let Some(base) = entry
            .capture_id
            .map(|_| self.config.state_dir.clone())
            .or_else(|| self.base_path(entry.emulator_type).map(Path::to_path_buf))
        else {
            return UploadOutcome::FileChanged;
        };
        let (vm_name, emulator, source_path, stamp) = (
            entry.vm_name.clone(),
            entry.emulator_type,
            entry.source_path.clone(),
            entry.stamp,
        );
        // Everything is checked again here, since time has passed since the scan.
        let capture_id = entry.capture_id;
        let spool = entry
            .spool
            .clone()
            .map(|name| (spool_dir(&self.config.state_dir), name));
        let opened = tokio::task::spawn_blocking(move || {
            if let Some((directory, name)) = spool {
                return open_media_file(&directory, &name, stamp).map(|file| (file, None));
            }
            if let Some(id) = capture_id {
                let pinned =
                    crate::capture::pin_directory(&base, id).map_err(MediaFileProblem::Unsafe)?;
                let file = open_media_file(&pinned.path, "ready.ppm", stamp)?;
                return Ok((file, Some(pinned)));
            }
            let root = resolve_vm_root(&base, &vm_name, emulator)
                .map_err(|_| MediaFileProblem::Changed)?;
            open_media_file(&root, &source_path, stamp).map(|file| (file, None))
        })
        .await;
        let (file, _pinned) = match opened {
            Ok(Ok(file)) => file,
            Ok(Err(MediaFileProblem::InUse)) => {
                return UploadOutcome::Failed(ApiFailure::Transient {
                    code: "file_in_use".to_owned(),
                    message: "The file is in use by another program".to_owned(),
                });
            }
            Ok(Err(MediaFileProblem::Unsafe(reason))) => {
                return UploadOutcome::Failed(ApiFailure::Permanent {
                    code: "source_unsafe".to_owned(),
                    message: reason,
                });
            }
            Ok(Err(MediaFileProblem::Unreadable(reason))) => {
                return UploadOutcome::Failed(ApiFailure::Transient {
                    code: "source_unreadable".to_owned(),
                    message: reason,
                });
            }
            Ok(Err(MediaFileProblem::Changed)) | Err(_) => return UploadOutcome::FileChanged,
        };
        let vm = VmIdentity {
            emulator_type: entry.emulator_type,
            vm_name: entry.vm_name.clone(),
        };
        match self.config.api.upload(&vm, entry, file).await {
            Ok(()) => UploadOutcome::Uploaded,
            Err(failure) => UploadOutcome::Failed(failure),
        }
    }

    fn finish_upload(&self, done: UploadDone) {
        let mut state = self.lock();
        state.in_flight = state.in_flight.saturating_sub(1);
        state.status_version += 1;
        let UploadDone {
            emulator,
            vm_name,
            source_path,
            key_path,
            spool,
            sha256,
            short_hash,
            attempt,
            outcome,
        } = done;
        // The entry may have been replaced by newer content while this was running.
        let current = state
            .queue
            .get(emulator, &vm_name, &key_path)
            .is_some_and(|entry| entry.sha256 == sha256);
        if !current {
            return;
        }
        // A spooled copy ends here whatever happens, except a passing failure: delivered, refused, or no
        // longer accepted for this VM. The copy goes, and so does its entry (decision 0051).
        if let Some(name) = spool {
            let finished = match &outcome {
                UploadOutcome::Uploaded => Some("completed"),
                UploadOutcome::Failed(failure) if failure.is_permanent() => Some("refused"),
                UploadOutcome::Failed(failure)
                    if failure.block_reason() == Some(BlockReason::Vm) =>
                {
                    Some("not_accepted")
                }
                UploadOutcome::FileChanged => Some("copy_lost"),
                _ => None,
            };
            if let Some(result) = finished {
                if result == "completed" {
                    tracing::info!(vm = %vm_name, source_path = %source_path, sha256 = %short_hash, attempt, "A spooled screenshot was uploaded");
                } else {
                    let error = match &outcome {
                        UploadOutcome::Failed(failure) => failure.entry_error(),
                        _ => EntryError {
                            code: "copy_lost".to_owned(),
                            message: "The spooled copy is gone".to_owned(),
                        },
                    };
                    tracing::warn!(vm = %vm_name, source_path = %source_path, sha256 = %short_hash, attempt, result, code = %error.code, message = %error.message, "A spooled screenshot will not be uploaded; its copy was removed");
                }
                state.queue.remove(emulator, &vm_name, &key_path);
                remove_spooled(&self.config.state_dir, &name);
                return;
            }
        }
        let source_path = key_path;
        let is_capture = state
            .queue
            .get(emulator, &vm_name, &source_path)
            .is_some_and(|entry| entry.capture_id.is_some());
        let outcome = match outcome {
            UploadOutcome::Failed(failure) if is_capture && attempt >= 5 => {
                let error = failure.entry_error();
                state
                    .queue
                    .mark_failed(emulator, &vm_name, &source_path, error);
                drop(state);
                if let Some(report) = self.capture_reporter.lock().expect("poisoned").as_ref() {
                    report();
                }
                return;
            }
            other => other,
        };
        match outcome {
            UploadOutcome::Uploaded => {
                tracing::info!(
                    vm = %vm_name, source_path = %source_path, sha256 = %short_hash, attempt,
                    status = "completed", "Screenshot uploaded"
                );
                state
                    .queue
                    .set_state(emulator, &vm_name, &source_path, EntryState::Completed);
            }
            UploadOutcome::Failed(failure) if failure.is_permanent() => {
                let error = failure.entry_error();
                tracing::warn!(
                    vm = %vm_name, source_path = %source_path, sha256 = %short_hash, attempt,
                    classification = "permanent", code = %error.code, message = %error.message,
                    "The server refused a screenshot; it will not be sent again unless it changes"
                );
                state
                    .queue
                    .mark_failed(emulator, &vm_name, &source_path, error);
            }
            UploadOutcome::Failed(failure) if failure.block_reason().is_some() => {
                let error = failure.entry_error();
                if failure.block_reason() == Some(BlockReason::Credential) {
                    state.credential_refused = true;
                }
                tracing::warn!(
                    vm = %vm_name, source_path = %source_path, sha256 = %short_hash, attempt,
                    classification = "blocked", code = %error.code, message = %error.message,
                    "The server refused an upload; it waits for the connection or the VM's listing to change"
                );
                state
                    .queue
                    .mark_blocked(emulator, &vm_name, &source_path, error);
            }
            UploadOutcome::Failed(failure) => {
                let error = failure.entry_error();
                let settings = &self.config.settings;
                let delay = state.queue.mark_retry(
                    emulator,
                    &vm_name,
                    &source_path,
                    error.clone(),
                    now_ms(),
                    RetryPolicy {
                        initial: settings.retry_initial,
                        ceiling: settings.retry_ceiling,
                    },
                );
                tracing::warn!(
                    vm = %vm_name, source_path = %source_path, sha256 = %short_hash, attempt,
                    classification = "transient", code = %error.code, message = %error.message,
                    retry_in_ms = delay.unwrap_or_default().as_millis() as u64,
                    "Upload failed; it will be tried again"
                );
            }
            UploadOutcome::FileChanged => {
                tracing::info!(
                    vm = %vm_name, source_path = %source_path, sha256 = %short_hash,
                    "A screenshot changed before it could be uploaded"
                );
                state.queue.remove(emulator, &vm_name, &source_path);
                let key = vm_key(emulator, &vm_name);
                state.dirty.entry(key).or_insert_with(Instant::now);
            }
            UploadOutcome::Cancelled => {
                state
                    .queue
                    .set_state(emulator, &vm_name, &source_path, EntryState::Pending);
            }
        }
        drop(state);
        if is_capture && let Some(report) = self.capture_reporter.lock().expect("poisoned").as_ref()
        {
            report();
        }
    }

    async fn save(&self) {
        // Quick, and only one task ever does this, so it does not need the blocking pool's overhead of
        // moving the queue out and back. The write is small next to what a scan or an upload costs.
        let mut state = self.lock();
        if let Err(error) = state.queue.save() {
            tracing::warn!(%error, "Cannot save the media queue. It is tried again after the next change");
        }
    }

    /// Whether anything is still on its way, for tests and diagnostics.
    pub fn counts(&self) -> (usize, usize, usize, usize) {
        let state = self.lock();
        let mut counts = (0, 0, 0, 0);
        for entry in state.queue.entries() {
            match entry.state {
                EntryState::Pending | EntryState::RetryWait => counts.0 += 1,
                EntryState::Uploading => counts.1 += 1,
                EntryState::Completed => counts.2 += 1,
                EntryState::Failed | EntryState::Blocked => counts.3 += 1,
            }
        }
        counts
    }
}

impl MediaPreservation for MediaSync {
    fn set_capture_reporter(&self, reporter: Arc<dyn Fn() + Send + Sync>) {
        *self.capture_reporter.lock().expect("poisoned") = Some(reporter);
    }
    fn enqueue_capture(&self, id: Uuid, vm: &VmIdentity, hash: &str, stamp: MediaStamp) {
        let mut state = self.lock();
        let label = crate::capture::source_label(id);
        state
            .queue
            .record(vm.emulator_type, &vm.vm_name, &label, hash, stamp);
        state.queue.tag_capture(vm.emulator_type, &vm.vm_name, id);
        if stamp.size_bytes
            > state
                .max_upload_bytes
                .min(self.config.settings.max_upload_bytes)
        {
            state.queue.mark_failed(vm.emulator_type, &vm.vm_name, &label, EntryError {
                code: "upload_too_large".to_owned(), message: "Capture exceeds the configured media upload limit; the spool image was retained".to_owned(),
            });
        }
        state.status_version += 1;
        drop(state);
        self.wake.notify_one();
    }
    fn capture_error(&self, id: Uuid, vm: &VmIdentity) -> Option<EntryError> {
        let state = self.lock();
        let entry = state.queue.get(
            vm.emulator_type,
            &vm.vm_name,
            &crate::capture::source_label(id),
        )?;
        if matches!(entry.state, EntryState::Failed | EntryState::Blocked) || entry.attempts >= 5 {
            entry.last_error.clone()
        } else {
            None
        }
    }
    fn retry_capture(&self, id: Uuid, vm: &VmIdentity) {
        let mut state = self.lock();
        state.queue.reset_capture(vm.emulator_type, &vm.vm_name, id);
        state.asked.remove(&(
            vm_key(vm.emulator_type, &vm.vm_name),
            crate::capture::source_label(id),
        ));
        drop(state);
        self.wake.notify_one();
    }
    fn forget_capture(&self, id: Uuid, vm: &VmIdentity) {
        self.lock().queue.remove(
            vm.emulator_type,
            &vm.vm_name,
            &crate::capture::source_label(id),
        );
    }

    fn request_sync(&self, vm: &VmIdentity) {
        {
            let mut state = self.lock();
            let key = vm_key(vm.emulator_type, &vm.vm_name);
            // Just registered, perhaps. Asking the server is what makes it count, not this call.
            if !state.registered.contains_key(&key) {
                state.full_requested = true;
                state.next_api_attempt = None;
            }
            state.dirty.entry(key).or_insert_with(Instant::now);
        }
        self.wake.notify_one();
    }

    fn hold(&self, vm: &VmIdentity, held: bool) {
        {
            let mut state = self.lock();
            let key = vm_key(vm.emulator_type, &vm.vm_name);
            if held {
                state.held.insert(key);
            } else {
                state.held.remove(&key);
                state.dirty.entry(key).or_insert_with(Instant::now);
            }
        }
        self.wake.notify_one();
    }

    fn detach_pending(&self, vm: &VmIdentity, root: &Path) -> DetachReport {
        let mut report = DetachReport::default();
        let scan = match scan_vm_media(root, vm.emulator_type, &self.config.scan_limits) {
            Ok(scan) => scan,
            Err(error) => {
                report
                    .lost
                    .push(format!("the screenshots could not be listed ({error})"));
                return report;
            }
        };
        if scan.truncated {
            report.lost.push(
                "more screenshots than one scan covers; those not listed were not kept".to_owned(),
            );
        }
        // What the queue already settled for exactly this file needs nothing more.
        let candidates: Vec<crate::media::MediaFile> = {
            let state = self.lock();
            scan.files
                .into_iter()
                .filter(|file| {
                    let settled = state
                        .queue
                        .get(vm.emulator_type, &vm.vm_name, &file.source_path)
                        .is_some_and(|entry| {
                            entry.stamp == file.stamp
                                && matches!(entry.state, EntryState::Completed | EntryState::Failed)
                        })
                        // A removal that is repeated, after a crash, does not copy the same file twice.
                        || state.queue.entries().any(|entry| {
                            entry.spool.is_some()
                                && entry.emulator_type == vm.emulator_type
                                && entry.vm_name.key() == vm.vm_name.key()
                                && entry.source_path == file.source_path
                                && entry.stamp.size_bytes == file.stamp.size_bytes
                        });
                    if settled {
                        report.settled += 1;
                    }
                    !settled
                })
                .collect()
        };
        let (limit, mut used) = {
            let state = self.lock();
            let limit = state
                .max_upload_bytes
                .min(self.config.settings.max_upload_bytes);
            (limit, spool_bytes(&self.config.state_dir))
        };
        for file in candidates {
            if file.stamp.size_bytes > limit {
                report.lost.push(format!(
                    "{} is over the upload size limit",
                    file.source_path
                ));
                continue;
            }
            if used.saturating_add(file.stamp.size_bytes) > SPOOL_MAX_BYTES {
                report.lost.push(format!(
                    "{} did not fit in the media spool",
                    file.source_path
                ));
                continue;
            }
            match copy_to_spool(&self.config.state_dir, root, &file) {
                Ok(copy) => {
                    used = used.saturating_add(copy.stamp.size_bytes);
                    let mut state = self.lock();
                    let known = state.queue.entries().any(|entry| {
                        entry.emulator_type == vm.emulator_type
                            && entry.vm_name.key() == vm.vm_name.key()
                            && entry.state == EntryState::Completed
                            && entry.sha256 == copy.sha256
                    });
                    // The original entry describes a file that is about to be deleted.
                    state
                        .queue
                        .remove(vm.emulator_type, &vm.vm_name, &file.source_path);
                    if known {
                        drop(state);
                        remove_spooled(&self.config.state_dir, &copy.name);
                        report.settled += 1;
                        continue;
                    }
                    state.queue.record_spooled(
                        vm.emulator_type,
                        &vm.vm_name,
                        &file.source_path,
                        &copy.name,
                        &copy.sha256,
                        copy.stamp,
                    );
                    state.status_version += 1;
                    report.spooled += 1;
                }
                Err(reason) => report.lost.push(format!(
                    "{} could not be copied ({reason})",
                    file.source_path
                )),
            }
        }
        {
            // Durable before the directory goes: the copies are useless without their entries.
            let mut state = self.lock();
            if let Err(error) = state.queue.save() {
                tracing::warn!(%error, "Cannot save the media queue after spooling screenshots");
            }
        }
        if report.spooled > 0 || !report.lost.is_empty() {
            tracing::info!(
                vm = %vm.vm_name,
                spooled = report.spooled,
                settled = report.settled,
                lost = report.lost.len(),
                "Screenshots of a directory being removed were taken into the media spool"
            );
        }
        for lost in &report.lost {
            tracing::warn!(vm = %vm.vm_name, %lost, "A screenshot will not be uploaded");
        }
        self.wake.notify_one();
        report
    }

    fn purge_vm_queue(&self, vm: &VmIdentity) -> Result<(), String> {
        const BATCH_SIZE: usize = 512;
        if !safe_media_directory(&self.config.state_dir)?
            || !safe_media_directory(&self.config.state_dir.join("media"))?
        {
            return Err("The media queue location is no longer available".to_owned());
        }
        let queue_path = crate::media_queue::queue_path(&self.config.state_dir);
        for (path, damaged) in [
            (queue_path.clone(), false),
            (queue_path.with_extension("damaged"), true),
        ] {
            match std::fs::symlink_metadata(path) {
                Ok(metadata)
                    if !damaged
                        && metadata.is_file()
                        && !crate::discovery::is_link_like(&metadata) => {}
                Ok(_) => return Err("The media ownership queue is unsafe or damaged".to_owned()),
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                Err(error) => {
                    return Err(format!("Cannot inspect the media ownership queue: {error}"));
                }
            }
        }
        let mut state = self.lock();
        let owns = |entry: &QueueEntry| {
            entry.emulator_type == vm.emulator_type && entry.vm_name.key() == vm.vm_name.key()
        };
        if state
            .queue
            .entries()
            .any(|entry| owns(entry) && entry.state == EntryState::Uploading)
        {
            return Err("A screenshot upload is still being reconciled".to_owned());
        }
        let mut entries: Vec<_> = state
            .queue
            .entries()
            .filter(|entry| owns(entry))
            .take(BATCH_SIZE + 1)
            .cloned()
            .collect();
        let more = entries.len() > BATCH_SIZE;
        entries.truncate(BATCH_SIZE);
        {
            let names: BTreeSet<_> = entries
                .iter()
                .filter_map(|entry| entry.spool.as_deref())
                .collect();
            let shared: BTreeSet<_> = state
                .queue
                .entries()
                .filter(|entry| !owns(entry))
                .filter_map(|entry| entry.spool.as_deref())
                .filter(|name| names.contains(name))
                .collect();
            for entry in &entries {
                if let Some(name) = &entry.spool
                    && !shared.contains(name.as_str())
                {
                    remove_owned_spool(&self.config.state_dir, name, entry.stamp)?;
                }
            }
        }
        for entry in entries {
            state
                .queue
                .remove(vm.emulator_type, &vm.vm_name, &entry.key_path());
        }
        state
            .queue
            .save()
            .map_err(|error| format!("Cannot persist media cleanup: {error}"))?;
        if more {
            return Err("More queued files remain for this VM".to_owned());
        }
        Ok(())
    }
}

fn safe_media_directory(path: &Path) -> Result<bool, String> {
    match std::fs::symlink_metadata(path) {
        Ok(metadata) if metadata.is_dir() && !crate::discovery::is_link_like(&metadata) => Ok(true),
        Ok(_) => Err("A media storage directory is not a real directory".to_owned()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(format!("Cannot inspect media storage: {error}")),
    }
}

/// No synchronizer may mean no media queue, but a retained or damaged queue is not an empty one.
pub fn verify_no_managed_media(state_dir: &Path) -> Result<(), String> {
    if !safe_media_directory(state_dir)? || !safe_media_directory(&state_dir.join("media"))? {
        return Ok(());
    }
    let queue = crate::media_queue::queue_path(state_dir);
    for path in [queue.clone(), queue.with_extension("damaged")] {
        match std::fs::symlink_metadata(path) {
            Ok(_) => {
                return Err("Enable the media synchronizer to verify queued VM media".to_owned());
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(format!("Cannot inspect managed media: {error}")),
        }
    }
    let spool = spool_dir(state_dir);
    if safe_media_directory(&spool)?
        && std::fs::read_dir(spool)
            .map_err(|error| format!("Cannot inspect the media spool: {error}"))?
            .next()
            .is_some()
    {
        return Err("Enable the media synchronizer to verify queued VM media".to_owned());
    }
    Ok(())
}

fn valid_spool_name(name: &str) -> bool {
    name.strip_suffix(".img")
        .and_then(|stem| Uuid::parse_str(stem).ok())
        .is_some_and(|id| name == format!("{id}.img"))
}

fn remove_owned_spool(state_dir: &Path, name: &str, stamp: MediaStamp) -> Result<(), String> {
    if !valid_spool_name(name) {
        return Err("A queued screenshot has an invalid spool identity".to_owned());
    }
    let spool = spool_dir(state_dir);
    if !safe_media_directory(state_dir)?
        || !safe_media_directory(&state_dir.join("media"))?
        || !safe_media_directory(&spool)?
    {
        return Ok(());
    }
    let path = spool.join(name);
    match std::fs::symlink_metadata(&path) {
        Ok(metadata)
            if metadata.is_file()
                && !crate::discovery::is_link_like(&metadata)
                && MediaStamp::of(&metadata) == stamp => {}
        Ok(_) => return Err("A queued screenshot is unsafe or has changed identity".to_owned()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(format!("Cannot inspect a queued screenshot: {error}")),
    }
    std::fs::remove_file(path)
        .map_err(|error| format!("Cannot remove a queued screenshot: {error}"))
}

/// Entries that are sent without the VM being listed or scannable: requested captures, and copies in the
/// spool. Both live in the agent's state directory, not in a VM directory.
fn is_detached(entry: &QueueEntry) -> bool {
    entry.capture_id.is_some() || entry.spool.is_some()
}

struct SpooledCopy {
    name: String,
    sha256: String,
    stamp: MediaStamp,
}

/// Copies one screenshot into the spool through the same safe walk every upload uses, hashing what is
/// written, and publishes it under a new name only once it is complete and on disk.
fn copy_to_spool(
    state_dir: &Path,
    root: &Path,
    file: &crate::media::MediaFile,
) -> Result<SpooledCopy, String> {
    use sha2::{Digest, Sha256};
    use std::io::{Read, Write};
    let mut source =
        open_media_file(root, &file.source_path, file.stamp).map_err(|problem| match problem {
            MediaFileProblem::InUse => "it is in use".to_owned(),
            MediaFileProblem::Changed => "it changed".to_owned(),
            MediaFileProblem::Unsafe(reason) | MediaFileProblem::Unreadable(reason) => reason,
        })?;
    let directory = spool_dir(state_dir);
    std::fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
    let name = format!("{}.img", Uuid::new_v4());
    let partial = directory.join(format!("{name}.partial"));
    let mut finish = || -> std::io::Result<String> {
        let mut target = std::fs::File::create_new(&partial)?;
        let mut hasher = Sha256::new();
        let mut buffer = vec![0u8; 256 * 1024];
        loop {
            let count = source.read(&mut buffer)?;
            if count == 0 {
                break;
            }
            hasher.update(&buffer[..count]);
            target.write_all(&buffer[..count])?;
        }
        target.sync_all()?;
        drop(target);
        std::fs::rename(&partial, directory.join(&name))?;
        Ok(crate::packaging::hex(&hasher.finalize()))
    };
    let sha256 = finish().map_err(|error| {
        let _ = std::fs::remove_file(&partial);
        error.to_string()
    })?;
    let stamp = std::fs::symlink_metadata(directory.join(&name))
        .map(|metadata| MediaStamp::of(&metadata))
        .map_err(|error| error.to_string())?;
    Ok(SpooledCopy {
        name,
        sha256,
        stamp,
    })
}

fn remove_spooled(state_dir: &Path, name: &str) {
    let path = spool_dir(state_dir).join(name);
    if let Err(error) = std::fs::remove_file(&path)
        && error.kind() != std::io::ErrorKind::NotFound
    {
        tracing::warn!(%error, path = %path.display(), "Cannot remove a spooled screenshot");
    }
}

fn spool_bytes(state_dir: &Path) -> u64 {
    std::fs::read_dir(spool_dir(state_dir))
        .map(|entries| {
            entries
                .filter_map(Result::ok)
                .filter_map(|entry| entry.metadata().ok())
                .filter(std::fs::Metadata::is_file)
                .map(|metadata| metadata.len())
                .sum()
        })
        .unwrap_or(0)
}

/// Copies no entry refers to were made just before a crash, or outlived their entry. They are only
/// screenshots, and their entry is what would have uploaded them.
fn remove_orphaned_spool(state_dir: &Path, referenced: &BTreeSet<String>) {
    let spool = spool_dir(state_dir);
    for dir in [state_dir, &state_dir.join("media"), &spool] {
        match safe_media_directory(dir) {
            Ok(true) => {}
            Ok(false) => return,
            Err(reason) => {
                tracing::warn!(%reason, "Cannot reconcile the screenshot spool");
                return;
            }
        }
    }
    let Ok(entries) = std::fs::read_dir(spool) else {
        return;
    };
    for entry in entries.filter_map(Result::ok) {
        let name = entry.file_name().to_string_lossy().into_owned();
        if !referenced.contains(&name)
            && (valid_spool_name(&name)
                || name.strip_suffix(".partial").is_some_and(valid_spool_name))
        {
            let _ = std::fs::remove_file(entry.path());
        }
    }
}

/// For an agent that does not synchronize screenshots: nothing can keep them, so they are counted as lost
/// with the directory. Screenshots are volatile, and never a reason to keep a VM (decision 0051).
pub fn detach_without_synchronization(root: &Path, emulator: EmulatorType) -> DetachReport {
    let limits = MediaScanLimits::default();
    let mut report = DetachReport::default();
    if let Ok(scan) = scan_vm_media(root, emulator, &limits) {
        report.lost = scan
            .files
            .into_iter()
            .map(|file| {
                format!(
                    "{} (this agent does not synchronize screenshots)",
                    file.source_path
                )
            })
            .collect();
    }
    report
}
