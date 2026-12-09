import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from 'react';
import {
  canonicalPcx86Json,
  type BrowserWorkbenchLaunch,
  type BrowserVmIdentity,
} from '@emucat/contracts';
import { useAsync } from '../useAsync';
import { Keyboard, keyboardWidths, type KeyboardSize } from './Keyboard';
import { adjacentDisk, type CollectionMember, type WorkbenchLibrary } from './library-media';
import { MediaBrowser } from './MediaBrowser';
import { constructionScanBytes, scanBytes } from './pcx86-input';
import { useWorkbenchSession } from './session';
import { driveIndices, driveLabels, type DriveIndex } from './adapter';
import './workbench.css';

const tools = {
  display: 'Display',
  control: 'Machine Control',
  bay: 'Media Bay',
  keyboard: 'Virtual Keyboard',
  media: 'Media Browser',
} as const;
type Tool = keyof typeof tools;
type Point = { x: number; y: number };
const defaults: Record<Tool, Point> = {
  display: { x: 16, y: 16 },
  control: { x: 856, y: 16 },
  bay: { x: 856, y: 320 },
  keyboard: { x: 16, y: 543 },
  media: { x: 70, y: 60 },
};

function Menu({
  label,
  children,
  up = false,
}: {
  label: string;
  children: ReactNode;
  up?: boolean;
}) {
  const menu = useRef<HTMLDetailsElement>(null);
  const timer = useRef(0);
  useEffect(() => {
    const details = menu.current;
    const dismiss = (event: globalThis.PointerEvent) => {
      if (details?.open && event.target instanceof Node && !details.contains(event.target))
        details.open = false;
    };
    document.addEventListener('pointerdown', dismiss);
    return () => {
      window.clearTimeout(timer.current);
      document.removeEventListener('pointerdown', dismiss);
    };
  }, []);
  return (
    <details
      ref={menu}
      className={`wb-menu${up ? ' wb-menu-up' : ''}`}
      onPointerEnter={(event) => {
        if (event.pointerType !== 'mouse') return;
        window.clearTimeout(timer.current);
        timer.current = window.setTimeout(() => {
          if (menu.current) menu.current.open = true;
        }, 120);
      }}
      onPointerLeave={() => {
        window.clearTimeout(timer.current);
        timer.current = window.setTimeout(() => {
          if (menu.current) menu.current.open = false;
        }, 280);
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && menu.current?.open) {
          menu.current.open = false;
          menu.current.querySelector('summary')?.focus();
          event.stopPropagation();
        }
      }}
    >
      <summary>{label}</summary>
      <div
        className="wb-menu-items"
        onClick={(event) => {
          if (event.target instanceof HTMLButtonElement && menu.current) menu.current.open = false;
        }}
      >
        {children}
      </div>
    </details>
  );
}

function ToolWindow({
  tool,
  point,
  layer,
  active,
  shown,
  width,
  focus,
  drag,
  hide,
  children,
}: {
  tool: Tool;
  point: Point;
  layer: number;
  active: boolean;
  shown: boolean;
  width: number;
  focus: () => void;
  drag: (event: PointerEvent<HTMLElement>) => void;
  hide: (closed: boolean) => void;
  children: ReactNode;
}) {
  return (
    <section
      className="wb-window"
      data-tool={tool}
      data-active={active}
      hidden={!shown}
      aria-label={tools[tool]}
      style={{ left: point.x, top: point.y, width, zIndex: layer }}
      onPointerDown={focus}
      onFocus={focus}
    >
      <header className="wb-title" onPointerDown={drag}>
        <Menu label={`${tools[tool]} system menu`}>
          <button onClick={() => hide(false)}>Minimize</button>
          <button onClick={() => hide(true)}>Close</button>
        </Menu>
        <strong>{tool === 'keyboard' ? 'Virtual Keyboard — US ANSI 101' : tools[tool]}</strong>
      </header>
      {children}
    </section>
  );
}

type Visibility = 'open' | 'minimized' | 'closed';
const windowSizes = { control: 540, bay: 540, media: 740 };
const floor = (value: number) => Math.max(0, Math.floor(value));

