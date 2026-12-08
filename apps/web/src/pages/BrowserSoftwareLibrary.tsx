import {
  BROWSER_SOFTWARE_MAX_SET_ITEMS,
  browserSoftwareFormatSchema,
  browserSoftwareKindSchema,
  browserSoftwareStatusSchema,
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
import { useEffect, useState, type FormEvent } from 'react';
import {
  browserSoftwareAdminList,
  deleteBrowserSoftwareRecord,
  importBrowserSoftware,
  saveBrowserSoftwareRecord,
  saveBrowserSoftwareSetItems,
} from '../api';
import { EmptyState, FormError, LoadingState } from '../components/States';
import { IconButton } from '../components/ui/IconButton';
import { SoftwareImportForm, SoftwareRecordEditor } from './BrowserSoftwareForms';

type SetRecord = Extract<BrowserSoftwareRecord, { kind: 'set' }>;
const childKind: Partial<Record<BrowserSoftwareKind, BrowserSoftwareKind>> = {
  title: 'release',
  release: 'distribution',
  distribution: 'set',
};
const labels: Record<BrowserSoftwareKind, string> = {
  title: 'Software titles',
  release: 'Releases',
  distribution: 'Distributions',
  set: 'Media sets',
  image: 'Media images',
};
const iconSize = 16;
const reference = (id: string) => id.startsWith('b2-');

function SetItemsEditor({ set, onSaved }: { set: SetRecord; onSaved: () => void }) {
  const [items, setItems] = useState<SaveBrowserSoftwareSetItems['items']>(set.items);
  const [imageQuery, setImageQuery] = useState('');
  const [images, setImages] = useState<BrowserSoftwareRecord[]>([]);
  const [known, setKnown] = useState<Record<string, string>>({});
  const [selected, setSelected] = useState('');
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [pickerError, setPickerError] = useState<unknown>(null);
  useEffect(() => {
    let active = true;
    const timer = setTimeout(() => {
      setLoading(true);
      setPickerError(null);
      void browserSoftwareAdminList({ kind: 'image', q: imageQuery, limit: 50 })
        .then((result) => {
          if (!active) return;
          setImages(result.items);
          setKnown((current) => ({
            ...current,
            ...Object.fromEntries(result.items.map(({ id, name }) => [id, name])),
          }));
        })
        .catch((failure: unknown) => {
          if (active) setPickerError(failure);
        })
        .finally(() => {
          if (active) setLoading(false);
        });
    }, 150);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [imageQuery]);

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
                <IconButton
                  label={`Remove item ${index + 1}`}
                  onClick={() =>
                    setItems((existing) => existing.filter((item) => item.imageId !== imageId))
                  }
                  icon={Trash2}
                />
              </div>
            </li>
          ))}
        </ol>
        <div className="d-flex flex-wrap gap-2 align-items-end">
          <label>
            Find library images
            <input
              className="form-control"
              maxLength={120}
              value={imageQuery}
              onChange={(event) => {
                setSelected('');
                setImageQuery(event.target.value);
              }}
            />
          </label>
          <label className="flex-grow-1">
            Image to associate
            <select
              className="form-select"
              value={selected}
              disabled={loading}
              onChange={(event) => setSelected(event.target.value)}
            >
              <option value="">{loading ? 'Searching…' : 'Choose an image'}</option>
              {images
                .filter(({ id }) => !items.some(({ imageId }) => imageId === id))
                .map(({ id, name, status }) => (
                  <option key={id} value={id}>
                    {name} ({status})
                  </option>
                ))}
            </select>
          </label>
          <button
            className="btn btn-outline-secondary"
            type="button"
            disabled={loading || !selected || items.length >= BROWSER_SOFTWARE_MAX_SET_ITEMS}
            onClick={() => {
              setItems((existing) => [...existing, { imageId: selected, label: null }]);
              setSelected('');
            }}
          >
            Add image
          </button>
        </div>
        <button type="submit" className="btn btn-primary mt-3">
          Save set order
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
  const [confirm, setConfirm] = useState<BrowserSoftwareRecord | null>(null);
  const [deleting, setDeleting] = useState(false);
  const parent = trail.at(-1) ?? null;
  const kind = images ? 'image' : parent ? (childKind[parent.kind] ?? 'set') : 'title';
  const parentId = images ? null : (parent?.id ?? null);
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
    refresh((value) => value + 1);
  };
  const changeFilters = (change: BrowserSoftwareQuery) =>
    setFilters((current) => ({ ...current, ...change, offset: 0 }));
  const deleteSelected = async () => {
    if (!confirm) return;
    setActionError(null);
    setDeleting(true);
    try {
      await deleteBrowserSoftwareRecord(confirm.kind, confirm.id, confirm.revision);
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
        Organize locally supplied images into ordered collections for private browser machines.
        Published collections are visible to owners of a compatible bound VM. Original bytes are
        never changed.
      </p>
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
          All images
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
      <div className="d-flex flex-wrap align-items-center justify-content-between gap-2 mb-2">
        <h2 className="h4 mb-0">{labels[kind]}</h2>
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => {
            closeEditor();
            if (images) setUpload(true);
            else setEditing('new');
          }}
        >
          {images ? (
            <Upload size={iconSize} aria-hidden="true" />
          ) : (
            <Plus size={iconSize} aria-hidden="true" />
          )}{' '}
          {images ? 'Upload images' : `New ${kind}`}
        </button>
      </div>
      {actionError != null && <FormError error={actionError} />}
      {confirm && (
        <div className="alert alert-warning d-flex gap-2 align-items-center flex-wrap">
          <span>Delete {confirm.name}? Records still in use cannot be deleted.</span>
          <button
            type="button"
            className="btn btn-danger"
            disabled={deleting}
            onClick={() => void deleteSelected()}
          >
            Delete record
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
        <label>
          Status
          <select
            className="form-select"
            value={filters.status ?? ''}
            onChange={(event) => {
              const value = browserSoftwareStatusSchema.safeParse(event.target.value);
              setFilters((current) => {
                return { ...current, status: value.success ? value.data : undefined, offset: 0 };
              });
            }}
          >
            <option value="">All statuses</option>
            {browserSoftwareStatusSchema.options.map((value) => (
              <option key={value}>{value}</option>
            ))}
          </select>
        </label>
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
                  <td>{item.status}</td>
                  <td>
                    {item.kind === 'set' ? (
                      `${item.items.length} image${item.items.length === 1 ? '' : 's'}`
                    ) : item.kind === 'image' ? (
                      <>
                        {item.metadata.format.toUpperCase()} · {item.asset.size.toLocaleString()}{' '}
                        bytes
                        <div className="small text-body-secondary">
                          {item.assetPresent === false
                            ? 'Asset missing'
                            : item.mountCapacity
                              ? `Drive A/B · ${item.mountCapacity} KiB`
                              : 'Not mountable on the B2 Workbench'}
                        </div>
                        <details>
                          <summary>Media details</summary>
                          <div>{item.metadata.originalFilename}</div>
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
                      {reference(item.id) ? (
                        <span className="text-body-secondary">B2 binding</span>
                      ) : (
                        <>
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
                          <IconButton
                            icon={Trash2}
                            label={`Delete ${item.name}`}
                            onClick={() => {
                              closeEditor();
                              setActionError(null);
                              setConfirm(item);
                            }}
                          />
                        </>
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
