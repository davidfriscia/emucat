import {
  browserHardwareConfigurationSchema,
  browserHardwareQualificationReviewSchema,
  type BrowserHardwareProfileDetail,
} from '@emucat/contracts';
import { useCallback, useState, type FormEvent } from 'react';
import {
  browserDiskTemplate,
  browserDiskTemplates,
  browserFirmwareAsset,
  browserFirmwareAssets,
  browserHardwareProfile,
  browserHardwareProfiles,
  changeBrowserHardwareAvailability,
  changeBrowserHardwareRevision,
  createBrowserHardwareDraft,
  createBrowserHardwareConfiguration,
  reviewBrowserConstructionQualification,
  reviewBrowserHardwareQualification,
  updateBrowserHardwareDraft,
} from '../../api';
import { EmptyState, ErrorState, FormError, LoadingState } from '../../components/States';
import { hardwareFamilyLabel, qualificationLabel } from '../../browser-hardware-labels';
import { useAsync } from '../../useAsync';
import { QualificationManagement } from './QualificationManagement';

type Section = 'profiles' | 'firmware' | 'disk-templates';
const labels: Record<Section, string> = {
  profiles: 'Hardware profiles',
  firmware: 'Firmware',
  'disk-templates': 'Disk templates',
};
const text = (value: string) => value.replaceAll('_', ' ');
const bytes = (value: number | null) =>
  value === null ? 'Unknown' : `${value.toLocaleString('en-US')} bytes`;

