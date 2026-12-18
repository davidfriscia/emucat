import {
  MAX_FIRMWARE_FILE_BYTES,
  firmwareAvailability,
  firmwareFileName,
  firmwareFormat,
  firmwareKind,
  firmwareMetadata,
  firmwareRuntimeEvidence,
  firmwareSelection,
  type FirmwareMetadata,
  type FirmwareRecord,
  type FirmwareSelection,
  type FirmwareStoredFormat,
} from '@emucat/contracts';
import {
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  CircleHelp,
  Copy,
  Pencil,
  ScanLine,
  Upload,
} from 'lucide-react';
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import {
  ApiRequestError,
  associateHardwareFirmware,
  editLibraryFirmware,
  getLibraryFirmware,
  hardwareComponentCatalog,
  hardwareFirmwareChoicesForRoute,
  importLibraryFirmware,
  inspectLibraryFirmware,
  listLibraryFirmware,
  scanLibraryFirmware,
} from '../api';
import { useModalDialog } from '../components/Gallery';
import { FormError } from '../components/States';
import { IconButton } from '../components/ui/IconButton';
import { StatusChip } from '../components/ui/StatusChip';
import './firmware-library.css';

type Detail = Awaited<ReturnType<typeof getLibraryFirmware>>;
type Source = Detail['unresolvedSources'][number];
type Filters = Omit<Parameters<typeof listLibraryFirmware>[0], 'after'>;
type Inspection = Awaited<ReturnType<typeof inspectLibraryFirmware>>;
type UploadBody = Parameters<typeof inspectLibraryFirmware>[0];
type ScanReport = Awaited<ReturnType<typeof scanLibraryFirmware>>;
type Recipe = Awaited<ReturnType<typeof hardwareComponentCatalog>>['recipes'][number];
type Route = Recipe['firmwareRoutes'][number];
type Evidence = Source['runtimeEvidence'];

const kinds: Record<FirmwareMetadata['kind'], string> = {
  'system-bios': 'System BIOS',
  'video-bios': 'Video BIOS',
  'character-rom': 'Character ROM',
  'controller-rom': 'Controller ROM',
  'option-rom': 'Option ROM',
  basic: 'BASIC',
  other: 'Other',
};
const states: Record<FirmwareRecord['state'], string> = {
  available: 'Available',
  archival: 'Archival',
  missing: 'Missing',
};
const evidenceLabels: Record<Evidence, string> = {
  unverified: 'Unverified',
  'statically-admitted': 'Statically admitted',
  'equivalent-only': 'Equivalent only',
  'not-supported': 'Not supported',
};
const formats: Record<FirmwareStoredFormat, string> = {
  bin: 'BIN',
  rom: 'ROM',
  'pcjs-json': 'PCjs JSON',
  'pcjs-json5': 'PCjs JSON5',
  'intel-hex': 'Intel HEX',
  'hex-bytes': 'Hex byte list',
  'hex-dump': 'Hex dump',
  'pcjs-text': 'PCjs text',
  archival: 'Archival',
};
const uploadExtensions: Record<string, UploadBody['format']> = {
  bin: 'bin',
  rom: 'rom',
  json: 'pcjs-json',
  json5: 'pcjs-json5',
  hex: 'intel-hex',
  ihex: 'intel-hex',
};
const duplicateLabels: Record<Inspection['duplicate'], string> = {
  none: 'New firmware',
  'same-original': 'Exact duplicate',
  equivalent: 'Equivalent decoded content',
};
const routeRoles: Record<Route['role'], string> = {
  bios: 'System BIOS',
  basic: 'BASIC',
  'disk-option': 'Disk controller ROM',
  'video-option': 'Video option ROM',
  expansion: 'Expansion ROM',
  'video-font': 'Display font ROM',
};
const tabs = ['Overview', 'Representations', 'Source evidence'] as const;
type Tab = (typeof tabs)[number];
const bytes = (value: number | undefined) =>
  value === undefined ? '—' : `${value.toLocaleString('en-US')} B`;
const fileIdentity = (value: FirmwareSelection) => `${value.originalSha256}:${value.format}`;
const sourcesOf = (detail: Detail) => [
  ...detail.representations.flatMap((representation) => representation.sources),
  ...detail.unresolvedSources,
];
const requestFailed = (error: unknown, code: string) =>
  error instanceof ApiRequestError && error.code === code;

type Read<T> = (signal: AbortSignal) => Promise<T>;

function useRead<T>(load: Read<T> | null) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{
    load: Read<T>;
    attempt: number;
    data?: T;
    error?: unknown;
  }>();
  const current = result?.load === load && result?.attempt === attempt ? result : undefined;
  useEffect(() => {
    if (!load) return;
    const controller = new AbortController();
    void load(controller.signal).then(
      (data) => {
        if (!controller.signal.aborted) setResult({ load, attempt, data });
      },
      (error: unknown) => {
        if (!controller.signal.aborted) setResult({ load, attempt, error });
      },
    );
    return () => controller.abort();
  }, [load, attempt]);
  return {
    data: current?.data,
    error: current?.error,
    loading: !!load && !current,
    retry: () => setAttempt((value) => value + 1),
  };
}

function LoadError({
  error,
  retry,
  action,
}: {
  error: unknown;
  retry: () => void;
  action: string;
}) {
  if (!error) return null;
  if (error instanceof ApiRequestError && (error.status === 401 || error.status === 403))
    return (
      <div role="alert" className="alert alert-danger">
        {error.status === 401
          ? 'Your session has ended. Sign in again to use the firmware library.'
          : 'Administrator access is required to use the firmware library.'}
      </div>
    );
  return (
    <div>
      <FormError error={error} />
      <button type="button" className="btn btn-outline-secondary btn-sm" onClick={retry}>
        {action}
      </button>
    </div>
  );
}

function Availability({ state }: { state: FirmwareRecord['state'] }) {
  return (
    <StatusChip
      icon={state === 'available' ? CircleCheck : CircleAlert}
      label={states[state]}
      tone={state === 'available' ? 'success' : state === 'archival' ? 'warning' : 'danger'}
      detail={
        state === 'available'
          ? 'Available: normalized content is present; compatibility is separate.'
          : state === 'archival'
            ? 'Archival: an original is preserved without verified normalized content.'
            : 'Missing: a documented source reference is unresolved.'
      }
    />
  );
}

function Facts({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="firmware-facts">
      {rows.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value ?? '—'}</dd>
        </div>
      ))}
    </dl>
  );
}

function Digest({ label, sha }: { label: string; sha: string }) {
  const [message, setMessage] = useState('');
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(sha);
      setMessage('Copied.');
    } catch {
      setMessage('Could not copy. Select the checksum to copy it manually.');
    }
  };
  return (
    <div className="firmware-digest">
      <div className="d-flex align-items-center gap-1">
        <span className="text-body-secondary">{label}</span>
        <IconButton label={`Copy ${label}`} icon={Copy} onClick={() => void copy()} />
        <span className="small" role="status">
          {message}
        </span>
      </div>
      <code>{sha}</code>
    </div>
  );
}

