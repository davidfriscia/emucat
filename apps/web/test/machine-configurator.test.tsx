import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import {
  PCX86_CONSTRUCTION_SCHEMA,
  PCX86_ENGINE_REVISION,
  type HardwareIntent,
} from '@emucat/contracts';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as api from '../src/api';
import { MachineConfiguratorPage } from '../src/pages/MachineConfigurator';

vi.mock('../src/api', async (importOriginal) => ({
  ...(await importOriginal<typeof api>()),
  hardwareComponentCatalog: vi.fn(),
  hardwareSystemPresetList: vi.fn(),
  getHardwareUserPreset: vi.fn(),
  listHardwareUserPresets: vi.fn(),
  listHardwareUserPresetRevisions: vi.fn(),
  previewHardwareConfiguration: vi.fn(),
  hardwareFirmwareChoicesForRoute: vi.fn(),
  createGeneratedBrowserVm: vi.fn(),
  saveHardwareUserPreset: vi.fn(),
  reviseHardwareUserPreset: vi.fn(),
}));

type Preview = Awaited<ReturnType<typeof api.previewHardwareConfiguration>>;
type Recipe = Awaited<ReturnType<typeof api.hardwareComponentCatalog>>['recipes'][number];
const digest = 'a'.repeat(64);
const originalSha256 = 'f'.repeat(64);
const token = 'b'.repeat(64);
const alternateToken = 'c'.repeat(64);
const route = {
  use: 'video-bios',
  role: 'video-option',
  route: 'd'.repeat(64),
  bytes: 32768,
  component: {
    type: 'rom',
    id: 'video-rom',
    address: 0xc0000,
    aliases: [],
    length: 32768,
    role: 'video-option',
    firmware: 'video-bios',
  },
} satisfies NonNullable<Preview['firmwareRoutes']>[number];
const selection = { assetId: `fw-${originalSha256}`, originalSha256, format: 'rom' } as const;
const recipe = {
  recipe: { id: 'test-386', revision: 3 },
  family: 'compaq/deskpro386',
  label: 'Test 386 board',
  board: 'deskpro386',
  defaultIntent: { recipe: { id: 'test-386', revision: 3 } },
  options: {
    cpu: [{ model: 80386, hz: 16000000 }],
    display: ['vga', 'ega'],
    keyboard: ['us84', 'iso102'],
    floppy: [360, 1440],
    hardDisk: [{ driveType: 5, chs: [940, 6, 17, 512] }],
    extendedMemory: true,
    conventionalMemory: true,
    soundBlaster: true,
    cdRom: true,
  },
  firmwareRoutes: [route],
} satisfies Recipe;
const system = {
  id: 'test-preset',
  name: 'Test system preset',
  kind: 'historical',
  intent: { ...recipe.defaultIntent, cdRom: true, soundBlaster: true },
  evidence: { revision: 'source-revision', root: 'source', definitionDigest: digest },
} as const;
const sb = {
  type: 'soundblaster',
  id: 'audio',
  model: 'sb2',
  port: 0x220,
  irq: 7,
  dma: 1,
} as const;
const cd = {
  type: 'atapi',
  id: 'optical',
  interface: 'secondary-pio',
  drive: { index: 0, model: 'pcx86-cdrom', empty: 'no-medium' },
} as const;
function preview(intent: HardwareIntent): Preview {
  return {
    issues: [],
    status: 'experimental-untested',
    runtime: {
      archiveSha256: digest,
      profileSha256: digest,
      graphAdmitted: true,
      executionEnabled: true,
    },
    effective: {
      name: 'Effective test board',
      ramKiB: 640,
      displays: [intent.display === 'ega' ? 'ega' : 'vga'],
      components: [
        { type: 'keyboard', id: 'keyboard', model: intent.keyboard ?? 'us84' },
        ...(intent.soundBlaster ? [sb] : []),
        ...(intent.cdRom ? [cd] : []),
      ],
      expansions: [
        ...(intent.soundBlaster ? (['Sound Blaster 2.0'] as const) : []),
        ...(intent.cdRom ? (['ATAPI CD-ROM'] as const) : []),
      ],
    },
    definition: {
      digest,
      schema: PCX86_CONSTRUCTION_SCHEMA,
      version: 2,
      engine: { id: 'pcx86', version: '2.30', revision: PCX86_ENGINE_REVISION },
      generation: { kind: 'board-recipe', recipe: intent.recipe },
      components: [],
      firmware: [],
      capabilities: [],
    },
    creationToken: token,
    firmwareRoutes: [route],
    firmware: [...(intent.firmware ?? [])],
    blankDisk: null,
  };
}
const presetId = 'c6ac1751-23f4-4c64-98dd-21f84bff405e';
function custom(revision: number) {
  const intent: HardwareIntent = {
    ...recipe.defaultIntent,
    firmware: [{ use: route.use, ...selection }],
  };
  return {
    id: presetId,
    name: `Saved test preset ${revision}`,
    revision,
    kind: 'custom' as const,
    constructionDigest: digest,
    intent,
    definition: preview(intent).definition!,
  };
}

