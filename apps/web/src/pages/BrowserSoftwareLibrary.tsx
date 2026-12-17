import {
  browserSoftwareAvailabilitySchema,
  browserSoftwareFormatSchema,
  browserSoftwareKindSchema,
  browserSoftwareMediaKindSchema,
  type BrowserSoftwareAdminPage,
  type BrowserSoftwareKind,
  type BrowserSoftwareQuery,
  type BrowserSoftwareRecord,
  type SaveBrowserSoftwareSetItems,
} from '@emucat/contracts';
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  ChevronRight,
  Pencil,
  Plus,
  Trash2,
  Upload,
} from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  browserSoftwareAdminList,
  createBrowserSoftwareCollection,
  deleteBrowserSoftwareRecord,
  importBrowserSoftware,
  reconcileBrowserSoftwareImage,
  saveBrowserSoftwareRecord,
  saveBrowserSoftwareSetItems,
} from '../api';
import { EmptyState, FormError, LoadingState } from '../components/States';
import { IconButton } from '../components/ui/IconButton';
import { SoftwareImportForm, SoftwareRecordEditor } from './BrowserSoftwareForms';
import { SoftwareLibraryOverview } from './BrowserSoftwareOverview';

type SetRecord = Extract<BrowserSoftwareRecord, { kind: 'set' }>;
const childKind: Partial<Record<BrowserSoftwareKind, BrowserSoftwareKind>> = {
  title: 'release',
  release: 'distribution',
  distribution: 'set',
  set: 'image',
};
const labels: Record<BrowserSoftwareKind, string> = {
  title: 'Collections',
  release: 'Releases',
  distribution: 'Distributions',
  set: 'Media sets',
  image: 'Media items',
};
const iconSize = 16;

function SetItemsEditor({ set, onSaved }: { set: SetRecord; onSaved: () => void }) {
  const [items, setItems] = useState<SaveBrowserSoftwareSetItems['items']>(set.items);
  const [known, setKnown] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [pickerError, setPickerError] = useState<unknown>(null);
  useEffect(() => {
    const controller = new AbortController();
    const load = async () => {
      const filters = { kind: 'image' as const, parentId: set.id, limit: 50 };
      const first = await browserSoftwareAdminList(filters, controller.signal);
      const entries =
        first.nextOffset === null
          ? first.items
          : [
              ...first.items,
              ...(
                await browserSoftwareAdminList(
                  { ...filters, offset: first.nextOffset },
                  controller.signal,
                )
              ).items,
            ];
      if (!controller.signal.aborted)
        setKnown(Object.fromEntries(entries.map(({ id, name }) => [id, name])));
    };
    void load().catch((failure: unknown) => {
      if (!controller.signal.aborted) setPickerError(failure);
    });
    return () => controller.abort();
  }, [set.id]);

  const move = (index: number, step: number) => {
    setItems((existing) => {
      const other = index + step;
      if (other < 0 || other >= existing.length) return existing;
      const reordered = [...existing];
      [reordered[index], reordered[other]] = [existing[other]!, existing[index]!];
      return reordered;
    });
  };
  const save = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await saveBrowserSoftwareSetItems(set.id, {
        revision: set.revision,
        items: items.map(({ id, imageId, label }) => ({
          ...(id ? { id } : {}),
          imageId,
          label: label?.trim() || null,
        })),
      });
      onSaved();
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="card card-body mb-3" onSubmit={(event) => void save(event)}>
      <h2 className="h5">Ordered images in {set.name}</h2>
      <FormError error={error} />
      <FormError error={pickerError} />
      <fieldset disabled={busy}>
        {items.length === 0 && (
          <p className="text-body-secondary">No images are associated with this set.</p>
        )}
        <ol className="ps-4">
          {items.map(({ imageId, label }, index) => (
            <li key={imageId} className="mb-2">
              <div className="d-flex flex-wrap align-items-end gap-2">
                <label className="flex-grow-1">
                  {known[imageId] ?? imageId}
                  <input
                    className="form-control form-control-sm"
                    placeholder="Optional item label"
                    maxLength={160}
                    value={label ?? ''}
                    onChange={(event) => {
                      const value = event.target.value;
                      setItems((existing) =>
                        existing.map((item) =>
                          item.imageId === imageId ? { ...item, label: value || null } : item,
                        ),
                      );
                    }}
                  />
                </label>
                <IconButton
                  label={`Move item ${index + 1} up`}
                  disabled={index === 0}
                  onClick={() => move(index, -1)}
                  icon={ArrowUp}
                />
                <IconButton
                  label={`Move item ${index + 1} down`}
                  disabled={index === items.length - 1}
                  onClick={() => move(index, 1)}
                  icon={ArrowDown}
                />
              </div>
            </li>
          ))}
        </ol>
        <button type="submit" className="btn btn-primary me-2">
          Save set order
        </button>
        <button
          type="button"
          className="btn btn-outline-secondary"
          onClick={() => setItems(set.items)}
        >
          Discard order changes
        </button>
      </fieldset>
    </form>
  );
}

