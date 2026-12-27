import { fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { mockApi, renderAt, resetApiState, signedInAsAdmin } from './mock-api';

const agentId = '018f47a0-7c2b-4f7e-9a3d-1b2c3d4e5f63';
const repositoryId = '018f47a0-7c2b-4f7e-9a3d-1b2c3d4e5f64';
const id = '018f47a0-7c2b-4f7e-9a3d-1b2c3d4e5f65';
const when = '2026-01-31T15:30:00.000Z';
const path = '/admin/emulator-package-operations';

afterEach(resetApiState);

it('inspects an Agent directory and registers only after reviewing the package', async () => {
  const packageId = 'a'.repeat(64);
  const source = 'C:\\Emulators\\86Box';
  const operation = {
    id,
    kind: 'import',
    state: 'pending',
    repositoryId,
    agentId,
    package: null,
    variant: 'Baseline',
    lastError: null,
    createdAt: when,
  };
  const { calls } = mockApi({
    'GET /auth/session': { ...signedInAsAdmin['GET /auth/session'], emulatorLibraryEnabled: true },
    'GET /admin/emulator-packages': { packages: [], next: null },
    'GET /admin/emulator-package-agents': { agentIds: [agentId] },
    'GET /admin/agents': {
      agents: [
        {
          id: agentId,
          name: 'Desk PC',
          platform: 'windows',
          architecture: 'x86_64',
          agentVersion: '0.1.0',
          protocolVersion: 1,
          pairingStatus: 'paired',
          online: false,
          ownerDisplayName: 'Owner',
          pairedAt: when,
          lastConnectedAt: when,
          lastSeenAt: when,
          revokedAt: null,
        },
      ],
    },
    'GET /admin/repositories': {
      repositories: [
        {
          id: repositoryId,
          name: 'Private SFTP',
          provider: 'sftp',
          host: 'nas.example',
          port: 22,
          username: 'emucat',
          remoteRoot: '/private',
          enabled: true,
          status: 'unchecked',
          lastSuccessfulCheckAt: null,
          configurationErrors: [],
          agents: [
            {
              agentId,
              agentName: 'Desk PC',
              online: false,
              revoked: false,
              checkInProgress: false,
              lastCheckedAt: null,
              lastSuccessAt: null,
              errorCode: null,
              errorMessage: null,
              hostKeyFingerprint: null,
              freeBytes: null,
              transport: 'sftp',
            },
          ],
        },
      ],
    },
    [`GET ${path}`]: () => ({
      operations: calls.some((call) => call.method === 'POST' && call.path === path)
        ? [
            {
              ...operation,
              workflow: {
                phase: 'review',
                runId: id,
                source,
                duplicate: false,
                error: null,
                progress: null,
                review: {
                  packageId,
                  sourcePath: source,
                  emulatorVersion: '4.2.1',
                  fileCount: 1003,
                  excludedCount: 0,
                  expandedSizeBytes: 158_214_160,
                  dlls: ['gsdll64.dll'],
                  dllCount: 1,
                },
              },
            },
          ]
        : [],
    }),
    [`POST ${path}`]: operation,
    [`POST ${path}/${id}/run`]: operation,
  });
  renderAt('/admin/emulator-library');
  fireEvent.click(await screen.findByRole('button', { name: 'Register Package' }));
  await screen.findByRole('option', { name: 'Private SFTP' });
  fireEvent.change(screen.getByLabelText('Target repository'), { target: { value: repositoryId } });
  fireEvent.change(screen.getByLabelText('Variant (optional)'), { target: { value: 'Baseline' } });
  fireEvent.change(screen.getByLabelText('Windows x64 Agent'), { target: { value: agentId } });
  fireEvent.click(screen.getByLabelText(/Use the Agent/));
  fireEvent.change(screen.getByLabelText('Local source directory'), { target: { value: source } });
  fireEvent.click(screen.getByRole('button', { name: 'Inspect source' }));
  await waitFor(() =>
    expect(calls.find((call) => call.method === 'POST' && call.path === path)?.body).toEqual({
      requestId: expect.any(String),
      repositoryId,
      agentId,
      kind: 'import',
      variant: 'Baseline',
      source,
    }),
  );
  await screen.findByRole('heading', { name: 'Review 86Box 4.2.1' });
  expect(calls.some((call) => call.path.endsWith('/run'))).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: 'Register package' }));
  await waitFor(() =>
    expect(calls.find((call) => call.path.endsWith('/run'))?.body).toEqual({
      action: 'confirm',
      packageId,
    }),
  );
  expect(screen.queryByText(/emulator-package register --operation/)).toBeNull();
});

it('does not request the private catalog when the library is disabled', async () => {
  const { calls } = mockApi(signedInAsAdmin);
  renderAt('/admin/emulator-library');
  await screen.findByRole('heading', { name: /not found/i });
  expect(calls.some((call) => call.path.includes('emulator-package'))).toBe(false);
});
