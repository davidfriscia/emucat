/**
 * Disk Image Explorer (decision 0062) in Archive Explorer: a disk image file of the archive expands into its
 * partitions and their guest filesystems, listed by the server as they are opened, and a guest file is shown by the
 * same file panel as any other. The server is a mock; every request is checked to name partitions and guest paths
 * only, never an offset into the image.
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ARCHIVE_PREVIEW_HEADERS as H, type VersionNode } from '@emucat/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ArchiveExplorerDialog } from '../src/components/ArchiveExplorer';
import { apiError, mockApi, type RecordedCall } from './mock-api';

const VERSION = '018f47a0-7c2b-4f7e-9a3d-1b2c3d4e8010';
const SHA = 'a'.repeat(64);
const VM = { emulatorType: '86box' as const, vmName: 'DOS622' };
const ARCHIVE = `/admin/vms/86box/DOS622/versions/${VERSION}/archive`;
const DISK = `${ARCHIVE}/disk`;

function node(): VersionNode {
  return {
    id: VERSION,
    kind: 'master',
    parentVersionId: null,
    childVersionIds: [],
    snapshotName: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    title: null,
    description: null,
    tags: [],
    promotedAt: null,
    archiveSizeBytes: 4096,
    archiveSha256: SHA,
    manifest: { sha256: SHA, fileCount: 3, totalUncompressedBytes: 4096, verifiedBy: 'agent' },
    repositoryName: 'NAS',
    available: true,
    createdByAgentName: 'Study PC',
    createdByDisplayName: 'Ada Admin',
    holders: [],
    deletion: null,
    deletable: { eligible: false, reason: 'master_cannot_be_deleted' },
  } as VersionNode;
}

const archiveSummary = {
  vm: { emulatorType: '86box', vmName: 'DOS622', title: 'MS-DOS 6.22' },
  version: {
    id: VERSION,
    kind: 'master',
    snapshotName: null,
    title: null,
    createdAt: '2026-01-01T00:00:00.000Z',
  },
  archive: {
    format: 'zip',
    fileName: `${VERSION}.zip`,
    repositoryName: 'NAS',
    sizeBytes: 4096,
    sha256: SHA,
  },
  complete: true,
  manifest: {
    manifestVersion: 1,
    vmName: 'DOS622',
    fileCount: 3,
    directoryCount: 0,
    totalUncompressedBytes: 3000,
    sha256: SHA,
    matchesRegistration: true,
  },
  physical: {
    entryCount: 4,
    fileCount: 4,
    directoryCount: 0,
    compressedBytes: 2000,
    uncompressedBytes: 3100,
  },
  views: ['logical'],
  warnings: [],
};

const archiveEntry = (path: string, sizeBytes: number) => ({
  name: path,
  path,
  type: 'file',
  sizeBytes,
  compressedSizeBytes: null,
  method: null,
  sha256: SHA,
  modifiedAt: null,
  childCount: null,
});

const ROOT = [
  archiveEntry('hdd0.img', 104_857_600),
  archiveEntry('new.vhdx', 4_194_304),
  archiveEntry('104mb-dos622ita', 109_051_904),
  archiveEntry('vm.cfg', 100),
];

const fat = {
  type: 'fat16',
  status: 'supported',
  reason: null,
  label: 'MSDOS622',
  facts: [{ label: 'Cluster size', value: '2 KiB' }],
};

const diskSummary = (path: string) => ({
  entry: { view: 'logical', path, name: path, sizeBytes: 104_857_600, source: 'zip-stored' },
  disk: {
    format: 'raw',
    label: 'Raw sector image',
    virtualSizeBytes: 104_857_600,
    sectorSize: 512,
    facts: [],
  },
  scheme: 'mbr',
  schemeFacts: [{ label: 'Disk signature', value: '0x0E1CA700' }],
  partitions: [
    {
      id: 'p1',
      number: 1,
      kind: 'primary',
      typeLabel: '0x06 FAT16',
      name: null,
      bootable: true,
      startSector: 63,
      sectorCount: 204_000,
      startBytes: 32_256,
      sizeBytes: 104_448_000,
      filesystem: fat,
      warnings: [],
    },
    {
      id: 'p2',
      number: 2,
      kind: 'primary',
      typeLabel: '0x83 Linux',
      name: null,
      bootable: false,
      startSector: 204_063,
      sectorCount: 600,
      startBytes: 104_480_256,
      sizeBytes: 307_200,
      filesystem: {
        type: 'ext',
        status: 'unsupported',
        reason: 'filesystem_unsupported',
        label: null,
        facts: [],
      },
      warnings: [],
    },
  ],
  warnings: [],
  integrity: 'selective',
});

const guest = (
  name: string,
  type: 'file' | 'directory' = 'file',
  overrides: Record<string, unknown> = {},
) => ({
  name,
  type,
  sizeBytes: type === 'file' ? 48 : null,
  sizeExact: true,
  modifiedAt: '2001-02-03T04:05:06',
  createdAt: null,
  accessedAt: null,
  attributes: type === 'directory' ? ['directory'] : ['archive'],
  shortName: null,
  readable: true,
  unsupported: null,
  ...overrides,
});

function guestListing(call: RecordedCall) {
  const path = JSON.parse(call.query.get('guestPath') ?? '[]') as string[];
  const offset = Number(call.query.get('offset') ?? 0);
  let all = [
    guest('DOCS', 'directory'),
    guest('README.TXT'),
    guest('A long file name.txt'),
    guest('BAD?NAME', 'file', { readable: false, unsupported: 'guest_name_unusable' }),
  ];
  if (path.join('/') === 'DOCS') {
    all = Array.from({ length: 250 }, (_, index) =>
      guest(`F${String(index).padStart(3, '0')}.TXT`),
    );
  }
  const entries = all.slice(offset, offset + 200);
  const next = offset + entries.length;
  return {
    partition: call.query.get('partition'),
    path,
    entries,
    total: all.length,
    nextOffset: next < all.length ? next : null,
    volume: { type: 'fat16', label: 'MSDOS622', facts: [{ label: 'FAT copies', value: '2' }] },
  };
}

function guestDetails(call: RecordedCall) {
  const path = JSON.parse(call.query.get('guestPath') ?? '[]') as string[];
  const name = path.at(-1) as string;
  return {
    view: 'logical',
    entry: archiveEntry(path.join('/'), 48),
    compression: 'stored',
    crc32: null,
    manifestSha256: null,
    detected: {
      kind: 'text',
      format: 'text',
      language: null,
      encoding: { name: 'cp437', confidence: 'heuristic' },
    },
    modes: ['text', 'hex'],
    unavailable: {},
    hex: { seekable: true, maxOffset: 47, windowBytes: 65_536 },
    download: { allowed: true, maxBytes: 104_857_600 },
    limits: {
      textBytes: 262_144,
      imageBytes: 20_971_520,
      pdfBytes: 26_214_400,
      imagePixels: 16_777_216,
    },
    guest: {
      partition: call.query.get('partition'),
      path,
      filesystem: 'fat16',
      entry: guest(name, 'file', { shortName: 'ALONGF~1.TXT', createdAt: '2001-02-03T04:05:00' }),
      facts: [{ label: 'First cluster', value: '5' }],
    },
  };
}

const text = (body: string, integrity = 'complete') =>
  new Response(new TextEncoder().encode(body) as BodyInit, {
    headers: {
      'content-type': 'application/octet-stream',
      [H.offset]: '0',
      [H.length]: String(body.length),
      [H.total]: String(body.length),
      [H.truncated]: 'false',
      [H.integrity]: integrity,
    },
  });

function routes(overrides: Record<string, unknown> = {}) {
  return {
    [`GET ${ARCHIVE}`]: archiveSummary,
    [`GET ${ARCHIVE}/entries`]: {
      view: 'logical',
      path: '',
      q: null,
      entries: ROOT,
      total: 4,
      nextOffset: null,
    },
    [`GET ${ARCHIVE}/entry`]: (call: RecordedCall) => ({
      ...guestDetails(call),
      entry: archiveEntry(call.query.get('path') ?? '', 109_051_904),
      compression: 'stored',
      crc32: '0badf00d',
      manifestSha256: SHA,
      detected: { kind: 'binary', format: 'binary', language: null, encoding: null },
      modes: ['hex'],
      guest: undefined,
    }),
    [`GET ${DISK}`]: (call: RecordedCall) => {
      const path = call.query.get('path') ?? '';
      if (path === 'new.vhdx') {
        return apiError(422, 'disk_format_unsupported', 'Server words that must not be shown.');
      }
      return diskSummary(path);
    },
    [`GET ${DISK}/entries`]: guestListing,
    [`GET ${DISK}/entry`]: guestDetails,
    [`GET ${DISK}/entry/preview`]: () =>
      text('EmuCat disk fixture.\r\nThis file is plain text.\r\n'),
    [`GET ${DISK}/entry/download`]: () => text('EmuCat disk fixture.\r\n'),
    ...overrides,
  };
}

async function dialog() {
  return within(await screen.findByRole('dialog', { name: 'Archive Explorer' }));
}

const ALLOWED = new Set(['view', 'path', 'partition', 'guestPath', 'offset', 'limit', 'kind']);

function diskCalls(calls: RecordedCall[]) {
  const found = calls.filter((call) => call.path.startsWith(DISK));
  for (const call of found) {
    for (const key of call.query.keys()) expect(ALLOWED.has(key), key).toBe(true);
    // An offset is a listing's page, or a hex view's position in the guest file: never into the image.
    if (call.query.has('offset')) {
      expect(call.path === `${DISK}/entries` || call.query.get('kind') === 'hex').toBe(true);
    }
  }
  return found;
}

beforeEach(() => {
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) =>
    setTimeout(() => callback(0), 0),
  );
});

describe('Disk Image Explorer in Archive Explorer', () => {
  it('expands a disk image into partitions and guest folders, and shows a guest file', async () => {
    const { calls } = mockApi(routes());
    render(<ArchiveExplorerDialog vm={VM} node={node()} onClose={() => undefined} />);
    const view = await dialog();
    const image = await view.findByRole('treeitem', { name: 'hdd0.img, disk image' });
    expect(image.getAttribute('aria-expanded')).toBe('false');
    fireEvent.keyDown(image, { key: 'ArrowRight' });
    const partition = await view.findByRole('treeitem', {
      name: 'Partition 1 · FAT16 · “MSDOS622”, 99.6 MiB',
    });
    // A partition whose filesystem cannot be read is listed, and says so, but does not expand.
    const linux = view.getByRole('treeitem', {
      name: 'Partition 2 · ext2/3/4, 300.0 KiB, cannot be browsed',
    });
    expect(linux.getAttribute('aria-expanded')).toBeNull();
    expect(image.getAttribute('aria-label')).toBe('hdd0.img, disk image, opened');

    fireEvent.click(partition);
    const docs = await view.findByRole('treeitem', { name: 'DOCS, directory' });
    fireEvent.click(docs);
    await view.findByRole('treeitem', { name: 'F000.TXT' });
    fireEvent.click(view.getByRole('treeitem', { name: 'Show more (200 of 250)' }));
    await view.findByRole('treeitem', { name: 'F249.TXT' });
    expect(view.getByRole('treeitem', { name: 'BAD?NAME, cannot be read' })).toBeTruthy();

    fireEvent.click(view.getByRole('treeitem', { name: 'A long file name.txt' }));
    const panel = within(await view.findByRole('region', { name: 'File A long file name.txt' }));
    await panel.findByLabelText('Contents of A long file name.txt');
    expect(
      panel.getByText(
        /The whole file was read from the disk image\. A guest filesystem records no checksum/,
      ),
    ).toBeTruthy();
    // The breadcrumb names the disk and the partition, and reveals them.
    const location = within(panel.getByRole('navigation', { name: 'Location' }));
    expect(location.getByRole('button', { name: 'hdd0.img' }).title).toBe(
      'Show the disk image hdd0.img',
    );
    expect(location.getByRole('button', { name: 'Partition 1' })).toBeTruthy();

    fireEvent.click(panel.getByRole('button', { name: 'File information' }));
    const info = within(panel.getByRole('dialog', { name: 'A long file name.txt' }));
    expect(info.getByText('ALONGF~1.TXT')).toBeTruthy();
    expect(info.getByText('First cluster')).toBeTruthy();
    expect(info.getByText('FAT copies')).toBeTruthy();
    expect(info.getByText('0x06 FAT16')).toBeTruthy();
    expect(info.getByText('Raw sector image')).toBeTruthy();
    expect(info.getByText('0x0E1CA700')).toBeTruthy();
    expect(info.getByText(/never verified|nothing could verify it/)).toBeTruthy();
    expect(info.queryByText('Stored as')).toBeNull();

    const found = diskCalls(calls);
    const listings = found.filter((call) => call.path === `${DISK}/entries`);
    expect(
      listings.map((call) => [call.query.get('partition'), call.query.get('guestPath')]),
    ).toEqual([
      ['p1', '[]'],
      ['p1', '["DOCS"]'],
      ['p1', '["DOCS"]'],
    ]);
    expect(listings[2]?.query.get('offset')).toBe('200');
    const preview = found.find((call) => call.path === `${DISK}/entry/preview`);
    expect(preview?.query.get('guestPath')).toBe('["A long file name.txt"]');
    expect(preview?.query.get('partition')).toBe('p1');
  });

  it('says why a disk image cannot be read, in its own words, and offers no retry for that', async () => {
    mockApi(routes());
    render(<ArchiveExplorerDialog vm={VM} node={node()} onClose={() => undefined} />);
    const view = await dialog();
    fireEvent.click(
      (await view.findByRole('treeitem', { name: 'new.vhdx, disk image' })).querySelector(
        '.archive-twisty',
      ) as Element,
    );
    expect(await view.findByText(/This disk image format is not supported yet/)).toBeTruthy();
    expect(view.queryByText(/Server words/)).toBeNull();
    expect(view.queryByRole('treeitem', { name: /Try reading new.vhdx again/ })).toBeNull();
  });

  it('offers a retry when reading the disk failed for a passing reason', async () => {
    let failures = 1;
    mockApi(
      routes({
        [`GET ${DISK}`]: (call: RecordedCall) =>
          failures-- > 0
            ? apiError(503, 'disk_busy', 'Busy.')
            : diskSummary(call.query.get('path') ?? ''),
      }),
    );
    render(<ArchiveExplorerDialog vm={VM} node={node()} onClose={() => undefined} />);
    const view = await dialog();
    fireEvent.keyDown(await view.findByRole('treeitem', { name: 'hdd0.img, disk image' }), {
      key: 'ArrowRight',
    });
    expect(await view.findByText(/already reading as many disk images/)).toBeTruthy();
    fireEvent.click(view.getByRole('treeitem', { name: 'Try reading hdd0.img again' }));
    expect(await view.findByRole('treeitem', { name: /Partition 1 · FAT16/ })).toBeTruthy();
  });

  it('shows an unreadable guest entry’s reason when it is selected', async () => {
    const { calls } = mockApi(routes());
    render(<ArchiveExplorerDialog vm={VM} node={node()} onClose={() => undefined} />);
    const view = await dialog();
    fireEvent.keyDown(await view.findByRole('treeitem', { name: 'hdd0.img, disk image' }), {
      key: 'ArrowRight',
    });
    fireEvent.click(await view.findByRole('treeitem', { name: /Partition 1 · FAT16/ }));
    fireEvent.click(await view.findByRole('treeitem', { name: 'BAD?NAME, cannot be read' }));
    const panel = within(await view.findByRole('region', { name: 'File BAD?NAME' }));
    expect(panel.getByText(/name cannot be shown or used safely/)).toBeTruthy();
    expect(calls.some((call) => call.path === `${DISK}/entry`)).toBe(false);
  });

  it('browses a file without a disk image’s name as a disk when asked', async () => {
    const { calls } = mockApi(routes());
    render(<ArchiveExplorerDialog vm={VM} node={node()} onClose={() => undefined} />);
    const view = await dialog();
    const raw = await view.findByRole('treeitem', { name: '104mb-dos622ita' });
    expect(raw.getAttribute('aria-expanded')).toBeNull();
    fireEvent.click(raw);
    const panel = within(await view.findByRole('region', { name: 'File 104mb-dos622ita' }));
    fireEvent.click(await panel.findByRole('button', { name: 'Explore as disk image' }));
    expect(await view.findByRole('treeitem', { name: /Partition 1 · FAT16/ })).toBeTruthy();
    await waitFor(() =>
      expect(
        view
          .getByRole('treeitem', { name: '104mb-dos622ita, disk image, opened' })
          .getAttribute('aria-expanded'),
      ).toBe('true'),
    );
    expect(diskCalls(calls).map((call) => call.query.get('path'))).toEqual(['104mb-dos622ita']);
  });

  it('offers a disk image file its own browse button, not the probe', async () => {
    mockApi(routes());
    render(<ArchiveExplorerDialog vm={VM} node={node()} onClose={() => undefined} />);
    const view = await dialog();
    fireEvent.click(await view.findByRole('treeitem', { name: 'hdd0.img, disk image' }));
    const panel = within(await view.findByRole('region', { name: 'File hdd0.img' }));
    // A disk image file is browsed from the tree, or from its own button.
    expect(await panel.findByRole('button', { name: 'Browse this disk image' })).toBeTruthy();
    expect(panel.queryByRole('button', { name: 'Explore as disk image' })).toBeNull();
  });
});

// --- Large deflated disk images (decision 0063) ---------------------------------------------------------------

const PREPARATION_ID = 'AbCdEfGhIjKlMnOpQrStUv';
const RAW = '104mb-dos622ita';

const access = (autoPrepare: boolean) => ({
  entry: {
    view: 'logical',
    path: RAW,
    name: RAW,
    compressedSizeBytes: autoPrepare ? 4_545_341 : 791_310_606,
    sizeBytes: 109_051_904,
  },
  access: 'index',
  ready: false,
  preparing: false,
  autoPrepare,
  autoPrepareMaxCompressedBytes: 67_108_864,
});

const preparation = (state: string, compressedDone: number, error: string | null = null) => ({
  id: PREPARATION_ID,
  entry: { view: 'logical', path: RAW, name: RAW },
  state,
  compressedDone,
  compressedTotal: 4_545_341,
  sizeBytes: 109_051_904,
  elapsedMs: 120,
  error,
  index: state === 'ready' ? { checkpoints: 26, bytes: 25_260 } : null,
});

/**
 * The server as it answers for the project owner's extensionless 86Box disk, stored Deflated: no index yet, then a
 * preparation that reads, verifies and is ready, then the summary through the index.
 */
