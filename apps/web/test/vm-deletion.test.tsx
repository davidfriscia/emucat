import type { VmDeletionStatus } from '@emucat/contracts';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { expect, it } from 'vitest';
import { NativeVmDeletionAction, VmDeletionPage } from '../src/pages/admin/vm/VmDeletionPage';
import { mockApi } from './mock-api';

const id = '018f47a0-7c2b-4f7e-9a3d-1b2c3d4e7001';
const vm = { emulatorType: 'qemu', vmName: 'Win98' } as const;
const detailPath = `/admin/vm-deletions/${id}`;
const deletePath = '/admin/vms/qemu/Win98/deletion';
const base: VmDeletionStatus = {
  id,
  ...vm,
  state: 'reserved',
  pendingArchives: 0,
  pendingWorkspaces: 0,
  cacheAgents: [],
  virtualBoxMachines: [],
  requestedAt: '2026-01-01T00:00:00.000Z',
  completedAt: null,
  lastErrorCode: null,
  agents: [
    {
      id: '018f47a0-7c2b-4f7e-9a3d-1b2c3d4e7011',
      name: 'Offline Agent',
      revoked: false,
      mediaOnly: false,
      state: 'queued',
      errorCode: null,
      retirementReason: null,
    },
  ],
};

it('requires button confirmation, shows activity immediately, and opens the persistent status', async () => {
  let finish = () => {};
  const delayed = new Promise<VmDeletionStatus>((resolve) => {
    finish = () => resolve(base);
  });
  const mock = mockApi({
    [`POST ${deletePath}`]: () => delayed,
    [`GET ${detailPath}`]: base,
  });
  render(
    <MemoryRouter>
      <Routes>
        <Route path="/" element={<NativeVmDeletionAction vm={vm} />} />
        <Route path="/admin/vm-deletions/:deletionId" element={<VmDeletionPage />} />
      </Routes>
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Delete Virtual Machine' }));
  const dialog = screen.getByRole('dialog');
  expect(within(dialog).getByText(/master, all snapshots, Gallery/)).toBeTruthy();
  expect(within(dialog).queryByRole('textbox')).toBeNull();
  expect(mock.callsTo('POST', deletePath)).toHaveLength(0);
  fireEvent.click(within(dialog).getByRole('button', { name: 'Delete Virtual Machine' }));
  expect((await within(dialog).findByRole('status')).textContent).toContain('Request submitted');
  finish();
  expect(await screen.findByRole('heading', { name: 'VM deletion: Win98' })).toBeTruthy();
  expect(await screen.findByText('Offline Agent')).toBeTruthy();
  expect(mock.callsTo('POST', deletePath)).toHaveLength(1);
});

it('does not claim files were removed from a retired Agent', async () => {
  mockApi({
    [`GET ${detailPath}`]: {
      ...base,
      state: 'completed_unconfirmed',
      completedAt: '2026-01-02T00:00:00.000Z',
      agents: [
        {
          ...base.agents[0],
          revoked: true,
          state: 'retired_unconfirmed',
          retirementReason: 'Machine retired',
        },
      ],
    },
  });
  render(
    <MemoryRouter initialEntries={[detailPath]}>
      <Routes>
        <Route path="/admin/vm-deletions/:deletionId" element={<VmDeletionPage />} />
      </Routes>
    </MemoryRouter>,
  );
  expect(
    await screen.findByText(
      'Server cleanup completed. Physical cleanup on retired Agents was not confirmed.',
    ),
  ).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Retry server cleanup' })).toBeNull();
});
