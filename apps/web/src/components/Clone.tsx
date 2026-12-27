import {
  adminVmRoute,
  CLONE_REFUSAL_TEXT,
  cloneSourceVersionLabel,
  isRegistrationTerminal,
  registrationRecovery,
  validateVmName,
  vmNameKey,
  type RegistrationOperation,
  type RemoteSession,
  type VersionNode,
  type VmCloneProvenance,
  type VmIdentity,
} from '@emucat/contracts';
import { useCallback, useId, useRef, useState, type FormEvent } from 'react';
import { CopyPlus, FlaskConical, GitCompareArrows } from 'lucide-react';
import { Link, useNavigate } from 'react-router';
import {
  cloneDryRunWorkspace,
  cloneVm,
  fetchCloneOptions,
  fetchExecutionOptions,
  fetchRegistration,
  startDryRun,
} from '../api';
import { useAsync } from '../useAsync';
import { AgentActivity } from './operations/AgentActivity';
import { ICON_SIZE } from './ui/IconButton';
import { usePolledData } from '../usePolledData';
import { formatBytes, formatTime } from './Agents';
import { Box86PackagePicker } from './Box86Package';
import { useModalDialog } from './Gallery';
import { versionLabel } from './Snapshots';
import { FormError, LoadingState } from './States';
import { NAME_ERROR_TEXT } from './VirtualBox';

/**
 * Cloning a version into a new, independent VM (decision 0052). The dialog names the source, the version and the
 * new name, and says what a clone is. Progress is the clone's registration operation, polled until it ends.
 *
 * The EmuCat server makes the clone itself, over its own repository connection (decision 0055), so there is no agent
 * to choose and none needs to be online.
 */

const ACTIVE_POLL_MS = 1_500;

export function DryRunCloneCompletion({
  workspace,
  onChange,
}: {
  workspace: RemoteSession;
  onChange: () => void;
}) {
  const [selection, setSelection] = useState<'original' | 'tested' | null>(null);
  const [name, setName] = useState(workspace.dryRun?.cloneName ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [requestId, setRequestId] = useState<string>();
  const id = useId();
  if (!selection) {
    return (
      <>
        <button
          type="button"
          className="btn btn-sm btn-primary"
          onClick={() => setSelection('original')}
        >
          <GitCompareArrows size={ICON_SIZE} className="me-1" aria-hidden="true" />
          Clone Original to Version…
        </button>
        {workspace.session && (
          <button
            type="button"
            className="btn btn-sm btn-primary"
            onClick={() => setSelection('tested')}
          >
            <GitCompareArrows size={ICON_SIZE} className="me-1" aria-hidden="true" />
            Clone Tested VM to Version…
          </button>
        )}
      </>
    );
  }
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!validateVmName(name.trim()).ok || busy) return;
    const request = requestId ?? crypto.randomUUID();
    setRequestId(request);
    setError(null);
    setBusy(true);
    try {
      await cloneDryRunWorkspace(
        workspace.id,
        { vmName: name.trim(), requestId: request },
        selection === 'tested',
      );
      setRequestId(undefined);
      setSelection(null);
      onChange();
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="mb-2" onSubmit={(event) => void submit(event)}>
      <label htmlFor={id} className="form-label">
        New VM name
      </label>
      <input
        id={id}
        className="form-control"
        maxLength={64}
        value={name}
        required
        onChange={(event) => {
          setName(event.target.value);
          setRequestId(undefined);
        }}
      />
      <p className="form-text">
        {selection === 'tested'
          ? 'Publishes the stopped test copy, including its guest and hardware changes.'
          : 'Uses the exact original archive, without your test changes.'}
      </p>
      <FormError error={error} />
      <button type="submit" className="btn btn-sm btn-primary me-2" disabled={busy}>
        <GitCompareArrows size={ICON_SIZE} className="me-1" aria-hidden="true" />
        Create clone
      </button>
      <button
        type="button"
        className="btn btn-sm btn-outline-secondary"
        onClick={() => {
          setSelection(null);
          setRequestId(undefined);
        }}
      >
        Cancel
      </button>
    </form>
  );
}

