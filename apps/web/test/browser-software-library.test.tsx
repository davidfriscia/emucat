import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { BrowserSoftwareLibraryPage } from '../src/pages/BrowserSoftwareLibrary';
import { mockApi, resetApiState } from './mock-api';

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
