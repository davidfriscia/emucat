import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { MediaBrowser, type MediaTarget } from '../src/workbench/MediaBrowser';
import { mediaBrowserIcon } from '../src/workbench/WorkbenchIcon';
import {
  adjacentDisk,
  type CollectionMember,
  type LibraryDisk,
} from '../src/workbench/library-media';

function member(ordinal: number, capacity: 360 | null = 360): CollectionMember {
  const id = `disk-${ordinal}`;
  return {
    id,
    disk: {
      id,
      label: `Disk ${ordinal}`,
      filename: `${id}.img`,
      format: capacity ? 'raw' : 'iso',
      size: capacity ? 368_640 : 2 * 1024 ** 2,
      sha256: 'a'.repeat(64),
      geometry: capacity ? '40 × 2 × 9 × 512' : null,
      capacity,
      availability: capacity ? 'Available' : 'The repository file is missing or unavailable',
    },
    collection: {
      titleId: 'title',
      title: 'Example Software',
      releaseId: 'release',
      release: '1.0',
      distributionId: 'distribution',
      distribution: 'Standard',
      setId: 'set',
      set: 'Installation',
      ordinal,
    },
  };
}
const props = {
  initial: 'disk-1',
  drive: 0 as const,
  onDrive: vi.fn(),
  insert: vi.fn(),
  insertionBlock: () => null,
  message: '',
};
const row = (name: string) => screen.getByRole('row', { name });

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
});

const standard: [number, LibraryDisk['chs'], string][] = [
  [160, [40, 1, 8, 512], 'floppy-525'],
  [180, [40, 1, 9, 512], 'floppy-525'],
  [320, [40, 2, 8, 512], 'floppy-525'],
  [360, [40, 2, 9, 512], 'floppy-525'],
  [1200, [80, 2, 15, 512], 'floppy-525'],
  [720, [80, 2, 9, 512], 'floppy-35'],
  [1440, [80, 2, 18, 512], 'floppy-35'],
  [1680, [80, 2, 21, 512], 'floppy-35'],
  [2880, [80, 2, 36, 512], 'floppy-35'],
];

it.each(standard)(
  'uses the owner-approved artwork for %i KiB independently of mount support',
  (size, chs, icon) => {
    expect(
      mediaBrowserIcon({
        ...member(1).disk,
        format: 'raw',
        size: size * 1024,
        chs,
        capacity: null,
      }),
    ).toBe(icon);
  },
);

it('uses generic floppy artwork for ambiguous, nonstandard and encoded floppy images', () => {
  const disk = member(1).disk;
  expect(mediaBrowserIcon({ ...disk, geometry: null })).toBe('floppy');
  expect(mediaBrowserIcon({ ...disk, chs: [80, 1, 9, 512] })).toBe('floppy');
  expect(mediaBrowserIcon({ ...disk, size: 400 * 1024, chs: [40, 2, 10, 512] })).toBe('floppy');
  expect(mediaBrowserIcon({ ...disk, size: disk.size - 1, chs: [40, 2, 9, 512] })).toBe('floppy');
  expect(mediaBrowserIcon({ ...disk, format: 'imd', chs: [40, 2, 9, 512] })).toBe('floppy');
  expect(mediaBrowserIcon({ ...disk, format: 'iso' })).toBe('optical');
  expect(mediaBrowserIcon({ ...disk, format: 'other', geometry: null })).toBe('file');
});

it('keeps media out of the tree and exposes implicit directory context in the breadcrumb', () => {
  const first = member(1);
  const second = member(2);
  render(<MediaBrowser {...props} members={[second, first]} />);
  const tree = screen.getByRole('navigation', { name: 'Software collections' });
  expect(within(tree).getByRole('button', { name: 'Example Software' })).toBeTruthy();
  expect(within(tree).queryByText('Disk 1')).toBeNull();
  expect(screen.getByRole('navigation', { name: 'Media location' }).textContent).toBe(
    'CollectionsExample Software1.0StandardInstallation',
  );
  expect(
    within(screen.getByRole('grid', { name: 'Media items' }))
      .getAllByRole('row')
      .slice(1)
      .map((entry) => entry.getAttribute('aria-label')),
  ).toEqual(['Disk 1', 'Disk 2']);
  const splitter = screen.getByRole('separator', { name: 'Resize collections pane' });
  fireEvent.keyDown(splitter, { key: 'ArrowRight' });
  expect(splitter.getAttribute('aria-valuenow')).toBe('35');
});

it('selects a set across multiple releases, distributions and media sets and reads all its items', async () => {
  const first = member(1);
  const second = member(2);
  const third = member(3);
  const fourth = member(4);
  const extra = member(5);
  const startup = {
    ...second,
    collection: { ...second.collection!, setId: 'extra-set', set: 'Startup' },
  };
  const entries = [
    first,
    startup,
    {
      ...third,
      collection: {
        ...third.collection!,
        distributionId: 'oem',
        distribution: 'OEM',
        setId: 'oem-set',
      },
    },
    {
      ...fourth,
      collection: {
        ...fourth.collection!,
        releaseId: 'release-two',
        release: '2.0',
        setId: 'release-two-set',
      },
    },
  ];
  const readSet = vi.fn(async (id: string) =>
    id === 'extra-set'
      ? [startup, { ...extra, collection: { ...startup.collection, ordinal: 2 } }]
      : [],
  );
  render(<MediaBrowser {...props} members={entries} readSet={readSet} />);
  const tree = screen.getByRole('navigation', { name: 'Software collections' });
  expect(within(tree).getByText('2.0')).toBeTruthy();
  expect(within(tree).getByText('OEM')).toBeTruthy();
  fireEvent.click(within(tree).getByRole('button', { name: 'Startup' }));
  expect(await screen.findByRole('row', { name: 'Disk 5' })).toBeTruthy();
  expect(readSet).toHaveBeenLastCalledWith('extra-set', expect.any(AbortSignal));
  expect(screen.queryByRole('row', { name: 'Disk 1' })).toBeNull();
  expect(screen.getByRole('navigation', { name: 'Media location' }).textContent).toContain(
    'StandardStartup',
  );
  fireEvent.change(screen.getByLabelText('View'), { target: { value: 'images' } });
  fireEvent.click(row('Disk 1'));
  expect(
    within(tree).getByRole('button', { name: 'Installation' }).getAttribute('aria-current'),
  ).toBe('true');
});

