import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { Keyboard } from '../src/workbench/Keyboard';
import { constructionScanBytes, scanBytes } from '../src/workbench/pcx86-input';

it('sends a latched modifier around the next virtual keystroke and then releases it', () => {
  const send = vi.fn();
  render(<Keyboard active leds={0b010} send={send} size="Standard" onSize={vi.fn()} />);
  const ctrl = screen.getByRole('button', { name: 'Ctrl Right' });
  fireEvent.click(ctrl);
  expect(ctrl.getAttribute('aria-pressed')).toBe('true');
  fireEvent.click(screen.getByRole('button', { name: 'A' }), { detail: 0 });
  expect(send.mock.calls).toEqual([
    ['ControlRight', true],
    ['KeyA', true],
    ['KeyA', false],
    ['ControlRight', false],
  ]);
  expect(ctrl.getAttribute('aria-pressed')).toBe('false');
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

it('disables unsupported caps on US84 and reflects held host cursor input', () => {
  const send = vi.fn();
  render(
    <Keyboard
      active
      leds={null}
      send={send}
      size="Standard"
      onSize={vi.fn()}
      accepts={(code) => constructionScanBytes(code, true, 'us84').length > 0}
      physicalKeys={['ArrowUp']}
    />,
  );
  const up = screen.getByRole<HTMLButtonElement>('button', { name: 'Up Arrow' });
  const f12 = screen.getByRole<HTMLButtonElement>('button', { name: 'F12' });
  expect(up.disabled).toBe(false);
  expect(up.dataset.pressed).toBe('true');
  expect(f12.disabled).toBe(true);
  fireEvent.click(f12);
  fireEvent.click(up);
  expect(send.mock.calls).toEqual([
    ['ArrowUp', true],
    ['ArrowUp', false],
  ]);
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

it('offers a separate ISO key and Enter shape without replacing ANSI', () => {
  const send = vi.fn();
  const onLayout = vi.fn();
  const props = { active: true, leds: null, send, size: 'Compact' as const, onSize: vi.fn() };
  const { rerender } = render(<Keyboard {...props} onLayout={onLayout} />);
  expect(screen.queryByRole('button', { name: 'ISO extra key' })).toBeNull();
  expect(screen.getByRole('button', { name: /^Enter$/ }).hasAttribute('data-iso-enter')).toBe(
    false,
  );
  fireEvent.change(screen.getByRole('combobox', { name: 'Layout' }), { target: { value: 'ISO' } });
  expect(onLayout).toHaveBeenCalledWith('ISO');
  rerender(<Keyboard {...props} onLayout={onLayout} layout="ISO" />);
  expect(screen.getByRole('button', { name: /^Enter$/ }).hasAttribute('data-iso-enter')).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Shift Left' }));
  fireEvent.click(screen.getByRole('button', { name: 'ISO extra key' }));
  expect(send.mock.calls).toEqual([
    ['ShiftLeft', true],
    ['IntlBackslash', true],
    ['IntlBackslash', false],
    ['ShiftLeft', false],
  ]);
});
