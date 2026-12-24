import type {
  AgentSummary,
  PackageCatalogItem,
  PackageOperation,
  PackageOperationCreate,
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
  fetchEmulatorPackageOperations,
  fetchEmulatorPackages,
  fetchRepositories,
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
    'Direct SFTP is unavailable. Check the Agent configuration, permissions and connection.',
  verification_failed:
    'The repository bytes did not match the recorded archive. Reconcile against the exact backup.',
};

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
  onCancel,
  disabled,
}: {
  operations: PackageOperation[];
  agents: AgentSummary[];
  onCancel: (id: string) => void;
  disabled: boolean;
}) {
  return (
    <section aria-labelledby="package-operations">
      <h2 id="package-operations">Package operations</h2>
      {!operations.length && <p>No package operations.</p>}
      {operations.map((operation) => {
        const active = operation.state === 'pending' || operation.state === 'prepared';
        const initial = operation.kind === 'import' && operation.state === 'pending';
        const command = initial
          ? `emucat-agent emulator-package register --operation ${operation.id} --directory "<86Box directory>" --confirm-package "<manifest ID>"`
          : `emucat-agent emulator-package operate --operation ${operation.id}`;
        const state = {
          pending: 'Awaiting Agent',
          prepared: 'Claimed by Agent',
          succeeded: 'Completed',
          cancelled: 'Cancelled',
        }[operation.state];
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
                {agents.find((agent) => agent.id === operation.agentId)?.name ?? operation.agentId}{' '}
                · {formatTime(operation.createdAt)}
              </p>
              <StatusChip
                icon={
                  operation.lastError
                    ? AlertTriangle
                    : active
                      ? Clock
                      : operation.state === 'succeeded'
                        ? Check
                        : X
                }
                label={operation.lastError ? 'Needs attention' : state}
                tone={
                  operation.lastError
                    ? 'danger'
                    : operation.state === 'succeeded'
                      ? 'success'
                      : 'neutral'
                }
              />
              {operation.lastError && <p role="alert">{errors[operation.lastError]}</p>}
              {operation.package && (
                <p>
                  <code style={{ overflowWrap: 'anywhere' }}>{operation.package.packageId}</code>
                </p>
              )}
              {active && (
                <>
                  <p>
                    {initial
                      ? 'Review the directory using inspect-source, then run this on the selected Agent.'
                      : 'Run or retry this same authorized operation on the selected Agent. Do not create another request.'}
                  </p>
                  <p>
                    <code style={{ overflowWrap: 'anywhere' }}>{command}</code>
                  </p>
                  {operation.state === 'pending' && (
                    <button
                      className="btn btn-outline-secondary"
                      type="button"
                      disabled={disabled}
                      onClick={() => onCancel(operation.id)}
                    >
                      Cancel authorization
                    </button>
                  )}
                </>
              )}
            </div>
          </article>
        );
      })}
    </section>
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
      {data?.packages.map((item) => (
        <article className="card mb-3" key={item.packageId}>
          <div className="card-body">
            <h3>
              <Link to={target(item.packageId)}>
                86Box {item.emulatorVersion} — {item.variant}
              </Link>
            </h3>
            <p>
              Windows {item.architecture} · {formatBytes(item.archiveSizeBytes)} ZIP ·{' '}
              {item.repositoryName}
            </p>
            <PackageStatus item={item} />
          </div>
        </article>
      ))}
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
}: {
  item?: PackageCatalogItem;
  agents: AgentSummary[];
  repositories: RepositorySummary[];
  create: (operation: OperationInput) => void;
  busy: boolean;
}) {
  const [repositoryId, selectRepository] = useState(item?.repositoryId ?? '');
  const [agentId, selectAgent] = useState('');
  const [variant, setVariant] = useState('');
  const [deleteConfirmed, confirmDelete] = useState(false);
  const repository = repositories.find((value) => value.id === repositoryId && value.enabled);
  const eligible = agents.filter(
    (agent) =>
      agent.platform === 'windows' &&
      agent.architecture === 'x86_64' &&
      agent.pairingStatus === 'paired' &&
      repository?.agents.some(
        (member) => member.agentId === agent.id && !member.revoked && member.transport !== 'relay',
      ),
  );
  const selected = eligible.some((agent) => agent.id === agentId);
  function submit(event: FormEvent) {
    event.preventDefault();
    if (!selected || !repository || busy) return;
    if (item) create({ kind: 'verify', agentId, packageId: item.packageId });
    else if (variant.trim())
      create({ kind: 'import', agentId, repositoryId, variant: variant.trim() });
  }
  return (
    <form className="mb-3" onSubmit={submit}>
      {!item && (
        <>
          <label className="form-label" htmlFor="package-repository">
            SFTP repository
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
            Variant
          </label>
          <input
            className="form-control mb-2"
            id="package-variant"
            value={variant}
            maxLength={80}
            required
            onChange={(event) => setVariant(event.target.value)}
          />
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
          </option>
        ))}
      </select>
      {!eligible.length && (
        <p>
          Choose an enabled repository with an associated Windows x64 Agent that can use direct
          SFTP.
        </p>
      )}
      <button
        className="btn btn-primary"
        type="submit"
        disabled={!selected || busy || (!item && !variant.trim())}
      >
        {item ? 'Authorize verification' : 'Authorize registration'}
      </button>
      {item && (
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
            disabled={!selected || busy || !deleteConfirmed}
            onClick={() => create({ kind: 'delete', agentId, packageId: item.packageId })}
          >
            Authorize deletion
          </button>
        </div>
      )}
    </form>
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
}: {
  id: string;
  agents: AgentSummary[];
  repositories: RepositorySummary[];
  create: (operation: OperationInput) => void;
  busy: boolean;
}) {
  const load = useCallback((signal: AbortSignal) => fetchEmulatorPackage(id, signal), [id]);
  const { data, error, loading } = usePolledData(load, OPERATIONS_ACTIVE_POLL_MS);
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
        />
      )}
    </section>
  );
}

export function EmulatorLibraryPage() {
  const { packageId } = useParams();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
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
        error={error ?? (sources.status === 'error' ? sources.error : null) ?? operations.error}
      />
      {packageId ? (
        <Detail
          key={packageId}
          id={packageId}
          agents={agents}
          repositories={repositories}
          create={create}
          busy={busy}
        />
      ) : (
        <>
          <section>
            <h2>Register from a directory</h2>
            <p>
              Use an updated, paired Agent. Dry run with{' '}
              <code>
                emucat-agent emulator-package inspect-source --directory &quot;&lt;86Box
                directory&gt;&quot;
              </code>{' '}
              before confirming the manifest ID.
            </p>
            <PackageActions
              agents={agents}
              repositories={repositories}
              create={create}
              busy={busy}
            />
          </section>
          <PackageList />
        </>
      )}
      <Operations
        operations={operations.data?.operations ?? []}
        agents={agents}
        disabled={busy}
        onCancel={(id) => void mutate(() => cancelEmulatorPackageOperation(id))}
      />
    </div>
  );
}
