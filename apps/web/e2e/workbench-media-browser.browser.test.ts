import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Locator, type Page } from 'playwright-core';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { startServer, type HarnessServer } from './server';
import { runVite } from './vite-build';

let server: HarnessServer;
let browser: Browser;
const output = process.env.EMUCAT_MEDIA_BROWSER_SCREENSHOTS;

beforeAll(async () => {
  runVite(['build', '--config', 'e2e/vite.config.ts', '--logLevel', 'warn']);
  server = await startServer(fileURLToPath(new URL('./dist', import.meta.url)));
  const executablePath = process.env.EMUCAT_BROWSER_PATH;
  browser = executablePath
    ? await chromium.launch({ executablePath })
    : await chromium
        .launch({ channel: 'msedge' })
        .catch(() => chromium.launch({ channel: 'chrome' }));
  if (output) await mkdir(output, { recursive: true });
});

afterAll(async () => {
  await browser?.close();
  await server?.close();
});

async function shot(target: Locator | Page, file: string) {
  if (output) await target.screenshot({ path: join(output, file), animations: 'disabled' });
}

it('shows distinct PC floppy artwork at both sizes without changing drive eligibility', async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    await page.goto(`${server.url}/?mediaBrowser=1`);
    await page.getByRole('button', { name: 'Browse Media', exact: true }).click();
    const tool = page.getByRole('region', { name: 'Media Browser', exact: true });
    const insert = tool.getByRole('button', { name: 'Insert', exact: true });
    const check = async (label: string, icon: string, file: string) => {
      const row = tool.getByRole('row', { name: label, exact: true });
      await row.click();
      expect(await row.locator(`svg[data-icon="${icon}"]`).boundingBox()).toMatchObject({
        width: 16,
        height: 16,
      });
      expect(
        await tool.locator(`.wb-media-properties svg[data-icon="${icon}"]`).boundingBox(),
      ).toMatchObject({ width: 64, height: 64 });
      await shot(tool, file);
    };
    await check('Diagnostics Disk 1', 'floppy-525', 'floppy-360-kib.png');
    expect(await insert.isEnabled()).toBe(true);
    await tool.getByText('COMPAQ MS-DOS', { exact: true }).click();
    await tool.getByRole('button', { name: 'Companion Disks', exact: true }).click();
    await check('Companion Disk 2', 'floppy-35', 'floppy-720-kib.png');
    expect(await insert.isDisabled()).toBe(true);
  } finally {
    await page.close();
  }
});

