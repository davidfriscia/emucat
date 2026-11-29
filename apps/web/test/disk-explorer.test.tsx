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
import { forgetRecognizedDisks } from '../src/components/archive-explorer/Tree';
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
  forgetRecognizedDisks();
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
    // M3: a disk image file opens on its Disk overview, which browses it in the tree from its own button.
    const panel = within(await view.findByRole('region', { name: 'Disk image hdd0.img' }));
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

  it('says why an embedded seek index is not used, and never claims more than was checked', async () => {
    const base = deflatedRoutes();
    mockApi({
      ...base,
      [`GET ${DISK}/access`]: () => ({
        ...access(true),
        seekIndex: null,
        seekIndexIgnored: 'invalid',
      }),
    });
    render(<ArchiveExplorerDialog vm={VM} node={node()} onClose={() => undefined} />);
    const view = await dialog();
    fireEvent.click(await view.findByRole('treeitem', { name: RAW }));
    const panel = within(await view.findByRole('region', { name: `File ${RAW}` }));
    fireEvent.click(await panel.findByRole('button', { name: 'Explore as disk image' }));
    expect(await view.findByRole('treeitem', { name: /Partition 1 · FAT16/ }, LONG)).toBeTruthy();
    fireEvent.click(view.getByRole('treeitem', { name: new RegExp(`^${RAW}`) }));
    const overview = within(await view.findByRole('region', { name: `Disk image ${RAW}` }));
    const facts = within(overview.getByLabelText('Disk image'));
    expect(facts.getByText('Indexed Deflate')).toBeTruthy();
    expect(facts.getByText('Seek index')).toBeTruthy();
    expect(facts.getByText(/has a seek index that does not describe it/)).toBeTruthy();
    expect(facts.queryByText('Seekable Deflate')).toBeNull();
  });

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
    // M3: the tree's row and the disk's overview say the same, from the same run.
    expect((await view.findAllByText(`Preparing ${RAW} was stopped.`)).length).toBeGreaterThan(0);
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
      // M3: the file is a file again, shown by the normal File Viewer, which says why it is not a disk; it can still
      // be asked again, and its tree row no longer expands.
      const file = within(await view.findByRole('region', { name: `File ${RAW}` }));
      expect(file.getByText(/Not explored as a disk image: No disk structure/)).toBeTruthy();
      expect(file.getByRole('button', { name: 'Explore as disk image' })).toBeTruthy();
      expect(view.getByRole('treeitem', { name: RAW }).getAttribute('aria-expanded')).toBeNull();
      void panel;
    },
  );
});

// --- Disk overview, Partition overview, explicit Hex view (M3) -------------------------------------------------

const hexCalls = (calls: RecordedCall[]) =>
  calls.filter((call) => call.path === `${ARCHIVE}/entry/preview`);
const summaryCalls = (calls: RecordedCall[], path: string) =>
  calls.filter((call) => call.path === DISK && call.query.get('path') === path);

const hexBytes = () =>
  new Response(new Uint8Array(256) as BodyInit, {
    headers: {
      'content-type': 'application/octet-stream',
      [H.offset]: '0',
      [H.length]: '256',
      [H.total]: '109051904',
      [H.truncated]: 'true',
      [H.integrity]: 'partial',
    },
  });

/** As the server answers for a binary file whose first bytes are, or are not, those of a disk. */
function candidateRoutes(verdict: 'disk' | 'undecided' | 'not-disk') {
  const base = routes();
  const entry = base[`GET ${ARCHIVE}/entry`] as (call: RecordedCall) => Record<string, unknown>;
  return {
    ...base,
    [`GET ${ARCHIVE}/entry`]: (call: RecordedCall) => ({
      ...entry(call),
      compression: 'deflated',
      diskCandidate: {
        verdict,
        structure: verdict === 'disk' ? 'an MBR partition table' : null,
      },
    }),
    [`GET ${ARCHIVE}/entry/preview`]: () => hexBytes(),
  };
}

