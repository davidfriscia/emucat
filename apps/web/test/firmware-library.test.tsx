import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { type FirmwareRecord } from '@emucat/contracts';
import { FirmwareLibraryPage } from '../src/pages/FirmwareLibrary';
import { apiError, mockApi, resetApiState, type RecordedCall } from './mock-api';

const library = '/admin/firmware-library';
const hardware = '/admin/hardware-configuration';
const hash = (character: string) => character.repeat(64);
const normalized = { sha256: hash('b'), bytes: 3 };
const original = { sha256: hash('a'), bytes: 3 };
const metadata: FirmwareRecord['metadata'] = {
  name: 'Sample video ROM',
  kind: 'video-bios',
  vendor: 'Test vendor',
  family: 'Test family',
  version: null,
  notes: null,
};
const available = {
  id: `fw-${hash('c')}`,
  state: 'available',
  normalized,
  metadata,
  revision: 1,
} satisfies FirmwareRecord;
const missing = {
  id: `fw-${hash('d')}`,
  state: 'missing',
  normalized: null,
  metadata: { ...metadata, name: 'Unresolved BIOS' },
  revision: 3,
} satisfies FirmwareRecord;
const source = {
  kind: 'repository',
  label: 'firmware/test.rom',
  repository: 'test/repository',
  revision: null,
  runtimeEvidence: 'statically-admitted',
};
const detail = {
  ...available,
  representations: [
    { format: 'rom', original, sources: [source] },
    {
      format: 'pcjs-json',
      original: { sha256: hash('e'), bytes: 18 },
      sources: [{ ...source, label: 'firmware/test.json', runtimeEvidence: 'equivalent-only' }],
    },
  ],
  unresolvedSources: [],
  legacyAssetIds: ['legacy-sample'],
};
const missingDetail = {
  ...missing,
  representations: [],
  unresolvedSources: [
    { ...source, label: 'firmware/unresolved.rom', runtimeEvidence: 'not-supported' },
  ],
  legacyAssetIds: [],
};
const recordPath = `${library}/${available.id}`;
const missingPath = `${library}/${missing.id}`;
const empty = { items: [], next: null };
const single = { items: [available], next: null };
const inspectResult = { assetId: available.id, original, normalized, duplicate: 'equivalent' };

const click = async (name: string) => fireEvent.click(await screen.findByRole('button', { name }));
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });

afterEach(() => {
  vi.unstubAllGlobals();
  resetApiState();
});

it('uses authoritative cursor navigation and scopes source evidence to each loaded page', async () => {
  const api = mockApi({
    [`GET ${library}`]: ({ query }: RecordedCall) =>
      query.get('after')
        ? { items: [missing], next: null }
        : { items: [available], next: available.id },
    [`GET ${recordPath}`]: detail,
    [`GET ${missingPath}`]: missingDetail,
  });
  render(<FirmwareLibraryPage />);
  const inspector = screen.getByRole('complementary', { name: 'Firmware inspector' });
  expect(await within(inspector).findByRole('heading', { name: metadata.name })).toBeTruthy();
  await click(`Inspect ${metadata.name}`);
  expect(document.activeElement).toBe(inspector);
  const firstTab = within(inspector).getByRole('tab', { name: 'Overview' });
  firstTab.focus();
  fireEvent.keyDown(firstTab, { key: 'ArrowRight' });
  expect(document.activeElement).toBe(
    within(inspector).getByRole('tab', { name: 'Representations' }),
  );
  expect(within(inspector).getByText(/normalize to the same content/)).toBeTruthy();
  expect(within(inspector).getAllByText('Original SHA-256')).toHaveLength(2);
  expect(within(inspector).getByText(/Legacy assets sharing an original digest/)).toBeTruthy();

  fireEvent.change(screen.getByRole('combobox', { name: 'Source evidence' }), {
    target: { value: 'not-supported' },
  });
  expect(await screen.findByText('No confirmed evidence matches on this page.')).toBeTruthy();
  expect(button('Next').disabled).toBe(false);
  await click('Next');
  expect(
    await within(inspector).findByRole('heading', { name: missing.metadata.name }),
  ).toBeTruthy();
  fireEvent.click(within(inspector).getByRole('tab', { name: 'Overview' }));
  expect(within(inspector).getByText('firmware/unresolved.rom')).toBeTruthy();
  expect(within(inspector).getByText(/not a zero-byte firmware image/)).toBeTruthy();
  expect(api.callsTo('GET', library).at(-1)?.query.toString()).toBe(`after=${available.id}`);
  await click('Previous');
  await screen.findByText('No confirmed evidence matches on this page.');
  expect(api.callsTo('GET', library).at(-1)?.query.has('after')).toBe(false);

  await click('Next');
  await within(inspector).findByRole('heading', { name: missing.metadata.name });
  fireEvent.change(screen.getByLabelText('Search'), { target: { value: '  sample  ' } });
  fireEvent.change(screen.getByLabelText('Vendor'), { target: { value: 'Test vendor' } });
  fireEvent.change(screen.getByLabelText('Family'), { target: { value: 'Test family' } });
  await click('Apply search filters');
  await screen.findByText('No confirmed evidence matches on this page.');
  expect(Object.fromEntries(api.callsTo('GET', library).at(-1)!.query)).toEqual({
    search: 'sample',
    vendor: 'Test vendor',
    family: 'Test family',
  });
  expect(button('Previous').disabled).toBe(true);
  await click('Video BIOS');
  fireEvent.change(screen.getByRole('combobox', { name: 'Availability' }), {
    target: { value: 'available' },
  });
  await waitFor(() => {
    expect(Object.fromEntries(api.callsTo('GET', library).at(-1)!.query)).toEqual({
      search: 'sample',
      vendor: 'Test vendor',
      family: 'Test family',
      kind: 'video-bios',
      state: 'available',
    });
  });
});

