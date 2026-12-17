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
const chromeOutput = process.env.EMUCAT_WORKBENCH_CHROME_SCREENSHOTS;
const polishOutput = process.env.EMUCAT_WORKBENCH_POLISH_SCREENSHOTS;
const keyboardOutput = process.env.EMUCAT_WORKBENCH_KEYBOARD_SCREENSHOTS;

beforeAll(async () => {
  runVite(['build', '--config', 'e2e/vite.config.ts', '--logLevel', 'warn']);
  server = await startServer(fileURLToPath(new URL('./dist', import.meta.url)));
  const executablePath = process.env.EMUCAT_BROWSER_PATH;
  browser = executablePath
    ? await chromium.launch({ executablePath })
    : await chromium
        .launch({ channel: 'msedge' })
        .catch(() => chromium.launch({ channel: 'chrome' }));
  for (const directory of [output, chromeOutput, polishOutput, keyboardOutput])
    if (directory) await mkdir(directory, { recursive: true });
});

afterAll(async () => {
  await browser?.close();
  await server?.close();
});

function screenshots(directory: string | undefined) {
  return async (target: Locator | Page, file: string) => {
    if (directory) await target.screenshot({ path: join(directory, file), animations: 'disabled' });
  };
}

const shot = screenshots(output);
const capture = screenshots(chromeOutput);
const polish = screenshots(polishOutput);
const keyboardShot = screenshots(keyboardOutput);

async function openKeyboardFixture(page: Page, model: string, vm = 'a') {
  await page.goto(`${server.url}/?keyboardFixture=${model}&vm=${vm}`);
  const nav = page.getByRole('navigation', { name: 'Workbench menu' });
  await nav.locator('summary', { hasText: /^Window$/ }).press('Enter');
  await nav.getByRole('button', { name: 'Virtual Keyboard', exact: true }).press('Enter');
  return page.getByRole('region', { name: 'Virtual Keyboard', exact: true });
}

async function keyboardView(window: Locator, submenu: string, option: string) {
  await window.locator('summary', { hasText: /^View$/ }).press('ArrowDown');
  await window.getByText(submenu, { exact: true }).press('ArrowRight');
  await window.getByRole('menuitemradio', { name: option }).press('Enter');
}

it('fits and renders every D5-R1 profile without clipping or replacing the key targets', async () => {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
  });
  try {
    for (const [id, model, count, dims] of [
      [
        'us83',
        'US83',
        83,
        [
          [798, 300],
          [992, 344],
          [1166, 384],
        ],
      ],
      [
        'us84',
        'US84',
        84,
        [
          [798, 300],
          [992, 344],
          [1166, 384],
        ],
      ],
      [
        'us101',
        'ANSI101',
        101,
        [
          [834, 362],
          [1036, 421],
          [1218, 474],
        ],
      ],
      [
        'iso102',
        'ISO102',
        102,
        [
          [834, 362],
          [1036, 421],
          [1218, 474],
        ],
      ],
      [
        'us62',
        'US62',
        62,
        [
          [605, 300],
          [750, 344],
          [881, 384],
        ],
      ],
    ] as const) {
      const tool = await openKeyboardFixture(page, id);
      expect(await tool.locator('.wb-title > strong').textContent()).toBe(
        `Virtual Keyboard — ${model}`,
      );
      expect(await tool.locator('.wb-title button').count()).toBe(2);
      expect(await tool.locator('select').count()).toBe(0);
      expect(await tool.locator('.wb-keydeck button:disabled').count()).toBe(count);
      expect(
        await tool
          .locator('.wb-keydeck button')
          .first()
          .evaluate((element) => {
            const style = getComputedStyle(element);
            return [style.paddingTop, style.borderTopWidth, style.backgroundColor];
          }),
      ).toEqual(['0px', '0px', 'rgba(0, 0, 0, 0)']);
      expect(await tool.getByRole('img', { name: /Lock: unknown/ }).count()).toBe(
        model === 'US83' || model === 'US62' ? 0 : 3,
      );
      for (const legend of model === 'ISO102' ? ['US English', 'Italian'] : ['']) {
        if (legend) await keyboardView(tool, 'Keyboard legends', legend);
        for (const [index, size] of ['Compact', 'Standard', 'Large'].entries()) {
          await keyboardView(tool, 'Size', size);
          const [width, height] = dims[index]!;
          expect(await tool.boundingBox()).toMatchObject({ width, height });
          await page.evaluate(() => document.fonts.ready);
          for (const [w, h] of [
            [1440, 900],
            [1280, 720],
            [1920, 1080],
          ] as const) {
            await page.setViewportSize({ width: w, height: h });
            await expect
              .poll(() =>
                tool.evaluate((element) => {
                  const parent = element.closest('.wb-desktop')!.getBoundingClientRect();
                  const window = element.getBoundingClientRect();
                  return (
                    window.right <= parent.right &&
                    window.bottom <= parent.bottom &&
                    Array.from(
                      element.querySelectorAll('.wb-keydeck button, .wb-keyboard-status span'),
                    ).every((node) => {
                      const box = node.getBoundingClientRect();
                      return box.right <= window.right && box.bottom <= window.bottom;
                    })
                  );
                }),
              )
              .toBe(true);
          }
          await page.setViewportSize({ width: 1440, height: 900 });
          await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
          await keyboardShot(
            tool,
            `${model}${legend ? (legend === 'Italian' ? '-it-IT' : '-en-US') : ''}-${size}.png`,
          );
        }
      }
    }
    const unknown = await openKeyboardFixture(page, 'unrecognized');
    expect(await unknown.getByRole('status').textContent()).toMatch(/unknown or unsupported/i);
    expect(await unknown.locator('[data-key]').count()).toBe(0);
  } finally {
    await page.close();
  }
}, 120_000);

