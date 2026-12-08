import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from 'react';
import type { BrowserLaunch, BrowserVmIdentity } from '@emucat/contracts';
import { Keyboard, keyboardWidths, type KeyboardSize } from './Keyboard';
import { scanBytes } from './pcx86-input';
import { useWorkbenchSession } from './session';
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

export function Workbench({
  vm,
  launch,
  exit,
}: {
  vm: BrowserVmIdentity;
  launch: BrowserLaunch;
  exit: () => void;
}) {
  const guestFrame = useRef<HTMLDivElement>(null);
  const guest = useWorkbenchSession(vm, launch, guestFrame);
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
  const [drive, setDrive] = useState<0 | 1>(0);
  const [view, setView] = useState('Collections');
  const [query, setQuery] = useState('');
  const [fullscreenError, setFullscreenError] = useState('');
  const active = guest.state === 'Running' && !guest.pending;
  const matchingMedia = 'IBM PC-DOS 3.30 installation floppy'
    .toLowerCase()
    .includes(query.trim().toLowerCase());
  const hasGuest = guest.state === 'Running' || guest.state === 'Paused';
  const exchangeAllowed =
    !guest.pending && (hasGuest || guest.state === 'Ready' || guest.state === 'Stopped');
  const raised = stack.findLast((tool) => visibility[tool] === 'open');
  // PCx86 can scale the framebuffer; Raw Pixels uses the logical CGA mode instead.
  const mode = guest.status?.mode;
  const rawWidth = mode != null && [0, 1, 4, 5].includes(mode) ? 320 : 640;
  const ratio = aspect === 'Historical 4:3' ? 4 / 3 : rawWidth / 200;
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
      if (event.metaKey || !scanBytes(code, true).length) return;
      if (scanBytes(code, false).length) heldPhysical.current.add(code);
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
    guest.close();
    exit();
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
                `${guest.status?.mode == null ? 'CGA' : `CGA mode ${guest.status.mode}`} · ${physical ? 'Keyboard captured; Shift+Esc releases' : 'Focus the display to send keyboard input'}`}
            </footer>
          </>,
        )}
        {tool(
          'control',
          windowSizes.control,
          <div className="wb-panel">
            <h2>IBM PC AT 5170 Rev. 3</h2>
            <p>Intel 80286 · 8 MHz · 1 MiB RAM · IBM CGA</p>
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
            {([0, 1] as const).map((bay) => (
              <div className="wb-drive" key={bay}>
                <strong>Drive {bay === 0 ? 'A' : 'B'}</strong>
                <span className="wb-readout">
                  {guest.mounted[bay] ? 'PC-DOS 3.30 · write protected' : 'Empty'}
                </span>
                <button
                  disabled={!exchangeAllowed || !guest.mounted[bay]}
                  onClick={() => {
                    clearInput();
                    guest.exchange(bay, false);
                  }}
                >
                  Eject {bay === 0 ? 'A' : 'B'}
                </button>
              </div>
            ))}
            <div className="wb-drive">
              <strong>Fixed Disk</strong>
              <span className="wb-readout">AT Type 2 · 615 × 4 × 17</span>
            </div>
            <button onClick={() => open('media')}>Browse Media</button>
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
          <div className="wb-panel wb-media">
            <div className="wb-actions">
              <label>
                Search <input value={query} onChange={(event) => setQuery(event.target.value)} />
              </label>
              <label>
                View{' '}
                <select value={view} onChange={(event) => setView(event.target.value)}>
                  <option>Collections</option>
                  <option>Image List</option>
                </select>
              </label>
            </div>
            <div className="wb-media-columns">
              <div className="wb-inset">
                {matchingMedia ? (
                  view === 'Collections' ? (
                    <details open>
                      <summary>IBM PC-DOS</summary>
                      <details open>
                        <summary>3.30</summary>
                        <p>Installation set</p>
                        <p aria-current="true">Disk 1 — Installation floppy</p>
                      </details>
                    </details>
                  ) : (
                    <table>
                      <thead>
                        <tr>
                          <th>Image</th>
                          <th>Capacity</th>
                        </tr>
                      </thead>
                      <tbody>
                        <tr>
                          <td>PC-DOS 3.30 · Installation floppy</td>
                          <td>360 KiB</td>
                        </tr>
                      </tbody>
                    </table>
                  )
                ) : (
                  <p>No matching media.</p>
                )}
              </div>
              <div className="wb-inset">
                {matchingMedia ? (
                  <>
                    <h2>Installation floppy</h2>
                    <dl>
                      <dt>Collection</dt>
                      <dd>IBM PC-DOS · 3.30</dd>
                      <dt>Geometry</dt>
                      <dd>40 × 2 × 9 · RAW FAT12</dd>
                      <dt>Compatibility</dt>
                      <dd>Drive A or B · 360 KiB</dd>
                      <dt>Access</dt>
                      <dd>Private library · write protected</dd>
                    </dl>
                  </>
                ) : (
                  <p>No installation media selected.</p>
                )}
              </div>
            </div>
            <div className="wb-actions">
              <label>
                Target drive{' '}
                <select
                  value={drive}
                  onChange={(event) => setDrive(event.target.value === '0' ? 0 : 1)}
                >
                  <option value={0}>Drive A</option>
                  <option value={1}>Drive B</option>
                </select>
              </label>
              <button
                disabled={!exchangeAllowed || guest.mounted[drive] || !matchingMedia}
                onClick={() => {
                  clearInput();
                  guest.exchange(drive, true);
                }}
              >
                Insert
              </button>
            </div>
          </div>,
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
