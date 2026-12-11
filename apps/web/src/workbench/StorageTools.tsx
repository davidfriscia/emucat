import { useCallback, useEffect, useRef, useState } from 'react';
import { Download, HardDrive, Save } from 'lucide-react';
import { useAsync } from '../useAsync';
import { driveLabels, geometryBytes, type DriveIndex } from './adapter';
import type { CollectionMember, WorkbenchLibrary } from './library-media';
import { mediaDigest, type LocalMediaRepository } from './local-media';
import {
  personalFormats,
  personalMember,
  validateRawGeometry,
  type PersonalCapacity,
} from './personal-media';
import type { useWorkbenchSession } from './session';

type Guest = ReturnType<typeof useWorkbenchSession>;

function download(label: string, bytes: ArrayBuffer) {
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }));
  const link = document.createElement('a');
  link.download = `${label.replace(/[^a-zA-Z0-9._ -]/g, '_')}.img`;
  link.href = url;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function StorageManager({ guest }: { guest: Guest }) {
  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const [rowId, setRowId] = useState('');
  const stopped = guest.state === 'Stopped';
  const safe = stopped && !guest.pending;
  const source = guest.storageSource;
  const rows = guest.storageRows;
  const row = rows.find(({ id }) => id === rowId) ?? rows[0];
  const choices = new Set(
    rows
      .filter(({ id, writable, dirty }) => writable && dirty && selected[id] !== false)
      .map(({ id }) => id),
  );
  return (
    <div className="wb-panel wb-storage">
      <div className="wb-storage-readout">
        <HardDrive size={16} aria-hidden />
        <strong>
          {guest.state}
          {guest.pending ? ' · Operation pending' : ''}
        </strong>
        <span>
          {source?.state === 'available'
            ? `Local HDD · ${source.revision}`
            : source?.state === 'unavailable'
              ? `Local HDD unavailable · ${source.reason}`
              : source?.state === 'absent'
                ? 'No local HDD · Initial image'
                : source?.state === 'volatile'
                  ? `Volatile HDD · ${source.reason}`
                  : 'Local HDD source not selected'}
        </span>
      </div>
      {source?.state === 'unavailable' && guest.state === 'Ready' && (
        <div className="wb-actions">
          <button disabled={guest.pending} onClick={() => guest.start()}>
            Recheck Local
          </button>
          {source.recoveryRevision && (
            <button
              disabled={guest.pending}
              onClick={() => {
                if (window.confirm(`Recover verified prior revision ${source.recoveryRevision}?`))
                  guest.recoverHardDisk();
              }}
            >
              Recover Previous
            </button>
          )}
          {source.canDiscardFirstAttempt && (
            <button
              disabled={guest.pending}
              onClick={() => {
                if (
                  window.confirm(
                    'Discard the unverified first attempt? This removes only its incomplete local files.',
                  )
                )
                  guest.recoverHardDisk();
              }}
            >
              Discard Unverified Attempt
            </button>
          )}
          <button
            disabled={guest.pending}
            onClick={() => {
              if (
                window.confirm(
                  'Start from the initial image without replacing the unavailable local disk?',
                )
              )
                guest.start(true);
            }}
          >
            Start from Initial Image
          </button>
        </div>
      )}
      <div className="wb-storage-list">
        <table>
          <thead>
            <tr>
              <th>Selected</th>
              <th>Media</th>
              <th>Local source</th>
              <th>Working state</th>
              <th>Save outcome</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((entry) => (
              <tr key={entry.id}>
                <td>
                  <input
                    aria-label={`Select ${entry.media.kind === 'hard-disk' ? 'hard disk' : entry.media.label}`}
                    type="checkbox"
                    checked={choices.has(entry.id)}
                    disabled={!safe || !entry.writable || !entry.dirty}
                    onChange={(event) =>
                      setSelected({ ...selected, [entry.id]: event.target.checked })
                    }
                  />
                </td>
                <td>
                  <button onClick={() => setRowId(entry.id)}>
                    {entry.media.kind === 'hard-disk'
                      ? 'Hard disk · Position 0'
                      : entry.media.label}
                  </button>
                </td>
                <td>
                  {entry.revision ? 'Available' : entry.writable ? 'Not saved' : 'Unavailable'}
                </td>
                <td>{guest.mediaState(entry)}</td>
                <td>{entry.outcome || '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {row && (
        <p className="wb-note">
          Exact CHS: {row.media.chs.join(' × ')} · {row.id} · Local revision:{' '}
          {row.revision ?? 'none'}
        </p>
      )}
      <div className="wb-actions">
        <button disabled={!safe || !choices.size} onClick={() => guest.saveLocal(choices)}>
          <Save size={14} aria-hidden /> Save Local
        </button>
        {row?.conflict && (
          <button
            disabled={!safe}
            onClick={() => {
              const conflict = row.conflict;
              if (
                conflict &&
                window.confirm(
                  `Replace Local revision ${conflict.revision} (SHA-256 ${conflict.sha256}) with the working image?`,
                )
              )
                guest.saveLocal(new Set([row.id]), { id: row.id, revision: conflict.revision });
            }}
          >
            Review and Overwrite Local
          </button>
        )}
        <button
          disabled={!safe || !row}
          onClick={() => {
            if (!row) return;
            const bytes = guest.workingImage(row.id);
            if (bytes)
              download(row.media.kind === 'hard-disk' ? 'hard-disk' : row.media.label, bytes);
          }}
        >
          <Download size={14} aria-hidden /> Export Working Image
        </button>
      </div>
      <p className="wb-note">
        Finish guest filesystem writes before Stop. Local images stay in this application origin,
        account, browser profile and device. They are not a backup or synced copy.
      </p>
      {guest.message && <p role="status">{guest.message}</p>}
    </div>
  );
}

export function SessionMediaPool({
  guest,
  insert,
}: {
  guest: Guest;
  insert: (member: CollectionMember) => void;
}) {
  const floppies = guest.storageRows.filter(({ media }) => media.kind === 'personal-floppy');
  return (
    <div className="wb-panel wb-storage">
      <div className="wb-storage-readout">
        <strong>Session working copies</strong>
      </div>
      <ul className="wb-storage-list">
        {floppies.map((entry) => {
          if (entry.media.kind !== 'personal-floppy') return null;
          const drive = guest.drives.findIndex(({ mounted }) => mounted?.disk.id === entry.id);
          const member = personalMember(entry.media, entry.digest);
          return (
            <li key={entry.id}>
              <strong>{entry.media.label}</strong> ·{' '}
              {drive >= 0 ? `Mounted in ${driveLabels[drive]}` : 'Ejected working copy'} ·{' '}
              {guest.mediaState(entry)}
              <button disabled={guest.pending || drive >= 0} onClick={() => insert(member)}>
                Reinsert
              </button>
            </li>
          );
        })}
      </ul>
      {!floppies.length && <p>No personal media acquired for this session.</p>}
      <p className="wb-note">Eject keeps the working copy. It does not save to Local.</p>
    </div>
  );
}

export function PersonalLibrary({
  repository,
  guest,
  library,
  clone,
  setClone,
  insert,
  bays,
  bay,
  setBay,
  capacities,
  compatible,
  onDrag,
}: {
  repository: LocalMediaRepository;
  guest: Guest;
  library: WorkbenchLibrary;
  clone: CollectionMember | null;
  setClone: (member: CollectionMember | null) => void;
  insert: (member: CollectionMember) => void;
  bays: readonly DriveIndex[];
  bay: DriveIndex;
  setBay: (bay: DriveIndex) => void;
  capacities: readonly PersonalCapacity[];
  compatible: (member: CollectionMember) => boolean;
  onDrag: (member: CollectionMember | null) => void;
}) {
  const read = useCallback((signal: AbortSignal) => repository.list(signal), [repository]);
  const { state, reload } = useAsync(read);
  const seenEpoch = useRef(guest.storageEpoch);
  useEffect(() => {
    if (seenEpoch.current === guest.storageEpoch) return;
    seenEpoch.current = guest.storageEpoch;
    reload();
  }, [guest.storageEpoch, reload]);
  const [query, search] = useState('');
  const [display, setDisplay] = useState('Details');
  const [id, select] = useState('');
  const [mode, setMode] = useState<'blank' | 'import' | 'rename' | null>(null);
  const [label, setLabel] = useState('');
  const [capacity, setCapacity] = useState<PersonalCapacity>(capacities[0] ?? 360);
  const [image, setImage] = useState<File | null>(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const active = useRef<AbortController | null>(null);
  const attempt = useRef<{ id: string; fingerprint: string } | null>(null);
  useEffect(() => () => active.current?.abort(), []);

  const items = state.status === 'success' ? state.data : [];
  const current = items.find((item) => item.state === 'available' && item.media.id === id);
  const selected = current?.state === 'available' ? current : null;
  const member = selected && personalMember(selected.media, selected.sha256);
  const working = guest.storageRows.find((row) => row.id === id);
  const mounted = guest.drives.findIndex(({ mounted }) => mounted?.disk.id === id);
  const admission = ['Ready', 'Running', 'Paused', 'Stopped'].includes(guest.state);
  const idle = !busy && !guest.pending;
  const canWrite = idle && repository.canWrite;

  function run(action: (signal: AbortSignal) => Promise<void>) {
    if (!idle || active.current) return;
    const operation = new AbortController();
    active.current = operation;
    setBusy(true);
    setMessage('');
    void action(operation.signal)
      .catch((error: unknown) => {
        if (!operation.signal.aborted)
          setMessage(
            error instanceof Error ? error.message : 'The personal media operation failed.',
          );
      })
      .finally(() => {
        active.current = null;
        if (!operation.signal.aborted) setBusy(false);
      });
  }

  function openForm(next: typeof mode) {
    setClone(null);
    setLabel(next === 'rename' ? (selected?.media.label ?? '') : '');
    setImage(null);
    setMode(next);
  }

  function submit() {
    const name = label.trim() || (clone ? `${clone.disk.label} copy`.slice(0, 120) : '');
    if (!name) return;
    run(async (signal) => {
      if (mode === 'rename' && !clone && selected && !working) {
        const source = await repository.discover(selected.media, signal);
        if (source.state !== 'available' || source.revision !== selected.revision)
          throw new Error('The saved floppy has changed. Refresh the library before renaming it.');
        await repository.save(
          { ...selected.media, label: name },
          source.bytes,
          selected.revision,
          signal,
        );
      } else {
        const size = geometryBytes(personalFormats[capacity]);
        const chs = clone?.disk.chs ?? personalFormats[clone?.disk.capacity ?? capacity];
        const source = clone
          ? await library.readDisk(clone.disk, signal)
          : mode === 'import'
            ? await (() => {
                if (!image || image.size !== size || !/\.(img|ima|raw|dsk)$/i.test(image.name))
                  throw new Error('Select a RAW floppy image with the exact chosen format.');
                return image.arrayBuffer();
              })()
            : new ArrayBuffer(size);
        validateRawGeometry(source, chs, true);
        if (
          clone &&
          (clone.disk.capacity === null || (await mediaDigest(source)) !== clone.disk.sha256)
        )
          throw new Error('The original library floppy could not be verified.');
        const provenance = clone
          ? {
              kind: 'library' as const,
              imageId: clone.disk.id,
              releaseId: clone.collection?.releaseId ?? null,
              sha256: clone.disk.sha256,
            }
          : mode === 'import' && image
            ? { kind: 'import' as const, filename: image.name }
            : { kind: 'blank' as const };
        const fingerprint = JSON.stringify([name, chs, provenance, await mediaDigest(source)]);
        if (attempt.current?.fingerprint !== fingerprint)
          attempt.current = { id: crypto.randomUUID(), fingerprint };
        const media = {
          kind: 'personal-floppy' as const,
          id: attempt.current.id,
          label: name,
          chs,
          provenance,
        };
        await repository.save(media, source, null, signal);
        if (signal.aborted) return;
        select(media.id);
      }
      if (signal.aborted) return;
      attempt.current = null;
      openForm(null);
      reload();
      setMessage('Personal floppy saved locally.');
    });
  }

  return (
    <div className="wb-panel wb-storage">
      <div className="wb-actions">
        <input
          aria-label="Search personal floppies"
          value={query}
          onChange={(event) => search(event.target.value)}
        />
        <select
          aria-label="Personal library view"
          value={display}
          onChange={(event) => setDisplay(event.target.value)}
        >
          <option>Details</option>
          <option>Icons</option>
        </select>
        <button disabled={!idle} onClick={reload}>
          Refresh
        </button>
        <button disabled={!canWrite || !capacities.length} onClick={() => openForm('blank')}>
          New Blank
        </button>
        <button disabled={!canWrite || !capacities.length} onClick={() => openForm('import')}>
          Import RAW
        </button>
      </div>
      {state.status === 'loading' && <p role="status">Checking Local storage…</p>}
      {!repository.canWrite && (
        <p role="status">This browser does not support verified Local writes.</p>
      )}
      {state.status === 'error' && (
        <p role="alert">
          {state.error instanceof Error ? state.error.message : 'Local storage unavailable.'}
        </p>
      )}
      <ul className={`wb-storage-list wb-personal-${display.toLowerCase()}`}>
        {items.map((entry) => {
          if (entry.state === 'unavailable')
            return (
              <li key={entry.id}>
                {entry.id} · Unavailable · {entry.reason}
                {(entry.recoveryRevision || entry.canDiscardFirstAttempt) &&
                  !guest.storageRows.some(({ id }) => id === entry.id) && (
                    <button
                      disabled={!canWrite}
                      onClick={() => {
                        if (
                          !window.confirm(
                            entry.recoveryRevision
                              ? 'Recover the previous verified image?'
                              : 'Discard the unverified first attempt?',
                          )
                        )
                          return;
                        run(async (signal) => {
                          const media = { kind: 'personal-floppy' as const, id: entry.id };
                          if (entry.recoveryRevision)
                            await repository.recover(media, entry.recoveryRevision, signal);
                          else await repository.discardFirstAttempt(media, signal);
                          if (!signal.aborted) reload();
                        });
                      }}
                    >
                      {entry.recoveryRevision ? 'Recover Previous' : 'Discard Unverified Attempt'}
                    </button>
                  )}
              </li>
            );
          if (!entry.media.label.toLowerCase().includes(query.trim().toLowerCase())) return null;
          const row = guest.storageRows.find(({ id }) => id === entry.media.id);
          const drive = guest.drives.findIndex(
            ({ mounted }) => mounted?.disk.id === entry.media.id,
          );
          return (
            <li key={entry.media.id}>
              <button
                aria-pressed={id === entry.media.id}
                onClick={() => select(entry.media.id)}
                draggable={idle && admission && drive < 0}
                onDragStart={(event) => {
                  event.dataTransfer.effectAllowed = 'copy';
                  event.dataTransfer.setData(
                    'application/x-emucat-personal-floppy',
                    entry.media.id,
                  );
                  onDrag(personalMember(entry.media, entry.sha256));
                }}
                onDragEnd={() => onDrag(null)}
              >
                {entry.media.label} · {geometryBytes(entry.media.chs) / 1024} KiB ·{' '}
                {entry.media.id.slice(0, 8)}
              </button>
              {display === 'Details' && (
                <span>
                  {' '}
                  · Local
                  {drive >= 0
                    ? ` · Mounted in ${driveLabels[drive]}`
                    : row
                      ? ' · Ejected working copy'
                      : ''}
                  {row && ` · ${guest.mediaState(row)}`}
                </span>
              )}
            </li>
          );
        })}
      </ul>
      {selected && (
        <p className="wb-note">
          {selected.media.chs.join(' × ')} · {selected.media.provenance.kind} · {selected.media.id}
        </p>
      )}
      {(mode || clone) && (
        <form
          className="wb-actions"
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <label>
            Name{' '}
            <input
              value={label}
              maxLength={120}
              required={!clone}
              placeholder={clone ? `${clone.disk.label} copy` : undefined}
              onChange={(event) => setLabel(event.target.value)}
            />
          </label>
          {!clone && mode !== 'rename' && (
            <label>
              Format{' '}
              <select
                aria-label="Format"
                value={capacity}
                onChange={(event) => {
                  const value = Number(event.target.value);
                  if (value === 360 || value === 1200 || value === 1440) setCapacity(value);
                }}
              >
                {capacities.map((value) => (
                  <option value={value} key={value}>
                    {value.toLocaleString('en-US')} KiB
                  </option>
                ))}
              </select>
            </label>
          )}
          {!clone && mode === 'import' && (
            <input
              aria-label="RAW floppy image"
              type="file"
              required
              accept=".img,.ima,.raw,.dsk"
              onChange={(event) => setImage(event.target.files?.[0] ?? null)}
            />
          )}
          <button disabled={!canWrite}>
            {mode === 'rename' && !clone ? 'Save Name' : 'Create Local Copy'}
          </button>
          <button type="button" disabled={!idle} onClick={() => openForm(null)}>
            Cancel
          </button>
        </form>
      )}
      <div className="wb-actions">
        <label>
          Drive{' '}
          <select
            aria-label="Drive"
            value={bay}
            onChange={(event) => {
              const next = bays.find((value) => value === Number(event.target.value));
              if (next !== undefined) setBay(next);
            }}
          >
            {bays.map((value) => (
              <option key={value} value={value}>
                {driveLabels[value]}
              </option>
            ))}
          </select>
        </label>
        <button
          disabled={!idle || !admission || !member || !compatible(member) || mounted >= 0}
          onClick={() => member && insert(member)}
        >
          Insert
        </button>
        <button
          disabled={!idle || !admission || mounted < 0}
          onClick={() => {
            const drive = bays.find((value) => value === mounted);
            if (drive !== undefined) guest.exchange(drive, null);
          }}
        >
          Eject
        </button>
        <button disabled={!canWrite || !selected || !!working} onClick={() => openForm('rename')}>
          Rename
        </button>
        <button
          disabled={!idle || !selected}
          onClick={() =>
            selected &&
            run(async (signal) => {
              const source = await repository.discover(selected.media, signal);
              if (source.state !== 'available' || source.revision !== selected.revision)
                throw new Error(
                  'The saved floppy has changed. Refresh the library before exporting it.',
                );
              download(selected.media.label, source.bytes);
            })
          }
        >
          Export Local Image
        </button>
        <button
          disabled={!canWrite || !selected || !!working}
          onClick={() => {
            if (
              selected &&
              !working &&
              window.confirm(
                `Delete the Local copy of ${selected.media.label} (${selected.media.id})?`,
              )
            )
              run(async (signal) => {
                const { cleanupPending } = await repository.delete(
                  selected.media,
                  selected.revision,
                  signal,
                );
                if (!signal.aborted) {
                  select('');
                  reload();
                  setMessage(
                    cleanupPending
                      ? 'The deletion is committed, but its storage space could not be reclaimed.'
                      : 'The Local floppy was deleted.',
                  );
                }
              });
          }}
        >
          Delete Local Copy
        </button>
      </div>
      <p className="wb-note">
        Blank images are unformatted. Format them in the guest. Duplicate names are allowed; the
        identifier distinguishes each disk.
      </p>
      {message && <p role="status">{message}</p>}
    </div>
  );
}