it('preserves ISO hit areas, per-VM legends and preferred size across viewport changes and reload', async () => {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
  });
  try {
    const tool = await openKeyboardFixture(page, 'iso102');
    const enter = tool.locator('[data-key="Enter"]');
    const hit = () =>
      enter.evaluate((key) => {
        const rect = key.getBoundingClientRect();
        const deck = key.closest('.wb-keydeck')!.getBoundingClientRect();
        return [
          [0.08, 0.25],
          [0.08, 0.75],
          [0.6, 0.75],
        ]
          .map(([x = 0, y = 0]) =>
            document
              .elementFromPoint(rect.x + rect.width * x, rect.y + rect.height * y)
              ?.closest('[data-key]')
              ?.getAttribute('data-key'),
          )
          .concat(
            document
              .elementFromPoint(deck.x + 7 + 1.75 * 44, deck.y + 7 + 5.25 * 44)
              ?.closest('[data-key]')
              ?.getAttribute('data-key'),
          );
      });
    expect(await hit()).toEqual(['Enter', 'IntlHash', 'Enter', 'IntlBackslash']);
    await enter.evaluate((element) => element.setAttribute('data-probe', 'same'));
    await keyboardView(tool, 'Keyboard legends', 'Italian');
    expect(await hit()).toEqual(['Enter', 'IntlHash', 'Enter', 'IntlBackslash']);
    expect(await enter.getAttribute('data-probe')).toBe('same');
    expect(await tool.locator('[data-key="Digit3"]').getAttribute('aria-label')).toContain('£');
    await keyboardView(tool, 'Size', 'Large');
    await page.setViewportSize({ width: 1000, height: 720 });
    await expect.poll(async () => (await tool.boundingBox())?.width).toBe(834);
    await page.setViewportSize({ width: 600, height: 690 });
    await expect
      .poll(() => tool.getByRole('status').textContent())
      .toMatch(/no complete keyboard profile/i);
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect.poll(async () => (await tool.boundingBox())?.width).toBe(1218);
    expect(
      await (
        await openKeyboardFixture(page, 'iso102', 'b')
      )
        .locator('.wb-keyboard-status')
        .textContent(),
    ).toContain('US English');
    expect(
      await (
        await openKeyboardFixture(page, 'iso102')
      )
        .locator('.wb-keyboard-status')
        .textContent(),
    ).toContain('Italian');
    const ansi = await openKeyboardFixture(page, 'us101');
    await ansi.locator('summary', { hasText: /^View$/ }).press('ArrowDown');
    expect(await ansi.getByText('Keyboard legends', { exact: true }).count()).toBe(0);
  } finally {
    await page.close();
  }
});

