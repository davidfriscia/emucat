import { useCallback, useState } from 'react';
import { useAsync } from '../useAsync';
import type { CollectionMember, WorkbenchLibrary } from './library-media';
import { driveLabels, type DriveIndex } from './adapter';

function group<T>(values: readonly T[], key: (value: T) => string) {
  const result = new Map<string, T[]>();
  for (const value of values) {
    const id = key(value);
    const entries = result.get(id);
    if (entries) entries.push(value);
    else result.set(id, [value]);
  }
  return result.values();
}

const preference = 'emucat.workbench.mediaView';
function preferredView() {
  try {
    return localStorage.getItem(preference) === 'images' ? 'images' : 'collections';
  } catch {
    return 'collections';
  }
}

export function MediaBrowser({
  members,
  nextOffset = null,
  readPage,
  initial,
  drive,
  onDrive,
  drives = [0, 1],
  insert,
  canInsert,
  compatible = ({ disk }) => disk.capacity !== null,
  clone,
  message,
}: {
  members: readonly CollectionMember[];
  nextOffset?: number | null;
  readPage?: WorkbenchLibrary['readPage'];
  initial: string;
  drive: DriveIndex;
  onDrive: (drive: DriveIndex) => void;
  drives?: readonly DriveIndex[];
  insert: (disk: CollectionMember) => void;
  canInsert: (disk: CollectionMember) => boolean;
  compatible?: (disk: CollectionMember) => boolean;
  clone?: (disk: CollectionMember) => void;
  message: string;
}) {
  const [view, setView] = useState(preferredView);
  const [selectedId, select] = useState(initial);
  const [query, search] = useState('');
  const [offset, setOffset] = useState(0);
  const [compatibleOnly, setCompatibleOnly] = useState(false);
  const [sort, setSort] = useState('label');
  const normalized = query.trim().toLowerCase();
  const serverPage = Boolean(readPage && (offset || normalized));
  const load = useCallback(
    (signal: AbortSignal) =>
      readPage && serverPage
        ? readPage(normalized, offset, signal)
        : Promise.resolve({ members, nextOffset }),
    [members, nextOffset, normalized, offset, readPage, serverPage],
  );
  const { state, reload } = useAsync(load);
  const page = serverPage
    ? state.status === 'success'
      ? state.data
      : null
    : { members, nextOffset };
  const matches = (page?.members ?? []).filter((member) => {
    const { disk, collection } = member;
    if (compatibleOnly && !compatible(member)) return false;
    if (serverPage) return true;
    return [
      disk.label,
      disk.filename,
      collection?.title,
      collection?.release,
      collection?.distribution,
      collection?.set,
    ].some((value) => value?.toLowerCase().includes(normalized));
  });
  const selected = matches.find(({ id }) => id === selectedId);
  const catalog = matches.filter(
    (
      entry,
    ): entry is CollectionMember & { collection: NonNullable<CollectionMember['collection']> } =>
      entry.collection !== null,
  );

  function changeView(next: 'images' | 'collections') {
    setView(next);
    try {
      localStorage.setItem(preference, next);
    } catch {
      // Browser storage can be disabled; the view still works for this session.
    }
  }

  const diskButton = (member: CollectionMember, label: string) => (
    <button type="button" aria-pressed={member.id === selectedId} onClick={() => select(member.id)}>
      {label}
    </button>
  );

  return (
    <div className="wb-panel wb-media">
      <div className="wb-actions">
        <label>
          Search{' '}
          <input
            maxLength={120}
            value={query}
            onChange={(event) => {
              setOffset(0);
              search(event.target.value);
            }}
          />
        </label>
        <label>
          View{' '}
          <select
            value={view}
            onChange={(event) =>
              changeView(event.target.value === 'images' ? 'images' : 'collections')
            }
          >
            <option value="collections">Collections</option>
            <option value="images">Image List</option>
          </select>
        </label>
        <details>
          <summary>Filters</summary>
          <label>
            <input
              type="checkbox"
              checked={compatibleOnly}
              onChange={(event) => setCompatibleOnly(event.target.checked)}
            />
            Compatible only
          </label>
        </details>
      </div>
      <div className="wb-media-columns">
        <div className="wb-inset">
          {serverPage && state.status === 'error' ? (
            <p role="alert">
              {state.error instanceof Error
                ? state.error.message
                : 'Could not load the media library'}{' '}
              <button onClick={reload}>Retry</button>
            </p>
          ) : serverPage && state.status === 'loading' ? (
            <p role="status">Loading media…</p>
          ) : !matches.length ? (
            <p>No matching media.</p>
          ) : view === 'collections' ? (
            <>
              {[...group(catalog, ({ collection }) => collection.titleId)].map((title) => {
                const first = title[0];
                if (!first) return null;
                return (
                  <details
                    key={first.collection.titleId}
                    open={title.some(({ id }) => id === selectedId) || Boolean(normalized)}
                  >
                    <summary>{first.collection.title}</summary>
                    {[...group(title, ({ collection }) => collection.releaseId)].map((release) => {
                      const firstRelease = release[0];
                      if (!firstRelease) return null;
                      return (
                        <details
                          key={firstRelease.collection.releaseId}
                          open={release.some(({ id }) => id === selectedId) || Boolean(normalized)}
                        >
                          <summary>{firstRelease.collection.release}</summary>
                          {[...group(release, ({ collection }) => collection.distributionId)].map(
                            (distribution) => {
                              const firstDistribution = distribution[0];
                              if (!firstDistribution) return null;
                              return (
                                <section key={firstDistribution.collection.distributionId}>
                                  <strong>{firstDistribution.collection.distribution}</strong>
                                  {[
                                    ...group(distribution, ({ collection }) => collection.setId),
                                  ].map((set) => {
                                    const firstSet = set[0];
                                    if (!firstSet) return null;
                                    return (
                                      <section key={firstSet.collection.setId}>
                                        <span>{firstSet.collection.set}</span>
                                        <ol>
                                          {set
                                            .toSorted(
                                              (a, b) => a.collection.ordinal - b.collection.ordinal,
                                            )
                                            .map((member) => (
                                              <li key={member.id} value={member.collection.ordinal}>
                                                {diskButton(member, member.disk.label)}
                                              </li>
                                            ))}
                                        </ol>
                                      </section>
                                    );
                                  })}
                                </section>
                              );
                            },
                          )}
                        </details>
                      );
                    })}
                  </details>
                );
              })}
              {matches.some(({ collection }) => !collection) && (
                <p>Images without a collection are available in Image List.</p>
              )}
            </>
          ) : (
            <>
              <label>
                Sort images{' '}
                <select value={sort} onChange={(event) => setSort(event.target.value)}>
                  <option value="label">Name</option>
                  <option value="size">Capacity</option>
                </select>
              </label>
              <table>
                <thead>
                  <tr>
                    <th>Image</th>
                    <th>Collection</th>
                    <th>Capacity</th>
                  </tr>
                </thead>
                <tbody>
                  {matches
                    .toSorted((a, b) =>
                      sort === 'size'
                        ? a.disk.size - b.disk.size || a.disk.label.localeCompare(b.disk.label)
                        : a.disk.label.localeCompare(b.disk.label),
                    )
                    .map((member) => (
                      <tr key={member.id}>
                        <td>{diskButton(member, member.disk.label)}</td>
                        <td>{member.collection?.set ?? '—'}</td>
                        <td>{member.disk.size.toLocaleString('en-US')} bytes</td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </>
          )}
        </div>
        {readPage && (offset > 0 || page?.nextOffset != null) && (
          <div className="wb-actions" aria-label="Media library pages">
            <button disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - 50))}>
              Previous page
            </button>
            <button
              disabled={page?.nextOffset == null}
              onClick={() => {
                if (page?.nextOffset != null) setOffset(page.nextOffset);
              }}
            >
              Next page
            </button>
          </div>
        )}
        <div className="wb-inset">
          {selected ? (
            <>
              <h2>{selected.disk.label}</h2>
              <dl>
                <dt>Collection</dt>
                <dd>
                  {selected.collection
                    ? `${selected.collection.title} · ${selected.collection.release} · ${selected.collection.distribution} · ${selected.collection.set}`
                    : 'None'}
                </dd>
                <dt>Filename</dt>
                <dd>{selected.disk.filename}</dd>
                <dt>Format</dt>
                <dd>{selected.disk.format}</dd>
                <dt>Geometry</dt>
                <dd>{selected.disk.geometry ?? 'Unknown'}</dd>
                <dt>Compatibility</dt>
                <dd>
                  {selected.disk.capacity
                    ? `${compatible(selected) ? 'Compatible' : 'Incompatible'} with drive ${driveLabels[drive]} · ${selected.disk.capacity} KiB`
                    : selected.disk.availability}
                </dd>
                <dt>Access</dt>
                <dd>Private library · write protected</dd>
              </dl>
              {selected.collection && view === 'images' && (
                <button onClick={() => changeView('collections')}>Open Collection</button>
              )}
            </>
          ) : (
            <p>No image selected.</p>
          )}
        </div>
      </div>
      <div className="wb-actions">
        <label>
          Target drive{' '}
          <select
            value={drive}
            onChange={(event) => {
              const next = drives.find((index) => String(index) === event.target.value);
              if (next !== undefined) onDrive(next);
            }}
          >
            {drives.map((index) => (
              <option key={index} value={index}>
                Drive {driveLabels[index]}
              </option>
            ))}
          </select>
        </label>
        <button
          disabled={!selected || !canInsert(selected)}
          onClick={() => selected && insert(selected)}
        >
          Insert
        </button>
        {clone && (
          <button
            disabled={!selected || selected.disk.capacity === null}
            onClick={() => selected && clone(selected)}
          >
            Create Writable Copy
          </button>
        )}
      </div>
      {message && <p role="status">{message}</p>}
    </div>
  );
}
