import { createHash } from 'node:crypto';
import type { Page } from 'playwright-core';
import sharp from 'sharp';
import { expect, vi } from 'vitest';
import {
  decodeRom,
  readBoundedFile,
  sha256,
  validateInstall,
  type VerifiedReference,
} from '../src/browser-workbench/reference-package.js';

export async function readLocalDosReference(): Promise<VerifiedReference> {
  const sources = [
    [
      'EMUCAT_B2_DOS_BIOS',
      474501,
      'dce3fad2bbc4908e8c0e5c38a64ced4583718b8726d536a7ae4d769fa84381d7',
    ],
    [
      'EMUCAT_B2_DOS_CGA',
      57895,
      '05ea57a23f1acdfdc5f979b91ab8116a37ffaf22c1eeda29d595ceb257d5c81f',
    ],
    [
      'EMUCAT_B2_DOS_FLOPPY',
      368640,
      '402efc0f1a4895215cdfdbf851ec678a539a6a929a9c729c43b433970536b432',
    ],
  ] as const;
  const [bios, cga, install] = await Promise.all(
    sources.map(async ([key, size, digest]) => {
      const path = process.env[key];
      if (!path) throw new Error(`Provide the exact approved ${key}`);
      const bytes = await readBoundedFile(path, size);
      if (sha256(bytes) !== digest) throw new Error(`${key} is not the qualified reference source`);
      return bytes;
    }),
  );
  if (!bios || !cga || !install) throw new Error('Reference sources are incomplete');
  return {
    packageDigest: createHash('sha256').update(bios).update(cga).update(install).digest('hex'),
    rightsReference: 'Locally authorized E2E; not an import package or MARS serving approval',
    assets: {
      bios: decodeRom(bios, 65536),
      cga: decodeRom(cga, 8192),
      install: validateInstall(install),
    },
  };
}

async function decodeTextScreen(png: Buffer, font: Buffer, columns: number): Promise<string> {
  const { data, info } = await sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const glyphs = new Map<string, string>();
  for (let char = 126; char >= 32; char--) {
    const offset = 0x1800 + char * 8;
    glyphs.set(font.subarray(offset, offset + 8).toString('hex'), String.fromCharCode(char));
  }
  const cellWidth = info.width / columns;
  const cellHeight = info.height / 25;
  const rows = [];
  for (let row = 0; row < 25; row++) {
    let text = '';
    for (let col = 0; col < columns; col++) {
      const glyph = Buffer.alloc(8);
      for (let y = 0; y < 8; y++) {
        for (let x = 0; x < 8; x++) {
          const px = Math.floor((col + (x + 0.5) / 8) * cellWidth);
          const py = Math.floor((row + (y + 0.5) / 8) * cellHeight);
          const index = (py * info.width + px) * info.channels;
          if ((data[index] ?? 0) + (data[index + 1] ?? 0) + (data[index + 2] ?? 0) > 80) {
            glyph[y] = (glyph[y] ?? 0) | (0x80 >> x);
          }
        }
      }
      text += glyphs.get(glyph.toString('hex')) ?? ' ';
    }
    rows.push(text.trimEnd());
  }
  return rows.join('\n').trimEnd();
}