it('distinguishes a failed list request from no matching firmware and offers retry', async () => {
  let first = true;
  mockApi({
    [`GET ${library}`]: () => {
      if (!first) return empty;
      first = false;
      throw new TypeError('network down');
    },
  });
  render(<FirmwareLibraryPage />);
  expect((await screen.findByRole('alert')).textContent).toMatch(/could not be reached/i);
  expect(screen.queryByText('No firmware records match the filters.')).toBeNull();
  await click('Retry firmware list');
  expect(await screen.findByText('No firmware records match the filters.')).toBeTruthy();
});

it('invalidates upload review when the file or server inspection changes and commits the exact reviewed bytes', async () => {
  let rejectCommit = true;
  const api = mockApi({
    [`GET ${library}`]: empty,
    [`GET ${recordPath}`]: detail,
    [`POST ${library}/inspect`]: inspectResult,
    [`POST ${library}/import`]: () =>
      rejectCommit
        ? apiError(
            409,
            'firmware_inspection_changed',
            'Uploaded bytes differ from the inspected image',
          )
        : detail,
  });
  render(<FirmwareLibraryPage />);
  const opener = button('Import firmware');
  opener.focus();
  fireEvent.click(opener);
  const modal = screen.getByRole('dialog', { name: 'Import firmware' });
  expect(document.activeElement).toBe(
    within(modal).getByRole('heading', { name: 'Import firmware' }),
  );
  const selectFile = (name: string, value: string) =>
    fireEvent.change(within(modal).getByLabelText('Firmware file'), {
      target: { files: [new File([value], name)] },
    });
  selectFile('empty.rom', '');
  expect(
    within(modal).getByRole<HTMLButtonElement>('button', { name: 'Inspect file' }).disabled,
  ).toBe(true);
  expect(api.callsTo('POST', `${library}/inspect`)).toHaveLength(0);
  selectFile('first.rom', 'abc');
  await click('Inspect file');
  expect(await within(modal).findByText('Inspection: Equivalent decoded content')).toBeTruthy();
  expect(api.callsTo('POST', `${library}/import`)).toHaveLength(0);
  selectFile('second.rom', 'xyz');
  expect(within(modal).queryByRole('button', { name: 'Commit import' })).toBeNull();
  await click('Inspect file');
  await click('Commit import');
  expect(await within(modal).findByText(/Inspect the file again before importing/)).toBeTruthy();
  expect(within(modal).queryByRole('button', { name: 'Commit import' })).toBeNull();
  rejectCommit = false;
  await click('Inspect file');
  fireEvent.change(await within(modal).findByLabelText('Name'), {
    target: { value: 'Ready to import' },
  });
  await click('Commit import');
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(api.callsTo('POST', `${library}/inspect`).at(-1)?.body).toEqual({
    filename: 'second.rom',
    format: 'rom',
    data: 'eHl6',
  });
  expect(api.callsTo('POST', `${library}/import`).at(-1)?.body).toEqual({
    filename: 'second.rom',
    format: 'rom',
    data: 'eHl6',
    expectedOriginalSha256: original.sha256,
    expectedDecodedSha256: normalized.sha256,
    metadata: {
      name: 'Ready to import',
      kind: 'other',
      vendor: null,
      family: null,
      version: null,
      notes: null,
    },
  });
  expect(document.activeElement).toBe(opener);
  expect(await screen.findByText(/saved record remains open in the inspector/)).toBeTruthy();
  expect(await screen.findByRole('heading', { name: metadata.name })).toBeTruthy();
});

