import { fireEvent, render, screen, within } from '@testing-library/react';
import { useState, type ComponentProps } from 'react';
import { expect, it, vi } from 'vitest';
import { Keyboard } from '../src/workbench/Keyboard';
import { constructionScanBytes, scanBytes } from '../src/workbench/pcx86-input';
import {
  keyboardAccepts,
  keyboardChordCodes,
  keyboardDimensions,
  keyboardLayouts,
  keyboardSizes,
  readKeyboardView,
  resolveKeyboard,
  writeKeyboardPreference,
} from '../src/workbench/keyboard-layout';

type Props = ComponentProps<typeof Keyboard>;
function setup(overrides: Partial<Props> = {}) {
  const props: Props = {
    model: 'ANSI101',
    reason: null,
    construction: true,
    configured: 'us101',
    session: 'Running',
    active: true,
    captured: false,
    send: vi.fn(() => true),
    sendChord: vi.fn((): false => false),
    protocol: 3,
    release: vi.fn(),
    physicalKeys: [],
    size: 'Standard',
    preferences: { size: 'Standard', mode: 'Sticky one-shot', reflect: true },
    onPreferences: vi.fn(),
    fittingSizes: keyboardSizes,
    legend: 'en-US',
    onLegend: vi.fn(),
    ...overrides,
  };
  return { props, ...render(<Keyboard {...props} />) };
}
function key(id: string) {
  const found = document.querySelector<HTMLButtonElement>(`button[data-key="${id}"]`);
  if (!found) throw new Error(`Missing physical position ${id}`);
  return found;
}

it.each([
  [
    'Momentary',
    [
      ['ControlRight', true],
      ['ControlRight', false],
      ['KeyA', true],
      ['KeyA', false],
    ],
  ],
  [
    'Sticky one-shot',
    [
      ['ControlRight', true],
      ['KeyA', true],
      ['KeyA', false],
      ['ControlRight', false],
    ],
  ],
  [
    'Locked',
    [
      ['ControlRight', true],
      ['KeyA', true],
      ['KeyA', false],
    ],
  ],
] as const)('uses the %s modifier policy', (mode, expected) => {
  const { props } = setup({ preferences: { size: 'Standard', mode, reflect: true } });
  fireEvent.click(key('ControlRight'));
  fireEvent.click(key('KeyA'));
  expect(props.send).toHaveBeenCalledTimes(expected.length);
  expect(vi.mocked(props.send).mock.calls).toEqual(expected);
  expect(key('ControlRight').getAttribute('aria-pressed')).toBe(String(mode === 'Locked'));
});

it('generates distinct extended make/break sequences, including the exceptional AT keys', () => {
  expect(scanBytes('ControlRight', true)).toEqual([0xe0, 0x1d]);
  expect(scanBytes('ControlRight', false)).toEqual([0xe0, 0x9d]);
  expect(scanBytes('PrintScreen', true)).toEqual([0xe0, 0x2a, 0xe0, 0x37]);
  expect(scanBytes('PrintScreen', false)).toEqual([0xe0, 0xb7, 0xe0, 0xaa]);
  expect(scanBytes('Pause', true)).toEqual([0xe1, 0x1d, 0x45, 0xe1, 0x9d, 0xc5]);
  expect(scanBytes('Pause', false)).toEqual([]);
  expect(scanBytes('MetaLeft', true)).toEqual([]);
});

it.each([
  ['ArrowUp', 0x48],
  ['ArrowDown', 0x50],
  ['ArrowLeft', 0x4b],
  ['ArrowRight', 0x4d],
  ['Insert', 0x52],
  ['Delete', 0x53],
  ['Home', 0x47],
  ['End', 0x4f],
  ['PageUp', 0x49],
  ['PageDown', 0x51],
  ['ControlRight', 0x1d],
  ['AltRight', 0x38],
  ['NumpadEnter', 0x1c],
  ['NumpadDivide', 0x35],
])('limits extended %s to the applicable construction models', (code, make) => {
  for (const model of ['us101', 'iso102']) {
    expect(constructionScanBytes(code, true, model)).toEqual([0xe0, make]);
    expect(constructionScanBytes(code, false, model)).toEqual([0xe0, make | 0x80]);
  }
  const cursor = code.startsWith('Arrow');
  expect(constructionScanBytes(code, true, 'us84')).toEqual(cursor ? [0xe0, make] : []);
  expect(constructionScanBytes(code, false, 'us84')).toEqual(cursor ? [0xe0, make | 0x80] : []);
  expect(constructionScanBytes(code, true, 'us83')).toEqual([]);
});

