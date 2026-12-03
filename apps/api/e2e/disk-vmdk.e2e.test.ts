/**
 * VMDK disk images (M5, decision 0066) end to end, in a real browser: an administrator opens the Archive Explorer of
 * a VirtualBox OVA (physical view, the VMDK read in place as a TAR member) and of an 86Box ZIP holding a Monolithic
 * Sparse (Stored) and a front-indexed Stream Optimized (Deflated) VMDK, sees each disk's VMDK facts on its Disk
 * overview, browses its FAT16 partition, previews, inspects and downloads a guest file, switches between disks,
 * closes and reopens the dialog, and leaves no repository connection or handle open.
 *
 * Every VMDK is made from the public RAW test disk (`test/fixtures/disk/fat16-mbr.img`, made by independent tools),
 * so the expected guest bytes are those tools' bytes, never this decoder's.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { chromium, type Browser, type Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_DISK_POLICY } from '../src/disk/policy.js';
import { ADMIN_PASSWORD, insertVm } from '../test/browser-app.js';
import { closeServers, serverWorld, type ServerWorld } from '../test/server-world.js';
import { closeWorlds } from '../test/version-world.js';
import { vmdkFixture } from '../test/vmdk-fixture.js';
import { buildTar, buildZip, manifestFor } from '../test/zip-builder.js';
import { captureFailures, recordBrowser } from './artifacts.js';

const WEB_DIRECTORY = fileURLToPath(new URL('../../web/', import.meta.url));
const FIXTURES = new URL('../test/fixtures/disk/', import.meta.url);
const image = (name: string) => gunzipSync(readFileSync(new URL(`${name}.gz`, FIXTURES)));
const README = 'EmuCat disk fixture.\r\nThis file is plain text.\r\n';
const LONG = 180_000;
const RAW = image('fat16-mbr.img');

let w: ServerWorld;
let browser: Browser | undefined;
let page: Page;
let webPort = 0;
const running: ChildProcess[] = [];
const requests: string[] = [];
const consoleErrors: string[] = [];
const webUrl = (path: string) => `http://127.0.0.1:${webPort}${path}`;

async function waitFor(check: () => Promise<boolean> | boolean, what: string, timeoutMs: number) {
  const end = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

const dialog = () => page.getByRole('dialog', { name: 'Archive Explorer' });
async function treeitem(name: string | RegExp) {
  const item = dialog().getByRole('treeitem', { name, exact: typeof name === 'string' });
  await item.first().waitFor();
  return item.first();
}
async function expand(name: string | RegExp) {
  const item = await treeitem(name);
  await item.focus();
  await page.keyboard.press('ArrowRight');
  await page.waitForFunction(
    (element) => element?.getAttribute('aria-expanded') === 'true',
    await item.elementHandle(),
  );
}
async function openExplorer(emulatorType: string, vmName: string) {
  if (await dialog().count()) {
    await dialog().getByRole('button', { name: 'Close' }).click();
    await dialog().waitFor({ state: 'detached' });
  }
  await page.goto(webUrl(`/admin/vms/${emulatorType}/${vmName}/versions`));
  await page.getByRole('button', { name: 'View the archive contents of Master' }).click();
  await dialog().waitFor();
}

/** Opens a VMDK's Disk overview from its row and checks the facts the decoder reports. */
async function overview(name: string, facts: RegExp[]) {
  await (await treeitem(new RegExp(`^${name.replace(/\./g, '\\.')}, disk image`))).click();
  const disk = page.getByRole('region', { name: `Disk image ${name}` });
  await disk.getByRole('table').waitFor({ timeout: LONG });
  const text = await disk.getByLabel('Disk image', { exact: true }).innerText();
  expect(text).toMatch(/VMDK/);
  for (const fact of facts) expect(text).toMatch(fact);
  // The virtual capacity shown is the RAW disk's own size, every VMDK here being made from it (M5.1, M5-08).
  expect(text).toMatch(
    new RegExp(
      `Capacity\\s+[\\d.]+ (?:KiB|MiB|GiB) \\(${RAW.length.toLocaleString('en')} bytes\\)`,
    ),
  );
  expect(await disk.getByRole('table').innerText()).toMatch(/FAT16[\s\S]*Browsable, read-only/);
  return disk;
}

