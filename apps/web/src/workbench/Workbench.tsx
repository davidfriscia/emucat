import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from 'react';
import {
  browserFloppyCapacities,
  type BrowserWorkbenchLaunch,
  type BrowserVmIdentity,
} from '@emucat/contracts';
import { UNSAFE_DataRouterContext, useBlocker } from 'react-router';
import { useAsync } from '../useAsync';
import { ConfirmDialog } from '../components/Dialogs';
import { Keyboard } from './Keyboard';
import {
  keyboardDimensions,
  keyboardPreferenceKey,
  keyboardSizes,
  readKeyboardPreferences,
  readKeyboardView,
  workbenchKeyboard,
  writeKeyboardPreference,
} from './keyboard-layout';
import { Menu } from './WorkbenchMenu';
import { adjacentDisk, type CollectionMember, type WorkbenchLibrary } from './library-media';
import { MediaBrowser } from './MediaBrowser';
import { WorkbenchIcon, type WorkbenchIconName } from './WorkbenchIcon';
import { LocalMediaRepository } from './local-media';
import { compatibleFloppy, personalFormats } from './personal-media';
import { PersonalLibrary, SessionMediaPool, StorageManager } from './StorageTools';
import { workbenchScanBytes } from './pcx86-input';
import { useWorkbenchSession } from './session';
import { driveIndices, driveLabels, type DriveIndex } from './adapter';
import './workbench.css';

const tools = {
  display: 'Display',
  control: 'Machine Control',
  bay: 'Media Bay',
  keyboard: 'Virtual Keyboard',
  media: 'Media Browser',
  library: 'Personal Floppy Library',
  pool: 'Session Media Pool',
  storage: 'Storage Manager',
} as const;
type Tool = keyof typeof tools;
const toolIcons = {
  display: 'display',
  control: 'control',
  bay: 'bay',
  keyboard: 'keyboard',
  media: 'folder',
  library: 'floppy-35',
  pool: 'set',
  storage: 'storage',
} as const satisfies Record<Tool, WorkbenchIconName>;
type Point = { x: number; y: number };
const resizableTools = ['media', 'library', 'pool', 'storage'] as const;
type ResizableTool = (typeof resizableTools)[number];
type Size = { width: number; height: number };
type StorageBounds = Partial<Record<ResizableTool, Point & Size>>;
const resizeEdges = ['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw'] as const;
type ResizeEdge = (typeof resizeEdges)[number];
const storageSizes: Record<ResizableTool, Size> = {
  media: { width: 900, height: 560 },
  library: { width: 690, height: 430 },
  pool: { width: 620, height: 370 },
  storage: { width: 850, height: 490 },
};
const isResizableTool = (tool: Tool): tool is ResizableTool =>
  tool === 'media' || tool === 'library' || tool === 'pool' || tool === 'storage';
const defaults: Record<Tool, Point> = {
  display: { x: 16, y: 16 },
  control: { x: 856, y: 16 },
  bay: { x: 856, y: 320 },
  keyboard: { x: 16, y: 543 },
  media: { x: 70, y: 60 },
  library: { x: 85, y: 80 },
  pool: { x: 140, y: 110 },
  storage: { x: 35, y: 65 },
};

function readStorageBounds(key: string | null): StorageBounds {
  if (!key) return {};
  try {
    const raw = localStorage.getItem(key);
    if (!raw || raw.length > 1024) return {};
    const parsed: unknown = JSON.parse(raw);
    const result: StorageBounds = {};
    if (!parsed || typeof parsed !== 'object') return result;
    for (const tool of resizableTools) {
      const bounds: unknown = Reflect.get(parsed, tool);
      if (!bounds || typeof bounds !== 'object') continue;
      const { x, y, width, height } = Object.fromEntries(
        ['x', 'y', 'width', 'height'].map((field) => [
          field,
          Reflect.get(bounds, field) as unknown,
        ]),
      );
      if (
        typeof x === 'number' &&
        typeof y === 'number' &&
        typeof width === 'number' &&
        typeof height === 'number' &&
        [x, y, width, height].every(
          (number) => Number.isFinite(number) && number >= 0 && number <= 10_000,
        ) &&
        width >= 120 &&
        height >= 120
      )
        result[tool] = { x, y, width, height };
    }
    return result;
  } catch {
    return {};
  }
}

function ToolWindow({
  tool,
  title,
  point,
  layer,
  active,
  shown,
  width,
  height,
  focus,
  drag,
  hide,
  onResize,
  onMaximize,
  onLower,
  maximized,
  children,
}: {
  tool: Tool;
  title?: string;
  point: Point;
  layer: number;
  active: boolean;
  shown: boolean;
  width: number;
  height?: number;
  focus: () => void;
  drag: (event: PointerEvent<HTMLElement>) => void;
  hide: (closed: boolean) => void;
  onResize?: (edge: ResizeEdge, event: PointerEvent<HTMLElement>) => void;
  onMaximize?: () => void;
  onLower?: () => void;
  maximized?: boolean;
  children: ReactNode;
}) {
  return (
    <section
      className="wb-window"
      data-tool={tool}
      data-active={active}
      hidden={!shown}
      aria-label={tools[tool]}
      style={{ left: point.x, top: point.y, width, height, zIndex: layer }}
      onPointerDown={focus}
      onFocus={focus}
    >
      <header
        className="wb-title"
        onPointerDown={drag}
        onDoubleClick={(event) => {
          if (event.target instanceof Element && !event.target.closest('details')) onMaximize?.();
        }}
      >
        <Menu
          label={`${tools[tool]} system menu`}
          placement={tool === 'keyboard' ? 'down' : undefined}
        >
          <button onClick={() => hide(false)}>Minimize</button>
          {onMaximize && <button onClick={onMaximize}>{maximized ? 'Restore' : 'Maximize'}</button>}
          {onLower && <button onClick={onLower}>Lower</button>}
          <button onClick={() => hide(true)}>Close</button>
        </Menu>
        <strong>{title ?? tools[tool]}</strong>
      </header>
      {children}
      {!maximized &&
        onResize &&
        resizeEdges.map((edge) => (
          <span
            key={edge}
            aria-hidden="true"
            className={`wb-resize wb-resize-${edge}`}
            onPointerDown={(event) => onResize(edge, event)}
          />
        ))}
    </section>
  );
}