async function expectSystemButtonGap(title: Locator, color: number[]) {
  const png = await title.screenshot();
  const highlight = [242, 239, 227, 255];
  const shadow = [104, 102, 93, 255];
  const { upperHighlightContinuous, pixels } = await title.page().evaluate(
    async ({ png, points, highlight }) => {
      const image = new Image();
      image.src = `data:image/png;base64,${png}`;
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = image.width;
      canvas.height = image.height;
      const context = canvas.getContext('2d');
      if (!context) throw new Error('Expected a canvas context to sample the title bevel');
      context.drawImage(image, 0, 0);
      return {
        upperHighlightContinuous: context
          .getImageData(0, 0, image.width, 1)
          .data.every((channel, index) => channel === highlight[index % 4]),
        pixels: points.map(({ x, y }) => Array.from(context.getImageData(x, y, 1, 1).data)),
      };
    },
    {
      png: png.toString('base64'),
      highlight,
      points: [
        { x: 0, y: 8 },
        { x: 10, y: 1 },
        { x: 10, y: 2 },
        { x: 10, y: 3 },
        { x: 10, y: 16 },
        { x: 10, y: 17 },
        { x: 10, y: 18 },
        { x: 10, y: 19 },
      ],
    },
  );
  expect(upperHighlightContinuous).toBe(true);
  expect(pixels).toEqual([color, color, color, highlight, shadow, color, shadow, highlight]);
}

it('keeps every available tool reachable with several windows open', async () => {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
  });
  const names = [
    'Display',
    'Machine Control',
    'Media Bay',
    'Virtual Keyboard',
    'Media Browser',
    'Personal Floppy Library',
    'Session Media Pool',
    'Storage Manager',
  ];
  try {
    await page.goto(`${server.url}/?mediaBrowser=1`);
    const menu = page.getByRole('navigation', { name: 'Workbench menu' }).locator('summary', {
      hasText: /^Window$/,
    });
    const popup = menu.locator('..').locator('.wb-menu-items');
    const taskbar = page.locator('.wb-taskbar');
    const tool = (name: string) => page.getByRole('region', { name, exact: true });
    const task = (name: string) => taskbar.getByRole('button', { name, exact: true });
    expect(await taskbar.locator('details').count()).toBe(0);
    await menu.press('Enter');
    expect(await popup.getByRole('button').allTextContents()).toEqual([
      ...names,
      'Restore Default Geometry',
    ]);
    await page.keyboard.press('Tab');
    expect(await popup.locator(':focus-visible').textContent()).toBe('Display');
    await polish(page, '01-window-menu.png');
    await menu.press('Escape');

    for (const name of names.slice(3)) {
      await menu.press('Enter');
      await popup.getByRole('button', { name, exact: true }).press('Enter');
      expect(await tool(name).getAttribute('data-active')).toBe('true');
    }

    const icons = new Set<string>();
    for (const name of names) {
      const icon = task(name).locator('svg');
      expect(await icon.getAttribute('aria-hidden')).toBe('true');
      expect(await icon.getAttribute('focusable')).toBe('false');
      expect(await icon.boundingBox()).toMatchObject({ width: 16, height: 16 });
      icons.add((await icon.getAttribute('data-icon')) ?? '');
    }
    expect(icons.size).toBe(names.length);
    expect((await taskbar.boundingBox())?.height).toBe(30);
    await task('Media Browser').click();
    expect(await task('Media Browser').getAttribute('aria-pressed')).toBe('true');
    expect(await task('Display').getAttribute('aria-pressed')).toBe('false');
    await expectSystemButtonGap(tool('Media Browser').locator('.wb-title'), [73, 103, 141, 255]);
    await expectSystemButtonGap(tool('Display').locator('.wb-title'), [150, 149, 138, 255]);

    for (const name of names) {
      const title = tool(name).locator('.wb-title');
      const geometry = await title.evaluate((node) => {
        const bar = node.getBoundingClientRect();
        const button = node.querySelector('summary')?.getBoundingClientRect();
        if (!button) throw new Error('Expected the system menu button');
        return {
          left: button.left - bar.left,
          top: button.top - bar.top - 1,
          bottom: bar.bottom - 1 - button.bottom,
          height: button.height,
          width: button.width,
        };
      });
      expect(geometry).toEqual({ left: 1, top: 2, bottom: 2, height: 14, width: 21 });
    }
    await polish(page, '02-desktop.png');
    await polish(taskbar, '03-taskbar.png');
    await polish(tool('Media Browser').locator('.wb-title'), '04-active-media-title.png');
    await polish(tool('Display').locator('.wb-title'), '05-inactive-display-title.png');
    await polish(tool('Machine Control').locator('.wb-title'), '06-inactive-control-title.png');

    await page.setViewportSize({ width: 600, height: 690 });
    await expect.poll(async () => (await tool('Media Browser').boundingBox())?.width).toBe(576);
    await polish(taskbar, '07-narrow-taskbar.png');
    const footer = await taskbar.boundingBox();
    if (!footer) throw new Error('Expected a visible taskbar');
    expect(footer.height).toBeGreaterThan(30);
    expect(await taskbar.evaluate((node) => node.scrollWidth)).toBe(600);
    for (const name of names) {
      const box = await task(name).boundingBox();
      if (!box) throw new Error(`Missing taskbar window button: ${name}`);
      expect(box.x + box.width).toBeLessThanOrEqual(600);
      expect(box.y + box.height).toBeLessThanOrEqual(690);
    }
    await task('Display').press('Enter');
    expect(await task('Display').getAttribute('aria-pressed')).toBe('true');
    expect(await tool('Display').getAttribute('data-active')).toBe('true');
  } finally {
    await page.close();
  }
});

