import type { VmDeletionStatus, VmIdentity } from '@emucat/contracts';
import { Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import {
  deleteNativeVm,
  fetchVmDeletion,
  retireVmDeletionAgent,
  retryVmDeletion,
} from '../../../api';
import { ConfirmDestructive, ConfirmDialog } from '../../../components/Dialogs';
import { AgentActivity } from '../../../components/operations/AgentActivity';
import { FormError } from '../../../components/States';
import { IconButton } from '../../../components/ui/IconButton';
import { useAuth } from '../../../auth';
import { LocalMediaRepository } from '../../../workbench/local-media';

export function NativeVmDeletionAction({ vm }: { vm: VmIdentity }) {
  const navigate = useNavigate();
  const [requestId, setRequestId] = useState<string | null>(null);
  return (
    <section className="mt-4" aria-labelledby="vm-delete-heading">
      <h2 id="vm-delete-heading" className="vm-section-title">
        Administration
      </h2>
      <IconButton
        icon={Trash2}
        danger
        label="Delete Virtual Machine"
        text="Delete Virtual Machine"
        onClick={() => setRequestId(crypto.randomUUID())}
      />
      {requestId && (
        <ConfirmDestructive
          title={`Delete ${vm.vmName}?`}
          explanation={
            vm.emulatorType === 'virtualbox'
              ? 'This permanently removes the VM, its archives, Gallery, notes and verified VirtualBox copies. Shared storage and backups are not removed.'
              : 'This permanently removes the VM, its archives, Gallery, notes and managed copies on available Agents. Offline Agents do not block deletion. Shared packages and backups are not removed.'
          }
          action="Delete Virtual Machine"
          showActivity
          onConfirm={async () => {
            const result = await deleteNativeVm(vm, requestId);
            void navigate(`/admin/vm-deletions/${result.id}`, { replace: true });
          }}
          onClose={() => setRequestId(null)}
        />
      )}
    </section>
  );
}

const agentStateText = {
  queued: 'Queued',
  requested: 'Waiting for receipt',
  cleaning_leftovers: 'Removing remaining files',
  confirmed: 'Removal confirmed',
  failed: 'Cleanup failed',
  retired_unconfirmed: 'Agent retired; physical cleanup unconfirmed',
} as const;

const retryable = new Set([
  'agent_busy',
  'operation_in_progress',
  'vm_running',
  'media_cleanup_pending',
]);

const complete = (status: VmDeletionStatus) =>
  status.state === 'completed' || status.state === 'completed_unconfirmed';

export function VmDeletionPage({ browser = false }: { browser?: boolean }) {
  const { deletionId } = useParams<{ deletionId: string }>();
  return deletionId ? (
    <VmDeletionView key={deletionId} deletionId={deletionId} browser={browser} />
  ) : null;
}

function VmDeletionView({ deletionId, browser }: { deletionId: string; browser: boolean }) {
  const [status, setStatus] = useState<VmDeletionStatus | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [actionError, setActionError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [retiring, setRetiring] = useState<{ id: string; name: string } | null>(null);
  const [reason, setReason] = useState('');

  useEffect(() => {
    const control = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const update = async () => {
      try {
        const record = await fetchVmDeletion(deletionId, control.signal, browser);
        if (control.signal.aborted) return;
        setStatus(record);
        setLoadError(null);
        if (complete(record)) return;
      } catch (error) {
        if (control.signal.aborted) return;
        setLoadError(error);
      }
      timer = setTimeout(() => void update(), 2_000);
    };
    void update();
    return () => {
      control.abort();
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [deletionId, browser]);

  const retry = async (agentId?: string) => {
    setBusy(true);
    setActionError(null);
    try {
      setStatus(await retryVmDeletion(deletionId, agentId, browser));
    } catch (error) {
      setActionError(error);
    } finally {
      setBusy(false);
    }
  };

  const done = status && complete(status);
  if (!browser && status && status.emulatorType !== 'virtualbox') {
    const failure = !done && status.lastErrorCode;
    const unconfirmed =
      status.pendingWorkspaces > 0 ||
      status.cacheAgents.length > 0 ||
      status.agents.some((agent) => agent.state !== 'confirmed');
    return (
      <section className="vstack gap-3">
        <title>VM deletion · EmuCat</title>
        <h1>
          {done
            ? `Deleted ${status.vmName}`
            : failure
              ? `Could not delete ${status.vmName}`
              : `Deleting ${status.vmName}`}
        </h1>
        <AgentActivity
          operation="VM deletion"
          phase={done ? 'completed' : failure ? 'failed' : 'working'}
        />
        {done && unconfirmed && (
          <p>
            Cleanup was not confirmed on every Agent. Cached archives can be cleaned when an Agent
            reconnects.
          </p>
        )}
        {failure && (
          <>
            <p>
              {failure === 'vm_deletion_repository_directory'
                ? 'The repository directory could not be removed. Check access and whether it contains files that do not belong to this VM.'
                : failure === 'repository_unavailable'
                  ? 'No Agent can currently reach the repository. Reconnect a repository Agent and retry.'
                  : failure === 'vm_deletion_agent_timeout' ||
                      failure === 'vm_deletion_repository_timeout'
                    ? 'Cleanup was not confirmed in time. Reconnect the Agent and retry.'
                    : failure === 'vm_deletion_directory_agent_unavailable'
                      ? 'Connect an updated Agent that can access this repository over SFTP, then retry.'
                      : 'Some files could not be removed. Check the repository or Agent and retry.'}
            </p>
            <button
              type="button"
              className="btn btn-outline-primary align-self-start"
              disabled={busy}
              onClick={() => void retry()}
            >
              Retry deletion
            </button>
          </>
        )}
        <FormError error={loadError ?? actionError} />
        <Link to="/admin/catalog">Back to catalog</Link>
      </section>
    );
  }
  const waiting =
    status &&
    (status.pendingWorkspaces > 0 ||
      status.cacheAgents.some((agent) => agent.pending > 0) ||
      status.virtualBoxMachines.some((machine) => machine.state === 'queued') ||
      status.agents.some((agent) => !['confirmed', 'retired_unconfirmed'].includes(agent.state)));
  return (
    <section className="vstack gap-3">
      <title>VM deletion · EmuCat</title>
      <h1>{status ? `VM deletion: ${status.vmName}` : 'VM deletion'}</h1>
      <Link to={browser ? '/' : '/admin/catalog'}>Back to catalog</Link>
      <FormError error={loadError ?? actionError} />
      {!status ? (
        <AgentActivity operation="VM deletion" phase="preparing" />
      ) : (
        <>
          <AgentActivity
            operation="VM deletion"
            phase={
              status.state === 'completed_unconfirmed' && !browser
                ? 'interrupted'
                : done
                  ? 'completed'
                  : status.lastErrorCode
                    ? 'failed'
                    : waiting
                      ? 'waiting'
                      : 'working'
            }
          />
          {status.state === 'completed_unconfirmed' && (
            <p className="alert alert-warning mb-0">
              {browser
                ? 'Server cleanup completed. This does not remove saved OPFS files from other browsers or devices.'
                : 'Server cleanup completed. Physical cleanup on retired Agents was not confirmed.'}
            </p>
          )}
          {browser && done && status.browserStorageIdentity && (
            <BrowserLocalCleanup identity={status.browserStorageIdentity} />
          )}
          {status.pendingArchives > 0 && (
            <p className="mb-0">Archives pending: {status.pendingArchives}</p>
          )}
          {status.pendingWorkspaces > 0 && (
            <p className="mb-0">Workspaces pending: {status.pendingWorkspaces}</p>
          )}
          {status.virtualBoxMachines.length > 0 && (
            <ul className="list-unstyled mb-0">
              {status.virtualBoxMachines.map((machine) => (
                <li key={machine.id}>
                  <AgentActivity
                    operation={`Delete ${machine.machineName} from VirtualBox`}
                    agent={machine.agentName}
                    phase={
                      machine.state === 'queued'
                        ? 'waiting'
                        : machine.state === 'running'
                          ? 'working'
                          : machine.state === 'confirmed'
                            ? 'completed'
                            : machine.state === 'failed'
                              ? 'failed'
                              : 'interrupted'
                    }
                    detail={machine.message ?? undefined}
                  />
                  {!done &&
                    machine.revoked &&
                    ['queued', 'failed', 'unconfirmed'].includes(machine.state) && (
                      <button
                        className="btn btn-sm btn-outline-danger ms-2"
                        onClick={() => {
                          setReason('');
                          setRetiring({ id: machine.agentId, name: machine.agentName });
                        }}
                      >
                        Retire Agent
                      </button>
                    )}
                </li>
              ))}
            </ul>
          )}
          {status.lastErrorCode && (
            <p className="mb-0">Server cleanup error: {status.lastErrorCode}</p>
          )}
          {status.agents.length > 0 && (
            <div className="table-responsive">
              <table className="table align-middle">
                <caption className="visually-hidden">Agent cleanup status</caption>
                <thead>
                  <tr>
                    <th scope="col">Agent</th>
                    <th scope="col">Cleanup</th>
                    <th scope="col">Status</th>
                    <th scope="col">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {status.agents.map((agent) => (
                    <tr key={agent.id}>
                      <th scope="row">{agent.name}</th>
                      <td>{agent.mediaOnly ? 'Queued media' : 'Local copy and queued media'}</td>
                      <td>
                        {agentStateText[agent.state]}
                        {agent.errorCode && ` (${agent.errorCode})`}
                        {agent.retirementReason && (
                          <div className="text-body-secondary">{agent.retirementReason}</div>
                        )}
                      </td>
                      <td>
                        {!done &&
                          agent.state === 'failed' &&
                          agent.errorCode &&
                          retryable.has(agent.errorCode) && (
                            <button
                              className="btn btn-sm btn-outline-secondary"
                              disabled={busy}
                              onClick={() => void retry(agent.id)}
                            >
                              Retry cleanup
                            </button>
                          )}
                        {!done &&
                          agent.revoked &&
                          ['queued', 'failed', 'cleaning_leftovers'].includes(agent.state) && (
                            <button
                              className="btn btn-sm btn-outline-danger"
                              onClick={() => {
                                setReason('');
                                setRetiring(agent);
                              }}
                            >
                              Retire Agent
                            </button>
                          )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {!done && (
            <div>
              <button
                className="btn btn-outline-secondary"
                disabled={busy}
                onClick={() => void retry()}
              >
                Retry server cleanup
              </button>
            </div>
          )}
        </>
      )}
      {retiring && (
        <ConfirmDialog
          title={`Retire ${retiring.name}?`}
          action="Retire Agent"
          danger
          onClose={() => setRetiring(null)}
          onConfirm={async () => {
            setStatus(await retireVmDeletionAgent(deletionId, retiring.id, reason));
            setRetiring(null);
          }}
        >
          <p>This does not delete files on that Agent. Its disk cleanup will remain unconfirmed.</p>
          <label className="form-label" htmlFor="vm-retire-reason">
            Retirement reason
          </label>
          <input
            id="vm-retire-reason"
            className="form-control"
            maxLength={255}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          />
        </ConfirmDialog>
      )}
    </section>
  );
}

function BrowserLocalCleanup({
  identity,
}: {
  identity: NonNullable<VmDeletionStatus['browserStorageIdentity']>;
}) {
  const { state } = useAuth();
  const [cleaned, setCleaned] = useState(false);
  const [confirm, setConfirm] = useState(false);
  if (state.status !== 'authenticated') return null;
  if (cleaned)
    return (
      <p role="status">Saved disk and NVRAM data for this VM was removed from this browser.</p>
    );
  return (
    <div>
      <button className="btn btn-outline-danger" onClick={() => setConfirm(true)}>
        Delete saved data in this browser
      </button>
      {confirm && (
        <ConfirmDestructive
          title="Delete saved data in this browser?"
          action="Delete local saved data"
          explanation="This removes this VM’s saved disk and NVRAM from this browser profile only. Personal floppies and other VMs are not removed."
          onClose={() => setConfirm(false)}
          onConfirm={async () => {
            await new LocalMediaRepository(identity.deploymentId, state.session.user.id).deleteVm(
              identity.vmId,
            );
            setCleaned(true);
            setConfirm(false);
          }}
        />
      )}
    </div>
  );
}