function ProfileEditor({
  profile,
  refresh,
  inspect,
}: {
  profile: BrowserHardwareProfileDetail;
  refresh: () => void;
  inspect: (section: Section, id: string) => void;
}) {
  const latest = profile.revisions[0];
  const [title, setTitle] = useState(latest?.title ?? profile.title);
  const [selected, setSelected] = useState(latest?.tupleIds ?? []);
  const [defaultTupleId, setDefault] = useState(latest?.defaultTupleId ?? '');
  const [editing, setEditing] = useState<number | null>(null);
  const [expanded, expand] = useState<string | null>(null);
  const [actionPending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const mutate = async (action: () => Promise<unknown>) => {
    setError(null);
    setPending(true);
    try {
      await action();
      refresh();
    } catch (failure) {
      setError(failure);
    } finally {
      setPending(false);
    }
  };
  const create = (event: FormEvent) => {
    event.preventDefault();
    const draft = { title, defaultTupleId, tupleIds: selected };
    void mutate(() =>
      editing === null
        ? createBrowserHardwareDraft(profile.id, draft)
        : updateBrowserHardwareDraft(profile.id, editing, draft),
    );
  };
  const authorConfiguration = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const list = (name: string) =>
      String(form.get(name) ?? '')
        .split(',')
        .map((part) => part.trim())
        .filter(Boolean);
    void mutate(async () => {
      const body = browserHardwareConfigurationSchema.parse({
        title: form.get('title'),
        cpu: Number(form.get('cpu')),
        cpuHz: Number(form.get('cpuHz')),
        conventionalBytes: Number(form.get('conventionalBytes')),
        extendedBytes: Number(form.get('extendedBytes')),
        video: form.get('video'),
        floppyKiB: list('floppyKiB').map(Number),
        firmwareIds: list('firmwareIds'),
        diskTemplateIds: list('diskTemplateIds'),
        source: form.get('source'),
      });
      await createBrowserHardwareConfiguration(profile.id, body);
    });
  };
  return (
    <>
      <h2 className="h5">{profile.title}</h2>
      <p>
        {hardwareFamilyLabel(profile.family)} · {text(profile.classification)}
      </p>
      <FormError error={error} />
      <section className="mb-3">
        <h3 className="h6">Revisions</h3>
        <ul className="list-group mb-3">
          {profile.revisions.map((revision) => (
            <li className="list-group-item d-flex align-items-center gap-2" key={revision.revision}>
              <span className="me-auto">
                Revision {revision.revision}: {revision.title} · {revision.state}
              </span>
              {revision.state === 'draft' && (
                <button
                  className="btn btn-outline-secondary btn-sm"
                  disabled={actionPending}
                  onClick={() => {
                    setEditing(revision.revision);
                    setTitle(revision.title);
                    setSelected(revision.tupleIds);
                    setDefault(revision.defaultTupleId);
                  }}
                >
                  Edit draft
                </button>
              )}
              {revision.state !== 'retired' && (
                <button
                  className="btn btn-outline-secondary btn-sm"
                  disabled={actionPending}
                  onClick={() =>
                    void mutate(() =>
                      changeBrowserHardwareRevision(
                        profile.id,
                        revision.revision,
                        revision.state === 'draft' ? 'publish' : 'retire',
                      ),
                    )
                  }
                >
                  {revision.state === 'draft' ? 'Publish' : 'Retire'}
                </button>
              )}
            </li>
          ))}
        </ul>
        <form onSubmit={create}>
          <fieldset disabled={actionPending}>
            <legend className="h6">
              {editing === null ? 'New draft revision' : `Edit draft revision ${editing}`}
            </legend>
            <p className="text-body-secondary">
              Choose recorded tuples. Each tuple keeps its own firmware and disk bindings and
              qualification status.
            </p>
            <label className="form-label">
              Title
              <input
                className="form-control"
                value={title}
                required
                maxLength={160}
                onChange={(event) => setTitle(event.target.value)}
              />
            </label>
            <ul className="list-unstyled">
              {profile.tuples.map((tuple) => (
                <li key={tuple.id}>
                  <label className="form-check">
                    <input
                      className="form-check-input"
                      type="checkbox"
                      checked={selected.includes(tuple.id)}
                      onChange={(event) => {
                        const next = event.target.checked
                          ? [...selected, tuple.id]
                          : selected.filter((id) => id !== tuple.id);
                        setSelected(next);
                        if (!next.includes(defaultTupleId)) setDefault(next[0] ?? '');
                      }}
                    />
                    {tuple.title}
                  </label>
                </li>
              ))}
            </ul>
            <label className="form-label me-2">
              Default tuple
              <select
                className="form-select"
                value={defaultTupleId}
                onChange={(event) => setDefault(event.target.value)}
              >
                <option value="">Select a tuple</option>
                {profile.tuples
                  .filter((tuple) => selected.includes(tuple.id))
                  .map((tuple) => (
                    <option key={tuple.id} value={tuple.id}>
                      {tuple.title}
                    </option>
                  ))}
              </select>
            </label>
            <button className="btn btn-primary" disabled={!defaultTupleId || !title.trim()}>
              {editing === null ? 'Create draft' : 'Save draft'}
            </button>
            {editing !== null && (
              <button type="button" className="btn btn-link" onClick={() => setEditing(null)}>
                Use as new draft
              </button>
            )}
          </fieldset>
        </form>
      </section>
      <section>
        <h3 className="h6">Configuration tuples</h3>
        <details className="mb-3">
          <summary>Author an experimental configuration</summary>
          <form onSubmit={authorConfiguration}>
            <fieldset disabled={actionPending} className="row g-2">
              <p>
                Enter one explicit configuration and its evidence. This creates a draft; it does not
                enable execution.
              </p>
              {(
                [
                  ['title', 'Configuration name'],
                  ['video', 'Video adapter'],
                  ['source', 'Source evidence'],
                  ['floppyKiB', 'Floppy drives in KiB (comma-separated)'],
                  ['firmwareIds', 'Firmware IDs (comma-separated)'],
                  ['diskTemplateIds', 'Disk template IDs (comma-separated)'],
                ] as const
              ).map(([key, label], index) => (
                <label className="col-md-6" key={key}>
                  {label}
                  <input
                    name={key}
                    className="form-control"
                    required={index < 3}
                    maxLength={key === 'firmwareIds' ? 650 : 160}
                  />
                </label>
              ))}
              {(
                [
                  ['cpu', 'CPU type (for example, 80286)', 1, 999999],
                  ['cpuHz', 'CPU frequency in Hz', 1, 10000000000],
                  ['conventionalBytes', 'Conventional memory in bytes', 1, 1048576],
                  ['extendedBytes', 'Extended memory in bytes', 0, 4294967295],
                ] as const
              ).map(([key, label, min, max]) => (
                <label className="col-md-6" key={key}>
                  {label}
                  <input
                    name={key}
                    className="form-control"
                    type="number"
                    min={min}
                    max={max}
                    required
                  />
                </label>
              ))}
              <div>
                <button className="btn btn-primary">Create configuration draft</button>
              </div>
            </fieldset>
          </form>
        </details>
        {profile.tuples.map((tuple) => (
          <div className="card card-body mb-2" key={tuple.id}>
            <button
              className="btn btn-outline-secondary text-start"
              aria-expanded={expanded === tuple.id}
              onClick={() => expand(expanded === tuple.id ? null : tuple.id)}
            >
              {tuple.title}
            </button>
            <p className="mb-1 mt-2">
              <strong>Legacy catalog: {qualificationLabel(tuple.qualification)}</strong>
              {' · '}
              {tuple.availability.available ? 'Available' : 'Unavailable'}
            </p>
            {tuple.constructions?.map((construction) => (
              <p className="mb-1" key={construction.revision}>
                <strong>
                  ABI 3 · Rev. {construction.revision}:{' '}
                  {qualificationLabel(construction.qualificationReview?.qualification ?? null)}
                </strong>
                {construction.revisionState && ` · Revision ${construction.revisionState}`}
                {' · '}
                {construction.availability === 'eligibility_requires_asset_checks'
                  ? 'Subject to launch checks'
                  : `Unavailable (${text(construction.availability)})`}
              </p>
            ))}
            {expanded === tuple.id && (
              <>
                <dl className="mt-2">
                  <dt>Availability</dt>
                  <dd>
                    {tuple.availability.available
                      ? 'Available'
                      : text(tuple.availability.reason ?? 'Unavailable')}
                  </dd>
                  <dt>Source</dt>
                  <dd className="text-break">{tuple.sourcePath}</dd>
                  <dt>CPU</dt>
                  <dd>
                    {tuple.cpu ?? 'Unknown'} ·{' '}
                    {tuple.cpuHz === null
                      ? 'Unknown clock'
                      : `${tuple.cpuHz.toLocaleString('en-US')} Hz`}
                  </dd>
                  <dt>Memory</dt>
                  <dd>
                    {bytes(tuple.conventionalBytes)} conventional · {bytes(tuple.extendedBytes)}{' '}
                    extended
                  </dd>
                  <dt>Runtime</dt>
                  <dd>{tuple.runtimeVersions.join(', ') || 'Unknown'}</dd>
                  {tuple.runtimeSha256 && (
                    <>
                      <dt>Qualified runtime SHA-256</dt>
                      <dd className="text-break">{tuple.runtimeSha256}</dd>
                    </>
                  )}
                </dl>
                <h4 className="h6">Construction definitions (ABI 3)</h4>
                {tuple.evidenceSha256 && (
                  <p className="text-break">Tuple evidence SHA-256: {tuple.evidenceSha256}</p>
                )}
                {tuple.constructions?.length ? (
                  tuple.constructions.map((construction) => (
                    <details key={construction.revision} className="mb-3">
                      <summary>
                        Revision {construction.revision} · {text(construction.availability)}
                      </summary>
                      <dl className="mt-2">
                        <dt>Definition SHA-256</dt>
                        <dd className="text-break">{construction.digest}</dd>
                        <dt>Source</dt>
                        <dd className="text-break">
                          {construction.sourceRepository}@{construction.sourceRevision}:{' '}
                          {construction.sourceRoot}
                        </dd>
                        <dt>Schema and compiler</dt>
                        <dd>
                          v{construction.schemaVersion} · {construction.compilerVersion}
                        </dd>
                        <dt>Engine revision</dt>
                        <dd className="text-break">{construction.engineRevision}</dd>
                        <dt>Required capabilities</dt>
                        <dd>{construction.capabilities.join(', ')}</dd>
                        <dt>Exact firmware uses</dt>
                        <dd className="text-break">
                          {construction.firmware
                            .map(({ use, assetId }) => `${use}: ${assetId}`)
                            .join(', ') || 'None'}
                        </dd>
                        {construction.qualificationScope && (
                          <>
                            <dt>Runtime archive SHA-256</dt>
                            <dd className="text-break">
                              {construction.qualificationScope.archiveSha256}
                            </dd>
                            <dt>Capability profile SHA-256</dt>
                            <dd className="text-break">
                              {construction.qualificationScope.profileSha256}
                            </dd>
                          </>
                        )}
                        {construction.qualificationReview && (
                          <>
                            <dt>Latest review for this runtime</dt>
                            <dd className="text-break">
                              {construction.qualificationReview.qualification}:{' '}
                              {construction.qualificationReview.evidence}
                            </dd>
                          </>
                        )}
                      </dl>
                      {construction.qualificationScope && (
                        <form
                          className="mb-3"
                          onSubmit={(event) => {
                            event.preventDefault();
                            const scope = construction.qualificationScope;
                            if (!scope) return;
                            const data = new FormData(event.currentTarget);
                            void mutate(() =>
                              reviewBrowserConstructionQualification(
                                profile.id,
                                construction.revision,
                                tuple.id,
                                {
                                  ...browserHardwareQualificationReviewSchema.parse({
                                    qualification: data.get('qualification'),
                                    evidenceKind: data.get('evidenceKind'),
                                    evidence: data.get('evidence'),
                                  }),
                                  definitionDigest: construction.digest,
                                  ...scope,
                                },
                              ),
                            );
                          }}
                        >
                          <fieldset disabled={actionPending} className="d-grid gap-2">
                            <legend className="h6">Review this ABI 3 runtime and definition</legend>
                            <p>
                              Record exact qualification evidence, not synthetic construction or
                              capability admission alone. This does not change legacy qualification.
                            </p>
                            <label>
                              ABI 3 qualification status
                              <select
                                name="qualification"
                                className="form-select"
                                defaultValue={
                                  construction.qualificationReview?.qualification ?? 'inventoried'
                                }
                              >
                                <option value="inventoried">Inventoried (pending)</option>
                                <option value="experimental">Experimental</option>
                                <option value="validated">Validated</option>
                                <option value="unsupported">Unsupported</option>
                              </select>
                            </label>
                            <label>
                              ABI 3 evidence source
                              <select name="evidenceKind" className="form-select">
                                <option value="automated">Automated qualification</option>
                                <option value="owner_reported">Project owner report</option>
                              </select>
                            </label>
                            <label>
                              ABI 3 evidence and limitations
                              <textarea
                                name="evidence"
                                className="form-control"
                                maxLength={2000}
                                required
                              />
                            </label>
                            <div>
                              <button className="btn btn-outline-secondary btn-sm">
                                Record scoped ABI 3 review
                              </button>
                            </div>
                          </fieldset>
                        </form>
                      )}
                    </details>
                  ))
                ) : (
                  <p>No reviewed construction attachment.</p>
                )}
                <h4 className="h6">Qualification evidence</h4>
                {tuple.qualificationReview && (
                  <p className="text-break">
                    {tuple.qualificationReview.evidenceKind === 'automated'
                      ? 'Automated'
                      : 'Owner reported'}
                    : {tuple.qualificationReview.evidence}
                  </p>
                )}
                <form
                  className="mb-3"
                  onSubmit={(event) => {
                    event.preventDefault();
                    const data = new FormData(event.currentTarget);
                    void mutate(() =>
                      reviewBrowserHardwareQualification(
                        profile.id,
                        tuple.id,
                        browserHardwareQualificationReviewSchema.parse({
                          qualification: data.get('qualification'),
                          evidenceKind: data.get('evidenceKind'),
                          evidence: data.get('evidence'),
                        }),
                      ),
                    );
                  }}
                >
                  <fieldset disabled={actionPending} className="d-grid gap-2">
                    <label>
                      Qualification status
                      <select
                        name="qualification"
                        className="form-select"
                        defaultValue={tuple.qualification}
                      >
                        {(tuple.qualification === 'validated'
                          ? ['validated']
                          : ['inventoried', 'experimental', 'unsupported']
                        ).map((status) => (
                          <option key={status}>{status}</option>
                        ))}
                      </select>
                    </label>
                    <label>
                      Evidence source
                      <select name="evidenceKind" className="form-select">
                        <option value="automated">Automated qualification</option>
                        <option value="owner_reported">Project owner report</option>
                      </select>
                    </label>
                    <label>
                      Evidence and limitations
                      <textarea
                        name="evidence"
                        className="form-control"
                        maxLength={2000}
                        required
                      />
                    </label>
                    <div>
                      <button className="btn btn-outline-secondary btn-sm">
                        Record qualification review
                      </button>
                    </div>
                  </fieldset>
                </form>
                <h4 className="h6">Firmware bindings</h4>
                <ul>
                  {tuple.firmware.map(({ firmwareId, ordinal }) => (
                    <li key={ordinal}>
                      <button
                        className="btn btn-link p-0 text-break"
                        onClick={() => inspect('firmware', firmwareId)}
                      >
                        {firmwareId}
                      </button>
                    </li>
                  ))}
                </ul>
                <h4 className="h6">Disk templates</h4>
                <ul>
                  {tuple.disks.map(({ templateId, controllerIndex, driveIndex }) => (
                    <li key={`${controllerIndex}:${driveIndex}`}>
                      <button
                        className="btn btn-link p-0"
                        onClick={() => inspect('disk-templates', templateId)}
                      >
                        {templateId}
                      </button>
                    </li>
                  ))}
                </ul>
                <details>
                  <summary>Source configuration and device details</summary>
                  <pre>{JSON.stringify(tuple.evidence, null, 2)}</pre>
                </details>
              </>
            )}
          </div>
        ))}
      </section>
    </>
  );
}