it('preserves Workbench chrome interactions and exact display geometry', async () => {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
  });
  const bounds = async (target: Locator) => {
    const box = await target.boundingBox();
    if (!box) throw new Error('Expected visible Workbench chrome');
    return box;
  };
  const drag = async (target: Locator, dx: number, dy: number) => {
    const { x, y, width, height } = await bounds(target);
    const startX = x + Math.floor(width / 2);
    const startY = y + Math.floor(height / 2);
    await page.mouse.move(startX, startY);
    await page.mouse.down();
    await page.mouse.move(startX + dx, startY + dy, { steps: 4 });
    await page.mouse.up();
  };
  const tool = (name: string) => page.getByRole('region', { name, exact: true });
  try {
    await page.goto(`${server.url}/?mediaBrowser=1`);
    const display = tool('Display');
    const control = tool('Machine Control');
    const bay = tool('Media Bay');
    const menuBar = page.getByRole('navigation', { name: 'Workbench menu' });
    const menu = menuBar.locator('summary', { hasText: /^Window$/ });
    const popup = menuBar.locator('details[open] > .wb-menu-items');
    const screen = display.locator('.wb-screen');
    const controlTitle = control.locator('.wb-title');
    const start = control.getByRole('button', { name: 'Start', exact: true });
    const topEdge = (target: Locator) =>
      target.evaluate((node) => getComputedStyle(node).borderTopColor);
    expect(await topEdge(menu)).toBe('rgba(0, 0, 0, 0)');
    expect(await topEdge(start)).toBe('rgb(242, 239, 227)');
    expect(await display.getAttribute('data-active')).toBe('true');
    expect(await control.getAttribute('data-active')).toBe('false');
    await capture(page, '01-desktop-closed.png');
    await capture(menuBar, '02-menu-bar.png');
    await capture(display, '03-emulator-display.png');
    await capture(control, '04-machine-control.png');
    await capture(bay, '05-media-bay.png');

    await page.keyboard.press('Tab');
    expect(await menuBar.locator('summary:focus-visible').textContent()).toBe('Session');
    await page.keyboard.press('Tab');
    expect(await menu.evaluate((node) => node.matches(':focus-visible'))).toBe(true);
    await page.keyboard.press('Enter');
    await popup.waitFor();
    expect(await topEdge(menu)).toBe('rgb(104, 102, 93)');
    expect((await bounds(popup)).y).toBe((await bounds(menu)).y + (await bounds(menu)).height);
    expect((await bounds(popup)).x).toBe((await bounds(menu)).x);
    await page.keyboard.press('Tab');
    expect(await popup.locator('button:focus-visible').textContent()).toBe('Display');
    await capture(page, '06-desktop-open.png');
    await capture(popup, '07-popup-menu.png');
    await page.keyboard.press('Escape');
    expect(await popup.isVisible()).toBe(false);
    expect(await menu.evaluate((node) => node === document.activeElement)).toBe(true);
    await menu.hover();
    await popup.waitFor();
    await page.locator('.wb-desktop').click({ position: { x: 775, y: 10 } });
    expect(await popup.isVisible()).toBe(false);

    const controlBefore = await bounds(control);
    await drag(controlTitle, -360, 54);
    expect(await bounds(control)).toEqual({
      ...controlBefore,
      x: controlBefore.x - 360,
      y: controlBefore.y + 54,
    });
    expect(await control.getAttribute('data-active')).toBe('true');
    expect(await display.getAttribute('data-active')).toBe('false');
    await capture(page, '08-overlap.png');
    await capture(controlTitle, '09-active-title.png');
    await capture(display.locator('.wb-title'), '10-inactive-title.png');
    const system = controlTitle.locator('summary');
    await start.focus();
    await page.keyboard.press('Shift+Tab');
    expect(await system.evaluate((node) => node.matches(':focus-visible'))).toBe(true);
    await capture(controlTitle, '11-focused-system-button.png');
    await system.press('Enter');
    const minimize = control.getByRole('button', { name: 'Minimize', exact: true });
    await minimize.press('Enter');
    expect(await control.isVisible()).toBe(false);
    expect(await display.getAttribute('data-active')).toBe('true');
    const taskbar = page.locator('.wb-taskbar');
    await taskbar.getByRole('button', { name: 'Machine Control', exact: true }).click();
    expect(await control.getAttribute('data-active')).toBe('true');
    await display.locator('.wb-title strong').click();
    expect(await display.getAttribute('data-active')).toBe('true');
    expect(await control.getAttribute('data-active')).toBe('false');
    expect(Number(await display.evaluate((node) => node.style.zIndex))).toBeGreaterThan(
      Number(await control.evaluate((node) => node.style.zIndex)),
    );

    await bay.getByRole('button', { name: 'Browse Media', exact: true }).click();
    const media = tool('Media Browser');
    await media.getByRole('row', { name: 'Diagnostics Disk 1', exact: true }).click();
    const mediaBefore = await bounds(media);
    await capture(media, '12-media-browser.png');
    await drag(media.locator('.wb-resize-se'), -100, -60);
    const resized = {
      ...mediaBefore,
      width: mediaBefore.width - 100,
      height: mediaBefore.height - 60,
    };
    expect(await bounds(media)).toEqual(resized);
    await capture(media, '13-media-browser-resized.png');
    await media.locator('.wb-title strong').dblclick();
    expect((await bounds(media)).width).toBe(1432);
    await media.locator('.wb-title strong').dblclick();
    expect(await bounds(media)).toEqual(resized);
    const mediaSystem = media.locator('.wb-title summary');
    await mediaSystem.press('Enter');
    await media.getByRole('button', { name: 'Lower', exact: true }).press('Enter');
    expect(await media.getAttribute('data-active')).toBe('false');
    await taskbar.getByRole('button', { name: 'Media Browser', exact: true }).click();
    await mediaSystem.press('Enter');
    await media.getByRole('button', { name: 'Close', exact: true }).press('Enter');
    expect(await media.isVisible()).toBe(false);

    for (const [name, file] of [
      ['Virtual Keyboard', '14-virtual-keyboard.png'],
      ['Storage Manager', '15-storage-manager.png'],
    ] as const) {
      await menu.press('Enter');
      await popup.getByRole('button', { name, exact: true }).press('Enter');
      const window = tool(name);
      expect(await window.getAttribute('data-active')).toBe('true');
      await capture(window, file);
      await window.locator('.wb-title summary').press('Enter');
      await window.getByRole('button', { name: 'Close', exact: true }).press('Enter');
    }

    const displayTask = taskbar.getByRole('button', { name: 'Display', exact: true });
    await displayTask.click();
    const initial = await bounds(screen);
    expect(initial).toMatchObject({ width: 640, height: 480 });
    const size = display.getByLabel('Size');
    await size.selectOption('480');
    expect(await bounds(screen)).toMatchObject({ width: 480, height: 360 });
    const fullscreen = display.getByRole('button', { name: 'Fullscreen', exact: true });
    await fullscreen.click();
    await expect
      .poll(() => page.evaluate(() => document.fullscreenElement?.className))
      .toBe('wb-display');
    await expect.poll(() => bounds(screen)).toMatchObject({ width: 1200, height: 900 });
    await page.evaluate(() => document.exitFullscreen());
    await expect.poll(async () => (await bounds(screen)).width).toBe(480);
    await size.selectOption('Default');
    expect(await bounds(screen)).toEqual(initial);
    expect(
      await screen.evaluate(
        (node) => node.scrollWidth === node.clientWidth && node.scrollHeight === node.clientHeight,
      ),
    ).toBe(true);
  } finally {
    await page.close();
  }
});