it('requires explicit draft reconciliation after a metadata CAS conflict', async () => {
  let current = detail;
  const api = mockApi({
    [`GET ${library}`]: () => ({
      items: [{ ...available, metadata: current.metadata }],
      next: null,
    }),
    [`GET ${recordPath}`]: () => current,
    [`PATCH ${recordPath}`]: ({ body }: RecordedCall) => {
      const input = body as { revision: number; metadata: FirmwareRecord['metadata'] };
      if (input.revision === 1) {
        current = {
          ...detail,
          revision: 2,
          metadata: { ...metadata, vendor: 'Updated elsewhere' },
        };
        return apiError(
          409,
          'firmware_revision_conflict',
          'Firmware metadata changed; reload before editing',
        );
      }
      current = { ...current, revision: 3, metadata: input.metadata };
      return current;
    },
  });
  render(<FirmwareLibraryPage />);
  await click('Edit metadata');
  const modal = screen.getByRole('dialog', { name: 'Edit metadata' });
  fireEvent.change(within(modal).getByLabelText('Name'), { target: { value: 'My renamed ROM' } });
  await click('Save metadata');
  await click('Reload current metadata');
  expect(await within(modal).findByText('Updated elsewhere')).toBeTruthy();
  expect(within(modal).getByDisplayValue('My renamed ROM')).toBeTruthy();
  expect(
    within(modal)
      .getByRole<HTMLButtonElement>('button', { name: 'Save metadata' })
      .closest('fieldset')?.disabled,
  ).toBe(true);
  await click('Reapply my draft');
  await click('Save metadata');
  expect(await screen.findByText(/Metadata saved for My renamed ROM/)).toBeTruthy();
  expect(api.callsTo('PATCH', recordPath).map(({ body }) => body)).toEqual([
    { revision: 1, metadata: { ...metadata, name: 'My renamed ROM' } },
    { revision: 2, metadata: { ...metadata, name: 'My renamed ROM', vendor: 'Updated elsewhere' } },
  ]);
  expect(await screen.findByRole('heading', { name: 'My renamed ROM' })).toBeTruthy();
});

it('retains the rejected inbox entries and only commits a fresh reviewed valid subset', async () => {
  const rows = [
    { filename: 'new.rom', status: 'valid', inspection: { ...inspectResult, duplicate: 'none' } },
    {
      filename: 'unknown.dat',
      status: 'invalid',
      reason: 'Unsupported file format or not a regular file',
    },
  ];
  let inspections = 0;
  const api = mockApi({
    [`GET ${library}`]: empty,
    [`POST ${library}/scan`]: ({ body }: RecordedCall) => {
      const input = body as { mode: string; expectedScanSha256?: string };
      if (input.mode === 'inspect')
        return { sha256: hash(++inspections === 1 ? '1' : '2'), items: rows };
      if (input.expectedScanSha256 === hash('1'))
        return apiError(409, 'firmware_scan_changed', 'Firmware staging changed; inspect it again');
      return { sha256: hash('2'), items: rows };
    },
  });
  render(<FirmwareLibraryPage />);
  await click('Scan inbox');
  expect(button('Commit valid subset').disabled).toBe(true);
  await click('Inspect inbox');
  expect(await screen.findByText('unknown.dat')).toBeTruthy();
  await click('Commit valid subset');
  expect(await screen.findByText(/This report is stale/)).toBeTruthy();
  expect(button('Commit valid subset').disabled).toBe(true);
  expect(screen.getByText('unknown.dat')).toBeTruthy();
  await click('Inspect inbox again');
  await waitFor(() => expect(button('Commit valid subset').disabled).toBe(false));
  await click('Commit valid subset');
  expect(await screen.findByText(/Valid subset committed/)).toBeTruthy();
  expect(screen.getByText(/Rejected: Unsupported file/)).toBeTruthy();
  expect(api.callsTo('POST', `${library}/scan`).map(({ body }) => body)).toEqual([
    { mode: 'inspect' },
    { mode: 'commit', expectedScanSha256: hash('1') },
    { mode: 'inspect' },
    { mode: 'commit', expectedScanSha256: hash('2') },
  ]);
  const modal = screen.getByRole('dialog');
  fireEvent.keyDown(modal, { key: 'Escape' });
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(document.activeElement).toBe(button('Scan inbox'));
});

