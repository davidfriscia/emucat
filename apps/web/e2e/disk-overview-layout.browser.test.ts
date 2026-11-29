/**
 * The Disk overview's layout in a real browser (M4): its partition table never has a scrollbar of its own, whatever
 * the disk, the panel's width, the tree's width or the theme. When the overview is taller than its panel, it scrolls
 * once, as a whole, on its own scroll container; the table is never squeezed into a box of its own. Asserted on the
 * real geometry (`scrollWidth`/`clientWidth`, `scrollHeight`/`clientHeight`) of the production bundle, served as nginx
 * serves it. Screenshots, when `EMUCAT_BROWSER_SCREENSHOTS` names a directory, are written there and never committed.
 *
 * Run with `pnpm --filter @emucat/web test:browser`.
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startServer, type HarnessServer } from './server';
import { runVite } from './vite-build';

const WEB = fileURLToPath(new URL('..', import.meta.url));
const DIST = join(WEB, 'e2e', 'dist');
// The harness page opens this version of this VM (`harness/harness.tsx`).
const VERSION = '018f47a0-7c2b-4f7e-9a3d-1b2c3d4e8010';
const SHA = 'b'.repeat(64);
const ARCHIVE = `/admin/vms/86box/DOS622/versions/${VERSION}/archive`;
const DISK = `${ARCHIVE}/disk`;
const GiB = 1024 ** 3;
const MiB = 1024 ** 2;
const SHOTS = process.env.EMUCAT_BROWSER_SCREENSHOTS;

const fileEntry = (path: string, sizeBytes: number, compressed: number | null = null) => ({
  name: path,
  path,
  type: 'file',
  sizeBytes,
  compressedSizeBytes: compressed,
  method: compressed === null ? 'stored' : 'deflated',
  sha256: SHA,
  modifiedAt: null,
  childCount: null,
});

/** The images of this harness: what Mars showed (`nt40.qcow2.img`), and harder cases. */
const IMAGES = {
  'nt40.qcow2.img': {
    size: 2 * GiB,
    compressed: 700 * MiB,
    partitions: 1,
    label: 'NT40',
    source: 'zip-deflated-seekable',
  },
  'nt40-legacy.qcow2.img': {
    size: 2 * GiB,
    compressed: 700 * MiB,
    partitions: 1,
    label: 'NT40',
    source: 'zip-deflated-index',
  },
  'stored.img': {
    size: 2 * GiB,
    compressed: null,
    partitions: 1,
    label: 'NT40',
    source: 'zip-stored',
  },
  'many.img': {
    size: 64 * GiB,
    compressed: null,
    partitions: 12,
    label: 'A VOLUME LABEL',
    source: 'zip-stored',
  },
  'long.img': {
    size: 4 * GiB,
    compressed: 900 * MiB,
    partitions: 3,
    label: 'AVERYLONGVOLUMELABELWITHOUTANYSPACESATALL_0123456789',
    source: 'zip-deflated-seekable',
  },
} as const;
type ImageName = keyof typeof IMAGES;
const ROOT = Object.entries(IMAGES).map(([name, image]) =>
  fileEntry(name, image.size, image.compressed),
);

function partitionsOf(name: ImageName) {
  const image = IMAGES[name];
  // Whole sectors: the client checks a summary against its contract.
  const each = Math.floor(image.size / (image.partitions + 1) / 512) * 512;
  return Array.from({ length: image.partitions }, (_, index) => ({
    id: `p${index + 1}`,
    number: index + 1,
    kind: index < 3 ? 'primary' : 'logical',
    typeLabel: index % 2 === 0 ? '0x07 NTFS or exFAT or HPFS' : '0x0C FAT32 with LBA addressing',
    name: null,
    bootable: index === 0,
    startSector: 63 + index * (each / 512),
    sectorCount: each / 512,
    startBytes: 63 * 512 + index * each,
    sizeBytes: each,
    filesystem: {
      type: index % 2 === 0 ? 'ntfs' : 'fat32',
      status: 'supported',
      reason: null,
      label: `${image.label}${image.partitions > 1 ? `_${index + 1}` : ''}`,
      facts: [{ label: 'Cluster size', value: '4 KiB' }],
    },
    warnings: [],
  }));
}