function Provenance({ sources, showEvidence }: { sources: Source[]; showEvidence?: boolean }) {
  return sources.length ? (
    <ul className="list-unstyled mb-0 firmware-sources">
      {sources.map((source, index) => (
        <li key={index}>
          <span className="d-block fw-semibold">{source.label}</span>
          <span className="small text-body-secondary">
            {source.kind === 'filesystem'
              ? 'Inbox'
              : source.kind === 'repository'
                ? 'Repository'
                : 'Upload'}
            {source.repository ? ` · ${source.repository}` : ''}
          </span>
          {showEvidence && (
            <div>
              <StatusChip
                icon={source.runtimeEvidence === 'statically-admitted' ? CircleCheck : CircleHelp}
                label={evidenceLabels[source.runtimeEvidence]}
              />
            </div>
          )}
          {(source.revision || source.recordedMetadata) && (
            <details className="small">
              <summary>Source details</summary>
              {source.revision && (
                <p className="mb-1">
                  Source revision: <code>{source.revision}</code>
                </p>
              )}
              {source.recordedMetadata && <MetadataFacts metadata={source.recordedMetadata} />}
            </details>
          )}
        </li>
      ))}
    </ul>
  ) : (
    <p className="small text-body-secondary mb-0">No source provenance was returned.</p>
  );
}

function MetadataFacts({ metadata }: { metadata: FirmwareMetadata }) {
  return (
    <Facts
      rows={[
        ['Name', metadata.name],
        ['Kind', kinds[metadata.kind]],
        ['Vendor', metadata.vendor],
        ['Family', metadata.family],
        ['Version', metadata.version],
        ['Notes', metadata.notes],
      ]}
    />
  );
}

function Inspector({
  detail,
  loading,
  error,
  retry,
  tab,
  setTab,
  onEdit,
  onAssociation,
  hardwareEnabled,
  panel,
}: {
  detail: Detail | undefined;
  loading: boolean;
  error: unknown;
  retry: () => void;
  tab: Tab;
  setTab: (tab: Tab) => void;
  onEdit: (event: MouseEvent<HTMLButtonElement>, record: Detail) => void;
  onAssociation: (event: MouseEvent<HTMLButtonElement>, record: Detail, lookup: boolean) => void;
  hardwareEnabled: boolean;
  panel: RefObject<HTMLElement | null>;
}) {
  const id = useId();
  const moveTab = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const next =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? tabs.length - 1
          : event.key === 'ArrowRight'
            ? (index + 1) % tabs.length
            : event.key === 'ArrowLeft'
              ? (index + tabs.length - 1) % tabs.length
              : null;
    if (next === null) return;
    event.preventDefault();
    setTab(tabs[next]!);
    document.getElementById(`${id}-tab-${next}`)?.focus();
  };
  return (
    <aside
      className="card firmware-inspector"
      aria-label="Firmware inspector"
      tabIndex={-1}
      ref={panel}
    >
      <div className="card-body">
        <h2 className="h5">{detail?.metadata.name ?? 'Firmware inspector'}</h2>
        {loading && (
          <p className="mb-0" role="status">
            Loading firmware details…
          </p>
        )}
        <LoadError error={error} retry={retry} action="Retry firmware details" />
        {!detail && !loading && !error && (
          <p className="text-body-secondary mb-0">Select a firmware record to inspect.</p>
        )}
        {detail && (
          <>
            <div className="d-flex align-items-center flex-wrap gap-2 mb-2">
              <Availability state={detail.state} />
              <div className="ms-auto">
                <IconButton
                  label="Edit metadata"
                  icon={Pencil}
                  aria-haspopup="dialog"
                  tooltipPlacement="start"
                  onClick={(event) => onEdit(event, detail)}
                />
              </div>
            </div>
            {hardwareEnabled && associationCandidates(detail).length > 0 && (
              <button
                type="button"
                className="btn btn-outline-primary btn-sm mb-3"
                aria-haspopup="dialog"
                onClick={(event) => onAssociation(event, detail, false)}
              >
                Associate to component
              </button>
            )}
            <div role="tablist" aria-label="Firmware details" className="nav nav-tabs mb-3">
              {tabs.map((name, index) => (
                <button
                  key={name}
                  type="button"
                  role="tab"
                  id={`${id}-tab-${index}`}
                  aria-controls={`${id}-panel-${index}`}
                  aria-selected={tab === name}
                  tabIndex={tab === name ? 0 : -1}
                  onClick={() => setTab(name)}
                  onKeyDown={(event) => moveTab(event, index)}
                  className={`nav-link${tab === name ? ' active' : ''}`}
                >
                  {name}
                </button>
              ))}
            </div>
            {tabs.map((name, index) => (
              <div
                key={name}
                role="tabpanel"
                hidden={tab !== name}
                tabIndex={0}
                id={`${id}-panel-${index}`}
                aria-labelledby={`${id}-tab-${index}`}
              >
                {tab === name &&
                  (name === 'Overview' ? (
                    <>
                      <MetadataFacts metadata={detail.metadata} />
                      <Facts
                        rows={[
                          ['Metadata revision', detail.revision],
                          ['Normalized size', bytes(detail.normalized?.bytes)],
                          ['Representations shown', detail.representations.length],
                        ]}
                      />
                      <h3 className="h6">Provenance</h3>
                      <Provenance sources={sourcesOf(detail)} />
                      <p className="small text-body-secondary mt-3 mb-0">
                        {detail.state === 'missing'
                          ? 'The documented source is unresolved, not a zero-byte firmware image.'
                          : detail.state === 'archival'
                            ? 'The original is preserved; no verified normalized content is available.'
                            : 'Available firmware is not necessarily compatible with a component.'}
                      </p>
                    </>
                  ) : name === 'Representations' ? (
                    <>
                      {detail.representations.length === 0 && (
                        <p>No original representations are available.</p>
                      )}
                      {detail.normalized && detail.representations.length > 1 && (
                        <p className="small text-body-secondary">
                          These separately preserved representations normalize to the same content.
                          This does not establish a shared source, historical identity or compatible
                          mapping.
                        </p>
                      )}
                      {detail.representations.map(({ format, original, sources }, position) => (
                        <section
                          className="firmware-subsection"
                          key={`${original.sha256}:${format}`}
                        >
                          <h3 className="h6">
                            Representation {position + 1} · {formats[format]}
                          </h3>
                          <Facts
                            rows={[
                              ['Original size', bytes(original.bytes)],
                              [
                                'Normalized size',
                                detail.normalized ? bytes(detail.normalized.bytes) : 'Unavailable',
                              ],
                            ]}
                          />
                          <Provenance sources={sources} showEvidence />
                          <details className="small mt-2">
                            <summary>Checksums</summary>
                            <Digest label="Original SHA-256" sha={original.sha256} />
                            {detail.normalized ? (
                              <Digest label="Normalized SHA-256" sha={detail.normalized.sha256} />
                            ) : (
                              <p className="mb-0 mt-2">Normalized SHA-256 unavailable.</p>
                            )}
                          </details>
                        </section>
                      ))}
                      {detail.legacyAssetIds.length > 0 && (
                        <details className="small mt-3">
                          <summary>Legacy assets sharing an original digest</summary>
                          <p>These matches do not establish an exact route association.</p>
                          <ul>
                            {detail.legacyAssetIds.map((id) => (
                              <li key={id}>
                                <code>{id}</code>
                              </li>
                            ))}
                          </ul>
                        </details>
                      )}
                    </>
                  ) : (
                    <>
                      <h3 className="h6">Source-level ABI evidence</h3>
                      <Provenance sources={sourcesOf(detail)} showEvidence />
                      <section className="firmware-subsection">
                        <h3 className="h6">Exact recipe-route associations</h3>
                        <p className="small text-body-secondary">
                          Source evidence and matching checksums do not establish an association or
                          guest qualification.
                        </p>
                        {hardwareEnabled ? (
                          <button
                            type="button"
                            className="btn btn-outline-secondary btn-sm"
                            aria-haspopup="dialog"
                            onClick={(event) => onAssociation(event, detail, true)}
                          >
                            Check exact route associations
                          </button>
                        ) : (
                          <p className="small mb-0">Hardware configuration is not enabled.</p>
                        )}
                      </section>
                    </>
                  ))}
              </div>
            ))}
          </>
        )}
      </div>
    </aside>
  );
}