it('reads exact live route choices and associates only the explicitly reviewed original', async () => {
  const recipe = { id: 'test-board', revision: 7 };
  const route = hash('3');
  const selected = { assetId: available.id, originalSha256: hash('e'), format: 'pcjs-json' };
  const builtin = { assetId: missing.id, originalSha256: hash('f'), format: 'rom' };
  let approved = false;
  const api = mockApi({
    [`GET ${library}`]: single,
    [`GET ${recordPath}`]: detail,
    [`GET ${hardware}/catalog`]: {
      recipes: [
        {
          recipe,
          label: 'Test board',
          board: 'Sample hardware',
          family: 'Sample family',
          defaultIntent: { recipe },
          options: {
            cpu: [],
            display: [],
            keyboard: [],
            floppy: [],
            hardDisk: [],
            extendedMemory: false,
            conventionalMemory: false,
            soundBlaster: false,
            cdRom: false,
          },
          firmwareRoutes: [
            {
              route,
              bytes: 3,
              role: 'video-option',
              component: {
                id: 'test-video-rom',
                type: 'rom',
                role: 'video-option',
                address: 0xc0000,
                length: 3,
                aliases: [],
                firmware: 'test-rom',
              },
            },
            {
              route: hash('4'),
              bytes: 9,
              role: 'bios',
              component: {
                id: 'test-system-rom',
                type: 'rom',
                role: 'bios',
                address: 0xfe000,
                length: 9,
                aliases: [],
                firmware: 'test-system',
              },
            },
          ],
        },
      ],
    },
    [`GET ${hardware}/firmware-associations`]: () => ({
      builtIn: [builtin],
      approved: approved ? [selected] : [],
    }),
    [`POST ${hardware}/firmware-associations`]: ({ body }: RecordedCall) => {
      approved = true;
      return body;
    },
  });
  render(<FirmwareLibraryPage hardwareConfigurationEnabled />);
  await click('Associate to component');
  fireEvent.change(await screen.findByLabelText('Board recipe'), {
    target: { value: 'test-board:7' },
  });
  expect(screen.queryByRole('option', { name: /System BIOS/ })).toBeNull();
  fireEvent.change(screen.getByLabelText('Firmware route'), { target: { value: route } });
  expect(await screen.findByRole('heading', { name: 'Built-in' })).toBeTruthy();
  expect(
    Object.fromEntries(api.callsTo('GET', `${hardware}/firmware-associations`)[0]!.query),
  ).toEqual({
    recipeId: recipe.id,
    revision: '7',
    route,
  });
  fireEvent.change(screen.getByLabelText('Verified original representation'), {
    target: { value: `${selected.originalSha256}:${selected.format}` },
  });
  expect(button('Save route association').disabled).toBe(true);
  fireEvent.click(screen.getByRole('checkbox', { name: /I confirm this exact original/ }));
  await click('Save route association');
  expect(await screen.findByText(`${metadata.name} (this record)`, { exact: false })).toBeTruthy();
  expect(api.callsTo('POST', `${hardware}/firmware-associations`).map(({ body }) => body)).toEqual([
    { recipe, route, ...selected },
  ]);
  expect(button('Save route association').disabled).toBe(true);
});
