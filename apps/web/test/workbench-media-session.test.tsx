import { webcrypto } from 'node:crypto';
import { act, renderHook, waitFor } from '@testing-library/react';
import type {
  BrowserLaunch,
  BrowserVmIdentity,
  DynamicBrowserLaunch,
  PersistentSave,
} from '@emucat/contracts';
import { afterEach, expect, it, vi } from 'vitest';
import type { Floppy, WorkbenchAdapter, WorkbenchStatus } from '../src/workbench/adapter';
import type { CollectionMember } from '../src/workbench/library-media';
import {
  LocalMediaRepository,
  LocalMediaError,
  mediaDigest,
  type PersonalFloppy,
} from '../src/workbench/local-media';
import { personalMember } from '../src/workbench/personal-media';
import { useWorkbenchSession } from '../src/workbench/session';
import { ApiRequestError } from '../src/api';

const mocks = vi.hoisted(() => ({
  load: vi.fn(),
  discoverServer: vi.fn(),
  saveServer: vi.fn(),
  adapter: vi.fn(),
  Refusal: class WorkbenchRefusal extends Error {},
}));
vi.mock('../src/api', async (original) => ({
  ...(await original<typeof import('../src/api')>()),
  fetchBrowserAsset: mocks.load,
  fetchDynamicBrowserAsset: mocks.load,
  discoverBrowserServerMedia: mocks.discoverServer,
  saveBrowserServerMedia: mocks.saveServer,
}));
vi.mock('../src/workbench/pcx86-adapter', () => ({
  PCx86Adapter: mocks.adapter,
  WorkbenchRefusal: mocks.Refusal,
}));

afterEach(() => vi.unstubAllGlobals());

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
    expect.objectContaining({ id: second.disk.id, capacity: 1200, readOnly: true }),
  );
  act(() => result.current.exchange(1, null));
  await waitFor(() => expect(result.current.drives[1]).toEqual({ mounted: null, last: second }));
});

