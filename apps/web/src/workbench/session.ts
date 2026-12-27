import { useEffect, useRef, useState, type RefObject } from 'react';
import type {
  BrowserNvram,
  BrowserWorkbenchLaunch,
  BrowserVmIdentity,
  PersistentSave,
  Pcx86FirmwareRole,
  WorkbenchNvram,
  WorkbenchNvramSave,
  WorkbenchNvramTarget,
} from '@emucat/contracts';
import {
  browserActiveNvramTarget,
  browserNvramCapability,
  browserNvramTarget,
  PCX86_NVRAM_CODEC,
  PCX86_RAW_NVRAM_CODEC,
  workbenchNvramSaveSchema,
} from '@emucat/contracts';
import {
  ApiRequestError,
  fetchBrowserAsset,
  fetchConstructionBrowserAsset,
  fetchDynamicBrowserAsset,
  saveBrowserServerNvram,
  uploadBrowserScreenshot,
  maintainVmHardwareLease,
} from '../api';
import {
  geometryBytes,
  type AudioPlayback,
  type AudioPreference,
  type DriveIndex,
  type Floppy,
  type MachineInput,
  type WorkbenchAdapter,
  type WorkbenchStatus,
} from './adapter';
import type { CollectionMember, WorkbenchLibrary } from './library-media';
import {
  LocalMediaError,
  mediaDigest,
  type LocalDiscovery,
  type LocalMedia,
  type LocalMediaRepository,
} from './local-media';
import { compatibleFloppy, hardDiskIdentity, validateRawGeometry } from './personal-media';
import { PCx86Adapter, WorkbenchRefusal } from './pcx86-adapter';
import { PCx86Abi3Adapter } from './pcx86-abi3-adapter';
import {
  acquireServer,
  discoverLocal,
  discoverServer,
  publishServer,
  resolveSources,
  ServerSaveError,
  summarizeSources,
  type SourceName,
  type SourcePair,
} from './server-media';
import {
  discoverNvram,
  nvramChanged,
  nvramDigest,
  nvramError,
  resolveNvram,
  verifyNvramRevision,
  type NvramSelection,
  type NvramSources,
} from './nvram';

const audioPreferenceKey = 'emucat.workbench.audio';
function preferredAudio(): AudioPreference {
  try {
    const saved: AudioPreference | null = JSON.parse(
      localStorage.getItem(audioPreferenceKey) ?? 'null',
    );
    if (
      typeof saved?.muted === 'boolean' &&
      Number.isInteger(saved.volume) &&
      saved.volume >= 0 &&
      saved.volume <= 100
    )
      return { muted: saved.muted, volume: saved.volume };
  } catch {
    // Audio preferences are optional browser-local state.
  }
  return { muted: false, volume: 100 };
}

type State =
  'Ready' | 'Starting' | 'Running' | 'Paused' | 'Stopping' | 'Stopped' | 'Faulted' | 'Closed';
type Drive = { mounted: CollectionMember | null; last: CollectionMember | null };
type Drives = [Drive, Drive, Drive, Drive];
type Inputs =
  | Omit<Extract<MachineInput, { bios: ArrayBuffer }>, 'bays'>
  | Omit<Extract<MachineInput, { machine: string }>, 'bays'>
  | Omit<Extract<MachineInput, { construction: object }>, 'bays'>;
type WorkingCopy = {
  id: string;
  media: LocalMedia;
  bytes: ArrayBuffer;
  digest: string;
  committedDigest: string;
  revision: string | null;
  writable: boolean;
  outcome: string;
  conflict?: { revision: string; sha256: string };
  hybrid?: {
    sources: SourcePair;
    selected: SourceName | 'initial';
    initialDigest: string;
    localPending?: boolean;
    localUnknown?: boolean;
    serverPending?: boolean;
    serverOutcome?: string;
    serverConflict?: { revision: string; sha256: string };
    attempt?: PersistentSave;
  };
};
export type StorageRow = Omit<WorkingCopy, 'bytes'> & {
  dirty: boolean;
  localSaveable: boolean;
  serverSaveable: boolean;
};
type SourceTarget =
  { kind: 'hard-disk' } | { kind: 'floppy'; bay: DriveIndex; member: CollectionMember };
type SourceReview = { target: SourceTarget; sources: SourcePair; resolution: 'choose' | 'blocked' };
type SourceConfirmation = { source: SourceName; sources: SourcePair };
type DiskSource =
  | Exclude<LocalDiscovery, { state: 'available' }>
  | { state: 'available'; revision: string }
  | { state: 'volatile'; reason: string };
type NvramCopy = {
  sources: NvramSources;
  baseline: string | null;
  value: WorkbenchNvram | null;
  legacySeed: BrowserNvram | null;
  legacyOrigin: { source: SourceName; revision: string } | null;
  captureError: string | null;
  reset: boolean;
  attempts: Partial<Record<SourceName, WorkbenchNvramSave>>;
  failures: Partial<Record<SourceName, string>>;
  conflicts: Partial<Record<SourceName, boolean>>;
};
type NvramReview = { sources: NvramSources; legacy?: NvramSources };
const MAX_PERSONAL_COPIES = 16;
const HDD = 'hard-disk';