export async function installAndBootReferenceDos(page: Page, font: Buffer) {
  const display = page.getByRole('application', { name: 'Guest display' });
  const screen = page.frameLocator('iframe').locator('#guest canvas');
  let columns = 80;
  const control = (name: string) =>
    page
      .getByRole('region', { name: 'Machine Control' })
      .getByRole('button', { name, exact: true });
  const taskbar = (name: string) =>
    page.locator('.wb-taskbar').getByRole('button', { name, exact: true });
  const state = page.getByLabel('Machine state');
  const press = (key: string) => page.keyboard.press(key, { delay: 75 });
  async function waitForScreen(label: string, pattern: RegExp, timeout = 35_000) {
    return vi.waitFor(
      async () => {
        const image = await screen.evaluate(
          (canvas) => {
            const png: unknown = Reflect.apply(Reflect.get(canvas, 'toDataURL'), canvas, [
              'image/png',
            ]);
            return typeof png === 'string' ? png.split(',')[1] : undefined;
          },
          undefined,
          { timeout: 3_000 },
        );
        if (!image) throw new Error('No guest framebuffer');
        const text = await decodeTextScreen(Buffer.from(image, 'base64'), font, columns);
        if (!pattern.test(text)) throw new Error(`Guest did not reach ${label}: ${text}`);
        return text;
      },
      { timeout, interval: 400 },
    );
  }
  async function keys(value: string) {
    for (const key of value) {
      const physical =
        key === ':'
          ? 'Shift+Semicolon'
          : key === '>'
            ? 'Shift+Period'
            : /^[A-Z]$/.test(key)
              ? `Shift+Key${key}`
              : key;
      await press(physical);
    }
  }
  async function command(value: string) {
    await display.focus();
    await keys(value);
    const echo = value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    await waitForScreen(`command echo: ${value}`, new RegExp(`^[AC]>${echo}\\s*$`, 'im'));
    await press('Enter');
  }
  async function boot(drive: string) {
    await waitForScreen(`${drive} date prompt`, /Enter new date/i);
    await display.focus();
    await press('Enter');
    await waitForScreen(`${drive} time prompt`, /Enter new time/i);
    await press('Enter');
    await waitForScreen(`${drive} command prompt`, new RegExp(`${drive}>\\s*$`, 'i'));
  }
  async function expectTextMode(mode: number, width: number) {
    await vi.waitFor(
      async () => {
        expect(await page.locator('.wb-status').first().textContent()).toContain(
          `CGA mode ${mode}`,
        );
        expect(await screen.getAttribute('width')).toBe(String(width));
      },
      { timeout: 12_000 },
    );
  }
  await boot('A');
  await command('ver');
  await waitForScreen('PC-DOS 3.30', /DOS Version\s+3[.,]30[\s\S]*A>\s*$/i);
  await command('mode co40');
  await expectTextMode(1, 640);
  columns = 40;
  await waitForScreen('40-column DOS prompt', /A>\s*$/i);
  await command('mode co80');
  await expectTextMode(3, 1280);
  columns = 80;
  await waitForScreen('80-column DOS prompt', /A>\s*$/i);
  await command('fdisk');
  await waitForScreen('FDISK options', /^[ \t]*FDISK Options\s*$[\s\S]*Enter choice/im);
  await press('Enter');
  await waitForScreen(
    'Create DOS Partition',
    /^[ \t]*Create DOS Partition\s*$[\s\S]*Enter choice/im,
  );
  await press('Enter');
  await waitForScreen('active primary prompt', /make the DOS[\s\S]*partition active/i);
  await press('Enter');
  await waitForScreen('partition restart', /System will now restart/i);
  await press('Enter');
  await boot('A');
  await command('format C: /s');
  await waitForScreen('FORMAT confirmation', /\(Y\/N\)/i);
  await press('y');
  await waitForScreen('FORMAT answer echo', /\(Y\/N\)\s*\??\s*y/i);
  await press('Enter');
  const formatted = await waitForScreen(
    'volume label or formatted DOS prompt',
    /Volume label|System transferred[\s\S]*A>\s*$/i,
    90_000,
  );
  if (!/A>\s*$/i.test(formatted)) await press('Enter');
  await waitForScreen(
    'system transfer and formatted DOS prompt',
    /System transferred[\s\S]*A>\s*$/i,
  );
  await command('copy A:\\fdisk.com C:\\fdisk.com');
  await waitForScreen('FDISK copy', /1\s+File\(s\)\s+copied/i);
  await taskbar('Media Bay').click();
  await page.getByRole('button', { name: 'Eject A', exact: true }).click();
  await taskbar('Machine Control').click();
  await control('Stop').click();
  await vi.waitFor(async () => expect(await state.textContent()).toBe('Stopped'));
  await control('Start').click();
  await boot('C');
  await command('ver');
  await waitForScreen('installed DOS version', /DOS Version\s+3[.,]30/i);
  await command('dir C:\\');
  await waitForScreen('system directory', /COMMAND\s+COM[\s\S]*FDISK\s+COM[\s\S]*C>\s*$/i);
  await command('echo emucatb2>b2.txt');
  await waitForScreen('marker written', /^C>echo emucatb2>b2\.txt\s*\n+\s*C>\s*$/im);
  await command('type b2.txt');
  await waitForScreen('guest marker', /^\s*emucatb2\s*$/im);
  await control('Stop').click();
  await vi.waitFor(async () => expect(await state.textContent()).toBe('Stopped'));
  await control('Start').click();
  await boot('C');
  await command('type b2.txt');
  await waitForScreen('guest marker after a second cold boot', /^\s*emucatb2\s*$/im);
}
