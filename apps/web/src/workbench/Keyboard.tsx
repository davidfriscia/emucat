import { useRef, useState } from 'react';

type Cap = [id: string, primary: string, width?: number, secondary?: string, label?: string];
export type KeyboardLayout = 'ANSI' | 'ISO';
const letters = (text: string): Cap[] => [...text].map((letter) => [`Key${letter}`, letter]);
const digits = [...'1234567890'].map((digit, index): Cap => [
  `Digit${digit}`,
  digit,
  28,
  '!@#$%^&*()'[index],
]);
const fn = (first: number): Cap[] =>
  Array.from({ length: 4 }, (_, index) => {
    const label = `F${first + index}`;
    return [label, label];
  });
const num = (digit: number, secondary?: string, width?: number): Cap => [
  `Numpad${digit}`,
  String(digit),
  width,
  secondary,
  `Num ${digit}`,
];
const rows: [number, number, Cap[]][] = [
  [0, 0, [['Escape', 'Esc', 28, undefined, 'Escape']]],
  [45, 0, fn(1)],
  [185, 0, fn(5)],
  [325, 0, fn(9)],
  [
    475,
    0,
    [
      ['PrintScreen', 'PrtSc', 28, 'SysRq', 'Print Screen'],
      ['ScrollLock', 'Scroll', 28, 'Lock', 'Scroll Lock'],
      ['Pause', 'Pause', 28, 'Break'],
    ],
  ],
  [
    0,
    43,
    [
      ['Backquote', '`', 28, '~'],
      ...digits,
      ['Minus', '-', 28, '_'],
      ['Equal', '=', 28, '+'],
      ['Backspace', 'Backspace', 48],
    ],
  ],
  [
    0,
    75,
    [
      ['Tab', 'Tab', 38],
      ...letters('QWERTYUIOP'),
      ['BracketLeft', '[', 28, '{'],
      ['BracketRight', ']', 28, '}'],
      ['Backslash', '\\', 38, '|'],
    ],
  ],
  [
    0,
    107,
    [
      ['CapsLock', 'Caps Lock', 44],
      ...letters('ASDFGHJKL'),
      ['Semicolon', ';', 28, ':'],
      ['Quote', "'", 28, '"'],
      ['Enter', 'Enter', 64],
    ],
  ],
  [
    0,
    139,
    [
      ['ShiftLeft', 'Shift', 58, undefined, 'Shift Left'],
      ...letters('ZXCVBNM'),
      ['Comma', ',', 28, '<'],
      ['Period', '.', 28, '>'],
      ['Slash', '/', 28, '?'],
      ['ShiftRight', 'Shift', 82, undefined, 'Shift Right'],
    ],
  ],
  [
    0,
    171,
    [
      ['ControlLeft', 'Ctrl', 48, undefined, 'Ctrl Left'],
      ['AltLeft', 'Alt', 48, undefined, 'Alt Left'],
      ['Space', '', 252, undefined, 'Space'],
      ['AltRight', 'Alt', 48, undefined, 'Alt Right'],
      ['ControlRight', 'Ctrl', 48, undefined, 'Ctrl Right'],
    ],
  ],
  [
    475,
    43,
    [
      ['Insert', 'Insert'],
      ['Home', 'Home'],
      ['PageUp', 'PgUp', 28, undefined, 'Page Up'],
    ],
  ],
  [
    475,
    75,
    [
      ['Delete', 'Delete'],
      ['End', 'End'],
      ['PageDown', 'PgDn', 28, undefined, 'Page Down'],
    ],
  ],
  [507, 139, [['ArrowUp', '↑', 28, undefined, 'Up Arrow']]],
  [
    475,
    171,
    [
      ['ArrowLeft', '←', 28, undefined, 'Left Arrow'],
      ['ArrowDown', '↓', 28, undefined, 'Down Arrow'],
      ['ArrowRight', '→', 28, undefined, 'Right Arrow'],
    ],
  ],
  [
    577,
    43,
    [
      ['NumLock', 'Num', 28, 'Lock', 'Num Lock'],
      ['NumpadDivide', '/', 28, undefined, 'Num /'],
      ['NumpadMultiply', '*', 28, undefined, 'Num *'],
      ['NumpadSubtract', '-', 28, undefined, 'Num -'],
    ],
  ],
  [
    577,
    75,
    [num(7, 'Home'), num(8, '↑'), num(9, 'PgUp'), ['NumpadAdd', '+', 28, undefined, 'Num +']],
  ],
  [577, 107, [num(4, '←'), num(5), num(6, '→')]],
  [
    577,
    139,
    [
      num(1, 'End'),
      num(2, '↓'),
      num(3, 'PgDn'),
      ['NumpadEnter', 'Enter', 28, undefined, 'Num Enter'],
    ],
  ],
  [577, 171, [num(0, 'Ins', 60), ['NumpadDecimal', '.', 28, 'Del', 'Num .']]],
];
function layoutKeys(layout: KeyboardLayout) {
  return rows.flatMap(([rowX, y, caps]) => {
    let x = rowX;
    return caps
      .flatMap<Cap>((cap) => {
        if (layout !== 'ISO') return [cap];
        switch (cap[0]) {
          case 'Backslash':
            return [['Enter', 'Enter', 38]];
          case 'Enter':
            return [['Backslash', '\\', 28, '|']];
          case 'ShiftLeft':
            return [
              ['ShiftLeft', 'Shift', 26, undefined, 'Shift Left'],
              ['IntlBackslash', 'ISO', 28, undefined, 'ISO extra key'],
            ];
          default:
            return [cap];
        }
      })
      .map(([id, primary, width = 28, secondary, label = primary]) => {
        const isoEnter = layout === 'ISO' && id === 'Enter';
        const cap = {
          id,
          primary,
          secondary,
          label,
          x,
          y,
          width,
          isoEnter,
          height: isoEnter || id === 'NumpadEnter' || id === 'NumpadAdd' ? 60 : 28,
        };
        x += width + 4;
        return cap;
      });
  });
}
const keys = { ANSI: layoutKeys('ANSI'), ISO: layoutKeys('ISO') };
const modifier = (id: string) => /^(Control|Alt|Shift)(Left|Right)$/.test(id);