describe('Disk overview (M3)', () => {
  it('opens a recognized disk image on its Disk overview, without reading its bytes', async () => {
    const { calls } = mockApi({ ...routes(), [`GET ${ARCHIVE}/entry/preview`]: () => hexBytes() });
    render(<ArchiveExplorerDialog vm={VM} node={node()} onClose={() => undefined} />);
    const view = await dialog();
    fireEvent.click(await view.findByRole('treeitem', { name: 'hdd0.img, disk image' }));
    const panel = within(await view.findByRole('region', { name: 'Disk image hdd0.img' }));
    expect(panel.getByRole('button', { name: 'Disk overview' }).getAttribute('aria-pressed')).toBe(
      'true',
    );
    const table = within(await panel.findByRole('table'));
    const facts = within(panel.getByLabelText('Disk image'));
    expect(facts.getByText('Raw sector image')).toBeTruthy();
    expect(facts.getAllByText(/104,857,600 bytes/).length).toBeGreaterThan(0);
    expect(facts.getByText('Direct random access')).toBeTruthy();
    expect(facts.getByText('0x0E1CA700')).toBeTruthy();
    // The layout, to scale, described in words for every reader.
    expect(panel.getByRole('img', { name: /^Disk layout: Partition 1 FAT16/ })).toBeTruthy();
    expect(table.getByText('Browsable, read-only')).toBeTruthy();
    expect(table.getByText('Recognized, not browsable')).toBeTruthy();
    expect(table.getByRole('button', { name: 'Browse Partition 1' })).toBeTruthy();
    expect(table.queryByRole('button', { name: 'Browse Partition 2' })).toBeNull();
    // Nothing of the image's bytes was asked for, and its summary was read once.
    expect(hexCalls(calls)).toEqual([]);
    expect(summaryCalls(calls, 'hdd0.img')).toHaveLength(1);
    expect(panel.queryByLabelText('Hexadecimal bytes')).toBeNull();
    expect(panel.queryByText(/Compressed entry/)).toBeNull();
  });

  it('shows the bytes only in Hex view, and returns to the overview without reading again', async () => {
    const { calls } = mockApi({ ...routes(), [`GET ${ARCHIVE}/entry/preview`]: () => hexBytes() });
    render(<ArchiveExplorerDialog vm={VM} node={node()} onClose={() => undefined} />);
    const view = await dialog();
    fireEvent.click(await view.findByRole('treeitem', { name: 'hdd0.img, disk image' }));
    const panel = within(await view.findByRole('region', { name: 'Disk image hdd0.img' }));
    await panel.findByRole('table');
    fireEvent.click(panel.getByRole('button', { name: 'Hex view' }));
    await panel.findByLabelText('Hexadecimal bytes');
    expect(hexCalls(calls).length).toBeGreaterThan(0);
    const reads = hexCalls(calls).length;
    fireEvent.click(panel.getByRole('button', { name: 'Disk overview' }));
    await panel.findByRole('table');
    expect(summaryCalls(calls, 'hdd0.img')).toHaveLength(1);
    expect(hexCalls(calls)).toHaveLength(reads);
  });

  it('browses a partition from the overview in the existing tree', async () => {
    const { calls } = mockApi(routes());
    render(<ArchiveExplorerDialog vm={VM} node={node()} onClose={() => undefined} />);
    const view = await dialog();
    fireEvent.click(await view.findByRole('treeitem', { name: 'hdd0.img, disk image' }));
    const panel = within(await view.findByRole('region', { name: 'Disk image hdd0.img' }));
    fireEvent.click(await panel.findByRole('button', { name: 'Browse Partition 1' }));
    expect(await view.findByRole('treeitem', { name: 'DOCS, directory' })).toBeTruthy();
    const partition = view.getByRole('treeitem', { name: /^Partition 1 · FAT16/ });
    expect(partition.getAttribute('aria-expanded')).toBe('true');
    expect(summaryCalls(calls, 'hdd0.img')).toHaveLength(1);
  });

  it('opens a partition on its Partition overview', async () => {
    mockApi(routes());
    render(<ArchiveExplorerDialog vm={VM} node={node()} onClose={() => undefined} />);
    const view = await dialog();
    fireEvent.keyDown(await view.findByRole('treeitem', { name: 'hdd0.img, disk image' }), {
      key: 'ArrowRight',
    });
    fireEvent.click(
      await view.findByRole('treeitem', { name: /^Partition 2 · .*cannot be browsed$/ }),
    );
    const linux = within(await view.findByRole('region', { name: 'Partition 2 of hdd0.img' }));
    expect(linux.getByText('0x83 Linux')).toBeTruthy();
    expect(linux.getByText('Recognized, not browsable')).toBeTruthy();
    expect(
      (linux.getByRole('button', { name: 'Browse filesystem' }) as HTMLButtonElement).disabled,
    ).toBe(true);

    const fatRow = view.getByRole('treeitem', { name: /^Partition 1 · FAT16/ });
    fireEvent.click(fatRow);
    const panel = within(await view.findByRole('region', { name: 'Partition 1 of hdd0.img' }));
    expect(panel.getByText('From byte 32,256 (sector 63), 204,000 sectors')).toBeTruthy();
    expect(panel.getByText('Yes')).toBeTruthy();
    // Selecting it opened it; its filesystem's own details appear once listed.
    expect(await view.findByRole('treeitem', { name: 'DOCS, directory' })).toBeTruthy();
    expect(await panel.findByText('FAT copies')).toBeTruthy();
    await waitFor(() => expect(fatRow.getAttribute('aria-selected')).toBe('true'));
    // Selecting it again does not close it.
    fireEvent.click(view.getByRole('treeitem', { name: /^Partition 1 · FAT16/ }));
    expect(
      view.getByRole('treeitem', { name: /^Partition 1 · FAT16/ }).getAttribute('aria-expanded'),
    ).toBe('true');
  });

  it('keeps a plain binary file in the File Viewer, with its bytes and the explicit action', async () => {
    const { calls } = mockApi(candidateRoutes('not-disk'));
    render(<ArchiveExplorerDialog vm={VM} node={node()} onClose={() => undefined} />);
    const view = await dialog();
    fireEvent.click(await view.findByRole('treeitem', { name: RAW }));
    const file = within(await view.findByRole('region', { name: `File ${RAW}` }));
    await file.findByLabelText('Hexadecimal bytes');
    expect(file.getByRole('button', { name: 'Explore as disk image' })).toBeTruthy();
    expect(file.queryByRole('region', { name: 'Potential disk image' })).toBeNull();
    expect(summaryCalls(calls, RAW)).toEqual([]);
  });

  it('says when a file may be a disk image without settling it', async () => {
    mockApi(candidateRoutes('undecided'));
    render(<ArchiveExplorerDialog vm={VM} node={node()} onClose={() => undefined} />);
    const view = await dialog();
    fireEvent.click(await view.findByRole('treeitem', { name: RAW }));
    const file = within(await view.findByRole('region', { name: `File ${RAW}` }));
    expect(await file.findByText(/may be a disk image/)).toBeTruthy();
    await file.findByLabelText('Hexadecimal bytes');
    expect(file.getAllByRole('button', { name: 'Explore as disk image' })).toHaveLength(1);
  });

  it('offers a potential disk image to be explored, instead of loading its bytes', async () => {
    const { calls } = mockApi(candidateRoutes('disk'));
    render(<ArchiveExplorerDialog vm={VM} node={node()} onClose={() => undefined} />);
    const view = await dialog();
    fireEvent.click(await view.findByRole('treeitem', { name: RAW }));
    const file = within(await view.findByRole('region', { name: `File ${RAW}` }));
    const card = within(await file.findByRole('region', { name: 'Potential disk image' }));
    expect(card.getByText(/an MBR partition table/)).toBeTruthy();
    expect(card.getByText(/compressed in the archive/)).toBeTruthy();
    expect(hexCalls(calls)).toEqual([]);
    expect(file.getAllByRole('button', { name: 'Explore as disk image' })).toHaveLength(1);
    fireEvent.click(card.getByRole('button', { name: 'Explore as disk image' }));
    const disk = within(await view.findByRole('region', { name: `Disk image ${RAW}` }));
    expect(await disk.findByRole('table')).toBeTruthy();
    expect(hexCalls(calls)).toEqual([]);
  });

  it('shows the bytes of a potential disk image when asked', async () => {
    const { calls } = mockApi(candidateRoutes('disk'));
    render(<ArchiveExplorerDialog vm={VM} node={node()} onClose={() => undefined} />);
    const view = await dialog();
    fireEvent.click(await view.findByRole('treeitem', { name: RAW }));
    const file = within(await view.findByRole('region', { name: `File ${RAW}` }));
    fireEvent.click(await file.findByRole('button', { name: 'Show its bytes' }));
    await file.findByLabelText('Hexadecimal bytes');
    expect(hexCalls(calls).length).toBeGreaterThan(0);
    expect(file.getByRole('button', { name: 'Explore as disk image' })).toBeTruthy();
  });

  it('remembers a recognized extensionless disk when Archive Explorer is opened again', async () => {
    const first = mockApi(routes());
    const { unmount } = render(
      <ArchiveExplorerDialog vm={VM} node={node()} onClose={() => undefined} />,
    );
    let view = await dialog();
    fireEvent.click(await view.findByRole('treeitem', { name: RAW }));
    const file = within(await view.findByRole('region', { name: `File ${RAW}` }));
    fireEvent.click(await file.findByRole('button', { name: 'Explore as disk image' }));
    await view.findByRole('treeitem', { name: /Partition 1 · FAT16/ });
    expect(await view.findByRole('region', { name: `Disk image ${RAW}` })).toBeTruthy();
    // Another file, then back: its overview again, nothing read again.
    fireEvent.click(view.getByRole('treeitem', { name: 'vm.cfg' }));
    await view.findByRole('region', { name: 'File vm.cfg' });
    fireEvent.click(view.getByRole('treeitem', { name: `${RAW}, disk image, opened` }));
    expect(await view.findByRole('region', { name: `Disk image ${RAW}` })).toBeTruthy();
    expect(summaryCalls(first.calls, RAW)).toHaveLength(1);
    unmount();

    mockApi(routes());
    render(<ArchiveExplorerDialog vm={VM} node={node()} onClose={() => undefined} />);
    view = await dialog();
    const again = await view.findByRole('treeitem', { name: `${RAW}, disk image` });
    expect(again.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(again);
    expect(await view.findByRole('region', { name: `Disk image ${RAW}` })).toBeTruthy();
  });

  it(
    'prepares a large image from its overview, with the tree showing the same one preparation',
    { timeout: 15_000 },
    async () => {
      const { calls } = mockApi(deflatedRoutes({ autoPrepare: false }));
      render(<ArchiveExplorerDialog vm={VM} node={node()} onClose={() => undefined} />);
      const view = await dialog();
      fireEvent.click(await view.findByRole('treeitem', { name: RAW }));
      const file = within(await view.findByRole('region', { name: `File ${RAW}` }));
      fireEvent.click(await file.findByRole('button', { name: 'Explore as disk image' }));
      const disk = within(await view.findByRole('region', { name: `Disk image ${RAW}` }));
      expect(
        await disk.findByText(/Compressed in the archive: 754\.7 MiB for 104\.0 MiB/),
      ).toBeTruthy();
      expect(view.getByRole('treeitem', { name: `Prepare ${RAW}` })).toBeTruthy();
      expect(calls.some((call) => call.method === 'POST')).toBe(false);
      fireEvent.click(disk.getByRole('button', { name: 'Prepare' }));
      expect(await disk.findByText(`Verifying ${RAW}…`, undefined, LONG)).toBeTruthy();
      expect(await disk.findByRole('table', undefined, LONG)).toBeTruthy();
      expect(disk.getByText('Indexed Deflate')).toBeTruthy();
      expect(disk.getByText(/26 checkpoints/)).toBeTruthy();
      expect(view.queryByText(/100%/)).toBeNull();
      expect(calls.filter((call) => call.method === 'POST')).toHaveLength(1);
    },
  );

  it('stops a preparation from the overview, and the tree says so too', async () => {
    const { calls } = mockApi(deflatedRoutes({ autoPrepare: false }));
    render(<ArchiveExplorerDialog vm={VM} node={node()} onClose={() => undefined} />);
    const view = await dialog();
    fireEvent.click(await view.findByRole('treeitem', { name: RAW }));
    const file = within(await view.findByRole('region', { name: `File ${RAW}` }));
    fireEvent.click(await file.findByRole('button', { name: 'Explore as disk image' }));
    const disk = within(await view.findByRole('region', { name: `Disk image ${RAW}` }));
    fireEvent.click(await disk.findByRole('button', { name: 'Prepare' }));
    fireEvent.click(await disk.findByRole('button', { name: 'Stop preparing' }));
    expect(await disk.findByText(`Preparing ${RAW} was stopped.`)).toBeTruthy();
    await waitFor(() => expect(calls.filter((call) => call.method === 'DELETE')).toHaveLength(1));
    expect(disk.getByRole('button', { name: 'Prepare again' })).toBeTruthy();
    expect(view.getByRole('treeitem', { name: `Prepare ${RAW}` })).toBeTruthy();
  });

  it('switches between two disks without reading either again', async () => {
    const { calls } = mockApi(routes());
    render(<ArchiveExplorerDialog vm={VM} node={node()} onClose={() => undefined} />);
    const view = await dialog();
    fireEvent.click(await view.findByRole('treeitem', { name: 'hdd0.img, disk image' }));
    await within(await view.findByRole('region', { name: 'Disk image hdd0.img' })).findByRole(
      'table',
    );
    fireEvent.click(view.getByRole('treeitem', { name: 'new.vhdx, disk image' }));
    const vhdx = within(await view.findByRole('region', { name: 'Disk image new.vhdx' }));
    expect(await vhdx.findByRole('alert')).toBeTruthy();
    expect(vhdx.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(vhdx.queryByText(/Server words/)).toBeNull();
    fireEvent.click(view.getByRole('treeitem', { name: 'hdd0.img, disk image, opened' }));
    const back = within(await view.findByRole('region', { name: 'Disk image hdd0.img' }));
    expect(back.getByRole('button', { name: 'Disk overview' }).getAttribute('aria-pressed')).toBe(
      'true',
    );
    await back.findByRole('table');
    fireEvent.click(view.getByRole('treeitem', { name: 'new.vhdx, disk image' }));
    await view.findByRole('region', { name: 'Disk image new.vhdx' });
    expect(summaryCalls(calls, 'hdd0.img')).toHaveLength(1);
    expect(summaryCalls(calls, 'new.vhdx')).toHaveLength(1);
  });
});