function useSetMembers(library: WorkbenchLibrary, setId: string | undefined) {
  const { readSet, members } = library;
  const load = useCallback(
    (signal: AbortSignal) => (readSet && setId ? readSet(setId, signal) : Promise.resolve(members)),
    [members, readSet, setId],
  );
  return useAsync(load).state;
}

export function Workbench({
  vm,
  launch,
  library,
  exit,
}: {
  vm: BrowserVmIdentity;
  launch: BrowserWorkbenchLaunch;
  library: WorkbenchLibrary;
  exit: () => void;
}) {
  const guestFrame = useRef<HTMLDivElement>(null);
  const guest = useWorkbenchSession(vm, launch, guestFrame, library);
  const dynamic = 'machine' in launch ? launch : null;
  const construction = 'kind' in launch ? launch : null;
  const parts = construction?.definition.components;
  const displays = parts?.filter((part) => part.type === 'video') ?? [];
  const keyboard = parts?.find((part) => part.type === 'keyboard')?.model;
  const displayModel = displays.find(({ id }) => id === guest.status?.activeDisplay) ?? displays[0];
  const cpu = parts?.find((part) => part.type === 'cpu');
  const ram = parts?.reduce((total, part) => total + (part.type === 'ram' ? part.length : 0), 0);
  const disk = construction?.media.hardDisk;
  const primary = disk?.slots[0];
  const slots = construction?.media.floppy.slots;
  const bays = slots ? driveIndices.slice(0, slots.length) : driveIndices.slice(0, 2);
  const diskLabel = dynamic
    ? dynamic.disk
      ? `${dynamic.disk.controller} Type ${dynamic.disk.driveType} · ${dynamic.disk.chs.join(' × ')}`
      : 'No hard disk installed'
    : 'AT Type 2 · 615 × 4 × 17';
  const compatible = (bay: DriveIndex, member: CollectionMember) =>
    member.disk.capacity !== null &&
    (construction
      ? !!member.disk.chs &&
        !!slots?.[bay]?.supportedGeometries.some(
          (geometry) => canonicalPcx86Json(geometry) === canonicalPcx86Json(member.disk.chs),
        )
      : (bay === 0 || bay === 1) &&
        member.disk.capacity !== 1440 &&
        (!dynamic ||
          dynamic.floppyBays[bay].some((capacity) => capacity === member.disk.capacity)));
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
  const [area, setArea] = useState({ width: 1440, height: 840 });
  const [positions, setPositions] = useState(defaults);
  const [stack, setStack] = useState<Tool[]>(['media', 'keyboard', 'control', 'bay', 'display']);
  const [visibility, setVisibility] = useState<Record<Tool, Visibility>>({
    display: 'open',
    control: 'open',
    bay: 'open',
    keyboard: 'closed',
    media: 'closed',
  });
  const [physical, setPhysical] = useState(false);
  const [keyboardEpoch, setKeyboardEpoch] = useState(0);
  const [keyboardSize, setKeyboardSize] = useState<KeyboardSize>('Standard');
  const [aspect, setAspect] = useState('Historical 4:3');
  const [scale, setScale] = useState('Default');
  const [full, setFull] = useState(false);
  const previewDownload = useRef<HTMLAnchorElement>(null);
  const [drive, setDrive] = useState<DriveIndex>(0);
  const [fullscreenError, setFullscreenError] = useState('');
  const active = guest.state === 'Running' && !guest.pending;
  const hasGuest = guest.state === 'Running' || guest.state === 'Paused';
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
      floor(area.height - (tool === 'display' ? 110 : tool === 'keyboard' ? 260 : 160)),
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
    setPhysical(false);
    setKeyboardEpoch((value) => value + 1);
    releaseRef.current();
  }, []);
  const hasVolatileSession = guest.state !== 'Ready' && guest.state !== 'Closed';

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
      const scan = (pressed: boolean) =>
        construction ? constructionScanBytes(code, pressed, keyboard) : scanBytes(code, pressed);
      if (event.metaKey || !scan(true).length) return;
      if (scan(false).length) heldPhysical.current.add(code);
    } else if (!heldPhysical.current.delete(code)) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    guest.key(code, down);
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
  function closeSession() {
    if (
      hasVolatileSession &&
      !window.confirm('Close Session? All volatile disk changes will be lost.')
    )
      return;
    const closing = guest.close();
    if (closing)
      void closing.then((mounted) => {
        if (mounted) exit();
      });
    else exit();
  }
  function tool(tool: Tool, preferred: number, children: ReactNode) {
    const actual = Math.min(preferred, Math.max(120, area.width - 24));
    const location = point(tool, actual);
    return (
      <ToolWindow
        tool={tool}
        point={location}
        width={actual}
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
  const toolButtons = (Object.keys(tools) as Tool[]).map((key) => (
    <button key={key} onClick={() => open(key)}>
      {tools[key]}
    </button>
  ));
  return (
    <main className="wb-shell">
      <title>{vm.vmName} · Workbench · EmuCat</title>
      <nav className="wb-global" aria-label="Workbench menu">
        <strong>EmuCat Workbench</strong>
        <Menu label="Session">
          <button onClick={closeSession}>Close Session</button>
        </Menu>
        <Menu label="Window">{toolButtons}</Menu>
        <span>{vm.vmName}</span>
      </nav>
      <div className="wb-desktop" ref={desk}>
        {tool(
          'display',
          width + 4,
          <>
            <div className="wb-command">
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
                  tabIndex={0}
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
                `${displayModel?.model.toUpperCase() ?? 'CGA'}${mode == null ? '' : ` mode ${mode}`}${construction && guest.status?.width ? ` · ${rawWidth} × ${rawHeight}` : ''} · ${physical ? `${guest.status?.mouseActive ? 'Keyboard and mouse' : 'Keyboard'} captured; Shift+Esc releases` : 'Focus the display to send keyboard input'}`}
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
                disabled={guest.pending || !['Ready', 'Stopped'].includes(guest.state)}
                onClick={guest.start}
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
              Closing or reloading discards disk changes. Stop captures controller-stable bytes, not
              guest filesystem consistency.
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
                <div className="wb-drive" key={bay}>
                  <strong>
                    Drive {label}
                    {slots?.[bay] && ` · ${slots[bay].capacityKiB} KiB`}
                  </strong>
                  <span className="wb-readout" aria-label={`Drive ${label} media`}>
                    {mounted ? `${mounted.disk.label} · write protected` : 'Empty'}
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
            {guest.message && <p role="status">{guest.message}</p>}
          </div>,
        )}
        {tool(
          'keyboard',
          keyboardWidths[keyboardSize],
          <Keyboard
            key={keyboardEpoch}
            active={active}
            leds={guest.status?.leds ?? null}
            send={guest.key}
            size={keyboardSize}
            onSize={setKeyboardSize}
          />,
        )}
        {tool(
          'media',
          windowSizes.media,
          <MediaBrowser
            members={library.members}
            nextOffset={library.nextOffset ?? null}
            readPage={library.readPage}
            initial={library.reference?.id ?? ''}
            drive={drive}
            drives={bays}
            onDrive={setDrive}
            insert={(member) => changeDisk(drive, member)}
            compatible={(member) => compatible(drive, member)}
            canInsert={(member) =>
              exchangeAllowed &&
              compatible(drive, member) &&
              guest.drives[drive].mounted?.id !== member.id
            }
            message={guest.message}
          />,
        )}
      </div>
      <footer className="wb-taskbar">
        <Menu label="Tools" up>
          {toolButtons}
        </Menu>
        {(['display', 'control', 'bay', 'keyboard', 'media'] as const)
          .filter((key) => visibility[key] !== 'closed')
          .map((key) => (
            <button key={key} aria-pressed={raised === key} onClick={() => open(key)}>
              {tools[key]}
            </button>
          ))}
        <span aria-label="Session status">{guest.state} · Volatile</span>
        <button onClick={closeSession}>Close Session</button>
      </footer>
    </main>
  );
}
