import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Locator, type Page } from 'playwright-core';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { startServer, type HarnessServer } from './server';
import { SESSION } from './version-history-fixtures';
import { runVite } from './vite-build';

const WEB = fileURLToPath(new URL('..', import.meta.url));
const DIST = join(WEB, 'e2e', 'dist-app');
const SHOTS = process.env.EMUCAT_BROWSER_SCREENSHOTS;
const EMPTY_PAGE = {
  items: [],
  pagination: { page: 1, pageSize: 24, total: 0, totalPages: 0 },
};

let server: HarnessServer;
let browser: Browser;

beforeAll(async () => {
  runVite(['build', '--outDir', 'e2e/dist-app', '--emptyOutDir', '--logLevel', 'warn']);
  server = await startServer(DIST, { fallback: 'index.html' });
  const routes = server.routes;
  routes.set('GET /auth/session', () => ({ session: null }));
  routes.set('GET /setup/status', () => ({ setupRequired: false }));
  routes.set('POST /auth/login', () => SESSION.session);
  routes.set('POST /auth/logout', () => new Response(null, { status: 204 }));
  routes.set('GET /catalog/vms', () => EMPTY_PAGE);
  routes.set('GET /admin/vms', () => EMPTY_PAGE);
  routes.set('GET /admin/summary', () => ({
    vms: { total: 0, public: 0, private: 0 },
    media: { total: 0, public: 0, private: 0 },
  }));
  routes.set('GET /admin/agents', () => ({ agents: [] }));
  routes.set('GET /admin/agent-pairing/requests', () => ({ requests: [] }));
  routes.set('GET /ready', () => ({
    status: 'ready',
    checks: { database: 'ok', migrations: 'ok' },
  }));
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

async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: join(SHOTS, `header-${name}.png`) });
}

async function expectInViewport(page: Page, item: Locator) {
  await item.waitFor();
  const box = await item.boundingBox();
  expect(box).not.toBeNull();
  if (!box) return;
  const { width, height } = page.viewportSize()!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(width);
  expect(box.y + box.height).toBeLessThanOrEqual(height);
}

it('keeps preferences across reloads and follows system changes only in System mode', async () => {
  const page = await browser.newPage({
    viewport: { width: 1280, height: 720 },
    colorScheme: 'dark',
  });
  try {
    await page.goto(server.url);
    const theme = page.getByRole('button', { name: /^Theme:/ });
    const menu = page.getByRole('dialog', { name: 'Theme' });
    const currentTheme = () => page.locator('html').getAttribute('data-bs-theme');
    expect(await currentTheme()).toBe('dark');
    expect(await theme.getAttribute('aria-label')).toBe('Theme: System');
    await theme.focus();
    expect(await theme.evaluate((node) => getComputedStyle(node).outlineStyle)).toBe('solid');
    await page.keyboard.press('Enter');
    await menu.waitFor();
    expect(await menu.evaluate((node) => node === document.activeElement)).toBe(true);
    await expectInViewport(page, menu);
    await shot(page, 'desktop-system');

    await page.keyboard.press('Tab');
    const light = menu.getByRole('button', { name: 'Light' });
    expect(await light.evaluate((node) => node === document.activeElement)).toBe(true);
    await page.keyboard.press('Enter');
    await menu.waitFor({ state: 'detached' });
    expect(await theme.evaluate((node) => node === document.activeElement)).toBe(true);
    await page.reload();
    await page.getByRole('button', { name: 'Theme: Light' }).waitFor();
    expect(await currentTheme()).toBe('light');
    await shot(page, 'desktop-light');

    await theme.click();
    expect(await menu.getByRole('button', { name: 'Light' }).getAttribute('aria-pressed')).toBe(
      'true',
    );
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'detached' });
    expect(await theme.evaluate((node) => node === document.activeElement)).toBe(true);

    await theme.click();
    await menu.getByRole('button', { name: 'Dark' }).click();
    await page.reload();
    await page.getByRole('button', { name: 'Theme: Dark' }).waitFor();
    await page.emulateMedia({ colorScheme: 'light' });
    expect(await currentTheme()).toBe('dark');
    await shot(page, 'desktop-dark');

    await theme.click();
    await menu.getByRole('button', { name: 'System' }).click();
    await page.reload();
    await page.getByRole('button', { name: 'Theme: System' }).waitFor();
    expect(await page.evaluate(() => localStorage.getItem('emucat.theme'))).toBe('auto');
    expect(await currentTheme()).toBe('light');
    await page.emulateMedia({ colorScheme: 'dark' });
    await expect.poll(currentTheme).toBe('dark');
  } finally {
    await page.close();
  }
});

