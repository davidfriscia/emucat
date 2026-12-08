import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { Keyboard } from '../src/workbench/Keyboard';
import { scanBytes } from '../src/workbench/pcx86-input';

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
