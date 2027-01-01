import type {
  ArchivedHardwareIssue,
  ArchivedHardwareResponse,
  VersionNode,
  VmIdentity,
} from '@emucat/contracts';
import { RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchArchivedHardware, fetchVersionTree } from '../../../api';
import { EmptyState, ErrorState, LoadingState } from '../../../components/States';
import { useAsync } from '../../../useAsync';
import { NotFoundPage } from '../../NotFoundPage';
import { HardwareSummary } from './HardwareSummary';
import { useVmManage } from './VmManageLayout';

const issueText: Record<ArchivedHardwareIssue, string> = {
  busy: 'Hardware acquisition is busy. Try Refresh again shortly.',
  repository_unavailable:
    'The server cannot read this repository. Check server repository access and try Refresh again.',
  archive_unavailable:
    'The selected archive could not be opened. Try Refresh when it is available.',
  archive_integrity:
    'The archived configuration could not be verified. The archive was not modified.',
  cfg_missing: 'This archive has no root 86box.cfg.',
  cfg_too_large: 'The archived configuration exceeds the 1 MiB read limit.',
  timeout: 'Reading the archived configuration timed out. Try Refresh again.',
  not_interpretable: 'The archived configuration cannot be interpreted as supported text.',
  unavailable: 'The archived configuration is unavailable. Try Refresh again.',
};

const sourceText: Record<ArchivedHardwareResponse['context']['source'], string> = {
  publication: 'Recorded at publication',
  receipt: 'From the archive’s publication receipt',
  current_package: 'From the VM’s currently associated package',
  unknown: 'No declared release is available',
};

function HardwareReport({ report }: { report: ArchivedHardwareResponse }) {
  const { description, issue } = report;
  return (
    <>
      {issue && (
        <p role="status" className="alert alert-warning">
          {issueText[issue]}{' '}
          {description && issue !== 'not_interpretable' && 'Showing the saved configuration.'}
        </p>
      )}
      {description && description.profile !== 'versionMatched' && (
        <p role="status" className="alert alert-secondary">
          {description.profile === 'unknown'
            ? 'The archive’s 86Box release is unknown.'
            : `86Box ${description.release} does not have a bundled profile.`}{' '}
          Showing declared information only. Choose an interpretation version to see a description.
        </p>
      )}
      {description && (
        <HardwareSummary
          key={`${report.versionId}:${description.release ?? ''}:${report.acquiredAt ?? ''}`}
          sections={description.sections}
          declared={description.profile !== 'versionMatched'}
        />
      )}
    </>
  );
}