export function BrowserSoftwareLibraryPage() {
  const [trail, setTrail] = useState<BrowserSoftwareRecord[]>([]);
  const [images, showImages] = useState(false);
  const [revision, refresh] = useState(0);
  const [page, setPage] = useState<BrowserSoftwareAdminPage | null>(null);
  const [filters, setFilters] = useState<BrowserSoftwareQuery>({});
  const [error, setError] = useState<unknown>(null);
  const [actionError, setActionError] = useState<unknown>(null);
  const [editing, setEditing] = useState<BrowserSoftwareRecord | 'new' | null>(null);
  const [upload, setUpload] = useState(false);
  const [ordered, setOrdered] = useState<SetRecord | null>(null);
  const [quick, setQuick] = useState(false);
  const [review, setReview] = useState<Extract<BrowserSoftwareRecord, { kind: 'image' }> | null>(
    null,
  );
  const [confirm, setConfirm] = useState<BrowserSoftwareRecord | null>(null);
  const [deleting, setDeleting] = useState(false);
  const parent = trail.at(-1) ?? null;
  const kind = images ? 'image' : parent ? (childKind[parent.kind] ?? 'set') : 'title';
  const parentId = images ? null : (parent?.id ?? null);
  const refreshCatalog = useCallback(() => refresh((value) => value + 1), []);
  useEffect(() => {
    let active = true;
    const timer = setTimeout(() => {
      setPage(null);
      setError(null);
      void browserSoftwareAdminList({ ...filters, kind, ...(parentId ? { parentId } : {}) })
        .then((result) => {
          if (active) setPage(result);
        })
        .catch((failure: unknown) => {
          if (active) setError(failure);
        });
    }, 150);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [filters, kind, parentId, revision]);

  const closeEditor = () => {
    setEditing(null);
    setUpload(false);
    setOrdered(null);
    setConfirm(null);
    setQuick(false);
    setReview(null);
  };
  const navigate = (next: BrowserSoftwareRecord[], allImages = false) => {
    setTrail(next);
    showImages(allImages);
    setFilters({});
    setActionError(null);
    closeEditor();
  };
  const saved = () => {
    closeEditor();
    refreshCatalog();
  };
  const changeFilters = (change: BrowserSoftwareQuery) =>
    setFilters((current) => ({ ...current, ...change, offset: 0 }));
  const deleteSelected = async () => {
    if (!confirm) return;
    setActionError(null);
    setDeleting(true);
    try {
      await deleteBrowserSoftwareRecord(
        confirm.kind,
        confirm.id,
        confirm.revision,
        confirm.kind === 'image' && confirm.location?.availability === 'available',
      );
      setFilters((current) => ({ ...current, offset: 0 }));
      saved();
    } catch (failure) {
      setActionError(failure);
    } finally {
      setDeleting(false);
    }
  };

  return (
    <section aria-label="Browser software library">
      <h1>Browser software library</h1>
      <p>
        Copy files into the repository and scan, or upload to a media set. The Workbench only reads
        originals; writable copies belong to the Personal Floppy Library.
      </p>
      <SoftwareLibraryOverview revision={revision} onScanned={refreshCatalog} />
      <div className="d-flex flex-wrap gap-2 mb-3">
        <button
          type="button"
          className={`btn btn-${images ? 'outline-' : ''}secondary`}
          onClick={() => navigate([])}
        >
          Collections
        </button>
        <button
          type="button"
          className={`btn btn-${images ? '' : 'outline-'}secondary`}
          onClick={() => navigate([], true)}
        >
          All media
        </button>
        {trail.map((entry, index) => (
          <button
            type="button"
            key={entry.id}
            className="btn btn-outline-secondary"
            disabled={index === trail.length - 1}
            onClick={() => navigate(trail.slice(0, index + 1))}
          >
            {entry.name}
          </button>
        ))}
        {trail.length > 0 && (
          <button
            type="button"
            className="btn btn-link"
            onClick={() => navigate(trail.slice(0, -1))}
          >
            <ArrowLeft size={iconSize} aria-hidden="true" /> Back
          </button>
        )}
      </div>
      <div className="d-flex flex-wrap align-items-center gap-2 mb-2">
        <h2 className="h4 mb-0">{labels[kind]}</h2>
        {kind === 'title' && (
          <button
            type="button"
            className="btn btn-primary ms-auto"
            onClick={() => {
              closeEditor();
              setQuick(true);
            }}
          >
            Register software
          </button>
        )}
        <button
          type="button"
          className={`btn btn-${kind === 'title' ? 'outline-secondary' : 'primary ms-auto'}`}
          onClick={() => {
            closeEditor();
            if (kind === 'image') {
              if (parent?.kind === 'set') setOrdered(parent);
              setUpload(true);
            } else setEditing('new');
          }}
        >
          {kind === 'image' ? (
            <Upload size={iconSize} aria-hidden="true" />
          ) : (
            <Plus size={iconSize} aria-hidden="true" />
          )}{' '}
          {kind === 'image' ? 'Upload images' : kind === 'title' ? 'New collection' : `New ${kind}`}
        </button>
      </div>
      {actionError != null && <FormError error={actionError} />}
      {confirm && (
        <div className="alert alert-warning d-flex gap-2 align-items-center flex-wrap">
          <span>
            {confirm.kind !== 'image'
              ? `Delete ${confirm.name}? Only an empty directory can be removed.`
              : confirm.location?.availability === 'orphaned'
                ? `Remove the orphaned catalog entry ${confirm.name}? No file will be deleted.`
                : `Delete ${confirm.name} and permanently remove its original file from the repository?`}
          </span>
          <button
            type="button"
            className="btn btn-danger"
            disabled={deleting}
            onClick={() => void deleteSelected()}
          >
            {confirm.kind === 'image' && confirm.location?.availability === 'available'
              ? 'Delete original file'
              : 'Remove catalog entry'}
          </button>
          <button
            type="button"
            className="btn btn-outline-secondary"
            disabled={deleting}
            onClick={() => {
              setConfirm(null);
              setActionError(null);
            }}
          >
            Cancel
          </button>
        </div>
      )}
      {quick && <QuickRegistration onSaved={saved} onCancel={closeEditor} />}
      {review && <ReviewSoftwareImage image={review} onSaved={saved} onCancel={closeEditor} />}
      {editing && (
        <SoftwareRecordEditor
          key={editing === 'new' ? `${kind}-new` : `${editing.id}-${editing.revision}`}
          kind={editing === 'new' ? kind : editing.kind}
          parentId={editing === 'new' ? parentId : editing.parentId}
          current={editing === 'new' ? null : editing}
          parent={parent}
          onSave={async (input) => {
            await saveBrowserSoftwareRecord(input);
            saved();
          }}
          onCancel={closeEditor}
        />
      )}
      {upload && (
        <SoftwareImportForm
          key={ordered ? `${ordered.id}-${ordered.revision}` : 'unassociated'}
          set={ordered}
          onImport={importBrowserSoftware}
          onDone={saved}
          onCancel={closeEditor}
        />
      )}
      {ordered && !upload && (
        <SetItemsEditor key={`${ordered.id}-${ordered.revision}`} set={ordered} onSaved={saved} />
      )}
      <div className="d-flex flex-wrap gap-2 align-items-end mb-3">
        <label className="flex-grow-1">
          Search
          <input
            className="form-control"
            value={filters.q ?? ''}
            maxLength={120}
            onChange={(event) => changeFilters({ q: event.target.value })}
          />
        </label>
        {kind === 'image' && (
          <label>
            Availability
            <select
              className="form-select"
              value={filters.availability ?? ''}
              onChange={(event) => {
                const value = browserSoftwareAvailabilitySchema.safeParse(event.target.value);
                changeFilters({ availability: value.success ? value.data : undefined });
              }}
            >
              <option value="">All availability states</option>
              {browserSoftwareAvailabilitySchema.options.map((value) => (
                <option key={value}>{value}</option>
              ))}
            </select>
          </label>
        )}
        {kind === 'image' && (
          <label>
            Format
            <select
              className="form-select"
              value={filters.format ?? ''}
              onChange={(event) => {
                const value = browserSoftwareFormatSchema.safeParse(event.target.value);
                setFilters((current) => {
                  return { ...current, format: value.success ? value.data : undefined, offset: 0 };
                });
              }}
            >
              <option value="">All formats</option>
              {browserSoftwareFormatSchema.options.map((value) => (
                <option key={value}>{value}</option>
              ))}
            </select>
          </label>
        )}
        {kind === 'distribution' && (
          <label>
            Language
            <input
              className="form-control"
              maxLength={120}
              value={filters.language ?? ''}
              onChange={(event) => changeFilters({ language: event.target.value })}
            />
          </label>
        )}
        {(kind === 'title' || kind === 'release' || kind === 'image') && (
          <details>
            <summary>More filters</summary>
            {kind === 'title' && (
              <label>
                Publisher
                <input
                  value={filters.publisher ?? ''}
                  className="form-control"
                  maxLength={120}
                  onChange={(event) => changeFilters({ publisher: event.target.value })}
                />
              </label>
            )}
            {kind === 'title' || kind === 'release' ? (
              <label>
                Year
                <input
                  className="form-control"
                  type="number"
                  min={1900}
                  max={2200}
                  onChange={(event) => {
                    const value = event.target.valueAsNumber;
                    changeFilters({
                      year:
                        Number.isInteger(value) && value >= 1900 && value <= 2200
                          ? value
                          : undefined,
                    });
                  }}
                />
              </label>
            ) : (
              <label>
                Media type
                <select
                  className="form-select"
                  value={filters.mediaKind ?? ''}
                  onChange={(event) => {
                    const value = browserSoftwareMediaKindSchema.safeParse(event.target.value);
                    changeFilters({ mediaKind: value.success ? value.data : undefined });
                  }}
                >
                  <option value="">All media types</option>
                  {browserSoftwareMediaKindSchema.options.map((value) => (
                    <option key={value}>{value}</option>
                  ))}
                </select>
              </label>
            )}
          </details>
        )}
        <label>
          Sort
          <select
            className="form-select"
            value={filters.sort ?? 'name'}
            onChange={(event) =>
              changeFilters({ sort: event.target.value === 'name-desc' ? 'name-desc' : 'name' })
            }
          >
            <option value="name">Name (A–Z)</option>
            <option value="name-desc">Name (Z–A)</option>
          </select>
        </label>
      </div>
      {error != null ? (
        <FormError error={error} />
      ) : !page ? (
        <LoadingState />
      ) : page.items.length === 0 ? (
        <EmptyState title="No records">No software library records matched this view.</EmptyState>
      ) : (
        <div className="table-responsive">
          <table className="table align-middle">
            <thead>
              <tr>
                <th scope="col">Name</th>
                <th scope="col">Status</th>
                <th scope="col">Details</th>
                <th scope="col">Actions</th>
              </tr>
            </thead>
            <tbody>
              {page.items.map((item) => (
                <tr key={item.id}>
                  <th scope="row">{item.name}</th>
                  <td>
                    {item.kind === 'image' && item.location
                      ? { available: 'Available', modified: 'Modified', orphaned: 'Orphaned' }[
                          item.location.availability
                        ]
                      : item.status === 'retired'
                        ? 'Retired'
                        : 'Published'}
                  </td>
                  <td>
                    {item.kind === 'set' ? (
                      `${item.items.length} image${item.items.length === 1 ? '' : 's'}`
                    ) : item.kind === 'image' ? (
                      <>
                        {item.metadata.format.toUpperCase()} · {item.asset.size.toLocaleString()}{' '}
                        bytes
                        <div className="small text-body-secondary">
                          {item.location &&
                            {
                              conventional: 'Conventional RAW geometry',
                              bpb: 'Geometry detected from BPB',
                              iso9660: 'ISO 9660 data volume detected',
                              ambiguous: 'Ambiguous geometry',
                              inconsistent: 'Inconsistent image',
                              unsupported: 'Recognized, unsupported format',
                              unrecognized: 'Unrecognized format',
                              override: 'Manual geometry override',
                            }[item.location.diagnostic]}
                        </div>
                        <details>
                          <summary>Media details</summary>
                          <div>{item.location?.relativePath ?? item.metadata.originalFilename}</div>
                          {item.metadata.geometry && (
                            <div>{Object.values(item.metadata.geometry).join(' × ')}</div>
                          )}
                          <div className="text-break">
                            <code>{item.asset.sha256}</code>
                          </div>
                        </details>
                      </>
                    ) : item.kind === 'distribution' ? (
                      item.metadata.language
                    ) : item.kind === 'release' ? (
                      item.metadata.version
                    ) : (
                      item.metadata.publisher
                    )}
                  </td>
                  <td>
                    <div className="d-flex gap-2 flex-wrap">
                      {childKind[item.kind] && (
                        <button
                          type="button"
                          className="btn btn-sm btn-outline-secondary"
                          onClick={() => navigate([...trail, item])}
                        >
                          {labels[childKind[item.kind]!]}{' '}
                          <ChevronRight size={iconSize} aria-hidden="true" />
                        </button>
                      )}
                      {item.kind === 'image' &&
                        item.location &&
                        item.location.availability !== 'available' && (
                          <button
                            type="button"
                            className="btn btn-sm btn-outline-secondary"
                            onClick={() => {
                              closeEditor();
                              setReview(item);
                            }}
                          >
                            {item.location.availability === 'modified'
                              ? 'Review modified file'
                              : 'Reconcile relocation'}
                          </button>
                        )}
                      <IconButton
                        icon={Pencil}
                        label={`Edit ${item.name}`}
                        onClick={() => {
                          closeEditor();
                          setEditing(item);
                        }}
                      />
                      {item.kind === 'set' && (
                        <>
                          <button
                            type="button"
                            className="btn btn-sm btn-outline-secondary"
                            onClick={() => {
                              closeEditor();
                              setOrdered(item);
                            }}
                          >
                            Set images
                          </button>
                          <IconButton
                            icon={Upload}
                            label={`Upload to ${item.name}`}
                            onClick={() => {
                              closeEditor();
                              setOrdered(item);
                              setUpload(true);
                            }}
                          />
                        </>
                      )}
                      {(item.kind !== 'image' || item.location?.availability !== 'modified') && (
                        <IconButton
                          icon={Trash2}
                          label={`Delete ${item.name}`}
                          onClick={() => {
                            closeEditor();
                            setActionError(null);
                            setConfirm(item);
                          }}
                        />
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {page && ((filters.offset ?? 0) > 0 || page.nextOffset !== null) && (
        <div className="d-flex gap-2">
          <button
            type="button"
            className="btn btn-outline-secondary"
            disabled={!filters.offset}
            onClick={() =>
              setFilters((current) => ({
                ...current,
                offset: Math.max(0, (current.offset ?? 0) - 30),
              }))
            }
          >
            Previous page
          </button>
          <button
            type="button"
            className="btn btn-outline-secondary"
            disabled={page.nextOffset === null}
            onClick={() => {
              if (page.nextOffset !== null)
                setFilters((current) => ({ ...current, offset: page.nextOffset! }));
            }}
          >
            Next page
          </button>
        </div>
      )}
      <small className="text-body-secondary">
        Catalog types: {browserSoftwareKindSchema.options.map((value) => labels[value]).join(', ')}.
      </small>
    </section>
  );
}

function QuickRegistration({ onSaved, onCancel }: { onSaved: () => void; onCancel: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const row = (key: string, fallback: string) => ({
      name: String(form.get(key) ?? '').trim() || fallback,
      status: 'published' as const,
      metadata: {},
    });
    setError(null);
    setBusy(true);
    try {
      await createBrowserSoftwareCollection({
        title: row('collection', ''),
        release: row('release', 'Unspecified'),
        distribution: row('distribution', 'Standard'),
        set: row('set', 'Installation Disks'),
      });
      onSaved();
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="card card-body mb-3" onSubmit={(event) => void submit(event)}>
      <h2 className="h5">Register software</h2>
      <FormError error={error} />
      <fieldset disabled={busy}>
        <label className="mb-2">
          Collection title
          <input className="form-control" name="collection" maxLength={160} required />
        </label>
        <div className="d-flex flex-wrap gap-2 mb-2">
          <label>
            Release
            <input
              className="form-control"
              name="release"
              maxLength={160}
              placeholder="Unspecified"
            />
          </label>
          <label>
            Distribution
            <input
              className="form-control"
              name="distribution"
              maxLength={160}
              placeholder="Standard"
            />
          </label>
          <label>
            Media set
            <input
              className="form-control"
              name="set"
              maxLength={160}
              placeholder="Installation Disks"
            />
          </label>
        </div>
        <button className="btn btn-primary me-2" type="submit">
          Create collection
        </button>
        <button className="btn btn-outline-secondary" type="button" onClick={onCancel}>
          Cancel
        </button>
      </fieldset>
    </form>
  );
}

function ReviewSoftwareImage({
  image,
  onSaved,
  onCancel,
}: {
  image: Extract<BrowserSoftwareRecord, { kind: 'image' }>;
  onSaved: () => void;
  onCancel: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [candidate, setCandidate] = useState('');
  const [candidates, setCandidates] = useState<(typeof image)[]>([]);
  const orphaned = image.location?.availability === 'orphaned';
  useEffect(() => {
    if (!orphaned) return;
    const controller = new AbortController();
    void browserSoftwareAdminList(
      { kind: 'image', availability: 'available', q: image.asset.sha256, limit: 50 },
      controller.signal,
    )
      .then(({ items }) => {
        if (!controller.signal.aborted)
          setCandidates(items.filter((entry): entry is typeof image => entry.kind === 'image'));
      })
      .catch((failure: unknown) => {
        if (!controller.signal.aborted) setError(failure);
      });
    return () => controller.abort();
  }, [orphaned, image.asset.sha256]);
  const reconcile = async () => {
    setBusy(true);
    setError(null);
    try {
      await reconcileBrowserSoftwareImage(image.id, image.revision, candidate || undefined);
      onSaved();
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="card card-body mb-3">
      <h2 className="h5">
        {orphaned ? 'Reconcile relocation' : 'Review modified file'}: {image.name}
      </h2>
      <p className="text-break">
        {image.location?.relativePath} · Previous SHA-256 <code>{image.asset.sha256}</code>
      </p>
      <FormError error={error} />
      {orphaned ? (
        <label className="mb-2">
          Available file with matching checksum
          <select
            className="form-select"
            value={candidate}
            onChange={(event) => setCandidate(event.target.value)}
          >
            <option value="">Choose a matching file</option>
            {candidates.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.location?.relativePath ?? entry.name}
              </option>
            ))}
          </select>
        </label>
      ) : (
        <p>
          Accepting recalculates the checksum and detected geometry. Existing personal copies are
          not changed.
        </p>
      )}
      <div>
        <button
          type="button"
          className="btn btn-primary me-2"
          disabled={busy || (orphaned && !candidate)}
          onClick={() => void reconcile()}
        >
          {orphaned ? 'Reconcile selected file' : 'Accept new content'}
        </button>
        <button
          type="button"
          className="btn btn-outline-secondary"
          disabled={busy}
          onClick={onCancel}
        >
          Cancel
        </button>
      </div>
    </section>
  );
}
