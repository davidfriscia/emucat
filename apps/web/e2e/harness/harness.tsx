import 'bootstrap/dist/css/bootstrap.min.css';
import '../../src/styles.css';
import type { DynamicBrowserLaunch, VersionNode } from '@emucat/contracts';
import { StrictMode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { LocalArchiveClient } from '../../src/archive-local/client';
import { ArchiveExplorerDialog } from '../../src/components/ArchiveExplorer';
import { LocalMediaRepository, mediaDigest } from '../../src/workbench/local-media';
import { Workbench } from '../../src/workbench/Workbench';
import type { CollectionMember } from '../../src/workbench/library-media';
import { mediaBrowserFixture } from './media-browser-fixture';
import { keyboardFixture } from './keyboard-fixture';

/**
 * Archive Explorer on its own, for the browser tests (decision 0058). `?theme=dark` picks the theme. The page also
 * exposes `window.emucatHarness`, which the performance test uses to drive the production archive worker directly.
 */

const params = new URLSearchParams(location.search);
document.documentElement.setAttribute(
  'data-bs-theme',
  params.get('theme') === 'dark' ? 'dark' : 'light',
);

const VERSION = '018f47a0-7c2b-4f7e-9a3d-1b2c3d4e8010';
const SHA = 'a'.repeat(64);
const node = {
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
  archiveSizeBytes: 270_637_465,
  archiveSha256: SHA,
  manifest: { sha256: SHA, fileCount: 8, totalUncompressedBytes: 4096, verifiedBy: 'agent' },
  repositoryName: 'My Storage',
  available: true,
  createdByAgentName: 'Study PC',
  createdByDisplayName: 'Ada Admin',
  holders: [],
  deletion: null,
  deletable: { eligible: false, reason: 'master_cannot_be_deleted' },
} as unknown as VersionNode;

function Harness() {
  const [open, setOpen] = useState(params.get('closed') !== '1');
  return open ? (
    <ArchiveExplorerDialog
      vm={{ emulatorType: '86box', vmName: 'DOS622' }}
      node={node}
      onClose={() => setOpen(false)}
    />
  ) : (
    <button type="button" className="btn btn-primary m-3" onClick={() => setOpen(true)}>
      Open Archive Explorer
    </button>
  );
}

/** Opens an archive from a URL in a fresh production worker, timing each step and the page's own responsiveness. */
async function measure(url: string, entryIndex: number) {
  const fetched = performance.now();
  const bytes = await (await fetch(url)).arrayBuffer();
  const downloaded = performance.now();
  const client = new LocalArchiveClient();
  // The longest gap between two timer ticks on the page while the worker works: a frozen page would show it.
  let last = performance.now();
  let longest = 0;
  const ticker = setInterval(() => {
    const now = performance.now();
    longest = Math.max(longest, now - last);
    last = now;
  }, 10);
  const size = bytes.byteLength;
  const started = performance.now();
  const opened = await client.open({ id: 'perf', name: 'perf.zip', bytes, pinned: [] });
  const indexed = performance.now();
  const read = await client.download('perf', entryIndex);
  const extracted = performance.now();
  const prefix = await client.read('perf', entryIndex, 'text', 0);
  const previewed = performance.now();
  const stats = await client.stats();
  clearInterval(ticker);
  client.dispose();
  return {
    sizeBytes: size,
    entries: opened.index.entries.length,
    downloadMs: downloaded - fetched,
    indexMs: indexed - started,
    extractMs: extracted - indexed,
    extractedBytes: read.data.length,
    textPreviewMs: previewed - extracted,
    textPreviewBytes: prefix.bytes.length,
    retainedBytes: stats.retainedBytes,
    longestMainThreadGapMs: longest,
  };
}

(window as unknown as { emucatHarness: unknown }).emucatHarness = { measure };
Object.assign(window, { LocalMediaRepository });

const root = createRoot(document.getElementById('root') as HTMLElement);
if (params.has('deviceFixture')) {
  const launch = keyboardFixture('us84', false);
  launch.definition.components.push(
    {
      id: 'isa-audio',
      type: 'soundblaster',
      model: 'sb2',
      port: 0x220,
      irq: 7,
      dma: 1,
      sourcePath: launch.definition.source.root,
    },
    {
      id: 'cdrom',
      type: 'atapi',
      interface: 'secondary-pio',
      drive: { index: 0, model: 'pcx86-cdrom', empty: 'no-medium' },
      sourcePath: launch.definition.source.root,
    },
  );
  const library = mediaBrowserFixture(SHA, SHA);
  for (const { disk } of library) {
    if (disk.format === 'iso') {
      disk.availability = 'Available';
      disk.opticalMountable = true;
    }
  }
  root.render(
    <Workbench
      vm={launch.vm}
      launch={launch}
      library={{
        members: library,
        reference: null,
        readDisk: () => Promise.reject(new Error('Visual fixture')),
      }}
      exit={() => {
        throw new Error('The device visual fixture must stay open.');
      }}
    />,
  );
} else if (params.has('keyboardFixture')) {
  const launch = keyboardFixture(params.get('keyboardFixture'), params.get('vm') === 'b');
  root.render(
    <StrictMode>
      <Workbench
        vm={launch.vm}
        launch={launch}
        library={{
          members: [],
          reference: null,
          readDisk: () => Promise.reject(new Error('No media in the keyboard visual fixture')),
        }}
        exit={() => {
          throw new Error('The keyboard harness must not leave the Workbench.');
        }}
      />
    </StrictMode>,
  );
} else if (params.has('localMedia') || params.has('mediaBrowser')) {
  const pilot = params.has('mediaBrowser');
  const original = new Uint8Array(368_640).fill(0x31).buffer;
  const highDensity = new Uint8Array(1200 * 1024).fill(0x31).buffer;
  void Promise.all([mediaDigest(original), mediaDigest(highDensity)]).then(
    ([sha256, largeDigest]) => {
      const anotherVm = params.get('localMedia') === 'other';
      const runtimeUrl = params.get('abi2Runtime');
      const bios = params.get('biosSha256');
      const font = params.get('fontSha256');
      const launch: DynamicBrowserLaunch = {
        storageIdentity: {
          deploymentId: '4c2b16ac-930a-458a-83e4-7cb5157fe8fb',
          vmId: anotherVm
            ? '38a82540-1bef-41f3-9384-d1da7d843514'
            : 'fde663e8-0a0a-4345-af70-a982f24fe9ef',
        },
        runtime: {
          url: runtimeUrl ?? 'https://unused.invalid/runtime.html',
          protocol: 2,
          adapter: 2,
        },
        machine: 'ibm-at-5170-rev3-cga',
        engineVersion: '2.30',
        title: pilot ? 'COMPAQ Media Browser demonstration' : 'Disposable IBM AT fixture',
        qualification: 'validated',
        cpu: 286,
        cpuHz: 8_000_000,
        conventionalBytes: 655_360,
        extendedBytes: 0,
        video: 'CGA',
        floppyBays: [pilot ? [360] : [360, 1200], pilot ? [1200] : [360, 1200]],
        disk: null,
        assets:
          runtimeUrl && bios && font
            ? { bios: { size: 65_536, sha256: bios }, font: { size: 8192, sha256: font } }
            : { bios: { size: 2, sha256 }, font: { size: 2, sha256 } },
      };
      const member: CollectionMember = {
        id: 'synthetic-source',
        disk: {
          id: 'synthetic-source',
          label: 'Synthetic original',
          filename: 'original.img',
          format: 'raw',
          capacity: 360,
          chs: [40, 2, 9, 512],
          geometry: '40 × 2 × 9 × 512',
          size: original.byteLength,
          sha256,
          availability: 'Available',
        },
        collection: null,
      };
      const members = pilot ? mediaBrowserFixture(sha256, largeDigest) : [member];
      Object.assign(window, { originalDigest: () => mediaDigest(original) });
      root.render(
        <StrictMode>
          <Workbench
            vm={{
              emulatorType: 'pcjs',
              vmName: pilot
                ? 'COMPAQ Media Browser'
                : anotherVm
                  ? 'Another Disposable VM'
                  : 'Disposable',
            }}
            launch={launch}
            accountId="6ca10794-ca89-4ce2-8dcd-52f2198cb371"
            library={{
              members,
              reference: null,
              readDisk: async (disk) =>
                (disk.size === highDensity.byteLength ? highDensity : original).slice(0),
            }}
            exit={() => {
              throw new Error('The library harness must not leave the Workbench.');
            }}
          />
        </StrictMode>,
      );
    },
  );
} else {
  root.render(
    <StrictMode>
      <Harness />
    </StrictMode>,
  );
}
