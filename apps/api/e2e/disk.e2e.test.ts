/**
 * Disk Image Explorer (decision 0062) end to end: an administrator signs in to the web app in a real browser, opens a
 * version's Archive Explorer, expands disk images held in the version's archive (served by a real SSH/SFTP
 * repository), browses a partition's FAT filesystem, previews and downloads a guest file, reads the disk's
 * information, and meets an unsupported, a too-large and a malformed image, each with its own message. Then the
 * dialog closes and every repository connection and handle the server opened is released.
 *
 * The disk images are the small synthetic ones made by independent tools (`test/fixtures/disk`), so the expected
 * bytes are those tools' bytes, never this code's.
 */
import { randomUUID } from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateRawSync, gunzipSync } from 'node:zlib';
import { chromium, type Browser, type Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_DISK_POLICY } from '../src/disk/policy.js';
import { ADMIN_PASSWORD, insertVm } from '../test/browser-app.js';
import { closeServers, serverWorld, type ServerWorld } from '../test/server-world.js';
import { closeWorlds } from '../test/version-world.js';
import { buildZip, manifestFor, sha256 } from '../test/zip-builder.js';
import { captureFailures, recordBrowser } from './artifacts.js';

const WEB_DIRECTORY = fileURLToPath(new URL('../../web/', import.meta.url));
const FIXTURES = new URL('../test/fixtures/disk/', import.meta.url);
const image = (name: string) => gunzipSync(readFileSync(new URL(`${name}.gz`, FIXTURES)));
const README = 'EmuCat disk fixture.\r\nThis file is plain text.\r\n';
const LONG = 180_000;

let w: ServerWorld;
let browser: Browser | undefined;
let page: Page;
let webPort = 0;
const running: ChildProcess[] = [];
const requests: string[] = [];
const consoleErrors: string[] = [];
const webUrl = (path: string) => `http://127.0.0.1:${webPort}${path}`;
const HDD = image('fat16-mbr.img');

