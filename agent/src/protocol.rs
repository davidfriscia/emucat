//! Versioned WebSocket messages. Mirrors `packages/contracts/src/protocol.ts`; both are tested
//! against the same fixtures.

use serde::{Deserialize, Serialize};
use time::OffsetDateTime;
use uuid::Uuid;

use crate::discovery::DiscoveryReport;
use crate::emulators::{EmulatorType, VmName};
use crate::platform::{Architecture, Platform};
use crate::repository::RepositoryTransport;

pub const PROTOCOL_VERSION: u32 = 1;
pub const AGENT_MAX_MESSAGE_BYTES: usize = 64 * 1024;
/// How many VMs one status message can describe. Mirrors `MEDIA_STATUS_MAX_VMS` in the contracts.
pub const MEDIA_STATUS_MAX_VMS: usize = 100;

/// Application-defined close codes. Mirrors `WS_CLOSE_CODES` in the contracts.
pub mod close_codes {
    pub const INVALID_MESSAGE: u16 = 4400;
    pub const AGENT_REVOKED: u16 = 4401;
    pub const UNSUPPORTED_PROTOCOL_VERSION: u16 = 4406;
    pub const TIMED_OUT: u16 = 4408;
    pub const SUPERSEDED: u16 = 4409;
    pub const TOO_MANY_MESSAGES: u16 = 4429;
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Envelope {
    pub protocol_version: u32,
    pub id: Uuid,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub correlation_id: Option<Uuid>,
    #[serde(with = "time::serde::rfc3339")]
    pub sent_at: OffsetDateTime,
    #[serde(flatten)]
    pub message: Message,
}

impl Envelope {
    /// A new message from this agent, answering nothing.
    pub fn new(message: Message) -> Self {
        Self {
            protocol_version: PROTOCOL_VERSION,
            id: Uuid::new_v4(),
            correlation_id: None,
            sent_at: OffsetDateTime::now_utc(),
            message,
        }
    }