function summaryOf(name: ImageName) {
  const image = IMAGES[name];
  const seekable = image.source === 'zip-deflated-seekable';
  return {
    entry: {
      view: 'logical',
      path: name,
      name,
      sizeBytes: image.size,
      source: image.source,
      seekIndex: seekable
        ? {
            version: 1,
            intervalBytes: 4 * MiB,
            restartPoints: image.size / (4 * MiB) - 1,
            bytes: 1_400,
          }
        : null,
    },
    disk: {
      format: 'qcow2',
      label: 'QEMU copy-on-write v3',
      virtualSizeBytes: image.size,
      sectorSize: 512,
      facts: [
        { label: 'Format', value: 'QEMU copy-on-write v3' },
        { label: 'Cluster size', value: '64 KiB' },
        { label: 'Allocated clusters', value: '11,264 of 32,768' },
        { label: 'Compression', value: 'zlib' },
        { label: 'Backing file', value: 'None' },
      ],
    },
    scheme: 'mbr',
    schemeFacts: [{ label: 'Disk signature', value: '0x4E543430' }],
    partitions: partitionsOf(name),
    warnings: [],
    integrity:
      image.source === 'zip-deflated-index' ? 'entry-crc' : seekable ? 'segments' : 'selective',
  };
}

let server: HarnessServer;
let browser: Browser;
const consoleErrors: string[] = [];

/** Every element under the file pane that shows a scrollbar now, and which. */
async function scrollers(page: Page) {
  return page.evaluate(() => {
    const pane = document.querySelector('.archive-file-pane');
    if (!pane) throw new Error('no file pane');
    const found: Array<{ element: string; x: boolean; y: boolean }> = [];
    for (const element of [pane, ...pane.querySelectorAll('*')] as HTMLElement[]) {
      const style = getComputedStyle(element);
      const scrolls = (overflow: string) => overflow === 'auto' || overflow === 'scroll';
      const x = scrolls(style.overflowX) && element.scrollWidth > element.clientWidth;
      const y = scrolls(style.overflowY) && element.scrollHeight > element.clientHeight;
      if (x || y) {
        const classes = [...element.classList].join('.');
        found.push({
          element: `${element.tagName.toLowerCase()}${classes ? `.${classes}` : ''}`,
          x,
          y,
        });
      }
    }
    return found;
  });
}

/** The partition table's own box and contents, and whether any of the overview is cut off. */
async function tableGeometry(page: Page) {
  return page.evaluate(() => {
    const table = document.querySelector(
      '.disk-overview table.disk-partitions',
    ) as HTMLElement | null;
    if (!table) throw new Error('no partition table');
    const box = table.parentElement as HTMLElement;
    const overview = document.querySelector('.disk-overview') as HTMLElement;
    const preview = overview.parentElement as HTMLElement;
    const status = document.querySelector('.archive-file-pane .archive-status-bar');
    // Whatever reaches outside the table's box, laid out even when unseen (a hidden tooltip, for one): what makes it scroll.
    const edge = box.getBoundingClientRect();
    const outside = ([...box.querySelectorAll('*')] as HTMLElement[])
      .filter((element) => {
        const rect = element.getBoundingClientRect();
        if (rect.width === 0 && rect.height === 0) return false;
        return rect.right > edge.right + 0.5 || rect.bottom > edge.bottom + 0.5;
      })
      .map((element) => `${element.tagName.toLowerCase()}.${[...element.classList].join('.')}`);
    return {
      outside,
      boxWidth: box.clientWidth,
      boxScrollWidth: box.scrollWidth,
      boxHeight: box.clientHeight,
      boxScrollHeight: box.scrollHeight,
      tableHeight: Math.round(table.getBoundingClientRect().height),
      // Content taller than a box that does not scroll: drawn past it, over what follows.
      overviewClipped:
        overview.scrollHeight > overview.clientHeight + 1 &&
        getComputedStyle(overview).overflowY === 'visible',
      previewSpills:
        preview.scrollHeight > preview.clientHeight + 1 &&
        getComputedStyle(preview).overflowY === 'visible',
      overlapsStatus: status
        ? overview.getBoundingClientRect().bottom > status.getBoundingClientRect().top + 0.5
        : false,
    };
  });
}

