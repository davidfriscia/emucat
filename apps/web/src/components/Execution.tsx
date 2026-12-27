import { CaptureScreenshot } from './CaptureScreenshot';
import { DryRunCloneCompletion } from './Clone';
import {
  EMULATOR_LABELS,
  isSessionActive,
  isWorkspaceActive,
  remoteSessionStep,
  type EmulatorExecution,
  type ExecutionAgentOption,
  type ExecutionMode,
  type ExecutionOptionsResponse,
  type LaunchIneligibleReason,
  type RemoteIneligibleReason,
  type RemoteSession,
  type RemoteSessionMode,
  type RemoteSessionStep,
  type VerifyIneligibleReason,
  type VmIdentity,
  type VmSession,
  type VmSessionState,
  type VmVerification,
  type WorkspacePurpose,
  type WorkspaceState,
} from '@emucat/contracts';
import { Camera, HardDrive, Info, Play, ShieldCheck, type LucideIcon } from 'lucide-react';
import { useCallback, useEffect, useEffectEvent, useId, useRef, useState } from 'react';
import { useLocation } from 'react-router';
import {
  abandonUnverifiedDryRun,
  abandonUnverifiedSession,
  createWorkspace,
  discardWorkspace,
  dismissSession,
  fetchExecutionOptions,
  fetchRestoreOptions,
  fetchVmSessions,
  fetchWorkspaces,
  launchVm,
  migrateDryRunVersion,
  recoverSession,
  resumeWorkspace,
  retryPublication,
  stopSession,
  verifyLocalCopy,
} from '../api';
import { usePolledData } from '../usePolledData';
import { formatBytes, formatTime } from './Agents';
import { ConfirmDestructive } from './Dialogs';
import { useModalDialog } from './Gallery';
import { restoreStateText, versionNamer, type VersionNamer } from './Restore';
import { shortId, SNAPSHOT_STATE_TEXT, versionLabel } from './Snapshots';
import { FormError } from './States';
import { OperationIndicator } from './operations/OperationStatus';
import { AgentActivity } from './operations/AgentActivity';
import { useVmOperations } from './operations/VmOperationsProvider';
import { ICON_SIZE, IconButton } from './ui/IconButton';
import { InfoPopover } from './ui/Popover';
import { isVmOperationActive, vmOperationSourceVersionId } from '@emucat/contracts';
import {
  STATE_BADGE as VIRTUALBOX_STATE_BADGE,
  STATE_TEXT as VIRTUALBOX_STATE_TEXT,
} from './VirtualBox';
import { useVirtualBoxChanged } from './VirtualBoxSource';

const ACTIVE_POLL_MS = 1_500;
const IDLE_POLL_MS = 10_000;
/** A VirtualBox machine starting or stopping. */
const VIRTUALBOX_TRANSITION_POLL_MS = 3_000;
/** A VirtualBox machine running, or a session of it active. */
const VIRTUALBOX_RUNNING_POLL_MS = 10_000;
/** A VirtualBox machine powered off: it is started from here, or seen by the agent within this. */
const VIRTUALBOX_IDLE_POLL_MS = 30_000;

export const SESSION_STATE_TEXT: Record<VmSessionState, string> = {
  requested: 'Requested',
  starting: 'Starting',
  running: 'Running',
  stopping: 'Stopping',
  stopped: 'Stopped',
  exited: 'Exited',
  failed: 'Failed',
  interrupted: 'Interrupted',
  unknown: 'State unknown',
};

export const MODE_TEXT: Record<ExecutionMode, string> = {
  local: 'Local',
  remote_volatile: 'Remote Volatile',
  remote_snapshot: 'Remote Snapshot',
};

/** Each mode's icon, beside its name (decision 0060). The name stays visible: a mode is a choice, not an action. */
const MODE_ICON: Record<ExecutionMode, LucideIcon> = {
  local: HardDrive,
  remote_volatile: Play,
  remote_snapshot: Camera,
};

const MODE_EXPLANATION: Record<ExecutionMode, string> = {
  local:
    'Runs the agent’s persistent local copy. Changes stay in that copy, and no version is ever touched.',
  remote_volatile:
    'Obtains the version you choose from the repository into a temporary copy, verified like any restore, and runs it. When the emulator exits, the temporary copy is deleted with every change. No local copy is needed, and the persistent one is not touched.',
  remote_snapshot:
    'Like Remote Volatile, but when the emulator exits the temporary copy is published as a new, immutable snapshot whose parent is exactly the version you chose, and only then deleted. If publishing fails, the copy is kept until it is published or you abandon it.',
};

export const WORKSPACE_STATE_TEXT: Record<WorkspaceState, string> = {
  preparing: 'Preparing',
  ready: 'Ready',
  running: 'Running',
  held: 'Waiting for confirmation',
  publishing: 'Publishing',
  publish_failed: 'Publication failed',
  discarding: 'Cleaning up',
  discarded: 'Finished',
  failed: 'Failed',
  lost: 'Lost',
};

const LAUNCH_TEXT: Record<LaunchIneligibleReason, string> = {
  agent_revoked: 'revoked',
  agent_offline: 'offline',
  agent_cannot_launch: 'its version cannot launch VMs',
  emulator_not_launchable: 'it cannot launch this emulator',
  vm_not_on_agent: 'it holds no copy of this VM',
  session_active: 'the VM is already running there',
  operation_in_progress: 'busy with this VM',
  source_unavailable: 'VirtualBox no longer lists or cannot read the machine there',
};

const REMOTE_TEXT: Record<RemoteIneligibleReason, string> = {
  agent_revoked: 'revoked',
  agent_offline: 'offline',
  agent_cannot_launch: 'its version cannot launch VMs',
  emulator_not_launchable: 'it cannot launch this emulator',
  mode_not_supported: 'its version cannot run this mode',
  agent_cannot_restore: 'its version cannot obtain VMs from a repository',
  emulator_not_configured: 'no base path for this emulator',
  repository_not_authorized: 'not associated with this VM’s repository',
  repository_not_configured: 'no local settings for this repository',
  no_versions: 'this VM has no version to run',
  session_active: 'the VM is already running there',
  remote_session_pending: 'a remote session of this VM is still pending there',
  operation_in_progress: 'busy with this VM',
};

const VERIFY_TEXT: Record<VerifyIneligibleReason, string> = {
  agent_revoked: 'revoked',
  agent_offline: 'offline',
  agent_cannot_verify: 'its version cannot verify VMs',
  no_master: 'there is no master to compare with',
  vm_not_on_agent: 'it holds no copy of this VM',
  session_active: 'the VM is running there',
  operation_in_progress: 'busy with another operation',
  not_supported: 'VirtualBox machines cannot be verified',
};

const VERIFY_STATUS_TEXT: Record<NonNullable<VmVerification['status']>, string> = {
  verified: 'Verified: identical to its version',
  modified: 'Modified: differs from its version',
  missing: 'Missing files',
  unavailable: 'Could not be checked',
  verification_failed: 'Verification failed',
};

const MANIFEST_SOURCE_TEXT: Record<NonNullable<VmVerification['manifestSource']>, string> = {
  local: 'kept with the local copy',
  cache: 'from the archive in the agent’s cache',
  repository: 'from the archive in the repository',
};

function sessionBadge(state: VmSessionState): string {
  switch (state) {
    case 'running':
      return 'text-bg-success';
    case 'failed':
      return 'text-bg-danger';
    case 'unknown':
    case 'interrupted':
      return 'text-bg-warning';
    case 'stopped':
    case 'exited':
      return 'text-bg-secondary';
    default:
      return 'text-bg-primary';
  }
}

function workspaceBadge(state: WorkspaceState): string {
  switch (state) {
    case 'running':
      return 'text-bg-success';
    case 'held':
    case 'publish_failed':
    case 'lost':
      return 'text-bg-warning';
    case 'failed':
      return 'text-bg-danger';
    case 'discarded':
      return 'text-bg-secondary';
    default:
      return 'text-bg-primary';
  }
}

function verifyBadge(status: VmVerification['status']): string {
  switch (status) {
    case 'verified':
      return 'text-bg-success';
    case 'modified':
    case 'missing':
      return 'text-bg-warning';
    case null:
      return 'text-bg-primary';
    default:
      return 'text-bg-danger';
  }
}

function contentText(local: ExecutionAgentOption['local']): string {
  if (!local.present) return 'No local copy';
  switch (local.contentStatus) {
    case 'verified':
      return `Local copy verified ${formatTime(local.lastVerifiedAt)}`;
    case 'modified':
      return 'Local copy differs from its version';
    default:
      return 'Local copy, not verified';
  }
}