    pub fn answering(message: Message, correlation_id: Uuid) -> Self {
        Self {
            correlation_id: Some(correlation_id),
            ..Self::new(message)
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", content = "payload")]
pub enum Message {
    #[serde(rename = "agent.86box_media_challenge")]
    AgentMediaChallenge(MediaChallenge),
    #[serde(rename = "agent.86box_media_challenge_closed")]
    AgentMediaChallengeClosed(MediaChallengeId),
    #[serde(rename = "server.86box_media_decision")]
    ServerMediaDecision(MediaDecision),
    #[serde(rename = "agent.hello")]
    AgentHello(AgentHello),
    #[serde(rename = "agent.heartbeat")]
    AgentHeartbeat(Empty),
    #[serde(rename = "agent.discovery_result")]
    AgentDiscoveryResult(DiscoveryResult),
    #[serde(rename = "agent.discovery_error")]
    AgentDiscoveryError(DiscoveryError),
    #[serde(rename = "server.welcome")]
    ServerWelcome(ServerWelcome),
    #[serde(rename = "server.heartbeat_ack")]
    ServerHeartbeatAck(Empty),
    #[serde(rename = "server.error")]
    ServerError(ServerError),
    #[serde(rename = "server.discovery_request")]
    ServerDiscoveryRequest(DiscoveryRequest),
    #[serde(rename = "server.emulator_package_work")]
    ServerEmulatorPackageWork(DiscoveryRequest),
    #[serde(rename = "agent.registration_sync")]
    AgentRegistrationSync(RegistrationSync),
    #[serde(rename = "agent.registration_progress")]
    AgentRegistrationProgress(RegistrationProgress),
    #[serde(rename = "agent.registration_result")]
    AgentRegistrationResult(RegistrationResult),
    #[serde(rename = "agent.registration_error")]
    AgentRegistrationError(RegistrationFailure),
    #[serde(rename = "agent.registration_cleanup")]
    AgentRegistrationCleanup(RegistrationCleanup),
    #[serde(rename = "agent.repository_health_result")]
    AgentRepositoryHealthResult(RepositoryHealthResult),
    #[serde(rename = "server.registration_request")]
    ServerRegistrationRequest(RegistrationRequest),
    #[serde(rename = "server.clone_tested_request")]
    ServerCloneTestedRequest(CloneTestedRequest),
    #[serde(rename = "server.registration_cancel")]
    ServerRegistrationCancel(RegistrationCancel),
    #[serde(rename = "server.registration_ack")]
    ServerRegistrationAck(RegistrationAck),
    #[serde(rename = "server.repository_health_request")]
    ServerRepositoryHealthRequest(RepositoryHealthRequest),
    #[serde(rename = "server.registration_retry_cleanup")]
    ServerRegistrationRetryCleanup(RegistrationRetryCleanup),
    #[serde(rename = "agent.media_sync_status")]
    AgentMediaSyncStatus(MediaSyncStatus),
    #[serde(rename = "agent.restore_sync")]
    AgentRestoreSync(RestoreSync),
    #[serde(rename = "agent.restore_progress")]
    AgentRestoreProgress(RestoreProgress),
    #[serde(rename = "agent.restore_result")]
    AgentRestoreResult(RestoreResult),
    #[serde(rename = "agent.restore_error")]
    AgentRestoreError(RestoreFailure),
    #[serde(rename = "server.restore_request")]
    ServerRestoreRequest(RestoreRequest),
    #[serde(rename = "server.restore_cancel")]
    ServerRestoreCancel(RestoreCancel),
    #[serde(rename = "server.restore_ack")]
    ServerRestoreAck(RestoreAck),
    #[serde(rename = "agent.execution_sync")]
    AgentExecutionSync(ExecutionSync),
    #[serde(rename = "agent.vm_execution_status")]
    AgentVmExecutionStatus(VmExecutionStatus),
    #[serde(rename = "agent.vm_verify_result")]
    AgentVmVerifyResult(VmVerifyResult),
    #[serde(rename = "server.vm_launch")]
    ServerVmLaunch(VmLaunchRequest),
    #[serde(rename = "server.vm_launch_managed")]
    ServerVmLaunchManaged(ManagedVmLaunchRequest),
    #[serde(rename = "server.managed_package_check")]
    ServerManagedPackageCheck(ManagedPackageCheck),
    #[serde(rename = "agent.managed_package_checked")]
    AgentManagedPackageChecked(ManagedPackageChecked),
    #[serde(rename = "server.qemu_capture")]
    ServerQemuCapture(crate::capture::CaptureCommand),
    #[serde(rename = "server.qemu_capture_ack")]
    ServerQemuCaptureAck(crate::capture::CaptureAck),
    #[serde(rename = "server.qemu_capture_retry")]
    ServerQemuCaptureRetry(crate::capture::CaptureRetry),
    #[serde(rename = "agent.qemu_capture")]
    AgentQemuCapture(crate::capture::CaptureReport),
    #[serde(rename = "server.vm_stop")]
    ServerVmStop(VmStopRequest),
    #[serde(rename = "server.vm_execution_ack")]
    ServerVmExecutionAck(VmExecutionAck),
    #[serde(rename = "server.vm_recover")]
    ServerVmRecover(VmExecutionAck),
    #[serde(rename = "server.vm_verify")]
    ServerVmVerify(VmVerifyRequest),
    #[serde(rename = "server.vm_verify_ack")]
    ServerVmVerifyAck(VmVerifyAck),
    #[serde(rename = "server.workspace_discard")]
    ServerWorkspaceDiscard(WorkspaceDiscard),
    #[serde(rename = "agent.workspace_discard_result")]
    AgentWorkspaceDiscardResult(WorkspaceDiscardResult),
    #[serde(rename = "server.local_copy_remove")]
    ServerLocalCopyRemove(LocalCopyRemove),
    #[serde(rename = "server.local_copy_remove_ack")]
    ServerLocalCopyRemoveAck(LocalCopyRemoveAck),
    #[serde(rename = "agent.local_copy_remove_result")]
    AgentLocalCopyRemoveResult(LocalCopyRemoveResult),
    #[serde(rename = "server.archive_delete")]
    ServerArchiveDelete(ArchiveDelete),
    #[serde(rename = "agent.archive_delete_result")]
    AgentArchiveDeleteResult(ArchiveDeleteResult),
    #[serde(rename = "server.archive_cache_purge")]
    ServerArchiveCachePurge(ArchiveCachePurge),
    #[serde(rename = "agent.archive_cache_purge_result")]
    AgentArchiveCachePurgeResult(ArchiveCachePurgeResult),
    #[serde(rename = "server.archive_cache_observe")]
    ServerArchiveCacheObserve(ArchiveCacheObserve),
    #[serde(rename = "agent.archive_cache_observation")]
    AgentArchiveCacheObservation(ArchiveCacheObservation),
    #[serde(rename = "server.virtualbox_registration_request")]
    ServerVirtualBoxRegistrationRequest(VirtualBoxRegistrationRequest),
    #[serde(rename = "agent.virtualbox_registration_result")]
    AgentVirtualBoxRegistrationResult(VirtualBoxRegistrationResult),
    /// Clone one version into a new VM (decision 0052). Answered with the registration messages.
    #[serde(rename = "server.clone_request")]
    ServerCloneRequest(crate::vm_clone::CloneRequest),
    #[serde(rename = "server.virtualbox_control")]
    ServerVirtualBoxControl(VirtualBoxControl),
    #[serde(rename = "agent.virtualbox_control_result")]
    AgentVirtualBoxControlResult(VirtualBoxControlResult),
    #[serde(rename = "server.virtualbox_watch")]
    ServerVirtualBoxWatch(VirtualBoxWatch),
    #[serde(rename = "agent.virtualbox_states")]
    AgentVirtualBoxStates(VirtualBoxStates),
    #[serde(rename = "server.virtualbox_import")]
    ServerVirtualBoxImport(VirtualBoxImport),
    #[serde(rename = "server.virtualbox_delete")]
    ServerVirtualBoxDelete(VirtualBoxDelete),
    #[serde(rename = "server.virtualbox_operation_ack")]
    ServerVirtualBoxOperationAck(VirtualBoxOperationAck),
    #[serde(rename = "agent.virtualbox_operation_progress")]
    AgentVirtualBoxOperationProgress(VirtualBoxOperationProgress),
    #[serde(rename = "agent.virtualbox_operation_result")]
    AgentVirtualBoxOperationResult(VirtualBoxOperationResult),
    #[serde(rename = "server.virtualbox_capture")]
    ServerVirtualBoxCapture(VirtualBoxCaptureCommand),
    #[serde(rename = "agent.virtualbox_capture")]
    AgentVirtualBoxCapture(VirtualBoxCaptureReport),
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Empty {}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentHello {
    pub agent_version: String,
    pub platform: Platform,
    pub architecture: Architecture,
    #[serde(default, skip_serializing_if = "crate::protocol::is_false")]
    pub emulator_packages: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub box86_mode: Option<crate::config::Box86Mode>,
}

fn is_false(value: &bool) -> bool {
    !value
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerWelcome {
    pub agent_id: Uuid,
    pub heartbeat_interval_seconds: u32,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub box86_media_consent: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum MediaChallengeKind {
    Launch,
    Archive,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MediaChallenge {
    pub challenge_id: Uuid,
    pub operation_id: Uuid,
    pub kind: MediaChallengeKind,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MediaChallengeId {
    pub challenge_id: Uuid,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MediaDecision {
    pub challenge_id: Uuid,
    pub proceed: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ServerError {
    pub code: String,
    pub message: String,
}

/// The only command in this protocol version. It carries nothing the agent has to interpret, and
/// unknown fields are refused, so a server cannot point a scan anywhere but the configured paths.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DiscoveryRequest {
    pub operation_id: Uuid,
}

/// Says nothing about which agent this is: the server knows that from the connection.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveryResult {
    pub operation_id: Uuid,
    #[serde(flatten)]
    pub report: DiscoveryReport,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveryError {
    pub operation_id: Uuid,
    pub code: DiscoveryErrorCode,
    pub message: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DiscoveryErrorCode {
    Busy,
    ScanFailed,
    InvalidRequest,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RegistrationMode {
    Copy,
    Transfer,
    /// A further immutable version of a registered VM. Never removes anything. See decision 0037.
    Snapshot,
}

/// Which VM, in which repository, under which identities. It holds no path and no address: the agent
/// resolves a VM against its own base paths and a repository against its own configuration, and it
/// recomputes the archive key rather than believing it. Unknown fields are refused.
///
/// A snapshot names its parent, and only a snapshot does; only a snapshot can read a working copy. A
/// request that says otherwise fails to decode, and is answered as invalid.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", try_from = "RawRegistrationRequest")]
pub struct RegistrationRequest {
    pub operation_id: Uuid,
    pub emulator_type: EmulatorType,
    pub vm_name: VmName,
    pub mode: RegistrationMode,
    pub repository_id: Uuid,
    pub version_id: Uuid,
    pub archive_key: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent_version_id: Option<Uuid>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace_id: Option<Uuid>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CloneTestedSource {
    pub workspace_id: Uuid,
    pub vm_name: VmName,
    pub version_id: Uuid,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub apply_migration: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CloneTestedRequest {
    pub registration: RegistrationRequest,
    pub source: CloneTestedSource,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RawRegistrationRequest {
    operation_id: Uuid,
    emulator_type: EmulatorType,
    vm_name: VmName,
    mode: RegistrationMode,
    repository_id: Uuid,
    version_id: Uuid,
    archive_key: String,
    #[serde(default)]
    parent_version_id: Option<Uuid>,
    #[serde(default)]
    workspace_id: Option<Uuid>,
}

impl TryFrom<RawRegistrationRequest> for RegistrationRequest {
    type Error = &'static str;

    fn try_from(raw: RawRegistrationRequest) -> Result<Self, Self::Error> {
        let snapshot = raw.mode == RegistrationMode::Snapshot;
        if snapshot != raw.parent_version_id.is_some() {
            return Err("a snapshot names its parent, and nothing else does");
        }
        if raw.workspace_id.is_some() && !snapshot {
            return Err("only a snapshot reads a working copy");
        }
        if raw.parent_version_id == Some(raw.version_id) {
            return Err("a version cannot be its own parent");
        }
        Ok(Self {
            operation_id: raw.operation_id,
            emulator_type: raw.emulator_type,
            vm_name: raw.vm_name,
            mode: raw.mode,
            repository_id: raw.repository_id,
            version_id: raw.version_id,
            archive_key: raw.archive_key,
            parent_version_id: raw.parent_version_id,
            workspace_id: raw.workspace_id,
        })
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RegistrationCancel {
    pub operation_id: Uuid,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AckOutcome {
    /// The master is committed. `removeLocal` says whether the local copy may now be removed.
    Committed,
    /// There is no master for this operation, and there will not be one.
    Rejected,
    /// The server has everything. The agent can forget this operation.
    Closed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RegistrationAck {
    pub operation_id: Uuid,
    pub outcome: AckOutcome,
    #[serde(default)]
    pub version_id: Option<Uuid>,
    #[serde(default)]
    pub remove_local: bool,
    /// The published archive is referenced by nothing, and will never be.
    #[serde(default)]
    pub delete_published: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RepositoryHealthRequest {
    pub operation_id: Uuid,
    pub repository_id: Uuid,
}

/// How far along an operation is, as far as this agent knows. The server decides what follows.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RegistrationPhase {
    Running,
    Publishing,
    Published,
    Cleaning,
    Reported,
    /// The master exists, a screenshot blocked the removal, and this is kept so that it can be retried.
    MediaBlocked,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RegistrationSyncEntry {
    pub operation_id: Uuid,
    pub phase: RegistrationPhase,
}

/// Sent after every welcome. It also tells the server that this agent can register VMs.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RegistrationSync {
    pub operations: Vec<RegistrationSyncEntry>,
    /// This agent can create snapshots. An older server ignores it.
    #[serde(default)]
    pub snapshots: bool,
    /// This agent can export, run and watch VirtualBox machines (decision 0045). An older server ignores
    /// it, and only an agent with VirtualBox configured says so.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub virtualbox: bool,
    /// This agent can also import OVAs into VirtualBox, delete machines from it and capture screenshots of them
    /// (decision 0046). An older server ignores it, and never sends those commands to an agent that does not say it.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub virtualbox_management: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub virtualbox_owned_delete: bool,
    /// The imports and deletions this agent has journals for.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub virtualbox_operations: Vec<VirtualBoxOperationSyncEntry>,
    /// This agent can clone a version into a new VM (`server.clone_request`, decision 0052). An older server
    /// ignores it, and never sends a clone to an agent that does not say it.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub clones: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dry_run_clone: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dry_run_migration: Option<bool>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub box86_persistent_media: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RegistrationStage {
    Validating,
    Archiving,
    Uploading,
    Verifying,
    CleaningLocal,
}

/// Only real measurements: without a known total there is no total.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RegistrationProgress {
    pub operation_id: Uuid,
    pub stage: RegistrationStage,
    pub done_bytes: Option<u64>,
    pub total_bytes: Option<u64>,
}

/// What this agent verified. It is a report, and authorizes nothing: the server only accepts it for an
/// operation it created, from the agent it created it for, with the identities it issued.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RegistrationResult {
    pub operation_id: Uuid,
    pub version_id: Uuid,
    pub archive_key: String,
    pub archive_size_bytes: u64,
    pub archive_sha256: String,
    pub manifest_version: u32,
    pub manifest_sha256: String,
    pub file_count: u64,
    pub total_uncompressed_bytes: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RegistrationFailure {
    pub operation_id: Uuid,
    pub code: String,
    pub message: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LocalCopyStatus {
    Preserved,
    Removed,
    CleanupFailed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RegistrationCleanup {
    pub operation_id: Uuid,
    pub version_id: Uuid,
    pub local_copy: LocalCopyStatus,
    pub code: Option<String>,
    pub message: Option<String>,
}

/// The agent's local settings for a repository, minus anything secret. The server compares them with
/// its own record, since the two are configured separately.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RepositoryConfigSummary {
    pub host: String,
    pub port: u16,
    pub username: String,
    pub remote_root: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RepositoryHealthResult {
    pub operation_id: Uuid,
    pub repository_id: Uuid,
    pub ok: bool,
    pub code: Option<String>,
    pub message: Option<String>,
    pub configuration: Option<RepositoryConfigSummary>,
    pub host_key_fingerprint: Option<String>,
    pub free_bytes: Option<u64>,
    /// How the repository was reached for this check (decision 0055). Older agents do not say.
    #[serde(default)]
    pub transport: Option<RepositoryTransport>,
}

/// An administrator asks to try removing a local VM again, after a screenshot blocked it. It names
/// identities only, and the agent checks everything again before deleting anything.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RegistrationRetryCleanup {
    pub operation_id: Uuid,
    pub version_id: Uuid,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaSyncError {
    pub code: String,
    pub message: String,
    pub source_path: Option<String>,
}

/// One VM's screenshots, as this agent sees them.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaSyncVmStatus {
    pub emulator_type: EmulatorType,
    pub vm_name: VmName,
    pub pending: u32,
    pub uploading: u32,
    pub synchronized: u32,
    pub failed: u32,
    pub last_error: Option<MediaSyncError>,
}

/// Informational, for the web interface. The server decides nothing on it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaSyncStatus {
    pub vms: Vec<MediaSyncVmStatus>,
    pub truncated: bool,
}

/// Which master, under which identities, from which repository. It holds no path and no address: the
/// agent derives the destination from its own base paths, reaches the repository through its own
/// configuration, and recomputes the archive key. Unknown fields are refused.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RestoreRequest {
    pub operation_id: Uuid,
    pub emulator_type: EmulatorType,
    pub vm_name: VmName,
    pub repository_id: Uuid,
    pub version_id: Uuid,
    pub archive_key: String,
    pub archive_size_bytes: u64,
    pub archive_sha256: String,
    /// What the registration verified, when that is known.
    pub manifest_sha256: Option<String>,
    /// For checking disk space before downloading. Never treated as a limit.
    pub expected_uncompressed_bytes: Option<u64>,
    /// Restore into this working copy, under the agent's own workspaces directory, rather than under the
    /// emulator's base path. See decisions 0038 and 0040.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace_id: Option<Uuid>,
    /// What the working copy is for. Recorded with it, so that it is never run or snapshotted differently.
    /// Absent for a Milestone 7 working copy, which is `manual`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace_purpose: Option<WorkspacePurpose>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dry_run_master: Option<bool>,
    /// Replace the persistent local copy, which must exist (decision 0040). Never with `workspace_id`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub replace: Option<RestoreReplace>,
}

/// What a remote session's working copy is for (decision 0040).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WorkspacePurpose {
    RemoteVolatile,
    RemoteSnapshot,
    DryRun,
}

/// Replacing an existing persistent copy. The agent checks that the copy is the one of
/// `expected_version_id`, in this very directory, and, unless `discard_local_changes`, that it is unchanged.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RestoreReplace {
    pub expected_version_id: Option<Uuid>,
    pub discard_local_changes: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RestoreCancel {
    pub operation_id: Uuid,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RestoreAckOutcome {
    /// The server has recorded everything. The agent can forget this operation.
    Closed,
    /// The server does not recognize it. A directory that was published stays where it is.
    Rejected,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RestoreAck {
    pub operation_id: Uuid,
    pub outcome: RestoreAckOutcome,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RestorePhase {
    Running,
    Publishing,
    Published,
    Reported,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreSyncEntry {
    pub operation_id: Uuid,
    pub phase: RestorePhase,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreEmulator {
    pub emulator_type: EmulatorType,
    pub base_path: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreCapabilities {
    pub emulators: Vec<RestoreEmulator>,
    pub repository_ids: Vec<Uuid>,
    pub cache_max_bytes: u64,
    pub cache_used_bytes: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub archive_cache_count: Option<u64>,
    /// This agent can replace a persistent copy safely (decision 0040).
    #[serde(default)]
    pub replace_local: bool,
    /// This agent can remove a persistent copy (decision 0041).
    #[serde(default)]
    pub remove_local: bool,
    /// Distributed cleanup requires record-bound directory and version identity.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub remove_proven_local: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub remove_proven_workspace: Option<bool>,
    /// This agent can delete a version's archive from a repository it is configured for (decision 0041).
    #[serde(default)]
    pub delete_archives: bool,
    /// It can also delete a VirtualBox version's OVA (decision 0048).
    #[serde(default, rename = "deleteVirtualBoxArchives")]
    pub delete_virtualbox_archives: bool,
    #[serde(default, skip_serializing_if = "crate::protocol::is_false")]
    pub remove_empty_archive_directory: bool,
}

/// What can honestly be said about a local copy without reading it. A difference proves a change, and no
/// difference proves nothing, which is why this has no way to say "verified".
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LocalCopyCondition {
    Unverified,
    Modified,
    Absent,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalCopyReport {
    pub emulator_type: EmulatorType,
    pub vm_name: VmName,
    pub version_id: Uuid,
    pub status: LocalCopyCondition,
}

/// Sent after every welcome. It also tells the server that this agent can restore VMs.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreSync {
    pub operations: Vec<RestoreSyncEntry>,
    pub capabilities: RestoreCapabilities,
    pub local_copies: Vec<LocalCopyReport>,
    /// The Remote Snapshot working copies this agent holds. Saying so is also what tells a server that
    /// this agent keeps them.
    #[serde(default)]
    pub workspaces: Vec<Uuid>,
    /// The local copy removals this agent has journaled and not yet closed (decision 0041). Listing one
    /// is what tells the server that the command arrived, so it is never sent again.
    #[serde(default)]
    pub removals: Vec<LocalRemovalSyncEntry>,
}

/// How far a removal of a persistent local copy got (decision 0041).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LocalRemovalPhase {
    /// Nothing has moved yet.
    Checking,
    /// The directory and its identity are recorded, and it is being moved aside.
    Moving,
    /// Moved aside and forgotten; what was moved aside is being deleted.
    Removing,
    /// The answer is recorded, and repeated until the server closes it.
    Reported,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalRemovalSyncEntry {
    pub operation_id: Uuid,
    pub phase: LocalRemovalPhase,
}

/// Removes this agent's persistent copy of a VM. It names the VM and what the administrator saw, never a
/// path: the agent finds the directory under its own base path, and checks it is the copy that was shown.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LocalCopyRemove {
    pub operation_id: Uuid,
    pub emulator_type: EmulatorType,
    pub vm_name: VmName,
    pub expected_version_id: Option<Uuid>,
    pub discard_local_changes: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub require_proven_lineage: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub media_only: Option<bool>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub capture_ids: Vec<Uuid>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalCopyRemoveResult {
    pub operation_id: Uuid,
    pub removed: bool,
    pub cleanup_pending: bool,
    pub local_directory: Option<String>,
    pub code: Option<String>,
    pub message: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LocalCopyRemoveAckOutcome {
    Closed,
    Rejected,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LocalCopyRemoveAck {
    pub operation_id: Uuid,
    pub outcome: LocalCopyRemoveAckOutcome,
}

/// Whose archive a deletion names: a directory VM's ZIP, or a VirtualBox VM's OVA (decision 0048). The server
/// sends `virtualbox` only to an agent that says `deleteVirtualBoxArchives`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum ArchiveEmulatorType {
    #[serde(rename = "86box")]
    Box86,
    #[serde(rename = "qemu")]
    Qemu,
    #[serde(rename = "virtualbox")]
    VirtualBox,
}

impl From<EmulatorType> for ArchiveEmulatorType {
    fn from(emulator: EmulatorType) -> Self {
        match emulator {
            EmulatorType::Box86 => Self::Box86,
            EmulatorType::Qemu => Self::Qemu,
        }
    }
}

/// Deletes one version's archive from a repository. The agent derives the key itself, and refuses when
/// the one sent differs, so this can never name another object.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ArchiveDelete {
    pub operation_id: Uuid,
    pub version_id: Uuid,
    pub emulator_type: ArchiveEmulatorType,
    pub vm_name: VmName,
    pub repository_id: Uuid,
    pub archive_key: String,
    pub archive_size_bytes: u64,
    pub archive_sha256: String,
    #[serde(default, skip_serializing_if = "crate::protocol::is_false")]
    pub directory_only: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ArchiveDeleteOutcome {
    /// Deleted by this attempt, and looked for again: nothing is at the key.
    Deleted,
    /// Nothing was at the key when this attempt looked.
    Absent,
    Failed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveDeleteResult {
    pub operation_id: Uuid,
    pub version_id: Uuid,
    pub outcome: ArchiveDeleteOutcome,
    pub code: Option<String>,
    pub message: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RestoreStage {
    Validating,
    Downloading,
    Verifying,
    Extracting,
    PublishingLocal,
}

/// Only real measurements: without a known total there is no total.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreProgress {
    pub operation_id: Uuid,
    pub stage: RestoreStage,
    pub done_bytes: Option<u64>,
    pub total_bytes: Option<u64>,
    pub cache_hit: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreCache {
    pub hit: bool,
    pub downloaded_bytes: u64,
    pub archive_cached: bool,
    pub total_bytes: u64,
}

/// What this agent verified and where it put it. It is a report, and authorizes nothing.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreResult {
    pub operation_id: Uuid,
    pub version_id: Uuid,
    pub archive_size_bytes: u64,
    pub archive_sha256: String,
    pub manifest_version: u32,
    pub manifest_sha256: String,
    pub file_count: u64,
    pub total_uncompressed_bytes: u64,
    pub local_directory: String,
    pub cache: RestoreCache,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreFailure {
    pub operation_id: Uuid,
    pub code: String,
    pub message: String,
}

/// What a text frame from the server turned out to be.
#[derive(Debug, PartialEq)]
pub enum Decoded {
    Message(Box<Envelope>),
    /// This agent speaks a different protocol version. Reconnecting will not help.
    UnsupportedVersion(u64),
    /// A valid envelope with a type this version does not know. Newer servers may add types, so this
    /// is ignored rather than treated as an error.
    UnknownType(String),
    /// A known type with a payload that fails validation, naming the operation if one can be read.
    InvalidPayload {
        message_type: String,
        operation_id: Option<Uuid>,
    },
    /// Not an envelope at all.
    Malformed,
}

/// Decodes in stages, so that a version mismatch or an unknown type gets a precise answer. Malformed
/// input of any kind ends in a value, never a panic.
pub fn decode(text: &str) -> Decoded {
    let Ok(value) = serde_json::from_str::<serde_json::Value>(text) else {
        return Decoded::Malformed;
    };
    let Some(version) = value.get("protocolVersion").and_then(|v| v.as_u64()) else {
        return Decoded::Malformed;
    };
    if version != u64::from(PROTOCOL_VERSION) {
        return Decoded::UnsupportedVersion(version);
    }
    let Some(message_type) = value
        .get("type")
        .and_then(|v| v.as_str())
        .map(str::to_owned)
    else {
        return Decoded::Malformed;
    };
    match serde_json::from_value::<Envelope>(value.clone()) {
        Ok(envelope) => Decoded::Message(Box::new(envelope)),
        Err(_) if !is_known_type(&message_type) => Decoded::UnknownType(message_type),
        Err(_) => Decoded::InvalidPayload {
            operation_id: value
                .pointer("/payload/operationId")
                .or_else(|| value.pointer("/payload/sessionId"))
                .and_then(|v| v.as_str())
                .and_then(|id| Uuid::parse_str(id).ok()),
            message_type,
        },
    }
}

fn is_known_type(message_type: &str) -> bool {
    matches!(
        message_type,
        "server.qemu_capture"
            | "server.qemu_capture_ack"
            | "server.qemu_capture_retry"
            | "agent.qemu_capture"
            | "agent.hello"
            | "agent.heartbeat"
            | "agent.discovery_result"
            | "agent.discovery_error"
            | "server.welcome"
            | "server.heartbeat_ack"
            | "server.error"
            | "server.discovery_request"
            | "agent.registration_sync"
            | "agent.registration_progress"
            | "agent.registration_result"
            | "agent.registration_error"
            | "agent.registration_cleanup"
            | "agent.repository_health_result"
            | "server.registration_request"
            | "server.clone_request"
            | "server.registration_cancel"
            | "server.registration_ack"
            | "server.repository_health_request"
            | "server.registration_retry_cleanup"
            | "agent.media_sync_status"
            | "agent.restore_sync"
            | "agent.restore_progress"
            | "agent.restore_result"
            | "agent.restore_error"
            | "server.restore_request"
            | "server.restore_cancel"
            | "server.restore_ack"
            | "agent.execution_sync"
            | "agent.vm_execution_status"
            | "agent.86box_media_challenge"
            | "agent.86box_media_challenge_closed"
            | "server.86box_media_decision"
            | "agent.vm_verify_result"
            | "server.vm_launch"
            | "server.vm_stop"
            | "server.vm_execution_ack"
            | "server.vm_recover"
            | "server.vm_verify"
            | "server.vm_verify_ack"
            | "server.workspace_discard"
            | "agent.workspace_discard_result"
            | "server.local_copy_remove"
            | "server.local_copy_remove_ack"
            | "agent.local_copy_remove_result"
            | "server.archive_delete"
            | "agent.archive_delete_result"
            | "server.archive_cache_purge"
            | "agent.archive_cache_purge_result"
            | "server.archive_cache_observe"
            | "agent.archive_cache_observation"
            | "server.virtualbox_registration_request"
            | "agent.virtualbox_registration_result"
            | "server.virtualbox_control"
            | "agent.virtualbox_control_result"
            | "server.virtualbox_watch"
            | "agent.virtualbox_states"
            | "server.virtualbox_import"
            | "server.virtualbox_delete"
            | "server.virtualbox_operation_ack"
            | "agent.virtualbox_operation_progress"
            | "agent.virtualbox_operation_result"
            | "server.virtualbox_capture"
            | "agent.virtualbox_capture"
    )
}

/// Where a VM runs from. `local` runs the persistent copy; both remote modes run a working copy prepared
/// for that mode (decision 0040). A mode is refused, never treated as another one.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ExecutionMode {
    Local,
    RemoteVolatile,
    RemoteSnapshot,
}

/// Starts a VM that this agent holds. It names a session and a VM, and nothing about how: the executable,
/// the arguments and the directory all come from this agent's configuration and the VM's own files.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct VmLaunchRequest {
    pub session_id: Uuid,
    pub emulator_type: EmulatorType,
    pub vm_name: VmName,
    pub mode: ExecutionMode,
    /// The version the local copy is believed to come from, for the record. Never used to find files.
    pub version_id: Option<Uuid>,
    /// For the remote modes only: which working copy to run. The agent finds its directory itself.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace_id: Option<Uuid>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ManagedVmLaunchRequest {
    pub launch: VmLaunchRequest,
    pub repository_id: Uuid,
    pub package: crate::emulator_package::PackageMetadata,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub volatile_emulator: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dry_run: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ManagedPackageCheck {
    pub request_id: Uuid,
    pub package: crate::emulator_package::PackageMetadata,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ManagedPackageChecked {
    pub request_id: Uuid,
    pub status: String,
}

/// Asks a session's emulator to stop. `force` ends the process at once, and the server only sends it after
/// an administrator confirmed exactly that.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct VmStopRequest {
    pub session_id: Uuid,
    pub emulator_type: EmulatorType,
    pub vm_name: VmName,
    pub force: bool,
}

/// Removes a Remote Snapshot working copy. It names the copy and its VM, never a path: the agent finds
/// the directory under its own workspaces directory, and refuses while anything uses the VM.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WorkspaceDiscard {
    pub workspace_id: Uuid,
    pub emulator_type: EmulatorType,
    pub vm_name: VmName,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expected_version_id: Option<Uuid>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceDiscardResult {
    pub workspace_id: Uuid,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expected_version_id: Option<Uuid>,
    pub removed: bool,
    pub code: Option<String>,
    pub message: Option<String>,
}

/// The server has recorded a session's end. The agent can forget it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct VmExecutionAck {
    pub session_id: Uuid,
}

/// What the agent knows about a session's process. The server alone records `requested` and
/// `interrupted`, which an agent cannot know.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AgentExecutionState {
    Starting,
    Running,
    Stopping,
    Stopped,
    Exited,
    Failed,
    /// The agent cannot tell whether the process still runs. Nothing destructive may happen to the VM.
    Unknown,
}

impl AgentExecutionState {
    pub const fn is_terminal(self) -> bool {
        matches!(self, Self::Stopped | Self::Exited | Self::Failed)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VmExecutionStatus {
    pub session_id: Uuid,
    pub emulator_type: EmulatorType,
    pub vm_name: VmName,
    pub state: AgentExecutionState,
    pub pid: Option<u32>,
    /// When the operating system says the process was created. With the PID, it identifies the process.
    #[serde(with = "time::serde::rfc3339::option")]
    pub process_started_at: Option<OffsetDateTime>,
    #[serde(with = "time::serde::rfc3339::option")]
    pub started_at: Option<OffsetDateTime>,
    #[serde(with = "time::serde::rfc3339::option")]
    pub ended_at: Option<OffsetDateTime>,
    pub exit_code: Option<i64>,
    pub stop_requested: bool,
    /// Whether a graceful stop can be asked for at the moment.
    pub graceful_stop_available: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub screenshot_available: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub package_placement: Option<crate::managed_package::PackagePlacement>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub package_transport: Option<crate::repository::RepositoryTransport>,
    pub code: Option<String>,
    pub message: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExecutionEmulator {
    pub emulator_type: EmulatorType,
    pub launchable: bool,
    pub problem: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExecutionCapabilities {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_recovery: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub qemu_screenshot: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub volatile_emulator: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dry_run: Option<bool>,
    pub emulators: Vec<ExecutionEmulator>,
    pub modes: Vec<ExecutionMode>,
}

/// Sent after every welcome. It says what this agent can launch, every session it still knows of, and
/// which verifications it is running. Sending it is also what tells a server that this agent can launch.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExecutionSync {
    pub sessions: Vec<VmExecutionStatus>,
    pub capabilities: ExecutionCapabilities,
    pub verifications: Vec<Uuid>,
}

/// Verifies a local copy against a master. The identities let the agent find and check the manifest: its
/// SHA-256 must match, whichever copy of it the agent reads.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct VmVerifyRequest {
    pub operation_id: Uuid,
    pub emulator_type: EmulatorType,
    pub vm_name: VmName,
    pub version_id: Uuid,
    pub repository_id: Uuid,
    pub archive_key: String,
    pub archive_size_bytes: u64,
    pub archive_sha256: String,
    pub manifest_sha256: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct VmVerifyAck {
    pub operation_id: Uuid,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum VerifyResultStatus {
    Verified,
    Modified,
    Missing,
    Unavailable,
    VerificationFailed,
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VerifyPathList {
    pub count: u64,
    pub paths: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VmVerifyResult {
    pub operation_id: Uuid,
    pub version_id: Uuid,
    pub status: VerifyResultStatus,
    pub files_verified: u64,
    pub bytes_hashed: u64,
    pub duration_ms: u64,
    pub missing: VerifyPathList,
    pub modified: VerifyPathList,
    pub unexpected: VerifyPathList,
    /// The manifest the files were compared with, once it was found and checked.
    pub manifest_sha256: Option<String>,
    /// Where it came from: `local`, `cache` or `repository`.
    pub manifest_source: Option<String>,
    pub code: Option<String>,
    pub message: Option<String>,
}

// VirtualBox (decision 0045). A machine is always named by its UUID, never by its display name, and nothing
// here can name a path: the agent exports into its own staging directory, and VirtualBox keeps the machine.

/// Most machines one watch or one state report names. Mirrors `VIRTUALBOX_WATCH_MAX` in the contracts.
pub const VIRTUALBOX_WATCH_MAX: usize = 128;

/// Registers a powered-off VirtualBox machine: `VBoxManage export <uuid>` into an OVA, which becomes the
/// master as it is. Always a copy: the machine itself is not touched.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct VirtualBoxRegistrationRequest {
    pub operation_id: Uuid,
    pub vm_name: VmName,
    pub machine_uuid: Uuid,
    pub repository_id: Uuid,
    pub version_id: Uuid,
    pub archive_key: String,
}

/// The OVA is published and verified. It has no EmuCat manifest: the OVA is the archive.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VirtualBoxRegistrationResult {
    pub operation_id: Uuid,
    pub version_id: Uuid,
    pub archive_key: String,
    pub archive_size_bytes: u64,
    pub archive_sha256: String,
}

/// Every machine registered for this agent. Replaces the previous list.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct VirtualBoxWatch {
    pub machines: Vec<Uuid>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum VirtualBoxControlAction {
    /// `startvm <uuid> --type gui`
    Start,
    /// `controlvm <uuid> acpipowerbutton`, which the guest may ignore.
    AcpiShutdown,
    /// `controlvm <uuid> poweroff`. The server sends it only after an administrator confirmed it.
    Poweroff,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct VirtualBoxControl {
    pub session_id: Uuid,
    pub machine_uuid: Uuid,
    pub action: VirtualBoxControlAction,
}

/// Whether VirtualBox accepted a command. It never says that the machine changed state: an observation does.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VirtualBoxControlResult {
    pub session_id: Uuid,
    pub machine_uuid: Uuid,
    pub action: VirtualBoxControlAction,
    pub accepted: bool,
    pub code: Option<String>,
    pub message: Option<String>,
}

/// One watched machine, as last seen. `present: false` once `VBoxManage` no longer knows the UUID.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VirtualBoxObservation {
    pub machine_uuid: Uuid,
    pub present: bool,
    pub name: Option<String>,
    pub state: crate::virtualbox::VirtualBoxVmState,
    pub raw_state: Option<String>,
    pub state_changed_at: Option<String>,
    pub accessible: Option<bool>,
    #[serde(with = "time::serde::rfc3339")]
    pub observed_at: OffsetDateTime,
}

// VirtualBox management (decision 0046): imports into VirtualBox, deletions from it, and screenshots. A machine is
// still only ever named by its UUID; a machine's name is only compared, never used to choose one.

/// Imports one version's OVA as a new machine called `target_name`. Nothing existing is replaced or removed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct VirtualBoxImport {
    pub operation_id: Uuid,
    pub vm_name: VmName,
    pub version_id: Uuid,
    pub repository_id: Uuid,
    pub archive_key: String,
    pub archive_size_bytes: u64,
    pub archive_sha256: String,
    pub target_name: String,
}

/// `unregistervm <uuid> --delete` for exactly this machine, only if VirtualBox still calls it `machine_name` and it
/// is powered off when the agent looks again.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct VirtualBoxDelete {
    pub operation_id: Uuid,
    pub machine_uuid: Uuid,
    pub machine_name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub require_owned_storage: Option<bool>,
}

/// The server recorded the result: the journal can go.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct VirtualBoxOperationAck {
    pub operation_id: Uuid,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum VirtualBoxOperationStage {
    Checking,
    Downloading,
    Verifying,
    DryRun,
    Importing,
    Discovering,
    Deleting,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VirtualBoxOperationProgress {
    pub operation_id: Uuid,
    pub stage: VirtualBoxOperationStage,
    pub done_bytes: Option<u64>,
    pub total_bytes: Option<u64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum VirtualBoxOperationKind {
    Import,
    Delete,
}

/// `uncertain` is never success: VirtualBox may have done something this agent cannot confirm.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum VirtualBoxOperationOutcome {
    Succeeded,
    Failed,
    Uncertain,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VirtualBoxMachine {
    pub uuid: Uuid,
    pub name: String,
    pub state: crate::virtualbox::VirtualBoxVmState,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VirtualBoxOperationResult {
    pub operation_id: Uuid,
    pub kind: VirtualBoxOperationKind,
    pub outcome: VirtualBoxOperationOutcome,
    pub code: Option<String>,
    pub message: Option<String>,
    pub machine: Option<VirtualBoxMachine>,
    #[serde(default)]
    pub stray_machines: Vec<VirtualBoxMachine>,
    pub files_removed: Option<bool>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum VirtualBoxOperationPhase {
    /// Nothing irreversible has happened yet.
    Running,
    /// VBoxManage was asked to import or delete. After a restart this is reconciled, never repeated.
    Irreversible,
    Reported,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VirtualBoxOperationSyncEntry {
    pub operation_id: Uuid,
    pub phase: VirtualBoxOperationPhase,
}

/// `controlvm <uuid> screenshotpng` of a watched, running machine. Acknowledged and retried with
/// `server.qemu_capture_ack` and `server.qemu_capture_retry`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct VirtualBoxCaptureCommand {
    pub operation_id: Uuid,
    pub session_id: Uuid,
    pub vm_name: VmName,
    pub machine_uuid: Uuid,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VirtualBoxCaptureReport {
    #[serde(flatten)]
    pub request: VirtualBoxCaptureCommand,
    /// `capturing`, `uploading` or `failed`.
    pub state: String,
    pub sha256: Option<String>,
    pub uncertain: bool,
    pub code: Option<String>,
    pub message: Option<String>,
}

/// `complete` answers a watch, with every watched machine that could be inspected; otherwise only the
/// machines whose observation changed are listed. A machine that could not be inspected is left out.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VirtualBoxStates {
    pub complete: bool,
    pub available: bool,
    pub machines: Vec<VirtualBoxObservation>,
}
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ArchiveCachePurge {
    pub task_id: Uuid,
    pub version_id: Uuid,
    pub archive_sha256: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveCachePurgeResult {
    pub task_id: Uuid,
    pub outcome: ArchiveCachePurgeOutcome,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ArchiveCachePurgeOutcome {
    Confirmed,
    Busy,
    Failed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ArchiveCacheObserve {
    pub request_id: Uuid,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveCacheObservation {
    pub request_id: Uuid,
    pub used_bytes: u64,
    pub max_bytes: u64,
    pub archive_count: u64,
}
