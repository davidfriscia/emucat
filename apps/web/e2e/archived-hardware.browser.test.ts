import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ArchivedHardwareResponse } from '@emucat/contracts';
import { chromium, type Browser, type Page } from 'playwright-core';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeArchivedHardware } from '../../api/src/archived-hardware-description';
import { releases } from '../../api/src/box86-hardware/profile';
import { startServer, type HarnessServer } from './server';
import {
  adminVm,
  MASTER,
  SESSION,
  SNAP_A,
  SNAP_B,
  tree,
  VM_PATH,
} from './version-history-fixtures';
import { runVite } from './vite-build';

const dist = 'e2e/dist-app';
const shots = process.env.EMUCAT_BROWSER_SCREENSHOTS;
const endpoint = (id: string) => `${VM_PATH}/versions/${id}/hardware`;
let server: HarnessServer;
let browser: Browser;

beforeAll(async () => {
  runVite(['build', '--outDir', dist, '--emptyOutDir', '--logLevel', 'warn']);
  server = await startServer(fileURLToPath(new URL(`../${dist}`, import.meta.url)), {
    fallback: 'index.html',
  });
  const route = (method: string, path: string, data: unknown) =>
    server.routes.set(`${method} ${path}`, () => data);
  route('GET', '/ready', { status: 'ready', checks: { database: 'ok', migrations: 'ok' } });
  route('GET', '/auth/session', SESSION);
  route('GET', '/setup/status', { setupRequired: false });
  route('GET', VM_PATH, adminVm('branches'));
  route('GET', `${VM_PATH}/versions`, tree('branches'));
  route('GET', `${VM_PATH}/operations`, {
    operations: [],
    retentionHours: 24,
    serverTime: new Date().toISOString(),
  });
  const fixtures = await Promise.all(
    ['socket7', 'mca'].map((file) =>
      readFile(
        new URL(`../../api/test/fixtures/box86-hardware/${file}.cfg`, import.meta.url),
        'utf8',
      ),
    ),
  );
  const response = (
    id: string,
    release: string,
    override: string | null = null,
  ): ArchivedHardwareResponse => ({
    versionId: id,
    context: { release, source: 'publication' },
    supportedReleases: Object.keys(releases),
    acquiredAt: id === SNAP_B ? null : '2027-01-01T09:00:00.000Z',
    issue: id === SNAP_B ? 'cfg_missing' : null,
    description:
      id === SNAP_B
        ? null
        : describeArchivedHardware(fixtures[id === MASTER ? 0 : 1]!, override ?? release),
  });
  server.routes.set(`GET ${endpoint(MASTER)}`, ({ query }) =>
    response(MASTER, '5.3', query.get('release')),
  );
  server.routes.set(`GET ${endpoint(SNAP_A)}`, ({ query }) =>
    response(SNAP_A, '9.1', query.get('release')),
  );
  route('GET', endpoint(SNAP_B), response(SNAP_B, '5.3'));
  route('POST', `${endpoint(SNAP_B)}/refresh`, response(SNAP_B, '5.3'));
  const executablePath = process.env.EMUCAT_BROWSER_PATH;
  browser = executablePath
    ? await chromium.launch({ executablePath, headless: true })
    : await chromium
        .launch({ channel: 'msedge', headless: true })
        .catch(() => chromium.launch({ channel: 'chrome', headless: true }));
}, 180_000);

afterAll(async () => {
  await browser?.close();
  await server?.close();
});

async function open(theme: 'light' | 'dark', width: number) {
  const page = await browser.newPage({ viewport: { width, height: 950 }, colorScheme: theme });
  await page.addInitScript((value) => localStorage.setItem('emucat.theme', value), theme);
  await page.goto(`${server.url}${VM_PATH}/hardware`);
  await page.getByRole('heading', { name: 'Hardware', exact: true }).waitFor();
  return page;
}

async function screenshot(page: Page, name: string) {
  if (!shots) return;
  await mkdir(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `c3d-${name}.png`) });
}

it('shows the master and device settings in light theme, and allows read-only reinterpretation of an unsupported snapshot', async () => {
  const page = await open('light', 1440);
  try {
    const version = page.getByLabel('Archived version');
    const release = page.getByLabel('Interpretation version');
    await page
      .getByText(/ASUS P\/I-P55T2P4/)
      .first()
      .waitFor();
    expect(await version.inputValue()).toBe(MASTER);
    expect(await page.locator('html').getAttribute('data-bs-theme')).toBe('light');
    await screenshot(page, 'master-light');
    await page.getByRole('heading', { name: 'Audio', exact: true }).scrollIntoViewIfNeeded();
    await page.getByText('Sound Blaster 16', { exact: true }).first().waitFor();
    await page.getByText(/0x220/).first().waitFor();
    await screenshot(page, 'device-parameters-light');
    await version.selectOption(SNAP_A);
    await page.getByText(/does not have a bundled profile/).waitFor();
    await screenshot(page, 'snapshot-unsupported-light');
    await release.selectOption('5.3');
    await page
      .getByText(/IBM PS\/2 model 55SX/)
      .first()
      .waitFor();
    await page.getByText(/Display override only/).waitFor();
    expect(await version.inputValue()).toBe(SNAP_A);
    await screenshot(page, 'snapshot-ps2-light');
    expect(
      server.requests.some(({ method, path }) => method === 'POST' && path.includes('/hardware')),
    ).toBe(false);
  } finally {
    await page.close();
  }
});

it('shows an unavailable CFG and refreshes the exact snapshot on a narrow dark viewport', async () => {
  const page = await open('dark', 390);
  try {
    const version = page.getByLabel('Archived version');
    await page
      .getByText(/ASUS P\/I-P55T2P4/)
      .first()
      .waitFor();
    expect(await page.locator('html').getAttribute('data-bs-theme')).toBe('dark');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      390,
    );
    await screenshot(page, 'master-dark-mobile');
    await version.selectOption(SNAP_B);
    await page.getByText('This archive has no root 86box.cfg.').waitFor();
    await Promise.all([
      page.waitForResponse(
        (r) => r.request().method() === 'POST' && r.url().endsWith(`${endpoint(SNAP_B)}/refresh`),
      ),
      page.getByRole('button', { name: 'Refresh', exact: true }).click(),
    ]);
    await page.getByText('This archive has no root 86box.cfg.').waitFor();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      390,
    );
    await screenshot(page, 'missing-cfg-dark-mobile');
  } finally {
    await page.close();
  }
});
