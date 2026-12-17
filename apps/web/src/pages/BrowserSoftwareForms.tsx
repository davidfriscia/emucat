import {
  BROWSER_SOFTWARE_MAX_BATCH_BYTES,
  BROWSER_SOFTWARE_MAX_BATCH_FILES,
  BROWSER_SOFTWARE_MAX_IMAGE_BYTES,
  BROWSER_OPTICAL_MAX_BYTES,
  validBrowserOpticalRead,
  browserSoftwareGeometrySchema,
  browserSoftwareImportSchema,
  saveBrowserSoftwareRecordSchema,
  type BrowserSoftwareGeometry,
  type BrowserSoftwareImport,
  type BrowserSoftwareImportResult,
  type BrowserSoftwareKind,
  type BrowserSoftwareRecord,
  type SaveBrowserSoftwareRecord,
} from '@emucat/contracts';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { ZodError } from 'zod';
import { ApiRequestError, uploadBrowserOpticalImage } from '../api';
import { FormError } from '../components/States';

interface Field {
  key: string;
  label: string;
  kind?: 'number' | 'textarea';
}

const fields: Record<BrowserSoftwareKind, Field[]> = {
  title: [
    { key: 'publisher', label: 'Publisher' },
    { key: 'developer', label: 'Developer' },
    { key: 'category', label: 'Category' },
    { key: 'year', label: 'Year', kind: 'number' },
    { key: 'description', label: 'Description', kind: 'textarea' },
    { key: 'requirements', label: 'Requirements', kind: 'textarea' },
    { key: 'licenseNotes', label: 'License notes (optional)', kind: 'textarea' },
    { key: 'tags', label: 'Tags (comma separated)' },
  ],
  release: [
    { key: 'version', label: 'Version' },
    { key: 'year', label: 'Year', kind: 'number' },
    { key: 'description', label: 'Description', kind: 'textarea' },
  ],
  distribution: [
    { key: 'edition', label: 'Edition' },
    { key: 'language', label: 'Language' },
    { key: 'platform', label: 'Platform' },
    { key: 'distributionFormat', label: 'Distribution format' },
    { key: 'licenseNotes', label: 'License notes (optional)', kind: 'textarea' },
  ],
  set: [{ key: 'description', label: 'Description', kind: 'textarea' }],
  image: [
    { key: 'originalFilename', label: 'Repository filename (changing it renames the file)' },
    { key: 'provenance', label: 'Provenance (optional)', kind: 'textarea' },
    { key: 'licenseNotes', label: 'License notes (optional)', kind: 'textarea' },
  ],
};

const geometryFields = [
  ['cylinders', 'Cylinders'],
  ['heads', 'Heads'],
  ['sectorsPerTrack', 'Sectors per track'],
  ['bytesPerSector', 'Bytes per sector'],
] as const;

function SoftwareFormError({ error }: { error: unknown }) {
  if (error instanceof ZodError) {
    return (
      <div className="alert alert-danger" role="alert">
        Check the software details:
        <ul className="mb-0">
          {error.issues.map(({ path, message }, index) => (
            <li key={index}>
              {path.join('.')}: {message}
            </li>
          ))}
        </ul>
      </div>
    );
  }
  return error instanceof Error && !(error instanceof ApiRequestError) ? (
    <div className="alert alert-danger" role="alert">
      {error.message}
    </div>
  ) : (
    <FormError error={error} />
  );
}

function geometryOf(form: FormData): BrowserSoftwareGeometry | null {
  if (!geometryFields.some(([key]) => form.get(key))) return null;
  return browserSoftwareGeometrySchema.parse(
    Object.fromEntries(geometryFields.map(([key]) => [key, Number(form.get(key))])),
  );
}

