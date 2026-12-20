import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Locator, type Page } from 'playwright-core';
import sharp from 'sharp';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import {
  ADMIN_PASSWORD,
  insertMedia,
  signedInAdmin,
  startBrowserApp,
  type BrowserTestContext,
} from '../test/browser-app.js';
import { BROWSER_FIXTURE_NAME, seedBrowserVm } from '../test/browser-vm-fixture.js';

const WEB = fileURLToPath(new URL('../../web/', import.meta.url));
let context: BrowserTestContext | undefined;
let web: ChildProcess | undefined;
let browser: Browser | undefined;
let webUrl: string;

beforeAll(async () => {
  context = await startBrowserApp({ browserEmulationEnabled: true });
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

it('renders Browser VM covers with the correct access before and after publication revocation', async () => {
  if (!browser || !context) throw new Error('Browser or API did not start');
  const { storageRoot } = context;
  const api = `${webUrl}/api/v1`;
  const identity = { emulatorType: 'pcjs', vmName: BROWSER_FIXTURE_NAME };
  const ownerPath = `/vms/pcjs/${encodeURIComponent(identity.vmName)}`;
  const ownerId = randomUUID();
  const password = randomUUID();
  const hash = await context.dependencies.passwords.hash(password);
  for (const [id, username] of [
    [ownerId, 'catalog-owner'],
    [randomUUID(), 'catalog-visitor'],
  ] as const) {
    await context.pool.execute(
      "INSERT INTO users (id, username, display_name, role, password_hash) VALUES (?, ?, ?, 'user', ?)",
      [id, username, username, hash],
    );
  }
  await seedBrowserVm(context.pool, ownerId);
  const cover = await insertMedia(context, identity, { isMain: true });
  const image = await sharp({
    create: { width: 640, height: 480, channels: 3, background: '#008080' },
  })
    .jpeg()
    .toBuffer();
  await Promise.all(
    [cover.jpegKey, cover.thumbnailKey].map((key) => writeFile(join(storageRoot, key), image)),
  );
  await context.pool.execute('UPDATE vm_media SET uploaded_by_user_id = ? WHERE id = ?', [
    ownerId,
    cover.id,
  ]);
  const ownerCover = `/api/v1/browser/media/${cover.id}/thumbnail`;
  const publicCover = `/api/v1/catalog/media/${cover.id}/thumbnail`;
  const owned = (page: Page) => page.getByRole('region', { name: 'My browser virtual machines' });
  const card = (scope: Page | Locator) =>
    scope.getByRole('link', { name: identity.vmName, exact: true });
  async function expectImage(locator: Locator, path: string) {
    await locator.waitFor();
    await locator.scrollIntoViewIfNeeded();
    expect(await locator.getAttribute('src')).toBe(path);
    await expect
      .poll(() => locator.evaluate((element) => Number(Reflect.get(element, 'naturalWidth'))))
      .toBe(640);
  }

  const [owner, visitor, anonymous] = await Promise.all([
    browser.newPage(),
    browser.newPage(),
    browser.newPage(),
  ]);
  try {
    for (const [page, username] of [
      [owner, 'catalog-owner'],
      [visitor, 'catalog-visitor'],
    ] as const) {
      expect(
        (await page.request.post(`${api}/auth/login`, { data: { username, password } })).status(),
      ).toBe(200);
    }
    await owner.goto(`${webUrl}${ownerPath}`);
    await owner.getByRole('button', { name: 'Publish VM', exact: true }).click();
    await owner.getByRole('link', { name: 'View public page', exact: true }).waitFor();

    for (const page of [anonymous, visitor, owner]) {
      await page.goto(`${webUrl}/?emulator=pcjs`);
      const publicCard = card(page).and(page.locator('a[href^="/catalog/vms/pcjs/"]'));
      await expectImage(
        page.getByRole('article').filter({ has: publicCard }).locator('img'),
        publicCover,
      );
    }
    await expectImage(
      owned(owner)
        .getByRole('article')
        .filter({ has: card(owner) })
        .locator('img'),
      ownerCover,
    );
    expect(await card(owned(visitor)).count()).toBe(0);
    expect((await visitor.request.get(`${webUrl}${ownerCover}`)).status()).toBe(404);

    await card(owned(owner)).click();
    await owner.getByRole('button', { name: 'Make private', exact: true }).click();
    await owner.getByRole('button', { name: 'Publish VM', exact: true }).waitFor();
    for (const page of [anonymous, visitor]) {
      await page.reload();
      await page.getByRole('heading', { name: 'Nothing matches' }).waitFor();
      expect(await card(page).count()).toBe(0);
      expect((await page.request.get(`${webUrl}${publicCover}`)).status()).toBe(404);
      expect((await page.request.get(`${api}/catalog${ownerPath}?view=unified`)).status()).toBe(
        404,
      );
    }
    expect((await visitor.request.get(`${api}/browser${ownerPath}`)).status()).toBe(404);
    await owner
      .getByRole('button', { name: 'View the main screenshot at full resolution' })
      .click();
    await expectImage(
      owner.getByRole('dialog').locator('img'),
      ownerCover.replace('/thumbnail', '/full'),
    );
  } finally {
    await Promise.all([owner.close(), visitor.close(), anonymous.close()]);
  }
});