it.each([11, 12])('keeps F%s gated by the declared hardware model', (number) => {
  const byte = number === 11 ? 0x57 : 0x58;
  for (const model of ['us101', 'iso102']) {
    expect(constructionScanBytes(`F${number}`, true, model)).toEqual([byte]);
    expect(constructionScanBytes(`F${number}`, false, model)).toEqual([byte | 0x80]);
  }
  expect(constructionScanBytes(`F${number}`, true, 'us84')).toEqual([]);
});

it('keeps US84 keypad reflection separate from dedicated host arrows and reports unknown lamps', () => {
  const { props, rerender } = setup({
    model: 'US84',
    configured: 'us84',
    physicalKeys: ['ArrowUp'],
  });
  expect(screen.queryByRole('button', { name: /^ArrowUp/ })).toBeNull();
  expect(key('Numpad8').dataset.reflected).toBe('false');
  expect(key('SysReq').disabled).toBe(true);
  expect(screen.getByRole('img', { name: 'Num Lock: unknown' })).toBeTruthy();
  fireEvent.click(key('Numpad8'));
  expect(vi.mocked(props.send).mock.calls).toEqual([
    ['Numpad8', true],
    ['Numpad8', false],
  ]);
  rerender(<Keyboard {...props} physicalKeys={['Numpad8']} />);
  expect(key('Numpad8').dataset.reflected).toBe('true');
  rerender(
    <Keyboard
      {...props}
      physicalKeys={['Numpad8']}
      preferences={{ ...props.preferences, reflect: false }}
    />,
  );
  expect(key('Numpad8').dataset.reflected).toBe('false');
});

it('preserves keypad scans and sends the distinct ISO key only to ISO 102', () => {
  expect(constructionScanBytes('Numpad8', true, 'us84')).toEqual([0x48]);
  expect(constructionScanBytes('Numpad2', false, 'us84')).toEqual([0xd0]);
  expect(constructionScanBytes('Numpad8', true, 'iso102')).toEqual([0x48]);
  expect(constructionScanBytes('Numpad2', false, 'iso102')).toEqual([0xd0]);
  expect(constructionScanBytes('Backslash', true, 'iso102')).toEqual([0x2b]);
  expect(constructionScanBytes('IntlBackslash', true, 'iso102')).toEqual([0x56]);
  expect(constructionScanBytes('IntlBackslash', false, 'iso102')).toEqual([0xd6]);
  expect(constructionScanBytes('IntlBackslash', true, 'us101')).toEqual([]);
  expect(scanBytes('IntlBackslash', true)).toEqual([]);
});

it('repaints the same ISO targets and preserves latches and dispatch across legend changes', () => {
  const { props, rerender } = setup({ model: 'ISO102', configured: 'iso102' });
  const digit = key('Digit2');
  const enter = key('Enter');
  const polygon = enter.style.clipPath;
  expect(polygon.split(',').length).toBe(6);
  expect(digit.getAttribute('aria-label')).toContain('@');
  fireEvent.click(key('AltRight'));
  rerender(<Keyboard {...props} legend="it-IT" />);
  expect(key('Enter')).toBe(enter);
  expect(enter.style.clipPath).toBe(polygon);
  expect(key('Digit2')).toBe(digit);
  expect(digit.getAttribute('aria-label')).toContain('"');
  expect(key('AltRight').getAttribute('aria-pressed')).toBe('true');
  expect(props.send).toHaveBeenCalledTimes(1);
  fireEvent.click(key('IntlBackslash'));
  fireEvent.click(key('IntlHash'));
  expect(vi.mocked(props.send).mock.calls).toEqual([
    ['AltRight', true],
    ['IntlBackslash', true],
    ['IntlBackslash', false],
    ['AltRight', false],
    ['Backslash', true],
    ['Backslash', false],
  ]);
});

