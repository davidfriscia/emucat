import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser } from 'playwright-core';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import {
  ADMIN_PASSWORD,
  signedInAdmin,
  startBrowserApp,
  type BrowserTestContext,
} from '../test/browser-app.js';

const WEB = fileURLToPath(new URL('../../web/', import.meta.url));
let context: BrowserTestContext | undefined;
let web: ChildProcess | undefined;
let browser: Browser | undefined;
let webUrl: string;

beforeAll(async () => {
  context = await startBrowserApp();
  await signedInAdmin(context);
  const apiUrl = await context.app.listen({ host: '127.0.0.1', port: 0 });
  const vite = spawn(
    process.execPath,
    [join(WEB, 'node_modules', 'vite', 'bin', 'vite.js'), '--port', '0'],
    { cwd: WEB, env: { ...process.env, NO_COLOR: '1', VITE_API_PROXY_TARGET: apiUrl } },
  );
  web = vite;
  let output = '';
  vite.stdout.setEncoding('utf8').on('data', (data: string) => (output += data));
  vite.stderr.setEncoding('utf8').on('data', (data: string) => (output += data));
  webUrl = await vi.waitFor(
    () => {
      const url = output.match(/Local:\s+(http:\/\/127\.0\.0\.1:\d+)/)?.[1];
      if (!url) throw new Error(`Local Vite URL not found:\n${output}`);
      return url;
    },
    { timeout: 30_000 },
  );
  const executablePath = process.env.EMUCAT_BROWSER_PATH;
  browser = executablePath
    ? await chromium.launch({ executablePath })
    : await chromium
        .launch({ channel: 'msedge' })
        .catch(() => chromium.launch({ channel: 'chrome' }));
});

afterAll(async () => {
  try {
    await browser?.close();
  } finally {
    try {
      if (web?.exitCode === null && web.signalCode === null) {
        const closed = once(web, 'exit');
        web.kill();
        await closed;
      }
    } finally {
      await context?.close();
    }
  }
});

it('signs in and out through the header against the real API and protects the Admin route', async () => {
  if (!browser) throw new Error('Browser did not start');
  const page = await browser.newPage();
  try {
    await page.goto(`${webUrl}/admin`);
    await page.getByRole('heading', { name: 'Sign in' }).waitFor();
    expect(new URL(page.url()).searchParams.get('next')).toBe('/admin');
    await page.goto(webUrl);
    const header = page.getByRole('navigation', { name: '', exact: true });
    const account = header.getByRole('button', { name: 'Account menu' });
    const menu = header.getByRole('dialog', { name: 'Account' });
    const admin = header.getByRole('link', { name: 'Admin', exact: true });
    const documentAtStart = await page.evaluate(() => performance.timeOrigin);
    expect(await admin.count()).toBe(0);
    await account.click();
    await menu.getByRole('link', { name: 'Sign in' }).click();
    await page.getByLabel('Username').fill('admin');
    await page.getByLabel('Password').fill(ADMIN_PASSWORD);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await admin.click();
    await page.waitForURL('**/admin/agents');
    await page
      .getByRole('region', { name: 'System status' })
      .getByText('API online', { exact: true })
      .waitFor();
    await account.click();
    await menu.getByRole('link', { name: /The Admin/ }).waitFor();
    const logout = page.waitForResponse(
      (response) =>
        response.url().endsWith('/auth/logout') && response.request().method() === 'POST',
    );
    await menu.getByRole('button', { name: 'Sign out' }).click();
    expect((await logout).status()).toBe(204);
    await admin.waitFor({ state: 'detached' });
    await page.waitForURL(`${webUrl}/`);
    await account.click();
    await menu.getByRole('link', { name: 'Sign in' }).waitFor();
    expect(await page.evaluate(() => performance.timeOrigin)).toBe(documentAtStart);
    expect(
      (await (await page.request.get(`${webUrl}/api/v1/auth/session`)).json()).session,
    ).toBeNull();
  } finally {
    await page.close();
  }
});