function GeometryInputs({ initial }: { initial?: BrowserSoftwareGeometry | null | undefined }) {
  return (
    <fieldset className="mt-2">
      <legend className="fs-6">Exact geometry</legend>
      <div className="row g-2">
        {geometryFields.map(([key, label]) => (
          <label key={key} className="col-6 col-md-3">
            {label}
            <input
              className="form-control"
              name={key}
              type="number"
              min={1}
              defaultValue={initial?.[key]}
            />
          </label>
        ))}
      </div>
      <div className="form-text">
        RAW requires all four values. Drive A/B supports 40 × 2 × 9 × 512 and 80 × 2 × 15 × 512.
      </div>
    </fieldset>
  );
}

export function SoftwareRecordEditor({
  kind,
  parentId,
  current,
  parent,
  onSave,
  onCancel,
}: {
  kind: BrowserSoftwareKind;
  parentId: string | null;
  current: BrowserSoftwareRecord | null;
  parent: BrowserSoftwareRecord | null;
  onSave: (input: SaveBrowserSoftwareRecord) => Promise<void>;
  onCancel: () => void;
}) {
  const formId = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const currentMeta: Record<string, unknown> = current?.metadata ?? {};
  const imageMeta = current?.kind === 'image' ? current.metadata : null;
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setError(null);
    setBusy(true);
    try {
      const metadata = Object.fromEntries(
        fields[kind].flatMap(({ key, kind }) => {
          const value = String(form.get(key) ?? '').trim();
          return value
            ? [
                [
                  key,
                  key === 'tags'
                    ? value
                        .split(',')
                        .map((part) => part.trim())
                        .filter(Boolean)
                    : kind === 'number'
                      ? Number(value)
                      : value,
                ],
              ]
            : [];
        }),
      );
      if (imageMeta)
        Object.assign(metadata, {
          format: imageMeta.format,
          mediaKind: imageMeta.mediaKind,
          geometry: form.has('cylinders') ? geometryOf(form) : imageMeta.geometry,
          ...(form.get('bootable') ? { bootable: form.get('bootable') === 'yes' } : {}),
        });
      await onSave(
        saveBrowserSoftwareRecordSchema.parse({
          kind,
          parentId,
          name: form.get('name'),
          status: current?.status === 'retired' ? 'retired' : 'published',
          metadata,
          ...(current ? { id: current.id, revision: current.revision } : {}),
        }),
      );
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="card card-body mb-3" onSubmit={(event) => void submit(event)}>
      <h2 className="h5">
        {current ? 'Edit' : 'New'}{' '}
        {kind === 'title' ? 'collection' : kind === 'image' ? 'media item' : kind}
        {parent ? ` in ${parent.name}` : ''}
      </h2>
      <SoftwareFormError error={error} />
      <fieldset disabled={busy}>
        <div className="row g-2">
          <label className="col-md-8">
            {imageMeta ? 'Display name' : 'Name (changing it renames the directory)'}
            <input
              className="form-control"
              name="name"
              required
              maxLength={160}
              defaultValue={current?.name}
            />
          </label>
          {fields[kind].map(({ key, label, kind }) => {
            const raw = currentMeta[key];
            const initial = Array.isArray(raw)
              ? raw.join(', ')
              : typeof raw === 'number' || typeof raw === 'string'
                ? raw
                : '';
            return (
              <div className={kind === 'textarea' ? 'col-12' : 'col-md-6'} key={key}>
                <label htmlFor={`${formId}-${key}`}>{label}</label>
                {kind === 'textarea' ? (
                  <textarea
                    className="form-control"
                    id={`${formId}-${key}`}
                    name={key}
                    defaultValue={initial}
                    maxLength={2000}
                  />
                ) : (
                  <input
                    className="form-control"
                    id={`${formId}-${key}`}
                    name={key}
                    type={kind ?? 'text'}
                    defaultValue={initial}
                    maxLength={key === 'originalFilename' ? 160 : key === 'tags' ? 2000 : 120}
                    min={kind === 'number' ? 1900 : undefined}
                    max={kind === 'number' ? 2200 : undefined}
                  />
                )}
              </div>
            );
          })}
          {imageMeta && (
            <>
              <label className="col-md-4">
                Format
                <input className="form-control" readOnly value={imageMeta.format} />
              </label>
              <label className="col-md-4">
                Media kind
                <input className="form-control" readOnly value={imageMeta.mediaKind} />
              </label>
              <label className="col-md-4">
                Verified bootable
                <select
                  className="form-select"
                  name="bootable"
                  defaultValue={
                    imageMeta.bootable === undefined ? '' : imageMeta.bootable ? 'yes' : 'no'
                  }
                >
                  <option value="">Not checked</option>
                  <option value="yes">Yes</option>
                  <option value="no">No</option>
                </select>
              </label>
              {current?.kind === 'image' &&
                current.location?.availability === 'available' &&
                imageMeta.format === 'raw' &&
                imageMeta.mediaKind === 'floppy' && (
                  <details className="col-12">
                    <summary>Advanced geometry override</summary>
                    <p className="small text-body-secondary">
                      Geometry must match the exact file size and does not change drive
                      compatibility.
                    </p>
                    <GeometryInputs initial={imageMeta.geometry} />
                  </details>
                )}
            </>
          )}
        </div>
        <div className="d-flex gap-2 mt-3">
          <button className="btn btn-primary" type="submit">
            Save
          </button>
          <button className="btn btn-outline-secondary" type="button" onClick={onCancel}>
            Cancel
          </button>
        </div>
      </fieldset>
    </form>
  );
}

