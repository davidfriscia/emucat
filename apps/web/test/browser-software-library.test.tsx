import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { BrowserSoftwareLibraryPage } from '../src/pages/BrowserSoftwareLibrary';
import { mockApi, resetApiState } from './mock-api';

const settings = { enabled: true, localTime: '04:00', timeZone: 'Europe/Rome' };
const baseOverview = {
  root: '/data/software-library',
  available: true,
  nextScanAt: null,
  settings,
  totals: {
    collections: 0,
    releases: 0,
    distributions: 0,
    sets: 0,
    items: 0,
    available: 0,
    orphaned: 0,
    modified: 0,
    unrecognized: 0,
  },
  scans: [],
};

afterEach(() => {
  vi.unstubAllGlobals();
  resetApiState();
});

it('navigates the hierarchy and saves reordered set items with stable identities and revision', async () => {
  const title = { kind: 'title', id: 'title-id', name: 'Synthetic software', parentId: null };
  const release = { kind: 'release', id: 'release-id', name: 'Version one', parentId: title.id };
  const distribution = {
    kind: 'distribution',
    id: 'distribution-id',
    name: 'English',
    parentId: release.id,
  };
  const items = [
    { id: 'item-a', imageId: 'image-a', ordinal: 1, label: null },
    { id: 'item-b', imageId: 'image-b', ordinal: 2, label: 'Disk two' },
  ];
  const set = {
    kind: 'set',
    id: 'set-id',
    name: 'Install disks',
    parentId: distribution.id,
    items,
  };
  const records = [title, release, distribution, set].map((record) => ({
    ...record,
    status: 'published',
    metadata: {},
    revision: 3,
  }));
  const api = mockApi({
    'GET /browser/software/overview': baseOverview,
    'GET /browser/software': ({ query }: { query: URLSearchParams }) => ({
      items: records.filter(
        (record) => record.kind === query.get('kind') && record.parentId === query.get('parentId'),
      ),
      nextOffset: null,
    }),
    'PUT /browser/software/sets/set-id/items': { ...records[3], revision: 4 },
  });
  render(<BrowserSoftwareLibraryPage />);

  fireEvent.click(await screen.findByRole('button', { name: 'Releases' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Distributions' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Media sets' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Set images' }));
  fireEvent.click(screen.getByRole('button', { name: 'Move item 2 up' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save set order' }));

  await waitFor(() => {
    const [write] = api.callsTo('PUT', '/browser/software/sets/set-id/items');
    expect(write?.body).toEqual({
      revision: 3,
      items: [
        { id: 'item-b', imageId: 'image-b', label: 'Disk two' },
        { id: 'item-a', imageId: 'image-a', label: null },
      ],
    });
    expect(screen.queryByRole('button', { name: 'Save set order' })).toBeNull();
  });
});

it('starts a scan, recovers progress after remount, and saves the schedule', async () => {
  const report = {
    id: 'ba11a12a-3b45-4c67-8d90-f0123456789a',
    trigger: 'manual',
    status: 'running',
    startedAt: '2026-12-13T03:00:00.000Z',
    endedAt: null,
    durationMs: null,
    messages: [],
    counts: {
      discovered: 2,
      processed: 1,
      collections: 1,
      releases: 1,
      distributions: 1,
      sets: 1,
      newItems: 1,
      unchanged: 0,
      modified: 0,
      orphaned: 0,
      restored: 0,
      relocated: 0,
      unrecognized: 0,
      deferred: 0,
      errors: 0,
      warnings: 0,
    },
  };
  let started = false;
  const api = mockApi({
    'GET /browser/software': { items: [], nextOffset: null },
    'GET /browser/software/overview': () => ({ ...baseOverview, scans: started ? [report] : [] }),
    'POST /browser/software/scans': () => {
      started = true;
      return report;
    },
    'PUT /browser/software/settings': { ...settings, enabled: false, localTime: '05:30' },
  });
  const first = render(<BrowserSoftwareLibraryPage />);
  fireEvent.click(await screen.findByRole('button', { name: 'Scan Library' }));
  expect(await screen.findByText(/^Scan running/)).toBeTruthy();
  expect(api.callsTo('POST', '/browser/software/scans')[0]?.body).toEqual({ verify: false });
  first.unmount();
  render(<BrowserSoftwareLibraryPage />);
  expect(await screen.findByText(/^Scan running/)).toBeTruthy();
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Scan Library' }).disabled).toBe(
    true,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Scan reports' }));
  expect(screen.getByText('Discovered')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
  fireEvent.click(screen.getByRole('checkbox', { name: 'Automatic scan' }));
  fireEvent.change(screen.getByLabelText('Scheduled time'), { target: { value: '05:30' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
  await waitFor(() => {
    expect(api.callsTo('PUT', '/browser/software/settings')[0]?.body).toEqual({
      enabled: false,
      localTime: '05:30',
      timeZone: 'Europe/Rome',
    });
  });
});

it('registers a collection with implicit levels without showing a draft or geometry form', async () => {
  const api = mockApi({
    'GET /browser/software': { items: [], nextOffset: null },
    'GET /browser/software/overview': baseOverview,
    'POST /browser/software/collections': {
      kind: 'set',
      id: 'set-id',
      parentId: 'distribution-id',
      revision: 1,
      name: 'Installation Disks',
      status: 'published',
      metadata: {},
      items: [],
    },
  });
  render(<BrowserSoftwareLibraryPage />);
  fireEvent.click(screen.getByRole('button', { name: 'Register software' }));
  fireEvent.change(screen.getByLabelText('Collection title'), {
    target: { value: 'Norton Commander' },
  });
  fireEvent.change(screen.getByLabelText('Release'), { target: { value: '5.0' } });
  fireEvent.click(screen.getByRole('button', { name: 'Create collection' }));
  await waitFor(() => {
    expect(api.callsTo('POST', '/browser/software/collections')[0]?.body).toMatchObject({
      title: { name: 'Norton Commander', status: 'published' },
      release: { name: '5.0' },
      distribution: { name: 'Standard' },
      set: { name: 'Installation Disks' },
    });
  });
});
