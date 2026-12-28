import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { MediaConfirmation } from '@emucat/contracts';
import { chromium, type Browser, type Page } from 'playwright-core';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { startServer, type HarnessServer } from './server';
import {
  adminVm,
  remasterPreview,
  restoreOptions,
  SESSION,
  tree,
  VM_PATH,
} from './version-history-fixtures';
import { runVite } from './vite-build';

const WEB = fileURLToPath(new URL('..', import.meta.url));
const BUILD = 'e2e/dist-app';
const SHOTS = process.env.EMUCAT_BROWSER_SCREENSHOTS;
const PATH = '/admin/86box-media-confirmations';
const ID = 'd7830b97-30ce-43c5-862f-675fe8b306f4';
const VM_NAME = 'DOS622 - 86Box workstation';
const LONG_PATH = [
  'D:',
  'Emulation',
  'Shared disks',
  'LongWindowsPathSegment'.repeat(7),
  'System disk.vhd',
].join('\\');
const HDD = [
  `Hard disk hdd_01 (${JSON.stringify(LONG_PATH)}): external hard disk reference`,
  'Hard disk hdd_02 ("missing.img"): missing hard disk image',
  'Hard disk hdd_03 ("C:\\\\Emulation\\\\Legacy\\\\data.img"): absolute hard disk reference; use a relative path',
];
const REMOVABLE = [
  'Floppy fdd_01 ("D:\\\\Shared media\\\\Boot disk.img"): external media',
  'CD-ROM cdrom_01 ("D:\\\\Shared media\\\\Drivers.iso"): external media',
  'CD-ROM cdrom_02 CUE track ("..\\\\Shared audio\\\\Track 02.bin"): external reference',
];

let server: HarnessServer;
let browser: Browser;
let pending: MediaConfirmation[] = [];

beforeAll(async () => {
  runVite(['build', '--outDir', BUILD, '--emptyOutDir', '--logLevel', 'warn']);
  server = await startServer(join(WEB, BUILD), { fallback: 'index.html' });
  const routes = server.routes;
  routes.set('GET /auth/session', () => SESSION);
  routes.set('GET /setup/status', () => ({ setupRequired: false }));
  routes.set('GET /admin/summary', () => ({
    vms: { total: 0, public: 0, private: 0 },
    media: { total: 0, public: 0, private: 0 },
  }));
  routes.set('GET /ready', () => ({
    status: 'ready',
    checks: { database: 'ok', migrations: 'ok' },
  }));
  routes.set(`GET ${VM_PATH}`, () => adminVm('branches'));
  routes.set(`GET ${VM_PATH}/versions`, () => tree('branches'));
  routes.set(`GET ${VM_PATH}/restore-options`, () => restoreOptions('branches'));
  routes.set(`GET ${VM_PATH}/remaster/local`, () => remasterPreview('branches'));
  routes.set(`GET ${VM_PATH}/remasters`, () => ({ remasters: [] }));
  routes.set(`GET ${VM_PATH}/workspaces`, () => ({ workspaces: [] }));
  routes.set(`GET ${VM_PATH}/media`, () => ({ media: [] }));
  routes.set(`GET ${VM_PATH}/operations`, () => ({
    operations: [],
    retentionHours: 24,
    serverTime: new Date().toISOString(),
  }));
  routes.set('GET /admin/restores', () => ({ operations: [] }));
  routes.set('GET /admin/local-copy-removals', () => ({ removals: [] }));
  routes.set(`GET ${PATH}`, () => pending);
  const executablePath = process.env.EMUCAT_BROWSER_PATH;
  browser = executablePath
    ? await chromium.launch({ executablePath })
    : await chromium
        .launch({ channel: 'msedge' })
        .catch(() => chromium.launch({ channel: 'chrome' }));
});

afterAll(async () => {
  await browser?.close();
  await server?.close();
});

async function open(theme: 'light' | 'dark', narrow = false) {
  const page = await browser.newPage({
    colorScheme: theme,
    viewport: narrow ? { width: 360, height: 640 } : { width: 1280, height: 800 },
  });
  await page.goto(`${server.url}${VM_PATH}/versions`);
  return page;
}

async function screenshot(page: Page, name: string) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: join(SHOTS, `${name}.png`), animations: 'disabled' });
}

function offer(
  operation: MediaConfirmation['operation'],
  warnings: string[],
  blocking = false,
  publication?: MediaConfirmation['publication'],
) {
  pending = [
    {
      challengeId: ID,
      operationId: ID,
      vmName: VM_NAME,
      operation,
      warnings,
      expiresAt: new Date(Date.now() + 110_000).toISOString(),
      ...(blocking ? { blocking: true as const } : {}),
      ...(publication ? { publication } : {}),
    },
  ];
}