async function filePayload(file: File) {
  const bytes = await file.arrayBuffer();
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const sha256 = Array.from(new Uint8Array(digest), (value) =>
    value.toString(16).padStart(2, '0'),
  ).join('');
  const data = new Uint8Array(bytes);
  const chunks: string[] = [];
  for (let offset = 0; offset < data.length; offset += 16_384) {
    chunks.push(String.fromCharCode(...data.subarray(offset, offset + 16_384)));
  }
  return { base64: btoa(chunks.join('')), sha256 };
}

const conflictMessages = {
  duplicate_name: 'A file or catalog entry already uses this repository path.',
  digest_mismatch: 'The file digest does not match the upload.',
  invalid_bytes: 'The file is empty, misencoded, or too large.',
  invalid_geometry: 'Geometry does not match the exact file size.',
  invalid_format: 'The file does not match its declared format or media kind.',
};

function OpticalImportForm({
  set,
  onDone,
  onCancel,
}: {
  set: Extract<BrowserSoftwareRecord, { kind: 'set' }>;
  onDone: () => void;
  onCancel: () => void;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [sent, setSent] = useState<number | null>(null);
  const [error, setError] = useState<unknown>(null);
  const running = useRef<AbortController | null>(null);
  useEffect(() => () => running.current?.abort(), []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!file || running.current) return;
    if (!validBrowserOpticalRead(file.size, 0, 2048)) {
      setError(new Error('Choose a data image with 2,048-byte sectors within the ISO size limit.'));
      return;
    }
    const form = new FormData(event.currentTarget);
    const controller = new AbortController();
    running.current = controller;
    setError(null);
    setSent(0);
    try {
      await uploadBrowserOpticalImage(
        set,
        file,
        String(form.get('provenance') ?? ''),
        controller.signal,
        setSent,
      );
      if (!controller.signal.aborted) onDone();
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure);
    } finally {
      running.current = null;
      if (!controller.signal.aborted) setSent(null);
    }
  }

  return (
    <form className="card card-body mb-3" onSubmit={(event) => void submit(event)}>
      <h2 className="h5">Upload CD-ROM ISO to {set.name}</h2>
      <p>
        Data images up to {BROWSER_OPTICAL_MAX_BYTES / 1024 ** 3} GiB. Content is verified before
        publication.
      </p>
      <SoftwareFormError error={error} />
      <fieldset disabled={sent !== null}>
        <label className="form-label d-block">
          CD-ROM image
          <input
            className="form-control"
            type="file"
            required
            onChange={(event) => setFile(event.target.files?.[0] ?? null)}
          />
        </label>
        <label className="form-label d-block">
          Provenance (optional)
          <input className="form-control" name="provenance" maxLength={2000} />
        </label>
        <button type="submit" className="btn btn-primary" disabled={!file}>
          Upload ISO
        </button>
      </fieldset>
      {sent !== null && file && (
        <progress aria-label="ISO upload progress" value={sent} max={file.size} />
      )}
      <button
        type="button"
        className="btn btn-outline-secondary align-self-start mt-2"
        onClick={onCancel}
      >
        Cancel
      </button>
    </form>
  );
}

