import type { ArchivedHardwareSection } from '@emucat/contracts';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import { HardwareSummary } from '../src/pages/admin/vm/HardwareSummary';

function section(
  id: string,
  ...groups: [string, ...[string, string][]][]
): ArchivedHardwareSection {
  return {
    id,
    title: id,
    groups: groups.map(([title, ...fields]) => ({
      title,
      fields: fields.map(([label, value]) => ({ label, value })),
    })),
  };
}

it('only condenses equivalent graphics memory in the summary, not the original fields', () => {
  render(
    <HardwareSummary
      declared={false}
      sections={[
        section(
          'display',
          [
            'Graphics adapter 1',
            ['Device', 'Primary card'],
            ['Video memory', '4 MiB'],
            ['Memory size', '4 MB'],
          ],
          [
            'Graphics adapter 2',
            ['Device', 'Secondary card'],
            ['Video memory', '4.001 MiB'],
            ['Memory size', '4 MB'],
          ],
        ),
      ]}
    />,
  );
  const primary = screen.getByRole('button', { name: /Primary card/ });
  expect(within(primary).getByText('4 MiB')).toBeTruthy();
  expect(within(primary).queryByText('4 MB')).toBeNull();
  expect(
    within(screen.getByRole('button', { name: /Secondary card/ })).getByText('4 MiB · 4 MB'),
  ).toBeTruthy();
  primary.focus();
  fireEvent.click(primary);
  const dialog = screen.getByRole('dialog', { name: 'Primary card' });
  expect(within(dialog).getByText('4 MB')).toBeTruthy();
  expect(within(dialog).getByText('Graphics adapter 1')).toBeTruthy();
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(document.activeElement).toBe(primary);
});

it('keeps disabled entries separate and omits empty configuration cards on incomplete reports', () => {
  render(
    <HardwareSummary
      declared={false}
      sections={[
        section('controllers'),
        section(
          'drives',
          ['Optical drive 1', ['Configuration', 'Not known'], ['Type', 'Not known']],
          [
            'Floppy drive 1',
            ['Configuration', 'disabled'],
            ['Type', 'None'],
            ['Media', 'Not referenced'],
          ],
        ),
      ]}
    />,
  );
  const storage = screen.getByRole('region', { name: 'Storage' });
  expect(within(storage).getAllByRole('button')).toHaveLength(1);
  expect(within(storage).getByRole('button', { name: /Optical drive 1.*Not known/ })).toBeTruthy();
  const additional = screen.getByRole('region', { name: 'Additional configuration' });
  expect(within(additional).getAllByRole('button')).toHaveLength(1);
  fireEvent.click(within(additional).getByRole('button', { name: /Disabled devices/ }));
  expect(within(screen.getByRole('dialog')).getByText('Not referenced')).toBeTruthy();
});
