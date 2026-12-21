import { createHash, webcrypto } from 'node:crypto';
import { act, renderHook, waitFor } from '@testing-library/react';
import {
  generatedConstruction,
  nvramDigestInput,
  PCX86_NVRAM_CODEC,
  PCX86_RAW_NVRAM_CODEC,
  rawNvramDigestInput,
  workbenchNvramReceiptSchema,
  workbenchNvramRevisionSchema,
  pcx86ConstructionSchema,
} from '@emucat/contracts';
import type {
  BrowserLaunch,
  BrowserNvram,
  BrowserNvramRevision,
  BrowserNvramSave,
  BrowserRawNvram,
  BrowserRawNvramTarget,
  BrowserVmIdentity,
  ConstructionBrowserLaunch,
  DynamicBrowserLaunch,
  GeneratedBrowserLaunch,
  PersistentSave,
  WorkbenchNvramRevision,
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
import construction from '../../../packages/contracts/fixtures/pcx86-construction/ibm-at-5170.json';

const mocks = vi.hoisted(() => ({
  load: vi.fn(),
  discoverServer: vi.fn(),
  saveServer: vi.fn(),
  discoverNvram: vi.fn(),
  saveNvram: vi.fn(),
  abi3: vi.fn(),
  adapter: vi.fn(),
  Refusal: class WorkbenchRefusal extends Error {},
}));
vi.mock('../src/api', async (original) => ({
  ...(await original<typeof import('../src/api')>()),
  fetchBrowserAsset: mocks.load,
  fetchDynamicBrowserAsset: mocks.load,
  fetchConstructionBrowserAsset: mocks.load,
  discoverBrowserServerNvram: mocks.discoverNvram,
  saveBrowserServerNvram: mocks.saveNvram,
  discoverBrowserServerMedia: mocks.discoverServer,
  saveBrowserServerMedia: mocks.saveServer,
}));
vi.mock('../src/workbench/pcx86-abi3-adapter', () => ({ PCx86Abi3Adapter: mocks.abi3 }));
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

function nvramFixture(version: 1 | 2) {
  vi.stubGlobal('crypto', webcrypto);
  const target = {
    codec: PCX86_NVRAM_CODEC,
    vmId: webcrypto.randomUUID(),
    definitionDigest:
      version === 1
        ? 'ccef5f4323bb5d3f77800af5fa0df98bf801d1c5ab51d9c89c0bdb7c02e1d398'
        : 'b'.repeat(64),
    biosSha256: '872febf7d7034bfadf72ed1936e06600eca72456b9ded41d15b7a284de20337d',
    ...(version === 2 ? { definitionVersion: 2 as const } : {}),
  } as const;
  const { vmId, codec, definitionDigest, biosSha256 } = target;
  const nvram: BrowserNvram = { codec, definitionDigest, biosSha256, value: 1, sha256: '' };
  nvram.sha256 = createHash('sha256').update(nvramDigestInput(target, nvram)).digest('hex');
  const hash = 'a'.repeat(64);
  const origin = 'https://runtime.example.test';
  const vm = { emulatorType: 'pcjs', vmName: 'Diskless' } as const;
  const storageIdentity = { deploymentId: webcrypto.randomUUID(), vmId };
  const definition = pcx86ConstructionSchema.parse(construction);
  const v1: ConstructionBrowserLaunch = {
    kind: 'pcx86-construction',
    vm,
    storageIdentity,
    serverPersistence: true,
    binding: {
      profileId: 'profile-fixture',
      revision: 1,
      tupleId: 'config-fixture',
      definitionDigest: target.definitionDigest,
    },
    title: 'Diskless',
    qualification: 'validated',
    engineVersion: '2.30',
    runtime: {
      url: `${origin}/${hash}/runtime.html`,
      origin,
      protocol: 3,
      adapter: 3,
      release: 'pcx86-emucat-abi3-fixture',
      sourceRepository: 'davidfriscia/pcjs',
      sourceRevision: 'a'.repeat(40),
      engineBaseline: definition.engine.revision,
      archiveBytes: 1,
      archiveSha256: hash,
      manifestSha256: hash,
      profile: { id: 'pcx86-2.30-construction-abi3', version: 1, sha256: hash },
      nvramCodec: PCX86_NVRAM_CODEC,
    },
    definition: { ...definition, digest: target.definitionDigest },
    firmware: definition.firmware.map(({ id, role, consumer, sourcePath, format }) => ({
      use: id,
      role,
      consumer,
      sourcePath,
      format,
      assetId: 'firmware-fixture',
      sourceRevision: definition.source.revision,
      originalBytes: 1,
      originalSha256: hash,
      decoded: {
        bytes: 1,
        sha256:
          role === 'bios'
            ? target.biosSha256
            : '37527f661580e5a09710051cec67422abfadf31c61b841537a91e7f27be19304',
      },
    })),
    media: { hardDisk: null, floppy: { controller: 'fdc', slots: [] } },
    budgets: {
      ramBytes: 1,
      firmwareBytes: 1,
      floppyBytes: 1,
      hardDiskBytes: 1,
      selectedMediaBytes: 1,
      transferBytes: 1,
      captureBytes: 1,
      screenshotBytes: 1,
    },
  };
  const recipe = { id: 'ibm-at-cga', revision: 1 };
  const v2: GeneratedBrowserLaunch = {
    ...v1,
    binding: { recipe, definitionDigest },
    qualification: 'experimental',
    runtime: { ...v1.runtime, constructionVersions: [1, 2], generatedNvram: true },
    definition: generatedConstruction.parse({
      schema: definition.schema,
      version: 2,
      engine: definition.engine,
      generation: { kind: 'board-recipe', recipe },
      components: definition.components.map((part) => {
        const { sourcePath, ...component } = part;
        if (!sourcePath) throw Error('Fixture lacks a component source');
        return component;
      }),
      firmware: v1.firmware.map(({ use, role, consumer, decoded }) => ({
        id: use,
        consumer,
        role,
        required: true,
        encoding: 'raw',
        decoded,
      })),
      capabilities: definition.capabilities,
      digest: definitionDigest,
    }),
    firmware: v1.firmware.map(
      ({ use, consumer, role, decoded, originalBytes, originalSha256 }) => ({
        use,
        consumer,
        role,
        decoded,
        originalBytes,
        originalSha256,
        encoding: 'raw',
        assetId: `fw-${hash}`,
      }),
    ),
  };
  return { launch: version === 2 ? v2 : v1, v2, target, nvram, vm, storageIdentity };
}

async function exerciseDisklessNvram(version: 1 | 2) {
  const { launch, nvram, vm, storageIdentity } = nvramFixture(version);
  const repo = new LocalMediaRepository(storageIdentity.deploymentId, webcrypto.randomUUID());
  vi.spyOn(repo, 'canWrite', 'get').mockReturnValue(true);
  let local: BrowserNvramRevision | null = null;
  let server: BrowserNvramRevision | null = null;
  vi.spyOn(repo, 'discoverNvram').mockImplementation(async () => local);
  const saveLocal = vi
    .spyOn(repo, 'saveNvram')
    .mockImplementation(async ({ target, record, attempt }) => {
      const saved = workbenchNvramReceiptSchema.parse({
        target,
        revision: webcrypto.randomUUID(),
        record,
        attempt,
      });
      if (saved.target.codec !== PCX86_NVRAM_CODEC || saved.record?.codec === PCX86_RAW_NVRAM_CODEC)
        throw new Error('Expected the legacy format');
      local = { target: saved.target, revision: saved.revision, record: saved.record };
      return saved;
    });
  mocks.discoverNvram.mockImplementation(async () => ({ current: server }));
  mocks.saveNvram
    .mockReset()
    .mockImplementationOnce(async (_vm, write: BrowserNvramSave) => {
      server = { target: write.target, revision: webcrypto.randomUUID(), record: write.record };
      throw new ApiRequestError(0, 'network_error', 'Response lost');
    })
    .mockImplementation(async (_vm, write: BrowserNvramSave) => ({
      ...server,
      attempt: write.attempt,
    }));
  const running: WorkbenchStatus = {
    state: 'running',
    running: true,
    busy: false,
    aborted: false,
    width: 1,
    height: 1,
    mode: null,
    leds: null,
    drives: [],
  };
  const initialize = vi.fn();
  mocks.abi3.mockImplementation(function () {
    return {
      initialize,
      start: async () => running,
      status: async () => running,
      releaseAll: async () => {},
      dispose: vi.fn(),
      captureStable: async () => ({ busy: false, nvram }),
    };
  });
  mocks.load.mockResolvedValue(new ArrayBuffer(1));
  const frame = { current: document.createElement('div') };
  const library = { members: [], reference: null, readDisk: vi.fn() };
  const { result } = renderHook(() => useWorkbenchSession(vm, launch, frame, library, repo));
  act(() => result.current.start());
  await waitFor(() => expect(result.current.state).toBe('Running'));
  expect(initialize.mock.lastCall?.[0]?.nvram).toBeUndefined();
  act(() => result.current.stop());
  await waitFor(() => expect(result.current.state).toBe('Stopped'));
  expect(result.current.storageRows).toHaveLength(0);
  expect(result.current.nvram?.dirty).toBe(true);
  expect(saveLocal).not.toHaveBeenCalled();
  act(() => result.current.start());
  await waitFor(() => expect(result.current.state).toBe('Running'));
  expect(initialize.mock.lastCall?.[0]?.nvram).toEqual(nvram);
  act(() => result.current.stop());
  await waitFor(() => expect(result.current.state).toBe('Stopped'));
  act(() => result.current.nvram?.save('both'));
  await waitFor(() => expect(result.current.nvram?.copy?.failures.server).toBe('Response lost'));
  expect(result.current.nvram?.copy?.sources.local).toMatchObject({
    state: 'verified',
    current: { record: nvram },
  });
  act(() => result.current.nvram?.save('server'));
  await waitFor(() => expect(result.current.nvram?.dirty).toBe(false));
  expect(saveLocal).toHaveBeenCalledTimes(1);
  expect(mocks.saveNvram.mock.calls).toHaveLength(2);
  expect(mocks.saveNvram.mock.calls[0]![1]).toEqual(mocks.saveNvram.mock.calls[1]![1]);

  const confirmed = vi.spyOn(window, 'confirm').mockReturnValue(true);
  try {
    act(() => result.current.nvram?.reset());
    expect(result.current.nvram?.dirty).toBe(true);
    act(() => result.current.nvram?.save('local'));
    await waitFor(() =>
      expect(result.current.nvram?.copy?.sources.local).toMatchObject({
        state: 'verified',
        current: { record: null },
      }),
    );
    const reopened = renderHook(() => useWorkbenchSession(vm, launch, frame, library, repo));
    act(() => reopened.result.current.start());
    await waitFor(() =>
      expect(reopened.result.current.message).toMatch(/Review the verified NVRAM sources/),
    );
    act(() => reopened.result.current.nvram?.choose('initial'));
    await waitFor(() => expect(reopened.result.current.state).toBe('Running'));
    expect(initialize.mock.lastCall?.[0]?.nvram).toBeUndefined();
    expect(saveLocal).toHaveBeenCalledTimes(2);
    expect(mocks.saveNvram.mock.calls).toHaveLength(2);
  } finally {
    confirmed.mockRestore();
  }
}

it.each([1, 2] as const)(
  'retains v%i NVRAM across Stop and Start and retries only the uncertain destination',
  exerciseDisklessNvram,
);

it('adopts only an explicitly chosen legacy seed, retains disks on failed capture, and honors a saved raw Reset', async () => {
  const { v2, target, nvram, vm, storageIdentity } = nvramFixture(2);
  const binding = {
    definitionVersion: 2,
    definitionDigest: target.definitionDigest,
    biosSha256: target.biosSha256,
    deviceModel: '5170',
    codec: PCX86_RAW_NVRAM_CODEC,
  } as const;
  const rawTarget: BrowserRawNvramTarget = { ...binding, vmId: target.vmId };
  const rawRecord: BrowserRawNvram = {
    ...binding,
    byteLength: 47,
    payloadHex: '00'.repeat(46) + 'a5',
    sha256: '0'.repeat(64),
  };
  rawRecord.sha256 = createHash('sha256')
    .update(rawNvramDigestInput(rawTarget, rawRecord))
    .digest('hex');
  const hdc = v2.definition.components.find((part) => part.type === 'hdc');
  const primary = hdc?.slots.find((slot) => slot.index === 0)?.constraint;
  if (!hdc || !primary) throw new Error('Test fixture is missing its authorized HDD');
  const original = new ArrayBuffer(primary.chs.reduce((a, b) => a * b));
  const originalHash = await mediaDigest(original);
  const launch: GeneratedBrowserLaunch = {
    ...v2,
    runtime: {
      ...v2.runtime,
      generatedRawNvram: {
        codec: PCX86_RAW_NVRAM_CODEC,
        bindings: [
          {
            definitionDigest: rawTarget.definitionDigest,
            biosSha256: rawTarget.biosSha256,
            deviceModel: '5170',
          },
        ],
      },
    },
    media: {
      ...v2.media,
      hardDisk: {
        controller: hdc.id,
        model: hdc.model,
        table: hdc.table,
        interface: hdc.interface,
        slots: [
          {
            index: 0,
            selectable: true,
            constraint: primary,
            selected: {
              id: 'disk',
              driveType: primary.type,
              chs: primary.chs,
              readOnly: false,
              sha256: originalHash,
            },
          },
          { index: 1, selectable: false, constraint: null, selected: null },
        ],
      },
    },
  };
  const repo = new LocalMediaRepository(storageIdentity.deploymentId, webcrypto.randomUUID());
  const legacy: BrowserNvramRevision = { target, revision: webcrypto.randomUUID(), record: nvram };
  let localRaw: WorkbenchNvramRevision | null = null;
  vi.spyOn(repo, 'canWrite', 'get').mockReturnValue(true);
  vi.spyOn(repo, 'discover').mockResolvedValue({ state: 'absent', revision: null });
  vi.spyOn(repo, 'discoverNvram').mockImplementation(async (request) =>
    request.codec === PCX86_RAW_NVRAM_CODEC ? localRaw : legacy,
  );
  const save = vi
    .spyOn(repo, 'saveNvram')
    .mockImplementation(async ({ target, record, attempt }) => {
      const saved = workbenchNvramReceiptSchema.parse({
        target,
        revision: webcrypto.randomUUID(),
        record,
        attempt,
      });
      localRaw = workbenchNvramRevisionSchema.parse({
        target: saved.target,
        record: saved.record,
        revision: saved.revision,
      });
      return saved;
    });
  mocks.discoverServer.mockReset().mockResolvedValue({ state: 'absent', revision: null });
  mocks.discoverNvram.mockReset().mockResolvedValue({ current: null });
  mocks.saveNvram.mockReset();
  mocks.load.mockResolvedValue(original);
  const initialize = vi.fn();
  const dirty = original.slice(0);
  new Uint8Array(dirty)[7] = 0xff;
  const capture = vi
    .fn<WorkbenchAdapter['captureStable']>()
    .mockResolvedValueOnce({
      busy: false,
      image: dirty,
      nvramError: 'The guest BIOS checksum is invalid.',
    })
    .mockResolvedValue({ busy: false, image: dirty, nvram: rawRecord });
  const running: WorkbenchStatus = {
    state: 'running',
    running: true,
    busy: false,
    aborted: false,
    width: 1,
    height: 1,
    mode: null,
    leds: null,
    drives: [],
  };
  mocks.abi3.mockImplementation(function () {
    return {
      initialize,
      start: async () => running,
      status: async () => running,
      releaseAll: async () => {},
      dispose: vi.fn(),
      captureStable: capture,
    };
  });
  const frame = { current: document.createElement('div') };
  const library = { members: [], reference: null, readDisk: vi.fn() };
  const { result } = renderHook(() => useWorkbenchSession(vm, launch, frame, library, repo));
  act(() => result.current.start());
  await waitFor(() => expect(result.current.message).toMatch(/Review the verified NVRAM sources/));
  expect(initialize).not.toHaveBeenCalled();
  act(() => result.current.nvram?.choose('legacy-local'));
  await waitFor(() => expect(result.current.state).toBe('Running'));
  expect(initialize.mock.lastCall?.[0]?.nvram).toEqual(nvram);
  act(() => result.current.stop());
  await waitFor(() => expect(result.current.state).toBe('Stopped'));
  expect(result.current.nvram?.copy?.captureError).toContain('checksum');
  expect(result.current.storageRows).toEqual([
    expect.objectContaining({ id: 'hard-disk', dirty: true }),
  ]);
  act(() => result.current.nvram?.save('local'));
  expect(save).not.toHaveBeenCalled();
  act(() => result.current.start());
  await waitFor(() => expect(result.current.state).toBe('Running'));
  expect(initialize.mock.lastCall?.[0]?.disk).toBe(dirty);
  expect(initialize.mock.lastCall?.[0]?.nvram).toEqual(nvram);
  act(() => result.current.stop());
  await waitFor(() => expect(result.current.nvram?.copy?.value).toEqual(rawRecord));
  expect(save).not.toHaveBeenCalled();
  act(() => result.current.nvram?.save('local'));
  await waitFor(() =>
    expect(result.current.nvram?.copy?.sources.local).toMatchObject({
      state: 'verified',
      current: { target: rawTarget, record: rawRecord },
    }),
  );

  const confirmed = vi.spyOn(window, 'confirm').mockReturnValue(true);
  try {
    act(() => result.current.nvram?.reset());
    act(() => result.current.nvram?.save('local'));
    await waitFor(() =>
      expect(result.current.nvram?.copy?.sources.local).toMatchObject({
        state: 'verified',
        current: { target: rawTarget, record: null },
      }),
    );
    const reopened = renderHook(() => useWorkbenchSession(vm, launch, frame, library, repo));
    act(() => reopened.result.current.start());
    await waitFor(() => expect(reopened.result.current.state).toBe('Running'));
    expect(initialize.mock.lastCall?.[0]?.nvram).toBeUndefined();
    expect(await repo.discoverNvram(target)).toEqual(legacy);
    expect(mocks.saveNvram).not.toHaveBeenCalled();

    mocks.discoverNvram.mockImplementation(async (_vm, _id, _signal, raw: boolean) => ({
      current: raw
        ? { target: rawTarget, record: rawRecord, revision: webcrypto.randomUUID() }
        : null,
    }));
    const divergent = renderHook(() => useWorkbenchSession(vm, launch, frame, library, repo));
    act(() => divergent.result.current.start());
    await waitFor(() =>
      expect(divergent.result.current.message).toMatch(/Review the verified NVRAM sources/),
    );
    act(() => divergent.result.current.nvram?.choose('server'));
    await waitFor(() => expect(divergent.result.current.state).toBe('Running'));
    expect(initialize.mock.lastCall?.[0]?.nvram).toEqual(rawRecord);
    expect(save).toHaveBeenCalledTimes(2);
  } finally {
    confirmed.mockRestore();
  }
});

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
  mocks.load.mockClear();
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