function Modal({
  title,
  children,
  busy,
  onClose,
}: {
  title: string;
  children: ReactNode;
  busy: boolean;
  onClose: () => void;
}) {
  const id = useId();
  const dialog = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  useModalDialog(dialog, heading, () => {
    if (!busy) onClose();
  });
  const containTab = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Tab') return;
    const controls = [
      ...event.currentTarget.querySelectorAll<HTMLElement>(
        'button:enabled, input:enabled, select:enabled, textarea:enabled, summary',
      ),
    ].filter((element) => {
      const closed = element.closest('details:not([open])');
      return !closed || closed.firstElementChild === element;
    });
    const first = controls[0];
    const last = controls.at(-1);
    if (
      event.shiftKey
        ? document.activeElement === first || document.activeElement === heading.current
        : document.activeElement === last
    ) {
      event.preventDefault();
      event.stopPropagation();
      (event.shiftKey ? last : first)?.focus();
    }
  };
  return createPortal(
    <div className="modal-backdrop-custom firmware-dialog-overlay">
      <div
        className="card firmware-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={id}
        ref={dialog}
        onKeyDown={containTab}
      >
        <div className="card-body">
          <header className="d-flex justify-content-between align-items-start gap-2 mb-3">
            <h2 className="h5 mb-0" id={id} ref={heading} tabIndex={-1}>
              {title}
            </h2>
            <button
              type="button"
              className="btn btn-outline-secondary btn-sm"
              aria-disabled={busy}
              onClick={() => {
                if (!busy) onClose();
              }}
            >
              Close
            </button>
          </header>
          {children}
        </div>
      </div>
    </div>,
    document.body,
  );
}

const metadataFields = [
  ['vendor', 'Vendor', 120],
  ['family', 'Family', 120],
  ['version', 'Version', 120],
] as const;

function MetadataFields({
  value,
  change,
}: {
  value: FirmwareMetadata;
  change: (metadata: FirmwareMetadata) => void;
}) {
  return (
    <div className="firmware-fields">
      <label>
        Name{' '}
        <input
          className="form-control"
          required
          maxLength={160}
          value={value.name}
          onChange={(event) => change({ ...value, name: event.target.value })}
        />
      </label>
      <label>
        Kind{' '}
        <select
          className="form-select"
          value={value.kind}
          onChange={(event) => change({ ...value, kind: firmwareKind.parse(event.target.value) })}
        >
          {firmwareKind.options.map((kind) => (
            <option key={kind} value={kind}>
              {kinds[kind]}
            </option>
          ))}
        </select>
      </label>
      {metadataFields.map(([key, label, max]) => (
        <label key={key}>
          {label}{' '}
          <input
            className="form-control"
            maxLength={max}
            value={value[key] ?? ''}
            onChange={(event) => change({ ...value, [key]: event.target.value || null })}
          />
        </label>
      ))}
      <label className="firmware-field-wide">
        Notes{' '}
        <textarea
          className="form-control"
          maxLength={512}
          rows={2}
          value={value.notes ?? ''}
          onChange={(event) => change({ ...value, notes: event.target.value || null })}
        />
      </label>
    </div>
  );
}

function validatedMetadata(draft: FirmwareMetadata) {
  return firmwareMetadata.safeParse({
    ...draft,
    vendor: draft.vendor?.trim() || null,
    family: draft.family?.trim() || null,
    version: draft.version?.trim() || null,
    notes: draft.notes?.trim() || null,
  });
}

function encodeFile(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (!(reader.result instanceof ArrayBuffer))
        return reject(new Error('Cannot read this file.'));
      const contents = new Uint8Array(reader.result);
      let binary = '';
      for (let offset = 0; offset < contents.length; offset += 8192)
        binary += String.fromCharCode(...contents.subarray(offset, offset + 8192));
      resolve(btoa(binary));
    };
    reader.onerror = () => reject(new Error('Could not read the file. Select it again and retry.'));
    reader.readAsArrayBuffer(file);
  });
}

