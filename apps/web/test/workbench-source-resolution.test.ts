import { beforeEach, expect, it, vi } from 'vitest';
import type { PersistentSaveReceipt, PersistentSave } from '@emucat/contracts';
import {
  ApiRequestError,
  discoverBrowserServerMedia,
  reconcileBrowserServerMedia,
  saveBrowserServerMedia,
} from '../src/api';
import {
  discoverServer,
  publishServer,
  resolveSources,
  type SourceSummary,
} from '../src/workbench/server-media';

vi.mock('../src/api', async (original) => ({
  ...(await original<typeof import('../src/api')>()),
  discoverBrowserServerMedia: vi.fn(),
  reconcileBrowserServerMedia: vi.fn(),
  saveBrowserServerMedia: vi.fn(),
}));

const absent: SourceSummary = { state: 'absent', revision: null };
const broken: SourceSummary = { state: 'unavailable', reason: 'Not verified' };
const one: SourceSummary = { state: 'available', revision: 'one', sha256: 'same' };
const same: SourceSummary = { state: 'available', revision: 'another', sha256: 'same' };
const divergent: SourceSummary = { state: 'available', revision: 'different', sha256: 'changed' };
const vm = { emulatorType: 'pcjs' as const, vmName: 'Fixture' };
const save: PersistentSave = {
  media: {
    kind: 'personal-floppy',
    id: '599deb58-dd88-4e07-90e7-95d92711b34c',
    chs: [40, 2, 9, 512],
    label: 'Fixture',
    provenance: { kind: 'blank' },
  },
  sha256: 'a'.repeat(64),
  attempt: '70713bd4-4cb1-4838-b354-cbfa4886a158',
  expected: null,
};
const bytes = new ArrayBuffer(368_640);
const signal = new AbortController().signal;
const committed: PersistentSaveReceipt = {
  media: save.media,
  revision: '068366c5-aead-4c30-8db3-01c809f55d7e',
  attempt: save.attempt,
  size: bytes.byteLength,
  sha256: save.sha256,
  format: 'raw',
};

beforeEach(() => vi.resetAllMocks());

it.each([
  [absent, absent, 'initial'],
  [one, absent, 'local'],
  [absent, one, 'server'],
  [one, same, 'local'],
  [one, divergent, 'choose'],
  [one, broken, 'choose'],
  [broken, one, 'choose'],
  [broken, absent, 'blocked'],
  [absent, broken, 'blocked'],
  [broken, broken, 'blocked'],
] as const)(
  'resolves independent discovery states without substituting media (%#)',
  (local, server, expected) => {
    expect(resolveSources({ local, server })).toBe(expected);
  },
);

it('never interprets a masked or proxy 404 as evidence of absence', async () => {
  vi.mocked(discoverBrowserServerMedia).mockRejectedValue(
    new ApiRequestError(404, 'unreachable', 'Ambiguous'),
  );
  expect(await discoverServer(vm, save.media, signal)).toEqual({
    state: 'unavailable',
    reason: 'Ambiguous',
  });
});

it('reconciles the exact lost receipt without repeating a successful destination', async () => {
  const upload = vi.mocked(saveBrowserServerMedia);
  upload.mockRejectedValueOnce(new ApiRequestError(0, 'unreachable', 'Connection lost'));
  await expect(publishServer(vm, save, bytes, signal, false)).rejects.toMatchObject({
    outcome: 'unknown',
  });
  vi.mocked(reconcileBrowserServerMedia).mockResolvedValue({
    state: 'committed',
    value: committed,
  });
  await expect(publishServer(vm, save, bytes, signal, true)).resolves.toEqual(committed);
  expect(upload).toHaveBeenCalledTimes(1);
});

it('refuses a retry if the base advanced and uses the same attempt on an unchanged base', async () => {
  vi.mocked(reconcileBrowserServerMedia).mockResolvedValue({ state: 'unresolved' });
  vi.mocked(discoverBrowserServerMedia).mockResolvedValueOnce({
    state: 'available',
    value: committed,
  });
  await expect(publishServer(vm, save, bytes, signal, true)).rejects.toMatchObject({
    outcome: 'unknown',
  });
  expect(saveBrowserServerMedia).not.toHaveBeenCalled();
  vi.mocked(discoverBrowserServerMedia).mockResolvedValueOnce({ state: 'absent', revision: null });
  vi.mocked(saveBrowserServerMedia).mockResolvedValueOnce(committed);
  await expect(publishServer(vm, save, bytes, signal, true)).resolves.toEqual(committed);
  expect(saveBrowserServerMedia).toHaveBeenCalledExactlyOnceWith(vm, save, bytes, signal);
});
