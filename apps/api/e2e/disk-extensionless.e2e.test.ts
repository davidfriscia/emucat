/**
 * The extensionless disk image, end to end in a real browser (M3): the path the project owner reported as not
 * explorable on MARS. An administrator opens Archive Explorer on a version whose archive holds, Deflated as the agent
 * stores everything that is not already compressed:
 *
 * - `hdd-104mb`: a raw MBR/FAT16 disk with no extension (an independent tool's image, `test/fixtures/disk`);
 * - `nt40.qcow2.img`: a QCOW2 disk named as the NT 4.0 VM's are;
 * - `nvram-data`: binary noise; `bootsig`: zeros with only a boot signature; `newdisk`: a VHDX without extension.
 *
 * Selecting the extensionless disk offers it as a potential disk image without reading its bytes; exploring it
 * prepares it, opens its Disk overview and browses its partition; Hex view is a choice. The other files keep the File
 * Viewer and are refused, each in its own words, when explored. With `EMUCAT_REAL_ARCHIVES=1`, the same is done on the
 * project owner's real agent archive (see `test/disk-real-archives.test.ts`), served read-only where it lies and
 * checked unchanged afterwards. `EMUCAT_E2E_SCREENSHOTS=<directory>` saves screenshots there (never in the repository:
 * the real archive's guest names are private).
 */
import { createHash } from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { open, type FileHandle } from 'node:fs/promises';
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
import { buildZip, manifestFor } from '../test/zip-builder.js';
import { captureFailures, recordBrowser } from './artifacts.js';

const WEB_DIRECTORY = fileURLToPath(new URL('../../web/', import.meta.url));
const FIXTURES = new URL('../test/fixtures/disk/', import.meta.url);
const image = (name: string) => gunzipSync(readFileSync(new URL(`${name}.gz`, FIXTURES)));
const LONG = 180_000;
const SHOTS = process.env.EMUCAT_E2E_SCREENSHOTS ?? null;

const AGENT_CACHE = process.env.EMUCAT_AGENT_CACHE ?? 'C:/Users/david/emulation/emucat-test/cache';
const realArchive = (() => {
  if (process.env.EMUCAT_REAL_ARCHIVES !== '1') return null;
  if (process.env.EMUCAT_REAL_ARCHIVE_DOS622) return process.env.EMUCAT_REAL_ARCHIVE_DOS622;
  if (!existsSync(AGENT_CACHE)) return null;
  const zip = readdirSync(AGENT_CACHE)
    .filter((name) => name.endsWith('.zip'))
    .sort()[0];
  return zip ? join(AGENT_CACHE, zip) : null;
})();

let w: ServerWorld;
let browser: Browser | undefined;
let page: Page;
let webPort = 0;
let realFile: FileHandle | null = null;
let realBefore: { size: number; mtimeMs: number; sha256: string } | null = null;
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

function noise(bytes: number): Buffer {
  const data = Buffer.alloc(bytes);
  let x = 0x2545f491;
  for (let i = 0; i < bytes; i += 1) {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    data[i] = x & 0xff;
  }
  data[446] = 0x33;
  return data;
}

function bootSignatureOnly(): Buffer {
  const data = Buffer.alloc(256 * 1024);
  data[510] = 0x55;
  data[511] = 0xaa;
  return data;
}

async function integrityOf(path: string) {
  const { size, mtimeMs } = statSync(path);
  const hash = createHash('sha256');
  hash.update(readFileSync(path));
  return { size, mtimeMs, sha256: hash.digest('hex') };
}

const dialog = () => page.getByRole('dialog', { name: 'Archive Explorer' });
async function treeitem(name: string | RegExp) {
  const item = dialog().getByRole('treeitem', { name, exact: typeof name === 'string' });
  await item.waitFor();
  return item;
}
const previewsOf = (name: string) =>
  requests.filter(
    (url) =>
      url.includes('/archive/entry/preview') &&
      new URL(url).searchParams.get('path')?.endsWith(name),
  );
async function shot(name: string) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: join(SHOTS, `${name}.png`) });
}