function SelectedHardware({
  identity,
  versionId,
  versions,
  onVersion,
  versionControl,
}: {
  identity: VmIdentity;
  versionId: string;
  versions: VersionNode[];
  onVersion: (id: string) => void;
  versionControl: (element: HTMLSelectElement | null) => void;
}) {
  const { emulatorType, vmName } = identity;
  const [release, setRelease] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState<unknown>(null);
  const defaultNeedsReload = useRef(false);
  const refreshController = useRef<AbortController | null>(null);
  useEffect(() => () => refreshController.current?.abort(), []);
  const fetchDefault = useCallback(
    (signal: AbortSignal) => fetchArchivedHardware({ emulatorType, vmName }, versionId, '', signal),
    [emulatorType, vmName, versionId],
  );
  const base = useAsync(fetchDefault);
  const fetchOverride = useCallback(
    (signal: AbortSignal) =>
      release
        ? fetchArchivedHardware({ emulatorType, vmName }, versionId, release, signal)
        : Promise.resolve(null),
    [emulatorType, vmName, versionId, release],
  );
  const override = useAsync(fetchOverride);
  const selected = release ? override : base;
  const report = selected.state.status === 'success' ? selected.state.data : null;
  const context = base.state.status === 'success' ? base.state.data : null;
  const refresh = async () => {
    const controller = new AbortController();
    refreshController.current = controller;
    setRefreshing(true);
    setRefreshError(null);
    try {
      const result = await fetchArchivedHardware(
        { emulatorType, vmName },
        versionId,
        release,
        controller.signal,
        true,
      );
      if (controller.signal.aborted) return;
      selected.setData(result);
      if (release && result.acquiredAt && !result.issue) defaultNeedsReload.current = true;
    } catch (error) {
      if (!controller.signal.aborted) setRefreshError(error);
    } finally {
      if (!controller.signal.aborted) setRefreshing(false);
    }
  };
  return (
    <>
      <div className="hardware-toolbar mb-2">
        <div>
          <label className="form-label small mb-1" htmlFor="hardware-version">
            Archived version
          </label>
          <select
            id="hardware-version"
            className="form-select form-select-sm"
            ref={versionControl}
            value={versionId}
            onChange={(event) => onVersion(event.target.value)}
          >
            {versions.map((node) => (
              <option key={node.id} value={node.id}>
                {versionLabel(node)}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="form-label small mb-1" htmlFor="hardware-release">
            Interpretation version
          </label>
          <select
            id="hardware-release"
            className="form-select form-select-sm"
            value={release}
            disabled={!context || refreshing}
            onChange={(event) => {
              setRefreshError(null);
              if (!event.target.value && defaultNeedsReload.current) {
                defaultNeedsReload.current = false;
                base.reload();
              }
              setRelease(event.target.value);
            }}
          >
            <option value="">
              {context?.context.release
                ? `Default · 86Box ${context.context.release}`
                : 'Default · unknown release'}
            </option>
            {context?.supportedReleases.map((version) => (
              <option key={version} value={version}>
                86Box {version}
              </option>
            ))}
          </select>
        </div>
        <button
          type="button"
          className="btn btn-sm btn-outline-secondary"
          disabled={refreshing || selected.state.status === 'loading'}
          onClick={() => void refresh()}
        >
          <RefreshCw size={16} className="me-2" aria-hidden="true" />
          {refreshing ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>
      {context && (
        <p className="small text-body-secondary mb-3">
          {release ? 'Display override only. ' : ''}
          {sourceText[context.context.source]}.
          {report?.acquiredAt && (
            <> Last acquired: {new Date(report.acquiredAt).toLocaleString()}.</>
          )}
        </p>
      )}
      {refreshError != null && <ErrorState error={refreshError} onRetry={() => void refresh()} />}
      {selected.state.status === 'loading' && <LoadingState label="Loading archived hardware" />}
      {selected.state.status === 'error' && (
        <ErrorState error={selected.state.error} onRetry={selected.reload} />
      )}
      {report && <HardwareReport report={report} />}
    </>
  );
}

const versionLabel = (node: VersionNode) =>
  node.kind === 'master'
    ? node.title
      ? `Current master · ${node.title}`
      : 'Current master'
    : `${node.title ?? node.snapshotName ?? 'Snapshot'} · ${node.id.slice(0, 8)}`;

export function VmHardwarePage() {
  const {
    title,
    identity: { emulatorType, vmName },
  } = useVmManage();
  const [versionId, setVersionId] = useState('');
  const restoreVersionFocus = useRef(false);
  const versionControl = useCallback((element: HTMLSelectElement | null) => {
    if (element && restoreVersionFocus.current) {
      element.focus();
      restoreVersionFocus.current = false;
    }
  }, []);
  const load = useCallback(
    (signal: AbortSignal) =>
      emulatorType === '86box'
        ? fetchVersionTree({ emulatorType, vmName }, signal)
        : Promise.resolve(null),
    [emulatorType, vmName],
  );
  const { state, reload } = useAsync(load);
  if (emulatorType !== '86box') return <NotFoundPage />;
  const versions =
    state.status === 'success' ? (state.data?.versions.filter((node) => !node.deletion) ?? []) : [];
  const selected =
    versions.find((node) => node.id === versionId) ??
    versions.find((node) => node.kind === 'master');
  return (
    <>
      <title>{`${title} · Hardware · Manage · EmuCat`}</title>
      <div className="d-flex flex-wrap align-items-baseline gap-2 mb-2">
        <h2 className="h4 mb-0">Hardware</h2>
        <span className="small text-body-secondary">Archived configuration · read-only</span>
      </div>
      {state.status === 'loading' && <LoadingState label="Loading archived versions" />}
      {state.status === 'error' && <ErrorState error={state.error} onRetry={reload} />}
      {state.status === 'success' && !selected && (
        <EmptyState title="No archived versions available">
          There is no published master to inspect.
        </EmptyState>
      )}
      {selected && (
        <SelectedHardware
          key={selected.id}
          identity={{ emulatorType, vmName }}
          versionId={selected.id}
          versions={versions}
          versionControl={versionControl}
          onVersion={(id) => {
            restoreVersionFocus.current = true;
            setVersionId(id);
          }}
        />
      )}
    </>
  );
}