it('shows distinct floppy and CD-ROM artwork at both sizes without changing drive eligibility', async () => {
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

    await tool.getByRole('button', { name: 'Optical example', exact: true }).click();
    await check('Example data CD', 'optical', 'optical-data-cd.png');
    expect(await tool.getByText('ISO (CD-ROM)', { exact: true }).isVisible()).toBe(true);
    expect(await tool.locator('.wb-media-properties').getByText('650 MiB').isVisible()).toBe(true);
    expect(await insert.isDisabled()).toBe(true);
    expect(await tool.getByRole('button', { name: 'Create Writable Copy' }).isDisabled()).toBe(
      true,
    );
    await tool.locator('summary', { hasText: 'Filters' }).click();
    await tool.getByRole('checkbox', { name: 'Compatible only' }).check();
    expect(await tool.getByRole('row', { name: 'Example data CD' }).count()).toBe(0);
  } finally {
    await page.close();
  }
});

it('offers a distinct read-only CD-ROM bay and Motif audio controls on capable hardware', async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    await page.goto(`${server.url}/?deviceFixture=1`);
    const bay = page.getByRole('region', { name: 'Media Bay', exact: true });
    await bay.getByRole('button', { name: 'Browse CDs' }).click();
    const media = page.getByRole('region', { name: 'Media Browser', exact: true });
    expect(await media.getByLabel('Target drive').inputValue()).toBe('optical');
    expect(await media.getByRole('row', { name: 'Example data CD' }).isVisible()).toBe(true);
    expect(await media.getByRole('row', { name: 'Diagnostics Disk 1' }).count()).toBe(0);
    await media.getByRole('button', { name: 'Insert', exact: true }).click();
    expect(await bay.getByLabel('CD-ROM media').textContent()).toContain(
      'Example data CD · write protected',
    );
    expect(await bay.getByLabel('CD-ROM media').textContent()).not.toContain('active');
    await page
      .locator('.wb-taskbar')
      .getByRole('button', { name: 'Media Bay', exact: true })
      .click();
    await shot(page, 'b5f5-optical-bay.png');
    await bay.getByRole('button', { name: 'Eject CD-ROM' }).click();
    expect(await bay.getByLabel('CD-ROM media').textContent()).toBe('Empty');

    await page.locator('.wb-taskbar').getByRole('button', { name: 'Display', exact: true }).click();
    const display = page.getByRole('region', { name: 'Display', exact: true });
    const menu = display.locator('summary', { hasText: /^Audio$/ });
    await menu.press('Enter');
    await shot(page, 'b5f5-audio-menu.png');
    await display.getByRole('menuitemcheckbox', { name: 'Mute' }).click();
    await menu.press('Enter');
    expect(
      await display.getByRole('menuitemcheckbox', { name: 'Mute' }).getAttribute('aria-checked'),
    ).toBe('true');
    await page.reload();
    await menu.press('Enter');
    expect(
      await display.getByRole('menuitemcheckbox', { name: 'Mute' }).getAttribute('aria-checked'),
    ).toBe('true');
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
    await expect.poll(async () => (await window.boundingBox())!.width).toBeLessThan(600);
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
