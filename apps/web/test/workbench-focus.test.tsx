import { act, fireEvent, render, screen } from '@testing-library/react';
import type { BrowserLaunch, BrowserVmIdentity } from '@emucat/contracts';
import { afterEach, expect, it, vi } from 'vitest';
import { Workbench } from '../src/workbench/Workbench';
import { useWorkbenchSession } from '../src/workbench/session';

vi.mock('../src/workbench/session', () => ({ useWorkbenchSession: vi.fn() }));
afterEach(() => vi.unstubAllGlobals());

it('delivers the matching break even if an operation or modifier changes after the make', () => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  const key = vi.fn();
  const release = vi.fn();
  const guest = {
    state: 'Running' as const,
    status: null,
    mounted: [true, false] as [boolean, boolean],
    pending: false,
    message: '',
    fault: '',
    preview: null,
    start: vi.fn(),
    run: vi.fn(),
    stop: vi.fn(),
    exchange: vi.fn(),
    screenshot: vi.fn(),
    saveScreenshot: vi.fn(),
    close: vi.fn(),
    key,
    release,
  };
  vi.mocked(useWorkbenchSession).mockImplementation(() => guest);
  const vm: BrowserVmIdentity = { emulatorType: 'pcjs', vmName: 'Reference' };
  const asset = { size: 1, sha256: 'a'.repeat(64) };
  const launch: BrowserLaunch = {
    profile: 'ibm-at-5170-rev3-cga',
    runtime: { url: 'https://runtime.example.test/runtime.html', protocol: 1, adapter: 1 },
    assets: { bios: asset, cga: asset, install: asset, disk: asset },
  };
  const props = { vm, launch, exit: vi.fn() };
  const { rerender } = render(<Workbench {...props} />);
  const display = screen.getByRole('application', { name: 'Guest display' });
  act(() => display.focus());
  fireEvent.keyDown(display, { code: 'KeyA' });
  guest.pending = true;
  rerender(<Workbench {...props} />);
  fireEvent.keyUp(display, { code: 'KeyA', metaKey: true });
  fireEvent.keyUp(display, { code: 'KeyB' });
  expect(key.mock.calls).toEqual([
    ['KeyA', true],
    ['KeyA', false],
  ]);
  act(() => display.blur());
  expect(release).toHaveBeenCalledTimes(2);
});