/** One session: what it is doing, and the controls that make sense for it now. */
export function SessionCard({ session, onChange }: { session: VmSession; onChange: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [recoveryRequestedAt, setRecoveryRequestedAt] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<'force' | 'dismiss' | 'abandon-recovery' | null>(
    null,
  );
  const active = isSessionActive(session.state);
  const virtualbox = session.emulatorType === 'virtualbox';
  const temporary = session.emulatorExecution === 'volatile' || session.dryRun === true;
  const canStop =
    active &&
    session.agentOnline &&
    (session.state === 'starting' || session.state === 'running' || session.state === 'stopping');

  const stop = async () => {
    setBusy(true);
    setError(null);
    try {
      await stopSession(session.id, { force: false });
      onChange();
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
    }
  };

  const recover = async () => {
    setBusy(true);
    setError(null);
    try {
      const result = await recoverSession(session.id);
      setRecoveryRequestedAt(isSessionActive(result.state) ? session.updatedAt : null);
      onChange();
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
    }
  };

  return (
    <article className="card mb-2" aria-label={`Session of ${session.vmName}`}>
      <div className="card-body">
        <AgentActivity
          operation={session.dryRun ? 'Dry Run' : 'Emulator session'}
          agent={session.agentName}
          phase={
            busy
              ? 'dispatching'
              : session.state === 'interrupted' ||
                  (active && (!session.agentOnline || session.state === 'unknown'))
                ? 'interrupted'
                : session.state === 'running'
                  ? 'active'
                  : session.state === 'requested'
                    ? 'waiting'
                    : session.state === 'starting'
                      ? 'preparing'
                      : session.state === 'stopping'
                        ? 'working'
                        : session.state === 'failed'
                          ? 'failed'
                          : 'completed'
          }
          detail={session.preparation}
          transport={session.packageTransport}
        />
        <div className="d-flex flex-wrap gap-1 mb-2">
          <span className={`badge ${sessionBadge(session.state)}`}>
            {session.preparation ?? SESSION_STATE_TEXT[session.state]}
          </span>
          <span className="badge text-bg-dark border">{MODE_TEXT[session.mode]}</span>
          <span className="badge text-bg-dark border">{session.agentName}</span>
          {session.stopRequested && active ? (
            <span className="badge text-bg-light border">
              {session.forceRequested ? 'Forced stop requested' : 'Stop requested'}
            </span>
          ) : null}
        </div>
        <dl className="small settings-facts mb-2">
          {session.pid !== null ? (
            <>
              <dt>Process</dt>
              <dd>
                PID {session.pid}
                {session.processStartedAt
                  ? `, created ${formatTime(session.processStartedAt)}`
                  : ''}
              </dd>
            </>
          ) : null}
          <dt>Requested</dt>
          <dd>
            {formatTime(session.requestedAt)}
            {session.requestedByDisplayName ? ` by ${session.requestedByDisplayName}` : ''}
          </dd>
          {session.emulatorPackageId ? (
            <>
              <dt>Emulator execution</dt>
              <dd>{session.dryRun ? 'Dry Run' : temporary ? 'Volatile' : 'Persistent'}</dd>
            </>
          ) : null}
          {session.packagePlacement ? (
            <>
              <dt>Package acquisition</dt>
              <dd>
                {session.packagePlacement === 'reused'
                  ? 'Verified and reused'
                  : session.packagePlacement === 'temporary'
                    ? 'Downloaded temporarily'
                    : 'Downloaded and installed'}
                {session.packageTransport === 'sftp'
                  ? ' via direct SFTP'
                  : session.packageTransport === 'relay'
                    ? ' via relay'
                    : ''}
              </dd>
            </>
          ) : null}
          {session.startedAt ? (
            <>
              <dt>Started</dt>
              <dd>{formatTime(session.startedAt)}</dd>
            </>
          ) : null}
          {session.endedAt ? (
            <>
              <dt>Ended</dt>
              <dd>
                {formatTime(session.endedAt)}
                {session.exitCode !== null ? `, exit code ${session.exitCode}` : ''}
              </dd>
            </>
          ) : null}
        </dl>
        {active && !session.agentOnline ? (
          <div className="alert alert-warning small mb-2" role="status">
            The agent is offline. The VM is treated as running, and protected, until the agent says
            otherwise.
          </div>
        ) : null}
        {session.emulatorPackageId && session.state === 'running' && (
          <p className="small">
            Emulator window is running. Guest boot is not independently confirmed.
          </p>
        )}
        {session.error ? (
          <div
            className={`alert small mb-2 ${session.state === 'failed' ? 'alert-danger' : 'alert-warning'}`}
            role="alert"
          >
            {session.error.message}
            {session.recovery ? <div className="mt-1">{session.recovery}</div> : null}
          </div>
        ) : null}
        <FormError error={error} />
        {session.recoveryAbandonedAt && !session.dryRun ? (
          <p role="status" className="small">
            This session was abandoned. Its files and reservation stay protected until the Agent
            verifies exit.
          </p>
        ) : null}
        {session.state === 'unknown' && recoveryRequestedAt === session.updatedAt ? (
          <p role="status" className="small">
            Verification requested. The session remains protected until the Agent reports a result.
          </p>
        ) : null}
        {session.emulatorType === 'qemu' || session.emulatorType === 'virtualbox' ? (
          <CaptureScreenshot key={session.id} session={session} />
        ) : null}
        {active ? (
          <div className="d-flex flex-wrap gap-2">
            {session.state === 'unknown' && session.recoveryAvailable ? (
              <button
                type="button"
                className="btn btn-sm btn-outline-primary"
                disabled={busy || !session.agentOnline}
                onClick={() => void recover()}
              >
                Recover Session
              </button>
            ) : null}
            {session.state === 'unknown' &&
            temporary &&
            !session.dryRun &&
            !session.recoveryAbandonedAt ? (
              <button
                type="button"
                className="btn btn-sm btn-outline-danger"
                onClick={() => setConfirming('abandon-recovery')}
              >
                Abandon Session…
              </button>
            ) : null}
            {canStop ? (
              <button
                type="button"
                className="btn btn-sm btn-outline-primary"
                disabled={busy || !session.gracefulStopAvailable}
                title={
                  virtualbox
                    ? 'Presses the machine’s ACPI power button. The guest decides whether to shut down'
                    : session.gracefulStopAvailable
                      ? 'Asks the emulator to close'
                      : 'The emulator cannot be asked to close now'
                }
                onClick={() => void stop()}
              >
                {virtualbox ? 'Shut down (ACPI)' : 'Stop'}
              </button>
            ) : null}
            {canStop || (temporary && session.agentOnline && session.state === 'unknown') ? (
              <button
                type="button"
                className="btn btn-sm btn-outline-danger"
                disabled={busy}
                onClick={() => setConfirming('force')}
              >
                {virtualbox ? 'Power off…' : 'Force stop…'}
              </button>
            ) : null}
            {!temporary && (session.state === 'unknown' || session.state === 'requested') ? (
              <button
                type="button"
                className="btn btn-sm btn-outline-secondary theme-button"
                disabled={busy}
                onClick={() => setConfirming('dismiss')}
              >
                Dismiss…
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
      {confirming === 'abandon-recovery' ? (
        <ConfirmDestructive
          title={`Abandon this session of ${session.vmName}`}
          explanation="This does not stop the emulator or remove any uncertain files. No working copy from this session will be published. EmuCat retains the lock until the Agent verifies exit."
          action="Abandon Session"
          agent={session.agentName}
          onClose={() => setConfirming(null)}
          onConfirm={async () => {
            await abandonUnverifiedSession(session.id);
            setConfirming(null);
            onChange();
          }}
        />
      ) : null}
      {confirming === 'force' ? (
        <ConfirmDestructive
          title={virtualbox ? `Power off ${session.vmName}` : `Force ${session.vmName} to stop`}
          explanation={
            virtualbox
              ? 'VirtualBox powers the machine off at once, like pulling the plug. Anything the guest has not written to disk is lost, and its file systems may need checking. The machine and its disks are never deleted.'
              : "This ends the emulator at once, like pulling the plug. Anything the guest has not written to disk is lost, and its file systems may need checking. The VM's files are never deleted."
          }
          action={virtualbox ? 'Power off' : 'Force stop'}
          agent={session.agentName}
          cancelLabel="Keep it running"
          onClose={() => setConfirming(null)}
          onConfirm={async () => {
            await stopSession(session.id, { force: true, confirmVmName: session.vmName });
            setConfirming(null);
            onChange();
          }}
        />
      ) : null}
      {confirming === 'dismiss' ? (
        <ConfirmDestructive
          title={`Dismiss this session of ${session.vmName}`}
          explanation="The agent cannot tell whether this emulator runs. Check that computer first: once dismissed, restores, removals and verifications of this VM are allowed again, even if it is still running."
          action="Dismiss"
          agent={session.agentName}
          cancelLabel="Keep it running"
          onClose={() => setConfirming(null)}
          onConfirm={async () => {
            await dismissSession(session.id, session.vmName);
            setConfirming(null);
            onChange();
          }}
        />
      ) : null}
    </article>
  );
}

function PathList({ label, list }: { label: string; list: VmVerification['missing'] }) {
  if (!list || list.count === 0) return null;
  return (
    <div className="small mb-1">
      {label}: {list.count}
      <ul className="mb-0">
        {list.paths.map((path) => (
          <li key={path} className="vm-identity">
            {path}
          </li>
        ))}
        {list.count > list.paths.length ? <li>and {list.count - list.paths.length} more</li> : null}
      </ul>
    </div>
  );
}

export function VerificationResult({
  verification,
  online,
}: {
  verification: VmVerification;
  online?: boolean;
}) {
  const pending = verification.state === 'requested';
  return (
    <div className="mb-2" aria-label="Last verification">
      <AgentActivity
        operation="Verify local copy"
        agent={verification.agentName}
        phase={
          pending
            ? online === false
              ? 'interrupted'
              : 'waiting'
            : verification.state === 'expired' || verification.error
              ? 'failed'
              : 'completed'
        }
      />
      <div className="d-flex flex-wrap gap-1 mb-1">
        <span className={`badge ${verifyBadge(pending ? null : verification.status)}`}>
          {pending
            ? 'Verifying…'
            : verification.state === 'expired'
              ? 'Not answered'
              : verification.status
                ? VERIFY_STATUS_TEXT[verification.status]
                : 'Unknown'}
        </span>
        <span className="small text-body-secondary">
          {formatTime(verification.completedAt ?? verification.requestedAt)}
        </span>
      </div>
      {verification.filesVerified !== null && verification.bytesHashed !== null ? (
        <p className="small mb-1">
          {verification.filesVerified} files and {formatBytes(verification.bytesHashed)} hashed with
          SHA-256
          {verification.durationMs !== null
            ? ` in ${(verification.durationMs / 1000).toFixed(1)} s`
            : ''}
          {verification.manifestSource
            ? `, against the manifest ${MANIFEST_SOURCE_TEXT[verification.manifestSource]}`
            : ''}
          . Screenshots are not part of the check.
        </p>
      ) : null}
      <PathList label="Modified" list={verification.modified} />
      <PathList label="Missing" list={verification.missing} />
      <PathList label="Not in the master" list={verification.unexpected} />
      {verification.error ? (
        <div className="alert alert-warning small mb-0" role="alert">
          {verification.error.message}
          {verification.recovery ? <div className="mt-1">{verification.recovery}</div> : null}
        </div>
      ) : null}
    </div>
  );
}

const STEP_TEXT: Record<RemoteSessionStep, string> = {
  prepare: 'Obtain and verify the version',
  run: 'Run the emulator',
  publish: 'Publish the snapshot',
  cleanup: 'Remove the temporary copy',
};

/** The steps of a remote session, each marked done, current, failed or still to come. */
function RemoteSessionSteps({ workspace }: { workspace: RemoteSession }) {
  const purpose = workspace.purpose as RemoteSessionMode;
  const steps: RemoteSessionStep[] =
    purpose === 'remote_snapshot'
      ? ['prepare', 'run', 'publish', 'cleanup']
      : ['prepare', 'run', 'cleanup'];
  const at = remoteSessionStep(purpose, workspace.state);
  const failedStep: RemoteSessionStep | null =
    workspace.state === 'failed'
      ? 'prepare'
      : workspace.state === 'publish_failed'
        ? 'publish'
        : null;
  const index = at === 'done' ? steps.length : steps.indexOf(at);
  return (
    <ol className="list-unstyled small mb-2 update-stages" aria-label="Steps of this session">
      {steps.map((step, position) => {
        const failed = step === failedStep;
        const unknown = workspace.state === 'lost';
        const current = !failed && !unknown && position === index;
        const done =
          !failed && !unknown && (position < index || workspace.state === 'discarded') && !current;
        const state = failed ? 'failed' : current ? 'current' : done ? 'done' : 'pending';
        return (
          <li
            key={step}
            data-state={state}
            className="d-flex align-items-center gap-2"
            aria-current={current ? 'step' : undefined}
          >
            <span aria-hidden="true" className="update-stage-icon">
              {failed ? '✕' : current ? '…' : done ? '✓' : '○'}
            </span>
            <span className={state === 'pending' ? 'text-body-secondary' : undefined}>
              {STEP_TEXT[step]}
            </span>
            {current ? <span className="visually-hidden">(in progress)</span> : null}
            {failed ? <span className="visually-hidden">(failed)</span> : null}
          </li>
        );
      })}
    </ol>
  );
}

function remoteOutcome(workspace: RemoteSession, nameVersion: VersionNamer): string {
  switch (workspace.state) {
    case 'discarded':
      if (workspace.purpose === 'dry_run')
        return workspace.dryRun?.migrated
          ? 'Emulator version changed'
          : workspace.snapshotVersionId
            ? 'Clone completed'
            : 'Dry Run discarded';
      if (workspace.snapshotVersionId)
        return `Published as ${nameVersion(workspace.snapshotVersionId)}`;
      if (workspace.abandonedAt) return 'Snapshot abandoned';
      return workspace.purpose === 'remote_volatile'
        ? 'Ended, temporary copy removed'
        : 'Ended without a snapshot, temporary copy removed';
    case 'failed':
      return 'Could not be prepared';
    case 'lost':
      return 'Lost';
    default:
      return WORKSPACE_STATE_TEXT[workspace.state];
  }
}

/**
 * One remote session, from the request to the cleanup: where it is, what the server will do next by
 * itself, and the few decisions that are an administrator's (resume, retry, abandon).
 */
export function RemoteSessionCard({
  workspace,
  nameVersion,
  onChange,
}: {
  workspace: RemoteSession;
  nameVersion: VersionNamer;
  onChange: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [confirming, setConfirming] = useState<
    'resume' | 'abandon' | 'discard' | 'abandon-test' | null
  >(null);
  const [migrationAction, setMigrationAction] = useState<'change' | 'apply' | null>(null);
  const migrationRequest = useRef<{ action: 'change' | 'apply'; requestId: string } | null>(null);
  const purpose = workspace.purpose as RemoteSessionMode;
  const testing = workspace.purpose === 'dry_run';
  const label = testing ? 'Dry Run' : MODE_TEXT[purpose];
  const decisionReady =
    !workspace.abandonedAt &&
    (workspace.state === 'held' || workspace.state === 'publish_failed') &&
    (!workspace.session || ['exited', 'stopped', 'failed'].includes(workspace.session.state));
  const snapshot = purpose === 'remote_snapshot';
  const base = nameVersion(workspace.baseVersionId);
  const restore = workspace.restore;
  const publication = workspace.snapshot;
  const migration = workspace.dryRun?.migration;
  const migrationReady =
    decisionReady &&
    workspace.dryRun?.migrationAvailable &&
    workspace.session?.startedAt &&
    ['exited', 'stopped'].includes(workspace.session.state);

  const migrate = async (action: 'change' | 'apply') => {
    const existingId = workspace.dryRun?.migrationRequestId;
    if (migrationRequest.current?.action !== action) {
      migrationRequest.current = { action, requestId: existingId ?? crypto.randomUUID() };
    }
    await migrateDryRunVersion(workspace.id, migrationRequest.current);
    setMigrationAction(null);
    onChange();
  };

  const retry = async () => {
    setBusy(true);
    setError(null);
    try {
      await retryPublication(workspace.id);
      onChange();
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
    }
  };

  return (
    <article
      className="card mb-2"
      id={`workspace-${workspace.id}`}
      tabIndex={-1}
      aria-label={`${label} session on ${workspace.agentName}`}
    >
      <div className="card-body">
        <div className="d-flex flex-wrap align-items-center gap-1 mb-2">
          <span className={`badge ${workspaceBadge(workspace.state)}`}>
            {testing && workspace.state === 'publishing'
              ? migration
                ? 'Applying emulator migration'
                : 'Creating clone'
              : testing && workspace.state === 'publish_failed'
                ? migration
                  ? 'Migration failed — Retry available'
                  : 'Clone failed — Retry available'
                : testing && decisionReady
                  ? 'Stopped — Awaiting decision'
                  : WORKSPACE_STATE_TEXT[workspace.state]}
          </span>
          <span className="badge text-bg-dark border">{label}</span>
          <span className="badge text-bg-dark border">{workspace.agentName}</span>
          {!workspace.agentOnline && isWorkspaceActive(workspace.state) ? (
            <span className="badge text-bg-light border">Agent offline</span>
          ) : null}
        </div>
        {(busy ||
          workspace.state === 'preparing' ||
          workspace.state === 'publishing' ||
          workspace.state === 'discarding' ||
          workspace.state === 'publish_failed') && (
          <AgentActivity
            operation={label}
            agent={workspace.agentName}
            phase={
              busy
                ? 'dispatching'
                : workspace.state === 'publish_failed'
                  ? 'failed'
                  : !workspace.agentOnline
                    ? 'interrupted'
                    : workspace.state === 'preparing'
                      ? 'preparing'
                      : 'working'
            }
          />
        )}
        <p className="small mb-2">
          Runs <strong>{base}</strong>{' '}
          <span className="vm-identity" title={workspace.baseVersionId}>
            ({shortId(workspace.baseVersionId)})
          </span>
          , from a temporary copy. Requested {formatTime(workspace.createdAt)}
          {workspace.requestedByDisplayName ? ` by ${workspace.requestedByDisplayName}` : ''}.{' '}
          {testing
            ? workspace.dryRun?.migrated
              ? 'The VM now uses the package tested in this Dry Run.'
              : 'The test copy stays here until you decide. The original VM is not updated by the test itself.'
            : snapshot
              ? `When it ends, it becomes a new snapshot whose parent is ${base}.`
              : 'When it ends, every change is discarded.'}
        </p>
        {workspace.dryRun ? (
          <p className="small">
            Source VM: {workspace.vmName}.{' '}
            {workspace.dryRun.sourcePackageId ? (
              <>
                Original 86Box {workspace.dryRun.sourcePackageVersion ?? 'package'}
                {workspace.dryRun.sourcePackageVariant
                  ? ` (${workspace.dryRun.sourcePackageVariant})`
                  : ''}
                :{' '}
                <code title={workspace.dryRun.sourcePackageId}>
                  {shortId(workspace.dryRun.sourcePackageId)}
                </code>
                .{' '}
              </>
            ) : null}
            Tested 86Box {workspace.dryRun.targetPackageVersion ?? 'package'}
            {workspace.dryRun.targetPackageVariant
              ? ` (${workspace.dryRun.targetPackageVariant})`
              : ''}
            :{' '}
            <code title={workspace.dryRun.targetPackageId}>
              {shortId(workspace.dryRun.targetPackageId)}
            </code>
            . Source archive SHA-256:{' '}
            <code title={workspace.dryRun.archiveSha256}>
              {shortId(workspace.dryRun.archiveSha256)}
            </code>
            .
          </p>
        ) : null}
        <RemoteSessionSteps workspace={workspace} />
        {workspace.state === 'preparing' && restore ? (
          <p className="small mb-2" role="status">
            {restoreStateText(restore.state)}
            {restore.progress.doneBytes !== null && restore.progress.totalBytes
              ? `: ${formatBytes(restore.progress.doneBytes)} of ${formatBytes(restore.progress.totalBytes)}`
              : ''}
            {restore.cache.hit === true ? ', from the agent’s cache' : ''}
          </p>
        ) : null}
        {workspace.session && isSessionActive(workspace.session.state) ? (
          <SessionCard session={workspace.session} onChange={onChange} />
        ) : null}
        {workspace.state === 'publishing' ? (
          <p className="small mb-2" role="status">
            {publication
              ? (SNAPSHOT_STATE_TEXT[publication.state] ?? publication.state)
              : 'Starting the publication'}
            {publication &&
            publication.progress.doneBytes !== null &&
            publication.progress.totalBytes
              ? ` (${Math.round((100 * publication.progress.doneBytes) / publication.progress.totalBytes)}%)`
              : ''}
            {workspace.publishAttempts > 1 ? `, attempt ${workspace.publishAttempts}` : ''}
          </p>
        ) : null}
        {workspace.snapshotVersionId && !testing ? (
          <div className="alert alert-success small mb-2" role="status">
            Published as a new immutable version,{' '}
            <span className="vm-identity">{nameVersion(workspace.snapshotVersionId)}</span>, a child
            of {base}.
          </div>
        ) : null}
        {workspace.dryRun?.migrated ? (
          <p role="status" className="small">
            Emulator version changed.{' '}
            {migration === 'apply'
              ? 'The tested copy is now the master. Sync existing local copies before starting them.'
              : 'The master archive was not changed.'}
          </p>
        ) : testing && workspace.snapshotVersionId && publication ? (
          <p role="status" className="small">
            Clone published: {publication.vmName}.
          </p>
        ) : null}
        {workspace.abandonedAt && !testing ? (
          <p className="small text-body-secondary mb-2">
            The snapshot was abandoned {formatTime(workspace.abandonedAt)}: its changes were not
            published.
          </p>
        ) : null}
        {workspace.abandonedAt && testing ? (
          <p role="status" className="small">
            This test was abandoned and cannot be published.
            {isWorkspaceActive(workspace.state)
              ? ' Its files remain protected until the Agent verifies exit.'
              : ''}
          </p>
        ) : null}
        {workspace.error && workspace.state !== 'discarded' ? (
          <div
            className={`alert small mb-2 ${workspace.state === 'failed' ? 'alert-danger' : 'alert-warning'}`}
            role="alert"
          >
            {workspace.error.message}
          </div>
        ) : null}
        {workspace.recovery ? <p className="small mb-2">{workspace.recovery}</p> : null}
        {workspace.nextRetryAt && isWorkspaceActive(workspace.state) ? (
          <p className="small text-body-secondary mb-2">
            {workspace.state === 'discarding'
              ? `The agent is asked again ${formatTime(workspace.nextRetryAt)}.`
              : `Retried automatically ${formatTime(workspace.nextRetryAt)}.`}
          </p>
        ) : null}
        <FormError error={error} />
        <div className="d-flex flex-wrap gap-2">
          {workspace.state === 'publish_failed' && !testing ? (
            <>
              <button
                type="button"
                className="btn btn-sm btn-primary"
                disabled={busy}
                onClick={() => void retry()}
              >
                {busy ? 'Retrying…' : 'Retry publication'}
              </button>
              <button
                type="button"
                className="btn btn-sm btn-outline-danger"
                disabled={busy}
                onClick={() => setConfirming('abandon')}
              >
                Abandon snapshot…
              </button>
            </>
          ) : null}
          {workspace.state === 'held' && !testing ? (
            <button
              type="button"
              className="btn btn-sm btn-outline-primary"
              onClick={() => setConfirming('resume')}
            >
              Resume…
            </button>
          ) : null}
          {testing && decisionReady && !migration ? (
            <div className="border rounded p-2" role="group" aria-label="Create a new VM">
              <div className="small fw-semibold mb-1">Create a new VM</div>
              <DryRunCloneCompletion workspace={workspace} onChange={onChange} />
            </div>
          ) : null}
          {migrationReady && !migration ? (
            <div className="border rounded p-2" role="group" aria-label="Update the existing VM">
              <div className="small fw-semibold mb-1">Update the existing VM</div>
              <div className="d-flex flex-wrap gap-2">
                <button
                  type="button"
                  className="btn btn-sm btn-outline-primary"
                  onClick={() => setMigrationAction('change')}
                >
                  Change Emulator Version…
                </button>
                {workspace.dryRun?.applyAvailable ? (
                  <button
                    type="button"
                    className="btn btn-sm btn-outline-primary"
                    onClick={() => setMigrationAction('apply')}
                  >
                    Apply Tested VM &amp; Change Version…
                  </button>
                ) : null}
              </div>
            </div>
          ) : migrationReady && migration && workspace.state === 'publish_failed' ? (
            <button
              type="button"
              className="btn btn-sm btn-primary"
              disabled={busy}
              onClick={() => {
                setBusy(true);
                setError(null);
                void migrate(migration)
                  .catch(setError)
                  .finally(() => setBusy(false));
              }}
            >
              Retry migration
            </button>
          ) : null}
          {testing && !workspace.abandonedAt && workspace.session?.state === 'unknown' ? (
            <button
              type="button"
              className="btn btn-sm btn-outline-danger"
              onClick={() => setConfirming('abandon-test')}
            >
              Abandon Dry Run…
            </button>
          ) : null}
          {testing && decisionReady ? (
            <div className="border rounded p-2" role="group" aria-label="Discard test changes">
              <div className="small fw-semibold mb-1">Discard test changes</div>
              <button
                type="button"
                className="btn btn-sm btn-outline-danger"
                onClick={() => setConfirming('discard')}
              >
                Discard…
              </button>
            </div>
          ) : workspace.state === 'held' && !snapshot && !testing ? (
            <button
              type="button"
              className="btn btn-sm btn-outline-danger"
              onClick={() => setConfirming('discard')}
            >
              Discard…
            </button>
          ) : null}
        </div>
        {migrationAction ? (
          <ConfirmDestructive
            title={
              migrationAction === 'apply'
                ? 'Apply Tested VM & Change Version'
                : 'Change Emulator Version'
            }
            explanation={
              migrationAction === 'apply'
                ? 'The stopped test copy replaces this VM’s master. Existing local copies must be synced explicitly. The VM and all snapshots will use the tested package; snapshots were not individually verified.'
                : 'The master archive stays unchanged and the test changes are discarded. The master and every snapshot will use the tested package, even if only one archive was tested. This does not certify all versions.'
            }
            action={
              migrationAction === 'apply'
                ? 'Apply Tested VM & Change Version'
                : 'Change Emulator Version'
            }
            onClose={() => setMigrationAction(null)}
            agent={workspace.agentName}
            onConfirm={() => migrate(migrationAction)}
          />
        ) : null}
        {confirming === 'abandon-test' ? (
          <ConfirmDestructive
            title={`Abandon this Dry Run of ${workspace.vmName}`}
            explanation="The tested changes can no longer be published. EmuCat keeps the session locked and retains its files until the Agent can verify that the emulator and its descendants have stopped."
            action="Abandon Dry Run"
            agent={workspace.agentName}
            onClose={() => setConfirming(null)}
            onConfirm={async () => {
              await abandonUnverifiedDryRun(workspace.id);
              setConfirming(null);
              onChange();
            }}
          />
        ) : null}
      </div>
      {confirming === 'resume' ? (
        <ConfirmDestructive
          title={`Resume this session of ${workspace.vmName}`}
          explanation={
            snapshot
              ? 'The agent cannot say whether the emulator still runs. Check that computer first: once resumed, the temporary copy is published as a snapshot, then removed. Publishing a copy the emulator still writes to can capture it half-written.'
              : 'The agent cannot say whether the emulator still runs. Check that computer first: once resumed, the temporary copy is removed.'
          }
          action="Resume"
          agent={workspace.agentName}
          onClose={() => setConfirming(null)}
          onConfirm={async () => {
            await resumeWorkspace(workspace.id, workspace.vmName);
            setConfirming(null);
            onChange();
          }}
        />
      ) : null}
      {confirming === 'abandon' || confirming === 'discard' ? (
        <ConfirmDestructive
          title={
            confirming === 'abandon'
              ? `Abandon the snapshot of ${workspace.vmName}`
              : `Discard this session of ${workspace.vmName}`
          }
          explanation={
            confirming === 'abandon'
              ? 'The temporary copy is deleted without being published. Everything this session changed is lost for good. No existing version is affected.'
              : testing
                ? 'The temporary copy and all changes made during the test are permanently removed. The source VM and its snapshots are not changed.'
                : 'The temporary copy is deleted. Check first that the emulator no longer runs on that computer.'
          }
          action={confirming === 'abandon' ? 'Abandon snapshot' : 'Discard'}
          agent={workspace.agentName}
          onClose={() => setConfirming(null)}
          onConfirm={async () => {
            await discardWorkspace(workspace.id, workspace.vmName);
            setConfirming(null);
            onChange();
          }}
        />
      ) : null}
    </article>
  );
}

/** A few words under each mode's name, so that the three fit on one line. The full explanation is below. */
const MODE_TAGLINE: Record<ExecutionMode, string> = {
  local: 'Persistent local copy',
  remote_volatile: 'Temporary, nothing kept',
  remote_snapshot: 'Temporary, published',
};

/**
 * The three modes side by side, as one radio group: arrow keys move between them, and each radio's
 * description is its full explanation, or why it is unavailable. Only the chosen mode's explanation and
 * every refusal are shown, so that the row stays one line high; the rest stay available to screen readers
 * and as tooltips.
 */
function ModeSelector({
  modes,
  value,
  onChange,
}: {
  modes: ExecutionOptionsResponse['modes'];
  value: ExecutionMode;
  onChange: (mode: ExecutionMode) => void;
}) {
  return (
    <fieldset className="execution-modes">
      <legend className="form-label fs-6">Execution mode</legend>
      <div className="execution-mode-options">
        {modes.map((mode) => (
          <div className="execution-mode-option" key={mode.mode}>
            <input
              id={`mode-${mode.mode}`}
              className="btn-check"
              type="radio"
              name="execution-mode"
              value={mode.mode}
              checked={value === mode.mode}
              disabled={!mode.available}
              onChange={() => onChange(mode.mode)}
              aria-describedby={`mode-${mode.mode}-help`}
            />
            <label
              className="btn btn-outline-primary execution-mode-button"
              htmlFor={`mode-${mode.mode}`}
              title={mode.available ? MODE_EXPLANATION[mode.mode] : (mode.reason ?? undefined)}
              data-available={mode.available ? 'true' : 'false'}
            >
              <span className="execution-mode-name">
                {(() => {
                  const ModeIcon = MODE_ICON[mode.mode];
                  return <ModeIcon size={ICON_SIZE} aria-hidden="true" />;
                })()}
                {MODE_TEXT[mode.mode]}
                {mode.available ? null : (
                  <>
                    {' '}
                    <span className="visually-hidden">(not available)</span>
                  </>
                )}
              </span>
              <span className="execution-mode-tagline" aria-hidden="true">
                {mode.available ? MODE_TAGLINE[mode.mode] : 'Not available'}
              </span>
            </label>
          </div>
        ))}
      </div>
      <div className="execution-mode-help">
        {modes.map((mode) => {
          const shown = !mode.available || value === mode.mode;
          return (
            <p
              key={mode.mode}
              id={`mode-${mode.mode}-help`}
              className={shown ? 'form-text mt-1 mb-0' : 'visually-hidden'}
            >
              {mode.available ? (
                MODE_EXPLANATION[mode.mode]
              ) : (
                <>
                  <span className="fw-semibold">{MODE_TEXT[mode.mode]} is not available:</span>{' '}
                  {mode.reason}
                </>
              )}
            </p>
          );
        })}
      </div>
    </fieldset>
  );
}

/** What the run panel's Info says once: every mode's consequence, and how the emulator is started. */
function RunInfo({ emulatorType }: { emulatorType: VmIdentity['emulatorType'] }) {
  return (
    <>
      <h4 className="info-section mt-0">Execution modes</h4>
      <dl className="info-facts">
        {(Object.keys(MODE_TEXT) as ExecutionMode[]).map((mode) => (
          <div key={mode} className="contents-row">
            <dt>{MODE_TEXT[mode]}</dt>
            <dd>{MODE_EXPLANATION[mode]}</dd>
          </div>
        ))}
      </dl>
      <h4 className="info-section">Starting the emulator</h4>
      <p className="mb-1">
        {EMULATOR_LABELS[emulatorType]} is started by the agent itself, from its own settings;
        nothing typed here becomes part of a command.
      </p>
      <h4 className="info-section">Verifying</h4>
      <p className="mb-0">
        Verify local copy has the agent hash every file of its persistent copy and compare them with
        the version’s manifest. It only reads. A verification counts only if it happened after the
        agent’s latest connection.
      </p>
      <h4 className="info-section">Now</h4>
      <p className="mb-0">
        Now shows the emulator sessions of this VM and, apart from them, its archive operations: a
        snapshot being published or a clone being made is not the emulator running.
      </p>
    </>
  );
}

/** A version and mode chosen elsewhere, such as in the version history. A new token applies it again. */
export interface RunPreselection {
  versionId: string;
  mode: ExecutionMode;
  token: number | string;
  requestId?: string | undefined;
}

function dispatchAlreadyClaimed(id: string): boolean {
  try {
    return sessionStorage.getItem(`emucat:run:${id}`) !== null;
  } catch {
    return false;
  }
}

function eligibility(
  agent: ExecutionAgentOption,
  mode: ExecutionMode,
): { eligible: boolean; text: string | null; problem: string | null } {
  if (mode === 'local') {
    return {
      eligible: agent.launch.eligible,
      text: agent.launch.reason ? LAUNCH_TEXT[agent.launch.reason] : null,
      problem: agent.launch.problem,
    };
  }
  const remote = agent.remote[mode];
  return {
    eligible: remote.eligible,
    text: remote.reason ? REMOTE_TEXT[remote.reason] : null,
    problem: remote.problem,
  };
}

/**
 * Running this VM, in any mode, and verifying its local copy: one panel. Local runs the agent's persistent
 * copy; the remote modes run a temporary copy of a version chosen here, which the server prepares, runs
 * and cleans up (and, for Remote Snapshot, publishes) on its own. Administrators only.
 */
export function VmExecutionSection({
  vm,
  preselect = null,
}: {
  vm: VmIdentity;
  preselect?: RunPreselection | null;
}) {
  const { emulatorType, vmName } = vm;
  const loadOptions = useCallback(
    (signal: AbortSignal) => fetchExecutionOptions({ emulatorType, vmName }, signal),
    [emulatorType, vmName],
  );
  const loadSessions = useCallback(
    (signal: AbortSignal) => fetchVmSessions({ emulatorType, vmName, limit: 10 }, signal),
    [emulatorType, vmName],
  );
  const loadWorkspaces = useCallback(
    (signal: AbortSignal) => fetchWorkspaces({ emulatorType, vmName }, signal),
    [emulatorType, vmName],
  );
  const loadVersions = useCallback(
    (signal: AbortSignal) => fetchRestoreOptions({ emulatorType, vmName }, signal),
    [emulatorType, vmName],
  );
  const [fastPoll, setFastPoll] = useState(false);
  const interval = fastPoll ? ACTIVE_POLL_MS : IDLE_POLL_MS;
  const options = usePolledData(loadOptions, interval);
  const sessions = usePolledData(loadSessions, interval);
  const workspaces = usePolledData(loadWorkspaces, interval);
  const versions = usePolledData(loadVersions, IDLE_POLL_MS);
  const [agentId, setAgentId] = useState<string | null>(null);
  const [mode, setMode] = useState<ExecutionMode>(preselect?.mode ?? 'local');
  const [emulatorExecution, setEmulatorExecution] = useState<EmulatorExecution>('persistent');
  const [versionId, setVersionId] = useState<string | null>(preselect?.versionId ?? null);
  const [applied, setApplied] = useState<RunPreselection['token'] | null>(preselect?.token ?? null);
  const [busy, setBusy] = useState<'launch' | 'verify' | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [started, setStarted] = useState<string | null>(null);
  const [directHandled, setDirectHandled] = useState<string | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const nowHeading = useId();
  // One request per intent: a retry after a lost response finds what it already started, and a
  // different agent, version or mode is a different request.
  const request = useRef<{ intent: string; id: string } | null>(null);

  if (preselect && preselect.token !== applied) {
    setApplied(preselect.token);
    setMode(preselect.mode);
    setEmulatorExecution('persistent');
    setVersionId(preselect.versionId);
    setError(null);
  }

  const token = preselect?.token;
  useEffect(() => {
    if (token === undefined) return;
    heading.current?.scrollIntoView?.({ block: 'start' });
    heading.current?.focus();
  }, [token, preselect?.requestId]);

  const agents = options.data?.agents ?? [];
  const chosen =
    agents.find((agent) => agent.agentId === agentId) ??
    agents.find((agent) => eligibility(agent, mode).eligible) ??
    agents.find((agent) => agent.activeSession) ??
    agents[0];
  const history = sessions.data?.sessions ?? [];
  const sessionList = workspaces.data?.workspaces ?? [];
  const remoteSessions = sessionList.filter((item) => item.purpose !== 'manual');
  const activeRemote = remoteSessions.filter((item) => isWorkspaceActive(item.state));
  const workspaceAnchor = useLocation().hash.slice(1);
  const targetWorkspace = remoteSessions.find(
    (workspace) => `workspace-${workspace.id}` === workspaceAnchor,
  );
  const focusedWorkspace = useRef<string | null>(null);
  useEffect(() => {
    if (!workspaceAnchor) focusedWorkspace.current = null;
    if (!targetWorkspace || focusedWorkspace.current === workspaceAnchor) return;
    const card = document.getElementById(workspaceAnchor);
    if (card) {
      focusedWorkspace.current = workspaceAnchor;
      card.focus({ preventScroll: true });
      card.scrollIntoView?.({ block: 'start' });
    }
  }, [targetWorkspace, workspaceAnchor]);
  const endedRemote = remoteSessions.filter((item) => !isWorkspaceActive(item.state)).slice(0, 5);
  if (
    targetWorkspace &&
    !isWorkspaceActive(targetWorkspace.state) &&
    !endedRemote.includes(targetWorkspace)
  ) {
    endedRemote.push(targetWorkspace);
  }
  const purposeOf = new Map<string, WorkspacePurpose>(
    sessionList.map((item) => [item.id, item.purpose]),
  );
  const nameVersion = versionNamer(versions.data);
  const versionChoices =
    versions.data?.versions && versions.data.versions.length > 0
      ? versions.data.versions
      : versions.data?.master
        ? [{ ...versions.data.master, kind: 'master' as const, snapshotName: null }]
        : [];
  // A version chosen elsewhere is never quietly replaced by another one.
  const selectedVersion =
    versionId !== null
      ? versionChoices.find((item) => item.versionId === versionId)
      : (versionChoices.find((item) => item.kind === 'master') ?? versionChoices[0]);
  const directId = preselect?.requestId;
  const directPending =
    preselect?.mode === 'remote_volatile' &&
    directId !== undefined &&
    directHandled !== directId &&
    !dispatchAlreadyClaimed(directId);
  const volatileAgents = agents.filter((agent) => agent.remote.remote_volatile.eligible);
  const directAgent =
    volatileAgents.find((agent) => agent.agentId === agentId) ??
    (volatileAgents.length === 1 ? volatileAgents[0] : undefined);
  const directVersion = directPending
    ? versionChoices.find((item) => item.versionId === preselect.versionId)
    : undefined;
  const directAgentId = directAgent?.agentId;
  const directVersionId = directVersion?.repositoryEnabled ? directVersion.versionId : undefined;
  const directModeAvailable = options.data?.modes.some(
    (item) => item.mode === 'remote_volatile' && item.available,
  );

  const transitional =
    history.some((session) => ['requested', 'starting', 'stopping'].includes(session.state)) ||
    agents.some((agent) => agent.lastVerification?.state === 'requested') ||
    activeRemote.some((item) =>
      ['preparing', 'ready', 'publishing', 'discarding'].includes(item.state),
    );
  if (transitional !== fastPoll) setFastPoll(transitional);

  const refresh = () => {
    options.refresh();
    sessions.refresh();
    workspaces.refresh();
  };

  const dispatchDirect = useEffectEvent(
    (id: string, targetAgent: string, targetVersion: string) => {
      if (dispatchAlreadyClaimed(id)) return;
      try {
        sessionStorage.setItem(`emucat:run:${id}`, 'submitted');
      } catch {
        setDirectHandled(id);
        setError(
          new Error(
            'This browser cannot protect automatic dispatch against a reload. Use Start to send the request explicitly.',
          ),
        );
        return;
      }
      setDirectHandled(id);
      setBusy('launch');
      setError(null);
      request.current = {
        intent: `remote_volatile/${targetAgent}/${targetVersion}/persistent`,
        id,
      };
      void createWorkspace(vm, {
        agentId: targetAgent,
        versionId: targetVersion,
        mode: 'remote_volatile',
        requestId: id,
      })
        .then(
          (created) => {
            request.current = null;
            setStarted(`Remote Volatile session requested on ${created.agentName}.`);
            refresh();
          },
          (failure: unknown) => setError(failure),
        )
        .finally(() => setBusy(null));
    },
  );

  useEffect(() => {
    if (directPending && directId && directAgentId && directVersionId && directModeAvailable) {
      const pending = window.setTimeout(
        () => dispatchDirect(directId, directAgentId, directVersionId),
        0,
      );
      return () => window.clearTimeout(pending);
    }
  }, [directPending, directId, directAgentId, directVersionId, directModeAvailable]);

  const requestIdFor = (intent: string): string => {
    if (request.current?.intent !== intent) request.current = { intent, id: crypto.randomUUID() };
    return request.current.id;
  };

  const act = async (kind: 'launch' | 'verify') => {
    if (!chosen) return;
    const placement = emulatorExecution === 'volatile' ? ({ emulatorExecution } as const) : {};
    if (kind === 'launch' && placement.emulatorExecution && !chosen.volatileEmulator) return;
    setBusy(kind);
    setError(null);
    setStarted(null);
    try {
      if (kind === 'verify') {
        await verifyLocalCopy({ agentId: chosen.agentId, emulatorType, vmName });
      } else if (mode === 'local') {
        await launchVm({
          agentId: chosen.agentId,
          emulatorType,
          vmName,
          mode,
          ...placement,
          requestId: requestIdFor(`local/${chosen.agentId}/${emulatorExecution}`),
        });
        request.current = null;
      } else if (selectedVersion) {
        const created = await createWorkspace(vm, {
          agentId: chosen.agentId,
          versionId: selectedVersion.versionId,
          mode,
          ...placement,
          requestId: requestIdFor(
            `${mode}/${chosen.agentId}/${selectedVersion.versionId}/${emulatorExecution}`,
          ),
        });
        request.current = null;
        setStarted(
          `${MODE_TEXT[mode]} session of ${versionLabel(selectedVersion)} requested on ${created.agentName}.`,
        );
      }
      refresh();
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(null);
    }
  };

  const modeAvailable = options.data?.modes.find((item) => item.mode === mode)?.available ?? false;
  const remote = mode !== 'local';
  const allowed = chosen ? eligibility(chosen, mode) : null;
  const canStart =
    !directPending &&
    busy === null &&
    modeAvailable &&
    (allowed?.eligible ?? false) &&
    (emulatorExecution === 'persistent' || chosen?.volatileEmulator === true) &&
    (!remote || (selectedVersion !== undefined && selectedVersion.repositoryEnabled));
  const localSession =
    chosen?.activeSession && !chosen.activeSession.workspaceId ? chosen.activeSession : null;
  // The VM's archive operations, from the one list every section shares (decision 0060). They are not sessions: a
  // snapshot being published, or a clone being made, is shown as such, and never as the emulator running.
  const operations = useVmOperations();
  const archiveOperations =
    operations?.visible.filter((entry) => isVmOperationActive(entry.operation)) ?? [];
  const sessionsNow = localSession !== null || activeRemote.length > 0;
  const nothingNow = !sessionsNow && archiveOperations.length === 0 && !chosen?.lastVerification;

  return (
    <section className="card execution-panel" aria-labelledby="vm-execution-heading">
      <div className="card-body">
        <div className="vm-section-header">
          <h2 id="vm-execution-heading" ref={heading} tabIndex={-1} className="vm-section-title">
            <Play size={ICON_SIZE + 2} aria-hidden="true" />
            Run and verify
          </h2>
          <div className="vm-section-actions">
            <InfoPopover
              icon={Info}
              label="About running and verifying"
              tooltip="About running and verifying"
              tooltipPlacement="start"
              title="Running and verifying"
              wide
            >
              <RunInfo emulatorType={emulatorType} />
            </InfoPopover>
          </div>
        </div>
        {options.error && !options.data ? (
          <p className="small text-body-secondary">
            Sessions and verification are not available right now.
          </p>
        ) : null}
        {options.data && agents.length === 0 ? (
          <p className="small mb-0">No paired agent can run this VM.</p>
        ) : null}
        {directPending ? (
          <div className="my-3">
            {options.error || versions.error ? (
              <p role="alert">Could not check launch availability.</p>
            ) : !options.data || !versions.data ? (
              <AgentActivity
                operation="Run Volatile"
                phase="preparing"
                detail="Checking the exact version and eligible Agents"
              />
            ) : !directVersionId || !directModeAvailable ? (
              <p role="alert">The selected version is not available for volatile execution.</p>
            ) : !volatileAgents.length ? (
              <AgentActivity
                operation="Run Volatile"
                phase="waiting"
                detail="No eligible Agent is available"
              />
            ) : !directAgent ? (
              <>
                <label className="form-label" htmlFor="volatile-run-agent">
                  Agent for Run Volatile
                </label>
                <select
                  id="volatile-run-agent"
                  className="form-select"
                  value=""
                  onChange={(event) => setAgentId(event.target.value)}
                >
                  <option value="" disabled>
                    Select an Agent
                  </option>
                  {volatileAgents.map((agent) => (
                    <option key={agent.agentId} value={agent.agentId}>
                      {agent.agentName}
                    </option>
                  ))}
                </select>
              </>
            ) : (
              <AgentActivity
                operation="Run Volatile"
                agent={directAgent.agentName}
                phase="preparing"
              />
            )}
            <button
              type="button"
              className="btn btn-sm btn-outline-secondary mt-2"
              onClick={() => {
                try {
                  if (directId) sessionStorage.setItem(`emucat:run:${directId}`, 'cancelled');
                } catch {
                  /* Explicit Start remains available. */
                }
                setDirectHandled(directId ?? null);
              }}
            >
              Cancel automatic start
            </button>
          </div>
        ) : options.data && chosen ? (
          <div className="execution-layout">
            <div className="execution-mode-area">
              <ModeSelector modes={options.data.modes} value={mode} onChange={setMode} />
            </div>
            <div className="execution-controls">
              {remote ? (
                <div className="mb-3">
                  <label htmlFor="execution-version" className="form-label">
                    Version
                  </label>
                  <select
                    id="execution-version"
                    className="form-select"
                    value={selectedVersion?.versionId ?? versionId ?? ''}
                    aria-describedby="execution-version-help"
                    onChange={(event) => setVersionId(event.target.value)}
                  >
                    {versionChoices.length === 0 ? (
                      <option value="">No version available</option>
                    ) : null}
                    {versionChoices.length > 0 && !selectedVersion ? (
                      <option value={versionId ?? ''} disabled>
                        Choose a version
                      </option>
                    ) : null}
                    {versionChoices.map((item) => (
                      <option
                        key={item.versionId}
                        value={item.versionId}
                        disabled={!item.repositoryEnabled}
                      >
                        {versionLabel(item)}, {formatTime(item.createdAt)}
                        {item.repositoryEnabled ? '' : ' (repository disabled)'}
                      </option>
                    ))}
                  </select>
                  <div id="execution-version-help" className="form-text">
                    {mode === 'remote_snapshot'
                      ? 'The new snapshot’s parent is exactly this version.'
                      : 'Runs exactly this version. Nothing is kept.'}
                  </div>
                </div>
              ) : null}
              <div className="mb-2">
                <label htmlFor="execution-agent" className="form-label">
                  Agent
                </label>
                <select
                  id="execution-agent"
                  className="form-select"
                  value={chosen.agentId}
                  onChange={(event) => setAgentId(event.target.value)}
                >
                  {agents.map((agent) => (
                    <option key={agent.agentId} value={agent.agentId}>
                      {agent.agentName}
                      {agent.activeSession ? ' (running)' : agent.online ? '' : ' (offline)'}
                    </option>
                  ))}
                </select>
              </div>
              {options.data?.managedEmulator ? (
                <div className="mb-2">
                  <label htmlFor="execution-emulator-placement" className="form-label">
                    Emulator execution
                  </label>
                  <select
                    id="execution-emulator-placement"
                    className="form-select"
                    value={emulatorExecution}
                    onChange={(event) =>
                      setEmulatorExecution(
                        event.target.value === 'volatile' ? 'volatile' : 'persistent',
                      )
                    }
                  >
                    <option value="persistent">Persistent</option>
                    <option value="volatile" disabled={!chosen.volatileEmulator}>
                      Volatile
                    </option>
                  </select>
                  <p className="form-text mb-0">
                    {chosen.volatileEmulator
                      ? 'Volatile downloads a separate copy of the exact bound package, without installing it. This does not change how VM data is saved.'
                      : 'Volatile emulator execution needs an updated Windows Agent.'}
                  </p>
                </div>
              ) : null}
              <p className="small mb-2">
                {contentText(chosen.local)}
                {chosen.local.present ? ` on ${chosen.agentName}.` : '.'}{' '}
                {remote ? 'Remote modes do not need one, and never change it. ' : ''}
                {EMULATOR_LABELS[emulatorType]} is started by the agent itself, from its own
                settings; nothing typed here becomes part of a command.
              </p>
              {allowed?.problem ? (
                <p className="small text-body-secondary mb-2">{allowed.problem}</p>
              ) : null}
              <FormError error={error} />
              {started ? (
                <div className="alert alert-info small" role="status">
                  {started}
                </div>
              ) : null}
              <div className="d-flex flex-wrap gap-2 mb-2 execution-actions">
                {/* Labelled as well as drawn: what starts, and in which mode, must be read, not guessed. */}
                <IconButton
                  icon={Play}
                  variant="primary"
                  showLabel
                  label={
                    busy === 'launch'
                      ? 'Starting…'
                      : mode === 'local'
                        ? 'Launch'
                        : `Start ${MODE_TEXT[mode]}`
                  }
                  tooltip=""
                  loading={busy === 'launch'}
                  disabled={!canStart}
                  onClick={() => void act('launch')}
                />
                <IconButton
                  icon={ShieldCheck}
                  showLabel
                  label={busy === 'verify' ? 'Starting…' : 'Verify local copy'}
                  tooltip=""
                  loading={busy === 'verify'}
                  disabled={busy !== null || !chosen.verify.eligible}
                  onClick={() => void act('verify')}
                />
              </div>
              {allowed && !allowed.eligible && allowed.text ? (
                <p className="small text-body-secondary mb-1">
                  Cannot {mode === 'local' ? 'launch' : `start ${MODE_TEXT[mode]}`} on{' '}
                  {chosen.agentName}: {allowed.text}.
                </p>
              ) : null}
              {!chosen.verify.eligible && chosen.verify.reason ? (
                <p className="small text-body-secondary mb-0">
                  Cannot verify on {chosen.agentName}: {VERIFY_TEXT[chosen.verify.reason]}.
                </p>
              ) : null}
            </div>
            <section className="execution-now" aria-labelledby={nowHeading}>
              <h3 id={nowHeading} className="h6">
                Now
              </h3>
              {busy ? (
                <AgentActivity
                  operation={busy === 'verify' ? 'Verify local copy' : 'Start VM'}
                  agent={chosen.agentName}
                  phase="dispatching"
                />
              ) : null}
              {nothingNow ? (
                <p className="small text-body-secondary mb-0">Nothing is running.</p>
              ) : !sessionsNow && archiveOperations.length > 0 ? (
                <p className="small text-body-secondary mb-2">No VM session is running.</p>
              ) : null}
              {localSession ? <SessionCard session={localSession} onChange={refresh} /> : null}
              {activeRemote.map((item) => (
                <RemoteSessionCard
                  key={item.id}
                  workspace={item}
                  nameVersion={nameVersion}
                  onChange={refresh}
                />
              ))}
              {archiveOperations.length > 0 ? (
                <div className="mb-2">
                  <h4 className="info-section mt-0">Archive operations</h4>
                  <ul className="list-unstyled d-flex flex-column align-items-start gap-1 mb-0">
                    {archiveOperations.map((entry) => {
                      const sourceId = vmOperationSourceVersionId(entry);
                      return (
                        <li key={entry.operation.id}>
                          <OperationIndicator
                            entry={entry}
                            subject={sourceId ? nameVersion(sourceId) : null}
                            align="start"
                          />
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ) : null}
              {chosen.lastVerification ? (
                <VerificationResult verification={chosen.lastVerification} online={chosen.online} />
              ) : null}
            </section>
          </div>
        ) : null}
        {endedRemote.length > 0 ? (
          <div className="mt-3">
            <h3 className="h6">Recent remote sessions</h3>
            <div className="table-responsive">
              <table className="table table-sm small align-middle mb-0">
                <thead>
                  <tr>
                    <th scope="col">Requested</th>
                    <th scope="col">Agent</th>
                    <th scope="col">Mode</th>
                    <th scope="col">Version</th>
                    <th scope="col">Outcome</th>
                  </tr>
                </thead>
                <tbody>
                  {endedRemote.map((item) => (
                    <tr key={item.id} id={`workspace-${item.id}`} tabIndex={-1}>
                      <td>{formatTime(item.createdAt)}</td>
                      <td>{item.agentName}</td>
                      <td>
                        {item.purpose === 'dry_run'
                          ? 'Dry Run'
                          : MODE_TEXT[item.purpose as RemoteSessionMode]}
                      </td>
                      <td>{nameVersion(item.baseVersionId)}</td>
                      <td>
                        {remoteOutcome(item, nameVersion)}
                        {item.error && item.state !== 'discarded' ? (
                          <span className="d-block text-body-secondary">{item.error.message}</span>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ) : null}
        {history.length > 0 ? (
          <div className="mt-3">
            {history
              .filter((item) => item.emulatorType === 'qemu' && !isSessionActive(item.state))
              .slice(0, 3)
              .map((item) => (
                <CaptureScreenshot key={item.id} session={item} />
              ))}
            <h3 className="h6">Session history</h3>
            <div className="table-responsive">
              <table className="table table-sm small mb-0">
                <thead>
                  <tr>
                    <th scope="col">Requested</th>
                    <th scope="col">Agent</th>
                    <th scope="col">Mode</th>
                    <th scope="col">State</th>
                    <th scope="col">Ended</th>
                  </tr>
                </thead>
                <tbody>
                  {history.map((session) => (
                    <tr key={session.id}>
                      <td>{formatTime(session.requestedAt)}</td>
                      <td>{session.agentName}</td>
                      <td>
                        {MODE_TEXT[session.mode]}
                        {session.workspaceId && purposeOf.get(session.workspaceId) === 'manual'
                          ? ' (manual working copy)'
                          : ''}
                      </td>
                      <td>
                        <span className={`badge ${sessionBadge(session.state)}`}>
                          {SESSION_STATE_TEXT[session.state]}
                        </span>
                        {session.error ? (
                          <span className="d-block text-body-secondary">{session.error.code}</span>
                        ) : null}
                      </td>
                      <td>
                        {session.endedAt ? formatTime(session.endedAt) : '—'}
                        {session.exitCode !== null ? ` (exit ${session.exitCode})` : ''}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ) : null}
      </div>
    </section>
  );
}

/**
 * The run panel over the page, for administrators: launching never means leaving it. Sessions are
 * polled only while it is open. A version and mode can be chosen beforehand, as the version history does.
 */
export function VmLaunchDialog({
  vm,
  title,
  preselect = null,
  onClose,
}: {
  vm: VmIdentity;
  title: string;
  preselect?: RunPreselection | null;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDivElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  useModalDialog(dialog, closeButton, onClose);
  return (
    <div className="modal-backdrop-custom">
      <div
        ref={dialog}
        className="restore-dialog run-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="launch-dialog-title"
      >
        <div className="d-flex align-items-center gap-2 mb-2 text-white">
          <h2 id="launch-dialog-title" className="h5 mb-0 flex-grow-1">
            Launch {title}
          </h2>
          <button
            ref={closeButton}
            type="button"
            className="btn btn-sm btn-light"
            onClick={onClose}
          >
            Close
          </button>
        </div>
        {vm.emulatorType === 'virtualbox' ? (
          <VirtualBoxExecutionSection vm={vm} />
        ) : (
          <VmExecutionSection vm={vm} preselect={preselect} />
        )}
      </div>
    </div>
  );
}

/**
 * Running a VirtualBox VM (decision 0045): the machine runs in place, on the agent that registered it, and
 * only locally. Its state is what that agent last saw VirtualBox report; a session moves on only when the
 * agent sees the machine change, whoever started or stopped it.
 */
export function VirtualBoxExecutionSection({ vm }: { vm: VmIdentity }) {
  const { emulatorType, vmName } = vm;
  const loadOptions = useCallback(
    (signal: AbortSignal) => fetchExecutionOptions({ emulatorType, vmName }, signal),
    [emulatorType, vmName],
  );
  const loadSessions = useCallback(
    (signal: AbortSignal) => fetchVmSessions({ emulatorType, vmName, limit: 10 }, signal),
    [emulatorType, vmName],
  );
  const [pace, setPace] = useState<'transition' | 'running' | 'idle'>('idle');
  const interval =
    pace === 'transition'
      ? VIRTUALBOX_TRANSITION_POLL_MS
      : pace === 'running'
        ? VIRTUALBOX_RUNNING_POLL_MS
        : VIRTUALBOX_IDLE_POLL_MS;
  const options = usePolledData(loadOptions, interval);
  const sessions = usePolledData(loadSessions, interval);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const request = useRef<string | null>(null);

  const source = options.data?.virtualbox ?? null;
  const agent = options.data?.agents.find((item) => item.agentId === source?.agentId) ?? null;
  const history = sessions.data?.sessions ?? [];
  const active = agent?.activeSession ?? null;
  const transitional =
    history.some((session) => ['requested', 'starting', 'stopping'].includes(session.state)) ||
    (source?.state !== null &&
      source?.state !== undefined &&
      ['starting', 'stopping'].includes(source.state));
  const running =
    active !== null ||
    history.some((session) => isSessionActive(session.state)) ||
    source?.state === 'running' ||
    source?.state === 'paused';
  const nextPace = transitional ? 'transition' : running ? 'running' : 'idle';
  if (nextPace !== pace) setPace(nextPace);

  const { refresh: refreshOptions } = options;
  const { refresh: refreshSessions } = sessions;
  const refresh = useCallback(() => {
    refreshOptions();
    refreshSessions();
  }, [refreshOptions, refreshSessions]);
  // A link, relink, unlink, import or deletion changes which machine this runs.
  useVirtualBoxChanged(vm, refresh);

  const start = async () => {
    if (!agent) return;
    setBusy(true);
    setError(null);
    request.current ??= crypto.randomUUID();
    try {
      await launchVm({
        agentId: agent.agentId,
        emulatorType,
        vmName,
        mode: 'local',
        requestId: request.current,
      });
      request.current = null;
      refresh();
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
    }
  };

  const stateText = source?.state
    ? source.state === 'unknown' && source.rawState
      ? `Unknown (${source.rawState})`
      : VIRTUALBOX_STATE_TEXT[source.state]
    : 'Not observed yet';

  return (
    <section className="card execution-panel" aria-labelledby="vm-execution-heading">
      <div className="card-body">
        <h2 id="vm-execution-heading" className="h6 card-title">
          Run in VirtualBox
        </h2>
        {options.error && !options.data ? (
          <p className="small text-body-secondary">Running is not available right now.</p>
        ) : null}
        {options.data && !source ? (
          <p className="small mb-0">
            This VM has no VirtualBox machine recorded. It cannot be run from here.
          </p>
        ) : null}
        {source ? (
          <>
            <dl className="small settings-facts mb-2">
              <dt>Agent</dt>
              <dd>
                {source.agentName}{' '}
                {source.agentOnline ? null : <span className="badge text-bg-warning">Offline</span>}
              </dd>
              <dt>In VirtualBox</dt>
              <dd className="virtualbox-name">{source.displayName}</dd>
              <dt>UUID</dt>
              <dd>
                <code className="vm-identity small">{source.machineUuid}</code>
              </dd>
              <dt>State</dt>
              <dd>
                <span
                  className={`badge ${source.state ? VIRTUALBOX_STATE_BADGE[source.state] : 'text-bg-dark border'}`}
                >
                  {stateText}
                </span>
                {source.observedAt ? (
                  <span className="text-body-secondary">
                    {' '}
                    as seen {formatTime(source.observedAt)}
                  </span>
                ) : null}
              </dd>
            </dl>
            {source.present === false ? (
              <div className="alert alert-warning small" role="status">
                VirtualBox on {source.agentName} no longer lists this machine. The catalog entry and
                its master are kept. Register the machine again in VirtualBox, with the same UUID,
                to run it from here.
              </div>
            ) : null}
            <p className="small text-body-secondary">
              Only Local: the machine runs in place, on the agent that registered it. Remote
              Volatile and Remote Snapshot are not available for VirtualBox machines.
            </p>
            {busy ? (
              <AgentActivity operation="Start VM" agent={source.agentName} phase="dispatching" />
            ) : null}
            {active ? (
              <SessionCard session={active} onChange={refresh} />
            ) : (
              <div className="d-flex flex-wrap align-items-center gap-2">
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={busy || !agent?.launch.eligible}
                  onClick={() => void start()}
                >
                  <Play size={ICON_SIZE} className="me-1" aria-hidden="true" />
                  Start
                </button>
                {agent && !agent.launch.eligible && agent.launch.reason ? (
                  <span className="small text-body-secondary">
                    Cannot start now: {agent.launch.problem ?? LAUNCH_TEXT[agent.launch.reason]}
                  </span>
                ) : null}
              </div>
            )}
            <FormError error={error} />
            {history.filter((session) => !isSessionActive(session.state)).length > 0 ? (
              <details className="mt-3">
                <summary className="small">Earlier sessions</summary>
                <div className="mt-2">
                  {history
                    .filter((session) => !isSessionActive(session.state))
                    .slice(0, 5)
                    .map((session) => (
                      <SessionCard key={session.id} session={session} onChange={refresh} />
                    ))}
                </div>
              </details>
            ) : null}
          </>
        ) : null}
      </div>
    </section>
  );
}
