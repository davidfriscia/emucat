import type { Page } from 'playwright-core';
import sharp from 'sharp';
import { expect, vi } from 'vitest';
import {
  preparePackage,
  sha256,
  verifyPackage,
  type VerifiedReference,
} from '../src/browser-workbench/reference-package.js';

export async function readLocalDosReference(): Promise<VerifiedReference> {
  const bios = process.env.EMUCAT_B2_DOS_BIOS;
  const cga = process.env.EMUCAT_B2_DOS_CGA;
  const install = process.env.EMUCAT_B2_DOS_FLOPPY;
  if (!bios || !cga || !install) throw new Error('Provide the three local DOS reference paths');
  const packageV2 = await preparePackage({ bios, cga, install });
  const verified = verifyPackage(packageV2);
  expect(verified.rightsReference).toBeNull();
  expect(verified.packageDigest).toBe(sha256(packageV2));

  const v2: unknown = JSON.parse(packageV2.toString('utf8'));
  if (!v2 || typeof v2 !== 'object') throw new Error('Expected a versioned reference package');
  const v1 = {
    ...v2,
    version: 1,
    rights: {
      reference: 'Synthetic legacy test record',
      approvedBy: 'Test fixture',
      approvedAt: '2000-01-01',
      purpose: 'private-browser-serving',
    },
  };
  const legacy = Buffer.from(JSON.stringify(v1));
  expect(verifyPackage(legacy)).toEqual({
    assets: verified.assets,
    packageDigest: sha256(legacy),
    rightsReference: v1.rights.reference,
  });
  expect(() => verifyPackage(Buffer.from(JSON.stringify({ ...v1, version: 2 })))).toThrow();
  expect(() => verifyPackage(Buffer.from(JSON.stringify({ ...v1, rights: undefined })))).toThrow();
  return verified;
}

export async function decodeTextScreen(
  png: Buffer,
  font: Buffer,
  columns: number,
): Promise<string> {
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

export async function installAndBootReferenceDos(
  page: Page,
  font: Buffer,
  machine: 'pc' | 'xt' | 'at' = 'at',
) {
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
    return vi
      .waitFor(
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
          if (!pattern.test(text)) throw new Error(`Guest did not reach ${label}`);
          return text;
        },
        { timeout, interval: 400 },
      )
      .catch(async (cause: unknown) => {
        const current = page.isClosed()
          ? 'page closed'
          : (await state.allTextContents())[0]?.trim() || 'state readout absent';
        throw new Error(`Reference DOS ${machine}: ${label} (Workbench: ${current})`, {
          cause,
        });
      });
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
  if (machine === 'pc') return;
  await command('fdisk');
  await waitForScreen('FDISK options', /^[ \t]*FDISK Options\s*$[\s\S]*Enter choice/im);
  await press('Enter');
  await waitForScreen(
    'Create DOS Partition',
    /^[ \t]*Create DOS Partition\s*$[\s\S]*Enter choice/im,
  );
  if (machine === 'xt') await press('1');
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
  await command('copy C:\\fdisk.com A:\\b3probe.com');
  await waitForScreen('write-protected library floppy', /write.protect[\s\S]*drive A/i);
  await press('a');
  await waitForScreen('DOS prompt after aborting the floppy write', /A>\s*$/i);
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
