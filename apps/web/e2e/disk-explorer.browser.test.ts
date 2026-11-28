/**
 * Disk Image Explorer (decision 0062) in a real browser: the production bundle of Archive Explorer, served as nginx
 * serves it, against a stand-in for the archive and disk routes of the API. It shows what jsdom cannot: the disk,
 * partition and guest rows work with a real layout, keyboard and focus; previews, the hex view and a download of a
 * guest file go through the real viewers; refusals are shown in words; a request still running when the dialog
 * closes is abandoned; and nothing is fetched from elsewhere, logged as an error, kept in the browser, or downloaded
 * whole. The real decoders are covered by the API's tests and, through a real browser, by `disk.e2e.test.ts`.
 *
 * Run with `pnpm --filter @emucat/web test:browser`.
 */
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startServer, type HarnessServer } from './server';
import { runVite } from './vite-build';

const WEB = fileURLToPath(new URL('..', import.meta.url));
const DIST = join(WEB, 'e2e', 'dist');
const VERSION = '018f47a0-7c2b-4f7e-9a3d-1b2c3d4e8010';
const SHA = 'a'.repeat(64);
const ARCHIVE = `/admin/vms/86box/DOS622/versions/${VERSION}/archive`;
const DISK = `${ARCHIVE}/disk`;
const README = 'EmuCat disk fixture.\r\nThis file is plain text.\r\n';
const BINARY = Uint8Array.from({ length: 4096 }, (_, index) => (index * 7) & 0xff);

