import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { BrowserSoftwareLibraryPage } from '../src/pages/BrowserSoftwareLibrary';
import { apiError, mockApi, Reply, resetApiState } from './mock-api';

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

it('filters by availability and separates irreversible file deletion from catalog cleanup', async () => {
  const image = {
    kind: 'image',
    id: 'available-id',
    name: 'Install floppy',
    parentId: null,
    revision: 3,
    status: 'published',
    metadata: {
      originalFilename: 'Disk 1.img',
      format: 'raw',
      mediaKind: 'floppy',
      geometry: null,
    },
    asset: { sha256: 'f'.repeat(64), size: 368_640 },
    location: {
      relativePath: 'Software/1.0/Standard/Setup/Disk 1.img',
      availability: 'available',
      diagnostic: 'ambiguous',
      firstSeen: '2026-12-13T03:00:00.000Z',
      lastSeen: '2026-12-13T03:00:00.000Z',
      modifiedMs: 0,
    },
  };
  const orphan = {
    ...image,
    id: 'orphaned-id',
    name: 'Missing disk',
    location: { ...image.location, availability: 'orphaned' },
  };
  const api = mockApi({
    'GET /browser/software/overview': baseOverview,
    'GET /browser/software': ({ query }: { query: URLSearchParams }) => ({
      items:
        query.get('kind') === 'image'
          ? [image, orphan].filter(
              ({ location }) =>
                !query.get('availability') || location.availability === query.get('availability'),
            )
          : [],
      nextOffset: null,
    }),
    'DELETE /browser/software/records/image/available-id': apiError(
      409,
      'software_media_changed',
      'Scan before deleting',
    ),
    'DELETE /browser/software/records/image/orphaned-id': new Reply(204, null),
  });
  render(<BrowserSoftwareLibraryPage />);
  fireEvent.click(screen.getByRole('button', { name: 'All media' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Delete Install floppy' }));
  expect(screen.getByText(/permanently remove its original file/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Delete original file' }));
  expect(await screen.findByText('Scan before deleting')).toBeTruthy();
  expect(
    api.callsTo('DELETE', '/browser/software/records/image/available-id')[0]?.query.get('physical'),
  ).toBe('true');
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  fireEvent.change(screen.getByLabelText('Availability'), { target: { value: 'orphaned' } });
  fireEvent.click(await screen.findByRole('button', { name: 'Delete Missing disk' }));
  expect(screen.getByText(/No file will be deleted/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Remove catalog entry' }));
  await waitFor(() => {
    const [write] = api.callsTo('DELETE', '/browser/software/records/image/orphaned-id');
    expect(write?.query.get('revision')).toBe('3');
    expect(write?.query.has('physical')).toBe(false);
  });
});