export function DryRunDialog({
  vm,
  node,
  sourcePackageId,
  onClose,
}: {
  vm: VmIdentity;
  node: VersionNode;
  sourcePackageId: string;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDivElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const navigate = useNavigate();
  const ids = useId();
  useModalDialog(dialog, cancel, onClose);
  const [targetPackageId, selectPackage] = useState('');
  const [agentId, selectAgent] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [request, setRequest] = useState<string>();
  const { emulatorType, vmName } = vm;
  const load = useCallback(
    (signal: AbortSignal) => fetchExecutionOptions({ emulatorType, vmName }, signal),
    [emulatorType, vmName],
  );
  const { state } = useAsync(load);
  const choices =
    state.status === 'success'
      ? state.data.agents.filter((agent) => agent.dryRun && agent.online)
      : [];
  const selected = agentId || choices[0]?.agentId || '';
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || !targetPackageId || !choices.some((choice) => choice.agentId === selected)) return;
    setBusy(true);
    setError(null);
    const requestId = request ?? crypto.randomUUID();
    setRequest(requestId);
    try {
      const workspace = await startDryRun(vm, {
        agentId: selected,
        targetPackageId,
        versionId: node.id,
        requestId,
      });
      onClose();
      void navigate(`${adminVmRoute(vm)}/run#workspace-${workspace.id}`);
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="modal-backdrop-custom">
      <div
        ref={dialog}
        className="card restore-dialog clone-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${ids}-title`}
      >
        <form className="card-body" onSubmit={(event) => void submit(event)}>
          <h2 id={`${ids}-title`} className="h5 card-title">
            Dry Run
          </h2>
          <dl className="small settings-facts">
            <dt>Source VM</dt>
            <dd>{vm.vmName}</dd>
            <dt>Source version</dt>
            <dd>{versionLabel(node)}</dd>
            <dt>Current package</dt>
            <dd>
              <Link to={`/admin/emulator-library/${sourcePackageId}`} title={sourcePackageId}>
                {sourcePackageId.slice(0, 12)}
              </Link>
            </dd>
          </dl>
          <p className="small">
            The Agent runs a separate copy of this archive. Test changes are kept in that copy, not
            saved into the original VM or its Gallery. A usable emulator window does not prove guest
            boot or compatibility. Keep writable attachments inside the test copy.
          </p>
          <>
            <Box86PackagePicker
              id={`${ids}-target`}
              value={targetPackageId}
              onChange={(value) => {
                selectPackage(value);
                setRequest(undefined);
              }}
              excludeBinding={sourcePackageId}
            />
            <label className="form-label mt-2" htmlFor={`${ids}-agent`}>
              Agent
            </label>
            <select
              id={`${ids}-agent`}
              className="form-select"
              value={selected}
              onChange={(event) => {
                selectAgent(event.target.value);
                setRequest(undefined);
              }}
            >
              {!choices.length && <option value="">No supported Agent online</option>}
              {choices.map((agent) => (
                <option key={agent.agentId} value={agent.agentId}>
                  {agent.agentName}
                </option>
              ))}
            </select>
            {state.status === 'loading' ? (
              <LoadingState label="Checking for Dry Run capability" />
            ) : null}
            {state.status === 'error' ? <FormError error={state.error} /> : null}
            {state.status === 'success' && !choices.length ? (
              <p className="small">Connect an updated managed Windows x64 Agent.</p>
            ) : null}
          </>
          <FormError error={error} />
          {busy && (
            <AgentActivity
              operation="Dry Run"
              agent={choices.find((agent) => agent.agentId === selected)?.agentName}
              phase="dispatching"
            />
          )}
          <div className="d-flex gap-2 mt-3">
            <button
              type="submit"
              className="btn btn-primary"
              disabled={busy || !targetPackageId || !selected}
            >
              <FlaskConical size={ICON_SIZE} className="me-1" aria-hidden="true" />
              {busy ? 'Starting…' : 'Start Dry Run'}
            </button>
            <button
              type="button"
              className="btn btn-outline-secondary"
              ref={cancel}
              onClick={onClose}
            >
              Cancel
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

const STATE_TEXT: Record<string, string> = {
  queued: 'Waiting for the server',
  validating: 'Checking the source',
  archiving: 'The server is downloading the source and writing the clone',
  uploading: 'The server is uploading the clone',
  verifying: 'Verifying the clone in the repository',
  committing: 'Registering the new VM',
  cleaning_local: 'Finishing',
  succeeded: 'Cloned',
  failed: 'Failed',
  cancelled: 'Cancelled',
  partial_success: 'Cloned, with a problem',
};

export function CloneVmDialog({
  vm,
  title,
  node,
  sourcePackageId,
  onClose,
  onStarted,
}: {
  vm: VmIdentity;
  /** The source VM's title, as the page shows it. */
  title: string;
  node: VersionNode;
  sourcePackageId?: string | undefined;
  onClose: () => void;
  onStarted: (operation: RegistrationOperation) => void;
}) {
  const dialog = useRef<HTMLDivElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  useModalDialog(dialog, nameInput, onClose);
  const ids = useId();
  const [requestId] = useState(() => crypto.randomUUID());
  const [name, setName] = useState('');
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [targetPackageId, setTargetPackageId] = useState('');
  const action = sourcePackageId ? 'Clone to Emulator Version' : 'Clone VM';

  const { emulatorType, vmName } = vm;
  const load = useCallback(
    (signal: AbortSignal) => fetchCloneOptions({ emulatorType, vmName }, node.id, signal),
    [emulatorType, vmName, node.id],
  );
  const { state } = useAsync(load);
  const options = state.status === 'success' ? state.data : null;

  const trimmed = name.trim();
  const validation = validateVmName(trimmed);
  const sameName = validation.ok && vmNameKey(trimmed) === vmNameKey(vm.vmName);
  const nameProblem = !validation.ok
    ? NAME_ERROR_TEXT[validation.code]
    : sameName
      ? 'A clone needs a name of its own.'
      : null;
  const canSubmit =
    !busy &&
    nameProblem === null &&
    options !== null &&
    options.refusal === null &&
    (!sourcePackageId || Boolean(targetPackageId));

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setTouched(true);
    if (!canSubmit) return;
    setBusy(true);
    setError(null);
    try {
      onStarted(
        await cloneVm(vm, node.id, {
          vmName: trimmed,
          requestId,
          ...(sourcePackageId ? { targetPackageId } : {}),
        }),
      );
    } catch (failure) {
      setError(failure);
      setBusy(false);
    }
  };

  const sourceLabel = node.title ? `${versionLabel(node)} — ${node.title}` : versionLabel(node);
  return (
    <div className="modal-backdrop-custom">
      <div
        ref={dialog}
        className="card restore-dialog clone-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${ids}-title`}
        aria-describedby={`${ids}-explanation`}
      >
        <form className="card-body" onSubmit={(event) => void submit(event)} noValidate>
          <h2 id={`${ids}-title`} className="h5 card-title">
            {action}
          </h2>
          <dl className="small settings-facts mb-2">
            <dt>Source VM</dt>
            <dd>
              {title} <span className="vm-identity">({vm.vmName})</span>
            </dd>
            <dt>Source version</dt>
            <dd>
              {node.kind === 'master' ? 'Master' : 'Snapshot'}: {sourceLabel}
              {options ? ` · ${formatBytes(options.source.archiveSizeBytes)}` : null}
            </dd>
          </dl>
          <p id={`${ids}-explanation`} className="small mb-3">
            The clone is a new, independent {vm.emulatorType} VM with exactly the files and
            configuration of this version, as its own master. It is private and inherits eligible
            screenshots. It does not get this VM’s snapshots, VM tags or notes, and keeps working if
            this VM is later deleted. This VM is not changed.
          </p>
          {sourcePackageId ? (
            <>
              <Box86PackagePicker
                id={`${ids}-package`}
                value={targetPackageId}
                onChange={setTargetPackageId}
                excludeBinding={sourcePackageId}
              />
              <p className="small text-body-secondary mt-2">
                The target package is permanent for the clone and is acquired on its first Start.
                The hardware configuration is copied without conversion; the new package may not run
                this configuration or boot its guest.
              </p>
            </>
          ) : null}
          <label htmlFor={`${ids}-name`} className="form-label">
            New VM name
          </label>
          <input
            id={`${ids}-name`}
            ref={nameInput}
            className={`form-control${touched && nameProblem ? ' is-invalid' : ''}`}
            autoComplete="off"
            spellCheck={false}
            maxLength={64}
            value={name}
            aria-invalid={touched && nameProblem !== null}
            aria-describedby={`${ids}-name-help`}
            onChange={(event) => setName(event.target.value)}
            onBlur={() => setTouched(true)}
          />
          <div
            id={`${ids}-name-help`}
            className={touched && nameProblem ? 'invalid-feedback d-block' : 'form-text'}
          >
            {touched && nameProblem
              ? nameProblem
              : 'Letters, digits, spaces, dots, hyphens and underscores. Names ignore case, and must not be taken.'}
          </div>
          {vm.emulatorType === 'virtualbox' ? (
            <p className="small text-body-secondary mt-2 mb-0">
              The OVA is copied as it is. Import the clone’s master into VirtualBox to get a new
              machine of its own; it is never linked to this VM’s machine.
            </p>
          ) : null}
          <div className="mt-3">
            {state.status === 'loading' ? <LoadingState label="Checking the source" /> : null}
            {state.status === 'error' ? <FormError error={state.error} /> : null}
            {options?.refusal ? (
              <div className="alert alert-warning small mb-2" role="alert">
                {CLONE_REFUSAL_TEXT[options.refusal]}
              </div>
            ) : null}
            <p className="small text-body-secondary mb-0" data-testid="clone-performed-by">
              The EmuCat server makes the clone itself: it downloads this version from the
              repository over its own connection, checks it, writes the copy under the new name and
              verifies it in the repository. No agent takes part or needs to be online, and nothing
              on any agent’s computer changes.
            </p>
          </div>
          <div className="mt-3">
            <FormError error={error} />
          </div>
          <div className="d-flex flex-wrap gap-2 mt-2">
            <button type="submit" className="btn btn-primary" disabled={!canSubmit}>
              {sourcePackageId ? (
                <GitCompareArrows size={ICON_SIZE} className="me-1" aria-hidden="true" />
              ) : (
                <CopyPlus size={ICON_SIZE} className="me-1" aria-hidden="true" />
              )}
              {busy ? 'Starting…' : action}
            </button>
            <button
              type="button"
              className="btn btn-outline-secondary theme-button"
              onClick={onClose}
            >
              Cancel
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

/** A clone in progress, then how it ended, with a link to the new VM once it exists. */
export function CloneProgress({
  operationId,
  onFinished,
}: {
  operationId: string;
  onFinished?: () => void;
}) {
  const load = useCallback(
    (signal: AbortSignal) => fetchRegistration(operationId, signal),
    [operationId],
  );
  const [done, setDone] = useState(false);
  const { data } = usePolledData(load, done ? null : ACTIVE_POLL_MS);
  if (data && isRegistrationTerminal(data.state) && !done) {
    setDone(true);
    onFinished?.();
  }
  if (!data) return null;
  const percent =
    data.progress.doneBytes !== null && data.progress.totalBytes
      ? Math.round((100 * data.progress.doneBytes) / data.progress.totalBytes)
      : null;
  const failed = data.state === 'failed' || data.state === 'cancelled';
  const target = { emulatorType: data.emulatorType, vmName: data.vmName };
  return (
    <div
      className={`alert ${failed ? 'alert-danger' : data.state === 'succeeded' ? 'alert-success' : 'alert-info'} small`}
      role="status"
      aria-live="polite"
    >
      <strong>Clone {data.vmName}</strong>: {STATE_TEXT[data.state] ?? data.state}
      {percent !== null && !isRegistrationTerminal(data.state) ? ` (${percent}%)` : null}
      {data.error ? (
        <div className="mt-1">
          {data.error.message}
          {registrationRecovery(data.error.code) ? (
            <div className="text-body-secondary">{registrationRecovery(data.error.code)}</div>
          ) : null}
        </div>
      ) : null}
      {data.state === 'succeeded' ? (
        <div className="mt-1">
          <Link to={adminVmRoute(target)}>Open {data.vmName}</Link>
        </div>
      ) : null}
    </div>
  );
}

/** Where a clone came from, for its page. A source that is gone is named, without a link. */
export function ClonedFrom({ provenance }: { provenance: VmCloneProvenance }) {
  const source = {
    emulatorType: provenance.sourceEmulatorType,
    vmName: provenance.sourceVmName,
  };
  const name = provenance.sourceDisplayName ?? provenance.sourceVmName;
  return (
    <>
      <dt>Cloned from</dt>
      <dd>
        {provenance.sourceExists ? (
          <Link to={adminVmRoute(source)}>{name}</Link>
        ) : (
          <>
            {name} <span className="text-body-secondary">(no longer in the catalog)</span>
          </>
        )}
        <div className="small text-body-secondary">
          {cloneSourceVersionLabel(provenance)} ·{' '}
          <span className="vm-identity" title={provenance.sourceVersionId}>
            {provenance.sourceVersionId.slice(0, 8)}
          </span>{' '}
          · {formatTime(provenance.clonedAt)}
          {provenance.clonedByDisplayName ? ` by ${provenance.clonedByDisplayName}` : ''}
        </div>
      </dd>
    </>
  );
}