export function useWorkbenchSession(
  vm: BrowserVmIdentity,
  launch: BrowserWorkbenchLaunch,
  frame: RefObject<HTMLDivElement | null>,
  library: WorkbenchLibrary,
  storage?: LocalMediaRepository,
  openStorageReview?: () => void,
) {
  const adapter = useRef<WorkbenchAdapter | null>(null);
  const hardwareRevision = 'hardwareRevision' in launch ? launch.hardwareRevision : undefined;
  const needsLease = Boolean(hardwareRevision || launch.workbenchLease);
  const leaseDeadline = useRef(0);
  const [hardwareLeaseReady, setHardwareLeaseReady] = useState(!needsLease);
  const media = useRef<Inputs | null>(null);
  const [drives, setDrives] = useState<Drives>(() => [
    { mounted: library.reference, last: library.reference },
    { mounted: null, last: null },
    { mounted: null, last: null },
    { mounted: null, last: null },
  ]);
  const driveState = useRef<Drives>(drives);
  const mountedBytes = useRef<(Floppy | null)[]>([]);
  const working = useRef(new Map<string, WorkingCopy>());
  const operation = useRef(false);
  const scope = useRef<AbortController | null>(null);
  const saveCancellation = useRef<AbortController | null>(null);
  const statusPending = useRef(false);
  const recoveringInput = useRef(false);
  const inputGeneration = useRef(0);
  const [inputEpoch, setInputEpoch] = useState(0);
  const [inputRecovering, setInputRecovering] = useState(false);
  const [state, setState] = useState<State>('Ready');
  const [status, setStatus] = useState<WorkbenchStatus | null>(null);
  const [pending, setPending] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const [fault, setFault] = useState('');
  const hasSound =
    'kind' in launch && launch.definition.components.some(({ type }) => type === 'soundblaster');
  const [audioPreference, setAudioPreference] = useState(preferredAudio);
  const [audioPlayback, setAudioPlayback] = useState<AudioPlayback | null>(null);
  const hasOptical =
    'kind' in launch && launch.definition.components.some(({ type }) => type === 'atapi');
  const [opticalMember, setOpticalMember] = useState<CollectionMember | null>(null);
  const [preview, setPreview] = useState<Blob | null>(null);
  const [storageRows, setStorageRows] = useState<StorageRow[]>([]);
  const [storageSource, setStorageSource] = useState<DiskSource | null>(null);
  const [sourceReview, setSourceReview] = useState<SourceReview | null>(null);
  const [storageEpoch, setStorageEpoch] = useState(0);
  const nvramTarget = 'kind' in launch ? browserActiveNvramTarget(launch) : null;
  const rawNvram = nvramTarget?.codec === PCX86_RAW_NVRAM_CODEC;
  const legacyNvramTarget = rawNvram && 'kind' in launch ? browserNvramTarget(launch) : null;
  const [nvramReview, setNvramReview] = useState<NvramReview | null>(null);
  const [nvramCopy, setNvramCopy] = useState<NvramCopy | null>(null);

  async function findNvram(signal: AbortSignal): Promise<NvramReview> {
    if (!nvramTarget) throw new Error('NVRAM is unavailable for this machine.');
    const check = async (target: WorkbenchNvramTarget, reconcilePending: boolean) => {
      const read = (source: SourceName) =>
        discoverNvram(
          vm,
          target,
          storage,
          !!launch.serverPersistence,
          signal,
          source,
          reconcilePending,
        );
      const [local, server] = await Promise.all([read('local'), read('server')]);
      return { local, server };
    };
    const [sources, legacy] = await Promise.all([
      check(nvramTarget, true),
      legacyNvramTarget && check(legacyNvramTarget, false),
    ]);
    return { sources, ...(legacy ? { legacy } : {}) };
  }

  async function loadNvram(signal: AbortSignal, selection?: NvramSelection) {
    if (!nvramTarget) return null;
    if (nvramCopy) {
      if (Object.keys(nvramCopy.attempts).length)
        throw new WorkbenchRefusal('Reconcile pending NVRAM saves before restarting the guest.');
      return nvramCopy;
    }
    const review = selection && nvramReview ? nvramReview : await findNvram(signal);
    const { sources, legacy } = review;
    signal.throwIfAborted();
    setNvramReview(review);
    const selected = selection ?? resolveNvram(sources, legacy);
    if (selected === 'choose' || selected === 'blocked') {
      openStorageReview?.();
      throw new WorkbenchRefusal('Review the verified NVRAM sources before starting.');
    }
    const legacyChoice = selected === 'legacy-local' || selected === 'legacy-server';
    const source = legacyChoice
      ? legacy?.[selected === 'legacy-local' ? 'local' : 'server']
      : selected === 'initial'
        ? null
        : sources[selected];
    const selectedRecord = source?.state === 'verified' ? source.current?.record : null;
    if (
      selected !== 'initial' &&
      (!selectedRecord ||
        selectedRecord.codec !== (legacyChoice ? PCX86_NVRAM_CODEC : nvramTarget.codec))
    )
      throw new WorkbenchRefusal('The requested NVRAM source is unavailable.');
    const legacySeed =
      legacyChoice && selectedRecord?.codec === PCX86_NVRAM_CODEC ? selectedRecord : null;
    const legacyOrigin =
      legacySeed && source?.state === 'verified' && source.current
        ? {
            source: selected === 'legacy-local' ? ('local' as const) : ('server' as const),
            revision: source.current.revision,
          }
        : null;
    const value = legacyChoice ? null : (selectedRecord ?? null);
    const baseline = nvramDigest(value);
    const conflicts: NvramCopy['conflicts'] = {};
    for (const key of ['local', 'server'] as const) {
      const other = sources[key];
      if (
        other.state === 'verified' &&
        other.current &&
        nvramDigest(other.current.record) !== baseline
      )
        conflicts[key] = true;
    }
    const next = {
      sources,
      value,
      legacySeed,
      legacyOrigin,
      baseline,
      conflicts,
      attempts: {},
      failures: {},
      reset: false,
      captureError: null,
    };
    setNvramCopy(next);
    return next;
  }

  function saveNvram(destination: SourceName | 'both') {
    if (
      state !== 'Stopped' ||
      operation.current ||
      !nvramCopy ||
      !nvramTarget ||
      nvramCopy.captureError
    )
      return;
    const value = nvramCopy.value;
    const targets: SourceName[] = destination === 'both' ? ['local', 'server'] : [destination];
    if (
      targets.some((key) => nvramCopy.conflicts[key]) &&
      !window.confirm('Replace the divergent NVRAM copy with this stopped session’s NVRAM?')
    )
      return;
    asynchronous(async (signal) => {
      const next: NvramCopy = {
        ...nvramCopy,
        sources: { ...nvramCopy.sources },
        conflicts: { ...nvramCopy.conflicts },
        attempts: { ...nvramCopy.attempts },
        failures: { ...nvramCopy.failures },
      };
      for (const key of targets) {
        const source = next.sources[key];
        if (source.state === 'disabled') continue;
        if (
          source.state === 'verified' &&
          !nvramChanged(source, value, next.reset) &&
          !next.attempts[key] &&
          !next.failures[key]
        )
          continue;
        const prior = next.attempts[key];
        if (!prior && source.state !== 'verified') {
          next.failures[key] =
            `${key === 'local' ? 'Local' : 'Server'} NVRAM must be verified before saving.`;
          continue;
        }
        if (key === 'local' && !storage?.canWrite) {
          next.failures.local = 'This browser cannot safely write Local NVRAM.';
          continue;
        }
        const save =
          prior ??
          workbenchNvramSaveSchema.parse({
            target: nvramTarget,
            expected: source.state === 'verified' ? (source.current?.revision ?? null) : null,
            attempt: crypto.randomUUID(),
            record: value,
          });
        next.attempts[key] = save;
        try {
          const deadline = AbortSignal.any([signal, AbortSignal.timeout(15_000)]);
          const receipt =
            key === 'local' && storage
              ? await storage.saveNvram(save, deadline)
              : await saveBrowserServerNvram(vm, save, deadline);
          await verifyNvramRevision(nvramTarget, receipt);
          if (
            save.attempt !== receipt.attempt ||
            nvramDigest(save.record) !== nvramDigest(receipt.record)
          )
            throw new Error('The NVRAM save receipt could not be verified.');
          const current = await discoverNvram(
            vm,
            nvramTarget,
            storage,
            !!launch.serverPersistence,
            deadline,
            key,
          );
          if (current.state !== 'verified')
            throw new Error('The saved NVRAM revision could not be verified.');
          next.sources[key] = current;
          delete next.attempts[key];
          if (current.current?.revision !== receipt.revision) {
            next.conflicts[key] = true;
            next.failures[key] = 'Another session replaced the saved NVRAM revision.';
          } else {
            next.baseline = nvramDigest(value);
            delete next.conflicts[key];
            delete next.failures[key];
          }
        } catch (error) {
          signal.throwIfAborted();
          if (
            (error instanceof ApiRequestError && error.status === 412) ||
            (error instanceof LocalMediaError && error.code === 'conflict')
          ) {
            delete next.attempts[key];
            next.conflicts[key] = true;
            next.sources[key] = await discoverNvram(
              vm,
              nvramTarget,
              storage,
              !!launch.serverPersistence,
              AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
              key,
            );
          } else if (
            !prior &&
            error instanceof ApiRequestError &&
            error.status >= 400 &&
            error.status < 500
          ) {
            delete next.attempts[key];
          }
          next.failures[key] = nvramError(error);
        }
      }
      signal.throwIfAborted();
      setNvramCopy(next);
      setNvramReview({ ...nvramReview, sources: next.sources });
    });
  }

  function resetNvram() {
    if (
      state !== 'Stopped' ||
      operation.current ||
      !nvramCopy ||
      Object.keys(nvramCopy.attempts).length
    )
      return;
    if (
      !window.confirm(
        'Reset only this session’s NVRAM to Initial? Save explicitly to replace a stored copy.',
      )
    )
      return;
    setNvramCopy({
      ...nvramCopy,
      value: null,
      legacySeed: null,
      legacyOrigin: null,
      captureError: null,
      reset: rawNvram,
    });
  }

  function reviewNvram(recover = false) {
    if (!nvramTarget || (state !== 'Ready' && state !== 'Stopped')) return;
    asynchronous(async (signal) => {
      if (recover) {
        const local = nvramReview?.sources.local;
        if (
          !storage ||
          nvramCopy?.attempts.local ||
          local?.state !== 'unavailable' ||
          !local.recoveryRevision
        )
          throw new WorkbenchRefusal('The incomplete Local NVRAM revision could not be verified.');
        try {
          await storage.recoverNvram(nvramTarget, local.recoveryRevision, signal);
        } catch (cause) {
          throw new WorkbenchRefusal(nvramError(cause), { cause });
        }
      }
      const review = await findNvram(AbortSignal.any([signal, AbortSignal.timeout(15_000)]));
      const { sources } = review;
      signal.throwIfAborted();
      setNvramReview(review);
      if (!nvramCopy) return;
      const conflicts = { ...nvramCopy.conflicts };
      for (const key of ['local', 'server'] as const) {
        const next = sources[key];
        const old = nvramCopy.sources[key];
        if (
          next.state === 'verified' &&
          (old.state !== 'verified' || old.current?.revision !== next.current?.revision) &&
          nvramDigest(next.current?.record) !== nvramDigest(nvramCopy.value)
        )
          conflicts[key] = true;
      }
      setNvramCopy({ ...nvramCopy, sources, conflicts });
    }, state);
  }

  function showStorage() {
    setStorageRows(
      [...working.current.values()].map(
        ({ id, media, digest, committedDigest, revision, writable, outcome, conflict, hybrid }) => {
          const serverSaved =
            hybrid?.sources.server.state === 'available' && hybrid.sources.server.sha256 === digest;
          const changed = hybrid ? digest !== hybrid.initialDigest : digest !== committedDigest;
          return {
            id,
            media,
            digest,
            committedDigest,
            revision,
            writable,
            outcome,
            ...(conflict ? { conflict } : {}),
            ...(hybrid ? { hybrid } : {}),
            dirty:
              (digest !== committedDigest && !serverSaved && changed) ||
              !!(hybrid?.localPending || hybrid?.serverPending),
            localSaveable: writable && (digest !== committedDigest || !!hybrid?.localPending),
            serverSaveable: !!hybrid && (!serverSaved || !!hybrid.serverPending),
          };
        },
      ),
    );
  }

  const faulted = (error: unknown) => {
    if (scope.current?.signal.aborted) return;
    setFault(error instanceof Error ? error.message : 'Runtime operation failed');
    adapter.current?.dispose();
    adapter.current = null;
    setState('Faulted');
  };

  useEffect(() => {
    const lifetime = new AbortController();
    scope.current = lifetime;
    const interval = window.setInterval(() => {
      const current = adapter.current;
      if (lifetime.signal.aborted || !current || operation.current || statusPending.current) return;
      statusPending.current = true;
      void current
        .status()
        .then((next) => {
          if (lifetime.signal.aborted || adapter.current !== current) return;
          if (next.aborted) {
            current.dispose();
            adapter.current = null;
            setFault('The emulator stopped unexpectedly. Volatile changes may have been lost.');
            setState('Faulted');
          } else setStatus(next);
        })
        .catch((error: unknown) => {
          if (!lifetime.signal.aborted && adapter.current === current) {
            if (error instanceof WorkbenchRefusal) setMessage(error.message);
            else {
              current.dispose();
              adapter.current = null;
              setFault(error instanceof Error ? error.message : 'Runtime status failed');
              setState('Faulted');
            }
          }
        })
        .finally(() => {
          statusPending.current = false;
        });
    }, 350);
    return () => {
      lifetime.abort();
      scope.current = null;
      window.clearInterval(interval);
      adapter.current?.dispose();
      adapter.current = null;
      media.current = null;
      mountedBytes.current = [];
      working.current.clear();
    };
  }, []);

  const { emulatorType, vmName } = vm;
  const leaseVmId = launch.storageIdentity?.vmId;
  useEffect(() => {
    if (!needsLease) return;
    const identity = { emulatorType, vmName };
    const revision = hardwareRevision ?? null;
    const lifetime = new AbortController();
    function showLeaseFailure(error: unknown) {
      leaseDeadline.current = 0;
      setHardwareLeaseReady(false);
      setFault(
        error instanceof Error ? error.message : 'The Workbench lease could not be verified.',
      );
    }
    async function holdLease() {
      if (!leaseVmId || !navigator.locks)
        throw new WorkbenchRefusal('This browser cannot safely acquire a Workbench lease.');
      const key = `emucat-workbench-lease-${leaseVmId}`;
      await navigator.locks.request(key, { ifAvailable: true }, async (lock) => {
        if (lifetime.signal.aborted) return;
        if (!lock) throw new WorkbenchRefusal('Close the Workbench in the other tab first.');
        // A tab can resume after reload, but a delayed request from its old document cannot renew or release it.
        const previous = /^([a-f0-9-]{36}):([1-9]\d{0,8})$/.exec(sessionStorage.getItem(key) ?? '');
        const token = previous?.[1] ?? crypto.randomUUID();
        const epoch = previous ? Number(previous[2]) + 1 : 1;
        sessionStorage.setItem(key, `${token}:${epoch}`);
        let active = false;
        let renewing = false;
        const release = () =>
          maintainVmHardwareLease(
            identity,
            revision,
            token,
            epoch,
            'DELETE',
            AbortSignal.timeout(5000),
          ).catch((error: unknown) =>
            console.warn('Workbench lease will expire automatically.', error),
          );
        async function renew() {
          if (lifetime.signal.aborted || renewing) return;
          renewing = true;
          try {
            await maintainVmHardwareLease(
              identity,
              revision,
              token,
              epoch,
              'PUT',
              AbortSignal.any([lifetime.signal, AbortSignal.timeout(10_000)]),
            );
            if (lifetime.signal.aborted) {
              await release();
              return;
            }
            if (!active) setFault('');
            active = true;
            leaseDeadline.current = Date.now() + 60_000;
            setHardwareLeaseReady(true);
          } catch (error) {
            if (lifetime.signal.aborted) return;
            showLeaseFailure(error);
            if (active) {
              scope.current?.abort();
              saveCancellation.current?.abort();
              adapter.current?.dispose();
              adapter.current = null;
              setState('Faulted');
              lifetime.abort();
            }
          } finally {
            renewing = false;
          }
        }
        void renew();
        const timer = window.setInterval(() => void renew(), 20_000);
        const visible = () => {
          if (document.visibilityState === 'visible') void renew();
        };
        document.addEventListener('visibilitychange', visible);
        try {
          await new Promise<void>((resolve) =>
            lifetime.signal.addEventListener('abort', () => resolve(), { once: true }),
          );
        } finally {
          window.clearInterval(timer);
          document.removeEventListener('visibilitychange', visible);
          await release();
        }
      });
    }
    void holdLease().catch((error: unknown) => {
      if (!lifetime.signal.aborted) showLeaseFailure(error);
    });
    return () => {
      lifetime.abort();
      leaseDeadline.current = 0;
    };
  }, [emulatorType, vmName, hardwareRevision, leaseVmId, needsLease]);

  function asynchronous(work: (signal: AbortSignal) => Promise<void>, recover?: State) {
    const signal = scope.current?.signal;
    if (operation.current || !signal || signal.aborted) return;
    if (needsLease && Date.now() >= leaseDeadline.current) {
      setMessage('Wait for a live hardware lease or reload the Workbench before making changes.');
      return;
    }
    operation.current = true;
    setPending(true);
    setMessage('');
    void work(signal)
      .catch((error: unknown) => {
        if (signal.aborted) return;
        if (recover && error instanceof WorkbenchRefusal) {
          setState(recover);
          setMessage(error.message);
        } else faulted(error);
      })
      .finally(() => {
        operation.current = false;
        if (!signal.aborted) setPending(false);
      });
  }

  async function loadFloppy(member: CollectionMember | null, signal: AbortSignal) {
    if (!member) return null;
    const { disk } = member;
    if (disk.capacity === null) throw new WorkbenchRefusal(disk.availability);
    let bytes: ArrayBuffer;
    try {
      bytes = await library.readDisk(disk, signal);
    } catch (error) {
      throw new WorkbenchRefusal(
        error instanceof Error ? error.message : 'The media image is unavailable',
        { cause: error },
      );
    }
    return {
      id: disk.id,
      bytes,
      capacity: disk.capacity,
      readOnly: true,
      ...(disk.chs ? { chs: disk.chs } : {}),
    } satisfies Floppy;
  }

  async function localHardDisk(signal: AbortSignal, useBaseline: boolean) {
    try {
      if (!storage) return null;
      const identity = await hardDiskIdentity(launch);
      if (!identity) {
        const hasHdd =
          'kind' in launch
            ? !!launch.media.hardDisk?.slots[0]?.selected
            : 'machine' in launch
              ? !!launch.disk
              : true;
        if (hasHdd)
          setStorageSource({
            state: 'volatile',
            reason: 'The exact hard disk geometry is outside the Local storage limit.',
          });
        return null;
      }
      const source = await storage.discover(identity, signal);
      setStorageSource(
        source.state === 'available' ? { state: source.state, revision: source.revision } : source,
      );
      if (source.state === 'available') {
        validateRawGeometry(source.bytes, identity.chs);
        if (useBaseline)
          throw new WorkbenchRefusal(
            'A verified local disk is now available. Select Start to use it.',
          );
      }
      if (source.state === 'unavailable' && !useBaseline)
        throw new WorkbenchRefusal(`${source.reason} Open Storage Manager to review the source.`);
      return { identity, source };
    } catch (error) {
      if (error instanceof WorkbenchRefusal) throw error;
      signal.throwIfAborted();
      const reason = error instanceof Error ? error.message : 'Local disk verification failed.';
      setStorageSource({ state: 'unavailable', reason });
      if (!useBaseline) throw new WorkbenchRefusal(reason, { cause: error });
      return null;
    }
  }

  async function selectMedia(
    identity: LocalMedia,
    target: SourceTarget,
    signal: AbortSignal,
    confirmation?: SourceConfirmation,
  ) {
    const [local, server] = await Promise.all([
      discoverLocal(storage, identity, signal),
      discoverServer(vm, identity, signal),
    ]);
    signal.throwIfAborted();
    const sources = summarizeSources(local, server);
    if (identity.kind === 'hard-disk') setStorageSource(sources.local);
    const decision = resolveSources(sources);
    const sameChoice =
      confirmation &&
      JSON.stringify(confirmation.sources) === JSON.stringify(sources) &&
      sources[confirmation.source].state === 'available';
    if (
      (confirmation && !sameChoice) ||
      (!confirmation && (decision === 'choose' || decision === 'blocked'))
    ) {
      setSourceReview({
        target,
        sources,
        resolution: decision === 'blocked' ? 'blocked' : 'choose',
      });
      openStorageReview?.();
      throw new WorkbenchRefusal(
        decision === 'blocked'
          ? 'No verified source can be used. Review the sources and recheck storage.'
          : 'Review the sources and explicitly choose which revision to use.',
      );
    }
    const selected = sameChoice && confirmation ? confirmation.source : decision;
    setSourceReview(null);
    if (selected === 'server' && server.state === 'available') {
      try {
        const bytes = await acquireServer(vm, server.value, signal);
        return { selected, sources, bytes, identity: server.value.media } as const;
      } catch (error) {
        signal.throwIfAborted();
        throw new WorkbenchRefusal(
          'The selected server revision could not be acquired. Recheck sources.',
          { cause: error },
        );
      }
    }
    if (selected === 'local' && local.state === 'available')
      return { selected, sources, bytes: local.bytes, identity: local.media } as const;
    if (selected === 'initial' && identity.kind === 'hard-disk')
      return { selected, sources, bytes: undefined, identity } as const;
    throw new WorkbenchRefusal('No saved copy exists for this personal floppy.');
  }

  function hybridCopy(
    id: string,
    picked: Awaited<ReturnType<typeof selectMedia>>,
    bytes: ArrayBuffer,
    digest: string,
  ): WorkingCopy {
    const { local, server } = picked.sources;
    const otherLocal = local.state === 'available' && local.sha256 !== digest;
    const otherServer = server.state === 'available' && server.sha256 !== digest;
    return {
      id,
      media: picked.identity,
      bytes,
      digest,
      committedDigest: local.state === 'available' ? local.sha256 : '',
      revision: local.state === 'unavailable' ? null : local.revision,
      writable: !!storage?.canWrite,
      outcome: '',
      ...(otherLocal ? { conflict: { revision: local.revision, sha256: local.sha256 } } : {}),
      hybrid: {
        sources: picked.sources,
        selected: picked.selected,
        initialDigest: digest,
        ...(otherServer
          ? { serverConflict: { revision: server.revision, sha256: server.sha256 } }
          : {}),
      },
    };
  }

  function start(
    useBaseline = false,
    confirmation?: SourceConfirmation,
    nvramSelection?: NvramSelection,
  ) {
    if (state !== 'Ready' && state !== 'Stopped') return;
    asynchronous(async (signal) => {
      if (
        [...working.current.values()].some(
          ({ hybrid }) =>
            hybrid?.attempt ||
            hybrid?.localUnknown ||
            hybrid?.localPending ||
            hybrid?.serverPending,
        )
      )
        throw new WorkbenchRefusal('Reconcile pending saves before restarting the guest.');
      setState('Starting');
      if (!media.current) {
        const fetchSignal = AbortSignal.any([signal, AbortSignal.timeout(45_000)]);
        const id = launch.serverPersistence ? await hardDiskIdentity(launch) : null;
        const picked = id
          ? await selectMedia(id, { kind: 'hard-disk' }, fetchSignal, confirmation)
          : null;
        const local = picked ? null : await localHardDisk(fetchSignal, useBaseline);
        const choice = local?.source;
        const diskBytes =
          picked?.bytes ?? (choice?.state === 'available' ? choice.bytes : undefined);
        if ('kind' in launch) {
          const firmware = new Map<string, ArrayBuffer>();
          const selectedDisk = launch.media.hardDisk?.slots[0]?.selected;
          const disk =
            diskBytes ??
            (selectedDisk
              ? await fetchConstructionBrowserAsset(
                  vm,
                  'disk',
                  {
                    size: geometryBytes(selectedDisk.chs),
                    sha256: selectedDisk.sha256,
                  },
                  fetchSignal,
                )
              : undefined);
          for (const use of launch.firmware) {
            firmware.set(
              use.use,
              await fetchConstructionBrowserAsset(
                vm,
                { firmwareUse: use.use },
                {
                  size: use.decoded.bytes,
                  sha256: use.decoded.sha256,
                },
                fetchSignal,
              ),
            );
          }
          if (signal.aborted) return;
          media.current = { construction: launch, firmware, ...(disk ? { disk } : {}) };
        } else if ('machine' in launch) {
          const fetchRole = async (role: Pcx86FirmwareRole) => {
            const expected = launch.assets[role];
            return expected
              ? ([role, await fetchDynamicBrowserAsset(vm, role, expected, fetchSignal)] as const)
              : null;
          };
          const [firmware, disk] = await Promise.all([
            Promise.all((['bios', 'font', 'basic', 'hdc'] as const).map(fetchRole)),
            diskBytes ??
              (launch.assets.disk
                ? fetchDynamicBrowserAsset(vm, 'disk', launch.assets.disk, fetchSignal)
                : undefined),
          ]);
          if (signal.aborted) return;
          media.current = {
            machine: launch.machine,
            firmware: Object.fromEntries(firmware.filter((role) => role !== null)),
            ...(disk ? { disk } : {}),
          };
        } else {
          const [bios, cga, image] = await Promise.all([
            fetchBrowserAsset(vm, 'bios', launch.assets.bios, fetchSignal),
            fetchBrowserAsset(vm, 'cga', launch.assets.cga, fetchSignal),
            diskBytes ?? fetchBrowserAsset(vm, 'disk', launch.assets.disk, fetchSignal),
          ]);
          if (signal.aborted) return;
          media.current = { bios, cga, image };
        }
        const selected = media.current;
        const bytes = 'image' in selected ? selected.image : selected.disk;
        if (picked && bytes) {
          const source = picked.selected === 'initial' ? null : picked.sources[picked.selected];
          const digest = source?.state === 'available' ? source.sha256 : await mediaDigest(bytes);
          signal.throwIfAborted();
          working.current.set(HDD, hybridCopy(HDD, picked, bytes, digest));
          showStorage();
        } else if (local && bytes && choice) {
          const digest = choice.state === 'available' ? choice.sha256 : await mediaDigest(bytes);
          signal.throwIfAborted();
          working.current.set(HDD, {
            id: HDD,
            media: local.identity,
            bytes,
            digest,
            committedDigest: digest,
            revision: choice.state === 'unavailable' ? null : choice.revision,
            writable: choice.state !== 'unavailable' && !!storage?.canWrite,
            outcome: '',
          });
          showStorage();
        }
      }
      const floppySignal = AbortSignal.any([signal, AbortSignal.timeout(15_000)]);
      const nvram = await loadNvram(floppySignal, nvramSelection);
      const physicalSlots = 'kind' in launch ? launch.media.floppy.slots.length : 2;
      const floppies = await Promise.all(
        driveState.current
          .slice(0, physicalSlots)
          .map(
            ({ mounted }, index) =>
              mountedBytes.current[index] ?? loadFloppy(mounted, floppySignal),
          ),
      );
      if (signal.aborted) return;
      mountedBytes.current = floppies;
      if (!frame.current) throw new Error('The display is unavailable');
      const image = media.current;
      try {
        let current: WorkbenchAdapter;
        if ('construction' in image) {
          const constructed = new PCx86Abi3Adapter(frame.current, image.construction, faulted);
          adapter.current = constructed;
          const seed = nvram?.legacySeed ?? nvram?.value;
          await constructed.initialize({
            ...image,
            bays: floppies,
            ...(seed ? { nvram: seed } : {}),
          });
          current = constructed;
        } else {
          if ('kind' in launch)
            throw new Error('The runtime working copy does not match its launch');
          const legacy = new PCx86Adapter(frame.current, launch.runtime, faulted);
          adapter.current = legacy;
          await legacy.initialize({ ...image, bays: [floppies[0] ?? null, floppies[1] ?? null] });
          current = legacy;
        }
        if (hasSound) await applyAudio(current, audioPreference, signal);
        if (opticalMember && current.mountOptical)
          await current.mountOptical(opticalMedium(opticalMember, signal));
        const next = await current.start();
        if (!next.running || next.aborted) throw new Error('The emulator did not start');
        if (!signal.aborted) {
          setStatus(next);
          setState('Running');
        }
      } catch (error) {
        throw new Error(error instanceof Error ? error.message : 'The emulator did not start', {
          cause: error,
        });
      }
    }, state);
  }

  function opticalMedium(member: CollectionMember | null, lifecycle: AbortSignal) {
    if (!member) return null;
    const read = library.readOptical;
    if (!read || !member.disk.opticalMountable)
      throw new WorkbenchRefusal('Select an available CD-ROM data image.');
    const { disk } = member;
    return {
      id: disk.id,
      size: disk.size,
      read: (offset: number, length: number, signal: AbortSignal) =>
        read(disk, offset, length, AbortSignal.any([signal, lifecycle])),
      onError: (error: unknown) => {
        if (!lifecycle.aborted)
          setMessage(error instanceof Error ? `CD-ROM: ${error.message}` : 'CD-ROM read failed.');
      },
    };
  }

  function changeOptical(member: CollectionMember | null) {
    if (!hasOptical || (member && !member.disk.opticalMountable)) return;
    asynchronous(async (signal) => {
      const current = adapter.current;
      if (current?.mountOptical) {
        const next = await current.mountOptical(opticalMedium(member, signal));
        if (signal.aborted) return;
        setStatus(next);
      }
      setOpticalMember(member);
    }, state);
  }

  async function applyAudio(
    current: WorkbenchAdapter,
    preference: AudioPreference,
    signal: AbortSignal,
  ) {
    if (!current.setAudio) throw new Error('No verified Sound Blaster audio control is available.');
    const result = await current.setAudio(preference);
    if (adapter.current === current && !signal.aborted) setAudioPlayback(result);
  }

  function changeAudio(preference: AudioPreference) {
    if (!hasSound || operation.current) return;
    setAudioPreference(preference);
    try {
      localStorage.setItem(audioPreferenceKey, JSON.stringify(preference));
    } catch {
      setMessage('Audio settings apply to this session but could not be saved.');
    }
    const current = adapter.current;
    if (current && (state === 'Running' || state === 'Paused'))
      asynchronous((signal) => applyAudio(current, preference, signal), state);
  }

  function run(command: 'pause' | 'resume' | 'reset') {
    if (state !== 'Running' && state !== 'Paused') return;
    asynchronous(async (signal) => {
      const current = adapter.current;
      if (current && hasSound && command === 'resume')
        await applyAudio(current, audioPreference, signal);
      const next = await current?.[command]();
      if (
        !next ||
        next.aborted ||
        (command === 'pause' && (next.state !== 'paused' || next.running)) ||
        (command === 'resume' && !next.running) ||
        (command === 'reset' && next.running !== (state === 'Running'))
      )
        throw new Error(`The emulator did not complete ${command}`);
      if (signal.aborted) return;
      setStatus(next);
      setState(next.running ? 'Running' : 'Paused');
    }, state);
  }

  function stop() {
    if (state !== 'Running' && state !== 'Paused') return;
    asynchronous(async (signal) => {
      setState('Stopping');
      const current = adapter.current;
      if (!current || !media.current) throw new Error('The runtime working copy is unavailable');
      await current.releaseAll();
      const result = await current.captureStable();
      if (signal.aborted) return;
      if (result.busy) {
        if (result.paused) setStatus(result.paused);
        setState(result.paused ? 'Paused' : state);
        setMessage(
          result.message ??
            'The disk controller is busy. Wait for guest activity to finish, then retry Stop.',
        );
        return;
      }
      const next = new Map(working.current);
      const update = async (id: string, bytes: ArrayBuffer) => {
        const copy = next.get(id);
        if (!copy) throw new Error('Captured media did not match the session working copies.');
        const digest = await mediaDigest(bytes);
        const { conflict, ...retained } = copy;
        const sameRevision = conflict && (copy.hybrid || digest === copy.digest);
        if (retained.hybrid && digest !== copy.digest) delete retained.hybrid.serverOutcome;
        next.set(id, {
          ...retained,
          bytes,
          digest,
          outcome: sameRevision ? copy.outcome : '',
          ...(sameRevision ? { conflict } : {}),
        });
      };
      for (const floppy of result.floppies ?? []) await update(floppy.id, floppy.bytes);
      if (result.image && next.has(HDD)) await update(HDD, result.image);
      if (signal.aborted) return;
      if (nvramCopy) {
        if (result.nvramError) setNvramCopy({ ...nvramCopy, captureError: result.nvramError });
        else if (result.nvram !== undefined)
          setNvramCopy({
            ...nvramCopy,
            value: result.nvram,
            legacySeed: null,
            captureError: null,
            reset: false,
          });
      }
      if (result.image) {
        if ('machine' in media.current || 'construction' in media.current)
          media.current.disk = result.image;
        else media.current.image = result.image;
      }
      working.current = next;
      mountedBytes.current = mountedBytes.current.map((floppy) =>
        floppy && !floppy.readOnly
          ? { ...floppy, bytes: next.get(floppy.id)?.bytes ?? floppy.bytes }
          : floppy,
      );
      showStorage();
      current.dispose();
      adapter.current = null;
      setStatus(null);
      setState('Stopped');
      setMessage(
        result.nvramError
          ? `NVRAM was not captured: ${result.nvramError} Stored copies are unchanged. Other captured changes remain in memory until explicitly saved.`
          : 'Captured changes remain in memory until explicitly saved. Start performs a cold boot.',
      );
    }, state);
  }

  function exchange(
    bay: DriveIndex,
    member: CollectionMember | null,
    confirmation?: SourceConfirmation,
  ) {
    const live = state === 'Running' || state === 'Paused';
    if (!live && state !== 'Ready' && state !== 'Stopped') return;
    asynchronous(async (signal) => {
      let releaseLease: (() => void) | undefined;
      try {
        if (
          member &&
          (member.disk.capacity === null ||
            !compatibleFloppy(
              launch,
              bay,
              member.disk.capacity,
              member.disk.chs,
              !!member.personal,
            ))
        )
          throw new WorkbenchRefusal('The floppy image is incompatible with this drive');
        if (
          ('kind' in launch || member?.personal) &&
          member &&
          driveState.current.some(
            ({ mounted }, index) => index !== bay && mounted?.disk.id === member.disk.id,
          )
        )
          throw new WorkbenchRefusal('This image is already mounted in another drive');
        const readSignal = AbortSignal.any([signal, AbortSignal.timeout(15_000)]);
        let copy = member?.personal ? working.current.get(member.personal.id) : undefined;
        let floppy: Floppy | null;
        if (member?.personal && member.disk.capacity !== null) {
          if (driveState.current[bay].mounted?.disk.id === member.disk.id)
            throw new WorkbenchRefusal('This floppy is already mounted in the selected drive.');
          if (!copy) {
            const size = [...working.current.values()].filter(
              ({ media }) => media.kind === 'personal-floppy',
            ).length;
            if (size >= MAX_PERSONAL_COPIES)
              throw new WorkbenchRefusal(
                'This session has reached its personal floppy working-copy limit.',
              );
            if (!storage && !launch.serverPersistence)
              throw new WorkbenchRefusal('Local personal media storage is unavailable.');
            if (storage?.canWrite) {
              try {
                releaseLease = await storage.holdPersonal(member.personal.id, signal);
              } catch (error) {
                throw new WorkbenchRefusal('The personal floppy could not be acquired.', {
                  cause: error,
                });
              }
            }
            if (launch.serverPersistence) {
              const picked = await selectMedia(
                member.personal,
                { kind: 'floppy', bay, member },
                readSignal,
                confirmation,
              );
              const pickedSource =
                picked.selected === 'initial' ? null : picked.sources[picked.selected];
              if (!picked.bytes || pickedSource?.state !== 'available')
                throw new WorkbenchRefusal('The selected floppy could not be verified.');
              copy = hybridCopy(member.personal.id, picked, picked.bytes, pickedSource.sha256);
            } else {
              const source = await storage?.discover(member.personal, readSignal);
              if (source?.state !== 'available' || source.media.kind !== 'personal-floppy')
                throw new WorkbenchRefusal(
                  source?.state === 'unavailable'
                    ? source.reason
                    : 'The personal floppy is not available locally.',
                );
              try {
                validateRawGeometry(source.bytes, source.media.chs, true);
              } catch (error) {
                throw new WorkbenchRefusal('The personal floppy geometry is incompatible.', {
                  cause: error,
                });
              }
              copy = {
                id: source.media.id,
                media: source.media,
                bytes: source.bytes,
                digest: source.sha256,
                committedDigest: source.sha256,
                revision: source.revision,
                writable: !!storage?.canWrite,
                outcome: '',
              };
            }
          }
          floppy = {
            id: copy.id,
            bytes: copy.bytes,
            capacity: member.disk.capacity,
            chs: copy.media.chs,
            readOnly: false,
          };
        } else {
          floppy = await loadFloppy(member, readSignal);
        }
        if (signal.aborted) return;
        if (live) {
          const current = adapter.current;
          if (!current) throw new Error('The guest drives are unavailable');
          const next = await current.exchange(bay, floppy);
          if (signal.aborted) return;
          if (
            next.aborted ||
            next.drives[bay]?.uncertain ||
            (floppy ? next.drives[bay]?.id !== floppy.id : next.drives[bay] !== null)
          ) {
            throw new Error('The runtime did not verify the requested floppy state');
          }
          if (next.floppyExport) {
            const { id, bytes } = next.floppyExport;
            const outgoing = working.current.get(id);
            if (!outgoing || driveState.current[bay].mounted?.disk.id !== id)
              throw new Error('The eject capture did not match the outgoing working copy.');
            const digest = await mediaDigest(bytes);
            if (signal.aborted) return;
            if (outgoing.hybrid && digest !== outgoing.digest) delete outgoing.hybrid.serverOutcome;
            working.current.set(id, { ...outgoing, bytes, digest, outcome: '' });
          }
          setStatus(next);
        }
        if (copy) {
          working.current.set(copy.id, copy);
          releaseLease = undefined; // Session disposal releases the lease, including ejected copies.
        }
        showStorage();
        const drives: Drives = [...driveState.current];
        drives[bay] = { mounted: member, last: member ?? drives[bay].last };
        mountedBytes.current[bay] = floppy;
        driveState.current = drives;
        setDrives(drives);
      } finally {
        releaseLease?.();
      }
    }, state);
  }

  type Overwrite = { id: string; revision: string };
  async function commitLocal(copy: WorkingCopy, signal: AbortSignal, overwrite?: Overwrite) {
    if (!storage || !copy.writable) return;
    const { id, hybrid } = copy;
    if (copy.digest === copy.committedDigest && !hybrid?.localPending) return;
    try {
      let expected = copy.revision;
      if (hybrid?.sources.local.state === 'unavailable' && !hybrid.localUnknown) {
        const current = await discoverLocal(storage, copy.media, signal);
        if (current.state === 'unavailable')
          throw new LocalMediaError('unavailable', current.reason);
        if (current.state === 'available' && current.sha256 !== copy.digest)
          throw new LocalMediaError(
            'conflict',
            'Review the current Local revision before overwriting.',
          );
        expected = current.revision;
      }
      if (copy.conflict) {
        if (overwrite?.id !== id || overwrite.revision !== copy.conflict.revision)
          throw new LocalMediaError(
            'conflict',
            'Review the current Local revision before overwriting.',
          );
        expected = overwrite.revision;
      }
      validateRawGeometry(copy.bytes, copy.media.chs, copy.media.kind === 'personal-floppy');
      const revision = await storage.save(copy.media, copy.bytes, expected, signal);
      signal.throwIfAborted();
      delete copy.conflict;
      copy.revision = revision;
      copy.committedDigest = copy.digest;
      copy.outcome = 'Saved locally';
      if (hybrid) {
        hybrid.initialDigest = copy.digest;
        hybrid.sources.local = { state: 'available', revision, sha256: copy.digest };
        delete hybrid.localPending;
        delete hybrid.localUnknown;
      }
      if (id === HDD) setStorageSource({ state: 'available', revision });
    } catch (error) {
      if (signal.aborted) return;
      copy.outcome = error instanceof Error ? error.message : 'Local save could not be verified.';
      if (
        error instanceof LocalMediaError &&
        (error.code === 'conflict' || error.code === 'unknown')
      ) {
        const current = await discoverLocal(storage, copy.media, signal);
        if (current.state === 'available' && current.sha256 === copy.digest && hybrid) {
          delete copy.conflict;
          delete hybrid.localPending;
          delete hybrid.localUnknown;
          hybrid.sources.local = summarizeSources(current, {
            state: 'absent',
            revision: null,
          }).local;
          copy.revision = current.revision;
          copy.committedDigest = copy.digest;
          hybrid.initialDigest = copy.digest;
          copy.outcome = 'Saved locally · verified after reconciliation';
          if (id === HDD) setStorageSource({ state: 'available', revision: current.revision });
        } else if (current.state === 'available') {
          copy.conflict = { revision: current.revision, sha256: current.sha256 };
          if (hybrid) hybrid.sources.local = { state: 'available', ...copy.conflict };
        } else if (hybrid && error.code === 'unknown') {
          hybrid.localUnknown = true;
          copy.outcome = `Unknown · ${copy.outcome}`;
        }
      }
    }
  }

  async function commitServer(
    copy: WorkingCopy,
    signal: AbortSignal,
    cancel: AbortSignal,
    overwrite?: Overwrite,
  ) {
    const { id, hybrid } = copy;
    if (!hybrid) return;
    const server = hybrid.sources.server;
    if (server.state === 'available' && server.sha256 === copy.digest && !hybrid.attempt) {
      delete hybrid.serverPending;
      return;
    }
    let attempt = hybrid.attempt;
    const retry = !!attempt;
    const transfer = AbortSignal.any([signal, cancel, AbortSignal.timeout(90_000)]);
    try {
      validateRawGeometry(copy.bytes, copy.media.chs, copy.media.kind === 'personal-floppy');
      if (!attempt) {
        let expected: string | null;
        if (hybrid.serverConflict) {
          if (overwrite?.id !== id || overwrite.revision !== hybrid.serverConflict.revision)
            throw new ServerSaveError(
              'conflict',
              'Review the current Server revision before overwriting.',
            );
          expected = overwrite.revision;
        } else if (server.state === 'unavailable') {
          const current = await discoverServer(vm, copy.media, transfer);
          if (current.state === 'unavailable') throw new ServerSaveError('failed', current.reason);
          if (current.state === 'available') {
            if (current.value.sha256 === copy.digest) {
              hybrid.sources.server = {
                state: 'available',
                revision: current.value.revision,
                sha256: copy.digest,
              };
              hybrid.initialDigest = copy.digest;
              hybrid.serverOutcome = 'Already saved on Server';
              delete hybrid.serverPending;
              return;
            }
            throw new ServerSaveError(
              'conflict',
              'Review the current Server revision before overwriting.',
            );
          }
          expected = current.revision;
        } else {
          expected = server.revision;
        }
        attempt = {
          media: copy.media,
          sha256: copy.digest,
          expected,
          attempt: crypto.randomUUID(),
        };
      }
      const receipt = await publishServer(vm, attempt, copy.bytes, transfer, retry);
      signal.throwIfAborted();
      hybrid.sources.server = {
        state: 'available',
        revision: receipt.revision,
        sha256: receipt.sha256,
      };
      hybrid.initialDigest = copy.digest;
      hybrid.serverOutcome = 'Saved on Server';
      delete hybrid.attempt;
      delete hybrid.serverPending;
      delete hybrid.serverConflict;
    } catch (error) {
      if (signal.aborted) return;
      const reason = error instanceof Error ? error.message : 'Server save failed.';
      const outcome = error instanceof ServerSaveError ? error.outcome : 'failed';
      hybrid.serverOutcome = `${outcome === 'unknown' ? 'Unknown' : outcome === 'conflict' ? 'Conflict' : 'Failed'} · ${reason}`;
      if (attempt && outcome === 'unknown') hybrid.attempt = attempt;
      else delete hybrid.attempt;
      if (outcome === 'conflict') {
        const current = await discoverServer(vm, copy.media, signal);
        if (current.state === 'available') {
          const { revision, sha256 } = current.value;
          hybrid.sources.server = { state: 'available', revision, sha256 };
          hybrid.serverConflict = { revision, sha256 };
        } else {
          hybrid.sources.server = current;
          delete hybrid.serverConflict;
        }
      }
    }
  }

  function saveMedia(
    ids: ReadonlySet<string>,
    destination: SourceName | 'both',
    overwrite?: Overwrite,
  ) {
    if (state !== 'Stopped') return;
    asynchronous(async (signal) => {
      const cancellation = new AbortController();
      saveCancellation.current = cancellation;
      setSaving(true);
      try {
        for (const [id, copy] of working.current) {
          if (cancellation.signal.aborted) break;
          if (!ids.has(id)) continue;
          if (copy.hybrid) {
            if (destination !== 'server' && copy.digest !== copy.committedDigest)
              copy.hybrid.localPending = true;
            if (destination !== 'local') copy.hybrid.serverPending = true;
          }
          if (destination !== 'server') {
            if (copy.writable) await commitLocal(copy, signal, overwrite);
            else if (copy.digest !== copy.committedDigest)
              copy.outcome = 'Failed · Local storage cannot be written';
            if (signal.aborted) return;
            showStorage();
          }
          if (destination !== 'local' && !cancellation.signal.aborted)
            await commitServer(copy, signal, cancellation.signal, overwrite);
          if (signal.aborted) return;
          showStorage();
        }
        if (cancellation.signal.aborted)
          setMessage(
            'Save cancelled. Verified commits are kept; reconcile any unknown destination before retrying.',
          );
        setStorageEpoch((epoch) => epoch + 1);
      } finally {
        saveCancellation.current = null;
        if (!signal.aborted) setSaving(false);
      }
    });
  }

  function chooseSource(source?: SourceName) {
    if (!sourceReview) return;
    const { target, sources } = sourceReview;
    const confirmation = source ? { source, sources } : undefined;
    if (!source) setSourceReview(null);
    if (target.kind === 'floppy') exchange(target.bay, target.member, confirmation);
    else start(false, confirmation);
  }

  function abandonSave(id: string) {
    if (state !== 'Stopped' || operation.current) return;
    const copy = working.current.get(id);
    const hybrid = copy?.hybrid;
    if (!copy || !hybrid) return;
    if (hybrid.localPending) {
      if (hybrid.localUnknown) {
        hybrid.sources.local = {
          state: 'unavailable',
          reason: 'Earlier Local outcome was abandoned.',
        };
        copy.committedDigest = '';
      }
      copy.outcome = 'Local retry skipped; working image retained';
    }
    if (hybrid.serverPending) {
      if (hybrid.attempt)
        hybrid.sources.server = {
          state: 'unavailable',
          reason: 'Earlier Server outcome was abandoned.',
        };
      hybrid.serverOutcome = 'Server retry skipped; working image retained';
    }
    delete hybrid.localPending;
    delete hybrid.localUnknown;
    delete hybrid.serverPending;
    delete hybrid.attempt;
    showStorage();
  }

  function recoverHardDisk() {
    if (
      !storage ||
      state !== 'Ready' ||
      storageSource?.state !== 'unavailable' ||
      (!storageSource.recoveryRevision && !storageSource.canDiscardFirstAttempt)
    )
      return;
    const revision = storageSource.recoveryRevision;
    asynchronous(async (signal) => {
      try {
        const identity = await hardDiskIdentity(launch);
        if (!identity)
          throw new LocalMediaError('unavailable', 'No local hard disk identity is available.');
        if (revision) await storage.recover(identity, revision, signal);
        else await storage.discardFirstAttempt(identity, signal);
        if (!signal.aborted) {
          setStorageSource(
            revision ? { state: 'available', revision } : { state: 'absent', revision: null },
          );
          setMessage(
            revision
              ? 'The earlier verified local disk was recovered. Select Start to boot it.'
              : 'The unverified first attempt was discarded. No local disk is committed.',
          );
        }
      } catch (error) {
        if (!signal.aborted)
          setMessage(error instanceof Error ? error.message : 'Recovery failed.');
      }
    });
  }

  function selectDisplay(id: string) {
    if (state !== 'Running' && state !== 'Paused') return;
    asynchronous(async (signal) => {
      const next = await adapter.current?.selectDisplay?.(id);
      if (!next) throw new WorkbenchRefusal('This display is unavailable');
      if (!signal.aborted) setStatus(next);
    }, state);
  }

  function input(work: (guest: WorkbenchAdapter, valid: () => boolean) => Promise<void>) {
    const current = adapter.current;
    const signal = scope.current?.signal;
    if (!current || signal?.aborted || recoveringInput.current) return false;
    const generation = inputGeneration.current;
    const valid = () =>
      !signal?.aborted && adapter.current === current && generation === inputGeneration.current;
    return work(current, valid).then(
      () => valid(),
      (error: unknown) => {
        if (signal?.aborted || adapter.current !== current) return;
        if (error instanceof WorkbenchRefusal) {
          setMessage(error.message);
          if (recoveringInput.current) return;
          recoveringInput.current = true;
          inputGeneration.current++;
          setInputRecovering(true);
          setInputEpoch((value) => value + 1);
          void current
            .releaseAll()
            .catch((releaseError: unknown) => {
              if (!signal?.aborted && adapter.current === current) faulted(releaseError);
            })
            .finally(() => {
              recoveringInput.current = false;
              if (!signal?.aborted) setInputRecovering(false);
            });
        } else {
          setInputEpoch((value) => value + 1);
          faulted(error);
        }
        return false;
      },
    );
  }

  function screenshot() {
    if (state !== 'Running' && state !== 'Paused') return;
    asynchronous(async (signal) => {
      const png = await adapter.current?.screenshot();
      if (!png) throw new Error('No guest framebuffer is available');
      if (!signal.aborted) setPreview(png);
    }, state);
  }

  function saveScreenshot() {
    if (!preview) return;
    asynchronous(async (signal) => {
      try {
        const result = await uploadBrowserScreenshot(vm, preview, signal);
        if (!signal.aborted)
          setMessage(
            result.created
              ? 'Screenshot saved to the VM gallery.'
              : result.suppressed
                ? 'This screenshot was previously removed and was not restored.'
                : 'This screenshot is already in the VM gallery.',
          );
      } catch (error) {
        if (!signal.aborted)
          setMessage(error instanceof Error ? error.message : 'Could not save the screenshot');
      }
    });
  }

  function close() {
    const lifetime = scope.current;
    lifetime?.abort();
    const current = adapter.current;
    const graceful = !operation.current && !statusPending.current && current?.disposeGracefully?.();
    if (!graceful) {
      current?.dispose();
      adapter.current = null;
    }
    media.current = null;
    mountedBytes.current = [];
    working.current.clear();
    setState('Closed');
    return graceful
      ? graceful.then(() => {
          if (adapter.current === current) adapter.current = null;
          return scope.current === lifetime;
        })
      : undefined;
  }

  function mediaState(row: StorageRow) {
    if (state === 'Faulted') return 'Unknown · capture unavailable';
    const bay = drives.findIndex(({ mounted }) => mounted?.disk.id === row.id);
    if (bay >= 0 && status?.drives[bay]?.uncertain) return 'Unknown · interrupted write';
    if (row.hybrid?.attempt || row.hybrid?.localUnknown) return 'Unknown · reconcile save';
    if (
      (row.hybrid?.localPending || row.hybrid?.serverPending) &&
      (row.committedDigest === row.digest ||
        (row.hybrid.sources.server.state === 'available' &&
          row.hybrid.sources.server.sha256 === row.digest))
    )
      return 'Incomplete · saved to one destination';
    if (row.dirty || (bay >= 0 && status?.drives[bay]?.changed)) return 'Modified · not saved';
    if (row.id === HDD && ['Running', 'Paused', 'Stopping'].includes(state))
      return 'Unknown · awaiting Stop';
    return 'Unchanged';
  }

  return {
    state,
    status,
    inputEpoch,
    inputRecovering,
    drives,
    pending,
    hardwareLeaseReady,
    saving,
    cancelSave: () => saveCancellation.current?.abort(),
    message,
    fault,
    audio: hasSound
      ? { preference: audioPreference, playback: audioPlayback, change: changeAudio }
      : null,
    optical: hasOptical ? { member: opticalMember, change: changeOptical } : null,
    preview,
    storageRows,
    storageSource,
    storageEpoch,
    nvramCapability:
      'kind' in launch ? browserNvramCapability(launch) : ('not-applicable' as const),
    nvram: nvramTarget && {
      sources: nvramReview?.sources ?? null,
      legacySources: nvramReview?.legacy,
      raw: rawNvram,
      copy: nvramCopy,
      dirty:
        !!nvramCopy &&
        (Object.keys(nvramCopy.failures).length > 0 ||
          ((nvramDigest(nvramCopy.value) !== nvramCopy.baseline || nvramCopy.reset) &&
            !Object.values(nvramCopy.sources).some(
              (source) =>
                source.state === 'verified' &&
                source.current &&
                nvramDigest(source.current.record) === nvramDigest(nvramCopy.value),
            ))),
      choose: (source: NvramSelection) => start(false, undefined, source),
      save: saveNvram,
      reset: resetNvram,
      review: reviewNvram,
    },
    serverEnabled: !!launch.serverPersistence,
    sourceReview,
    chooseSource,
    cancelSourceReview: () => setSourceReview(null),
    start,
    saveLocal: (ids: ReadonlySet<string>, overwrite?: Overwrite) =>
      saveMedia(ids, 'local', overwrite),
    saveServer: (ids: ReadonlySet<string>, overwrite?: Overwrite) =>
      saveMedia(ids, 'server', overwrite),
    saveBoth: (ids: ReadonlySet<string>) => saveMedia(ids, 'both'),
    abandonSave,
    recoverHardDisk,
    mediaState,
    workingImage: (id: string) =>
      state === 'Stopped' && !operation.current ? working.current.get(id)?.bytes : undefined,
    run,
    stop,
    exchange,
    selectDisplay,
    screenshot,
    saveScreenshot,
    close,
    key: (code: string, down: boolean) => input((guest) => guest.keyInput(code, down)) !== false,
    keyChord: (codes: readonly string[]) =>
      input(async (guest, valid) => {
        for (const code of codes) {
          if (!valid()) return;
          await guest.keyInput(code, true);
        }
        for (const code of codes.toReversed()) {
          if (!valid()) return;
          await guest.keyInput(code, false);
        }
      }),
    release: () => {
      inputGeneration.current++;
      return input((guest) => guest.releaseAll());
    },
    mouse: (dx: number, dy: number, buttons: number) =>
      input((guest) => guest.mouse?.(dx, dy, buttons) ?? Promise.resolve()),
  };
}
