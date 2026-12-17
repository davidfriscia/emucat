import { memo, useId, useRef, useState } from 'react';
import {
  keyboardAccepts,
  keyboardChordCodes,
  keyboardDimensions,
  keyboardInputCode,
  keyboardLayouts,
  keyboardSizes,
  keyLegend,
  legendProfiles,
  modifierModes,
  type KeyboardKey,
  type KeyboardModel,
  type KeyboardSize,
  type LegendProfile,
  type ModifierMode,
} from './keyboard-layout';
import { Menu } from './WorkbenchMenu';
import './keyboard.css';

const modifier = (key: KeyboardKey) => key.modifierBehavior === 'shared-modifier-policy';
const modifierNames: Record<string, string> = {
  ControlLeft: 'L Ctrl',
  ControlRight: 'R Ctrl',
  AltLeft: 'L Alt',
  AltRight: 'R Alt',
  ShiftLeft: 'L Shift',
  ShiftRight: 'R Shift',
};
const muted = new Set(['modifier', 'function', 'lock', 'system', 'editing']);
const keypadOperators = new Set([
  'NumpadAdd',
  'NumpadSubtract',
  'NumpadMultiplyPrintScreen',
  'NumpadEnter',
  'NumpadMultiply',
  'NumpadDivide',
]);
type VirtualPress = { id: string; token: number | string; modifier: boolean };

const Keycap = memo(function Keycap({
  cap,
  lines,
  pitch,
  scale,
  pressed,
  latched,
  reflected,
  disabled,
}: {
  cap: KeyboardKey;
  lines: readonly string[];
  pitch: number;
  scale: number;
  pressed: boolean;
  latched: boolean;
  reflected: boolean;
  disabled: boolean;
}) {
  const clip = useId();
  const inset = (1.5 * scale) / pitch;
  const pts = cap.outline.map(([x = 0, y = 0], index, outline) => {
    const [px = 0, py = 0] = outline.at(index - 1)!;
    const [nx = 0, ny = 0] = outline[(index + 1) % outline.length]!;
    return [
      (x - inset * (Math.sign(y - py) + Math.sign(ny - y))) * pitch,
      (y + inset * (Math.sign(x - px) + Math.sign(nx - x))) * pitch,
    ] as const;
  });
  const polygon = pts.map((point) => point.join(',')).join(' ');
  const [u = cap.width / 2, v = cap.height / 2] = cap.legendCenter ?? [];
  const centerY = (cap.shape === 'stepped-enter-at' ? 1.5 : v) * pitch;
  const m = muted.has(cap.category) || keypadOperators.has(cap.keyId);
  const face = pressed
    ? '#a09d91'
    : latched || reflected
      ? '#49678d'
      : disabled
        ? m
          ? '#b3b0a4'
          : '#c6c2b6'
        : m
          ? '#bcb9ad'
          : '#dcd8cb';
  return (
    <svg aria-hidden="true" viewBox={`0 0 ${cap.width * pitch} ${cap.height * pitch}`}>
      <defs>
        <clipPath id={clip}>
          <polygon points={polygon} />
        </clipPath>
      </defs>
      <polygon points={polygon} fill={face} />
      {pts.map(([x1, y1], index) => {
        const [x2, y2] = pts[(index + 1) % pts.length]!;
        const horizontal = y1 === y2;
        const bright = horizontal ? x2 > x1 : y2 < y1;
        const raised = bright !== (pressed || latched);
        const dx = horizontal ? 0 : (y2 > y1 ? -2 : 2) * scale;
        const dy = horizontal ? (x2 > x1 ? 2 : -2) * scale : 0;
        return (
          <g key={index}>
            <line
              {...{ x1, y1, x2, y2 }}
              stroke={raised ? '#f2efe3' : '#403f39'}
              strokeWidth={2 * scale}
            />
            <line
              x1={x1 + dx}
              y1={y1 + dy}
              x2={x2 + dx}
              y2={y2 + dy}
              stroke={raised ? '#e9e5d9' : '#68665d'}
              strokeWidth={scale}
            />
          </g>
        );
      })}
      {reflected && (
        <polygon
          points={polygon}
          fill="none"
          stroke="#e7e2bf"
          strokeWidth={4 * scale}
          clipPath={`url(#${clip})`}
        />
      )}
      <g
        textAnchor="middle"
        dominantBaseline="central"
        fill={disabled ? '#403f39' : latched || reflected ? '#f6f4ed' : '#171714'}
      >
        {lines.map((text, index) => {
          const fontSize =
            (lines.length === 3 ? 9.5 : lines.length === 2 ? 11 : text.length > 7 ? 12 : 13) *
            scale;
          const available =
            (cap.shape === 'stepped-enter-iso'
              ? 1.25
              : cap.shape === 'stepped-enter-pcjr'
                ? 1.75
                : cap.width) *
              pitch -
            9 * scale;
          return (
            <text
              key={index}
              x={u * pitch}
              y={
                centerY +
                (index - (lines.length - 1) / 2) * (lines.length === 2 ? 12 : 10) * scale +
                (pressed ? 0.7 * scale : 0)
              }
              fontSize={Math.min(fontSize, available / Math.max(1, text.length * 0.56))}
              fontWeight={
                lines.length === 1 && ['typing', 'function'].includes(cap.category) ? 700 : 400
              }
              className={disabled ? 'wb-disabled-legend' : undefined}
            >
              {text}
            </text>
          );
        })}
      </g>
    </svg>
  );
});

