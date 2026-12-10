import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Page } from 'playwright-core';
import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  evidencePackage,
  inventoryPage,
  qualificationPlan,
  verifiedPlan,
} from '../test/browser-qualification-fixtures';
import { startServer, type HarnessServer } from './server';
import { SESSION } from './version-history-fixtures';
import { runVite } from './vite-build';

const dist = join(fileURLToPath(new URL('.', import.meta.url)), 'dist-app');
const path = '/admin/browser-library/hardware/construction-qualification/batch';
let server: HarnessServer;
let browser: Browser;

beforeAll(async () => {
  runVite(['build', '--outDir', 'e2e/dist-app', '--emptyOutDir', '--logLevel', 'warn']);
  server = await startServer(dist, { fallback: 'index.html' });
  server.routes.set('GET /auth/session', () => ({ ...SESSION, browserEmulationEnabled: true }));
  server.routes.set('GET /browser/configurations', ({ query }) =>
    inventoryPage(Number(query.get('offset'))),
  );
  server.routes.set('GET /admin/browser-library/hardware/profiles', () => ({
    items: [],
    nextOffset: null,
  }));
  server.routes.set(`POST ${path}/dry-run`, () => qualificationPlan);
  server.routes.set(`POST ${path}/publish`, () => verifiedPlan);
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

async function screenshot(page: Page, filename: string) {
  const output = process.env.EMUCAT_BROWSER_SCREENSHOTS;
  if (!output) return;
  mkdirSync(output, { recursive: true });
  await page.screenshot({ path: join(output, filename), fullPage: true });
}

it('browses late-page IBM hardware and reviews and publishes a file through the built web app', async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  try {
    await page.goto(`${server.url}/browser-vms/new`);
    const family = page.getByLabel('Hardware family');
    await family.selectOption({ label: 'IBM PC XT 5160' });
    await family.selectOption({ label: 'IBM PC AT 5170' });
    await page.getByLabel('VM name', { exact: true }).fill('IBM PC AT 5170 demonstration');
    const { profileId, tupleId } = evidencePackage.entries[0]!;
    await page.getByLabel('Hardware profile').selectOption(profileId);
    await page
      .getByLabel('Configuration', { exact: true })
      .selectOption(`${profileId}/1/${tupleId}/abi3`);
    await page.getByLabel(/Compatible storage configuration/).selectOption('at-type-2');
    expect(await page.getByText('ABI 3 · Validated', { exact: true }).isVisible()).toBe(true);
    await screenshot(page, 'b56-browser-vm-creator.png');
    await page.goto(`${server.url}/admin/browser-hardware`);
    await page.getByRole('button', { name: 'Qualification Management' }).click();
    await page.getByLabel('Qualification evidence package').setInputFiles({
      name: 'synthetic-evidence.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(evidencePackage)),
    });
    await page.getByRole('button', { name: 'Run dry run' }).click();
    await page.getByText('1 in package; 2 other').waitFor();
    const publish = page.getByRole('button', { name: 'Publish approved batch' });
    expect(await publish.isDisabled()).toBe(true);
    await screenshot(page, 'b56-qualification-dry-run.png');
    await page.getByLabel(/I approve this exact package digest/).check();
    await publish.click();
    await page.getByText(/Final verification passed/).waitFor();
    await screenshot(page, 'b56-qualification-verified.png');
    expect(
      server.requests.filter((request) => request.path.endsWith('/batch/publish')),
    ).toHaveLength(1);
  } finally {
    await page.close();
  }
});
