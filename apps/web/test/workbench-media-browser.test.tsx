import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { MediaBrowser } from '../src/workbench/MediaBrowser';
import { adjacentDisk, type CollectionMember } from '../src/workbench/library-media';

function member(ordinal: number, capacity: 360 | null): CollectionMember {
  const id = `disk-${ordinal}`;
  return {
    id,
    disk: {
      id,
      label: `Disk ${ordinal}`,
      filename: `${id}.img`,
      format: capacity ? 'RAW floppy' : 'Optical',
      size: 368640,
      sha256: 'a'.repeat(64),
      geometry: capacity ? '40 × 2 × 9 × 512' : null,
      capacity,
      availability: capacity ? 'Available' : 'Unsupported by the pinned runtime',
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

beforeEach(() => localStorage.clear());

it('selects library images without inserting, preserves selection across views and refuses unsupported media', () => {
  const first = member(1, 360);
  const second = member(2, null);
  const insert = vi.fn();
  render(
    <MediaBrowser
      members={[first, second]}
      initial={first.id}
      drive={0}
      onDrive={vi.fn()}
      insert={insert}
      canInsert={(entry) => entry.disk.capacity !== null}
      message=""
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Disk 2' }));
  expect(screen.getByRole('heading', { name: 'Disk 2' })).toBeTruthy();
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Insert' }).disabled).toBe(true);
  fireEvent.change(screen.getByLabelText('View'), { target: { value: 'images' } });
  expect(screen.getByRole('heading', { name: 'Disk 2' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Open Collection' }));
  expect(screen.getByLabelText<HTMLSelectElement>('View').value).toBe('collections');
  fireEvent.click(screen.getByRole('button', { name: 'Disk 1' }));
  expect(insert).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Insert' }));
  expect(insert).toHaveBeenCalledOnce();
  expect(insert).toHaveBeenCalledWith(first);
});

it('navigates only consecutive mountable ordinals in the last set', () => {
  const first = member(1, 360);
  const second = member(2, 360);
  const third = member(3, null);
  const fourth = member(4, 360);
  const entries = [first, second, third, fourth];
  expect(adjacentDisk(entries, first, 1)).toBe(second);
  expect(adjacentDisk(entries, first, -1)).toBeNull();
  expect(adjacentDisk(entries, second, 1)).toBeNull();
  expect(adjacentDisk(entries, fourth, 1)).toBeNull();
});

it('skips all singleton choices but exposes the actual branching levels', () => {
  const first = member(1, 360);
  const second = member(2, 360);
  const third = member(3, 360);
  const fourth = member(4, 360);
  const all = [
    first,
    { ...second, collection: { ...second.collection!, setId: 'extra-set', set: 'Startup' } },
    { ...third, collection: { ...third.collection!, distributionId: 'oem', distribution: 'OEM' } },
    { ...fourth, collection: { ...fourth.collection!, releaseId: 'release-two', release: '2.0' } },
  ];
  const props = {
    initial: first.id,
    drive: 0 as const,
    onDrive: vi.fn(),
    insert: vi.fn(),
    canInsert: () => true,
    message: '',
  };
  const view = render(<MediaBrowser {...props} members={[first]} />);
  expect(screen.getByRole('button', { name: 'Disk 1' })).toBeTruthy();
  expect([...view.container.querySelectorAll('summary')].map((node) => node.textContent)).toEqual(
    expect.arrayContaining(['Example Software']),
  );
  expect(view.container.querySelector('summary')?.textContent).not.toBe('1.0');
  expect(
    [...view.container.querySelectorAll('summary')].map((node) => node.textContent),
  ).not.toEqual(expect.arrayContaining(['1.0', 'Standard', 'Installation']));
  view.rerender(<MediaBrowser {...props} members={all} />);
  expect([...view.container.querySelectorAll('summary')].map((node) => node.textContent)).toEqual(
    expect.arrayContaining(['1.0', '2.0', 'Standard', 'OEM', 'Installation', 'Startup']),
  );
});