async function openExplorer(emulatorType: string, vmName: string) {
  if (await dialog().count()) {
    await dialog().getByRole('button', { name: 'Close' }).click();
    await dialog().waitFor({ state: 'detached' });
  }
  await page.goto(webUrl(`/admin/vms/${emulatorType}/${vmName}/versions`));
  await page
    .getByRole('button', { name: /^View the archive contents of / })
    .first()
    .click();
  await dialog().waitFor();
}

/** Selects an extensionless disk, explores it from its card, and waits for its Disk overview. */
async function exploreFromCard(name: string, structure: string) {
  const before = requests.length;
  await (await treeitem(name)).click();
  const file = page.getByRole('region', { name: `File ${name}` });
  const card = file.getByRole('region', { name: 'Potential disk image' });
  await card.waitFor();
  expect(await card.innerText()).toContain(structure);
  await shot(`${name}-candidate`);
  // Its bytes were not asked for: the card is shown instead.
  expect(previewsOf(name).length).toBe(0);
  await card.getByRole('button', { name: 'Explore as disk image' }).click();
  const disk = page.getByRole('region', { name: `Disk image ${name}` });
  await disk.getByRole('table').waitFor({ timeout: LONG });
  expect(previewsOf(name).length).toBe(0);
  expect(requests.length).toBeGreaterThan(before);
  return disk;
}