type Visibility = 'open' | 'minimized' | 'closed';
const windowSizes = { control: 540, bay: 540, media: 900, library: 690, pool: 620, storage: 850 };
const floor = (value: number) => Math.max(0, Math.floor(value));

function useSetMembers(library: WorkbenchLibrary, setId: string | undefined) {
  const { readSet, members } = library;
  const load = useCallback(
    (signal: AbortSignal) => (readSet && setId ? readSet(setId, signal) : Promise.resolve(members)),
    [members, readSet, setId],
  );
  return useAsync(load).state;
}

function LeaveGuard({
  shouldBlock,
  saving,
  review,
}: {
  shouldBlock: () => boolean;
  saving: boolean;
  review: () => void;
}) {
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      currentLocation.pathname !== nextLocation.pathname && shouldBlock(),
  );
  if (blocker.state !== 'blocked') return null;
  return (
    <ConfirmDialog
      title="Leave Workbench?"
      action="Discard and Leave"
      cancelLabel="Stay in Workbench"
      danger
      onClose={() => blocker.reset()}
      onConfirm={async () => {
        if (saving) throw new Error('Wait for the local operation to finish.');
        blocker.proceed();
      }}
    >
      <p>Leaving discards unsaved working media. Previously verified Local copies are kept.</p>
      <button
        onClick={() => {
          blocker.reset();
          review();
        }}
      >
        Review in Storage Manager
      </button>
    </ConfirmDialog>
  );
}