export function SoftwareImportForm({
  set,
  onImport,
  onDone,
  onCancel,
}: {
  set: Extract<BrowserSoftwareRecord, { kind: 'set' }> | null;
  onImport: (input: BrowserSoftwareImport) => Promise<BrowserSoftwareImportResult>;
  onDone: () => void;
  onCancel: () => void;
}) {
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [prepared, prepare] = useState<BrowserSoftwareImport | null>(null);
  const [report, setReport] = useState<BrowserSoftwareImportResult | null>(null);
  const [newCollection, setNewCollection] = useState(false);
  const [useOptical, setUseOptical] = useState(false);
  const invalidate = () => {
    prepare(null);
    setReport(null);
  };

  const preview = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    invalidate();
    try {
      const form = new FormData(event.currentTarget);
      const collectionRecord = (kind: string, fallback: string) => ({
        name: String(form.get(`collection-${kind}`) ?? '').trim() || fallback,
        status: 'published',
        metadata: {},
      });
      const images = await Promise.all(
        files.map(async (file, index) => {
          const value = (key: string) => String(form.get(`${index}-${key}`) ?? '').trim();
          return {
            name: value('name'),
            status: 'published',
            label: value('label') || null,
            metadata: {
              originalFilename: file.name,
              mediaKind: 'other',
              format: 'other',
              geometry: null,
              ...(value('provenance') ? { provenance: value('provenance') } : {}),
              ...(value('licenseNotes') ? { licenseNotes: value('licenseNotes') } : {}),
              ...(value('bootable') ? { bootable: value('bootable') === 'yes' } : {}),
            },
            ...(await filePayload(file)),
          };
        }),
      );
      const input = browserSoftwareImportSchema.parse({
        mode: 'preview',
        images,
        ...(set ? { setId: set.id, revision: set.revision } : {}),
        ...(newCollection
          ? {
              collection: {
                title: collectionRecord('title', ''),
                release: collectionRecord('release', 'Unspecified'),
                distribution: collectionRecord('distribution', 'Standard'),
                set: collectionRecord('set', 'Installation Disks'),
              },
            }
          : {}),
      });
      const result = await onImport(input);
      prepare(input);
      setReport(result);
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
    }
  };

  const commit = async () => {
    if (!prepared || report?.items.some(({ conflict }) => conflict)) return;
    setBusy(true);
    setError(null);
    try {
      const result = await onImport({ ...prepared, mode: 'commit' });
      setReport(result);
      if (result.committed) onDone();
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
    }
  };

  if (set && useOptical) return <OpticalImportForm set={set} onDone={onDone} onCancel={onCancel} />;

  return (
    <form
      className="card card-body mb-3"
      onChange={invalidate}
      onSubmit={(event) => void preview(event)}
    >
      <h2 className="h5">Upload images{set ? ` to ${set.name}` : ''}</h2>
      {set && (
        <button
          type="button"
          className="btn btn-outline-secondary align-self-start mb-2"
          disabled={busy}
          onClick={() => setUseOptical(true)}
        >
          Upload CD-ROM ISO instead
        </button>
      )}
      <p>
        Format and geometry are detected automatically. New releases are published privately; upload
        filenames become repository filenames.
      </p>
      <SoftwareFormError error={error} />
      <fieldset disabled={busy}>
        {!set && (
          <label className="form-check mb-2">
            <input
              className="form-check-input"
              type="checkbox"
              checked={newCollection}
              onChange={(event) => setNewCollection(event.target.checked)}
            />
            Create a software collection with these files
          </label>
        )}
        {newCollection && !set && (
          <div className="row g-2 mb-3">
            {(
              [
                ['title', 'Software title', ''],
                ['release', 'Release', 'Unspecified'],
                ['distribution', 'Distribution', 'Standard'],
                ['set', 'Media set', 'Installation Disks'],
              ] as const
            ).map(([key, label, fallback]) => (
              <label className="col-md-6" key={key}>
                {label}
                <input
                  className="form-control"
                  name={`collection-${key}`}
                  required={key === 'title'}
                  placeholder={fallback}
                  maxLength={160}
                />
              </label>
            ))}
          </div>
        )}
        <label className="form-label d-block">
          Media files (up to {BROWSER_SOFTWARE_MAX_BATCH_FILES},{' '}
          {BROWSER_SOFTWARE_MAX_IMAGE_BYTES / 1024 ** 2} MiB each and 8 MiB total)
          <input
            className="form-control"
            type="file"
            multiple
            onChange={(event) => {
              const selected = Array.from(event.target.files ?? []);
              setError(null);
              if (
                selected.length > BROWSER_SOFTWARE_MAX_BATCH_FILES ||
                selected.some(
                  (file) => file.size === 0 || file.size > BROWSER_SOFTWARE_MAX_IMAGE_BYTES,
                ) ||
                selected.reduce((size, file) => size + file.size, 0) >
                  BROWSER_SOFTWARE_MAX_BATCH_BYTES
              ) {
                setError(new Error('Choose nonempty files within the upload limits.'));
                setFiles([]);
              } else setFiles(selected);
            }}
          />
        </label>
        {files.map((file, index) => (
          <fieldset
            className="border rounded p-2 mb-2"
            key={`${file.name}-${file.size}-${file.lastModified}-${index}`}
          >
            <legend className="fs-6">
              {index + 1}. {file.name} ({file.size.toLocaleString()} bytes)
            </legend>
            <div className="row g-2">
              <label className="col-md-6">
                Image name
                <input
                  className="form-control"
                  name={`${index}-name`}
                  required
                  maxLength={160}
                  defaultValue={file.name.slice(0, 160)}
                />
              </label>
              {(set || newCollection) && (
                <label className="col-md-6">
                  Set item label
                  <input className="form-control" name={`${index}-label`} maxLength={160} />
                </label>
              )}
              <label className="col-12">
                Provenance (optional)
                <textarea className="form-control" name={`${index}-provenance`} maxLength={2000} />
              </label>
              <label className="col-md-8">
                License notes (optional)
                <textarea
                  className="form-control"
                  name={`${index}-licenseNotes`}
                  maxLength={2000}
                />
              </label>
              <label className="col-md-4">
                Bootable
                <select className="form-select" name={`${index}-bootable`}>
                  <option value="">Unknown</option>
                  <option value="yes">Yes</option>
                  <option value="no">No</option>
                </select>
              </label>
            </div>
          </fieldset>
        ))}
        {report && (
          <div className="alert alert-info" role="status">
            <strong>{report.committed ? 'Import complete' : 'Import review'}</strong>
            <ul className="mb-0">
              {report.items.map(({ index, conflict, duplicateAsset }) => (
                <li key={index}>
                  {files[index]?.name}:{' '}
                  {conflict
                    ? conflictMessages[conflict]
                    : duplicateAsset
                      ? 'Ready; reuses existing or repeated bytes.'
                      : 'Ready.'}
                </li>
              ))}
            </ul>
          </div>
        )}
        <div className="d-flex gap-2">
          <button type="submit" className="btn btn-outline-primary" disabled={!files.length}>
            Preview batch
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={
              !prepared || !report || report.items.some(({ conflict }) => conflict !== null)
            }
            onClick={() => void commit()}
          >
            Import batch
          </button>
          <button type="button" className="btn btn-outline-secondary" onClick={onCancel}>
            Cancel
          </button>
        </div>
      </fieldset>
    </form>
  );
}
