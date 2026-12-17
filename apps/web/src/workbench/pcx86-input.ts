const scanOrder =
  'Escape Digit1 Digit2 Digit3 Digit4 Digit5 Digit6 Digit7 Digit8 Digit9 Digit0 Minus Equal Backspace Tab KeyQ KeyW KeyE KeyR KeyT KeyY KeyU KeyI KeyO KeyP BracketLeft BracketRight Enter ControlLeft KeyA KeyS KeyD KeyF KeyG KeyH KeyJ KeyK KeyL Semicolon Quote Backquote ShiftLeft Backslash KeyZ KeyX KeyC KeyV KeyB KeyN KeyM Comma Period Slash ShiftRight NumpadMultiply AltLeft Space CapsLock F1 F2 F3 F4 F5 F6 F7 F8 F9 F10 NumLock ScrollLock Numpad7 Numpad8 Numpad9 NumpadSubtract Numpad4 Numpad5 Numpad6 NumpadAdd Numpad1 Numpad2 Numpad3 Numpad0 NumpadDecimal';
const normal = new Map(scanOrder.split(' ').map((code, i) => [code, i + 1]));
normal.set('F11', 0x57).set('F12', 0x58);
const extended = new Map(
  Object.entries({
    NumpadEnter: 0x1c,
    ControlRight: 0x1d,
    NumpadDivide: 0x35,
    AltRight: 0x38,
    Home: 0x47,
    ArrowUp: 0x48,
    PageUp: 0x49,
    ArrowLeft: 0x4b,
    ArrowRight: 0x4d,
    End: 0x4f,
    ArrowDown: 0x50,
    PageDown: 0x51,
    Insert: 0x52,
    Delete: 0x53,
  }),
);
const cursorKeys = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']);

export function scanBytes(code: string, down: boolean): number[] {
  if (code === 'ControlBreak') return down ? [0xe0, 0x46, 0xe0, 0xc6] : [];
  if (code === 'Pause') return down ? [0xe1, 0x1d, 0x45, 0xe1, 0x9d, 0xc5] : [];
  if (code === 'PrintScreen') return down ? [0xe0, 0x2a, 0xe0, 0x37] : [0xe0, 0xb7, 0xe0, 0xaa];
  const prefix = extended.get(code);
  const byte = prefix ?? normal.get(code);
  return byte === undefined
    ? []
    : [...(prefix === undefined ? [] : [0xe0]), byte | (down ? 0 : 0x80)];
}

export function constructionScanBytes(code: string, down: boolean, keyboard: string | undefined) {
  if (code === 'IntlBackslash') return keyboard === 'iso102' ? [down ? 0x56 : 0xd6] : [];
  const keys = scanBytes(code, down);
  // The AT path accepts dedicated cursor scans without aliasing the numeric keypad.
  return keyboard === 'us101' ||
    keyboard === 'iso102' ||
    (keyboard === 'us84' && cursorKeys.has(code)) ||
    ((keyboard === 'us83' || keyboard === 'us84') &&
      keys.length === 1 &&
      code !== 'F11' &&
      code !== 'F12')
    ? keys
    : [];
}

export function workbenchScanBytes(
  code: string,
  down: boolean,
  construction: boolean,
  keyboard: string | undefined,
) {
  return construction ? constructionScanBytes(code, down, keyboard) : scanBytes(code, down);
}