export function Workbench({
  vm,
  accountId,
  launch,
  library,
  exit,
}: {
  vm: BrowserVmIdentity;
  accountId?: string;
  launch: BrowserWorkbenchLaunch;
  library: WorkbenchLibrary;
  exit: () => void;
}) {
  const guestFrame = useRef<HTMLDivElement>(null);
  const deploymentId = launch.storageIdentity?.deploymentId;
  const repository = useMemo(
    () =>
      deploymentId && accountId ? new LocalMediaRepository(deploymentId, accountId) : undefined,
    [deploymentId, accountId],
  );
  const layoutKey =
    launch.storageIdentity && accountId
      ? `emucat.workbench.storage-tools.v1:${launch.storageIdentity.deploymentId}:${accountId}:${launch.storageIdentity.vmId}`
      : null;
  const guest = useWorkbenchSession(vm, launch, guestFrame, library, repository, () =>
    open('storage'),
  );
  const router = useContext(UNSAFE_DataRouterContext);
  const allowLeave = useRef(false);
  const dynamic = 'machine' in launch ? launch : null;
  const construction = 'kind' in launch ? launch : null;
  const parts: readonly import('@emucat/contracts').Pcx86GeneratedComponent[] | undefined =
    construction?.definition.components;
  const displays = parts?.filter((part) => part.type === 'video') ?? [];
  const keyboardBinding = workbenchKeyboard(launch);
  const keyboard = keyboardBinding.configured;
  const displayModel = displays.find(({ id }) => id === guest.status?.activeDisplay) ?? displays[0];
  const cpu = parts?.find((part) => part.type === 'cpu');
  const ram = parts?.reduce((total, part) => total + (part.type === 'ram' ? part.length : 0), 0);
  const disk = construction?.media.hardDisk;
  const primary = disk?.slots[0];
  const slots = construction?.media.floppy.slots;
  const bays = slots ? driveIndices.slice(0, slots.length) : driveIndices.slice(0, 2);
  const availablePersonalCapacities = browserFloppyCapacities.filter((capacity) =>
    bays.some((index) =>
      compatibleFloppy(launch, index, capacity, personalFormats[capacity], true),
    ),
  );
  const diskLabel = dynamic
    ? dynamic.disk
      ? `${dynamic.disk.controller} Type ${dynamic.disk.driveType} · ${dynamic.disk.chs.join(' × ')}`
      : 'No hard disk installed'
    : 'AT Type 2 · 615 × 4 × 17';
  const compatible = (bay: DriveIndex, member: CollectionMember) =>
    member.disk.capacity !== null &&
    compatibleFloppy(launch, bay, member.disk.capacity, member.disk.chs, !!member.personal);
  const sets = [
    useSetMembers(library, guest.drives[0].last?.collection?.setId),
    useSetMembers(library, guest.drives[1].last?.collection?.setId),
    useSetMembers(library, guest.drives[2].last?.collection?.setId),
    useSetMembers(library, guest.drives[3].last?.collection?.setId),
  ] as const;
  const desk = useRef<HTMLDivElement>(null);
  const display = useRef<HTMLDivElement>(null);
  const releaseRef = useRef(guest.release);
  const captured = useRef(false);
  const heldPhysical = useRef(new Set<string>());
  const heldVirtual = useRef(new Set<string>());
  const [area, setArea] = useState({ width: 1440, height: 840 });
  const keyboardViewKey = keyboardPreferenceKey(vm, launch, accountId);
  const [keyboardView, setKeyboardView] = useState(() => readKeyboardView(keyboardViewKey));
  const [keyboardPreferences, setKeyboardPreferences] = useState(readKeyboardPreferences);
  const [storedBounds] = useState(() => readStorageBounds(layoutKey));
  const [positions, setPositions] = useState(() => ({
    ...defaults,
    ...storedBounds,
    keyboard: keyboardView.point ?? defaults.keyboard,
  }));
  useEffect(() => {
    writeKeyboardPreference(keyboardViewKey, {
      ...positions.keyboard,
      legend: keyboardView.legend,
    });
  }, [keyboardViewKey, keyboardView.legend, positions.keyboard]);
  useEffect(() => {
    writeKeyboardPreference(null, keyboardPreferences);
  }, [keyboardPreferences]);
  const [storageGeometry, setStorageGeometry] = useState({ ...storageSizes, ...storedBounds });
  useEffect(() => {
    if (!layoutKey) return;
    try {
      localStorage.setItem(
        layoutKey,
        JSON.stringify(
          Object.fromEntries(
            resizableTools.map((tool) => {
              const { x, y } = positions[tool];
              const { width, height } = storageGeometry[tool];
              return [tool, { x, y, width, height }];
            }),
          ),
        ),
      );
    } catch {
      console.warn('Workbench storage tool geometry could not be saved in this browser.');
    }
  }, [layoutKey, positions, storageGeometry]);
  const [maximized, setMaximized] = useState<ResizableTool | null>(null);
  const [stack, setStack] = useState<Tool[]>([
    'storage',
    'pool',
    'library',
    'media',
    'keyboard',
    'control',
    'bay',
    'display',
  ]);
  const [visibility, setVisibility] = useState<Record<Tool, Visibility>>({
    display: 'open',
    control: 'open',
    bay: 'open',
    keyboard: 'closed',
    media: 'closed',
    library: 'closed',
    pool: 'closed',
    storage: 'closed',
  });
  const [physical, setPhysical] = useState(false);
  const [reflection, setReflection] = useState<{
    state: typeof guest.state;
    epoch: number;
    keys: readonly string[];
  }>();
  const physicalKeys =
    reflection?.state === guest.state && reflection.epoch === guest.inputEpoch
      ? reflection.keys
      : [];
  const [keyboardEpoch, setKeyboardEpoch] = useState(0);
  const [aspect, setAspect] = useState('Historical 4:3');
  const [scale, setScale] = useState('Default');
  const [full, setFull] = useState(false);
  const previewDownload = useRef<HTMLAnchorElement>(null);
  const [drive, setDrive] = useState<DriveIndex>(0);
  const [opticalTarget, setOpticalTarget] = useState(false);
  const [enableAudio, setEnableAudio] = useState(false);
  const [clone, setClone] = useState<CollectionMember | null>(null);
  const draggedMedia = useRef<CollectionMember | null>(null);
  const [fullscreenError, setFullscreenError] = useState('');
  const active = guest.state === 'Running' && !guest.pending;
  const { model: keyboardModel } = keyboardBinding;
  const fittingSizes = keyboardModel
    ? keyboardSizes.filter((size) => {
        const { width, height } = keyboardDimensions(keyboardModel, size);
        return width + 4 <= area.width && height + 4 <= area.height;
      })
    : [];
  const keyboardSize = fittingSizes.findLast(
    (size) => keyboardSizes.indexOf(size) <= keyboardSizes.indexOf(keyboardPreferences.size),
  );
  const keyboardBounds =
    keyboardSize && keyboardModel
      ? keyboardDimensions(keyboardModel, keyboardSize)
      : { width: Math.min(540, Math.max(120, area.width - 4)), height: 114 };
  const hasGuest = guest.state === 'Running' || guest.state === 'Paused';
  const playback = guest.status?.audio?.state ?? guest.audio?.playback;
  const audioGesture = Boolean(
    hasGuest &&
    enableAudio &&
    playback === 'blocked' &&
    guest.audio &&
    !guest.audio.preference.muted &&
    guest.audio.preference.volume > 0,
  );
  useEffect(() => {
    const iframe = guestFrame.current?.querySelector('iframe');
    if (!iframe) return;
    iframe.tabIndex = audioGesture ? 0 : -1;
    if (audioGesture) iframe.focus();
  }, [audioGesture]);
  const exchangeAllowed =
    !guest.pending && (hasGuest || guest.state === 'Ready' || guest.state === 'Stopped');
  const raised = stack.findLast((tool) => visibility[tool] === 'open');
  // PCx86 can scale the framebuffer; Raw Pixels uses the logical CGA mode instead.
  const mode = guest.status?.mode;
  const rawWidth = construction
    ? guest.status?.width || displayModel?.screenWidth || 640
    : mode != null && [0, 1, 4, 5].includes(mode)
      ? 320
      : 640;
  const rawHeight = construction ? guest.status?.height || displayModel?.screenHeight || 400 : 200;
  const ratio = aspect === 'Historical 4:3' ? 4 / 3 : rawWidth / rawHeight;
  const point = (tool: Tool, width: number) => ({
    x: Math.min(positions[tool].x, floor(area.width - width - 4)),
    y: Math.min(
      positions[tool].y,
      floor(
        area.height -
          (tool === 'display' ? 110 : tool === 'keyboard' ? keyboardBounds.height + 4 : 160),
      ),
    ),
  });
  const maxDisplay = Math.max(160, floor(Math.min(area.width - 28, (area.height - 112) * ratio)));
  const scaleChoices = [320, 480, 640, 800, 960, 1024, 1280].filter((width) => width <= maxDisplay);
  const width =
    scale === 'Maximum Size'
      ? maxDisplay
      : Math.min(
          maxDisplay,
          scale === 'Default' ? (aspect === 'Historical 4:3' ? 640 : rawWidth) : Number(scale),
        );

  const focus = (tool: Tool) => {
    setStack((current) =>
      current.at(-1) === tool ? current : [...current.filter((other) => other !== tool), tool],
    );
  };
  function open(tool: Tool) {
    setVisibility((current) => ({ ...current, [tool]: 'open' }));
    focus(tool);
  }
  const clearInput = useCallback(() => {
    captured.current = false;
    heldPhysical.current.clear();
    heldVirtual.current.clear();
    setReflection(undefined);
    setPhysical(false);
    setKeyboardEpoch((value) => value + 1);
    releaseRef.current();
  }, []);
  function sendVirtual(code: string, down: boolean) {
    if (down) {
      if (!active || heldVirtual.current.has(code)) return false;
      if (!heldPhysical.current.has(code) && !guest.key(code, true)) return false;
      heldVirtual.current.add(code);
    } else {
      if (!heldVirtual.current.delete(code)) return false;
      if (!heldPhysical.current.has(code)) return guest.key(code, false);
    }
    return true;
  }
  useEffect(() => {
    heldVirtual.current.clear();
    heldPhysical.current.clear();
  }, [guest.inputEpoch, guest.state]);
  useEffect(() => {
    if (!keyboardSize && heldVirtual.current.size) clearInput();
  }, [clearInput, keyboardSize]);
  const untrackedFixedDisk =
    !!(construction ? primary?.selected : dynamic ? dynamic.disk : true) &&
    !guest.storageRows.some(({ media }) => media.kind === 'hard-disk');
  const hasVolatileSession =
    guest.pending ||
    ['Starting', 'Running', 'Paused', 'Stopping', 'Faulted'].includes(guest.state) ||
    (guest.state === 'Stopped' &&
      (!repository ||
        untrackedFixedDisk ||
        guest.nvram?.dirty ||
        guest.storageRows.some(({ dirty }) => dirty)));

  function changeDisk(bay: DriveIndex, next: CollectionMember | null) {
    const mounted = guest.drives[bay].mounted;
    if (
      next &&
      mounted &&
      (!mounted.collection || mounted.collection.setId !== next.collection?.setId) &&
      !window.confirm(`Replace ${mounted.disk.label} in drive ${driveLabels[bay]}?`)
    )
      return;
    clearInput();
    guest.exchange(bay, next);
  }

  useEffect(() => {
    releaseRef.current = guest.release;
  }, [guest.release]);
  useEffect(() => {
    if (!desk.current) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setArea({ width: entry.contentRect.width, height: entry.contentRect.height });
    });
    observer.observe(desk.current);
    const updateFullscreen = () => {
      setFull(document.fullscreenElement === display.current);
      clearInput();
    };
    const visibilityLost = () => {
      if (document.hidden) clearInput();
    };
    document.addEventListener('fullscreenchange', updateFullscreen);
    document.addEventListener('visibilitychange', visibilityLost);
    window.addEventListener('blur', clearInput);
    return () => {
      observer.disconnect();
      document.removeEventListener('fullscreenchange', updateFullscreen);
      document.removeEventListener('visibilitychange', visibilityLost);
      window.removeEventListener('blur', clearInput);
    };
  }, [clearInput]);
  useEffect(() => {
    if (!hasVolatileSession) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [hasVolatileSession]);
  useEffect(() => {
    if (!guest.preview || !previewDownload.current) return;
    const url = URL.createObjectURL(guest.preview);
    previewDownload.current.href = url;
    return () => URL.revokeObjectURL(url);
  }, [guest.preview]);

  function handlePhysical(event: KeyboardEvent<HTMLDivElement>, down: boolean) {
    const { code } = event;
    if (down) {
      if (!captured.current || !active) return;
      if (code === 'Escape' && event.shiftKey) {
        event.preventDefault();
        event.currentTarget.blur();
        return;
      }
      if (
        event.metaKey ||
        code === 'ControlBreak' ||
        !workbenchScanBytes(code, true, !!construction, keyboard).length
      )
        return;
      // A repeat from before blur must not become a new make on recapture.
      if (event.repeat && !heldPhysical.current.has(code)) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (
        !heldPhysical.current.has(code) &&
        workbenchScanBytes(code, false, !!construction, keyboard).length
      ) {
        heldPhysical.current.add(code);
        setReflection({
          keys: [...heldPhysical.current],
          epoch: guest.inputEpoch,
          state: guest.state,
        });
      }
    } else {
      if (!heldPhysical.current.delete(code)) return;
      setReflection({
        keys: [...heldPhysical.current],
        epoch: guest.inputEpoch,
        state: guest.state,
      });
    }
    event.preventDefault();
    event.stopPropagation();
    if (!heldVirtual.current.has(code)) guest.key(code, down);
  }
  function toggleFull() {
    setFullscreenError('');
    const operation = document.fullscreenElement
      ? document.exitFullscreen()
      : display.current?.requestFullscreen();
    void operation?.catch(() => setFullscreenError('Fullscreen is unavailable in this browser.'));
  }
  function drag(tool: Tool, event: PointerEvent<HTMLElement>, origin: Point) {
    if (
      event.button !== 0 ||
      tool === maximized ||
      !(event.target instanceof Element) ||
      event.target.closest('summary,button')
    )
      return;
    const element = event.currentTarget;
    const { clientX, clientY, pointerId } = event;
    element.setPointerCapture(pointerId);
    const move = (next: globalThis.PointerEvent) => {
      if (next.pointerId !== pointerId) return;
      setPositions((current) => ({
        ...current,
        [tool]: {
          x: floor(origin.x + next.clientX - clientX),
          y: floor(origin.y + next.clientY - clientY),
        },
      }));
    };
    element.addEventListener('pointermove', move);
    element.addEventListener(
      'lostpointercapture',
      () => element.removeEventListener('pointermove', move),
      { once: true },
    );
  }
  function resize(
    tool: ResizableTool,
    edge: ResizeEdge,
    event: PointerEvent<HTMLElement>,
    origin: Point,
    size: Size,
  ) {
    if (event.button !== 0) return;
    event.preventDefault();
    const handle = event.currentTarget;
    const { pointerId, clientX, clientY } = event;
    handle.setPointerCapture(pointerId);
    const minimumWidth = Math.min(tool === 'storage' ? 620 : 500, area.width - 8);
    const minimumHeight = Math.min(320, area.height - 8);
    const clamp = (value: number, min: number, max: number) =>
      Math.min(Math.max(min, max), Math.max(min, value));
    const move = (next: globalThis.PointerEvent) => {
      if (next.pointerId !== pointerId) return;
      const dx = next.clientX - clientX;
      const dy = next.clientY - clientY;
      const x = edge.includes('w')
        ? clamp(origin.x + dx, 0, origin.x + size.width - minimumWidth)
        : origin.x;
      const y = edge.includes('n')
        ? clamp(origin.y + dy, 0, origin.y + size.height - minimumHeight)
        : origin.y;
      const width = edge.includes('e')
        ? clamp(size.width + dx, minimumWidth, area.width - origin.x)
        : size.width + origin.x - x;
      const height = edge.includes('s')
        ? clamp(size.height + dy, minimumHeight, area.height - origin.y)
        : size.height + origin.y - y;
      setPositions((current) => ({ ...current, [tool]: { x, y } }));
      setStorageGeometry((current) => ({ ...current, [tool]: { width, height } }));
    };
    const cancel = (next: globalThis.PointerEvent) => {
      if (next.pointerId !== pointerId) return;
      setPositions((current) => ({ ...current, [tool]: origin }));
      setStorageGeometry((current) => ({ ...current, [tool]: size }));
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointercancel', cancel);
    handle.addEventListener(
      'lostpointercapture',
      () => {
        handle.removeEventListener('pointermove', move);
        handle.removeEventListener('pointercancel', cancel);
      },
      { once: true },
    );
  }
  function closeSession() {
    if (guest.pending) return;
    const unsaved = guest.storageRows
      .filter((row) => guest.mediaState(row) !== 'Unchanged')
      .map(({ media }) => (media.kind === 'hard-disk' ? 'Hard disk' : media.label));
    if (untrackedFixedDisk) unsaved.unshift('Hard disk (volatile)');
    if (guest.nvram?.dirty) unsaved.push('NVRAM');
    if (
      hasVolatileSession &&
      !window.confirm(
        `Close Session? Unsaved changes will be lost.${unsaved.length ? `\n\n${unsaved.join('\n')}` : ''}\n\nCancel to review Storage Manager.`,
      )
    )
      return;
    allowLeave.current = true;
    const closing = guest.close();
    if (closing)
      void closing.then((mounted) => {
        if (mounted) exit();
      });
    else exit();
  }
  function tool(tool: Tool, preferred: number, children: ReactNode) {
    const resizable = isResizableTool(tool);
    const isMaximized = maximized === tool;
    const actual =
      tool === 'keyboard'
        ? keyboardBounds.width
        : isMaximized
          ? area.width - 8
          : Math.min(
              resizable ? storageGeometry[tool].width : preferred,
              Math.max(120, area.width - 24),
            );
    const height =
      tool === 'keyboard'
        ? keyboardBounds.height
        : resizable
          ? Math.min(storageGeometry[tool].height, area.height - 8)
          : undefined;
    const normal = point(tool, actual);
    const location = isMaximized
      ? { x: 4, y: 4 }
      : height
        ? { ...normal, y: Math.min(normal.y, floor(area.height - height - 4)) }
        : normal;
    return (
      <ToolWindow
        tool={tool}
        {...(tool === 'keyboard'
          ? {
              title: `Virtual Keyboard — ${keyboardModel ?? 'Model unavailable'}`,
            }
          : {})}
        point={location}
        width={actual}
        height={height}
        {...(resizable && height
          ? {
              height: isMaximized ? area.height - 8 : height,
              onResize: (edge: ResizeEdge, event: PointerEvent<HTMLElement>) =>
                resize(tool, edge, event, location, { width: actual, height }),
              onMaximize: () => setMaximized(isMaximized ? null : tool),
              onLower: () =>
                setStack((current) => [tool, ...current.filter((other) => other !== tool)]),
              maximized: isMaximized,
            }
          : {})}
        layer={stack.indexOf(tool) + 1}
        active={raised === tool}
        shown={visibility[tool] === 'open'}
        focus={() => focus(tool)}
        drag={(event) => drag(tool, event, location)}
        hide={(closed) => {
          if (tool === 'display' || tool === 'keyboard') clearInput();
          setVisibility((current) => ({ ...current, [tool]: closed ? 'closed' : 'minimized' }));
        }}
      >
        {children}
      </ToolWindow>
    );
  }
  const toolKeys = Object.keys(tools) as Tool[];
  const toolButtons = toolKeys
    .filter((key) => repository || !['library', 'pool', 'storage'].includes(key))
    .map((key) => (
      <button key={key} onClick={() => open(key)}>
        {tools[key]}
      </button>
    ));
  return (
    <main className="wb-shell">
      {router && repository && (
        <LeaveGuard
          saving={guest.pending}
          shouldBlock={() => hasVolatileSession && !allowLeave.current}
          review={() => open('storage')}
        />
      )}
      <title>{vm.vmName} · Workbench · EmuCat</title>
      <nav className="wb-global" aria-label="Workbench menu">
        <strong>EmuCat Workbench</strong>
        <Menu label="Session">
          <button disabled={guest.pending} onClick={closeSession}>
            Close Session
          </button>
        </Menu>
        <Menu label="Window">
          {toolButtons}
          {repository && (
            <button
              onClick={() => {
                setPositions(defaults);
                setStorageGeometry(storageSizes);
                setMaximized(null);
              }}
            >
              Restore Default Geometry
            </button>
          )}
        </Menu>
        <span>{vm.vmName}</span>
      </nav>
      <div className="wb-desktop" ref={desk}>
        {tool(
          'display',
          width + 4,
          <>
            <div className="wb-command">
              {guest.audio && (
                <Menu label="Audio" placement="down">
                  <button
                    type="button"
                    role="menuitemcheckbox"
                    aria-checked={guest.audio.preference.muted}
                    disabled={guest.pending}
                    onClick={() =>
                      guest.audio?.change({
                        ...guest.audio.preference,
                        muted: !guest.audio.preference.muted,
                      })
                    }
                  >
                    Mute
                  </button>
                  <Menu label={`Volume… (${guest.audio.preference.volume}%)`} placement="side">
                    {[0, 25, 50, 75, 100].map((volume) => (
                      <button
                        key={volume}
                        type="button"
                        role="menuitemradio"
                        aria-checked={guest.audio?.preference.volume === volume}
                        disabled={guest.pending}
                        onClick={() => guest.audio?.change({ ...guest.audio.preference, volume })}
                      >
                        {volume}%
                      </button>
                    ))}
                  </Menu>
                  {hasGuest &&
                    playback === 'blocked' &&
                    !guest.audio.preference.muted &&
                    guest.audio.preference.volume > 0 && (
                      <button
                        type="button"
                        disabled={guest.pending}
                        onClick={() => {
                          clearInput();
                          setEnableAudio(true);
                          guest.audio?.change(guest.audio.preference);
                        }}
                      >
                        Enable Audio
                      </button>
                    )}
                  {hasGuest && playback === 'unavailable' && (
                    <button type="button" disabled>
                      Browser audio unavailable
                    </button>
                  )}
                </Menu>
              )}
              {displays.length > 1 && (
                <label>
                  Display{' '}
                  <select
                    value={displayModel?.id}
                    disabled={!hasGuest || guest.pending}
                    onChange={(event) => guest.selectDisplay(event.target.value)}
                  >
                    {displays.map(({ id, model }) => (
                      <option key={id} value={id}>
                        {model.toUpperCase()} ({id})
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <label>
                Aspect{' '}
                <select value={aspect} onChange={(event) => setAspect(event.target.value)}>
                  <option>Historical 4:3</option>
                  <option>Raw Pixels</option>
                </select>
              </label>
              <label>
                Size{' '}
                <select value={scale} onChange={(event) => setScale(event.target.value)}>
                  <option>Default</option>
                  {scaleChoices.map((value) => (
                    <option key={value} value={value}>
                      {value} × {Math.round(value / ratio)}
                    </option>
                  ))}
                  {scale !== 'Default' &&
                    scale !== 'Maximum Size' &&
                    !scaleChoices.includes(Number(scale)) && (
                      <option value={scale} hidden>
                        {scale} px
                      </option>
                    )}
                  <option>Maximum Size</option>
                </select>
              </label>
              <button onClick={toggleFull}>Fullscreen</button>
            </div>
            <div className="wb-display" ref={display} style={{ aspectRatio: ratio }}>
              <div
                className="wb-screen"
                data-audio-gesture={audioGesture}
                style={
                  full
                    ? {
                        width: ratio >= innerWidth / innerHeight ? '100vw' : `${ratio * 100}vh`,
                        aspectRatio: ratio,
                      }
                    : undefined
                }
              >
                <div className="wb-guest" ref={guestFrame} />
                <div
                  role="application"
                  aria-label="Guest display"
                  className="wb-guest-focus"
                  tabIndex={audioGesture ? -1 : 0}
                  onPointerDown={(event) => {
                    event.currentTarget.focus();
                    focus('display');
                    captured.current = true;
                    setPhysical(true);
                    if (guest.status?.mouseActive && active) {
                      event.currentTarget.setPointerCapture(event.pointerId);
                      guest.mouse(0, 0, event.buttons);
                    }
                  }}
                  onPointerMove={(event) => {
                    if (guest.status?.mouseActive && active && captured.current)
                      guest.mouse(event.movementX, event.movementY, event.buttons);
                  }}
                  onPointerUp={(event) => {
                    if (guest.status?.mouseActive && active && captured.current)
                      guest.mouse(0, 0, event.buttons);
                  }}
                  onPointerCancel={clearInput}
                  onContextMenu={(event) => {
                    if (guest.status?.mouseActive && active && captured.current)
                      event.preventDefault();
                  }}
                  onFocus={() => {
                    captured.current = true;
                    setPhysical(true);
                    heldVirtual.current.clear();
                    setKeyboardEpoch((value) => value + 1);
                    guest.release();
                  }}
                  onBlur={clearInput}
                  onKeyDown={(event) => handlePhysical(event, true)}
                  onKeyUp={(event) => handlePhysical(event, false)}
                >
                  {!hasGuest && <span>{guest.state}</span>}
                </div>
              </div>
            </div>
            <footer className="wb-status">
              {fullscreenError ||
                (audioGesture
                  ? 'Select Enable guest audio in the display'
                  : `${displayModel?.model.toUpperCase() ?? 'CGA'}${mode == null ? '' : ` mode ${mode}`}${construction && guest.status?.width ? ` · ${rawWidth} × ${rawHeight}` : ''} · ${physical ? `${guest.status?.mouseActive ? 'Keyboard and mouse' : 'Keyboard'} captured; Shift+Esc releases` : 'Focus the display to send keyboard input'}`)}
            </footer>
          </>,
        )}
        {tool(
          'control',
          windowSizes.control,
          <div className="wb-panel">
            <h2>{construction?.title ?? 'IBM PC AT 5170 Rev. 3'}</h2>
            <p>
              {construction && cpu
                ? `${construction.qualification === 'experimental' ? 'Experimental' : 'Validated'} · Intel ${cpu.model} · ${cpu.hz / 1_000_000} MHz · ${(ram ?? 0) / 1024} KiB RAM · ${displays.map(({ model }) => model.toUpperCase()).join(', ')}`
                : dynamic
                  ? `${dynamic.title} · ${dynamic.qualification === 'experimental' ? 'Experimental' : 'Validated'} · Intel ${dynamic.cpu} · ${dynamic.cpuHz / 1_000_000} MHz · ${(dynamic.conventionalBytes + dynamic.extendedBytes) / 1024} KiB RAM · ${dynamic.video}`
                  : 'Intel 80286 · 8 MHz · 1 MiB RAM · IBM CGA'}
            </p>
            <output className="wb-readout" aria-label="Machine state">
              {guest.state}
            </output>
            <div className="wb-actions">
              <button
                disabled={
                  guest.pending ||
                  guest.hardwareLeaseReady === false ||
                  !['Ready', 'Stopped'].includes(guest.state)
                }
                onClick={() => guest.start()}
              >
                Start
              </button>
              <button
                disabled={guest.pending || guest.state !== 'Running'}
                onClick={() => {
                  clearInput();
                  guest.run('pause');
                }}
              >
                Pause
              </button>
              <button
                disabled={guest.pending || guest.state !== 'Paused'}
                onClick={() => guest.run('resume')}
              >
                Resume
              </button>
              <button
                disabled={guest.pending || !hasGuest}
                onClick={() => {
                  clearInput();
                  guest.run('reset');
                }}
              >
                Reset
              </button>
              <button
                disabled={guest.pending || !hasGuest}
                onClick={() => {
                  clearInput();
                  guest.stop();
                }}
              >
                Stop
              </button>
            </div>
            <div className="wb-actions">
              {(repository || guest.nvram) && (
                <button onClick={() => open('storage')}>Storage Manager</button>
              )}
              <button
                disabled={guest.pending || !hasGuest}
                onClick={() => {
                  clearInput();
                  guest.screenshot();
                }}
              >
                Capture Screenshot
              </button>
              <button
                disabled={guest.pending || !guest.preview}
                onClick={() => {
                  clearInput();
                  guest.saveScreenshot();
                }}
              >
                Save to Gallery
              </button>
              {guest.preview && (
                <a ref={previewDownload} download="browser-workbench.png">
                  Download PNG
                </a>
              )}
            </div>
            {guest.fault && <p role="alert">{guest.fault}</p>}
            {guest.message && <p role="status">{guest.message}</p>}
            <p className="wb-note">
              Closing or reloading discards unsaved disk changes. Stop captures controller-stable
              bytes, not guest filesystem consistency.
            </p>
          </div>,
        )}
        {tool(
          'bay',
          windowSizes.bay,
          <div className="wb-panel">
            {bays.map((bay) => {
              const { mounted, last } = guest.drives[bay];
              const label = slots?.[bay]?.id ?? driveLabels[bay];
              const status = guest.status?.floppyStatus?.[bay];
              const set = sets[bay];
              const members = set.status === 'success' ? set.data : [];
              const previous = adjacentDisk(members, last, -1);
              const next = adjacentDisk(members, last, 1);
              return (
                <div
                  className="wb-drive"
                  key={bay}
                  onDragOver={(event) => {
                    if (
                      exchangeAllowed &&
                      draggedMedia.current &&
                      compatible(bay, draggedMedia.current)
                    )
                      event.preventDefault();
                  }}
                  onDrop={(event) => {
                    if (
                      !exchangeAllowed ||
                      !draggedMedia.current ||
                      !compatible(bay, draggedMedia.current) ||
                      mounted?.id === draggedMedia.current.id
                    )
                      return;
                    event.preventDefault();
                    const member = draggedMedia.current;
                    draggedMedia.current = null;
                    changeDisk(bay, member);
                  }}
                >
                  <strong>
                    Drive {label}
                    {slots?.[bay] && ` · ${slots[bay].capacityKiB} KiB`}
                  </strong>
                  <span className="wb-readout" aria-label={`Drive ${label} media`}>
                    {mounted
                      ? `${mounted.disk.label} · ${mounted.personal ? 'personal' : 'write protected'}`
                      : 'Empty'}
                    {status?.motor && ' · motor on'}
                    {status?.uncertain && ' · uncertain write'}
                    {status?.changed && ' · changed'}
                  </span>
                  <button
                    disabled={!exchangeAllowed || !mounted}
                    onClick={() => changeDisk(bay, null)}
                  >
                    Eject {label}
                  </button>
                  {last?.collection && (
                    <div className="wb-actions wb-drive-navigation">
                      <button
                        disabled={!exchangeAllowed || !previous || !compatible(bay, previous)}
                        onClick={() => previous && changeDisk(bay, previous)}
                      >
                        Previous {label}
                      </button>
                      <button
                        disabled={!exchangeAllowed || !next || !compatible(bay, next)}
                        onClick={() => next && changeDisk(bay, next)}
                      >
                        Next {label}
                      </button>
                      <button
                        onClick={() => {
                          setDrive(bay);
                          setOpticalTarget(false);
                          open('media');
                        }}
                      >
                        Select disk for {label}
                      </button>
                      {set.status === 'error' && (
                        <span role="status">Could not load the media set.</span>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
            {guest.optical && (
              <div className="wb-drive wb-drive-optical">
                <strong title="Secondary ATAPI">
                  <WorkbenchIcon icon="optical" /> CD-ROM
                </strong>
                <span className="wb-readout" aria-label="CD-ROM media">
                  {guest.optical.member
                    ? `${guest.optical.member.disk.label} · write protected`
                    : 'Empty'}
                  {guest.status?.optical?.reading && ' · active'}
                </span>
                <button
                  disabled={
                    !exchangeAllowed || !guest.optical.member || guest.status?.optical?.reading
                  }
                  onClick={() => guest.optical?.change(null)}
                >
                  Eject CD-ROM
                </button>
                <div className="wb-actions wb-drive-navigation">
                  <button
                    onClick={() => {
                      setOpticalTarget(true);
                      open('media');
                    }}
                  >
                    Browse CDs
                  </button>
                </div>
              </div>
            )}
            {(!construction || disk) && (
              <div className="wb-drive">
                <strong>
                  {disk ? `Fixed Disk · ${disk.model} · ${disk.table}` : 'Fixed Disk'}
                </strong>
                <span className="wb-readout">
                  {disk
                    ? primary?.selected
                      ? `Position 0 · Type ${primary.selected.driveType} · ${primary.selected.chs.join(' × ')}`
                      : `Position 0 · Empty${primary?.selectable ? '' : ' (not selectable)'}`
                    : diskLabel}
                </span>
                {disk?.slots.some(({ index }) => index === 1) && (
                  <span>Position 1 · Empty (not selectable)</span>
                )}
              </div>
            )}
            <button onClick={() => open('media')}>Browse Media</button>
            {repository && <button onClick={() => open('library')}>Personal Floppy Library</button>}
            {guest.message && <p role="status">{guest.message}</p>}
          </div>,
        )}
        {tool(
          'keyboard',
          keyboardBounds.width,
          visibility.keyboard === 'open' && (
            <Keyboard
              key={`${keyboardViewKey}:${guest.inputEpoch}:${keyboardEpoch}:${guest.state}`}
              {...keyboardBinding}
              reason={
                keyboardBinding.reason ??
                (guest.inputRecovering ? 'Recovering keyboard state' : guest.fault || null)
              }
              session={guest.state}
              active={active && visibility.keyboard === 'open' && !guest.inputRecovering}
              captured={physical}
              send={sendVirtual}
              sendChord={(codes) =>
                guest.keyChord(codes.filter((code) => !heldPhysical.current.has(code)))
              }
              protocol={launch.runtime.protocol}
              release={clearInput}
              physicalKeys={physicalKeys}
              size={keyboardSize}
              fittingSizes={fittingSizes}
              preferences={keyboardPreferences}
              onPreferences={(preference) =>
                setKeyboardPreferences((current) => ({ ...current, ...preference }))
              }
              legend={keyboardView.legend}
              onLegend={(legend) => setKeyboardView((current) => ({ ...current, legend }))}
            />
          ),
        )}
        {tool(
          'media',
          windowSizes.media,
          <MediaBrowser
            members={library.members}
            nextOffset={library.nextOffset ?? null}
            readPage={library.readPage}
            readSet={library.readSet}
            initial={library.reference?.id ?? ''}
            drive={guest.optical && opticalTarget ? 'optical' : drive}
            drives={guest.optical ? [...bays, 'optical'] : bays}
            supportedCapacities={(bay) =>
              browserFloppyCapacities.filter((capacity) =>
                compatibleFloppy(launch, bay, capacity, personalFormats[capacity]),
              )
            }
            onDrive={(target) => {
              setOpticalTarget(target === 'optical');
              if (target !== 'optical') setDrive(target);
            }}
            onDrag={(member) => {
              draggedMedia.current = member;
            }}
            insert={(member) => {
              if (guest.optical && opticalTarget) guest.optical.change(member);
              else changeDisk(drive, member);
            }}
            {...(repository
              ? {
                  clone: (member: CollectionMember) => {
                    setClone(member);
                    open('library');
                  },
                }
              : {})}
            compatible={(target, member) =>
              target === 'optical'
                ? member.disk.opticalMountable === true
                : compatible(target, member)
            }
            insertionBlock={(member) =>
              !exchangeAllowed
                ? 'Media exchange is unavailable while the machine is busy'
                : guest.optical && opticalTarget
                  ? guest.optical.member?.id === member.id
                    ? 'Already inserted in CD-ROM'
                    : null
                  : guest.drives[drive].mounted?.id === member.id
                    ? `Already inserted in Drive ${driveLabels[drive]}`
                    : null
            }
            message={guest.message}
          />,
        )}
        {repository &&
          tool(
            'library',
            windowSizes.library,
            <PersonalLibrary
              vm={vm}
              repository={repository}
              guest={guest}
              library={library}
              clone={clone}
              setClone={setClone}
              insert={(member) => changeDisk(drive, member)}
              bays={bays}
              bay={drive}
              setBay={setDrive}
              capacities={availablePersonalCapacities}
              compatible={(member) => compatible(drive, member)}
              onDrag={(member) => {
                draggedMedia.current = member;
              }}
            />,
          )}
        {repository &&
          tool(
            'pool',
            windowSizes.pool,
            <SessionMediaPool guest={guest} insert={(member) => changeDisk(drive, member)} />,
          )}
        {(repository || guest.nvram) &&
          tool('storage', windowSizes.storage, <StorageManager guest={guest} />)}
      </div>
      <footer className="wb-taskbar">
        {toolKeys
          .filter((key) => visibility[key] !== 'closed')
          .map((key) => (
            <button
              key={key}
              className="wb-task-window"
              aria-pressed={raised === key}
              onClick={() => open(key)}
            >
              <WorkbenchIcon icon={toolIcons[key]} />
              {tools[key]}
            </button>
          ))}
        <span aria-label="Session status">
          {guest.state} ·{' '}
          {guest.nvram?.dirty || (repository && guest.storageRows.some(({ dirty }) => dirty))
            ? 'Unsaved media'
            : 'Volatile'}
        </span>
        {repository && hasVolatileSession && (
          <button onClick={() => open('storage')}>Review Unsaved Media</button>
        )}
        <button disabled={guest.pending} onClick={closeSession}>
          Close Session
        </button>
      </footer>
    </main>
  );
}
