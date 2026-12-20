import { act, fireEvent, render, screen, within } from '@testing-library/react';
import type { BrowserLaunch, BrowserVmIdentity } from '@emucat/contracts';
import { afterEach, expect, it, vi } from 'vitest';
import { Workbench } from '../src/workbench/Workbench';
import { useWorkbenchSession } from '../src/workbench/session';
import type { CollectionMember } from '../src/workbench/library-media';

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
  const key = vi.fn(() => true);
  const release = vi.fn();
  const reference: CollectionMember = {
    id: 'reference',
    disk: {
      id: 'reference',
      label: 'Reference floppy',
      filename: 'reference.img',
      format: 'raw',
      size: 368640,
      sha256: 'a'.repeat(64),
      geometry: '40 × 2 × 9 × 512',
      capacity: 360,
      availability: 'Available',
    },
    collection: null,
  };
  const guest: ReturnType<typeof useWorkbenchSession> = {
    state: 'Running' as const,
    nvram: null,
    nvramCapability: 'not-applicable',
    audio: null,
    optical: null,
    status: null,
    inputEpoch: 0,
    inputRecovering: false,
    drives: [
      { mounted: reference, last: reference },
      { mounted: null, last: null },
      { mounted: null, last: null },
      { mounted: null, last: null },
    ],
    pending: false,
    hardwareLeaseReady: true,
    saving: false,
    cancelSave: vi.fn(),
    message: '',
    fault: '',
    preview: null,
    storageRows: [],
    storageSource: null,
    storageEpoch: 0,
    serverEnabled: false,
    sourceReview: null,
    chooseSource: vi.fn(),
    cancelSourceReview: vi.fn(),
    saveLocal: vi.fn(),
    saveServer: vi.fn(),
    saveBoth: vi.fn(),
    abandonSave: vi.fn(),
    recoverHardDisk: vi.fn(),
    mediaState: vi.fn(),
    workingImage: vi.fn(),
    start: vi.fn(),
    run: vi.fn(),
    stop: vi.fn(),
    exchange: vi.fn(),
    selectDisplay: vi.fn(),
    mouse: vi.fn(),
    screenshot: vi.fn(),
    saveScreenshot: vi.fn(),
    close: vi.fn(),
    key,
    keyChord: vi.fn(),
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
  const props = {
    vm,
    launch,
    library: { reference, members: [reference], readDisk: vi.fn() },
    exit: vi.fn(),
  };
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
  guest.pending = false;
  rerender(<Workbench {...props} />);
  const menu = within(screen.getByRole('navigation', { name: 'Workbench menu' }));
  const openKeyboard = () => {
    fireEvent.click(menu.getByText('Window', { exact: true }));
    fireEvent.click(menu.getByRole('button', { name: 'Virtual Keyboard' }));
    return within(screen.getByRole('region', { name: 'Virtual Keyboard' }));
  };
  const keyboard = openKeyboard();
  const ctrl = () => keyboard.getByRole('button', { name: /^ControlLeft/ });
  fireEvent.click(ctrl());
  expect(ctrl().getAttribute('aria-pressed')).toBe('true');
  fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
  expect(guest.run).toHaveBeenCalledWith('pause');
  expect(release).toHaveBeenCalledTimes(3);
  expect(ctrl().getAttribute('aria-pressed')).toBe('false');
  guest.state = 'Paused';
  rerender(<Workbench {...props} />);
  expect(ctrl()).toHaveProperty('disabled', true);
  guest.state = 'Running';
  rerender(<Workbench {...props} />);
  fireEvent.click(ctrl());
  fireEvent.keyDown(keyboard.getByText('Virtual Keyboard system menu'), { key: 'ArrowDown' });
  fireEvent.click(keyboard.getByRole('button', { name: 'Close' }));
  expect(release).toHaveBeenCalledTimes(4);
  openKeyboard();
  expect(ctrl().getAttribute('aria-pressed')).toBe('false');
  fireEvent.click(ctrl());
  act(() => window.dispatchEvent(new Event('blur')));
  expect(release).toHaveBeenCalledTimes(5);
  expect(ctrl().getAttribute('aria-pressed')).toBe('false');
  fireEvent.click(ctrl());
  fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
  expect(guest.stop).toHaveBeenCalledTimes(1);
  expect(release).toHaveBeenCalledTimes(6);
  guest.state = 'Stopped';
  rerender(<Workbench {...props} />);
  expect(ctrl()).toHaveProperty('disabled', true);
  expect(ctrl().getAttribute('aria-pressed')).toBe('false');
});