async function waitFor(check: () => Promise<boolean> | boolean, what: string, timeoutMs: number) {
  const end = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

/** A malformed QCOW2: a valid header whose L1 table lies beyond the end of the file. */
function brokenQcow2(): Buffer {
  const data = Buffer.from(image('fat16-v3-4k.qcow2'));
  data.writeBigUInt64BE(BigInt(data.length) * 64n, 40);
  return data;
}

async function treeitem(name: string | RegExp) {
  const item = page
    .getByRole('dialog', { name: 'Archive Explorer' })
    .getByRole('treeitem', { name, exact: typeof name === 'string' });
  await item.waitFor();
  return item;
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

describe('Disk Image Explorer, end to end', () => {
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
    await insertVm(w.context.pool, { emulatorType: '86box', vmName: 'DOS622' });
    const files = {
      'vm.cfg': Buffer.from('[General]\nmachine = ibm_at\n'),
      'disks/hdd0.img': HDD,
      'disks/floppy.img': image('floppy.img'),
      'disks/new.vhdx': image('unsupported.vhdx'),
      'disks/broken.qcow2': brokenQcow2(),
      'disks/big.img': Buffer.alloc(17 * 1024 * 1024),
    };
    const { bytes, entries } = manifestFor('86box', 'DOS622', files);
    for (const entry of entries) {
      if (['disks/hdd0.img', 'disks/new.vhdx', 'disks/broken.qcow2'].includes(entry.name))
        entry.stored = true;
    }
    const zip = buildZip(entries);
    const { id, key } = await w.insertVersion(zip, {
      vm: { emulatorType: '86box', vmName: 'DOS622' },
    });
    await w.context.pool.execute(
      `INSERT INTO registration_operations
         (id, agent_id, repository_id, emulator_type, vm_name, mode, state, version_id, archive_key,
          archive_size_bytes, archive_sha256, manifest_version, manifest_sha256, committed_at, finished_at, local_copy)
       VALUES (?, ?, ?, '86box', 'DOS622', 'copy', 'succeeded', ?, ?, ?, ?, 1, ?, UTC_TIMESTAMP(3),
         UTC_TIMESTAMP(3), 'preserved')`,
      [
        randomUUID(),
        w.paired.agentId,
        w.repository.id,
        id,
        key,
        zip.length,
        sha256(zip),
        sha256(bytes),
      ],
    );
    expect(deflateRawSync(files['disks/big.img']).length).toBeLessThan(1024 * 1024);

    const port = (w.context.app.server.address() as AddressInfo).port;
    webPort = 5900 + Math.floor(Math.random() * 90);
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
      await chromium
        .launch({ channel: 'msedge', headless: true })
        .catch(() => chromium.launch({ channel: 'chrome', headless: true })),
    );
    const context = await browser.newContext({ acceptDownloads: true });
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
    'opens a version’s Archive Explorer and expands a disk image into its partitions',
    async () => {
      await page.goto(webUrl('/admin/vms/86box/DOS622/versions'));
      await page.getByRole('button', { name: 'View the archive contents of Master' }).click();
      await page.getByRole('dialog', { name: 'Archive Explorer' }).waitFor();
      await expand('disks, directory');
      w.sftp.resetStats();
      await expand('hdd0.img, disk image');
      await treeitem(/^Partition 1 · FAT16/);
      expect(w.sftp.stats.bytesRead).toBeLessThan(HDD.length / 8);
    },
    LONG,
  );

  it(
    'browses the partition’s folders, previews a guest file and shows where it is',
    async () => {
      await expand(/^Partition 1 · FAT16/);
      await expand('DOCS, directory');
      await (await treeitem('NOTES.MD')).click();
      const panel = page.getByRole('region', { name: 'File NOTES.MD' });
      await panel.getByText('A Markdown file inside a directory.', { exact: false }).waitFor();
      const location = panel.getByRole('navigation', { name: 'Location' });
      expect(await location.innerText()).toMatch(
        /hdd0\.img[\s\S]*Partition 1[\s\S]*DOCS[\s\S]*NOTES\.MD/,
      );

      await (await treeitem('README.TXT')).click();
      const readme = page.getByRole('region', { name: 'File README.TXT' });
      await readme.getByLabel('Contents of README.TXT').waitFor();
      expect(await readme.getByLabel('Contents of README.TXT').innerText()).toContain(
        'EmuCat disk fixture.',
      );
      await readme
        .getByText(/A guest filesystem records no checksum/)
        .first()
        .waitFor();
    },
    LONG,
  );

  it(
    'downloads a guest file whose bytes are the ones the image holds',
    async () => {
      const readme = page.getByRole('region', { name: 'File README.TXT' });
      const [download] = await Promise.all([
        page.waitForEvent('download'),
        readme.getByRole('button', { name: 'Download file' }).click(),
      ]);
      expect(download.suggestedFilename()).toBe('README.TXT');
      const path = await download.path();
      expect(readFileSync(path).toString('latin1')).toBe(README);
      await readme
        .getByText('Saved from the disk image (its filesystem records no checksum).')
        .waitFor();

      const panelForBinary = await treeitem('PIXEL.PNG');
      await panelForBinary.click();
      const pixel = page.getByRole('region', { name: 'File PIXEL.PNG' });
      await pixel.getByRole('img').first().waitFor();
    },
    LONG,
  );

  it(
    'shows the disk’s, the partition’s and the filesystem’s information',
    async () => {
      const readme = await treeitem('README.TXT');
      await readme.click();
      const panel = page.getByRole('region', { name: 'File README.TXT' });
      await panel.getByRole('button', { name: 'File information' }).click();
      const info = panel.getByRole('dialog', { name: 'README.TXT' });
      await info.waitFor();
      const text = await info.innerText();
      // Section headings are upper-cased by the style sheet, which innerText reflects.
      expect(text).toMatch(/Guest file[\s\S]*Attributes/i);
      expect(text).toMatch(/Filesystem[\s\S]*FAT16/i);
      expect(text).toMatch(/Partition[\s\S]*Partition 1/i);
      expect(text).toMatch(/Disk image[\s\S]*Partition table[\s\S]*MBR/i);
      expect(text).toMatch(/A guest filesystem records no checksum/);
      await panel.getByRole('button', { name: 'File information' }).click();
    },
    LONG,
  );

  it(
    'says why an unsupported, a too-large and a malformed disk image cannot be browsed, and goes on working',
    async () => {
      const dialog = page.getByRole('dialog', { name: 'Archive Explorer' });
      await expand('new.vhdx, disk image');
      await dialog.getByText(/This disk image format is not supported yet/).waitFor();
      // Since decision 0063 a large Deflated image is no longer "too large": it is prepared through an index, and
      // this one, all zeros, is then refused for what it holds (M3: the expectation was M1's).
      await expand('big.img, disk image');
      await dialog
        .getByText(/No disk structure was found/)
        .first()
        .waitFor({ timeout: 60_000 });
      await expand('broken.qcow2, disk image');
      await expect.poll(() => dialog.locator('.archive-tree-status.text-danger').count()).toBe(3);
      // After all three, the good disk still answers.
      await expand('floppy.img, disk image');
      await treeitem(/^Whole disk · FAT12/);
    },
    LONG,
  );

  it(
    'closes, leaving nothing open on the repository, nothing stored in the browser, nothing sent elsewhere',
    async () => {
      await page
        .getByRole('dialog', { name: 'Archive Explorer' })
        .getByRole('button', { name: 'Close' })
        .click();
      await page.getByRole('dialog', { name: 'Archive Explorer' }).waitFor({ state: 'detached' });
      await waitFor(
        () => w.sftp.openConnections() === 0 && w.sftp.openHandles() === 0,
        'the repository connections to close',
        15_000,
      );
      const origins = new Set(requests.map((url) => new URL(url).origin));
      expect([...origins]).toEqual([webUrl('')]);
      // No disk image was ever downloaded whole: only guest files were.
      expect(requests.filter((url) => url.includes('/archive/entry/download'))).toEqual([]);
      const stored = await page.evaluate(() => Object.keys(localStorage));
      expect(stored.filter((key) => !key.startsWith('emucat.'))).toEqual([]);
      // The only errors are the refusals the server answered with (4xx), as a browser logs them.
      expect(consoleErrors.filter((text) => !/status of 4\d\d/.test(text))).toEqual([]);
    },
    LONG,
  );
});
