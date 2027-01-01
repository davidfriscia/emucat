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
      {description?.profile === 'versionMatched' && (
        <nav aria-label="Hardware categories" className="d-flex flex-wrap gap-2 mb-4">
          {description.sections.map((section) => (
            <a
              key={section.id}
              className="btn btn-sm btn-outline-secondary"
              href={`#hardware-${section.id}`}
            >
              {section.title}
            </a>
          ))}
        </nav>
      )}
      {description?.sections.map((section) => (
        <section key={section.id} className="mb-4" aria-labelledby={`hardware-${section.id}`}>
          <h3 id={`hardware-${section.id}`} className="h5">
            {section.title}
          </h3>
          {section.groups.length === 0 ? (
            <p className="small text-body-secondary mb-0">No information available.</p>
          ) : (
            <div className="row row-cols-1 row-cols-xl-2 g-3">
              {section.groups.map((group, index) => (
                <div className="col" key={`${group.title}-${index}`}>
                  <div className="card">
                    <div className="card-body p-3">
                      <h4 className="h6">{group.title}</h4>
                      {group.fields.length === 0 ? (
                        <p className="small text-body-secondary mb-0">No information available.</p>
                      ) : (
                        <dl className="small mb-0">
                          {group.fields.map((field, ordinal) => (
                            <div
                              className="row gx-2 py-1 border-top"
                              key={`${field.label}-${ordinal}`}
                            >
                              <dt className="col-5 fw-normal text-body-secondary text-break">
                                {field.label}
                              </dt>
                              <dd className="col-7 mb-0 text-break">
                                {field.value}
                                {field.resolution === 'defaulted' && (
                                  <span className="text-body-secondary"> (default)</span>
                                )}
                              </dd>
                            </div>
                          ))}
                        </dl>
                      )}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      ))}
    </>
  );
}

function SelectedHardware({ identity, versionId }: { identity: VmIdentity; versionId: string }) {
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
      <div className="d-flex flex-wrap align-items-end gap-3 mb-3">
        <div>
          <label className="form-label" htmlFor="hardware-release">
            Interpretation version
          </label>
          <select
            id="hardware-release"
            className="form-select"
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
          className="btn btn-outline-secondary"
          disabled={refreshing || selected.state.status === 'loading'}
          onClick={() => void refresh()}
        >
          <RefreshCw size={16} className="me-2" aria-hidden="true" />
          {refreshing ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>
      {context && (
        <p className="small text-body-secondary">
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
      <h2 className="h4">Hardware</h2>
      <p className="text-body-secondary">
        Read-only configuration from the selected archive. It describes the 86Box Setup, not running
        hardware.
      </p>
      {state.status === 'loading' && <LoadingState label="Loading archived versions" />}
      {state.status === 'error' && <ErrorState error={state.error} onRetry={reload} />}
      {state.status === 'success' && !selected && (
        <EmptyState title="No archived versions available">
          There is no published master to inspect.
        </EmptyState>
      )}
      {selected && (
        <>
          <div className="mb-3">
            <label className="form-label" htmlFor="hardware-version">
              Archived version
            </label>
            <select
              id="hardware-version"
              className="form-select"
              value={selected.id}
              onChange={(event) => setVersionId(event.target.value)}
            >
              {versions.map((node) => (
                <option key={node.id} value={node.id}>
                  {versionLabel(node)}
                </option>
              ))}
            </select>
          </div>
          <SelectedHardware
            key={selected.id}
            identity={{ emulatorType, vmName }}
            versionId={selected.id}
          />
        </>
      )}
    </>
  );
}