const entry = (path: string, sizeBytes: number) => ({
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
  entry('hdd0.img', 33_554_432),
  entry('new.vhdx', 4_194_304),
  entry('big.img', 17_825_792),
  entry('broken.qcow2', 1_048_576),
  entry('slow.vdi', 8_388_608),
];

const partition = {
  id: 'p1',
  number: 1,
  kind: 'primary',
  typeLabel: '0x06 FAT16',
  name: null,
  bootable: true,
  startSector: 2048,
  sectorCount: 63_488,
  startBytes: 1_048_576,
  sizeBytes: 32_505_856,
  filesystem: {
    type: 'fat16',
    status: 'supported',
    reason: null,
    label: 'EMUCAT',
    facts: [{ label: 'Cluster size', value: '2 KiB' }],
  },
  warnings: [],
};
const diskSummary = (path: string) => ({
  entry: { view: 'logical', path, name: path, sizeBytes: 33_554_432, source: 'zip-stored' },
  disk: {
    format: 'raw',
    label: 'Raw sector image',
    virtualSizeBytes: 33_554_432,
    sectorSize: 512,
    facts: [],
  },
  scheme: 'mbr',
  schemeFacts: [{ label: 'Disk signature', value: '0x0E1CA700' }],
  partitions: [partition],
  warnings: [],
  integrity: 'selective',
});
const guest = (name: string, type: 'file' | 'directory', sizeBytes: number | null) => ({
  name,
  type,
  sizeBytes,
  sizeExact: true,
  modifiedAt: '2001-02-03T04:05:06',
  createdAt: null,
  accessedAt: null,
  attributes: [],
  shortName: null,
  readable: true,
  unsupported: null,
});
const LISTINGS: Record<string, ReturnType<typeof guest>[]> = {
  '[]': [
    guest('DOCS', 'directory', null),
    guest('README.TXT', 'file', README.length),
    guest('KERNEL.SYS', 'file', BINARY.length),
  ],
  '["DOCS"]': [guest('NOTES.MD', 'file', 41)],
};

let server: HarnessServer;
let browser: Browser;
const externalRequests: string[] = [];
const consoleErrors: string[] = [];
let releaseSlow: () => void = () => undefined;

const error = (status: number, code: string) =>
  Response.json({ error: { code, message: 'Server words.', requestId: 'harness' } }, { status });

const bytes = (data: Uint8Array, integrity: string, offset = 0, total = data.length) =>
  new Response(data as BodyInit, {
    headers: {
      'content-type': 'application/octet-stream',
      'x-emucat-preview-offset': String(offset),
      'x-emucat-preview-length': String(data.length),
      'x-emucat-entry-size': String(total),
      'x-emucat-preview-truncated': String(offset + data.length < total),
      'x-emucat-preview-integrity': integrity,
    },
  });

function details(request: { query: URLSearchParams }) {
  const path = JSON.parse(request.query.get('guestPath') ?? '[]') as string[];
  const name = path.at(-1) as string;
  const binary = name === 'KERNEL.SYS';
  return {
    view: 'logical',
    entry: { ...entry(path.join('/'), binary ? BINARY.length : README.length), sha256: null },
    compression: 'stored',
    crc32: null,
    manifestSha256: null,
    detected: binary
      ? { kind: 'binary', format: 'binary', language: null, encoding: null }
      : {
          kind: 'text',
          format: 'text',
          language: null,
          encoding: { name: 'cp437', confidence: 'heuristic' },
        },
    modes: binary ? ['hex'] : ['text', 'hex'],
    unavailable: {},
    hex: { seekable: true, maxOffset: BINARY.length - 1, windowBytes: 65_536 },
    download: { allowed: true, maxBytes: 104_857_600 },
    limits: {
      textBytes: 262_144,
      imageBytes: 20_971_520,
      pdfBytes: 26_214_400,
      imagePixels: 16_777_216,
    },
    guest: {
      partition: 'p1',
      path,
      filesystem: 'fat16',
      entry: guest(name, 'file', binary ? BINARY.length : README.length),
      facts: [{ label: 'First cluster', value: '3' }],
    },
  };
}

async function newPage(theme: 'light' | 'dark' = 'light'): Promise<Page> {
  const context = await browser.newContext({ acceptDownloads: true, colorScheme: theme });
  const page = await context.newPage();
  page.on('request', (request) => {
    if (!request.url().startsWith(server.url) && !request.url().startsWith('blob:')) {
      externalRequests.push(request.url());
    }
  });
  page.on('console', (message) => {
    // The refusals below are 4xx answers, which a browser logs as failed loads; nothing else may be logged.
    if (message.type() === 'error' && !/status of 4\d\d/u.test(message.text())) {
      consoleErrors.push(message.text());
    }
  });
  page.on('pageerror', (failure) => consoleErrors.push(String(failure)));
  await page.goto(`${server.url}/index.html?theme=${theme}`);
  await page.getByRole('tree', { name: 'Archive files' }).waitFor();
  return page;
}

const row = (page: Page, name: string | RegExp) =>
  page.getByRole('treeitem', { name, exact: typeof name === 'string' });

async function expand(page: Page, name: string | RegExp) {
  await row(page, name).focus();
  await row(page, name).press('ArrowRight');
}

beforeAll(async () => {
  runVite(['build', '--config', 'e2e/vite.config.ts', '--logLevel', 'warn']);
  server = await startServer(DIST);
  server.routes.set(`GET ${ARCHIVE}`, () => ({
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
      repositoryName: 'My Storage',
      sizeBytes: 70_000_000,
      sha256: SHA,
    },
    complete: true,
    manifest: {
      manifestVersion: 1,
      vmName: 'DOS622',
      fileCount: 5,
      directoryCount: 0,
      totalUncompressedBytes: 70_000_000,
      sha256: SHA,
      matchesRegistration: true,
    },
    physical: {
      entryCount: 6,
      fileCount: 6,
      directoryCount: 0,
      compressedBytes: 60_000_000,
      uncompressedBytes: 70_000_000,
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
  server.routes.set(`GET ${DISK}`, async (request) => {
    const path = request.query.get('path') ?? '';
    if (path === 'new.vhdx') return error(422, 'disk_format_unsupported');
    if (path === 'big.img') return error(422, 'disk_deflated_too_large');
    if (path === 'broken.qcow2') return error(422, 'disk_malformed');
    if (path === 'slow.vdi') {
      await new Promise<void>((resolve) => {
        releaseSlow = resolve;
      });
      return error(503, 'disk_busy');
    }
    return diskSummary(path);
  });
  server.routes.set(`GET ${DISK}/entries`, (request) => {
    const key = request.query.get('guestPath') ?? '[]';
    const entries = LISTINGS[key] ?? [];
    return {
      partition: 'p1',
      path: JSON.parse(key),
      entries,
      total: entries.length,
      nextOffset: null,
      volume: { type: 'fat16', label: 'EMUCAT', facts: [{ label: 'FAT copies', value: '2' }] },
    };
  });
  server.routes.set(`GET ${DISK}/entry`, details);
  server.routes.set(`GET ${DISK}/entry/preview`, (request) => {
    const path = request.query.get('guestPath') ?? '';
    if (path.includes('KERNEL.SYS')) {
      const offset = Number(request.query.get('offset') ?? 0);
      return bytes(BINARY.subarray(offset), 'partial', offset, BINARY.length);
    }
    if (path.includes('NOTES.MD'))
      return bytes(new TextEncoder().encode('# Notes\n\nInside DOCS.\n'), 'complete');
    return bytes(new TextEncoder().encode(README), 'complete');
  });
  server.routes.set(`GET ${DISK}/entry/download`, () =>
    bytes(new TextEncoder().encode(README), 'complete'),
  );
  browser = await chromium
    .launch(
      process.env.EMUCAT_BROWSER_PATH
        ? { executablePath: process.env.EMUCAT_BROWSER_PATH, headless: true }
        : { channel: 'msedge', headless: true },
    )
    .catch(() => chromium.launch({ channel: 'chrome', headless: true }));
}, 180_000);

afterAll(async () => {
  releaseSlow();
  await browser?.close();
  await server?.close();
});

describe('Disk Image Explorer in a browser', () => {
  it('expands a disk, a partition and a folder, previews text and bytes, and downloads a guest file', async () => {
    const page = await newPage();
    await expand(page, 'hdd0.img, disk image');
    await row(page, 'Partition 1 · FAT16 · “EMUCAT”, 31.0 MiB').waitFor();
    await expand(page, /^Partition 1 · FAT16/);
    await expand(page, 'DOCS, directory');
    await row(page, 'NOTES.MD').click();
    await page.getByRole('region', { name: 'File NOTES.MD' }).waitFor();

    await row(page, 'README.TXT').click();
    const contents = page.getByLabel('Contents of README.TXT');
    await expect.poll(() => contents.textContent()).toContain('EmuCat disk fixture.');
    await page.getByText(/A guest filesystem records no checksum, so it is not verified/).waitFor();

    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: 'Download file' }).click(),
    ]);
    expect(download.suggestedFilename()).toBe('README.TXT');
    const { readFileSync } = await import('node:fs');
    expect(readFileSync(await download.path()).toString('latin1')).toBe(README);

    await row(page, 'KERNEL.SYS').click();
    const hex = page.getByLabel('Hexadecimal bytes');
    await expect.poll(() => hex.textContent()).toMatch(/00 07 0e 15/u);

    await page.getByRole('button', { name: 'File information' }).click();
    const info = page.getByRole('dialog', { name: 'KERNEL.SYS' });
    await expect
      .poll(() => info.textContent())
      .toMatch(/First cluster[\s\S]*FAT copies[\s\S]*0x06 FAT16/u);
    await page.keyboard.press('Escape');

    // No disk image was downloaded, whole or in part, by the browser: only guest files were read.
    expect(
      server.requests.some((request) => request.path.endsWith('/archive/entry/download')),
    ).toBe(false);
    expect(server.requests.some((request) => request.path.endsWith('/archive/entry/preview'))).toBe(
      false,
    );
    await page.context().close();
  });

  it('shows why an unsupported, a too-large and a malformed disk cannot be browsed, and recovers', async () => {
    const page = await newPage('dark');
    await expand(page, 'new.vhdx, disk image');
    await page.getByText(/This disk image format is not supported yet/).waitFor();
    await expand(page, 'big.img, disk image');
    await page
      .getByText(/inflate|deflated|memory/i)
      .first()
      .waitFor();
    await expand(page, 'broken.qcow2, disk image');
    await expect.poll(() => page.locator('.archive-tree-status.text-danger').count()).toBe(3);
    expect(await page.getByText('Server words.').count()).toBe(0);
    // A refusal is final: no retry is offered for it.
    expect(await page.getByRole('treeitem', { name: /Try reading/ }).count()).toBe(0);
    // And the dialog goes on working.
    await expand(page, 'hdd0.img, disk image');
    await row(page, /^Partition 1 · FAT16/).waitFor();
    await page.context().close();
  });

  it('abandons a disk request still running when the dialog closes, and stores nothing', async () => {
    const page = await newPage();
    const abandoned: string[] = [];
    page.on('requestfailed', (request) => {
      if (request.url().includes('/archive/disk?'))
        abandoned.push(request.failure()?.errorText ?? '');
    });
    await expand(page, 'slow.vdi, disk image');
    await page.getByText('Reading the disk in slow.vdi…').waitFor();
    await page.getByRole('button', { name: 'Close' }).click();
    await page.getByRole('button', { name: 'Open Archive Explorer' }).waitFor();
    // The browser gave the request up when the dialog closed; the server's answer, sent later, is never read.
    await expect.poll(() => abandoned).toEqual(['net::ERR_ABORTED']);
    releaseSlow();
    const stored = await page.evaluate(async () => ({
      local: Object.keys(localStorage).filter((key) => !key.startsWith('emucat.')),
      session: Object.keys(sessionStorage),
      databases: (await indexedDB.databases?.())?.length ?? 0,
      caches: (await caches.keys()).length,
    }));
    expect(stored).toEqual({ local: [], session: [], databases: 0, caches: 0 });
    await page.context().close();
    expect(externalRequests).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });
});