/** Browses the disk's partition 1 from its overview, previews README.TXT and checks where it is. */
async function browseReadme(disk: string) {
  const region = page.getByRole('region', { name: `Disk image ${disk}` });
  await region.getByRole('button', { name: 'Browse Partition 1' }).click();
  await treeitem('DOCS, directory');
  await (await treeitem('README.TXT')).click();
  const readme = page.getByRole('region', { name: 'File README.TXT' });
  await readme.getByLabel('Contents of README.TXT').waitFor({ timeout: LONG });
  expect(await readme.getByLabel('Contents of README.TXT').innerText()).toContain(
    'EmuCat disk fixture.',
  );
  const location = await readme.getByRole('navigation', { name: 'Location' }).innerText();
  expect(location).toMatch(
    new RegExp(`${disk.replace(/\./g, '\\.')}[\\s\\S]*Partition 1[\\s\\S]*README\\.TXT`),
  );
  return readme;
}

describe('VMDK disk images, end to end', () => {
  captureFailures(() => browser);

  beforeAll(async () => {
    w = await serverWorld({
      overrides: {
        disks: {
          ...DEFAULT_DISK_POLICY,
          sessions: { ...DEFAULT_DISK_POLICY.sessions, idleMs: 1_000 },
        },
      },
    });

    // A VirtualBox OVA as VirtualBox writes it: descriptor first, a footer-indexed Stream Optimized disk.
    await insertVm(w.context.pool, { emulatorType: 'virtualbox', vmName: 'VMDKOVA' });
    const ova = buildTar([
      ['VMDKOVA.ovf', Buffer.from('<?xml version="1.0"?>\n<Envelope/>\n')],
      ['VMDKOVA-disk001.vmdk', vmdkFixture(RAW, 'VMDKOVA-disk001.vmdk', 'footer')],
    ]);
    await w.insertVersion(ova, { vm: { emulatorType: 'virtualbox', vmName: 'VMDKOVA' } });

    // An 86Box archive with a Stored Monolithic Sparse and a Deflated front-indexed Stream Optimized disk.
    await insertVm(w.context.pool, { emulatorType: '86box', vmName: 'VMDKZIP' });
    const files = {
      'vm.cfg': Buffer.from('[General]\nmachine = ibm_at\n'),
      'disks/sparse.vmdk': vmdkFixture(RAW, 'sparse.vmdk', 'sparse'),
      'disks/front.vmdk': vmdkFixture(RAW, 'front.vmdk', 'front'),
    };
    const { entries } = manifestFor('86box', 'VMDKZIP', files);
    for (const entry of entries) if (entry.name === 'disks/sparse.vmdk') entry.stored = true;
    await w.insertVersion(buildZip(entries), { vm: { emulatorType: '86box', vmName: 'VMDKZIP' } });

    const port = (w.context.app.server.address() as AddressInfo).port;
    webPort = 5800 + Math.floor(Math.random() * 90);
    const web = spawn(
      process.execPath,
      [
        join(WEB_DIRECTORY, 'node_modules', 'vite', 'bin', 'vite.js'),
        '--port',
        String(webPort),
        '--strictPort',
      ],
      {
        cwd: WEB_DIRECTORY,
        env: { ...process.env, VITE_API_PROXY_TARGET: `http://127.0.0.1:${port}` },
        stdio: 'ignore',
      },
    );
    running.push(web);
    await waitFor(
      async () => {
        try {
          return (await fetch(webUrl('/'))).ok;
        } catch {
          return false;
        }
      },
      'the web app to start',
      60_000,
    );
    browser = recordBrowser(
      // A named browser executable (for example Chromium on Linux), as the web browser tests take it; otherwise
      // Edge, then Chrome.
      await chromium
        .launch(
          process.env.EMUCAT_BROWSER_PATH
            ? { executablePath: process.env.EMUCAT_BROWSER_PATH, headless: true }
            : { channel: 'msedge', headless: true },
        )
        .catch(() => chromium.launch({ channel: 'chrome', headless: true })),
    );
    const context = await browser.newContext({
      acceptDownloads: true,
      viewport: { width: 1440, height: 900 },
    });
    page = await context.newPage();
    page.on('request', (request) => requests.push(request.url()));
    page.on('console', (message) => {
      if (message.type() === 'error') consoleErrors.push(message.text());
    });
    await page.goto(webUrl('/login'));
    await page.getByLabel('Username').fill('admin');
    await page.getByLabel('Password').fill(ADMIN_PASSWORD);
    await page.getByRole('button', { name: /sign in/i }).click();
    await page.waitForURL((url) => !url.pathname.startsWith('/login'));
  }, LONG);

  afterAll(async () => {
    await browser?.close();
    for (const child of running) child.kill('SIGKILL');
    await closeWorlds();
    await closeServers();
  });

  it(
    'shows an OVA’s VMDK as a disk image, with its VMDK facts, read in place and partly',
    async () => {
      await openExplorer('virtualbox', 'VMDKOVA');
      w.sftp.resetStats();
      await overview('VMDKOVA-disk001.vmdk', [
        /Stream Optimized/,
        /Footer/,
        /zlib/,
        /One embedded base extent/,
      ]);
      // Only the structures and the grains visited were read, not the image.
      expect(w.sftp.stats.bytesRead).toBeLessThan(RAW.length / 4);
      // No guest or image bytes were asked for as a preview of the VMDK file itself.
      expect(requests.filter((url) => url.includes('/archive/entry/preview'))).toEqual([]);
    },
    LONG,
  );

  it(
    'browses the partition, previews a guest file, shows its information and downloads its bytes',
    async () => {
      const readme = await browseReadme('VMDKOVA-disk001.vmdk');
      await readme.getByRole('button', { name: 'File information' }).click();
      const info = readme.getByRole('dialog', { name: 'README.TXT' });
      await info.waitFor();
      const text = await info.innerText();
      expect(text).toMatch(/Filesystem[\s\S]*FAT16/i);
      expect(text).toMatch(/Disk image[\s\S]*VMDK/i);
      await readme.getByRole('button', { name: 'File information' }).click();

      const [download] = await Promise.all([
        page.waitForEvent('download'),
        readme.getByRole('button', { name: 'Download file' }).click(),
      ]);
      expect(download.suggestedFilename()).toBe('README.TXT');
      expect(readFileSync(await download.path()).toString('latin1')).toBe(README);

      await expand('DOCS, directory');
      await (await treeitem('NOTES.MD')).click();
      await page
        .getByRole('region', { name: 'File NOTES.MD' })
        .getByText('A Markdown file inside a directory.', { exact: false })
        .waitFor({ timeout: LONG });
    },
    LONG,
  );

  it(
    'switches between a Stored Monolithic Sparse and a Deflated Stream Optimized VMDK in one archive',
    async () => {
      await openExplorer('86box', 'VMDKZIP');
      await expand('disks, directory');
      await overview('sparse.vmdk', [/Monolithic Sparse/, /Front/, /None/]);
      await browseReadme('sparse.vmdk');
      await overview('front.vmdk', [/Stream Optimized/, /Front/, /zlib/]);
      await browseReadme('front.vmdk');
      // Back to the first disk, the other one collapsed so that its files are not in the way: still answers.
      const front = await treeitem(/^front\.vmdk, disk image/);
      await front.focus();
      await page.keyboard.press('ArrowLeft');
      await expect.poll(() => front.getAttribute('aria-expanded')).toBe('false');
      await overview('sparse.vmdk', [/Monolithic Sparse/]);
      const readme = await browseReadme('sparse.vmdk');
      const [download] = await Promise.all([
        page.waitForEvent('download'),
        readme.getByRole('button', { name: 'Download file' }).click(),
      ]);
      expect(readFileSync(await download.path()).toString('latin1')).toBe(README);
    },
    LONG,
  );

  it(
    'closes and reopens, browsing the OVA’s disk again from nothing',
    async () => {
      await dialog().getByRole('button', { name: 'Close' }).click();
      await dialog().waitFor({ state: 'detached' });
      await waitFor(
        () => w.sftp.openConnections() === 0 && w.sftp.openHandles() === 0,
        'the repository connections to close',
        15_000,
      );
      await openExplorer('virtualbox', 'VMDKOVA');
      await overview('VMDKOVA-disk001.vmdk', [/Stream Optimized/]);
      await browseReadme('VMDKOVA-disk001.vmdk');
    },
    LONG,
  );

  it(
    'closes, leaving nothing open on the repository, nothing stored, nothing sent elsewhere',
    async () => {
      await dialog().getByRole('button', { name: 'Close' }).click();
      await dialog().waitFor({ state: 'detached' });
      await waitFor(
        () => w.sftp.openConnections() === 0 && w.sftp.openHandles() === 0,
        'the repository connections to close',
        15_000,
      );
      const origins = new Set(requests.map((url) => new URL(url).origin));
      expect([...origins]).toEqual([webUrl('')]);
      // No VMDK was ever downloaded whole: only guest files were.
      expect(requests.filter((url) => url.includes('/archive/entry/download'))).toEqual([]);
      const stored = await page.evaluate(() => Object.keys(localStorage));
      expect(stored.filter((key) => !key.startsWith('emucat.'))).toEqual([]);
      expect(consoleErrors.filter((text) => !/status of 4\d\d/.test(text))).toEqual([]);
    },
    LONG,
  );
});