it('offers ISO-only legend radios at Ready without dispatching', () => {
  const { props, rerender } = setup({
    model: 'ISO102',
    configured: 'iso102',
    session: 'Ready',
    active: false,
  });
  function Demo() {
    const [legend, setLegend] = useState<Props['legend']>('en-US');
    return <Keyboard {...props} legend={legend} onLegend={setLegend} />;
  }
  rerender(<Demo />);
  fireEvent.keyDown(screen.getByText('View'), { key: 'ArrowDown' });
  fireEvent.keyDown(screen.getByText('Keyboard legends'), { key: 'ArrowRight' });
  const menu = within(screen.getByRole('menu', { name: 'Keyboard legends' }));
  expect(menu.getByRole('menuitemradio', { name: 'US English' }).getAttribute('aria-checked')).toBe(
    'true',
  );
  fireEvent.click(menu.getByRole('menuitemradio', { name: 'Italian' }));
  expect(screen.getByText('ISO102 · 102 keys · Italian')).toBeTruthy();
  expect(key('KeyA').disabled).toBe(true);
  expect(props.send).not.toHaveBeenCalled();
});

it('uses only explicit per-VM legend preferences and ignores invalid values', () => {
  writeKeyboardPreference('keyboard-test-a', { legend: 'it-IT', x: 10, y: 20 });
  writeKeyboardPreference('keyboard-test-b', { legend: 'en-GB' });
  expect(readKeyboardView('keyboard-test-a')).toEqual({ legend: 'it-IT', point: { x: 10, y: 20 } });
  expect(readKeyboardView('keyboard-test-b').legend).toBe('en-US');
  expect(readKeyboardView('keyboard-test-absent').legend).toBe('en-US');
});

it.each([
  ['us83', 'US83', 83, 798, 992, 1166],
  ['us84', 'US84', 84, 798, 992, 1166],
  ['us101', 'ANSI101', 101, 834, 1036, 1218],
  ['iso102', 'ISO102', 102, 834, 1036, 1218],
  ['us62', 'US62', 62, 605, 750, 881],
] as const)('resolves %s to its own geometry', (binding, model, count, ...widths) => {
  expect(resolveKeyboard(binding).model).toBe(model);
  const layout = keyboardLayouts[model];
  expect(layout.keys).toHaveLength(count);
  expect(new Set(layout.keys.map(({ keyId }) => keyId)).size).toBe(count);
  expect(keyboardSizes.map((size) => keyboardDimensions(model, size).width)).toEqual(widths);
  for (const cap of layout.keys) {
    expect(cap.hardwareAvailability).toContain(model);
    for (const [x, y] of cap.outline) {
      expect(x).toBeGreaterThanOrEqual(0);
      expect(y).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThanOrEqual(cap.width);
      expect(y).toBeLessThanOrEqual(cap.height);
    }
  }
});

it('fails closed on unknown or mismatched bindings and does not qualify US62', () => {
  expect(resolveKeyboard('pc-unknown').model).toBeNull();
  expect(resolveKeyboard('iso102', 'us101')).toMatchObject({
    model: 'ISO102',
    reason: 'Runtime keyboard model mismatch',
  });
  expect(resolveKeyboard('us62').reason).toMatch(/unqualified/i);
  expect(keyboardAccepts('US62', 'KeyA', true, 'us62')).toBe(false);
  expect(keyboardChordCodes('US62', 0, 3)).toBeNull();
  expect(keyboardAccepts('ISO102', 'IntlBackslash', false)).toBe(false);
});

it('submits the correct chord without releasing an already latched modifier', () => {
  const { props } = setup({ model: 'US84', configured: 'us84' });
  fireEvent.click(key('ControlLeft'));
  fireEvent.click(screen.getByRole('button', { name: 'Ctrl + Alt + Del' }));
  expect(props.sendChord).toHaveBeenCalledWith(['AltLeft', 'NumpadDecimal']);
  expect(key('ControlLeft').getAttribute('aria-pressed')).toBe('true');
  expect(keyboardChordCodes('ANSI101', 0, 3)).toEqual(['ControlLeft', 'AltLeft', 'Delete']);
  expect(keyboardChordCodes('ISO102', 2, 3)).toEqual(['ControlLeft', 'ControlBreak']);
  expect(scanBytes('ControlBreak', true)).toEqual([0xe0, 0x46, 0xe0, 0xc6]);
});