it('navigates through sign-in, Admin and sign-out without reloading the document', async () => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  try {
    await page.goto(server.url);
    await page.evaluate(() => (document.documentElement.dataset.headerTest = 'same-document'));
    const nav = page.getByRole('navigation', { name: '', exact: true });
    const github = nav.getByRole('link', { name: 'View on GitHub' });
    const account = nav.getByRole('button', { name: 'Account menu' });
    const menu = nav.getByRole('dialog', { name: 'Account' });
    const expectGitHub = async () => {
      expect(await github.isVisible()).toBe(true);
      expect(await github.getAttribute('href')).toBe('https://github.com/davidfriscia/emucat');
      expect(await github.getAttribute('target')).toBe('_blank');
      expect(await github.getAttribute('rel')).toBe('noopener noreferrer');
    };
    const admin = nav.getByRole('link', { name: 'Admin', exact: true });
    await expectGitHub();
    expect(await admin.count()).toBe(0);
    await github.hover();
    await expect
      .poll(() =>
        github.getByText('View on GitHub').evaluate((node) => getComputedStyle(node).opacity),
      )
      .toBe('1');
    await account.click();
    await expectInViewport(page, menu);
    await shot(page, 'desktop-signed-out');
    await menu.getByRole('link', { name: 'Sign in' }).click();
    await page.getByLabel('Username').fill('header-test');
    await page.getByLabel('Password').fill('test-password');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await admin.waitFor();
    await expectGitHub();
    await account.click();
    expect(
      await menu
        .getByRole('link', { name: new RegExp(SESSION.session.user.displayName) })
        .getAttribute('href'),
    ).toBe('/account');
    await expectInViewport(page, menu);
    await shot(page, 'desktop-signed-in');

    await admin.click();
    await menu.waitFor({ state: 'detached' });
    await page.waitForURL('**/admin/agents');
    const status = page.getByRole('region', { name: 'System status' });
    await status.getByText('API online', { exact: true }).waitFor();
    expect(await status.getByText('EmuCat API').isVisible()).toBe(true);
    expect(await nav.getByRole('status').count()).toBe(0);
    await shot(page, 'admin-status');
    await account.click();
    await menu.getByRole('button', { name: 'Sign out' }).click();
    await admin.waitFor({ state: 'detached' });
    await page.waitForURL(`${server.url}/`);
    await account.click();
    await menu.getByRole('link', { name: 'Sign in' }).waitFor();
    expect(await page.locator('html').getAttribute('data-header-test')).toBe('same-document');
    expect(
      server.requests.some((r) => r.method === 'POST' && r.path === '/api/v1/auth/logout'),
    ).toBe(true);
  } finally {
    await page.close();
  }
});

it('keeps controls and dropdowns within a 320px touch viewport', async () => {
  const page = await browser.newPage({ viewport: { width: 320, height: 650 }, hasTouch: true });
  try {
    await page.goto(server.url);
    const nav = page.getByRole('navigation');
    const toggle = nav.getByRole('button', { name: 'Toggle navigation' });
    const theme = nav.getByRole('button', { name: /^Theme:/ });
    const account = nav.getByRole('button', { name: 'Account menu' });
    const themeMenu = nav.getByRole('dialog', { name: 'Theme' });
    const accountMenu = nav.getByRole('dialog', { name: 'Account' });
    const controls = [toggle, nav.getByRole('link', { name: 'View on GitHub' }), theme, account];
    for (const control of controls) await expectInViewport(page, control);
    const boxes = await Promise.all(controls.map((control) => control.boundingBox()));
    expect(new Set(boxes.map((box) => box && Math.round(box.y + box.height / 2))).size).toBe(1);
    await theme.tap();
    await expectInViewport(page, themeMenu);
    await shot(page, 'narrow-theme');
    await account.tap();
    await themeMenu.waitFor({ state: 'detached' });
    await expectInViewport(page, accountMenu);
    expect(await theme.getByText('Theme: System').isVisible()).toBe(false);
    await shot(page, 'narrow-account');
    await toggle.tap();
    await accountMenu.waitFor({ state: 'detached' });
    await nav.getByRole('link', { name: 'Catalog' }).waitFor();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  } finally {
    await page.close();
  }
});