export function Keyboard({
  model,
  reason,
  construction,
  configured,
  session,
  active,
  captured,
  send,
  sendChord,
  protocol,
  release,
  physicalKeys,
  size,
  preferences,
  onPreferences,
  fittingSizes,
  legend,
  onLegend,
}: {
  model: KeyboardModel | null;
  reason: string | null;
  construction: boolean;
  configured?: string;
  session: string;
  active: boolean;
  captured: boolean;
  send: (code: string, down: boolean) => boolean;
  sendChord: (codes: readonly string[]) => Promise<unknown> | false;
  protocol: number;
  release: () => void;
  physicalKeys: readonly string[];
  size?: KeyboardSize;
  preferences: { size: KeyboardSize; mode: ModifierMode; reflect: boolean };
  onPreferences: (value: Partial<typeof preferences>) => void;
  fittingSizes: readonly KeyboardSize[];
  legend: LegendProfile;
  onLegend: (value: LegendProfile) => void;
}) {
  const { mode, reflect } = preferences;
  const latched = useRef(new Set<string>());
  const held = useRef<VirtualPress | null>(null);
  const [visual, setVisual] = useState<{ held: VirtualPress | null; latched: readonly string[] }>({
    held: null,
    latched: [],
  });
  const [chordPending, setChordPending] = useState(false);
  const refresh = () => setVisual({ held: held.current, latched: [...latched.current] });
  const layout = model ? keyboardLayouts[model] : null;
  const canInput = active && !reason && !!size;
  const accepts = (id: string) => !!model && keyboardAccepts(model, id, construction, configured);
  const transmit = (id: string, down: boolean) => {
    const code = model && keyboardInputCode(model, id);
    return !!code && send(code, down);
  };
  function releaseVirtual() {
    const ids = [...latched.current];
    if (held.current && !ids.includes(held.current.id)) ids.push(held.current.id);
    held.current = null;
    latched.current.clear();
    for (const id of ids.reverse()) transmit(id, false);
    refresh();
  }
  function press(key: KeyboardKey, token: number | string) {
    const id = key.keyId;
    if (!canInput || !accepts(id) || held.current || chordPending) return false;
    if (modifier(key) && mode !== 'Momentary') {
      const down = !latched.current.has(id);
      if (!transmit(id, down)) return false;
      if (down) latched.current.add(id);
      else latched.current.delete(id);
    } else if (!transmit(id, true)) return false;
    held.current = { id, token, modifier: modifier(key) };
    refresh();
    return true;
  }
  function lift(token: number | string, cancel = false) {
    const key = held.current;
    if (!key || key.token !== token) return;
    held.current = null;
    if (!key.modifier || mode === 'Momentary') transmit(key.id, false);
    else if (cancel && latched.current.delete(key.id)) transmit(key.id, false);
    if (!key.modifier && mode === 'Sticky one-shot') releaseVirtual();
    else refresh();
  }
  function chord(ids: readonly string[]) {
    if (!model || chordPending) return;
    const codes = ids.flatMap((id) => {
      const code = keyboardInputCode(model, id);
      return !latched.current.has(id) && code ? [code] : [];
    });
    const pending = sendChord(codes);
    if (pending) {
      setChordPending(true);
      void pending.finally(() => setChordPending(false));
    }
  }
  const modifierIds = [...visual.latched];
  if (visual.held?.modifier && mode === 'Momentary') modifierIds.push(visual.held.id);
  const modifiers = modifierIds.map((id) =>
    id === 'AltRight' && model === 'ISO102' && legend === 'it-IT'
      ? 'Alt Gr'
      : (modifierNames[id] ?? id),
  );
  const dimensions = model && size ? keyboardDimensions(model, size) : null;
  const scale = dimensions?.scale ?? 1;
  const pitch = 44 * scale;
  const modelStatus =
    model && layout
      ? `${layout.preview.modelStatus}${model === 'ISO102' ? ` · ${legendProfiles[legend]}` : ''}`
      : 'Model unavailable';
  const modStatus = `Modifiers: ${modifiers.join(', ') || 'None'}${modifiers.length ? ` (${mode === 'Locked' ? 'locked' : mode === 'Momentary' ? 'held' : 'armed'})` : ''}`;
  const inputStatus = `${
    reason
      ? `Input unavailable · ${reason}`
      : canInput
        ? `Running · ${captured ? 'Captured' : 'Input ready'}`
        : `${session} — input inactive`
  }${layout?.indicators.hardware.length ? ' · Locks unknown' : ''}`;

  return (
    <div className="wb-keyboard" data-size={size} data-model={model ?? undefined}>
      <nav className="wb-keyboard-menu" aria-label="Virtual Keyboard menu">
        <Menu label="Modifiers" placement="down">
          {modifierModes.map((option) => (
            <button
              key={option}
              role="menuitemradio"
              aria-checked={mode === option}
              disabled={chordPending}
              onClick={() => {
                if (option === mode) return;
                releaseVirtual();
                onPreferences({ mode: option });
              }}
            >
              {option}
            </button>
          ))}
        </Menu>
        <Menu label="View" placement="down">
          <Menu label="Size" placement="side">
            {keyboardSizes.map((option) => (
              <button
                key={option}
                role="menuitemradio"
                aria-checked={preferences.size === option}
                disabled={chordPending || !fittingSizes.includes(option)}
                onClick={() => {
                  if (option === preferences.size) return;
                  releaseVirtual();
                  onPreferences({ size: option });
                }}
              >
                {option}
              </button>
            ))}
          </Menu>
          <button
            role="menuitemcheckbox"
            aria-checked={reflect}
            onClick={() => onPreferences({ reflect: !reflect })}
          >
            Show physical key state
          </button>
          {model === 'ISO102' && (
            <Menu label="Keyboard legends" placement="side">
              {(['en-US', 'it-IT'] as const).map((profile) => (
                <button
                  key={profile}
                  role="menuitemradio"
                  aria-checked={legend === profile}
                  onClick={() => profile !== legend && onLegend(profile)}
                >
                  {legendProfiles[profile]}
                </button>
              ))}
            </Menu>
          )}
        </Menu>
      </nav>
      {model && layout && size ? (
        <>
          <div className="wb-keyboard-actions">
            {layout.commands.map(({ label, physicalKeyIds }, index) => {
              const codes = keyboardChordCodes(model, index, protocol);
              return (
                <button
                  key={label}
                  type="button"
                  disabled={
                    chordPending ||
                    (index === 3
                      ? !visual.held && !visual.latched.length && !physicalKeys.length
                      : !canInput || !!visual.held || !codes || !physicalKeyIds.every(accepts))
                  }
                  onClick={() => (index === 3 ? release() : codes && chord(codes))}
                >
                  {label}
                </button>
              );
            })}
          </div>
          {layout.indicators.hardware.length > 0 && (
            <div className="wb-keyboard-lamps">
              {layout.indicators.hardware.map((label) => (
                <span key={label} role="img" aria-label={`${label}: unknown`}>
                  <i aria-hidden="true" />
                  {label.split(' ')[0]}
                </span>
              ))}
            </div>
          )}
          <div className="wb-keydeck" aria-label={`${model} · ${layout.keyCount} physical keys`}>
            {layout.keys.map((cap) => {
              const { keyId: id } = cap;
              const label = keyLegend(model, cap, legend);
              const name = [
                label.primaryLegend,
                label.secondaryLegend,
                ...(label.alternateLegends ?? []).map(
                  ({ modifier, legend }) => `${modifier} ${legend}`,
                ),
              ]
                .filter(Boolean)
                .join(' / ');
              const pressed = visual.held?.id === id && (!modifier(cap) || mode === 'Momentary');
              const armed = visual.latched.includes(id);
              const code = keyboardInputCode(model, id);
              const reflected = canInput && reflect && !!code && physicalKeys.includes(code);
              const disabled = !canInput || !accepts(id) || chordPending;
              return (
                <button
                  key={id}
                  type="button"
                  data-key={id}
                  disabled={disabled}
                  aria-label={`${id}${name ? ` — ${name}` : ''}`}
                  title={`${id}${name ? ` · ${name}` : ''}${!accepts(id) ? ' · Input unavailable' : ''}`}
                  aria-pressed={modifier(cap) ? pressed || armed : undefined}
                  data-pressed={pressed}
                  data-latched={armed}
                  data-reflected={reflected}
                  style={{
                    left: 7 + cap.x * pitch,
                    top: 7 + cap.y * pitch,
                    width: cap.width * pitch,
                    height: cap.height * pitch,
                    clipPath: `polygon(${cap.outline
                      .map(
                        ([x = 0, y = 0]) => `${(100 * x) / cap.width}% ${(100 * y) / cap.height}%`,
                      )
                      .join(',')})`,
                  }}
                  onPointerDown={(event) => {
                    if (event.button !== 0 || !press(cap, event.pointerId)) return;
                    event.preventDefault();
                    event.currentTarget.focus({ preventScroll: true });
                    event.currentTarget.setPointerCapture(event.pointerId);
                  }}
                  onPointerUp={(event) => lift(event.pointerId)}
                  onPointerCancel={(event) => lift(event.pointerId, true)}
                  onLostPointerCapture={(event) => lift(event.pointerId, true)}
                  onKeyDown={(event) => {
                    if (event.key !== ' ' && event.key !== 'Enter') return;
                    event.preventDefault();
                    if (!event.repeat) press(cap, event.key);
                  }}
                  onKeyUp={(event) => {
                    if (event.key !== ' ' && event.key !== 'Enter') return;
                    event.preventDefault();
                    lift(event.key);
                  }}
                  onBlur={() => {
                    const token = held.current?.token;
                    if (held.current?.id === id && typeof token === 'string') lift(token, true);
                  }}
                  onClick={(event) => {
                    if (event.detail === 0 && press(cap, 'activate')) lift('activate');
                  }}
                >
                  <Keycap
                    cap={cap}
                    lines={label.displayLines ?? []}
                    {...{ pitch, scale, pressed, reflected }}
                    disabled={canInput && disabled}
                    latched={armed}
                  />
                </button>
              );
            })}
          </div>
        </>
      ) : (
        <p className="wb-keyboard-notice" role="status">
          {reason ?? 'No complete keyboard profile fits the usable desktop.'}
        </p>
      )}
      <footer className="wb-keyboard-status">
        {[modelStatus, modStatus, inputStatus].map((text) => (
          <span key={text} title={text}>
            {text}
          </span>
        ))}
      </footer>
    </div>
  );
}