async function openOverview(page: Page, name: ImageName) {
  // Narrow, one panel shows at a time: back to the files first when a file is open.
  const back = page.getByRole('button', { name: 'Back to files' });
  if (await back.isVisible()) await back.click();
  await page.getByRole('treeitem', { name: `${name}, disk image`, exact: true }).click();
  await page.getByRole('region', { name: `Disk image ${name}` }).waitFor();
  await page.locator('.disk-overview table.disk-partitions').waitFor();
}

async function newPage(
  theme: 'light' | 'dark',
  viewport: { width: number; height: number },
): Promise<Page> {
  const context = await browser.newContext({ colorScheme: theme, viewport });
  const page = await context.newPage();
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  page.on('pageerror', (failure) => consoleErrors.push(String(failure)));
  await page.goto(`${server.url}/index.html?theme=${theme}`);
  await page.getByRole('tree', { name: 'Archive files' }).waitFor();
  return page;
}

async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: join(SHOTS, `${name}.png`) });
}

/** What every case must hold: no scrollbar on the table, nothing cut off, at most one scroller in the panel. */
async function expectClean(page: Page, label: string) {
  const geometry = await tableGeometry(page);
  const found = await scrollers(page);
  expect(geometry.outside, `${label}: nothing reaches outside the table's box`).toEqual([]);
  expect({ label, geometry, found }).toMatchObject({
    geometry: {
      boxScrollWidth: geometry.boxWidth,
      boxScrollHeight: geometry.boxHeight,
      overviewClipped: false,
      previewSpills: false,
      overlapsStatus: false,
    },
  });
  expect(
    found.filter((item) => item.x),
    `${label}: no horizontal scrollbar`,
  ).toEqual([]);
  expect(
    found.filter((item) => item.element.includes('table-responsive')),
    label,
  ).toEqual([]);
  expect(found.length, `${label}: ${JSON.stringify(found)}`).toBeLessThanOrEqual(1);
  // The table is shown whole: its box is as tall as it.
  expect(Math.abs(geometry.boxHeight - geometry.tableHeight), label).toBeLessThanOrEqual(1);
}

beforeAll(async () => {
  runVite(['build', '--config', 'e2e/vite.config.ts', '--logLevel', 'warn']);
  server = await startServer(DIST);
  server.routes.set(`GET ${ARCHIVE}`, () => ({
    vm: { emulatorType: '86box', vmName: 'DOS622', title: 'Windows NT 4.0' },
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
      repositoryName: 'Mars',
      sizeBytes: 3 * GiB,
      sha256: SHA,
    },
    complete: true,
    manifest: {
      manifestVersion: 1,
      vmName: 'DOS622',
      fileCount: ROOT.length,
      directoryCount: 0,
      totalUncompressedBytes: 70 * GiB,
      sha256: SHA,
      matchesRegistration: true,
    },
    physical: {
      entryCount: ROOT.length + 1,
      fileCount: ROOT.length + 1,
      directoryCount: 0,
      compressedBytes: 3 * GiB,
      uncompressedBytes: 70 * GiB,
    },
    views: ['logical'],
    warnings: [],
  }));
  server.routes.set(`GET ${ARCHIVE}/entries`, () => ({
    view: 'logical',
    path: '',
    q: null,
    entries: ROOT,
    total: ROOT.length,
    nextOffset: null,
  }));
  server.routes.set(`GET ${ARCHIVE}/entry`, (request) => {
    const path = request.query.get('path') as ImageName;
    const image = IMAGES[path];
    return {
      view: 'logical',
      entry: fileEntry(path, image.size, image.compressed),
      compression: image.compressed === null ? 'stored' : 'deflated',
      crc32: '1234abcd',
      manifestSha256: SHA,
      detected: { kind: 'binary', format: 'binary', language: null, encoding: null },
      modes: ['hex'],
      unavailable: {},
      hex: { seekable: true, maxOffset: 1_048_575, windowBytes: 65_536 },
      download: { allowed: false, maxBytes: 104_857_600 },
      limits: {
        textBytes: 262_144,
        imageBytes: 20_971_520,
        pdfBytes: 26_214_400,
        imagePixels: 16_777_216,
      },
    };
  });
  server.routes.set(`GET ${ARCHIVE}/entry/preview`, (request) => {
    const offset = Number(request.query.get('offset') ?? 0);
    const data = new Uint8Array(4096);
    return new Response(data as BodyInit, {
      headers: {
        'content-type': 'application/octet-stream',
        'x-emucat-preview-offset': String(offset),
        'x-emucat-preview-length': String(data.length),
        'x-emucat-entry-size': String(1_048_576),
        'x-emucat-preview-truncated': 'true',
        'x-emucat-preview-integrity': 'partial',
      },
    });
  });
  server.routes.set(`GET ${DISK}`, (request) => summaryOf(request.query.get('path') as ImageName));
  browser = await chromium
    .launch(
      process.env.EMUCAT_BROWSER_PATH
        ? { executablePath: process.env.EMUCAT_BROWSER_PATH, headless: true }
        : { channel: 'msedge', headless: true },
    )
    .catch(() => chromium.launch({ channel: 'chrome', headless: true }));
}, 180_000);

