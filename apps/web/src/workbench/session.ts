import { useEffect, useRef, useState, type RefObject } from 'react';
import type {
  BrowserWorkbenchLaunch,
  BrowserVmIdentity,
  Pcx86FirmwareRole,
} from '@emucat/contracts';
import {
  fetchBrowserAsset,
  fetchConstructionBrowserAsset,
  fetchDynamicBrowserAsset,
  uploadBrowserScreenshot,
} from '../api';
import {
  geometryBytes,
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
};
export type StorageRow = Omit<WorkingCopy, 'bytes'> & { dirty: boolean };
type DiskSource =
  | Exclude<LocalDiscovery, { state: 'available' }>
  | { state: 'available'; revision: string }
  | { state: 'volatile'; reason: string };
const MAX_PERSONAL_COPIES = 16;
const HDD = 'hard-disk';

export function useWorkbenchSession(
  vm: BrowserVmIdentity,
  launch: BrowserWorkbenchLaunch,
  frame: RefObject<HTMLDivElement | null>,
  library: WorkbenchLibrary,
  storage?: LocalMediaRepository,
) {
  const adapter = useRef<WorkbenchAdapter | null>(null);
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
  const statusPending = useRef(false);
  const recoveringInput = useRef(false);
  const [state, setState] = useState<State>('Ready');
  const [status, setStatus] = useState<WorkbenchStatus | null>(null);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState('');
  const [fault, setFault] = useState('');
  const [preview, setPreview] = useState<Blob | null>(null);
  const [storageRows, setStorageRows] = useState<StorageRow[]>([]);
  const [storageSource, setStorageSource] = useState<DiskSource | null>(null);
  const [storageEpoch, setStorageEpoch] = useState(0);

  function showStorage() {
    setStorageRows(
      [...working.current.values()].map(
        ({ id, media, digest, committedDigest, revision, writable, outcome, conflict }) => ({
          id,
          media,
          digest,
          committedDigest,
          revision,
          writable,
          outcome,
          ...(conflict ? { conflict } : {}),
          dirty: digest !== committedDigest,
        }),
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

  function asynchronous(work: (signal: AbortSignal) => Promise<void>, recover?: State) {
    const signal = scope.current?.signal;
    if (operation.current || !signal || signal.aborted) return;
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

  function start(useBaseline = false) {
    if (state !== 'Ready' && state !== 'Stopped') return;
    asynchronous(async (signal) => {
      setState('Starting');
      if (!media.current) {
        const fetchSignal = AbortSignal.any([signal, AbortSignal.timeout(45_000)]);
        const local = await localHardDisk(fetchSignal, useBaseline);
        const choice = local?.source;
        const diskBytes = choice?.state === 'available' ? choice.bytes : undefined;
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
        if (local && bytes && choice) {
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
          await constructed.initialize({ ...image, bays: floppies });
          current = constructed;
        } else {
          if ('kind' in launch)
            throw new Error('The runtime working copy does not match its launch');
          const legacy = new PCx86Adapter(frame.current, launch.runtime, faulted);
          adapter.current = legacy;
          await legacy.initialize({ ...image, bays: [floppies[0] ?? null, floppies[1] ?? null] });
          current = legacy;
        }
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

  function run(command: 'pause' | 'resume' | 'reset') {
    if (state !== 'Running' && state !== 'Paused') return;
    asynchronous(async (signal) => {
      const next = await adapter.current?.[command]();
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
        const sameRevision = conflict && digest === copy.digest;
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
        'Captured disk changes remain in memory until explicitly saved. Start performs a cold boot.',
      );
    }, state);
  }

  function exchange(bay: DriveIndex, member: CollectionMember | null) {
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
            if (!storage)
              throw new WorkbenchRefusal('Local personal media storage is unavailable.');
            try {
              releaseLease = await storage.holdPersonal(member.personal.id, signal);
            } catch (error) {
              throw new WorkbenchRefusal('The personal floppy could not be acquired.', {
                cause: error,
              });
            }
            const source = await storage.discover(member.personal, readSignal);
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
              writable: storage.canWrite,
              outcome: '',
            };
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

  function saveLocal(ids: ReadonlySet<string>, overwrite?: { id: string; revision: string }) {
    if (!storage || state !== 'Stopped') return;
    asynchronous(async (signal) => {
      for (const [id, copy] of working.current) {
        if (!ids.has(id) || !copy.writable || copy.digest === copy.committedDigest) continue;
        try {
          const target =
            overwrite?.id === id && overwrite.revision === copy.conflict?.revision
              ? overwrite.revision
              : copy.revision;
          validateRawGeometry(copy.bytes, copy.media.chs, copy.media.kind === 'personal-floppy');
          const revision = await storage.save(copy.media, copy.bytes, target, signal);
          if (signal.aborted) return;
          const retained = { ...copy };
          delete retained.conflict;
          working.current.set(id, {
            ...retained,
            revision,
            committedDigest: copy.digest,
            outcome: 'Saved locally',
          });
          if (id === HDD) setStorageSource({ state: 'available', revision });
        } catch (error) {
          if (signal.aborted) return;
          const reason =
            error instanceof Error ? error.message : 'Local save could not be verified.';
          const current =
            error instanceof LocalMediaError && error.code === 'conflict'
              ? await storage.discover(copy.media, signal)
              : null;
          if (signal.aborted) return;
          const retained = { ...copy };
          delete retained.conflict;
          working.current.set(id, {
            ...retained,
            outcome: reason,
            ...(current?.state === 'available'
              ? { conflict: { revision: current.revision, sha256: current.sha256 } }
              : {}),
          });
        }
        showStorage();
      }
      setStorageEpoch((epoch) => epoch + 1);
    });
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

  function input(work: (guest: WorkbenchAdapter) => Promise<void>) {
    const current = adapter.current;
    const signal = scope.current?.signal;
    if (!current || signal?.aborted || recoveringInput.current) return;
    void work(current).catch((error: unknown) => {
      if (signal?.aborted || adapter.current !== current) return;
      if (error instanceof WorkbenchRefusal) {
        setMessage(error.message);
        if (recoveringInput.current) return;
        recoveringInput.current = true;
        void current
          .releaseAll()
          .catch((releaseError: unknown) => {
            if (!signal?.aborted && adapter.current === current) faulted(releaseError);
          })
          .finally(() => {
            recoveringInput.current = false;
          });
      } else faulted(error);
    });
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
              ? 'Screenshot saved to the private gallery.'
              : result.suppressed
                ? 'This screenshot was previously removed and was not restored.'
                : 'This screenshot is already in the private gallery.',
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
    if (row.dirty || (bay >= 0 && status?.drives[bay]?.changed)) return 'Modified · not saved';
    if (row.id === HDD && ['Running', 'Paused', 'Stopping'].includes(state))
      return 'Unknown · awaiting Stop';
    return 'Unchanged';
  }

  return {
    state,
    status,
    drives,
    pending,
    message,
    fault,
    preview,
    storageRows,
    storageSource,
    storageEpoch,
    start,
    saveLocal,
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
    key: (code: string, down: boolean) => input((guest) => guest.keyInput(code, down)),
    release: () => input((guest) => guest.releaseAll()),
    mouse: (dx: number, dy: number, buttons: number) =>
      input((guest) => guest.mouse?.(dx, dy, buttons) ?? Promise.resolve()),
  };
}
