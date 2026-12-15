import { browserCreatorConfigurationSchema, createBrowserVmSchema } from '@emucat/contracts';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Page } from 'playwright-core';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { z } from 'zod';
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
const deskProInventory = process.env.EMUCAT_DESKPRO_CREATOR_INVENTORY;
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
    expect(await page.getByLabel('Hardware profile').count()).toBe(0);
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

it.skipIf(!deskProInventory)(
  'selects every HDD on seven published DeskPro hardware groups',
  async () => {
    const items = z
      .array(browserCreatorConfigurationSchema)
      .parse(JSON.parse(readFileSync(deskProInventory!, 'utf8')));
    const inventory = server.routes.get('GET /browser/configurations')!;
    server.routes.set('GET /browser/configurations', ({ query }) => {
      const offset = Number(query.get('offset'));
      return {
        items: items.slice(offset, offset + 50),
        nextOffset: offset + 50 < items.length ? offset + 50 : null,
      };
    });
    const page = await browser.newPage();
    try {
      await page.route('**/api/v1/browser/vms', async (route) => {
        const data = createBrowserVmSchema.parse(route.request().postDataJSON());
        await route.fulfill({ json: { emulatorType: data.emulatorType, vmName: data.vmName } });
      });
      const configurations = [
        '640 KiB RAM, IBM CGA, Rev F, US84, A: 1200 KiB / B: 1200 KiB',
        '2 MiB RAM, IBM EGA, Rev E, US84, A: 1200 KiB / B: 1200 KiB',
        '4 MiB RAM, IBM EGA, Rev F, US84, A: 1200 KiB / B: 1200 KiB',
        '2 MiB RAM, IBM VGA, Rev J.4, US84, A: 1200 KiB / B: 1200 KiB',
        '4 MiB RAM, IBM VGA, Rev J.4, US84, A: 1200 KiB / B: 1440 KiB',
        '4 MiB RAM, IBM VGA, Rev J.4, US84, A: 1440 KiB / B: 1200 KiB',
        '4 MiB RAM, IBM VGA, Rev J.4, US84, A: 1440 KiB / B: 1440 KiB',
      ];
      const seen = new Set<string>();
      for (const label of configurations) {
        let hardwareFacts: string | undefined;
        for (const [type, chs, bytes] of [
          [1, '306 × 4 × 17 × 512', 10653696],
          [2, '615 × 4 × 17 × 512', 21411840],
          [5, '940 × 6 × 17 × 512', 49090560],
        ] as const) {
          await page.goto(`${server.url}/browser-vms/new`);
          await page.getByLabel('Hardware family').selectOption('compaq/deskpro386');
          const selector = page.getByLabel('Configuration', { exact: true });
          expect(await selector.locator('option').count()).toBe(8);
          const group = (await selector.selectOption({ label: `${label} · ABI 3` }))[0];
          const disk = page.getByLabel(/Compatible storage configuration/);
          expect(await disk.locator('option').count()).toBe(4);
          const id = `compaq-type-${type}`;
          await disk.selectOption(id);
          const option = await disk.locator('option:checked').textContent();
          expect(option).toContain(chs);
          expect(option?.replace(/\D/g, '')).toContain(String(bytes));
          expect(await page.getByText('ABI 3 · Validated', { exact: true }).isVisible()).toBe(true);
          const facts = await page.locator('dl.vm-facts').innerText();
          hardwareFacts ??= facts;
          expect(facts).toBe(hardwareFacts);
          const exact = items.filter(
            (item) =>
              item.reasons.length === 0 &&
              item.construction?.deskProStorageGroup === group &&
              item.diskSlots[0]?.templates.some((disk) => disk.id === id),
          );
          expect(exact).toHaveLength(1);
          const { profileId, revision, tupleId, construction } = exact[0]!;
          const name = `Creator matrix ${tupleId}`;
          await page.getByLabel('VM name', { exact: true }).fill(name);
          const posted = page.waitForRequest(
            (request) =>
              request.method() === 'POST' && request.url().endsWith('/api/v1/browser/vms'),
          );
          await page.getByRole('button', { name: 'Create private VM' }).click();
          expect((await posted).postDataJSON()).toMatchObject({
            vmName: name,
            hardware: { profileId, revision, tupleId },
            constructionDigest: construction?.definitionDigest,
            diskTemplateId: id,
          });
          await page.waitForURL(`${server.url}/vms/pcjs/${encodeURIComponent(name)}`);
          seen.add(tupleId);
        }
      }
      expect(seen.size).toBe(21);
    } finally {
      server.routes.set('GET /browser/configurations', inventory);
      await page.close();
    }
  },
  90_000,
);