function deflatedRoutes(options: { autoPrepare?: boolean; outcome?: 'ready' | 'failed' } = {}) {
  let prepared = false;
  let polls = 0;
  return routes({
    [`GET ${DISK}`]: (call: RecordedCall) => {
      const path = call.query.get('path') ?? '';
      if (path === RAW && !prepared) {
        return apiError(409, 'disk_preparation_required', 'Server words that must not be shown.');
      }
      return {
        ...diskSummary(path),
        entry: { ...diskSummary(path).entry, source: 'zip-deflated-index' },
      };
    },
    [`GET ${DISK}/access`]: () => access(options.autoPrepare ?? true),
    [`POST ${DISK}/preparations`]: () => preparation('reading', 1_200_000),
    [`GET ${DISK}/preparations/${PREPARATION_ID}`]: () => {
      polls += 1;
      if (polls === 1) return preparation('verifying', 4_545_341);
      if (options.outcome === 'failed')
        return preparation('failed', 4_545_341, 'disk_not_recognized');
      prepared = true;
      return preparation('ready', 4_545_341);
    },
    [`DELETE ${DISK}/preparations/${PREPARATION_ID}`]: () => preparation('cancelled', 1_200_000),
  });
}

const LONG = { timeout: 5_000 };

describe('Disk Image Explorer: large deflated images', () => {
  it(
    'explores an extensionless deflated disk: prepares it, shows progress, then its partitions',
    { timeout: 15_000 },
    async () => {
      const { calls } = mockApi(deflatedRoutes());
      render(<ArchiveExplorerDialog vm={VM} node={node()} onClose={() => undefined} />);
      const view = await dialog();
      fireEvent.click(await view.findByRole('treeitem', { name: RAW }));
      const panel = within(await view.findByRole('region', { name: `File ${RAW}` }));
      fireEvent.click(await panel.findByRole('button', { name: 'Explore as disk image' }));
      // Real progress in compressed bytes, never 100% before it is verified.
      expect(
        await view.findByText(`Preparing ${RAW}: 1.1 MiB of 4.3 MiB read (26%)`, undefined, LONG),
      ).toBeTruthy();
      expect(await view.findByText(`Verifying ${RAW}…`, undefined, LONG)).toBeTruthy();
      expect(await view.findByRole('treeitem', { name: /Partition 1 · FAT16/ }, LONG)).toBeTruthy();
      expect(view.queryByText(/100%/)).toBeNull();
      expect(view.queryByText(/Server words/)).toBeNull();
      const posted = calls.filter((call) => call.method === 'POST');
      expect(posted.map((call) => [call.path, call.body])).toEqual([
        [`${DISK}/preparations`, { view: 'logical', path: RAW }],
      ]);
      diskCalls(calls);
    },
  );

  it('asks before preparing a large one, and stops when asked', async () => {
    const { calls } = mockApi(deflatedRoutes({ autoPrepare: false }));
    render(<ArchiveExplorerDialog vm={VM} node={node()} onClose={() => undefined} />);
    const view = await dialog();
    fireEvent.click(await view.findByRole('treeitem', { name: RAW }));
    const panel = within(await view.findByRole('region', { name: `File ${RAW}` }));
    fireEvent.click(await panel.findByRole('button', { name: 'Explore as disk image' }));
    expect(await view.findByText(/is compressed \(754\.7 MiB for 104\.0 MiB\)/)).toBeTruthy();
    // Nothing is started before the person asks.
    expect(calls.some((call) => call.method === 'POST')).toBe(false);
    fireEvent.click(view.getByRole('treeitem', { name: `Prepare ${RAW}` }));
    fireEvent.click(await view.findByRole('treeitem', { name: `Stop preparing ${RAW}` }));
    expect(await view.findByText(`Preparing ${RAW} was stopped.`)).toBeTruthy();
    await waitFor(() =>
      expect(
        calls.some((call) => call.method === 'DELETE' && call.path.endsWith(PREPARATION_ID)),
      ).toBe(true),
    );
    expect(view.getByRole('treeitem', { name: `Prepare ${RAW}` })).toBeTruthy();
  });

  it(
    'says why a preparation failed, in its own words, and offers no retry for a file that is not a disk',
    { timeout: 15_000 },
    async () => {
      mockApi(deflatedRoutes({ outcome: 'failed' }));
      render(<ArchiveExplorerDialog vm={VM} node={node()} onClose={() => undefined} />);
      const view = await dialog();
      fireEvent.click(await view.findByRole('treeitem', { name: RAW }));
      const panel = within(await view.findByRole('region', { name: `File ${RAW}` }));
      fireEvent.click(await panel.findByRole('button', { name: 'Explore as disk image' }));
      expect(
        await view.findByText(/No disk structure was found in this file/, undefined, LONG),
      ).toBeTruthy();
      expect(view.queryByRole('treeitem', { name: `Try reading ${RAW} again` })).toBeNull();
      // The file itself is still shown by the normal File Viewer.
      expect(panel.getByRole('button', { name: 'Explore as disk image' })).toBeTruthy();
    },
  );
});