describe('Extensionless disk images, end to end', () => {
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
      'hdd-104mb': image('fat16-mbr.img'),
      'disks/nt40.qcow2.img': image('fat16-v3-4k.qcow2'),
      'nvram-data': noise(192 * 1024),
      bootsig: bootSignatureOnly(),
      newdisk: image('unsupported.vhdx'),
    };
    const { entries } = manifestFor('86box', 'DOS622', files);
    await w.insertVersion(buildZip(entries), { vm: { emulatorType: '86box', vmName: 'DOS622' } });

    if (realArchive) {
      realBefore = await integrityOf(realArchive);
      realFile = await open(realArchive, 'r');
      const file = realFile;
      await insertVm(w.context.pool, { emulatorType: '86box', vmName: '486-dos622ita' });
      await w.insertVirtualVersion(
        {
          sizeBytes: realBefore.size,
          mtimeMs: realBefore.mtimeMs,
          read: async (offset, length) => {
            const buffer = Buffer.alloc(length);
            const { bytesRead } = await file.read(buffer, 0, length, offset);
            return buffer.subarray(0, bytesRead);
          },
        },
        realBefore.sha256,
        { vm: { emulatorType: '86box', vmName: '486-dos622ita' } },
      );
    }

    const port = (w.context.app.server.address() as AddressInfo).port;
    webPort = 5990 + Math.floor(Math.random() * 9);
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
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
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
    await realFile?.close();
    await closeWorlds();
    await closeServers();
  });

  it(
    'offers an extensionless Deflated disk as one, explores it to its Disk overview, and browses it',
    async () => {
      await openExplorer('86box', 'DOS622');
      const disk = await exploreFromCard('hdd-104mb', 'an MBR partition table');
      expect(
        await disk.getByRole('button', { name: 'Disk overview' }).getAttribute('aria-pressed'),
      ).toBe('true');
      const facts = await disk.getByLabel('Disk image', { exact: true }).innerText();
      expect(facts).toMatch(/Raw/);
      expect(facts).toMatch(/Deflated/);
      expect(facts).toMatch(/MBR/);
      expect(await disk.getByRole('table').innerText()).toMatch(/FAT16[\s\S]*Browsable, read-only/);
      await shot('hdd-104mb-overview');
      await disk.getByRole('button', { name: 'Browse Partition 1' }).click();
      await treeitem('DOCS, directory');
      await treeitem('README.TXT');
      expect(await (await treeitem(/^Partition 1 · FAT16/)).getAttribute('aria-expanded')).toBe(
        'true',
      );
    },
    LONG,
  );

  it(
    'shows a partition’s overview, and the image’s bytes only when Hex view is chosen',
    async () => {
      await (await treeitem(/^Partition 1 · FAT16/)).click();
      const partition = page.getByRole('region', { name: 'Partition 1 of hdd-104mb' });
      await partition.getByText('Browsable, read-only').waitFor();
      await shot('hdd-104mb-partition');
      await (await treeitem('hdd-104mb, disk image, opened')).click();
      const disk = page.getByRole('region', { name: 'Disk image hdd-104mb' });
      await disk.getByRole('table').waitFor();
      expect(previewsOf('hdd-104mb').length).toBe(0);
      await disk.getByRole('button', { name: 'Hex view' }).click();
      await disk.getByLabel('Hexadecimal bytes').waitFor();
      expect(previewsOf('hdd-104mb').length).toBeGreaterThan(0);
      await disk.getByRole('button', { name: 'Disk overview' }).click();
      await disk.getByRole('table').waitFor();
    },
    LONG,
  );

  it(
    'opens a .qcow2.img disk on its Disk overview',
    async () => {
      const folder = await treeitem('disks, directory');
      await folder.focus();
      await page.keyboard.press('ArrowRight');
      await (await treeitem('nt40.qcow2.img, disk image')).click();
      const disk = page.getByRole('region', { name: 'Disk image nt40.qcow2.img' });
      await disk.getByRole('table').waitFor({ timeout: LONG });
      expect(await disk.getByLabel('Disk image', { exact: true }).innerText()).toMatch(/QCOW2/);
      expect(previewsOf('nt40.qcow2.img').length).toBe(0);
      await shot('nt40-overview');
    },
    LONG,
  );

  it(
    'keeps the File Viewer for files that are not disks, and refuses each in its own words when explored',
    async () => {
      for (const name of ['nvram-data', 'bootsig', 'newdisk']) {
        await (await treeitem(name)).click();
        const file = page.getByRole('region', { name: `File ${name}` });
        await file.getByLabel('Hexadecimal bytes').waitFor();
        expect(await file.getByRole('region', { name: 'Potential disk image' }).count()).toBe(0);
        await file.getByRole('button', { name: 'Explore as disk image' }).click();
        if (name === 'newdisk') {
          // A disk image of a format not read yet: it is one, so it keeps its Disk panel, which says so, and its
          // bytes stay one click away.
          const disk = page.getByRole('region', { name: 'Disk image newdisk' });
          await disk.getByText(/not supported yet/).waitFor({ timeout: 45_000 });
          await disk.getByRole('button', { name: 'Hex view' }).click();
          await disk.getByLabel('Hexadecimal bytes').waitFor();
          continue;
        }
        // Not a disk: the File Viewer again, saying why, and the row no longer expands.
        await page
          .getByRole('region', { name: `File ${name}` })
          .getByText(/Not explored as a disk image: .*No disk structure/)
          .waitFor({ timeout: 45_000 });
        expect(await (await treeitem(name)).getAttribute('aria-expanded')).toBeNull();
      }
      await shot('not-disk-refused');
    },
    LONG,
  );

  it.runIf(realArchive !== null)(
    'does the same on the project owner’s real agent archive, leaving it unchanged',
    async () => {
      await openExplorer('86box', '486-dos622ita');
      const disk = await exploreFromCard('104mb-dos622ita', 'an MBR partition table');
      const facts = await disk.getByLabel('Disk image', { exact: true }).innerText();
      expect(facts).toMatch(/104,857,600|109,051,904/);
      expect(await disk.getByRole('table').innerText()).toMatch(/FAT16/);
      await shot('real-dos622-overview');
      await disk.getByRole('button', { name: 'Browse Partition 1' }).click();
      await waitFor(
        async () =>
          (await (await treeitem(/^Partition 1 · FAT16/)).getAttribute('aria-expanded')) === 'true',
        'the partition to open',
        LONG,
      );
      expect(await integrityOf(realArchive as string)).toEqual(realBefore);
    },
    LONG,
  );

  it(
    'closes, leaving nothing open on the repository and nothing sent elsewhere',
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
      expect(requests.filter((url) => url.includes('/archive/entry/download'))).toEqual([]);
      expect(consoleErrors.filter((text) => !/status of 4\d\d/.test(text))).toEqual([]);
    },
    LONG,
  );
});
