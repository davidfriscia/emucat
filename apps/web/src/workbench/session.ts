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
import { canonicalPcx86Json } from '@emucat/contracts';
import type { CollectionMember, WorkbenchLibrary } from './library-media';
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

export function useWorkbenchSession(
  vm: BrowserVmIdentity,
  launch: BrowserWorkbenchLaunch,
  frame: RefObject<HTMLDivElement | null>,
  library: WorkbenchLibrary,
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

  function start() {
    if (state !== 'Ready' && state !== 'Stopped') return;
    asynchronous(async (signal) => {
      setState('Starting');
      if (!media.current) {
        const fetchSignal = AbortSignal.any([signal, AbortSignal.timeout(45_000)]);
        if ('kind' in launch) {
          const firmware = new Map<string, ArrayBuffer>();
          const selectedDisk = launch.media.hardDisk?.slots[0]?.selected;
          const disk = selectedDisk
            ? await fetchConstructionBrowserAsset(
                vm,
                'disk',
                {
                  size: geometryBytes(selectedDisk.chs),
                  sha256: selectedDisk.sha256,
                },
                fetchSignal,
              )
            : undefined;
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
            launch.assets.disk
              ? fetchDynamicBrowserAsset(vm, 'disk', launch.assets.disk, fetchSignal)
              : undefined,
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
            fetchBrowserAsset(vm, 'disk', launch.assets.disk, fetchSignal),
          ]);
          if (signal.aborted) return;
          media.current = { bios, cga, image };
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
      if (result.image) {
        if ('machine' in media.current || 'construction' in media.current)
          media.current.disk = result.image;
        else media.current.image = result.image;
      }
      current.dispose();
      adapter.current = null;
      setStatus(null);
      setState('Stopped');
      setMessage('Disk changes are in memory only. Start performs a cold boot.');
    }, state);
  }

  function exchange(bay: DriveIndex, member: CollectionMember | null) {
    const live = state === 'Running' || state === 'Paused';
    if (!live && state !== 'Ready' && state !== 'Stopped') return;
    asynchronous(async (signal) => {
      if (
        member &&
        (member.disk.capacity === null ||
          ('kind' in launch
            ? !member.disk.chs ||
              !launch.media.floppy.slots[bay]?.supportedGeometries.some(
                (geometry) => canonicalPcx86Json(geometry) === canonicalPcx86Json(member.disk.chs),
              )
            : (bay !== 0 && bay !== 1) ||
              member.disk.capacity === 1440 ||
              ('machine' in launch &&
                !launch.floppyBays[bay].some((capacity) => capacity === member.disk.capacity))))
      )
        throw new WorkbenchRefusal('The floppy image is incompatible with this drive');
      if (
        'kind' in launch &&
        member &&
        driveState.current.some(
          ({ mounted }, index) => index !== bay && mounted?.disk.id === member.disk.id,
        )
      )
        throw new WorkbenchRefusal('This image is already mounted in another drive');
      const floppy = await loadFloppy(
        member,
        AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
      );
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
        setStatus(next);
      }
      const drives: Drives = [...driveState.current];
      drives[bay] = { mounted: member, last: member ?? drives[bay].last };
      mountedBytes.current[bay] = floppy;
      driveState.current = drives;
      setDrives(drives);
    }, state);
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
    setState('Closed');
    return graceful
      ? graceful.then(() => {
          if (adapter.current === current) adapter.current = null;
          return scope.current === lifetime;
        })
      : undefined;
  }

  return {
    state,
    status,
    drives,
    pending,
    message,
    fault,
    preview,
    start,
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
