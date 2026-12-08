import { act, renderHook, waitFor } from '@testing-library/react';
import type { BrowserLaunch, BrowserVmIdentity } from '@emucat/contracts';
import { expect, it, vi } from 'vitest';
import type { Floppy, WorkbenchAdapter, WorkbenchStatus } from '../src/workbench/adapter';
import type { CollectionMember } from '../src/workbench/library-media';
import { useWorkbenchSession } from '../src/workbench/session';

const mocks = vi.hoisted(() => ({
  load: vi.fn(),
  adapter: vi.fn(),
  Refusal: class WorkbenchRefusal extends Error {},
}));
vi.mock('../src/api', () => ({ fetchBrowserAsset: mocks.load }));
vi.mock('../src/workbench/pcx86-adapter', () => ({
  PCx86Adapter: mocks.adapter,
  WorkbenchRefusal: mocks.Refusal,
}));

function member(id: string, capacity: 360 | 1200): CollectionMember {
  return {
    id,
    disk: {
      id,
      label: id,
      filename: `${id}.img`,
      format: 'raw',
      size: capacity * 1024,
      sha256: 'a'.repeat(64),
      geometry: null,
      capacity,
      availability: 'Available',
    },
    collection: null,
  };
}

it('retains mounted media on controller refusal and installs only verified read-only floppies', async () => {
  const reference = member('reference', 360);
  const second = member('second', 1200);
  const running: WorkbenchStatus = {
    state: 'running',
    running: true,
    busy: false,
    aborted: false,
    width: 640,
    height: 400,
    mode: null,
    leds: null,
    drives: [{ id: reference.disk.id, changed: false, uncertain: false }, null],
  };
  const exchange = vi.fn<WorkbenchAdapter['exchange']>();
  const initialize = vi.fn().mockResolvedValue(running);
  const dispose = vi.fn();
  mocks.adapter.mockImplementation(function () {
    return {
      initialize,
      start: async () => running,
      exchange,
      dispose,
      status: async () => running,
    };
  });
  mocks.load.mockResolvedValue(new ArrayBuffer(1));
  const readDisk = vi.fn(async ({ size }: CollectionMember['disk']) => new ArrayBuffer(size));
  const library = { members: [reference, second], reference, readDisk };
  const vm: BrowserVmIdentity = { emulatorType: 'pcjs', vmName: 'Reference' };
  const asset = { size: 1, sha256: 'a'.repeat(64) };
  const launch: BrowserLaunch = {
    profile: 'ibm-at-5170-rev3-cga',
    runtime: { url: 'https://runtime.example.test/runtime.html', protocol: 1, adapter: 1 },
    assets: { bios: asset, cga: asset, install: asset, disk: asset },
  };
  const frame = { current: document.createElement('div') };
  const { result } = renderHook(() => useWorkbenchSession(vm, launch, frame, library));
  act(() => result.current.start());
  await waitFor(() => expect(result.current.state).toBe('Running'));
  expect(initialize).toHaveBeenCalledWith(
    expect.objectContaining({
      bays: [expect.objectContaining({ id: 'reference', capacity: 360, readOnly: true }), null],
    }),
  );
  expect(mocks.load.mock.calls.map(([, role]) => role)).toEqual(['bios', 'cga', 'disk']);

  exchange.mockRejectedValueOnce(new mocks.Refusal('The floppy controller is busy'));
  act(() => result.current.exchange(0, second));
  await waitFor(() => expect(result.current.message).toMatch(/busy/));
  expect(result.current.drives[0].mounted).toBe(reference);
  expect(result.current.state).toBe('Running');
  expect(dispose).not.toHaveBeenCalled();

  exchange.mockImplementation(async (bay, floppy: Floppy | null) => {
    const drives: WorkbenchStatus['drives'] = [...running.drives];
    drives[bay] = floppy ? { id: floppy.id, changed: true, uncertain: false } : null;
    return { ...running, drives };
  });
  act(() => result.current.exchange(1, second));
  await waitFor(() => expect(result.current.drives[1].mounted).toBe(second));
  expect(exchange).toHaveBeenLastCalledWith(
    1,
    expect.objectContaining({
      id: second.disk.id,
      capacity: 1200,
      readOnly: true,
    }),
  );
  act(() => result.current.exchange(1, null));
  await waitFor(() => expect(result.current.drives[1]).toEqual({ mounted: null, last: second }));
});