export const keyboardWidths = { Compact: 646, Standard: 738, Large: 862 };
export type KeyboardSize = keyof typeof keyboardWidths;

export function Keyboard({
  active,
  leds,
  send,
  accepts,
  physicalKeys = [],
  size,
  onSize,
  layout = 'ANSI',
  onLayout,
}: {
  active: boolean;
  leds: number | null;
  send: (id: string, down: boolean) => void;
  accepts?: (id: string) => boolean;
  physicalKeys?: readonly string[];
  size: KeyboardSize;
  onSize: (size: KeyboardSize) => void;
  layout?: KeyboardLayout;
  onLayout?: (layout: KeyboardLayout) => void;
}) {
  const [latched, setLatched] = useState<readonly string[]>([]);
  const [pressed, setPressed] = useState<string | null>(null);
  const current = useRef<string | null>(null);
  const travel = (id: string, down: boolean) => {
    if (down) {
      if (current.current) return;
      current.current = id;
      setPressed(id);
    } else {
      if (current.current !== id) return;
      current.current = null;
      setPressed(null);
    }
    send(id, down);
    if (!down && latched.length) {
      for (const code of latched.toReversed()) send(code, false);
      setLatched([]);
    }
  };
  return (
    <div className="wb-keyboard" data-size={size}>
      <div className="wb-keyboard-bar">
        <label>
          Size{' '}
          <select
            value={size}
            onChange={(event) => {
              const requested = event.target.value;
              if (requested === 'Compact' || requested === 'Standard' || requested === 'Large')
                onSize(requested);
            }}
          >
            {Object.keys(keyboardWidths).map((option) => (
              <option key={option}>{option}</option>
            ))}
          </select>
        </label>
        {onLayout && (
          <label>
            Layout{' '}
            <select
              value={layout}
              onChange={(event) => {
                const requested = event.target.value;
                if (requested === 'ANSI' || requested === 'ISO') onLayout(requested);
              }}
            >
              <option value="ANSI">Enhanced 101-key ANSI</option>
              <option value="ISO">Enhanced 102-key ISO</option>
            </select>
          </label>
        )}
        <span className="wb-leds">
          {['Num Lock', 'Caps Lock', 'Scroll Lock'].map((label, index) => (
            <span key={label} data-on={leds !== null && Boolean(leds & (1 << ((index + 1) % 3)))}>
              {label}
            </span>
          ))}
        </span>
      </div>
      <div
        className="wb-keydeck"
        aria-label={layout === 'ISO' ? 'ISO 102 keys' : 'US ANSI 101 keys'}
      >
        {keys[layout].map(({ id, primary, secondary, label, x, y, width, height, isoEnter }) => (
          <button
            key={id}
            type="button"
            disabled={!active || accepts?.(id) === false}
            aria-label={label}
            aria-pressed={modifier(id) ? latched.includes(id) : undefined}
            data-pressed={pressed === id || latched.includes(id) || physicalKeys.includes(id)}
            data-iso-enter={isoEnter || undefined}
            style={{
              left: `${x / 7.01}%`,
              top: `${y / 1.99}%`,
              width: `${width / 7.01}%`,
              height: `${height / 1.99}%`,
            }}
            onPointerDown={(event) => {
              if (event.button !== 0 || modifier(id)) return;
              event.currentTarget.setPointerCapture(event.pointerId);
              travel(id, true);
            }}
            onPointerUp={() => {
              if (!modifier(id)) travel(id, false);
            }}
            onPointerCancel={() => travel(id, false)}
            onLostPointerCapture={() => travel(id, false)}
            onClick={(event) => {
              if (modifier(id)) {
                const down = !latched.includes(id);
                setLatched(down ? [...latched, id] : latched.filter((code) => code !== id));
                send(id, down);
              } else if (event.detail === 0) {
                travel(id, true);
                travel(id, false);
              }
            }}
          >
            {secondary && <span>{secondary}</span>}
            <strong>{primary}</strong>
          </button>
        ))}
      </div>
    </div>
  );
}
