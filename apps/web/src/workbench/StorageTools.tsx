import { useCallback, useEffect, useRef, useState } from 'react';
import { Download, HardDrive, Save } from 'lucide-react';
import type { BrowserVmIdentity, PersistentSave } from '@emucat/contracts';
import { changeServerPersonalFloppy, listServerPersonalFloppies } from '../api';
import { nvramCapabilityLabel } from '../nvram-labels';
import { useAsync } from '../useAsync';
import { driveLabels, geometryBytes, type DriveIndex } from './adapter';
import type { CollectionMember, WorkbenchLibrary } from './library-media';
import { mediaDigest, type LocalMediaRepository } from './local-media';
import { nvramChanged, resolveNvram, summarizeNvram } from './nvram';
import {
  personalFormats,
  personalMember,
  validateRawGeometry,
  type PersonalCapacity,
} from './personal-media';
import type { useWorkbenchSession } from './session';
import {
  acquireServer,
  discoverServer,
  publishServer,
  ServerSaveError,
  type SourceSummary,
} from './server-media';

type Guest = ReturnType<typeof useWorkbenchSession>;
const sourceText = (source: SourceSummary) =>
  source.state === 'available'
    ? `Available · ${source.revision}`
    : source.state === 'unavailable'
      ? `Unavailable · ${source.reason}`
      : 'Absent';