it('navigates and selects full rows by keyboard without inserting; keeps the same selection across views', () => {
  const first = member(1);
  const second = member(2, null);
  render(<MediaBrowser {...props} members={[first, second]} />);
  row('Disk 1').focus();
  fireEvent.keyDown(row('Disk 1'), { key: 'ArrowDown' });
  expect(document.activeElement).toBe(row('Disk 2'));
  expect(row('Disk 2').getAttribute('aria-selected')).toBe('true');
  expect(screen.getByRole('heading', { name: 'Disk 2' })).toBeTruthy();
  fireEvent.doubleClick(row('Disk 2'));
  expect(props.insert).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText('View'), { target: { value: 'images' } });
  expect(row('Disk 2').getAttribute('aria-selected')).toBe('true');
  fireEvent.click(screen.getByRole('button', { name: 'Open Collection' }));
  expect(screen.getByLabelText<HTMLSelectElement>('View').value).toBe('collections');
  fireEvent.keyDown(row('Disk 2'), { key: 'Home' });
  fireEvent.doubleClick(row('Disk 1'));
  expect(props.insert).toHaveBeenCalledExactlyOnceWith(first);
});

it('uses exact compatibility per bay, keeps clone semantics, and explains disabled actions', () => {
  const first = member(1);
  const unavailable = member(2, null);
  const clone = vi.fn();
  const compatible = vi.fn(
    (bay: MediaTarget, entry: CollectionMember) => bay === 2 && entry.id === first.id,
  );
  const view = render(
    <MediaBrowser
      {...props}
      drives={[0, 2]}
      members={[first, unavailable]}
      compatible={compatible}
      supportedCapacities={(bay) => (bay === 0 ? [360, 720, 1200] : [360, 720, 1200, 1440])}
      clone={clone}
    />,
  );
  expect(screen.queryByRole('columnheader', { name: 'Drive B' })).toBeNull();
  expect(
    within(row('Disk 1')).getByRole('img', { name: 'Incompatible with Drive A' }),
  ).toBeTruthy();
  expect(within(row('Disk 1')).getByRole('img', { name: 'Compatible with Drive C' })).toBeTruthy();
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Insert' }).disabled).toBe(true);
  expect(screen.getByText('Drive A media')).toBeTruthy();
  expect(screen.getByText('360, 720, 1200 KiB')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Create Writable Copy' }));
  expect(clone).toHaveBeenCalledExactlyOnceWith(first);
  fireEvent.change(screen.getByLabelText('Target drive'), { target: { value: '2' } });
  expect(props.onDrive).toHaveBeenCalledExactlyOnceWith(2);
  view.rerender(
    <MediaBrowser
      {...props}
      drive={2}
      drives={[0, 2]}
      members={[first, unavailable]}
      compatible={compatible}
      clone={clone}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Insert' }));
  expect(props.insert).toHaveBeenCalledExactlyOnceWith(first);
  fireEvent.click(row('Disk 2'));
  expect(screen.getByRole('status').textContent).toContain('repository file is missing');
  expect(
    screen.getByRole<HTMLButtonElement>('button', { name: 'Create Writable Copy' }).disabled,
  ).toBe(true);
  expect(screen.getAllByText('2 MiB')).toHaveLength(2);
});

it('filters by target drive, searches by filename, and renders an empty inspector', () => {
  const first = member(1);
  render(<MediaBrowser {...props} members={[first, member(2, null)]} />);
  fireEvent.click(screen.getByLabelText('Compatible only'));
  expect(screen.queryByRole('row', { name: 'Disk 2' })).toBeNull();
  fireEvent.change(screen.getByRole('textbox', { name: 'Search' }), {
    target: { value: 'disk-2.img' },
  });
  expect(screen.getByText('No compatible media in this view.')).toBeTruthy();
  expect(screen.getByText('No media item selected.')).toBeTruthy();
  fireEvent.click(screen.getByLabelText('Compatible only'));
  expect(row('Disk 2')).toBeTruthy();
  const disclosure = screen.getByText('Media Properties').closest('details')!;
  expect(disclosure.open).toBe(true);
  fireEvent.click(screen.getByText('Media Properties'));
  expect(disclosure.open).toBe(false);
  fireEvent.click(screen.getByText('Media Properties'));
  expect(disclosure.open).toBe(true);
});

it('navigates only consecutive mountable ordinals in the last set', () => {
  const first = member(1);
  const second = member(2);
  const third = member(3, null);
  const fourth = member(4);
  const entries = [first, second, third, fourth];
  expect(adjacentDisk(entries, first, 1)).toBe(second);
  expect(adjacentDisk(entries, first, -1)).toBeNull();
  expect(adjacentDisk(entries, second, 1)).toBeNull();
  expect(adjacentDisk(entries, fourth, 1)).toBeNull();
});