afterAll(async () => {
  await browser?.close();
  await server?.close();
});

const VIEWPORTS = [
  { width: 1440, height: 900 },
  { width: 1280, height: 720 },
  { width: 1024, height: 640 },
  { width: 800, height: 600 },
  // Narrow: one panel at a time, and the dialog scrolls as a whole.
  { width: 700, height: 700 },
];

describe('Disk overview layout in a browser', () => {
  for (const theme of ['light', 'dark'] as const) {
    it(`never gives the partition table a scrollbar of its own (${theme})`, async () => {
      for (const viewport of VIEWPORTS) {
        const page = await newPage(theme, viewport);
        for (const name of Object.keys(IMAGES) as ImageName[]) {
          await openOverview(page, name);
          const label = `${theme} ${viewport.width}x${viewport.height} ${name}`;
          await shot(page, label.replaceAll(' ', '-'));
          await expectClean(page, label);
        }
        await page.context().close();
      }
    }, 240_000);
  }

  it('stays clean when the tree is widened and narrowed, and after Hex and back', async () => {
    const page = await newPage('light', { width: 1280, height: 720 });
    await openOverview(page, 'nt40.qcow2.img');
    const splitter = page.getByRole('separator', { name: 'Resize the file list' });
    for (const delta of [260, -160, -100]) {
      await splitter.focus();
      const box = await splitter.boundingBox();
      if (!box) throw new Error('no splitter');
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width / 2 + delta, box.y + box.height / 2, { steps: 4 });
      await page.mouse.up();
      await expectClean(page, `tree moved ${delta}`);
    }
    await shot(page, 'tree-resized');
    await page.getByRole('button', { name: 'Hex view' }).click();
    await page.getByLabel('Hexadecimal bytes').waitFor();
    await page.getByRole('button', { name: 'Disk overview' }).click();
    await page.locator('.disk-overview table.disk-partitions').waitFor();
    await expectClean(page, 'after Hex');
    await page.context().close();
  }, 120_000);

  it('says how a seekable image is read and checked, without a build time', async () => {
    const page = await newPage('light', { width: 1280, height: 720 });
    await openOverview(page, 'nt40.qcow2.img');
    const facts = page.getByLabel('Disk image', { exact: true });
    await expect.poll(() => facts.textContent()).toContain('Seekable Deflate');
    const text = (await facts.textContent()) ?? '';
    expect(text).toContain('ESI v1, 511 restart points every 4 MiB');
    expect(text).toContain('Each segment read decoded completely');
    expect(text).not.toContain('The whole image matched its CRC-32');
    expect(text).not.toMatch(/built in/u);
    await openOverview(page, 'stored.img');
    await expect.poll(() => facts.textContent()).toContain('Direct random access');
    expect(await facts.textContent()).not.toContain('Seek index');
    await page.context().close();
    expect(consoleErrors).toEqual([]);
  }, 60_000);
});
