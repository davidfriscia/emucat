import { useCallback, useId, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { useAsync } from '../useAsync';
import { driveLabels, type DriveIndex } from './adapter';
import type { CollectionMember, WorkbenchLibrary } from './library-media';
import { WorkbenchIcon as MediaBrowserIcon, mediaBrowserIcon } from './WorkbenchIcon';

type Membership = NonNullable<CollectionMember['collection']>;
type Node = {
  id: string;
  label: string;
  level: (typeof levels)[number];
  setId: string | null;
  children: Node[];
};
type View = 'collections' | 'images';
export type MediaTarget = DriveIndex | 'optical';
const targetLabel = (target: MediaTarget) =>
  target === 'optical' ? 'CD-ROM' : `Drive ${driveLabels[target]}`;
const levels = ['title', 'release', 'distribution', 'set'] as const;
const preference = 'emucat.workbench.mediaView';
const natural = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const displayName = ({ disk }: CollectionMember) => disk.label || disk.filename;
const capacity = (size: number) =>
  `${(size / (size >= 1024 ** 2 ? 1024 ** 2 : 1024)).toLocaleString('en-US', { maximumFractionDigits: 2 })} ${size >= 1024 ** 2 ? 'MiB' : 'KiB'}`;

function preferredView(): View {
  try {
    return localStorage.getItem(preference) === 'images' ? 'images' : 'collections';
  } catch {
    return 'collections';
  }
}

function buildTree(membership: Membership[], depth = 0): Node[] {
  const level = levels[depth]!;
  const groups = new Map<string, Membership[]>();
  for (const entry of membership) {
    const id = entry[`${level}Id`];
    const group = groups.get(id);
    if (group) group.push(entry);
    else groups.set(id, [entry]);
  }
  return [...groups].map(([id, entries]) => {
    const selected = entries[0]!;
    let children = depth < levels.length - 1 ? buildTree(entries, depth + 1) : [];
    let setId = level === 'set' ? selected.setId : null;
    if (children.length === 1) {
      setId = children[0]!.setId;
      children = children[0]!.children;
    }
    return { id, label: selected[level], level, setId, children };
  });
}

function includesSet(node: Node, setId: string | null): boolean {
  return node.setId === setId || node.children.some((child) => includesSet(child, setId));
}

function useMediaSet(readSet: WorkbenchLibrary['readSet'], setId: string | null) {
  const load = useCallback(
    (signal: AbortSignal) => (readSet && setId ? readSet(setId, signal) : Promise.resolve(null)),
    [readSet, setId],
  );
  return useAsync(load);
}

function TreeBranch({
  node,
  active,
  expand,
  choose,
}: {
  node: Node;
  active: string | null;
  expand: boolean;
  choose: (setId: string) => void;
}) {
  return (
    <li>
      {node.setId ? (
        <button
          type="button"
          aria-current={node.setId === active ? 'true' : undefined}
          onClick={() => choose(node.setId!)}
        >
          <MediaBrowserIcon icon={node.level === 'set' ? 'set' : 'folder'} />{' '}
          <span>{node.label}</span>
        </button>
      ) : (
        <details open={expand || node.children.some((child) => includesSet(child, active))}>
          <summary>
            <MediaBrowserIcon icon="folder" /> <span>{node.label}</span>
          </summary>
          <ul>
            {node.children.map((child) => (
              <TreeBranch
                key={child.id}
                node={child}
                active={active}
                expand={expand}
                choose={choose}
              />
            ))}
          </ul>
        </details>
      )}
    </li>
  );
}

export function MediaBrowser({
  members,
  nextOffset = null,
  readPage,
  readSet,
  initial,
  drive,
  onDrive,
  drives = [0, 1],
  supportedCapacities,
  insert,
  insertionBlock,
  compatible = (target, { disk }) =>
    target === 'optical' ? disk.opticalMountable === true : disk.capacity !== null,
  clone,
  onDrag,
  message,
}: {
  members: readonly CollectionMember[];
  nextOffset?: number | null;
  readPage?: WorkbenchLibrary['readPage'];
  readSet?: WorkbenchLibrary['readSet'];
  initial: string;
  drive: MediaTarget;
  onDrive: (drive: MediaTarget) => void;
  drives?: readonly MediaTarget[];
  supportedCapacities?: (bay: DriveIndex) => readonly number[];
  insert: (disk: CollectionMember) => void;
  insertionBlock: (disk: CollectionMember) => string | null;
  compatible?: (drive: MediaTarget, disk: CollectionMember) => boolean;
  clone?: (disk: CollectionMember) => void;
  onDrag?: (disk: CollectionMember | null) => void;
  message: string;
}) {
  const treeId = useId();
  const statusId = useId();
  const [view, setView] = useState(preferredView);
  const [selectedId, select] = useState(initial);
  const [setId, setSetId] = useState<string | null>(null);
  const [query, search] = useState('');
  const [pagination, setPagination] = useState<{ target: MediaTarget; offset: number }>();
  const offset = pagination?.target === drive ? pagination.offset : 0;
  const setOffset = (next: number) => setPagination({ target: drive, offset: next });
  const [filter, setFilter] = useState<{ target: MediaTarget; enabled: boolean }>();
  const compatibleOnly = filter?.target === drive ? filter.enabled : drive === 'optical';
  const [sort, setSort] = useState('label');
  const [split, setSplit] = useState(30);
  const normalized = query.trim().toLowerCase();
  const opticalFilter = drive === 'optical' && compatibleOnly;
  const serverPage = Boolean(readPage && (offset || normalized || opticalFilter));
  const load = useCallback(
    (signal: AbortSignal) =>
      readPage && serverPage
        ? opticalFilter
          ? readPage(normalized, offset, signal, 'iso')
          : readPage(normalized, offset, signal)
        : Promise.resolve({ members, nextOffset }),
    [members, nextOffset, normalized, offset, opticalFilter, readPage, serverPage],
  );
  const { state, reload } = useAsync(load);
  const page = serverPage
    ? state.status === 'success'
      ? state.data
      : null
    : { members, nextOffset };
  const matches = (page?.members ?? []).filter(
    ({ disk, collection }) =>
      serverPage ||
      [disk.label, disk.filename, ...levels.map((level) => collection?.[level])].some((value) =>
        value?.toLowerCase().includes(normalized),
      ),
  );
  const treeMembers = opticalFilter ? matches.filter(({ disk }) => disk.opticalMountable) : matches;
  const hierarchy = treeMembers.flatMap(({ collection }) => (collection ? [collection] : []));
  const bySelection = treeMembers.find(({ id }) => id === selectedId)?.collection;
  const group = hierarchy.find((entry) => entry.setId === setId) ?? bySelection ?? hierarchy[0];
  const activeSet = group?.setId ?? null;
  const loadSet = view === 'collections' && !normalized ? activeSet : null;
  const setRequest = useMediaSet(readSet, loadSet);
  const completeSet = setRequest.state.status === 'success' ? setRequest.state.data : null;
  const accepts = (bay: MediaTarget, entry: CollectionMember) =>
    (bay === 'optical' ? entry.disk.opticalMountable : entry.disk.capacity !== null) &&
    drives.includes(bay) &&
    compatible(bay, entry);
  const available = ({ capacity, opticalMountable }: CollectionMember['disk']) =>
    capacity !== null || opticalMountable === true;
  // The B2 reference has a binding-owned synthetic set, not a catalog set; use its page row.
  const setMembers = completeSet?.length
    ? completeSet
    : matches.filter((entry) => entry.collection?.setId === activeSet);
  const rows = (view === 'collections' ? setMembers : matches)
    .filter((entry) => !compatibleOnly || accepts(drive, entry))
    .toSorted((a, b) =>
      view === 'collections'
        ? a.collection!.ordinal - b.collection!.ordinal
        : (sort === 'size' ? a.disk.size - b.disk.size : 0) ||
          natural.compare(displayName(a), displayName(b)),
    );
  const selected = rows.find(({ id }) => id === selectedId) ?? rows[0];
  const context = selected ? selected.collection : view === 'collections' ? group : null;
  const activeTreeSet = view === 'images' ? (selected?.collection?.setId ?? null) : activeSet;
  const canTarget = drives.includes(drive);
  const reason = !selected
    ? 'Select a media item'
    : !available(selected.disk)
      ? selected.disk.availability
      : !canTarget
        ? 'No compatible drive available'
        : !accepts(drive, selected)
          ? `Incompatible with ${targetLabel(drive)}`
          : `Compatible with ${targetLabel(drive)}`;
  const block = !selected || !accepts(drive, selected) ? reason : insertionBlock(selected);
  const columns: CSSProperties & { '--wb-media-split': string } = {
    '--wb-media-split': `${split}%`,
  };

  function changeView(next: View) {
    if (selected) {
      select(selected.id);
      setSetId(selected.collection?.setId ?? null);
    }
    setView(next);
    try {
      localStorage.setItem(preference, next);
    } catch {
      /* The preference remains usable in this session. */
    }
  }

  function chooseSet(next: string) {
    setSetId(next);
    select('');
    if (view === 'images') {
      setView('collections');
      try {
        localStorage.setItem(preference, 'collections');
      } catch {
        /* The preference remains usable in this session. */
      }
    }
  }

  function insertRow(entry: CollectionMember) {
    if (accepts(drive, entry) && !insertionBlock(entry)) insert(entry);
  }

  function moveSelection(event: KeyboardEvent<HTMLTableRowElement>, index: number) {
    const next = { ArrowUp: index - 1, ArrowDown: index + 1, Home: 0, End: rows.length - 1 }[
      event.key
    ];
    if (next === undefined) return;
    event.preventDefault();
    const target = Math.min(rows.length - 1, Math.max(0, next));
    select(rows[target]!.id);
    event.currentTarget.closest('tbody')?.rows.item(target)?.focus();
  }

  return (
    <div className="wb-panel wb-media">
      <div className="wb-actions wb-media-toolbar">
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
        {view === 'images' && (
          <label>
            Sort images{' '}
            <select value={sort} onChange={(event) => setSort(event.target.value)}>
              <option value="label">Name</option>
              <option value="size">Capacity</option>
            </select>
          </label>
        )}
        <details className="wb-media-filters">
          <summary>
            <MediaBrowserIcon icon="filter" /> Filters{compatibleOnly ? ' (1)' : ''}
          </summary>
          <label>
            <input
              type="checkbox"
              checked={compatibleOnly}
              onChange={(event) => {
                setOffset(0);
                setFilter({ target: drive, enabled: event.target.checked });
              }}
            />{' '}
            Compatible only
          </label>
        </details>
        {readPage && (offset > 0 || page?.nextOffset != null) && (
          <div className="wb-actions wb-media-pages" aria-label="Media library pages">
            <button
              type="button"
              disabled={offset === 0}
              onClick={() => setOffset(Math.max(0, offset - 50))}
            >
              Previous page
            </button>
            <button
              type="button"
              disabled={page?.nextOffset == null}
              onClick={() => {
                if (page?.nextOffset != null) setOffset(page.nextOffset);
              }}
            >
              Next page
            </button>
          </div>
        )}
      </div>
      <div className="wb-media-columns" style={columns}>
        <nav className="wb-inset wb-media-tree" id={treeId} aria-label="Software collections">
          <strong>
            <MediaBrowserIcon icon="folder" /> Collections
          </strong>
          <ul>
            {buildTree(hierarchy).map((node) => (
              <TreeBranch
                key={node.id}
                node={node}
                active={activeTreeSet}
                expand={!!normalized}
                choose={chooseSet}
              />
            ))}
          </ul>
          {matches.some(({ collection }) => !collection) && (
            <button type="button" onClick={() => changeView('images')}>
              Uncollected media
            </button>
          )}
        </nav>
        <div
          className="wb-media-splitter"
          role="separator"
          aria-label="Resize collections pane"
          aria-orientation="vertical"
          aria-controls={treeId}
          aria-valuemin={20}
          aria-valuemax={50}
          aria-valuenow={split}
          tabIndex={0}
          onKeyDown={(event) => {
            const step = { ArrowLeft: -5, ArrowRight: 5, Home: -100, End: 100 }[event.key];
            if (step === undefined) return;
            event.preventDefault();
            setSplit((value) => Math.min(50, Math.max(20, value + step)));
          }}
          onPointerDown={(event) => {
            if (event.button !== 0) return;
            event.currentTarget.focus();
            event.currentTarget.setPointerCapture(event.pointerId);
          }}
          onPointerMove={(event) => {
            if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
            const bounds = event.currentTarget.parentElement!.getBoundingClientRect();
            setSplit(
              Math.min(
                50,
                Math.max(20, Math.round((100 * (event.clientX - bounds.left)) / bounds.width)),
              ),
            );
          }}
        />
        <div className="wb-media-content">
          <nav className="wb-inset wb-media-breadcrumb" aria-label="Media location">
            <MediaBrowserIcon icon="folder" />
            <ol>
              <li>Collections</li>
              {context &&
                levels.map((level) => (
                  <li key={level} aria-current={level === 'set' ? 'location' : undefined}>
                    {context[level]}
                  </li>
                ))}
              {!context && view === 'images' && <li aria-current="location">Image List</li>}
            </ol>
          </nav>
          <div className="wb-inset wb-media-list">
            {serverPage && state.status === 'error' ? (
              <p role="alert">
                {state.error instanceof Error
                  ? state.error.message
                  : 'Could not load the media library'}{' '}
                <button type="button" onClick={reload}>
                  Retry
                </button>
              </p>
            ) : serverPage && state.status === 'loading' ? (
              <p role="status">Loading media…</p>
            ) : (
              <>
                {readSet && loadSet && setRequest.state.status === 'error' && (
                  <p role="alert">
                    Could not load the complete media set.{' '}
                    <button type="button" onClick={setRequest.reload}>
                      Retry
                    </button>
                  </p>
                )}
                <table role="grid" aria-label="Media items">
                  <thead>
                    <tr>
                      <th scope="col" className="wb-media-number">
                        #
                      </th>
                      <th scope="col">Media Item</th>
                      <th scope="col" className="wb-media-format">
                        Format
                      </th>
                      <th scope="col" className="wb-media-capacity">
                        Capacity
                      </th>
                      {drives.map((index) => (
                        <th scope="col" key={index} className="wb-media-bay">
                          {targetLabel(index)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((entry, index) => {
                      const { disk } = entry;
                      return (
                        <tr
                          key={entry.id}
                          aria-label={displayName(entry)}
                          aria-selected={entry.id === selected?.id}
                          tabIndex={entry.id === selected?.id ? 0 : -1}
                          draggable={!!onDrag && drives.some((bay) => accepts(bay, entry))}
                          onDragStart={(event) => {
                            event.dataTransfer.setData('text/plain', displayName(entry));
                            event.dataTransfer.effectAllowed = 'copy';
                            onDrag?.(entry);
                            select(entry.id);
                          }}
                          onDragEnd={() => onDrag?.(null)}
                          onFocus={() => select(entry.id)}
                          onClick={(event) => {
                            select(entry.id);
                            event.currentTarget.focus();
                          }}
                          onDoubleClick={() => insertRow(entry)}
                          onKeyDown={(event) => moveSelection(event, index)}
                        >
                          <td>{entry.collection?.ordinal ?? '—'}</td>
                          <td>
                            <span className="wb-media-filename">
                              <MediaBrowserIcon icon={mediaBrowserIcon(disk)} />
                              <span title={displayName(entry)}>{displayName(entry)}</span>
                            </span>
                          </td>
                          <td>{disk.format.toUpperCase()}</td>
                          <td
                            className={disk.format === 'iso' ? 'wb-media-optical-size' : undefined}
                          >
                            {capacity(disk.size)}
                          </td>
                          {drives.map((bay) => {
                            const admitted = accepts(bay, entry);
                            const text = available(disk)
                              ? `${admitted ? 'Compatible' : 'Incompatible'} with ${targetLabel(bay)}`
                              : `${disk.availability} · ${targetLabel(bay)}`;
                            return (
                              <td key={bay} title={text}>
                                <span role="img" aria-label={text}>
                                  <MediaBrowserIcon icon={admitted ? 'yes' : 'no'} />
                                </span>
                              </td>
                            );
                          })}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                {!rows.length && (
                  <p role="status">
                    {compatibleOnly ? 'No compatible media in this view.' : 'No matching media.'}
                  </p>
                )}
              </>
            )}
          </div>
          <details className="wb-media-inspector" open>
            <summary>Media Properties</summary>
            {selected ? (
              <div className="wb-inset wb-media-properties">
                <MediaBrowserIcon icon={mediaBrowserIcon(selected.disk)} large />
                <div>
                  <h2>{displayName(selected)}</h2>
                  <dl>
                    <dt>Filename</dt>
                    <dd>{selected.disk.filename}</dd>
                    {selected.collection &&
                      levels.map((level) => (
                        <Property
                          key={level}
                          label={
                            level === 'set'
                              ? 'Media Set'
                              : level === 'title'
                                ? 'Collection'
                                : level === 'release'
                                  ? 'Release'
                                  : 'Distribution'
                          }
                          value={selected.collection![level]}
                        />
                      ))}
                    {selected.disk.format === 'iso' ? (
                      <Property label="Format" value="ISO (CD-ROM)" />
                    ) : (
                      <>
                        <Property label="Format" value={selected.disk.format.toUpperCase()} />
                        <Property label="Geometry" value={selected.disk.geometry ?? 'Unknown'} />
                      </>
                    )}
                    <Property label="Capacity" value={capacity(selected.disk.size)} />
                    {canTarget && supportedCapacities && drive !== 'optical' && (
                      <Property
                        label={`Drive ${driveLabels[drive]} media`}
                        value={`${supportedCapacities(drive).join(', ')} KiB`}
                      />
                    )}
                    <Property label="Availability" value={selected.disk.availability} />
                    <Property label="Compatibility" value={reason} />
                    <Property label="Access" value="Private library · write protected" />
                  </dl>
                  {selected.collection && view === 'images' && (
                    <button type="button" onClick={() => changeView('collections')}>
                      Open Collection
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <p className="wb-inset">No media item selected.</p>
            )}
          </details>
        </div>
      </div>
      <div className="wb-actions wb-media-action-bar">
        <label>
          Target drive{' '}
          <select
            value={canTarget ? drive : ''}
            disabled={!drives.length}
            onChange={(event) => {
              const next = drives.find((index) => String(index) === event.target.value);
              if (next !== undefined) onDrive(next);
            }}
          >
            {!drives.length && <option value="">No drives</option>}
            {drives.map((index) => (
              <option key={index} value={index}>
                {targetLabel(index)}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          aria-describedby={statusId}
          disabled={block !== null}
          onClick={() => selected && insertRow(selected)}
        >
          <MediaBrowserIcon icon="insert" /> Insert
        </button>
        {clone && (
          <button
            type="button"
            title={selected?.disk.capacity ? undefined : reason}
            disabled={!selected || selected.disk.capacity === null}
            onClick={() => selected && clone(selected)}
          >
            <MediaBrowserIcon icon="copy" /> Create Writable Copy
          </button>
        )}
        <span className="wb-media-status" id={statusId} role="status">
          <MediaBrowserIcon icon={block ? 'no' : 'yes'} /> {block || reason}
        </span>
      </div>
      {message && (
        <p className="wb-media-feedback" role="status">
          {message}
        </p>
      )}
    </div>
  );
}

function Property({ label, value }: { label: string; value: string }) {
  return (
    <>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </>
  );
}