function open() {
  render(
    <MemoryRouter initialEntries={['/browser-vms/configure']}>
      <Routes>
        <Route path="/browser-vms/configure" element={<MachineConfiguratorPage />} />
        <Route path="/vms/pcjs/:vmName" element={<p>Created VM detail</p>} />
      </Routes>
    </MemoryRouter>,
  );
}
const choose = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>('button', { name });
const summary = () => within(screen.getByRole('complementary', { name: 'Machine summary' }));

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(api.hardwareComponentCatalog).mockResolvedValue({ recipes: [recipe] });
  vi.mocked(api.hardwareSystemPresetList).mockResolvedValue([system]);
  vi.mocked(api.listHardwareUserPresets).mockResolvedValue({ items: [custom(2)], next: null });
  vi.mocked(api.listHardwareUserPresetRevisions).mockResolvedValue({
    items: [custom(2), custom(1)],
    nextBefore: null,
  });
  vi.mocked(api.hardwareFirmwareChoicesForRoute).mockResolvedValue({
    builtIn: [],
    approved: [selection],
    labels: [
      {
        assetId: selection.assetId,
        name: 'Owner EGA BIOS',
        vendor: 'Fixture Vendor',
        version: '2.10',
      },
    ],
  });
  vi.mocked(api.previewHardwareConfiguration).mockImplementation(async (intent) => preview(intent));
  vi.mocked(api.createGeneratedBrowserVm).mockResolvedValue({
    vm: { emulatorType: 'pcjs', vmName: 'Test VM' },
  });
});