it('renders a centered, opaque registration error and a scrollable removable-media confirmation', async () => {
  for (const theme of ['light', 'dark'] as const) {
    for (const narrow of [false, true]) {
      for (const blocking of [true, false]) {
        offer('register', blocking ? HDD : REMOVABLE, blocking);
        const page = await open(theme, narrow);
        try {
          const dialog = page.getByRole('dialog');
          await dialog.waitFor();
          await screenshot(
            page,
            `${blocking ? 'hdd-block' : 'removable-warning'}-${theme}-${narrow ? 'narrow' : 'desktop'}`,
          );
          const metrics = await dialog.evaluate((node) => {
            const rect = node.getBoundingClientRect();
            return {
              background: getComputedStyle(node).backgroundColor,
              centered:
                Math.abs(rect.left + rect.width / 2 - innerWidth / 2) <= 1 &&
                Math.abs(rect.top + rect.height / 2 - innerHeight / 2) <= 1,
              inViewport:
                rect.left >= 0 &&
                rect.top >= 0 &&
                rect.right <= innerWidth &&
                rect.bottom <= innerHeight,
              overflow: node.scrollWidth > node.clientWidth,
            };
          });
          expect(metrics).toMatchObject({ centered: true, inViewport: true, overflow: false });
          expect(metrics.background).toMatch(/^rgb\(/);
          expect(await dialog.getByText(VM_NAME, { exact: true }).count()).toBe(1);
          expect(await dialog.getByRole('listitem').count()).toBe(3);
          if (blocking) expect(await dialog.getByText(LONG_PATH, { exact: true }).count()).toBe(1);
          const dismiss = dialog.getByRole('button', { name: blocking ? 'Close' : 'Cancel' });
          expect(await dismiss.evaluate((node) => node === document.activeElement)).toBe(true);
          expect(await dialog.getByRole('button', { name: 'Continue' }).count()).toBe(
            blocking ? 0 : 1,
          );
        } finally {
          await page.close();
        }
      }
    }
  }
});

it('keeps long diagnostic lists inside the dialog and sends only the selected action', async () => {
  for (const [operation, publication, blocking, title] of [
    ['start', undefined, false, 'Start: review media'],
    ['volatile', undefined, false, 'Volatile Start: review media'],
    ['dry_run', undefined, false, 'Dry Run: review media'],
    ['clone', undefined, true, 'Cannot clone virtual machine'],
    ['publish', 'snapshot', true, 'Cannot create snapshot'],
    ['publish', 'remaster', true, 'Cannot remaster virtual machine'],
    ['publish', 'apply', true, 'Cannot apply tested workspace'],
  ] as const) {
    offer(
      operation,
      [...HDD, ...REMOVABLE, ...HDD, 'Additional references omitted.'],
      blocking,
      publication,
    );
    const page = await open('dark', true);
    try {
      const submitted: unknown[] = [];
      await page.route(`**${PATH}/${ID}`, async (route) => {
        submitted.push(route.request().postDataJSON());
        await route.fulfill({ status: 204 });
      });
      const dialog = page.getByRole('dialog', { name: title });
      await dialog.waitFor();
      const content = dialog.getByRole('list', { name: 'Affected media' });
      expect(await content.getByRole('listitem').count()).toBe(10);
      const details = dialog.getByRole('region', { name: 'Media validation details' });
      expect(await details.evaluate((node) => node.scrollHeight > node.clientHeight)).toBe(true);
      const button = dialog.getByRole('button', { name: blocking ? 'Close' : 'Continue' });
      const buttonRect = await button.boundingBox();
      expect(buttonRect!.y + buttonRect!.height).toBeLessThan(640);
      if (operation === 'dry_run' || publication === 'apply') {
        await screenshot(page, `${publication ?? operation}-dark-narrow-scroll`);
      }
      await details.focus();
      await page.keyboard.press('PageDown');
      await expect.poll(() => details.evaluate((node) => node.scrollTop)).toBeGreaterThan(0);
      if (operation === 'volatile') await page.keyboard.press('Escape');
      else await button.click();
      await dialog.waitFor({ state: 'detached' });
      expect(submitted).toEqual([{ proceed: !blocking && operation !== 'volatile' }]);
    } finally {
      await page.close();
    }
  }
});

it('captures the existing Remaster dialog as the visual reference', async () => {
  pending = [];
  const page = await open('light');
  try {
    await page.getByRole('button', { name: 'Remaster from local copy' }).click();
    await page.getByRole('dialog', { name: 'Remaster from a local copy' }).waitFor();
    await screenshot(page, 'reference-remaster-light-desktop');
  } finally {
    await page.close();
  }
});