it.each(['Local', 'Local failure', 'Server failure'] as const)(
  'retains ejected media and saves only selected captures (%s)',
  async (mode) => {
    vi.stubGlobal('crypto', webcrypto);
    const deploymentId = '497056b5-5497-49b0-b68a-a48141901c2b';
    const repository = new LocalMediaRepository(deploymentId, webcrypto.randomUUID());
    vi.spyOn(repository, 'canWrite', 'get').mockReturnValue(true);
    vi.spyOn(repository, 'holdPersonal').mockResolvedValue(() => {});
    const save = vi
      .spyOn(repository, 'save')
      .mockImplementation(async () => webcrypto.randomUUID());
    mocks.discoverServer.mockReset().mockResolvedValue({ state: 'absent', revision: null });
    mocks.saveServer
      .mockReset()
      .mockImplementation(async (_vm, write: PersistentSave, capture: ArrayBuffer) => ({
        media: write.media,
        revision: webcrypto.randomUUID(),
        attempt: write.attempt,
        size: capture.byteLength,
        sha256: write.sha256,
        format: 'raw',
      }));
    const floppy = (label: string): PersonalFloppy => ({
      kind: 'personal-floppy',
      id: webcrypto.randomUUID(),
      label,
      chs: [40, 2, 9, 512],
      provenance: { kind: 'blank' },
    });
    const mounted = floppy('Mounted floppy');
    const ejected = floppy('Ejected floppy');
    const empty = new ArrayBuffer(368_640);
    const sha256 = await mediaDigest(empty);
    const disk = new ArrayBuffer(1024);
    const diskHash = await mediaDigest(disk);
    const changed = (size: number, marker: number) => {
      const buffer = new Uint8Array(size);
      buffer[600] = marker;
      return buffer.buffer;
    };
    const read = vi.spyOn(repository, 'discover').mockImplementation(async (media) => {
      if (media.kind === 'hard-disk' && 'chs' in media)
        return {
          state: 'available',
          media,
          revision: webcrypto.randomUUID(),
          sha256: diskHash,
          bytes: disk,
        };
      const entry = media.kind === 'personal-floppy' && media.id === mounted.id ? mounted : ejected;
      return {
        state: 'available',
        media: entry,
        revision: webcrypto.randomUUID(),
        sha256,
        bytes: empty,
      };
    });
    const asset = { size: 2, sha256 };
    const launch: DynamicBrowserLaunch = {
      machine: 'ibm-at-5170-rev3-cga',
      runtime: { url: 'https://runtime.example.test/runtime.html', protocol: 2, adapter: 2 },
      storageIdentity: { deploymentId, vmId: webcrypto.randomUUID() },
      ...(mode !== 'Local' ? { serverPersistence: true } : {}),
      engineVersion: '2.30',
      assets: { bios: asset, font: asset, disk: { size: disk.byteLength, sha256: diskHash } },
      title: 'Fixture',
      qualification: 'validated',
      cpu: 286,
      cpuHz: 1,
      conventionalBytes: 1,
      extendedBytes: 0,
      video: 'CGA',
      floppyBays: [[360], [360]],
      disk: {
        id: 'at-type-2',
        controller: 'AT',
        driveType: 2,
        chs: [2, 1, 1, 512],
        logicalBytes: disk.byteLength,
      },
    };
    const guestDrives: WorkbenchStatus['drives'] = [null, null];
    const running: WorkbenchStatus = {
      state: 'running',
      running: true,
      busy: false,
      aborted: false,
      width: 640,
      height: 400,
      mode: null,
      leds: null,
      drives: guestDrives,
    };
    const exchange = vi.fn<WorkbenchAdapter['exchange']>(async (bay, next) => {
      const outgoing = guestDrives[bay];
      guestDrives[bay] = next ? { id: next.id, changed: false, uncertain: false } : null;
      return {
        ...running,
        ...(outgoing && bay === 1
          ? { floppyExport: { id: outgoing.id, bytes: changed(empty.byteLength, 71) } }
          : {}),
      };
    });
    const capture = vi.fn<WorkbenchAdapter['captureStable']>().mockResolvedValue({
      busy: false,
      image: changed(disk.byteLength, 42),
      floppies: [{ id: mounted.id, bytes: changed(empty.byteLength, 93) }],
    });
    mocks.load.mockClear();
    mocks.load.mockResolvedValue(new ArrayBuffer(2));
    mocks.adapter.mockImplementation(function () {
      return {
        initialize: async () => running,
        start: async () => running,
        status: async () => running,
        releaseAll: async () => {},
        dispose: vi.fn(),
        exchange,
        captureStable: capture,
      };
    });
    const frame = { current: document.createElement('div') };
    const library = { members: [], reference: null, readDisk: vi.fn() };
    const { result } = renderHook(() =>
      useWorkbenchSession(
        { emulatorType: 'pcjs', vmName: 'Fixture' },
        launch,
        frame,
        library,
        repository,
      ),
    );
    act(() => result.current.start());
    await waitFor(() => expect(result.current.state).toBe('Running'));
    expect(mocks.load.mock.calls.map(([, role]) => role)).toEqual(['bios', 'font']);
    const update = async (bay: 0 | 1, medium: CollectionMember | null) => {
      act(() => result.current.exchange(bay, medium));
      await waitFor(() => expect(result.current.drives[bay].mounted).toBe(medium));
      await waitFor(() => expect(result.current.pending).toBe(false));
    };
    const a = personalMember(mounted, sha256);
    const b = personalMember(ejected, sha256);
    await update(0, a);
    await update(1, b);
    await update(1, null);
    await update(1, b);
    expect(new Uint8Array(exchange.mock.lastCall?.[1]?.bytes ?? new ArrayBuffer(0))[600]).toBe(71);
    expect(
      read.mock.calls.filter(
        ([media]) => media.kind === 'personal-floppy' && media.id === ejected.id,
      ),
    ).toHaveLength(1);
    await update(1, null);
    expect(save).not.toHaveBeenCalled();
    act(() => result.current.stop());
    await waitFor(() => expect(result.current.state).toBe('Stopped'));
    expect(result.current.storageRows.filter(({ dirty }) => dirty)).toHaveLength(3);
    expect(save).not.toHaveBeenCalled();
    const selected = new Set(['hard-disk', ejected.id]);
    if (mode === 'Local') {
      act(() => result.current.saveLocal(selected));
    } else {
      if (mode === 'Local failure')
        save.mockRejectedValueOnce(new LocalMediaError('quota', 'Fixture Local quota exceeded'));
      else
        mocks.saveServer.mockRejectedValueOnce(
          new ApiRequestError(507, 'persistent_media_no_space', 'Fixture Server full'),
        );
      act(() => result.current.saveBoth(selected));
    }
    await waitFor(() => expect(result.current.pending).toBe(false));
    expect(
      save.mock.calls.map(([media]) => (media.kind === 'personal-floppy' ? media.id : media.kind)),
    ).toEqual(['hard-disk', ejected.id]);
    if (mode !== 'Local') {
      const partial = result.current.storageRows.find(({ id }) => id === 'hard-disk')!;
      expect(partial.dirty).toBe(true);
      expect(result.current.mediaState(partial)).toBe('Incomplete · saved to one destination');
      const serverCalls = mocks.saveServer.mock.calls.length;
      if (mode === 'Local failure') {
        expect(partial.outcome).toMatch(/Fixture Local quota/);
        expect(partial.hybrid?.serverOutcome).toBe('Saved on Server');
      } else {
        expect(partial.outcome).toBe('Saved locally');
        expect(partial.hybrid?.serverOutcome).toMatch(/Fixture Server full/);
      }
      // Both is safe to reselect; the verified destination is not written again.
      act(() => result.current.saveBoth(new Set(['hard-disk'])));
      await waitFor(() => expect(result.current.pending).toBe(false));
      expect(mocks.saveServer).toHaveBeenCalledTimes(
        serverCalls + (mode === 'Server failure' ? 1 : 0),
      );
      expect(save).toHaveBeenCalledTimes(mode === 'Local failure' ? 3 : 2);
    }
    expect(result.current.storageRows.filter(({ dirty }) => dirty).map(({ id }) => id)).toEqual([
      mounted.id,
    ]);

    capture.mockRejectedValueOnce(new Error('Incomplete stable capture'));
    act(() => result.current.start());
    await waitFor(() => expect(result.current.state).toBe('Running'));
    act(() => result.current.stop());
    await waitFor(() => expect(result.current.state).toBe('Faulted'));
    act(() => result.current.saveLocal(new Set([mounted.id])));
    expect(save).toHaveBeenCalledTimes(mode === 'Local failure' ? 3 : 2);
  },
);