describe('machine configurator', () => {
  it('shows effective expansion devices without category visits and requires server authorization to create', async () => {
    vi.mocked(api.previewHardwareConfiguration).mockImplementationOnce(async (intent) => ({
      ...preview(intent),
      creationToken: null,
      nvramCapability: 'unqualified',
      runtime: {
        archiveSha256: digest,
        profileSha256: digest,
        graphAdmitted: true,
        executionEnabled: false,
      },
    }));
    open();
    await screen.findByRole('option', { name: /Test system preset/ });
    expect(screen.getByRole('link', { name: 'Open legacy Creator' }).getAttribute('href')).toBe(
      '/browser-vms/new',
    );
    choose('System preset', system.id);
    choose('VM name', 'Test VM');
    expect(await summary().findByText('ATAPI CD-ROM · empty')).toBeTruthy();
    expect(summary().getByText(/Sound Blaster 2\.0 · 220h/)).toBeTruthy();
    expect(summary().getByText('Graph admitted')).toBeTruthy();
    expect(summary().getByText('NVRAM persistence')).toBeTruthy();
    expect(summary().getByText('Applicable, not yet qualified')).toBeTruthy();
    expect(button('Create generated VM').disabled).toBe(true);
    expect(button('Save as custom preset').disabled).toBe(false);
    fireEvent.click(button('Save as custom preset'));
    choose('Preset name', 'Private copy');
    vi.mocked(api.saveHardwareUserPreset).mockResolvedValue({ ...custom(1), name: 'Private copy' });
    fireEvent.click(button('Save preset'));
    expect(await screen.findByText(/Saved Private copy/)).toBeTruthy();
    expect(api.saveHardwareUserPreset).toHaveBeenCalledWith({
      name: 'Private copy',
      intent: system.intent,
    });
    expect(api.createGeneratedBrowserVm).not.toHaveBeenCalled();
  });

  it('uses the newest preview token and ignores an older response even when transport ignores abort', async () => {
    let finishOlder: (value: Preview) => void = () => {
      throw new Error('Older preview did not start');
    };
    vi.mocked(api.previewHardwareConfiguration)
      .mockImplementationOnce(async (intent) => preview(intent))
      .mockImplementationOnce(
        () =>
          new Promise<Preview>((resolve) => {
            finishOlder = resolve;
          }),
      )
      .mockImplementationOnce(async (intent) => ({
        ...preview(intent),
        creationToken: alternateToken,
      }));
    open();
    await screen.findByRole('option', { name: /Test system preset/ });
    choose('System preset', system.id);
    choose('VM name', 'Test VM');
    await waitFor(() => expect(button('Create generated VM').disabled).toBe(false));
    fireEvent.click(button('Customize this preset'));
    fireEvent.click(
      within(screen.getByRole('navigation', { name: 'Hardware categories' })).getByRole('button', {
        name: 'Input',
      }),
    );
    choose('Physical keyboard', 'iso102');
    expect(button('Create generated VM').disabled).toBe(true);
    expect(await screen.findByText(/Showing the previous preview/)).toBeTruthy();
    await waitFor(() => expect(api.previewHardwareConfiguration).toHaveBeenCalledTimes(2));
    choose('Physical keyboard', 'us84');
    await waitFor(() => expect(button('Create generated VM').disabled).toBe(false));
    await act(async () => {
      finishOlder({
        ...preview({ ...system.intent, keyboard: 'iso102' }),
        issues: [{ code: 'obsolete', message: 'Obsolete result', components: ['keyboard'] }],
      });
    });
    expect(screen.queryByText(/Obsolete result/)).toBeNull();
    fireEvent.click(button('Create generated VM'));
    expect(await screen.findByText('Created VM detail')).toBeTruthy();
    expect(api.createGeneratedBrowserVm).toHaveBeenCalledWith({
      vmName: 'Test VM',
      displayName: null,
      description: null,
      intent: { ...system.intent, keyboard: 'us84' },
      blankDisk: false,
      expectedPreviewToken: alternateToken,
    });
  });

  it('starts from an explicitly selected catalog board and only offers blank media with server eligibility', async () => {
    const another: Recipe = {
      ...recipe,
      recipe: { id: 'alternate-board', revision: 1 },
      label: 'Alternate catalog recipe',
      defaultIntent: { recipe: { id: 'alternate-board', revision: 1 } },
      family: 'ibm/5150',
      options: { ...recipe.options, keyboard: ['us83'] },
    };
    vi.mocked(api.hardwareComponentCatalog).mockResolvedValue({ recipes: [recipe, another] });
    vi.mocked(api.previewHardwareConfiguration).mockImplementation(async (intent) => {
      const current = preview(intent);
      return {
        ...current,
        effective: {
          ...current.effective,
          components: [
            ...current.effective.components,
            {
              type: 'hdc',
              id: 'disk',
              model: 'AT',
              interface: 'at-pio',
              table: 'AT',
              slots: [
                {
                  index: 0,
                  empty: 'no-medium',
                  selection: 'vm-specific',
                  constraint: { type: 5, chs: [940, 6, 17, 512] },
                },
              ],
            },
          ],
        },
        blankDisk: { driveType: 5, chs: [940, 6, 17, 512], bytes: 49090560 },
      };
    });
    open();
    fireEvent.click(await screen.findByRole('button', { name: /Create from scratch/ }));
    choose('Machine family', another.family);
    expect(api.previewHardwareConfiguration).not.toHaveBeenCalled();
    choose('Motherboard / recipe', 'alternate-board/1');
    await waitFor(() =>
      expect(api.previewHardwareConfiguration).toHaveBeenCalledWith(
        another.defaultIntent,
        expect.any(AbortSignal),
      ),
    );
    fireEvent.click(
      within(screen.getByRole('navigation', { name: 'Hardware categories' })).getByRole('button', {
        name: 'Input',
      }),
    );
    expect(
      within(screen.getByLabelText('Physical keyboard'))
        .getAllByRole('option')
        .map(({ textContent }) => textContent),
    ).toEqual(['Recipe default', 'IBM PC/XT · 83-key']);
    fireEvent.click(
      within(screen.getByRole('navigation', { name: 'Hardware categories' })).getByRole('button', {
        name: 'Storage',
      }),
    );
    expect(await screen.findByText('First slot')).toBeTruthy();
    expect(
      await screen.findByRole('option', { name: 'Create compatible blank disk' }),
    ).toBeTruthy();
    choose('New disk contents', 'blank');
    fireEvent.click(
      within(screen.getByRole('navigation', { name: 'Hardware categories' })).getByRole('button', {
        name: 'Review',
      }),
    );
    choose('VM name', 'Test VM');
    fireEvent.click(button('Create generated VM'));
    expect(await screen.findByText('Created VM detail')).toBeTruthy();
    expect(api.createGeneratedBrowserVm).toHaveBeenCalledWith({
      vmName: 'Test VM',
      displayName: null,
      description: null,
      intent: another.defaultIntent,
      blankDisk: true,
      expectedPreviewToken: token,
    });
  });

  it('shows named conflict claimants and requires the exact new firmware route after a display change', async () => {
    vi.mocked(api.previewHardwareConfiguration).mockImplementation(async (intent) => {
      const current = preview(intent);
      if (intent.parallel?.includes(2) && intent.soundBlaster)
        return {
          ...current,
          definition: null,
          issues: [
            {
              code: 'audio_resources',
              message: 'Both devices use IRQ 7.',
              components: ['audio', 'parallel2'],
            },
          ],
          effective: {
            ...current.effective,
            components: [
              ...current.effective.components,
              { type: 'parallel', id: 'parallel2', adapter: 2 },
            ],
          },
        };
      return {
        ...current,
        firmwareRoutes: [{ ...route, route: intent.display === 'ega' ? digest : route.route }],
      };
    });
    open();
    await screen.findByRole('option', { name: /Test system preset/ });
    fireEvent.click(button(/Customize system preset/));
    choose('System preset', system.id);
    const nav = () => within(screen.getByRole('navigation', { name: 'Hardware categories' }));
    fireEvent.click(nav().getByRole('button', { name: 'Expansion' }));
    choose('Parallel adapters', '2');
    expect(
      await summary().findByText(/Affected: Sound Blaster 2\.0, Parallel adapter 2/),
    ).toBeTruthy();
    expect(button('Save as custom preset').disabled).toBe(true);
    expect(nav().getByRole('button', { name: 'Expansion (has blocking issues)' })).toBeTruthy();
    choose('Parallel adapters', 'none');
    await waitFor(() => expect(button('Save as custom preset').disabled).toBe(false));
    fireEvent.click(nav().getByRole('button', { name: 'Display' }));
    choose('Video adapter', 'ega');
    await screen.findByText(/Select an exact representation for Video BIOS/);
    expect(button('Save as custom preset').disabled).toBe(true);
    const choice = await screen.findByRole('option', {
      name: /Owner EGA BIOS · Fixture Vendor · 2\.10 · rom · Administrator-associated/,
    });
    expect(choice.textContent).not.toContain('SHA-256');
    expect(api.hardwareFirmwareChoicesForRoute).toHaveBeenCalledWith(
      recipe.recipe.id,
      recipe.recipe.revision,
      digest,
      expect.any(AbortSignal),
    );
    choose('Video BIOS', `${selection.assetId}:${originalSha256}:rom`);
    await waitFor(() => expect(button('Save as custom preset').disabled).toBe(false));
    expect(api.previewHardwareConfiguration).toHaveBeenLastCalledWith(
      {
        ...system.intent,
        parallel: [],
        display: 'ega',
        firmware: [{ ...selection, use: route.use }],
      },
      expect.any(AbortSignal),
    );
  });

  it('loads exact immutable preset revisions and rechecks an append after a CAS conflict', async () => {
    vi.mocked(api.getHardwareUserPreset).mockImplementation(async (_id, revision) =>
      custom(revision ?? 3),
    );
    vi.mocked(api.reviseHardwareUserPreset)
      .mockRejectedValueOnce(
        new api.ApiRequestError(
          409,
          'hardware_preset_revision_conflict',
          'Preset was changed; reload its latest revision',
        ),
      )
      .mockResolvedValueOnce(custom(4));
    open();
    fireEvent.click(await screen.findByRole('button', { name: /Use saved preset revision/ }));
    choose('Saved preset', presetId);
    await screen.findByRole('option', { name: /Revision 1 · Saved test preset 1/ });
    choose('Saved revision', '1');
    await waitFor(() => expect(button('Save as custom preset').disabled).toBe(false));
    expect(button('Save a new preset revision').disabled).toBe(true);
    choose('Saved revision', '2');
    await waitFor(() => expect(button('Save a new preset revision').disabled).toBe(false));
    expect(api.getHardwareUserPreset).toHaveBeenCalledWith(presetId, 1, expect.any(AbortSignal));
    fireEvent.click(button('Save a new preset revision'));
    choose('Preset name', 'Changed name');
    fireEvent.click(button('Append revision'));
    await screen.findByRole('alert');
    expect(button('Append revision').disabled).toBe(true);
    fireEvent.click(button('Reload latest revision'));
    fireEvent.click(
      await screen.findByRole('checkbox', { name: 'Append my draft after revision 3' }),
    );
    fireEvent.click(button('Append revision'));
    expect(await screen.findByText(/Saved Saved test preset 4/)).toBeTruthy();
    expect(api.reviseHardwareUserPreset).toHaveBeenNthCalledWith(1, presetId, {
      name: 'Changed name',
      intent: custom(2).intent,
      expectedRevision: 2,
    });
    expect(api.reviseHardwareUserPreset).toHaveBeenNthCalledWith(2, presetId, {
      name: 'Changed name',
      intent: custom(2).intent,
      expectedRevision: 3,
    });
    expect(api.createGeneratedBrowserVm).not.toHaveBeenCalled();
  });
});