function ImportDialog({
  onClose,
  onSaved,
}: {
  onClose: () => void;
  onSaved: (detail: Detail, message: string) => void;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [format, setFormat] = useState<UploadBody['format'] | ''>('');
  const [draft, setDraft] = useState(() => ({
    ...firmwareMetadata.parse({ name: 'Firmware' }),
    name: '',
  }));
  const [review, setReview] = useState<{ body: UploadBody; inspection: Inspection }>();
  const [busy, setBusy] = useState<'inspecting' | 'committing'>();
  const [error, setError] = useState<unknown>(null);
  const [inputError, setInputError] = useState('');
  const valid = validatedMetadata(draft);
  const filename = file && firmwareFileName.safeParse(file.name);
  const fileError =
    file &&
    (!filename?.success
      ? 'The file name is not supported. Rename the file locally and select it again.'
      : file.size === 0 || file.size > MAX_FIRMWARE_FILE_BYTES
        ? 'Choose a non-empty file of at most 512 KiB.'
        : '');
  const inspect = async () => {
    if (!file || !filename?.success || fileError || !format || busy) return;
    setReview(undefined);
    setError(null);
    setInputError('');
    setBusy('inspecting');
    let data: string;
    try {
      data = await encodeFile(file);
    } catch {
      setInputError('Could not read the file. Select it again and retry.');
      setBusy(undefined);
      return;
    }
    try {
      const body = { filename: filename.data, format, data };
      setReview({ body, inspection: await inspectLibraryFirmware(body) });
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(undefined);
    }
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!review || !valid.success || busy) return;
    setError(null);
    setBusy('committing');
    try {
      const result = await importLibraryFirmware({
        ...review.body,
        expectedOriginalSha256: review.inspection.original.sha256,
        expectedDecodedSha256: review.inspection.normalized.sha256,
        metadata: valid.data,
      });
      onSaved(result, `Import complete: ${result.metadata.name}. No component was associated.`);
    } catch (failure) {
      if (requestFailed(failure, 'firmware_inspection_changed')) {
        setReview(undefined);
        setInputError(
          'The upload no longer matches the inspection. Inspect the file again before importing.',
        );
      }
      setError(failure);
    } finally {
      setBusy(undefined);
    }
  };
  return (
    <Modal title="Import firmware" busy={!!busy} onClose={onClose}>
      <p className="small text-body-secondary">
        Inspect a local file before adding its immutable original to the private library.
      </p>
      <FormError error={error} />
      {(fileError || inputError) && (
        <p role="alert" className="text-danger">
          {fileError || inputError}
        </p>
      )}
      <form onSubmit={(event) => void submit(event)}>
        <fieldset disabled={!!busy}>
          <div className="firmware-fields">
            <label>
              Firmware file{' '}
              <input
                type="file"
                className="form-control"
                accept=".bin,.rom,.json,.json5,.hex,.ihex"
                onChange={(event) => {
                  const next = event.target.files?.[0] ?? null;
                  const ext = next?.name.match(/\.([^.]+)$/)?.[1]?.toLowerCase();
                  setFile(next);
                  setFormat(
                    ext && Object.hasOwn(uploadExtensions, ext) ? uploadExtensions[ext]! : '',
                  );
                  setDraft({ ...draft, name: next?.name ?? '' });
                  setReview(undefined);
                  setError(null);
                  setInputError('');
                }}
              />
            </label>
            <label>
              File format{' '}
              <select
                className="form-select"
                value={format}
                onChange={(event) => {
                  const next = firmwareFormat.safeParse(event.target.value);
                  setFormat(next.success ? next.data : '');
                  setReview(undefined);
                  setError(null);
                  setInputError('');
                }}
              >
                <option value="">Select format</option>
                {firmwareFormat.options.map((format) => (
                  <option key={format} value={format}>
                    {formats[format]}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <p className="form-text">
            {file ? `${bytes(file.size)} selected · ` : ''}Maximum 512 KiB.
          </p>
          <button
            type="button"
            className="btn btn-outline-primary"
            disabled={!file || !format || !!fileError}
            onClick={() => void inspect()}
          >
            {review ? 'Inspect again' : 'Inspect file'}
          </button>
          {review && (
            <section className="firmware-subsection">
              <h3 className="h6" role="status">
                Inspection: {duplicateLabels[review.inspection.duplicate]}
              </h3>
              <Facts
                rows={[
                  ['Format', formats[review.body.format]],
                  ['Original size', bytes(review.inspection.original.bytes)],
                  ['Normalized size', bytes(review.inspection.normalized.bytes)],
                ]}
              />
              <Digest label="Original SHA-256" sha={review.inspection.original.sha256} />
              <Digest label="Normalized SHA-256" sha={review.inspection.normalized.sha256} />
              {review.inspection.duplicate !== 'none' && (
                <p className="small mt-2">
                  {review.inspection.duplicate === 'same-original'
                    ? 'An exact retry does not replace existing metadata or blobs. Edit existing metadata separately.'
                    : 'The original keeps its own provenance. Matching decoded bytes do not imply route compatibility.'}
                </p>
              )}
              <h3 className="h6 mt-3">Proposed metadata</h3>
              <MetadataFields value={draft} change={setDraft} />
              {!valid.success && (
                <p className="form-text">
                  Enter a name and use single-line metadata without control characters.
                </p>
              )}
              <button type="submit" className="btn btn-primary mt-3" disabled={!valid.success}>
                Commit import
              </button>
            </section>
          )}
        </fieldset>
      </form>
      {busy && (
        <p className="small mt-3 mb-0" role="status">
          {busy === 'inspecting' ? 'Inspecting file…' : 'Committing import…'}
        </p>
      )}
    </Modal>
  );
}

function MetadataDialog({
  record,
  onClose,
  onSaved,
  onReloaded,
}: {
  record: Detail;
  onClose: () => void;
  onSaved: (detail: Detail, message: string) => void;
  onReloaded: () => void;
}) {
  const [current, setCurrent] = useState(record);
  const [baseline, setBaseline] = useState(record.metadata);
  const [draft, setDraft] = useState(record.metadata);
  const [phase, setPhase] = useState<'edit' | 'stale' | 'review'>('edit');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const valid = validatedMetadata(draft);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (phase !== 'edit' || !valid.success || busy) return;
    setError(null);
    setBusy(true);
    try {
      const result = await editLibraryFirmware(current.id, {
        revision: current.revision,
        metadata: valid.data,
      });
      onSaved(
        result,
        `Metadata saved for ${result.metadata.name}. Firmware content was not changed.`,
      );
    } catch (failure) {
      if (requestFailed(failure, 'firmware_revision_conflict')) setPhase('stale');
      setError(failure);
    } finally {
      setBusy(false);
    }
  };
  const reload = async () => {
    setError(null);
    setBusy(true);
    try {
      setCurrent(await getLibraryFirmware(record.id));
      setPhase('review');
      onReloaded();
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="Edit metadata" busy={busy} onClose={onClose}>
      <p>Metadata revision {current.revision}. This changes descriptive fields only.</p>
      <FormError error={error} />
      {phase === 'stale' && (
        <div className="alert alert-warning">
          <p>
            Another edit changed this record. Reload the current metadata before applying your
            draft.
          </p>
          <button
            type="button"
            className="btn btn-outline-secondary btn-sm"
            disabled={busy}
            onClick={() => void reload()}
          >
            Reload current metadata
          </button>
        </div>
      )}
      {phase === 'review' && (
        <div className="alert alert-info">
          <h3 className="h6">Current metadata — compare with your draft below</h3>
          <MetadataFacts metadata={current.metadata} />
          <p className="small">
            Reapplying keeps your changed fields and uses the current values for fields you did not
            edit.
          </p>
          <div className="d-flex flex-wrap gap-2">
            <button
              type="button"
              className="btn btn-outline-primary btn-sm"
              onClick={() => {
                const edits = Object.entries(draft).filter(
                  ([key, value]) => value !== baseline[key as keyof FirmwareMetadata],
                );
                setDraft({ ...current.metadata, ...Object.fromEntries(edits) });
                setBaseline(current.metadata);
                setPhase('edit');
              }}
            >
              Reapply my draft
            </button>
            <button
              type="button"
              className="btn btn-outline-secondary btn-sm"
              onClick={() => {
                setDraft(current.metadata);
                setBaseline(current.metadata);
                setPhase('edit');
              }}
            >
              Use current metadata
            </button>
          </div>
        </div>
      )}
      <form onSubmit={(event) => void submit(event)}>
        <fieldset disabled={busy || phase !== 'edit'}>
          <MetadataFields value={draft} change={setDraft} />
          {!valid.success && (
            <p className="form-text">
              Enter a name and use single-line metadata without control characters.
            </p>
          )}
          <button type="submit" className="btn btn-primary mt-3" disabled={!valid.success}>
            Save metadata
          </button>
        </fieldset>
      </form>
      {busy && (
        <p className="small mt-3 mb-0" role="status">
          Updating metadata review…
        </p>
      )}
    </Modal>
  );
}

function ScanDialog({ onClose, onCommitted }: { onClose: () => void; onCommitted: () => void }) {
  const [report, setReport] = useState<ScanReport>();
  const [phase, setPhase] = useState<'unreviewed' | 'review' | 'stale' | 'committed'>('unreviewed');
  const [busy, setBusy] = useState<'inspect' | 'commit'>();
  const [error, setError] = useState<unknown>(null);
  const validCount = report?.items.filter((row) => row.status === 'valid').length ?? 0;
  const scan = async (mode: 'inspect' | 'commit') => {
    if (busy || (mode === 'commit' && (!report || phase !== 'review' || !validCount))) return;
    setError(null);
    setBusy(mode);
    if (mode === 'inspect') setPhase('unreviewed');
    try {
      const reply = await scanLibraryFirmware(
        mode === 'inspect' ? { mode } : { mode, expectedScanSha256: report!.sha256 },
      );
      setReport(reply);
      setPhase(mode === 'inspect' ? 'review' : 'committed');
      if (mode === 'commit') onCommitted();
    } catch (failure) {
      if (requestFailed(failure, 'firmware_scan_changed')) setPhase('stale');
      setError(failure);
    } finally {
      setBusy(undefined);
    }
  };
  return (
    <Modal title="Scan firmware inbox" busy={!!busy} onClose={onClose}>
      <p>
        Inspect the configured private inbox. Committing imports only the valid subset; rejected
        files are skipped.
      </p>
      <FormError error={error} />
      {phase === 'stale' && (
        <p role="status">This report is stale. Inspect the inbox again before committing.</p>
      )}
      {phase === 'committed' && (
        <p className="alert alert-success" role="status">
          Valid subset committed. The scan report is retained below.
        </p>
      )}
      {busy && (
        <p role="status">
          {busy === 'inspect' ? 'Inspecting the inbox…' : 'Committing the inspected subset…'}
        </p>
      )}
      {report && (
        <section className="firmware-subsection">
          <h3 className="h6">Inbox report</h3>
          <p className="small">
            {validCount} valid · {report.items.length - validCount} rejected
          </p>
          {report.items.length ? (
            <ul className="list-unstyled firmware-sources">
              {report.items.map((row) => (
                <li key={row.filename}>
                  <strong>{row.filename}</strong>
                  {row.status === 'valid' ? (
                    <span className="d-block small">
                      {duplicateLabels[row.inspection.duplicate]} ·{' '}
                      {bytes(row.inspection.normalized.bytes)} normalized
                    </span>
                  ) : (
                    <span className="d-block small">Rejected: {row.reason}</span>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p>No files were found in the inbox.</p>
          )}
          <details className="small">
            <summary>Snapshot checksum</summary>
            <Digest label="Scan SHA-256" sha={report.sha256} />
          </details>
        </section>
      )}
      <div className="d-flex gap-2 flex-wrap mt-3">
        <button
          type="button"
          className="btn btn-outline-primary"
          disabled={!!busy}
          onClick={() => void scan('inspect')}
        >
          {report ? 'Inspect inbox again' : 'Inspect inbox'}
        </button>
        <button
          type="button"
          className="btn btn-primary"
          disabled={!!busy || phase !== 'review' || validCount === 0}
          onClick={() => void scan('commit')}
        >
          Commit valid subset
        </button>
      </div>
    </Modal>
  );
}

function associationCandidates(record: Detail) {
  if (record.state !== 'available' || !record.normalized) return [];
  return record.representations.flatMap(({ format, original, sources }, index) => {
    const parsed = firmwareSelection.safeParse({
      assetId: record.id,
      originalSha256: original.sha256,
      format,
    });
    return parsed.success
      ? [{ value: parsed.data, original, source: sources[0]?.label, index }]
      : [];
  });
}

function routeLabel(route: Route) {
  const component = route.component;
  const name =
    component.type === 'video'
      ? `${component.model.toUpperCase()} display`
      : component.type === 'rom'
        ? routeRoles[component.role]
        : component.type;
  const role = routeRoles[route.role];
  return `${name === role ? role : `${name} · ${role}`} · ${bytes(route.bytes)}`;
}

function routeFacts({ component, route }: Route): [string, ReactNode][] {
  const rows: [string, ReactNode][] = [['Component', <code>{component.id}</code>]];
  if (component.type === 'rom') {
    rows.push([
      'Mapped address',
      <code>{`0x${component.address.toString(16).toUpperCase()}`}</code>,
    ]);
    if (component.aliases.length)
      rows.push([
        'Address aliases',
        component.aliases.map((address) => `0x${address.toString(16).toUpperCase()}`).join(', '),
      ]);
  }
  rows.push(['Route identity', <code>{route}</code>]);
  return rows;
}

function ExistingChoices({
  choices,
  record,
}: {
  choices: Awaited<ReturnType<typeof hardwareFirmwareChoicesForRoute>>;
  record: Detail;
}) {
  return (
    <>
      {(
        [
          ['Built-in', choices.builtIn],
          ['Administrator-associated', choices.approved],
        ] as const
      ).map(([label, values]) => (
        <div key={label} className="mt-2">
          <h4 className="h6">{label}</h4>
          {values.length === 0 ? (
            <p className="small text-body-secondary mb-0">None returned for this route.</p>
          ) : (
            <ul className="small mb-0">
              {values.map((choice, index) => {
                const current =
                  choice.assetId === record.id &&
                  record.representations.some(
                    ({ format, original }) =>
                      format === choice.format && original.sha256 === choice.originalSha256,
                  );
                return (
                  <li key={`${choice.assetId}:${fileIdentity(choice)}`}>
                    {current
                      ? `${record.metadata.name} (this record)`
                      : `Representation ${index + 1}`}{' '}
                    · {formats[choice.format]}
                    <details>
                      <summary>Technical identity</summary>
                      <Digest label="Original SHA-256" sha={choice.originalSha256} />
                      <code>{choice.assetId}</code>
                    </details>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      ))}
    </>
  );
}

function useExactRouteChoices(recipeId?: string, revision?: number, route?: string) {
  const load = useCallback(
    (signal: AbortSignal) => hardwareFirmwareChoicesForRoute(recipeId!, revision!, route!, signal),
    [recipeId, revision, route],
  );
  return useRead(recipeId && revision && route ? load : null);
}

function AssociationDialog({
  record,
  lookup,
  onClose,
  onAssociated,
}: {
  record: Detail;
  lookup: boolean;
  onClose: () => void;
  onAssociated: () => void;
}) {
  const catalog = useRead(hardwareComponentCatalog);
  const [recipeKey, setRecipeKey] = useState('');
  const [routeKey, setRouteKey] = useState('');
  const [representation, setRepresentation] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState('');
  const [error, setError] = useState<unknown>(null);
  const candidates = associationCandidates(record);
  const selection = candidates.find(({ value }) => fileIdentity(value) === representation);
  const recipe = catalog.data?.recipes.find(
    ({ recipe }) => `${recipe.id}:${recipe.revision}` === recipeKey,
  );
  const routes =
    recipe?.firmwareRoutes.filter(({ bytes }) => lookup || bytes === record.normalized?.bytes) ??
    [];
  const route = routes.find(({ route }) => route === routeKey);
  const choices = useExactRouteChoices(recipe?.recipe.id, recipe?.recipe.revision, route?.route);
  const existing =
    !!selection &&
    choices.data?.approved.some(
      (choice) =>
        choice.assetId === selection.value.assetId && fileIdentity(choice) === representation,
    );
  const ready =
    !lookup && !!recipe && !!route && !!selection && !!choices.data && confirmed && !existing;
  const reset = () => {
    setConfirmed(false);
    setSaved('');
    setError(null);
  };
  const associate = async (event: FormEvent) => {
    event.preventDefault();
    if (!ready || busy) return;
    setError(null);
    setBusy(true);
    try {
      await associateHardwareFirmware({
        ...selection.value,
        recipe: recipe.recipe,
        route: route.route,
      });
      setSaved(`Association saved for ${recipe.label}: ${routeRoles[route.role]}.`);
      setConfirmed(false);
      choices.retry();
      onAssociated();
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title={lookup ? 'Exact route associations' : 'Associate to component'}
      busy={busy}
      onClose={onClose}
    >
      <p className="small text-body-secondary">
        {lookup
          ? 'Look up built-in and administrator-associated originals for one exact recipe route.'
          : 'Choose a known mapping for this verified normalized size. Size and equivalent bytes alone do not prove compatibility.'}{' '}
        An association does not establish guest qualification.
      </p>
      <FormError error={error} />
      {saved && (
        <p role="status" className="alert alert-success">
          {saved}
        </p>
      )}
      {catalog.loading && <p role="status">Loading board recipes…</p>}
      <LoadError error={catalog.error} retry={catalog.retry} action="Retry board recipes" />
      {catalog.data && (
        <form onSubmit={(event) => void associate(event)}>
          <fieldset disabled={busy}>
            <div className="firmware-fields">
              <label>
                Board recipe{' '}
                <select
                  className="form-select"
                  value={recipeKey}
                  onChange={(event) => {
                    setRecipeKey(event.target.value);
                    setRouteKey('');
                    reset();
                  }}
                >
                  <option value="">Select a board recipe</option>
                  {catalog.data.recipes.map(({ recipe, label, board, family }) => {
                    const key = `${recipe.id}:${recipe.revision}`;
                    return (
                      <option key={key} value={key}>
                        {label} · {board} · {family} · revision {recipe.revision}
                      </option>
                    );
                  })}
                </select>
              </label>
              <label>
                Firmware route{' '}
                <select
                  className="form-select"
                  value={routeKey}
                  disabled={!routes.length}
                  onChange={(event) => {
                    setRouteKey(event.target.value);
                    reset();
                  }}
                >
                  <option value="">Select a firmware route</option>
                  {routes.map((route, index) => (
                    <option key={route.route} value={route.route}>
                      {routeLabel(route)} · route {index + 1}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            {catalog.data.recipes.length === 0 && (
              <p className="form-text">No board recipes were returned.</p>
            )}
            {recipe && !routes.length && (
              <p className="form-text">
                No known routes for this {lookup ? 'recipe' : 'recipe match the normalized size'}.
              </p>
            )}
            {choices.loading && (
              <p className="mt-2" role="status">
                Loading exact route representations…
              </p>
            )}
            <LoadError error={choices.error} retry={choices.retry} action="Retry route lookup" />
            {choices.data && (
              <section className="firmware-subsection">
                <h3 className="h6">{route && routeLabel(route)}</h3>
                {route && (
                  <details className="small">
                    <summary>Exact mapping details</summary>
                    <Facts rows={routeFacts(route)} />
                  </details>
                )}
                <ExistingChoices choices={choices.data} record={record} />
              </section>
            )}
            {!lookup && route && (
              <div className="firmware-subsection">
                <label className="d-block">
                  Verified original representation
                  <select
                    className="form-select"
                    value={representation}
                    onChange={(event) => {
                      setRepresentation(event.target.value);
                      reset();
                    }}
                  >
                    <option value="">Select the exact original</option>
                    {candidates.map(({ value, original, source, index }) => (
                      <option key={fileIdentity(value)} value={fileIdentity(value)}>
                        {`Representation ${index + 1} · ${formats[value.format]} · ${bytes(original.bytes)}${source ? ` · ${source}` : ''}`}
                      </option>
                    ))}
                  </select>
                </label>
                {selection && (
                  <details className="small mt-2">
                    <summary>Selected original identity</summary>
                    <Digest
                      key={selection.original.sha256}
                      label="Original SHA-256"
                      sha={selection.original.sha256}
                    />
                  </details>
                )}
                {existing && (
                  <p className="small mt-2 mb-0">
                    This exact original already has an administrator association on this route.
                  </p>
                )}
                <label className="d-flex gap-2 align-items-start mt-3">
                  <input
                    type="checkbox"
                    className="form-check-input flex-shrink-0"
                    checked={confirmed}
                    onChange={(event) => setConfirmed(event.target.checked)}
                    disabled={!selection || !choices.data || existing}
                  />
                  I confirm this exact original is compatible with the selected recipe route for
                  private use.
                </label>
                <button type="submit" className="btn btn-primary mt-3" disabled={!ready}>
                  Save route association
                </button>
              </div>
            )}
          </fieldset>
        </form>
      )}
      {busy && (
        <p role="status" className="small mt-3 mb-0">
          Saving association…
        </p>
      )}
    </Modal>
  );
}

type EvidenceByRecord = Record<string, Evidence[] | null>;

async function loadPageEvidence(items: FirmwareRecord[], signal: AbortSignal) {
  const result: EvidenceByRecord = {};
  // The list does not return source data. Bound detail lookups to this cursor page and four at a time.
  for (let offset = 0; offset < items.length && !signal.aborted; offset += 4) {
    await Promise.all(
      items.slice(offset, offset + 4).map(async ({ id }) => {
        try {
          const detail = await getLibraryFirmware(id, signal);
          result[id] = [
            ...new Set(sourcesOf(detail).map(({ runtimeEvidence }) => runtimeEvidence)),
          ];
        } catch {
          result[id] = null;
        }
      }),
    );
  }
  return result;
}

type Dialog =
  { kind: 'import' | 'scan' } | { kind: 'metadata' | 'associate' | 'lookup'; record: Detail };

export function FirmwareLibraryPage({
  hardwareConfigurationEnabled = false,
}: {
  hardwareConfigurationEnabled?: boolean;
}) {
  const [filters, setFilters] = useState<Filters>({});
  const [trail, setTrail] = useState<string[]>([]);
  const [evidence, setEvidence] = useState<Evidence | ''>('');
  const [selectedId, select] = useState<string>();
  const [pinnedRecord, pinRecord] = useState<Detail>();
  const [tab, setTab] = useState<Tab>('Overview');
  const [dialog, setDialog] = useState<Dialog>();
  const [notice, setNotice] = useState<{ text: string; record?: Detail }>();
  const opener = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const inspectionPanel = useRef<HTMLElement>(null);
  const resultsPanel = useRef<HTMLElement>(null);
  const needsFocus = useRef(false);
  const after = trail.at(-1);
  const listRead = useCallback(
    (signal: AbortSignal) => listLibraryFirmware({ ...filters, after }, signal),
    [filters, after],
  );
  const list = useRead(listRead);
  const pageItems = list.data?.items;
  const evidenceRead = useCallback(
    (signal: AbortSignal) => loadPageEvidence(pageItems ?? [], signal),
    [pageItems],
  );
  const pageEvidence = useRead(evidence && pageItems ? evidenceRead : null);
  const items = evidence
    ? pageItems?.filter(({ id }) => pageEvidence.data?.[id]?.includes(evidence))
    : pageItems;
  const selected = items?.find(({ id }) => id === selectedId) ?? items?.[0];
  const id = pinnedRecord?.id ?? selected?.id;
  const detailRead = useCallback((signal: AbortSignal) => getLibraryFirmware(id!, signal), [id]);
  const inspector = useRead(id ? detailRead : null);
  const displayed = inspector.data ?? (inspector.loading ? pinnedRecord : undefined);

  useEffect(() => {
    if (!dialog && needsFocus.current) {
      const target = opener.current;
      if (target?.isConnected && !target.disabled) target.focus();
      else heading.current?.focus();
      needsFocus.current = false;
    }
  }, [dialog]);

  const setFilter = (patch: Filters) => {
    setFilters((previous) => ({ ...previous, ...patch }));
    setTrail([]);
    pinRecord(undefined);
  };
  const applyFilters = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const value = (key: string) => String(form.get(key) ?? '').trim() || undefined;
    setFilter({ search: value('search'), vendor: value('vendor'), family: value('family') });
  };
  const open = (event: MouseEvent<HTMLButtonElement>, next: Dialog) => {
    opener.current = event.currentTarget;
    setDialog(next);
  };
  const close = () => {
    needsFocus.current = true;
    setDialog(undefined);
  };
  const refresh = () => {
    list.retry();
    inspector.retry();
  };
  const saved = (record: Detail, text: string) => {
    select(record.id);
    pinRecord(record);
    setNotice({ text, record });
    close();
    refresh();
  };
  const unmatched =
    notice?.record &&
    list.data &&
    !pageEvidence.loading &&
    !items?.some(({ id }) => id === notice.record?.id);
  const evidenceFailures = Object.values(pageEvidence.data ?? {}).some((value) => value === null);
  const inspectRow = (id: string) => {
    pinRecord(undefined);
    select(id);
  };

  return (
    <>
      <div className="firmware-library" inert={!!dialog}>
        <header className="d-flex flex-wrap justify-content-between align-items-start gap-3 mb-3">
          <div>
            <h1 className="h3 mb-1" ref={heading} tabIndex={-1}>
              Firmware library
            </h1>
            <p className="text-body-secondary mb-0">
              Manage private firmware, original representations and source evidence.
            </p>
          </div>
          <div className="d-flex flex-wrap gap-2">
            <button
              type="button"
              className="btn btn-outline-secondary"
              aria-haspopup="dialog"
              onClick={(event) => open(event, { kind: 'scan' })}
            >
              <ScanLine size={16} aria-hidden="true" /> Scan inbox
            </button>
            <button
              type="button"
              className="btn btn-primary"
              aria-haspopup="dialog"
              onClick={(event) => open(event, { kind: 'import' })}
            >
              <Upload size={16} aria-hidden="true" /> Import firmware
            </button>
          </div>
        </header>
        {notice && (
          <div className="alert alert-success" role="status">
            {notice.text}
            {unmatched &&
              (pinnedRecord
                ? ' The saved record remains open in the inspector but is not on the current results page.'
                : ' The saved record is not on the current results page.')}
          </div>
        )}
        <div className="d-flex flex-wrap gap-2 mb-3" role="group" aria-label="Firmware kind">
          {(['', ...firmwareKind.options] as const).map((kind) => (
            <button
              type="button"
              className="btn btn-outline-secondary btn-sm firmware-kind"
              key={kind}
              aria-pressed={(filters.kind ?? '') === kind}
              onClick={() => setFilter({ kind: kind || undefined })}
            >
              {kind ? kinds[kind] : 'All types'}
            </button>
          ))}
        </div>
        <form className="firmware-filters mb-2" onSubmit={applyFilters}>
          <label>
            Search{' '}
            <input
              name="search"
              type="search"
              maxLength={120}
              className="form-control"
              placeholder="Name, vendor, version…"
            />
          </label>
          <label>
            Vendor{' '}
            <input
              name="vendor"
              maxLength={120}
              className="form-control"
              placeholder="Exact vendor"
            />
          </label>
          <label>
            Family{' '}
            <input
              name="family"
              maxLength={120}
              className="form-control"
              placeholder="Exact family"
            />
          </label>
          <label>
            Availability{' '}
            <select
              className="form-select"
              value={filters.state ?? ''}
              onChange={(event) => {
                const next = firmwareAvailability.safeParse(event.target.value);
                setFilter({ state: next.success ? next.data : undefined });
              }}
            >
              <option value="">All states</option>
              {firmwareAvailability.options.map((state) => (
                <option key={state} value={state}>
                  {states[state]}
                </option>
              ))}
            </select>
          </label>
          <label>
            Source evidence{' '}
            <select
              className="form-select"
              value={evidence}
              onChange={(event) => {
                const next = firmwareRuntimeEvidence.safeParse(event.target.value);
                setEvidence(next.success ? next.data : '');
                pinRecord(undefined);
              }}
            >
              <option value="">All evidence</option>
              {firmwareRuntimeEvidence.options.map((key) => (
                <option key={key} value={key}>
                  {evidenceLabels[key]}
                </option>
              ))}
            </select>
          </label>
          <button type="submit" className="btn btn-outline-secondary">
            Apply search filters
          </button>
        </form>
        <p className="small text-body-secondary">
          Source evidence is filtered on this page only. Next and Previous browse the server
          results.
        </p>
        <div className="firmware-split">
          <section
            className="card firmware-results"
            aria-label="Firmware results"
            tabIndex={-1}
            ref={resultsPanel}
          >
            {list.loading && (
              <p className="p-3 mb-0" role="status">
                Loading firmware records…
              </p>
            )}
            {list.error != null && (
              <div className="p-3">
                <LoadError error={list.error} retry={list.retry} action="Retry firmware list" />
              </div>
            )}
            {pageEvidence.loading && (
              <p className="p-3 mb-0" role="status">
                Checking source evidence for this page…
              </p>
            )}
            {evidenceFailures && (
              <div className="alert alert-warning m-2" role="alert">
                Some source evidence could not be loaded. Only confirmed matches are shown.{' '}
                <button
                  type="button"
                  className="btn btn-outline-secondary btn-sm"
                  onClick={pageEvidence.retry}
                >
                  Retry source evidence
                </button>
              </div>
            )}
            {list.data &&
              !pageEvidence.loading &&
              (items?.length ? (
                <table className="table table-hover align-middle mb-0 firmware-table" role="table">
                  <thead>
                    <tr role="row">
                      {[
                        'Firmware',
                        'Kind',
                        'Version',
                        'Size',
                        'Availability',
                        'Source evidence',
                      ].map((label) => (
                        <th key={label} scope="col" role="columnheader">
                          {label}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody role="rowgroup">
                    {items.map((item) => {
                      const active = item.id === id;
                      const known =
                        pageEvidence.data?.[item.id] ??
                        (active && displayed
                          ? [
                              ...new Set(
                                sourcesOf(displayed).map((source) => source.runtimeEvidence),
                              ),
                            ]
                          : undefined);
                      return (
                        <tr
                          role="row"
                          key={item.id}
                          className={active ? 'firmware-selected' : undefined}
                          onClick={() => inspectRow(item.id)}
                        >
                          <td role="cell">
                            <button
                              type="button"
                              className="firmware-row-button"
                              aria-label={`Inspect ${item.metadata.name}`}
                              aria-pressed={active}
                              onClick={(event) => {
                                event.stopPropagation();
                                inspectRow(item.id);
                                if (event.detail === 0) inspectionPanel.current?.focus();
                              }}
                            >
                              {item.metadata.name}
                            </button>
                            <div className="small text-body-secondary">
                              {[item.metadata.vendor, item.metadata.family]
                                .filter(Boolean)
                                .join(' · ')}
                            </div>
                          </td>
                          <td role="cell">
                            <span className="firmware-mobile-label">Kind</span>
                            {kinds[item.metadata.kind]}
                          </td>
                          <td role="cell">
                            <span className="firmware-mobile-label">Version</span>
                            {item.metadata.version ?? '—'}
                          </td>
                          <td role="cell">
                            <span className="firmware-mobile-label">Size</span>
                            {bytes(item.normalized?.bytes)}
                          </td>
                          <td role="cell">
                            <span className="firmware-mobile-label">Availability</span>
                            <Availability state={item.state} />
                          </td>
                          <td role="cell" className="small">
                            <span className="firmware-mobile-label">Source evidence</span>
                            {known
                              ? known.map((key) => evidenceLabels[key]).join(' · ') ||
                                'None recorded'
                              : 'See inspector'}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              ) : (
                <p className="p-3 mb-0">
                  {evidence
                    ? 'No confirmed evidence matches on this page.'
                    : 'No firmware records match the filters.'}
                </p>
              ))}
            <footer className="card-footer d-flex justify-content-between align-items-center flex-wrap gap-2">
              <span className="small text-body-secondary" role="status">
                {list.data
                  ? `Page ${trail.length + 1}${!pageEvidence.loading ? ` · ${items?.length ?? 0} shown` : ''}`
                  : ''}
              </span>
              <div className="d-flex gap-2">
                <button
                  type="button"
                  className="btn btn-outline-secondary btn-sm"
                  disabled={trail.length === 0 || list.loading}
                  onClick={(event) => {
                    if (event.detail === 0) resultsPanel.current?.focus();
                    pinRecord(undefined);
                    setTrail((previous) => previous.slice(0, -1));
                  }}
                >
                  <ChevronLeft size={16} aria-hidden="true" /> Previous
                </button>
                <button
                  type="button"
                  className="btn btn-outline-secondary btn-sm"
                  disabled={!list.data?.next}
                  onClick={(event) => {
                    const cursor = list.data?.next;
                    if (!cursor) return;
                    if (event.detail === 0) resultsPanel.current?.focus();
                    pinRecord(undefined);
                    setTrail((previous) => [...previous, cursor]);
                  }}
                >
                  Next <ChevronRight size={16} aria-hidden="true" />
                </button>
              </div>
            </footer>
          </section>
          <Inspector
            detail={displayed}
            loading={inspector.loading}
            error={inspector.error}
            retry={inspector.retry}
            tab={tab}
            setTab={setTab}
            hardwareEnabled={hardwareConfigurationEnabled}
            panel={inspectionPanel}
            onEdit={(event, record) => open(event, { kind: 'metadata', record })}
            onAssociation={(event, record, lookup) =>
              open(event, { kind: lookup ? 'lookup' : 'associate', record })
            }
          />
        </div>
      </div>
      {dialog?.kind === 'import' && <ImportDialog onClose={close} onSaved={saved} />}
      {dialog?.kind === 'metadata' && (
        <MetadataDialog
          record={dialog.record}
          onClose={close}
          onSaved={saved}
          onReloaded={refresh}
        />
      )}
      {dialog?.kind === 'scan' && (
        <ScanDialog
          onClose={close}
          onCommitted={() => {
            setNotice({ text: 'The valid inbox subset was committed.' });
            refresh();
          }}
        />
      )}
      {(dialog?.kind === 'associate' || dialog?.kind === 'lookup') && (
        <AssociationDialog
          record={dialog.record}
          lookup={dialog.kind === 'lookup'}
          onClose={close}
          onAssociated={() =>
            setNotice({
              text: 'Exact firmware association saved. Guest qualification was not changed.',
            })
          }
        />
      )}
    </>
  );
}