function NvramStorage({ guest }: { guest: Guest }) {
  const nvram = guest.nvram;
  if (!nvram)
    return (
      <div role="group" aria-label="NVRAM settings">
        <strong>NVRAM</strong>
        <div className="wb-note">{nvramCapabilityLabel[guest.nvramCapability]}</div>
      </div>
    );
  const { copy, sources, legacySources } = nvram;
  const ready = guest.state === 'Ready' && !guest.pending;
  const stopped = guest.state === 'Stopped' && !guest.pending;
  const labels = { local: 'Local', server: 'Server' } as const;
  function changes(key: keyof typeof labels) {
    const source = sources?.[key];
    return (
      !!copy &&
      !copy.captureError &&
      source?.state !== 'disabled' &&
      (!!copy.attempts[key] ||
        (source?.state === 'verified' &&
          (nvramChanged(source, copy.value, copy.reset) || !!copy.failures[key])))
    );
  }
  return (
    <div role="group" aria-label="NVRAM settings">
      <strong>NVRAM</strong>
      {nvram.dirty && <span> · Modified or save incomplete</span>}
      {copy?.captureError && (
        <div className="wb-note" role="status">
          Not captured: {copy.captureError} Stored copies are unchanged. Restart to retry with the
          previous seed, or explicitly Reset NVRAM.
        </div>
      )}
      {!copy && sources && resolveNvram(sources, legacySources) === 'choose' && (
        <div className="wb-note">Choose a verified source or Initial.</div>
      )}
      {(['local', 'server'] as const).map((key) => {
        const source = sources?.[key];
        const summary = source && summarizeNvram(source);
        const legacy = legacySources && summarizeNvram(legacySources[key]);
        return (
          <div className="wb-note" key={key}>
            {labels[key]}:{' '}
            {key === 'server' && !guest.serverEnabled
              ? 'Disabled'
              : !summary
                ? 'Not checked'
                : summary.state === 'available'
                  ? `Available · Saved revision ${summary.revision}`
                  : summary.state === 'absent'
                    ? summary.revision
                      ? `Initial · Reset revision ${summary.revision}`
                      : 'No saved copy'
                    : sourceText(summary)}
            {copy?.conflicts[key] && ' · Divergent'}
            {copy?.failures[key] && ` · ${copy.failures[key]}`}
            {legacy?.state === 'available' && (
              <div>
                Legacy seed · Revision {legacy.revision}
                {summary?.state === 'absent' &&
                  summary.revision &&
                  ' · Not used automatically after saved Reset'}
              </div>
            )}
            {legacy?.state === 'unavailable' && <div>Legacy seed · {sourceText(legacy)}</div>}
            {legacy &&
              copy?.legacyOrigin?.source === key &&
              (legacy.state !== 'available' || legacy.revision !== copy.legacyOrigin.revision) && (
                <div>The legacy seed changed or became unavailable after selection.</div>
              )}
          </div>
        );
      })}
      <div className="wb-actions">
        {(ready || stopped) && <button onClick={() => nvram.review()}>Review NVRAM Copies</button>}
        {(ready || stopped) &&
          sources?.local.state === 'unavailable' &&
          sources.local.recoveryRevision &&
          !copy?.attempts.local && (
            <button
              onClick={() => {
                if (
                  window.confirm(
                    'Discard the incomplete Local NVRAM save and keep the previous verified revision, if any?',
                  )
                )
                  nvram.review(true);
              }}
            >
              Recover Local NVRAM
            </button>
          )}
        {ready && sources && !copy && (
          <>
            {(['local', 'server'] as const).map(
              (key) =>
                summarizeNvram(sources[key]).state === 'available' && (
                  <button key={key} onClick={() => nvram.choose(key)}>
                    Start with {labels[key]} NVRAM
                  </button>
                ),
            )}
            {legacySources &&
              (['local', 'server'] as const).map(
                (key) =>
                  summarizeNvram(legacySources[key]).state === 'available' && (
                    <button key={`legacy-${key}`} onClick={() => nvram.choose(`legacy-${key}`)}>
                      Start with {labels[key]} Legacy NVRAM
                    </button>
                  ),
              )}
            <button
              onClick={() => {
                if (window.confirm('Start with Initial NVRAM without replacing any stored copy?'))
                  nvram.choose('initial');
              }}
            >
              Start with Initial NVRAM
            </button>
          </>
        )}
        {copy && (
          <>
            {(['local', 'server'] as const).map(
              (key) =>
                sources?.[key].state !== 'disabled' && (
                  <button
                    key={key}
                    disabled={!stopped || !changes(key)}
                    onClick={() => nvram.save(key)}
                  >
                    {copy.failures[key] ? 'Retry' : 'Save'} NVRAM {labels[key]}
                  </button>
                ),
            )}
            {sources?.server.state !== 'disabled' && (
              <button
                disabled={!stopped || (!changes('local') && !changes('server'))}
                onClick={() => nvram.save('both')}
              >
                Save NVRAM Both
              </button>
            )}
            <button
              disabled={
                !stopped ||
                (!copy.value && !nvram.raw && !copy.captureError) ||
                Object.keys(copy.attempts).length > 0
              }
              onClick={nvram.reset}
            >
              Reset NVRAM
            </button>
          </>
        )}
      </div>
    </div>
  );
}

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
      .filter(
        ({ id, dirty, localSaveable, serverSaveable }) =>
          (localSaveable || serverSaveable) && (selected[id] ?? dirty),
      )
      .map(({ id }) => id),
  );
  const anyLocal = rows.some(({ id, localSaveable }) => choices.has(id) && localSaveable);
  const anyServer = rows.some(({ id, serverSaveable }) => choices.has(id) && serverSaveable);
  return (
    <div className="wb-panel wb-storage">
      <NvramStorage guest={guest} />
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
                ? guest.serverEnabled
                  ? 'No Local HDD'
                  : 'No local HDD · Initial image'
                : source?.state === 'volatile'
                  ? `Volatile HDD · ${source.reason}`
                  : 'Local HDD source not selected'}
        </span>
      </div>
      {guest.sourceReview && (
        <div role="group" aria-label="Source selection">
          <strong>
            {guest.sourceReview.target.kind === 'hard-disk'
              ? 'Hard disk'
              : guest.sourceReview.target.member.disk.label}{' '}
            ·{' '}
            {guest.sourceReview.resolution === 'choose'
              ? 'Choose a verified source'
              : 'No safe source'}
          </strong>
          <div className="wb-note">Local: {sourceText(guest.sourceReview.sources.local)}</div>
          <div className="wb-note">Server: {sourceText(guest.sourceReview.sources.server)}</div>
          {guest.sourceReview.sources.local.state === 'available' &&
            guest.sourceReview.sources.server.state === 'available' &&
            guest.sourceReview.sources.local.sha256 !==
              guest.sourceReview.sources.server.sha256 && (
              <div className="wb-note">
                Divergent content. Choosing a source does not authorize replacing the other one.
              </div>
            )}
          <div className="wb-actions">
            {guest.sourceReview.sources.local.state === 'available' && (
              <button disabled={guest.pending} onClick={() => guest.chooseSource('local')}>
                Use Local
              </button>
            )}
            {guest.sourceReview.sources.server.state === 'available' && (
              <button disabled={guest.pending} onClick={() => guest.chooseSource('server')}>
                Use Server
              </button>
            )}
            <button disabled={guest.pending} onClick={() => guest.chooseSource()}>
              Recheck Sources
            </button>
            <button disabled={guest.pending} onClick={guest.cancelSourceReview}>
              Cancel
            </button>
          </div>
        </div>
      )}
      {source?.state === 'unavailable' && guest.state === 'Ready' && (
        <div className="wb-actions">
          {!guest.serverEnabled && (
            <button disabled={guest.pending} onClick={() => guest.start()}>
              Recheck Local
            </button>
          )}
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
          {!guest.serverEnabled && (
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
          )}
        </div>
      )}
      <div className="wb-storage-list">
        <table>
          <thead>
            <tr>
              <th>Selected</th>
              <th>Media</th>
              <th>Local source</th>
              {guest.serverEnabled && <th>Server source</th>}
              <th>Working state</th>
              <th>{guest.serverEnabled ? 'Local outcome' : 'Save outcome'}</th>
              {guest.serverEnabled && <th>Server outcome</th>}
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
                    disabled={!safe || (!entry.localSaveable && !entry.serverSaveable)}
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
                  {entry.hybrid
                    ? entry.hybrid.sources.local.state
                    : entry.revision
                      ? 'Available'
                      : entry.writable
                        ? 'Not saved'
                        : 'Unavailable'}
                </td>
                {guest.serverEnabled && (
                  <td>{entry.hybrid?.sources.server.state ?? 'Not supported'}</td>
                )}
                <td>{guest.mediaState(entry)}</td>
                <td>{entry.outcome || '—'}</td>
                {guest.serverEnabled && <td>{entry.hybrid?.serverOutcome || '—'}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {row && (
        <p className="wb-note">
          Exact CHS: {row.media.chs.join(' × ')} · {row.id} · Local revision:{' '}
          {row.revision ?? 'none'}
          {row.hybrid && (
            <>
              {' '}
              · Server: {sourceText(row.hybrid.sources.server)} · Started from:{' '}
              {row.hybrid.selected}
              {row.hybrid.sources.local.state === 'available' &&
                row.hybrid.sources.server.state === 'available' &&
                ` · ${row.hybrid.sources.local.sha256 === row.hybrid.sources.server.sha256 ? 'Identical content' : 'Divergent content'}`}
            </>
          )}
        </p>
      )}
      <div className="wb-actions">
        {guest.saving && <button onClick={guest.cancelSave}>Cancel Save</button>}
        <button disabled={!safe || !anyLocal} onClick={() => guest.saveLocal(choices)}>
          <Save size={14} aria-hidden /> Save Local
        </button>
        {guest.serverEnabled && (
          <>
            <button disabled={!safe || !anyServer} onClick={() => guest.saveServer(choices)}>
              <Save size={14} aria-hidden /> Save Server
            </button>
            <button
              disabled={!safe || (!anyLocal && !anyServer)}
              onClick={() => guest.saveBoth(choices)}
            >
              <Save size={14} aria-hidden /> Save Both
            </button>
            {row?.hybrid?.serverConflict && (
              <button
                disabled={!safe}
                onClick={() => {
                  const conflict = row.hybrid?.serverConflict;
                  if (
                    conflict &&
                    window.confirm(
                      `Replace Server revision ${conflict.revision} (SHA-256 ${conflict.sha256}) with the working image?`,
                    )
                  )
                    guest.saveServer(new Set([row.id]), {
                      id: row.id,
                      revision: conflict.revision,
                    });
                }}
              >
                Review and Overwrite Server
              </button>
            )}
            {row?.hybrid?.attempt && (
              <button disabled={!safe} onClick={() => guest.saveServer(new Set([row.id]))}>
                Reconcile Server Save
              </button>
            )}
            {(row?.hybrid?.localPending || row?.hybrid?.serverPending) && (
              <button
                disabled={!safe}
                onClick={() => {
                  if (
                    window.confirm(
                      'Skip the outstanding destinations for this media? The working image and verified commits will be kept. An unknown save may still be committed.',
                    )
                  )
                    guest.abandonSave(row.id);
                }}
              >
                Skip Outstanding Saves
              </button>
            )}
          </>
        )}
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
  vm,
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
  vm: BrowserVmIdentity;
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
  const [serverPages, showServerPages] = useState(1);
  const readServer = useCallback(
    async (signal: AbortSignal) => {
      const items: Awaited<ReturnType<typeof listServerPersonalFloppies>>['items'] = [];
      if (!guest.serverEnabled) return { items, next: null };
      let after: string | undefined;
      for (let index = 0; index < serverPages; index++) {
        const page = await listServerPersonalFloppies(
          AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
          after,
        );
        items.push(...page.items);
        if (!page.next) return { items, next: null };
        if (page.next === after) throw new Error('Server media pagination did not advance.');
        after = page.next;
      }
      return { items, next: after ?? null };
    },
    [guest.serverEnabled, serverPages],
  );
  const { state: serverList, reload: reloadServer } = useAsync(readServer);
  const refresh = () => {
    reload();
    reloadServer();
  };
  const seenEpoch = useRef(guest.storageEpoch);
  useEffect(() => {
    if (seenEpoch.current === guest.storageEpoch) return;
    seenEpoch.current = guest.storageEpoch;
    reload();
    reloadServer();
  }, [guest.storageEpoch, reload, reloadServer]);
  const [query, search] = useState('');
  const [display, setDisplay] = useState('Details');
  const [id, select] = useState('');
  const [mode, setMode] = useState<'blank' | 'import' | 'rename' | 'rename-server' | null>(null);
  const [destination, setDestination] = useState<'' | 'local' | 'server' | 'both'>('');
  const [label, setLabel] = useState('');
  const [capacity, setCapacity] = useState<PersonalCapacity>(capacities[0] ?? 360);
  const [image, setImage] = useState<File | null>(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const active = useRef<AbortController | null>(null);
  const attempt = useRef<{
    id: string;
    fingerprint: string;
    localSaved?: boolean;
    serverSaved?: boolean;
    serverAttempt?: PersistentSave;
  } | null>(null);
  useEffect(() => () => active.current?.abort(), []);

  const items = state.status === 'success' ? state.data : [];
  const current = items.find((item) => item.state === 'available' && item.media.id === id);
  const selected = current?.state === 'available' ? current : null;
  const servers = serverList.status === 'success' ? serverList.data.items : [];
  const remote = servers.find(({ media }) => media.id === id);
  const member = selected
    ? personalMember(selected.media, selected.sha256)
    : remote && personalMember(remote.media, remote.sha256, 'Available on Server');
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
    setLabel(
      next === 'rename'
        ? (selected?.media.label ?? '')
        : next === 'rename-server'
          ? (remote?.media.label ?? '')
          : '',
    );
    setDestination('');
    setImage(null);
    setMode(next);
  }

  function submit() {
    const name = label.trim() || (clone ? `${clone.disk.label} copy`.slice(0, 120) : '');
    if (!name) return;
    run(async (signal) => {
      const target = guest.serverEnabled ? destination : 'local';
      if (mode === 'rename-server' && !clone && remote && !working) {
        await changeServerPersonalFloppy(remote.media.id, remote.revision, signal, name);
        setMessage('Server floppy renamed.');
      } else if (mode === 'rename' && !clone && selected && !working) {
        const source = await repository.discover(selected.media, signal);
        if (source.state !== 'available' || source.revision !== selected.revision)
          throw new Error('The saved floppy has changed. Refresh the library before renaming it.');
        await repository.save(
          { ...selected.media, label: name },
          source.bytes,
          selected.revision,
          signal,
        );
        setMessage('Local floppy renamed.');
      } else {
        if (!target) return;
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
        if (attempt.current?.fingerprint !== fingerprint) {
          if (
            attempt.current?.serverAttempt ||
            attempt.current?.localSaved ||
            attempt.current?.serverSaved
          )
            throw new Error(
              'Resolve the previous creation or cancel it explicitly before changing the image.',
            );
          attempt.current = { id: crypto.randomUUID(), fingerprint };
        }
        const media = {
          kind: 'personal-floppy' as const,
          id: attempt.current.id,
          label: name,
          chs,
          provenance,
        };
        const creation = attempt.current;
        const problems: string[] = [];
        if (target !== 'server' && !creation.localSaved) {
          try {
            await repository.save(media, source, null, signal);
            creation.localSaved = true;
          } catch (error) {
            problems.push(`Local: ${error instanceof Error ? error.message : 'Save failed'}`);
          }
        }
        signal.throwIfAborted();
        if (target !== 'local' && !creation.serverSaved) {
          const earlier = creation.serverAttempt;
          const save = earlier ?? {
            media,
            expected: null,
            attempt: crypto.randomUUID(),
            sha256: await mediaDigest(source),
          };
          try {
            await publishServer(
              vm,
              save,
              source,
              AbortSignal.any([signal, AbortSignal.timeout(90_000)]),
              !!earlier,
            );
            creation.serverSaved = true;
            delete creation.serverAttempt;
          } catch (error) {
            if (error instanceof ServerSaveError && error.outcome === 'unknown')
              creation.serverAttempt = save;
            problems.push(`Server: ${error instanceof Error ? error.message : 'Save failed'}`);
          }
        }
        if (signal.aborted) return;
        select(media.id);
        const saved = [
          creation.localSaved && 'Local saved',
          creation.serverSaved && 'Server saved',
        ].filter(Boolean);
        if (problems.length) {
          refresh();
          throw new Error([...saved, ...problems].join(' · '));
        }
        setMessage(guest.serverEnabled ? saved.join(' · ') : 'Personal floppy saved locally.');
      }
      if (signal.aborted) return;
      attempt.current = null;
      openForm(null);
      refresh();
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
        <button disabled={!idle} onClick={refresh}>
          Refresh
        </button>
        <button
          disabled={!idle || (!repository.canWrite && !guest.serverEnabled) || !capacities.length}
          onClick={() => openForm('blank')}
        >
          New Blank
        </button>
        <button
          disabled={!idle || (!repository.canWrite && !guest.serverEnabled) || !capacities.length}
          onClick={() => openForm('import')}
        >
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
      {guest.serverEnabled && serverList.status === 'error' && (
        <p role="alert">Server library unavailable: {String(serverList.error)}</p>
      )}
      {serverList.status === 'success' && serverList.data.next && (
        <button disabled={!idle} onClick={() => showServerPages((count) => count + 1)}>
          Load More Server Floppies
        </button>
      )}
      <ul className={`wb-storage-list wb-personal-${display.toLowerCase()}`}>
        {items.map((entry) => {
          if (entry.state === 'unavailable')
            return (
              <li key={`unavailable-${entry.id}`}>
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
                  {servers.some(({ media }) => media.id === entry.media.id) &&
                    (servers.find(({ media }) => media.id === entry.media.id)?.sha256 ===
                    entry.sha256
                      ? ' + Server · Matching digests'
                      : ' + Server · Different digests')}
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
        {servers
          .filter(
            (entry) =>
              !items.some(
                (local) => local.state === 'available' && local.media.id === entry.media.id,
              ),
          )
          .filter(({ media }) => media.label.toLowerCase().includes(query.trim().toLowerCase()))
          .map((entry) => {
            const row = guest.storageRows.find(({ id }) => id === entry.media.id);
            const drive = guest.drives.findIndex(({ mounted }) => mounted?.id === entry.media.id);
            return (
              <li key={entry.media.id}>
                <button
                  aria-pressed={id === entry.media.id}
                  onClick={() => select(entry.media.id)}
                  draggable={
                    idle &&
                    admission &&
                    !guest.drives.some(({ mounted }) => mounted?.id === entry.media.id)
                  }
                  onDragStart={(event) => {
                    event.dataTransfer.effectAllowed = 'copy';
                    event.dataTransfer.setData(
                      'application/x-emucat-personal-floppy',
                      entry.media.id,
                    );
                    onDrag(personalMember(entry.media, entry.sha256, 'Available on Server'));
                  }}
                  onDragEnd={() => onDrag(null)}
                >
                  {entry.media.label} · {geometryBytes(entry.media.chs) / 1024} KiB ·{' '}
                  {entry.media.id.slice(0, 8)}
                </button>
                {display === 'Details' && (
                  <span>
                    {' '}
                    · Server listed · Local{' '}
                    {items.some(
                      (local) => local.state === 'unavailable' && local.id === entry.media.id,
                    ) || state.status !== 'success'
                      ? 'unavailable'
                      : 'not listed'}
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
          {!clone && mode !== 'rename' && mode !== 'rename-server' && (
            <label>
              Format{' '}
              <select
                aria-label="Format"
                value={capacity}
                onChange={(event) => {
                  const value = Number(event.target.value);
                  const selectedCapacity = capacities.find((capacity) => capacity === value);
                  if (selectedCapacity !== undefined) setCapacity(selectedCapacity);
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
          {guest.serverEnabled && (clone || (mode !== 'rename' && mode !== 'rename-server')) && (
            <label>
              Destination{' '}
              <select
                aria-label="Destination"
                required
                value={destination}
                onChange={(event) => {
                  const value = event.target.value;
                  if (value === '' || value === 'local' || value === 'server' || value === 'both')
                    setDestination(value);
                }}
              >
                <option value="">Choose…</option>
                <option value="local" disabled={!repository.canWrite}>
                  Local
                </option>
                <option value="server">Server</option>
                <option value="both" disabled={!repository.canWrite}>
                  Both
                </option>
              </select>
            </label>
          )}
          <button
            disabled={
              !idle ||
              (mode === 'rename'
                ? !repository.canWrite
                : !guest.serverEnabled && !repository.canWrite)
            }
          >
            {mode === 'rename' || mode === 'rename-server'
              ? 'Save Name'
              : guest.serverEnabled
                ? 'Create Copy'
                : 'Create Local Copy'}
          </button>
          <button
            type="button"
            disabled={!idle}
            onClick={() => {
              if (
                (attempt.current?.serverAttempt ||
                  attempt.current?.serverSaved ||
                  attempt.current?.localSaved) &&
                !window.confirm(
                  'Stop retrying this creation? Existing copies are kept; an unknown Server result may still be committed.',
                )
              )
                return;
              attempt.current = null;
              openForm(null);
            }}
          >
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
        {guest.serverEnabled && (
          <>
            <button
              disabled={!idle || !remote || !!working}
              onClick={() => openForm('rename-server')}
            >
              Rename Server
            </button>
            <button
              disabled={!idle || !remote}
              onClick={() =>
                remote &&
                run(async (signal) => {
                  const source = await discoverServer(vm, remote.media, signal);
                  if (source.state !== 'available' || source.value.revision !== remote.revision)
                    throw new Error(
                      'The selected Server revision is no longer verified. Refresh the library.',
                    );
                  download(remote.media.label, await acquireServer(vm, source.value, signal));
                })
              }
            >
              Export Server Image
            </button>
            <button
              disabled={!idle || !remote || !!working}
              onClick={() => {
                if (
                  !remote ||
                  working ||
                  !window.confirm(
                    `Delete the Server copy of ${remote.media.label} (${remote.media.id})? This may be the only durable copy.`,
                  )
                )
                  return;
                run(async (signal) => {
                  const release = repository.canWrite
                    ? await repository.holdPersonal(remote.media.id, signal)
                    : undefined;
                  try {
                    await changeServerPersonalFloppy(remote.media.id, remote.revision, signal);
                    refresh();
                    setMessage('The Server copy was deleted.');
                  } finally {
                    release?.();
                  }
                });
              }}
            >
              Delete Server Copy
            </button>
          </>
        )}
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