function LibraryDetail({
  section,
  id,
  inspect,
}: {
  section: Section;
  id: string;
  inspect: (section: Section, id: string) => void;
}) {
  const load = useCallback(
    async (signal: AbortSignal) => {
      if (section === 'profiles')
        return { section, entry: await browserHardwareProfile(id, signal) } as const;
      if (section === 'firmware')
        return { section, entry: await browserFirmwareAsset(id, signal) } as const;
      return { section, entry: await browserDiskTemplate(id, signal) } as const;
    },
    [id, section],
  );
  const { state, reload } = useAsync(load);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  if (state.status === 'loading') return <LoadingState label="Loading library details" />;
  if (state.status === 'error')
    return (
      <ErrorState title="Could not open library details" error={state.error} onRetry={reload} />
    );
  const { section: kind, entry } = state.data;
  if (kind === 'profiles')
    return <ProfileEditor profile={entry} refresh={reload} inspect={inspect} />;
  const changeStatus = async () => {
    setBusy(true);
    setError(null);
    try {
      await changeBrowserHardwareAvailability(kind, id, !entry.retired);
      reload();
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <h2 className="h5 text-break">{kind === 'firmware' ? entry.sourcePath : entry.id}</h2>
      <dl>
        <dt>Status</dt>
        <dd>{entry.status}</dd>
        {kind === 'firmware' ? (
          <>
            <dt>Firmware role and format</dt>
            <dd>
              {entry.role} · {entry.format}
            </dd>
            <dt>Original length and SHA-256</dt>
            <dd className="text-break">
              {bytes(entry.originalBytes)} · {entry.originalSha256 ?? 'Unknown'}
            </dd>
            <dt>Decoded length and SHA-256</dt>
            <dd className="text-break">
              {bytes(entry.decodedBytes)} · {entry.decodedSha256 ?? 'Unknown'}
            </dd>
          </>
        ) : (
          <>
            <dt>Controller table</dt>
            <dd>
              {entry.controller} · type {entry.driveType}
            </dd>
            <dt>Cylinders × heads × sectors per track × bytes per sector</dt>
            <dd>{entry.chs.join(' × ')}</dd>
            <dt>Exact logical length</dt>
            <dd>{bytes(entry.logicalBytes)}</dd>
          </>
        )}
      </dl>
      <FormError error={error} />
      <button
        className="btn btn-outline-secondary"
        disabled={busy}
        onClick={() => void changeStatus()}
      >
        {entry.retired ? 'Restore availability' : 'Retire from selection'}
      </button>
      <details className="mt-3">
        <summary>Source provenance and details</summary>
        <pre>{JSON.stringify({ provenance: entry.provenance, ...entry.evidence }, null, 2)}</pre>
      </details>
    </>
  );
}

export function BrowserHardwareLibraryPage() {
  const [section, setSection] = useState<Section>('profiles');
  const [managingQualification, setManagingQualification] = useState(false);
  const [selected, select] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [offset, setOffset] = useState(0);
  const [sort, setSort] = useState<'family' | 'title' | 'recent'>('family');
  const [qualification, setQualification] = useState('');
  const [lifecycle, setLifecycle] = useState('');
  const [retired, setRetired] = useState<'true' | 'false' | ''>('');
  const load = useCallback(
    async (signal: AbortSignal) => {
      const filters = { ...(query.trim() ? { q: query.trim() } : {}), offset, limit: 50 };
      if (section === 'profiles') {
        const page = await browserHardwareProfiles(
          {
            ...filters,
            sort,
            ...(qualification ? { qualification } : {}),
            ...(lifecycle ? { state: lifecycle } : {}),
          },
          signal,
        );
        return {
          ...page,
          items: page.items.map((item) => ({
            id: item.id,
            label: item.title,
            secondary: `${hardwareFamilyLabel(item.family)} · ${item.state}`,
          })),
        };
      }
      if (section === 'firmware') {
        const page = await browserFirmwareAssets(
          { ...filters, ...(retired ? { retired } : {}) },
          signal,
        );
        return {
          ...page,
          items: page.items.map((item) => ({
            id: item.id,
            label: item.description ?? item.sourcePath,
            secondary: `${item.format} · ${item.status}`,
          })),
        };
      }
      const page = await browserDiskTemplates(
        { ...filters, ...(retired ? { retired } : {}) },
        signal,
      );
      return {
        ...page,
        items: page.items.map((item) => ({
          id: item.id,
          label: item.id,
          secondary: item.chs.join(' × '),
        })),
      };
    },
    [lifecycle, offset, qualification, query, retired, section, sort],
  );
  const { state, reload } = useAsync(load);
  function inspect(kind: Section, id: string | null) {
    if (kind !== section) {
      setQuery('');
      setOffset(0);
    }
    setSection(kind);
    select(id);
  }
  return (
    <>
      <title>Hardware and Firmware · Admin · EmuCat</title>
      <h1 className="h3 mb-3">Hardware and Firmware</h1>
      <div className="d-flex flex-wrap gap-2 mb-3" aria-label="Libraries">
        {(Object.keys(labels) as Section[]).map((kind) => (
          <button
            className="btn btn-outline-primary"
            key={kind}
            aria-pressed={!managingQualification && kind === section}
            onClick={() => {
              if (managingQualification) reload();
              setManagingQualification(false);
              inspect(kind, null);
            }}
          >
            {labels[kind]}
          </button>
        ))}
        <button
          type="button"
          className="btn btn-outline-primary"
          aria-pressed={managingQualification}
          onClick={() => setManagingQualification(true)}
        >
          Qualification Management
        </button>
      </div>
      {managingQualification ? (
        <QualificationManagement />
      ) : (
        <div className="row g-3">
          <section className="col-lg-5" aria-label={labels[section]}>
            <div className="d-flex flex-wrap gap-2 mb-2">
              <label>
                Search{' '}
                <input
                  className="form-control"
                  value={query}
                  maxLength={100}
                  onChange={(event) => {
                    setOffset(0);
                    setQuery(event.target.value);
                  }}
                />
              </label>
              {section === 'profiles' ? (
                <>
                  <label>
                    Sort{' '}
                    <select
                      className="form-select"
                      value={sort}
                      onChange={(event) => {
                        setOffset(0);
                        const value = event.target.value;
                        setSort(value === 'title' || value === 'recent' ? value : 'family');
                      }}
                    >
                      <option value="family">Family</option>
                      <option value="title">Title</option>
                      <option value="recent">Recent revisions</option>
                    </select>
                  </label>
                  <label>
                    Qualification{' '}
                    <select
                      className="form-select"
                      value={qualification}
                      onChange={(event) => {
                        setOffset(0);
                        setQualification(event.target.value);
                      }}
                    >
                      <option value="">All</option>
                      <option>inventoried</option>
                      <option>experimental</option>
                      <option>validated</option>
                      <option>unsupported</option>
                    </select>
                  </label>
                  <label>
                    Revision state{' '}
                    <select
                      className="form-select"
                      value={lifecycle}
                      onChange={(event) => {
                        setOffset(0);
                        setLifecycle(event.target.value);
                      }}
                    >
                      <option value="">All</option>
                      <option>draft</option>
                      <option>published</option>
                      <option>retired</option>
                    </select>
                  </label>
                </>
              ) : (
                <label>
                  Availability{' '}
                  <select
                    className="form-select"
                    value={retired}
                    onChange={(event) => {
                      const value = event.target.value;
                      setOffset(0);
                      setRetired(value === 'true' || value === 'false' ? value : '');
                    }}
                  >
                    <option value="">All</option>
                    <option value="false">Not retired</option>
                    <option value="true">Retired</option>
                  </select>
                </label>
              )}
            </div>
            {state.status === 'loading' ? (
              <LoadingState label="Loading library" />
            ) : state.status === 'error' ? (
              <ErrorState title="Could not load library" error={state.error} onRetry={reload} />
            ) : state.data.items.length ? (
              <>
                <ul className="list-group">
                  {state.data.items.map((entry) => (
                    <li className="list-group-item" key={entry.id}>
                      <button
                        className="btn btn-link p-0 text-start text-break"
                        aria-pressed={selected === entry.id}
                        onClick={() => select(entry.id)}
                      >
                        {entry.label}
                      </button>
                      <div className="small text-body-secondary">{entry.secondary}</div>
                    </li>
                  ))}
                </ul>
                <div className="d-flex gap-2 mt-2">
                  <button
                    className="btn btn-outline-secondary"
                    disabled={!offset}
                    onClick={() => setOffset(Math.max(0, offset - 50))}
                  >
                    Previous page
                  </button>
                  <button
                    className="btn btn-outline-secondary"
                    disabled={state.data.nextOffset === null}
                    onClick={() => setOffset(state.data.nextOffset ?? offset)}
                  >
                    Next page
                  </button>
                </div>
              </>
            ) : (
              <EmptyState title="No matching library entries">
                Try changing the search or filters.
              </EmptyState>
            )}
          </section>
          <section className="col-lg-7" aria-label="Library details">
            {selected ? (
              <LibraryDetail
                key={`${section}:${selected}`}
                section={section}
                id={selected}
                inspect={inspect}
              />
            ) : (
              <p>Select a library entry to inspect it.</p>
            )}
          </section>
        </div>
      )}
    </>
  );
}