it('uses the real Motif Workbench at 1440 × 900, including resize, insertion and clone', async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    await page.goto(`${server.url}/?mediaBrowser=1`);
    const bay = page.getByRole('region', { name: 'Media Bay', exact: true });
    const window = page.getByRole('region', { name: 'Media Browser', exact: true });
    await bay.getByRole('button', { name: 'Browse Media', exact: true }).click();
    const diagnostics = window.getByRole('row', { name: 'Diagnostics Disk 1', exact: true });
    await diagnostics.click();
    const geometry = await window.boundingBox();
    expect(geometry).toMatchObject({ width: 900, height: 560 });
    expect(geometry!.y + geometry!.height).toBeLessThan(900);
    expect(await window.evaluate((node) => node.dataset.active)).toBe('true');
    expect(
      await window
        .locator('.wb-media-properties')
        .evaluate((node) => node.scrollHeight - node.clientHeight),
    ).toBeLessThanOrEqual(1);
    expect(
      await window
        .locator('.wb-media-list')
        .evaluate((node) => node.scrollWidth - node.clientWidth),
    ).toBeLessThanOrEqual(1);
    await shot(window, '01-inspector-open.png');
    await shot(page, '05-entire-workbench.png');
    const inspector = window.getByText('Media Properties', { exact: true });
    const list = window.getByRole('grid', { name: 'Media items' });
    await inspector.click();
    expect(
      await window.getByText('COMPAQ-DIAGS-508-012968-REVK.img', { exact: true }).isVisible(),
    ).toBe(false);
    await shot(window, '02-inspector-closed.png');
    await inspector.click();
    await diagnostics.press('ArrowDown');
    expect(
      await list
        .getByRole('row', { name: 'Diagnostics Disk 2', exact: true })
        .getAttribute('aria-selected'),
    ).toBe('true');
    await window.getByText('COMPAQ MS-DOS', { exact: true }).click();
    await window.getByRole('button', { name: 'Companion Disks', exact: true }).click();
    const companion = list.getByRole('row', { name: 'Companion Disk 1', exact: true });
    const longName =
      'COMPAQ-MS-DOS-3.31D-OEM-Companion-Disk-01-Extended-Utilities-and-Reference-Material.img';
    expect(await window.getByText(longName, { exact: true }).isVisible()).toBe(true);
    const insert = window.getByRole('button', { name: 'Insert', exact: true });
    expect(await insert.isDisabled()).toBe(true);
    expect(await companion.getByRole('img', { name: 'Compatible with Drive B' }).isVisible()).toBe(
      true,
    );
    await window.getByLabel('Target drive').selectOption('1');
    expect(await insert.isEnabled()).toBe(true);
    await shot(window, '03-multiple-media-sets.png');
    await window.getByLabel('Target drive').selectOption('0');
    await shot(window, '04-drive-incompatible.png');
    await list.getByRole('row', { name: 'Companion Disk 2', exact: true }).click();
    expect(await window.getByRole('button', { name: 'Create Writable Copy' }).isDisabled()).toBe(
      true,
    );

    const splitter = window.getByRole('separator', { name: 'Resize collections pane' });
    const box = (await splitter.boundingBox())!;
    await page.mouse.move(box.x + 4, box.y + 25);
    await page.mouse.down();
    await page.mouse.move(box.x + 70, box.y + 25);
    await page.mouse.up();
    expect(Number(await splitter.getAttribute('aria-valuenow'))).toBeGreaterThan(30);
    await splitter.press('ArrowLeft');
    const edge = (await window.locator('.wb-resize-se').boundingBox())!;
    await page.mouse.move(edge.x + 3, edge.y + 3);
    await page.mouse.down();
    await page.mouse.move(edge.x - 170, edge.y - 100, { steps: 4 });
    await page.mouse.up();
    const shrunk = (await window.boundingBox())!;
    expect(shrunk.width).toBeLessThan(900);
    expect(shrunk.height).toBeLessThan(560);
    expect(await insert.isVisible()).toBe(true);
    await page.setViewportSize({ width: 600, height: 690 });
    expect((await window.boundingBox())!.width).toBeLessThan(600);
    expect(await insert.isVisible()).toBe(true);

    await page.setViewportSize({ width: 1440, height: 900 });
    await window.getByRole('button', { name: 'COMPAQ Diagnostics', exact: true }).click();
    await diagnostics.dblclick();
    await expect
      .poll(() => bay.getByLabel('Drive A media').textContent())
      .toContain('Diagnostics Disk 1 · write protected');
    expect(await insert.isDisabled()).toBe(true);

    await window.getByText('COMPAQ MS-DOS', { exact: true }).click();
    await window.getByRole('button', { name: 'System Disks', exact: true }).click();
    const confirmation = page.waitForEvent('dialog');
    const replacement = list.getByRole('row', { name: 'System Disk 1', exact: true }).dblclick();
    const dialog = await confirmation;
    await dialog.dismiss();
    await replacement;
    expect(dialog.message()).toBe('Replace Diagnostics Disk 1 in drive A?');
    expect(await bay.getByLabel('Drive A media').textContent()).toContain('Diagnostics Disk 1');
    await window.getByRole('button', { name: 'COMPAQ Diagnostics', exact: true }).click();
    await window.getByRole('button', { name: 'Create Writable Copy', exact: true }).click();
    const personal = page.getByRole('region', { name: 'Personal Floppy Library', exact: true });
    await personal.getByRole('button', { name: 'Create Local Copy', exact: true }).waitFor();
    expect(await personal.evaluate((node) => node.dataset.active)).toBe('true');
  } finally {
    await page.close();
  }
});
