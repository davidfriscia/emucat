import type {
  AgentSummary,
  PackageCatalogItem,
  PackageOperation,
  PackageOperationCreate,
  PackageRunAction,
  RepositorySummary,
} from '@emucat/contracts';
import { AlertTriangle, Check, Clock, RefreshCw, X } from 'lucide-react';
import { useCallback, useRef, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router';
import {
  cancelEmulatorPackageOperation,
  createEmulatorPackageOperation,
  fetchAgents,
  fetchEmulatorPackage,
  fetchEmulatorPackageAgents,
  fetchEmulatorPackageOperations,
  fetchEmulatorPackages,
  fetchRepositories,
  fetchPackageReferences,
  fetchLocalPackageStatus,
  runEmulatorPackageOperation,
} from '../../api';
import { formatBytes, formatTime } from '../../components/Agents';
import {
  OPERATIONS_ACTIVE_POLL_MS,
  OPERATIONS_IDLE_POLL_MS,
} from '../../components/operations/VmOperationsProvider';
import { IconButton } from '../../components/ui/IconButton';
import { StatusChip } from '../../components/ui/StatusChip';
import { useAsync } from '../../useAsync';
import { usePolledData } from '../../usePolledData';

const base = '/admin/emulator-library';
const target = (id: string) => `${base}/${id}`;
const errors: Record<NonNullable<PackageOperation['lastError']>, string> = {
  repository_conflict:
    'The repository contains an unexpected object. Do not overwrite or delete it.',
  sftp_unavailable:
    'The repository could not be reached. Check the selected repository and the Agent or relay connection.',
  verification_failed:
    'The repository bytes did not match the recorded archive. Reconcile against the exact backup.',
};
const phaseLabels = {
  inspecting: 'Inspecting source',
  review: 'Ready to review',
  queued: 'Waiting for Agent',
  building: 'Building archive',
  validating: 'Validating archive',
  connecting: 'Connecting to repository',
  uploading: 'Uploading',
  verifying: 'Verifying remote archive',
  registering: 'Registering package',
  failed: 'Needs attention',
};
const workflowErrors = {
  source_unavailable:
    'The Agent could not inspect the selected directory. Check the path, permissions and 86Box installation.',
  source_changed:
    'The selected directory no longer matches the confirmed package. Inspect it again before continuing.',
  local_archive_failed:
    'The Agent could not build or validate the local archive. Check available disk space and inspect the source again.',
  repository_failed:
    'The package operation could not finish. Check the repository and retry this operation.',
  commit_unconfirmed:
    'The server did not confirm the last step. Retry this operation to reconcile it.',
  local_archive_required:
    'No matching archive is available. Inspect the original 86Box source to rebuild the previously confirmed package.',
};
const repositoryDiagnostics: Partial<Record<string, string>> = {
  host_key_unknown: 'Verify the repository host key against the administrator’s trusted record.',
  host_key_changed: 'The repository host key changed. Stop and verify it before retrying.',
  ssh_authentication_failed: 'Check the SSH credentials for the selected transport.',
  repository_permission_denied: 'Check the Agent association and repository write permissions.',
  insufficient_remote_space: 'Free repository space before retrying.',
  repository_unreachable: 'Check direct reachability or the configured server relay connection.',
};
const transportLabel = (transport: 'sftp' | 'relay') =>
  transport === 'sftp' ? 'Direct SFTP' : 'HTTPS relay';

function RequestError({ error }: { error: unknown }) {
  return error ? (
    <p role="alert">{error instanceof Error ? error.message : 'The request failed.'}</p>
  ) : null;
}

function PackageStatus({ item }: { item: PackageCatalogItem }) {
  if (item.state === 'deleted') return <StatusChip icon={X} label="Deleted" />;
  if (item.state === 'deleting')
    return <StatusChip icon={Clock} label="Deletion pending" tone="warning" />;
  return item.verification === 'verified' ? (
    <StatusChip icon={Check} label="Integrity verified" tone="success" />
  ) : (
    <StatusChip icon={AlertTriangle} label="Verification failed" tone="danger" />
  );
}

function Operations({
  operations,
  agents,
  repositories,
  capable,
  onRun,
  onCancel,
  disabled,
}: {
  operations: PackageOperation[];
  agents: AgentSummary[];
  repositories: RepositorySummary[];
  capable: string[];
  onRun: (id: string, action: PackageRunAction) => void;
  onCancel: (id: string) => void;
  disabled: boolean;
}) {
  const history = operations.filter(
    (operation) => operation.state === 'succeeded' || operation.state === 'cancelled',
  );
  return (
    <section aria-labelledby="package-operations">
      <h2 id="package-operations">Package operations</h2>
      {!operations.length && <p>No package operations.</p>}
      {operations
        .filter((operation) => operation.state !== 'succeeded' && operation.state !== 'cancelled')
        .map((operation) => {
          const active = operation.state === 'pending' || operation.state === 'prepared';
          const workflow = operation.workflow;
          const online = capable.includes(operation.agentId);
          const review = workflow?.phase === 'review' ? workflow.review : null;
          const progress = workflow?.progress;
          const repository = repositories.find((item) => item.id === operation.repositoryId)?.name;
          const needsSource =
            operation.kind === 'import' &&
            (!workflow || workflow.phase === 'failed' || workflow.phase === 'review');
          return (
            <article className="card mb-3" key={operation.id}>
              <div className="card-body">
                <h3>
                  {operation.kind === 'import'
                    ? `Register ${operation.variant ?? 'package'}`
                    : operation.kind === 'verify'
                      ? 'Verify package'
                      : 'Delete package'}
                </h3>
                <p>
                  {agents.find((agent) => agent.id === operation.agentId)?.name ??
                    operation.agentId}{' '}
                  · {repository ?? 'Repository unavailable'} · {formatTime(operation.createdAt)}
                </p>
                <AgentActivity
                  operation="Package operation"
                  agent={agents.find((agent) => agent.id === operation.agentId)?.name}
                  phase={
                    operation.lastError || workflow?.error
                      ? 'failed'
                      : workflow?.phase === 'review'
                        ? 'completed'
                        : !online
                          ? 'interrupted'
                          : progress?.phase === 'connecting'
                            ? 'preparing'
                            : operation.state === 'prepared'
                              ? 'working'
                              : 'waiting'
                  }
                  detail={
                    progress
                      ? phaseLabels[progress.phase]
                      : workflow?.phase
                        ? phaseLabels[workflow.phase]
                        : undefined
                  }
                  transport={progress?.transport ?? undefined}
                />
                {workflow?.error && <p role="alert">{workflowErrors[workflow.error]}</p>}
                {operation.lastError && <p role="alert">{errors[operation.lastError]}</p>}
                {operation.diagnostic && repositoryDiagnostics[operation.diagnostic] && (
                  <p>{repositoryDiagnostics[operation.diagnostic]}</p>
                )}
                {progress?.transport && active && <p>{transportLabel(progress.transport)}</p>}
                {progress?.fallback && active && (
                  <p>Direct SFTP unavailable. Continuing through HTTPS relay.</p>
                )}
                {progress?.bytes !== undefined && progress.total && active ? (
                  <p>
                    <progress
                      aria-label={phaseLabels[progress.phase]}
                      value={progress.bytes}
                      max={progress.total}
                    />{' '}
                    {formatBytes(progress.bytes)} / {formatBytes(progress.total)} (
                    {Math.floor((100 * progress.bytes) / progress.total)}%)
                  </p>
                ) : null}
                {review && (
                  <div>
                    <h4>Review 86Box {review.emulatorVersion}</h4>
                    <dl>
                      <dt>Platform</dt>
                      <dd>Windows x64</dd>
                      <dt>Source directory</dt>
                      <dd style={{ overflowWrap: 'anywhere' }}>{review.sourcePath}</dd>
                      <dt>Included files</dt>
                      <dd>{review.fileCount}</dd>
                      <dt>Excluded entries</dt>
                      <dd>{review.excludedCount}</dd>
                      <dt>Expanded size</dt>
                      <dd>{formatBytes(review.expandedSizeBytes)}</dd>
                      <dt>Executable / ROM directory</dt>
                      <dd>
                        <code>86Box.exe</code> / <code>roms</code>
                      </dd>
                      <dt>Included DLLs</dt>
                      <dd>
                        {review.dllCount === 0 ? 'None' : review.dlls.join(', ')}
                        {review.dllCount > review.dlls.length &&
                          ` and ${review.dllCount - review.dlls.length} more`}
                      </dd>
                      <dt>Package ID</dt>
                      <dd>
                        <code style={{ overflowWrap: 'anywhere' }}>{review.packageId}</code>
                      </dd>
                    </dl>
                    {workflow?.duplicate && (
                      <p>
                        This package is already in the library. Registration will reuse its existing
                        archive.
                      </p>
                    )}
                    <button
                      className="btn btn-primary"
                      type="button"
                      disabled={!online || disabled}
                      onClick={() =>
                        onRun(operation.id, { action: 'confirm', packageId: review.packageId })
                      }
                    >
                      Register package
                    </button>
                  </div>
                )}
                {active && (
                  <>
                    {!online && (
                      <p>
                        The assigned Agent is offline or needs the updated Windows x64 release.
                        Reconnect it to continue.
                      </p>
                    )}
                    {needsSource && (
                      <RecoverySource
                        key={workflow?.runId ?? operation.id}
                        operation={operation}
                        disabled={disabled || !online}
                        onRun={onRun}
                      />
                    )}
                    {(!workflow || workflow.phase === 'failed') &&
                      (operation.kind !== 'import' ||
                        operation.state === 'prepared' ||
                        (workflow?.review && workflow.error !== 'source_changed')) &&
                      workflow?.error !== 'local_archive_required' && (
                        <button
                          className="btn btn-outline-primary me-2"
                          type="button"
                          disabled={!online || disabled}
                          onClick={() => onRun(operation.id, { action: 'retry' })}
                        >
                          {operation.state === 'prepared' ? 'Retry or reconcile' : 'Retry'}
                        </button>
                      )}
                    {operation.state === 'pending' && (
                      <button
                        className="btn btn-outline-secondary"
                        type="button"
                        disabled={disabled}
                        onClick={() => onCancel(operation.id)}
                      >
                        Cancel operation
                      </button>
                    )}
                  </>
                )}
                <details className="mt-2">
                  <summary>Diagnostics</summary>
                  <p>
                    Operation: <code>{operation.id}</code>
                  </p>
                  {operation.package && (
                    <p>
                      Package:{' '}
                      <code style={{ overflowWrap: 'anywhere' }}>
                        {operation.package.packageId}
                      </code>
                    </p>
                  )}
                  {operation.package && (
                    <p>
                      ZIP SHA-256:{' '}
                      <code style={{ overflowWrap: 'anywhere' }}>
                        {operation.package.archiveSha256}
                      </code>
                    </p>
                  )}
                  {(operation.lastError || workflow?.error) && (
                    <p>
                      Code:{' '}
                      <code>{operation.diagnostic ?? operation.lastError ?? workflow?.error}</code>
                    </p>
                  )}
                </details>
              </div>
            </article>
          );
        })}
      {history.length > 0 ? (
        <details className="mt-3">
          <summary>Operation history ({history.length})</summary>
          <div className="table-responsive">
            <table className="table table-sm align-middle">
              <thead>
                <tr>
                  <th scope="col">Operation</th>
                  <th scope="col">Package</th>
                  <th scope="col">Agent</th>
                  <th scope="col">Started</th>
                  <th scope="col">Result</th>
                </tr>
              </thead>
              <tbody>
                {history.map((op) => (
                  <tr key={op.id}>
                    <td>{op.kind}</td>
                    <td>
                      {op.package ? (
                        <Link to={target(op.package.packageId)} title={op.package.packageId}>
                          {op.package.emulatorVersion}
                        </Link>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td>{agents.find((agent) => agent.id === op.agentId)?.name ?? op.agentId}</td>
                    <td>{formatTime(op.createdAt)}</td>
                    <td>
                      <details>
                        <summary>{op.state === 'succeeded' ? 'Completed' : 'Cancelled'}</summary>
                        <p className="mb-0">
                          Operation: <code>{op.id}</code>
                        </p>
                        {op.package ? (
                          <p className="mb-0">
                            ZIP SHA-256:{' '}
                            <code className="text-break">{op.package.archiveSha256}</code>
                          </p>
                        ) : null}
                        {op.transport && <p className="mb-0">{transportLabel(op.transport)}</p>}
                        {op.lastError ? <p>{errors[op.lastError]}</p> : null}
                      </details>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      ) : null}
    </section>
  );
}

function RecoverySource({
  operation,
  onRun,
  disabled,
}: {
  operation: PackageOperation;
  onRun: (id: string, action: PackageRunAction) => void;
  disabled: boolean;
}) {
  const [path, setPath] = useState(
    operation.workflow?.source === '@configured' ? '' : (operation.workflow?.source ?? ''),
  );
  const id = `package-source-${operation.id}`;
  return (
    <form
      className="my-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (!disabled)
          onRun(operation.id, { action: 'inspect', source: path.trim() || '@configured' });
      }}
    >
      <label className="form-label" htmlFor={id}>
        Local source directory
      </label>
      <input
        className="form-control mb-2"
        id={id}
        value={path}
        maxLength={512}
        onChange={(event) => setPath(event.target.value)}
      />
      <p>Leave blank to use the Agent’s configured 86Box directory.</p>
      <button className="btn btn-outline-secondary" type="submit" disabled={disabled}>
        Inspect source again
      </button>
    </form>
  );
}

function PackageList() {
  const [after, setAfter] = useState<string>();
  const load = useCallback((signal: AbortSignal) => fetchEmulatorPackages(after, signal), [after]);
  const { data, error, loading, refresh } = usePolledData(load, OPERATIONS_ACTIVE_POLL_MS);
  return (
    <section aria-labelledby="package-list">
      <h2 id="package-list">Packages</h2>
      <RequestError error={error} />
      {loading && <p>Loading packages…</p>}
      {data?.packages.length === 0 && <p>No emulator packages have been registered.</p>}
      {data?.packages.length ? (
        <div className="table-responsive">
          <table className="table table-sm align-middle">
            <thead>
              <tr>
                <th scope="col">Emulator</th>
                <th scope="col">Version</th>
                <th scope="col">Variant</th>
                <th scope="col">Architecture</th>
                <th scope="col">Repository</th>
                <th scope="col">Archive size</th>
                <th scope="col">Integrity</th>
                <th scope="col">Actions</th>
              </tr>
            </thead>
            <tbody>
              {data.packages.map((item) => (
                <tr key={item.packageId}>
                  <td>86Box</td>
                  <td>
                    <Link to={target(item.packageId)} title={item.packageId}>
                      {item.emulatorVersion}
                    </Link>
                  </td>
                  <td>{item.variant}</td>
                  <td>Windows {item.architecture}</td>
                  <td>{item.repositoryName}</td>
                  <td>{formatBytes(item.archiveSizeBytes)}</td>
                  <td>
                    <PackageStatus item={item} />
                  </td>
                  <td>
                    <Link
                      to={target(item.packageId)}
                      aria-label={`Manage 86Box ${item.emulatorVersion} ${item.variant}`}
                    >
                      Manage
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      <div className="d-flex gap-2">
        <IconButton icon={RefreshCw} label="Refresh packages" onClick={refresh} />
        {after && (
          <button
            className="btn btn-outline-secondary"
            type="button"
            onClick={() => setAfter(undefined)}
          >
            First page
          </button>
        )}
        {data?.next && (
          <button
            className="btn btn-outline-secondary"
            type="button"
            onClick={() => setAfter(data.next ?? undefined)}
          >
            Next page
          </button>
        )}
      </div>
    </section>
  );
}

function PackageActions({
  item,
  agents,
  repositories,
  create,
  busy,
  capable,
  referenced = false,
}: {
  item?: PackageCatalogItem;
  agents: AgentSummary[];
  repositories: RepositorySummary[];
  create: (operation: OperationInput) => void;
  busy: boolean;
  capable: string[];
  referenced?: boolean;
}) {
  const [repositoryId, selectRepository] = useState(item?.repositoryId ?? '');
  const [agentId, selectAgent] = useState('');
  const [variant, setVariant] = useState('');
  const [source, setSource] = useState('');
  const [configured, setConfigured] = useState(true);
  const [deleteConfirmed, confirmDelete] = useState(false);
  const repository = repositories.find((value) => value.id === repositoryId && value.enabled);
  const eligible = agents.filter(
    (agent) =>
      agent.platform === 'windows' &&
      agent.architecture === 'x86_64' &&
      agent.pairingStatus === 'paired' &&
      repository?.agents.some((member) => member.agentId === agent.id && !member.revoked),
  );
  const selected = eligible.some((agent) => agent.id === agentId);
  const available = selected && capable.includes(agentId);
  function submit(event: FormEvent) {
    event.preventDefault();
    if (!available || !repository || busy) return;
    if (item) create({ kind: 'verify', agentId, packageId: item.packageId, frontend: true });
    else if (configured || source.trim())
      create({
        kind: 'import',
        agentId,
        repositoryId,
        variant: variant.trim() || 'Default',
        source: configured ? '@configured' : source.trim(),
      });
  }
  return (
    <form className="mb-3" onSubmit={submit}>
      {!item && (
        <>
          <p>
            Emulator: <strong>86Box for Windows x64</strong>
          </p>
          <label className="form-label" htmlFor="package-repository">
            Target repository
          </label>
          <select
            className="form-select mb-2"
            id="package-repository"
            value={repositoryId}
            required
            onChange={(event) => {
              selectRepository(event.target.value);
              selectAgent('');
            }}
          >
            <option value="">Select a repository</option>
            {repositories
              .filter((value) => value.enabled)
              .map((value) => (
                <option value={value.id} key={value.id}>
                  {value.name}
                </option>
              ))}
          </select>
          <label className="form-label" htmlFor="package-variant">
            Variant (optional)
          </label>
          <input
            className="form-control mb-2"
            id="package-variant"
            value={variant}
            maxLength={80}
            onChange={(event) => setVariant(event.target.value)}
          />
          <label>
            <input
              type="checkbox"
              checked={configured}
              onChange={(event) => setConfigured(event.target.checked)}
            />{' '}
            Use the Agent’s configured 86Box directory
          </label>
          {!configured && (
            <div className="my-2">
              <label className="form-label" htmlFor="package-source">
                Local source directory
              </label>
              <input
                id="package-source"
                className="form-control"
                value={source}
                maxLength={512}
                required
                onChange={(event) => setSource(event.target.value)}
              />
            </div>
          )}
        </>
      )}
      <label className="form-label" htmlFor="package-agent">
        Windows x64 Agent
      </label>
      <select
        className="form-select mb-2"
        id="package-agent"
        required
        value={selected ? agentId : ''}
        onChange={(event) => selectAgent(event.target.value)}
      >
        <option value="">Select an Agent</option>
        {eligible.map((agent) => (
          <option value={agent.id} key={agent.id}>
            {agent.name}
            {!capable.includes(agent.id)
              ? agent.online
                ? ' (update required)'
                : ' (offline)'
              : ''}
          </option>
        ))}
      </select>
      {!eligible.length && (
        <p>Choose an enabled repository with an associated Windows x64 Agent.</p>
      )}
      {item && available && (
        <LocalAvailability
          key={`${item.packageId}/${agentId}`}
          id={item.packageId}
          agentId={agentId}
        />
      )}
      <button
        className="btn btn-primary"
        type="submit"
        disabled={!available || busy || (!item && !configured && !source.trim())}
      >
        {item ? 'Verify integrity' : 'Inspect source'}
      </button>
      {item && !referenced && (
        <div className="mt-3">
          <label>
            <input
              type="checkbox"
              checked={deleteConfirmed}
              onChange={(event) => confirmDelete(event.target.checked)}
            />{' '}
            Confirm removal of this exact remote package
          </label>{' '}
          <button
            className="btn btn-outline-danger"
            type="button"
            disabled={!available || busy || !deleteConfirmed}
            onClick={() =>
              create({ kind: 'delete', agentId, packageId: item.packageId, frontend: true })
            }
          >
            Delete package
          </button>
        </div>
      )}
    </form>
  );
}

function LocalAvailability({ id, agentId }: { id: string; agentId: string }) {
  const { state, reload } = useAsync(
    useCallback((signal) => fetchLocalPackageStatus(id, agentId, signal), [id, agentId]),
  );
  const labels = {
    verified: 'Local installation verified',
    missing: 'Not installed. The Agent installs it when a bound VM starts.',
    invalid: 'Local installation is invalid. Stop sessions using it and retry Start.',
    preparing: 'The Agent is preparing an emulator package. Check again shortly.',
    unknown: 'Local availability is unknown (requires an online managed Agent).',
  };
  return (
    <div className="mb-3">
      {state.status === 'loading' && <p>Checking local installation…</p>}
      {state.status === 'success' && <p>{labels[state.data.status]}</p>}
      {state.status === 'error' && <RequestError error={state.error} />}
      <button className="btn btn-link" type="button" onClick={reload}>
        Check local installation again
      </button>
    </div>
  );
}

type OperationInput = PackageOperationCreate extends infer T
  ? T extends { requestId: string }
    ? Omit<T, 'requestId'>
    : never
  : never;

function Detail({
  id,
  agents,
  repositories,
  create,
  busy,
  capable,
}: {
  id: string;
  agents: AgentSummary[];
  repositories: RepositorySummary[];
  create: (operation: OperationInput) => void;
  busy: boolean;
  capable: string[];
}) {
  const load = useCallback((signal: AbortSignal) => fetchEmulatorPackage(id, signal), [id]);
  const { data, error, loading } = usePolledData(load, OPERATIONS_ACTIVE_POLL_MS);
  const references = usePolledData(
    useCallback((signal) => fetchPackageReferences(id, signal), [id]),
    OPERATIONS_IDLE_POLL_MS,
  );
  if (!data)
    return (
      <>
        {loading && <p>Loading package…</p>}
        <RequestError error={error} />
      </>
    );
  return (
    <section>
      <p>
        <Link to={base}>All packages</Link>
      </p>
      <h2>
        86Box {data.emulatorVersion} — {data.variant}
      </h2>
      <RequestError error={error} />
      <PackageStatus item={data} />
      <h3 className="h6 mt-3">Referencing VMs</h3>
      <RequestError error={references.error} />
      {references.data?.vms.map((name) => (
        <p key={name}>
          <Link to={`/admin/vms/86box/${encodeURIComponent(name)}`}>{name}</Link>
        </p>
      ))}
      {references.data?.truncated && <p>Showing the first 50 referencing VMs.</p>}
      {Boolean(references.data?.vms.length) && (
        <p>Deletion is blocked while any VM uses this package.</p>
      )}
      <dl>
        <dt>Package ID</dt>
        <dd>
          <code style={{ overflowWrap: 'anywhere' }}>{data.packageId}</code>
        </dd>
        <dt>ZIP SHA-256</dt>
        <dd>
          <code style={{ overflowWrap: 'anywhere' }}>{data.archiveSha256}</code>
        </dd>
        <dt>Architecture and format</dt>
        <dd>
          Windows {data.architecture} · ZIP v{data.formatVersion}
        </dd>
        <dt>Sizes</dt>
        <dd>
          {formatBytes(data.archiveSizeBytes)} ZIP · {formatBytes(data.expandedSizeBytes)} extracted
          · {data.fileCount} files
        </dd>
        <dt>Repository</dt>
        <dd>{data.repositoryName}</dd>
        <dt>Last successful verification</dt>
        <dd>{formatTime(data.verifiedAt)}</dd>
      </dl>
      {data.state === 'ready' && !error && (
        <PackageActions
          item={data}
          agents={agents}
          repositories={repositories}
          create={create}
          busy={busy}
          capable={capable}
          referenced={Boolean(references.data?.vms.length)}
        />
      )}
    </section>
  );
}

export function EmulatorLibraryPage() {
  const { packageId } = useParams();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [registering, setRegistering] = useState(false);
  const request = useRef<{ key: string; id: string } | null>(null);
  const [pollMs, setPollMs] = useState(OPERATIONS_IDLE_POLL_MS);
  const loadOperations = useCallback(async (signal: AbortSignal) => {
    const data = await fetchEmulatorPackageOperations(signal);
    if (!signal.aborted)
      setPollMs(
        data.operations.some((op) => op.state === 'pending' || op.state === 'prepared')
          ? OPERATIONS_ACTIVE_POLL_MS
          : OPERATIONS_IDLE_POLL_MS,
      );
    return data;
  }, []);
  const operations = usePolledData(loadOperations, pollMs);
  const capability = usePolledData(fetchEmulatorPackageAgents, OPERATIONS_IDLE_POLL_MS);
  const capable = capability.error ? [] : (capability.data?.agentIds ?? []);
  const { state: sources } = useAsync(
    useCallback(async (signal: AbortSignal) => {
      const [agents, repositories] = await Promise.all([
        fetchAgents(signal),
        fetchRepositories(signal),
      ]);
      return { agents: agents.agents, repositories: repositories.repositories };
    }, []),
  );
  const agents = sources.status === 'success' ? sources.data.agents : [];
  const repositories = sources.status === 'success' ? sources.data.repositories : [];

  async function mutate(action: () => Promise<PackageOperation>) {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
      operations.refresh();
    }
  }
  function create(input: OperationInput) {
    const key = JSON.stringify(input);
    if (request.current?.key !== key) request.current = { key, id: crypto.randomUUID() };
    const requestId = request.current.id;
    void mutate(async () => {
      const result = await createEmulatorPackageOperation({ ...input, requestId });
      request.current = null;
      return result;
    });
  }

  return (
    <div>
      <h1>Emulator Library</h1>
      <p>
        Private 86Box packages. Integrity verification does not qualify a package for running a VM.
      </p>
      <RequestError
        error={
          error ??
          (sources.status === 'error' ? sources.error : null) ??
          operations.error ??
          capability.error
        }
      />
      {busy && <AgentActivity operation="Package operation" phase="dispatching" />}
      {packageId ? (
        <Detail
          key={packageId}
          id={packageId}
          agents={agents}
          repositories={repositories}
          create={create}
          busy={busy}
          capable={capable}
        />
      ) : (
        <>
          <button
            type="button"
            className="btn btn-primary mb-3"
            aria-expanded={registering}
            onClick={() => setRegistering(!registering)}
          >
            {registering ? 'Close registration form' : 'Register Package'}
          </button>
          {registering ? (
            <section>
              <h2>Register from a directory</h2>
              <p>
                The selected Agent inspects its local directory. Your browser does not upload those
                files.
              </p>
              <PackageActions
                agents={agents}
                repositories={repositories}
                create={create}
                busy={busy}
                capable={capable}
              />
            </section>
          ) : null}
          <PackageList />
        </>
      )}
      <Operations
        operations={operations.data?.operations ?? []}
        agents={agents}
        repositories={repositories}
        capable={capable}
        disabled={busy}
        onRun={(id, action) => void mutate(() => runEmulatorPackageOperation(id, action))}
        onCancel={(id) => void mutate(() => cancelEmulatorPackageOperation(id))}
      />
    </div>
  );
}
import { AgentActivity } from '../../components/operations/AgentActivity';
