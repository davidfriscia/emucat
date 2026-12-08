import { useEffect, useRef, useState, type RefObject } from 'react';
import type { BrowserLaunch, BrowserVmIdentity } from '@emucat/contracts';
import { fetchBrowserAsset, uploadBrowserScreenshot } from '../api';
import type { Floppy, WorkbenchAdapter, WorkbenchStatus } from './adapter';
import { PCx86Adapter, WorkbenchRefusal } from './pcx86-adapter';

type State =
  'Ready' | 'Starting' | 'Running' | 'Paused' | 'Stopping' | 'Stopped' | 'Faulted' | 'Closed';
type Mounted = [boolean, boolean];
type Inputs = { bios: ArrayBuffer; cga: ArrayBuffer; install: ArrayBuffer; disk: ArrayBuffer };

export function useWorkbenchSession(
  vm: BrowserVmIdentity,
  launch: BrowserLaunch,
  frame: RefObject<HTMLDivElement | null>,
) {
  const adapter = useRef<WorkbenchAdapter | null>(null);
  const media = useRef<Inputs | null>(null);
  const mountedRef = useRef<Mounted>([true, false]);
  const operation = useRef(false);
  const scope = useRef<AbortController | null>(null);
  const statusPending = useRef(false);
  const recoveringInput = useRef(false);
  const [state, setState] = useState<State>('Ready');
  const [status, setStatus] = useState<WorkbenchStatus | null>(null);
  const [mounted, setMounted] = useState<Mounted>([true, false]);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState('');
  const [fault, setFault] = useState('');
  const [preview, setPreview] = useState<Blob | null>(null);

  const faulted = (error: unknown) => {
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
      if (!current || operation.current || statusPending.current) return;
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
      window.clearInterval(interval);
      adapter.current?.dispose();
      adapter.current = null;
      media.current = null;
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
        if (recover && error instanceof WorkbenchRefusal && adapter.current) {
          setState(recover);
          setMessage(error.message);
        } else faulted(error);
      })
      .finally(() => {
        operation.current = false;
        if (!signal.aborted) setPending(false);
      });
  }

  const floppy = (bay: 0 | 1, image: Inputs): Floppy => ({
    id: bay === 0 ? 'reference-install-a' : 'reference-install-b',
    bytes: image.install,
    capacity: 360,
    readOnly: true,
  });

  function start() {
    if (state !== 'Ready' && state !== 'Stopped') return;
    asynchronous(async (signal) => {
      setState('Starting');
      if (!media.current) {
        const fetchSignal = AbortSignal.any([signal, AbortSignal.timeout(45_000)]);
        const [bios, cga, install, disk] = await Promise.all([
          fetchBrowserAsset(vm, 'bios', launch.assets.bios, fetchSignal),
          fetchBrowserAsset(vm, 'cga', launch.assets.cga, fetchSignal),
          fetchBrowserAsset(vm, 'install', launch.assets.install, fetchSignal),
          fetchBrowserAsset(vm, 'disk', launch.assets.disk, fetchSignal),
        ]);
        if (signal.aborted) return;
        media.current = { bios, cga, install, disk };
      }
      if (!frame.current) throw new Error('The display is unavailable');
      const image = media.current;
      const current = new PCx86Adapter(frame.current, launch.runtime, faulted);
      adapter.current = current;
      await current.initialize({
        bios: image.bios,
        cga: image.cga,
        image: image.disk,
        bays: [
          mountedRef.current[0] ? floppy(0, image) : null,
          mountedRef.current[1] ? floppy(1, image) : null,
        ],
      });
      const next = await current.start();
      if (!next.running || next.aborted) throw new Error('The emulator did not start');
      if (!signal.aborted) {
        setStatus(next);
        setState('Running');
      }
    });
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
        setState(state);
        setMessage(
          'The disk controller is busy. Wait for guest activity to finish, then retry Stop.',
        );
        return;
      }
      media.current.disk = result.image;
      current.dispose();
      adapter.current = null;
      setStatus(null);
      setState('Stopped');
      setMessage('Disk changes are in memory only. Start performs a cold boot.');
    }, state);
  }

  function exchange(bay: 0 | 1, insert: boolean) {
    function mark() {
      const next: Mounted = [...mountedRef.current];
      next[bay] = insert;
      mountedRef.current = next;
      setMounted(next);
    }
    if (state === 'Ready' || state === 'Stopped') mark();
    else if (state === 'Running' || state === 'Paused') {
      asynchronous(async (signal) => {
        if (!adapter.current || !media.current) throw new Error('The guest drives are unavailable');
        const next = await adapter.current.exchange(
          bay,
          insert ? floppy(bay, media.current) : null,
        );
        if (signal.aborted) return;
        if (
          next.aborted ||
          next.drives[bay]?.uncertain ||
          (insert
            ? next.drives[bay]?.id !== floppy(bay, media.current).id
            : next.drives[bay] !== null)
        ) {
          throw new Error('The runtime did not verify the requested floppy state');
        }
        setStatus(next);
        mark();
      }, state);
    }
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
    scope.current?.abort();
    adapter.current?.dispose();
    adapter.current = null;
    media.current = null;
    setState('Closed');
  }

  return {
    state,
    status,
    mounted,
    pending,
    message,
    fault,
    preview,
    start,
    run,
    stop,
    exchange,
    screenshot,
    saveScreenshot,
    close,
    key: (code: string, down: boolean) => input((guest) => guest.keyInput(code, down)),
    release: () => input((guest) => guest.releaseAll()),
  };
}
