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
  layout: {
    offset: number;
    height: number;
    cellWidth?: number;
    split?: number;
    alternateOffset?: number;
  } = {
    offset: 0x1800,
    height: 8,
  },
): Promise<string> {
  const { data, info } = await sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const glyphs = new Map<string, string>();
  function addGlyph(char: number, glyph: Buffer) {
    const key = glyph.toString('hex');
    const previous = glyphs.get(key);
    const value = String.fromCharCode(char);
    glyphs.set(key, previous && previous.toLowerCase() !== value.toLowerCase() ? '?' : value);
  }
  for (let char = 126; char >= 32; char--) {
    const glyph = Buffer.alloc(layout.height);
    for (let y = 0; y < layout.height; y++) {
      const offset =
        layout.split === undefined
          ? layout.offset + char * layout.height + y
          : layout.offset + char * 8 + (y < 8 ? y : layout.split + y - 8);
      if (offset >= font.length) return '';
      glyph[y] = font[offset]!;
    }
    addGlyph(char, glyph);
  }
  if (layout.alternateOffset !== undefined) {
    // IBM VGA's 9-dot text mode substitutes sparse character/bitmap pairs from the option ROM.
    for (
      let at = layout.alternateOffset;
      at + layout.height < font.length;
      at += layout.height + 1
    ) {
      const char = font[at]!;
      if (char === 0) break;
      if (char >= 32 && char <= 126) addGlyph(char, font.subarray(at + 1, at + 1 + layout.height));
    }
  }
  const cellWidth = info.width / columns;
  const cellHeight = info.height / 25;
  const rows = [];
  for (let row = 0; row < 25; row++) {
    let text = '';
    for (let col = 0; col < columns; col++) {
      const glyph = Buffer.alloc(layout.height);
      for (let y = 0; y < layout.height; y++) {
        for (let x = 0; x < 8; x++) {
          const px = Math.floor((col + (x + 0.5) / (layout.cellWidth ?? 8)) * cellWidth);
          const py = Math.floor((row + (y + 0.5) / layout.height) * cellHeight);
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

export const resumeSetupPrompt =
  /(?:\b16[1234]\s*[- ]|(?:CMOS|system options).{0,40}(?:invalid|not set|incorrect|error))[\s\S]*(?:press\s+"?F1"?|resume\s*=\s*"?F1"?)/i;

export async function installAndBootReferenceDos(
  page: Page,
  font: Buffer,
  machine: 'pc' | 'xt' | 'at' = 'at',
  options: {
    abi3?: boolean;
    marker?: string;
    resumeSetup?: boolean;
    resumeDiagnostic?: RegExp;
    saveLocal?: boolean;
    saveServer?: boolean;
    personalMedia?: boolean;
    metrics?: Record<string, number>;
    fontLayouts?: NonNullable<Parameters<typeof decodeTextScreen>[3]>[];
    companion720?: boolean;
    hybridHdd?: boolean;
    readExisting?: { personalFloppy: boolean; floppyMarker?: string };
    bootFloppyOnly?: boolean;
    textColumns?: 40 | 80;
    writableBootFloppy?: boolean;
    crossVm?: boolean;
    reuseFloppy?: { original: string; updated?: string };
    device?:
      { kind: 'optical' } | { kind: 'audio'; waitForSignal(mode: 'opl' | 'pcm'): Promise<void> };
  } = {},
) {
  const display = page.getByRole('application', { name: 'Guest display' });
  const screen = page.frameLocator('iframe').locator('#guest canvas');
  const marker = options.marker ?? 'emucatb2';
  if (!/^[a-z0-9]{1,32}$/.test(marker)) throw new Error('Invalid DOS marker');
  const navigation: string[] = [];
  function navigated(frame: ReturnType<Page['mainFrame']>) {
    if (frame === page.mainFrame()) {
      navigation.push(new URL(frame.url()).pathname);
      if (navigation.length > 8) navigation.shift();
    }
  }
  page.on('framenavigated', navigated);
  let columns: 40 | 80 = options.textColumns ?? 80;
  let opticalSetup = false;
  const control = (name: string) =>
    page
      .getByRole('region', { name: 'Machine Control' })
      .getByRole('button', { name, exact: true });
  const taskbar = (name: string) =>
    page.locator('.wb-taskbar').getByRole('button', { name, exact: true });
  const state = page.getByLabel('Machine state');
  const waitForStop = () =>
    vi.waitFor(async () => expect(await state.textContent()).toBe('Stopped'), {
      timeout: 30_000,
    });
  const press = async (key: string) => {
    await page.keyboard.press(key, { delay: 75 });
    if (options.device) await page.waitForTimeout(65);
  };
  async function reloadDiscardingVolatileState() {
    const confirmReload = (dialog: import('playwright-core').Dialog) =>
      dialog.type() === 'beforeunload' ? dialog.accept() : dialog.dismiss();
    page.on('dialog', confirmReload);
    try {
      await page.reload();
    } finally {
      page.off('dialog', confirmReload);
    }
  }
  async function waitForScreen(label: string, pattern: RegExp, timeout = 35_000) {
    let lastFrame: Buffer | undefined;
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
          lastFrame = Buffer.from(image, 'base64');
          for (const layout of options.fontLayouts ?? [undefined]) {
            const text = await decodeTextScreen(lastFrame, font, columns, layout);
            if (pattern.test(text)) return text;
          }
          throw new Error(`Guest did not reach ${label}`);
        },
        { timeout, interval: 400 },
      )
      .catch(async (cause: unknown) => {
        const current = page.isClosed()
          ? 'page closed'
          : (await state.allTextContents())[0]?.trim() || 'state readout absent';
        const route = page.isClosed() ? 'closed' : new URL(page.url()).pathname;
        const dialog = page.isClosed() ? [] : await page.getByRole('alert').allTextContents();
        const storage = page.isClosed()
          ? []
          : await page
              .getByRole('region', { name: 'Storage Manager', exact: true })
              .allTextContents();
        const evidence = process.env.EMUCAT_B5_DOS_EVIDENCE;
        if (lastFrame && evidence)
          await writeFile(
            join(evidence, `dos-${options.abi3 ? 3 : 2}-${machine}-${randomUUID()}.png`),
            lastFrame,
            {
              flag: 'wx',
              mode: 0o600,
            },
          );
        throw new Error(
          `Reference DOS ${machine}: ${label} (Workbench: ${current}; route: ${route}; navigation: ${navigation.join(', ')}; alerts: ${dialog.join(' ').slice(0, 300)}; storage: ${storage.join(' ').slice(0, 600)})`,
          { cause },
        );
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
    await waitForScreen(`command echo: ${value}`, new RegExp(`(?:^|\\n)[A-D]>${echo}\\s*$`, 'i'));
    await press('Enter');
  }
  async function boot(drive: string) {
    if (drive === 'C' && opticalSetup) {
      await waitForScreen('DOS prompt after MSCDEX', /(?:^|\n)C>\s*$/i);
      return;
    }
    if (options.resumeSetup) {
      const resume = new RegExp(
        [resumeSetupPrompt.source, options.resumeDiagnostic?.source].filter(Boolean).join('|'),
        'i',
      );
      const startup = await waitForScreen(
        `${drive} date or firmware setup prompt`,
        new RegExp(`Enter new date|${resume.source}`, 'i'),
      );
      if (resume.test(startup) && !/Enter new date/i.test(startup)) {
        if (options.resumeDiagnostic?.test(startup))
          console.log(
            `Reference DOS ${machine}: resume at the explicit firmware diagnostic prompt`,
          );
        await display.focus();
        await press('F1');
        await waitForScreen(`${drive} date prompt after F1`, /Enter new date/i);
      }
    } else await waitForScreen(`${drive} date prompt`, /Enter new date/i);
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
  async function checkPersonalMedia() {
    const frame = page.locator('iframe[title="PCx86 guest display"]');
    const session = await frame.getAttribute('src');
    const bay = page.getByRole('region', { name: 'Media Bay', exact: true });
    const personal = page.getByRole('region', { name: 'Personal Floppy Library', exact: true });
    const storage = page.getByRole('region', { name: 'Storage Manager', exact: true });
    const tool = (name: string) => personal.getByRole('button', { name, exact: true });
    const low = 'Ejected marker';
    const high = 'Mounted marker';
    const first = `${marker}a`;
    const second = `${marker}b`;
    const prompt = /(?:^|\n)C>\s*$/i;
    const ready = () => waitForScreen('ready DOS command prompt', prompt);
    async function openPersonal() {
      await taskbar('Media Bay').click();
      await bay.getByRole('button', { name: 'Personal Floppy Library', exact: true }).click();
    }
    async function createBlank(
      name: string,
      capacity: '360' | '1200',
      drive: '0' | '1',
      serverOnly = false,
    ) {
      await openPersonal();
      await tool('New Blank').click();
      await personal.getByLabel('Name', { exact: true }).fill(name);
      await personal.getByLabel('Format', { exact: true }).selectOption(capacity);
      if (options.saveServer) {
        await personal
          .getByLabel('Destination', { exact: true })
          .selectOption(serverOnly ? 'server' : 'both');
        await tool('Create Copy').click();
        await personal
          .getByText(serverOnly ? 'Server saved' : 'Local saved · Server saved', { exact: true })
          .waitFor();
      } else {
        await tool('Create Local Copy').click();
        await personal.getByText('Personal floppy saved locally.', { exact: true }).waitFor();
      }
      await personal.getByLabel('Drive', { exact: true }).selectOption(drive);
      await tool('Insert').click();
      await personal.getByText(new RegExp(`Mounted in ${drive === '0' ? 'A' : 'B'}`)).waitFor();
    }
    async function format(drive: 'A' | 'B') {
      await command(`format ${drive}:${drive === 'A' ? ' /4' : ''}`);
      const start = `(?:^|\\n)C>format ${drive}:${drive === 'A' ? ' /4' : ''}\\s*\\n`;
      const afterCommand = (pattern: RegExp) =>
        new RegExp(`${start}[\\s\\S]*?(?:${pattern.source})`, 'i');
      const currentOutput = (screen: string) =>
        screen.match(new RegExp(`${start}[\\s\\S]*$`, 'i'))?.[0] ?? '';
      const greeting = await waitForScreen(
        `FORMAT ${drive} confirmation`,
        afterCommand(/(?:strike|press).*(?:enter|any key)|Invalid (?:parameter|switch)/),
      );
      if (/Invalid (?:parameter|switch)/i.test(currentOutput(greeting)))
        throw new Error(`The fixture rejected the requested format for ${drive}.`);
      await press('Enter');
      let output = currentOutput(
        await waitForScreen(
          `FORMAT ${drive} result`,
          afterCommand(/Volume label|Format another|format fail|invalid media|drive not ready/),
          90_000,
        ),
      );
      if (/format fail|invalid media|drive not ready/i.test(output))
        throw new Error(`The guest could not format the blank ${drive} floppy.`);
      if (/Volume label/i.test(output) && !/Format another/i.test(output)) {
        await press('Enter');
        output = currentOutput(
          await waitForScreen(`format ${drive} continuation`, afterCommand(/Format another/)),
        );
      }
      if (/Format another/i.test(output)) {
        await press('n');
        await press('Enter');
      }
      await ready();
    }
    async function record(drive: 'A' | 'B', value: string) {
      await command(`echo ${value}>${drive}:\\b5a.txt`);
      await ready();
      await readFloppy(drive, value);
    }
    async function readFloppy(drive: 'A' | 'B', value: string) {
      await command(`type ${drive}:\\b5a.txt`);
      await waitForScreen(
        `fresh marker read from ${drive}`,
        new RegExp(
          `(?:^|\\n)C>type ${drive}:\\\\b5a\\.txt\\s*\\n+\\s*${value}\\s*\\n+\\s*C>\\s*$`,
          'i',
        ),
      );
    }

    await createBlank(low, '360', '0', options.crossVm);
    await format('A');
    await record('A', first);
    await taskbar('Personal Floppy Library').click();
    await tool('Eject').click();
    await personal.getByText(/Ejected working copy.*Modified/).waitFor();
    expect(await frame.getAttribute('src')).toBe(session);
    await tool('Insert').click();
    await personal.getByText(/Mounted in A/).waitFor();
    await readFloppy('A', first);
    await taskbar('Personal Floppy Library').click();
    await tool('Eject').click();
    await personal.getByText(/Ejected working copy.*Modified/).waitFor();

    await createBlank(high, '1200', '1');
    await format('B');
    await record('B', second);
    await command(`echo ${marker}mixed>mixed.txt`);
    await ready();
    await taskbar('Machine Control').click();
    await control('Stop').click();
    await vi.waitFor(async () => expect(await state.textContent()).toBe('Stopped'));
    await control('Storage Manager').click();
    const row = (name: string) => storage.getByRole('row').filter({ hasText: name });
    await row(low)
      .getByText(/Modified/)
      .waitFor();
    await row(high)
      .getByText(/Modified/)
      .waitFor();
    await row('Hard disk')
      .getByText(/Modified/)
      .waitFor();
    await storage.getByRole('checkbox', { name: `Select ${high}` }).uncheck();
    await storage.getByRole('checkbox', { name: 'Select hard disk' }).uncheck();
    await storage
      .getByRole('button', {
        name: options.crossVm ? 'Save Server' : options.saveServer ? 'Save Both' : 'Save Local',
        exact: true,
      })
      .click();
    if (!options.crossVm) await row(low).getByText('Saved locally', { exact: true }).waitFor();
    if (options.saveServer) await row(low).getByText('Saved on Server', { exact: true }).waitFor();
    await row(high)
      .getByText(/Modified/)
      .waitFor();
    await row('Hard disk')
      .getByText(/Modified/)
      .waitFor();

    await reloadDiscardingVolatileState();
    await control('Start').click();
    await boot('C');
    await openPersonal();
    await personal.getByRole('button', { name: new RegExp(`^${low} ·`) }).click();
    await personal.getByLabel('Drive', { exact: true }).selectOption('1');
    await tool('Insert').click();
    await personal.getByText(/Mounted in B/).waitFor();
    await readFloppy('B', first);
  }
  async function reuseFloppy(original: string, updated?: string) {
    const bay = page.getByRole('region', { name: 'Media Bay', exact: true });
    const personal = page.getByRole('region', { name: 'Personal Floppy Library', exact: true });
    const prompt = /(?:^|\n)[AC]>\s*$/i;
    await taskbar('Media Bay').click();
    await bay.getByRole('button', { name: 'Personal Floppy Library', exact: true }).click();
    await personal.getByRole('button', { name: /^Ejected marker ·/ }).click();
    await personal.getByLabel('Drive', { exact: true }).selectOption('1');
    await personal.getByRole('button', { name: 'Insert', exact: true }).click();
    await personal.getByText(/Mounted in B/).waitFor();
    await command('type B:\\b5a.txt');
    await waitForScreen('Server floppy marker', new RegExp(`^\\s*${original}\\s*$`, 'im'));
    if (!updated) return;
    await command(`echo ${updated}>B:\\b5a.txt`);
    await waitForScreen('guest prompt after floppy write', prompt);
    await taskbar('Machine Control').click();
    await control('Stop').click();
    await vi.waitFor(async () => expect(await state.textContent()).toBe('Stopped'));
    await control('Storage Manager').click();
    const storage = page.getByRole('region', { name: 'Storage Manager', exact: true });
    const row = storage.getByRole('row').filter({ hasText: 'Ejected marker' });
    await row.getByText(/Modified/).waitFor();
    const hardDisk = storage.getByRole('checkbox', { name: 'Select hard disk' });
    if (await hardDisk.isChecked()) await hardDisk.uncheck();
    await storage.getByRole('button', { name: 'Save Server', exact: true }).click();
    await row.getByText('Saved on Server', { exact: true }).waitFor();
  }
  try {
    const observe = (key: string, since: number) => {
      if (options.metrics) options.metrics[key] = Math.round(performance.now() - since);
    };
    async function stopAndCapture(key: string) {
      await taskbar('Machine Control').click();
      const started = performance.now();
      await control('Stop').click();
      await waitForStop();
      observe(key, started);
    }
    const markerOnDisk = (value: string) => new RegExp(`^\\s*${value}\\s*$`, 'im');
    async function writeMarker(value: string) {
      await command(`echo ${value}>b2.txt`);
      await waitForScreen(
        'marker written',
        new RegExp(`^C>echo ${value}>b2\\.txt\\s*\\n+\\s*C>\\s*$`, 'im'),
      );
    }
    const bootedAt = performance.now();
    if (options.reuseFloppy) {
      await boot(options.readExisting ? 'C' : 'A');
      await reuseFloppy(options.reuseFloppy.original, options.reuseFloppy.updated);
      return;
    }
    if (options.readExisting) {
      await boot('C');
      observe('restoredGuestPromptMs', bootedAt);
      await command('type b2.txt');
      await waitForScreen('restored HDD marker', new RegExp(`^\\s*${marker}\\s*$`, 'im'));
      if (options.readExisting.personalFloppy)
        await reuseFloppy(options.readExisting.floppyMarker ?? `${marker}a`);
      return;
    }
    await boot('A');
    observe('firstGuestPromptMs', bootedAt);
    await command('ver');
    await waitForScreen('PC-DOS 3.30', /DOS Version\s+3[.,]30[\s\S]*A>\s*$/i);
    if (options.writableBootFloppy) {
      await command(`echo ${marker}>b5g.txt`);
      await waitForScreen('writable A: prompt', /A>\s*$/i);
      await command('type b5g.txt');
      await waitForScreen('floppy read after write', new RegExp(`^\\s*${marker}\\s*$`, 'im'));
    }
    if (options.bootFloppyOnly) return;
    if (options.companion720) {
      await command('dir B:');
      await waitForScreen('720 KiB companion filesystem', /DISKINIT\s+EXE[\s\S]*A>\s*$/i);
    }
    if (!options.abi3) {
      await command('mode co40');
      await expectTextMode(1, 640);
      columns = 40;
      await waitForScreen('40-column DOS prompt', /A>\s*$/i);
      await command('mode co80');
      await expectTextMode(3, 1280);
      columns = 80;
      await waitForScreen('80-column DOS prompt', /A>\s*$/i);
    }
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
    if (options.personalMedia) {
      await command('copy A:\\format.com C:\\format.com');
      await waitForScreen(
        'FORMAT copy',
        /^A>copy A:\\format\.com C:\\format\.com[\s\S]*1\s+File\(s\)\s+copied[\s\S]*A>\s*$/im,
      );
    }
    await command('copy C:\\fdisk.com A:\\b3probe.com');
    await waitForScreen(
      'write-protected library floppy',
      /write.protect[\s\S]*drive A[\s\S]*Abort,\s*Retry,\s*Fail\?/i,
    );
    await press('a');
    await waitForScreen('DOS prompt after aborting the floppy write', /A>\s*$/i);
    await taskbar('Media Bay').click();
    await page.getByRole('button', { name: /^Eject A\b/ }).click();
    await taskbar('Machine Control').click();
    await control('Stop').click();
    await waitForStop();
    await control('Start').click();
    await boot('C');
    await command('ver');
    await waitForScreen('installed DOS version', /DOS Version\s+3[.,]30/i);
    await command('dir C:\\');
    await waitForScreen('system directory', /COMMAND\s+COM[\s\S]*FDISK\s+COM[\s\S]*C>\s*$/i);
    if (options.device?.kind === 'audio') {
      for (const [mode, utility] of [
        ['opl', 'emusnd'],
        ['pcm', 'emupcm'],
      ] as const) {
        await command(`b:\\${utility}.com`);
        await options.device.waitForSignal(mode);
        await display.focus();
        await page.waitForTimeout(125);
        await press('Enter');
        await waitForScreen(`DOS prompt after ${mode.toUpperCase()} utility`, /(?:^|\n)C>\s*$/i);
      }
    } else if (options.device?.kind === 'optical') {
      const copied = /1\s+File\(s\)\s+copied\s*\n\s*C>\s*$/im;
      await command('copy b:\\vide-cdd.sys c:\\vide-cdd.sys');
      await waitForScreen('CD-ROM driver copy', copied);
      await command('copy b:\\mscdex.exe c:\\mscdex.exe');
      await waitForScreen('MSCDEX copy', copied);
      await command('copy b:\\config.sys c:\\config.sys');
      await waitForScreen('CD-ROM device configuration', copied);
      await command('copy b:\\autoexec.bat c:\\autoexec.bat');
      await waitForScreen('MSCDEX boot configuration', copied);
      await taskbar('Machine Control').click();
      await control('Reset').click();
      opticalSetup = true;
      await boot('C');
      await command('d:');
      await waitForScreen('DOS optical drive letter', /(?:^|\n)D>\s*$/i);
      await command('dir');
      await waitForScreen('CD-ROM directory', /B5F5\s+TXT[\s\S]*ZLAST\s+TXT/i);
      await command('type zlast.txt');
      await waitForScreen('far CD-ROM data marker', /EMUCAT-B5F5-FAR-MARKER/i);
      await command('copy b5f5.txt c:\\cdmark.txt');
      await waitForScreen('CD-ROM to HDD copy', /1\s+File\(s\)\s+copied/i);
      await command('c:');
      await waitForScreen('HDD prompt after optical copy', /(?:^|\n)C>\s*$/i);
    }
    await command(`echo ${marker}>b2.txt`);
    await waitForScreen(
      'marker written',
      new RegExp(`^C>echo ${marker}>b2\\.txt\\s*\\n+\\s*C>\\s*$`, 'im'),
    );
    await command('type b2.txt');
    await waitForScreen('guest marker', new RegExp(`^\\s*${marker}\\s*$`, 'im'));
    const capturedAt = performance.now();
    await control('Stop').click();
    await waitForStop();
    observe('terminalCaptureMs', capturedAt);
    if (options.hybridHdd) {
      const storage = page.getByRole('region', { name: 'Storage Manager', exact: true });
      const hdd = storage.getByRole('row').filter({ hasText: 'Hard disk' });
      async function save(destination: 'Local' | 'Server' | 'Both') {
        await taskbar('Machine Control').click();
        await control('Storage Manager').click();
        const started = performance.now();
        await storage.getByRole('button', { name: `Save ${destination}`, exact: true }).click();
        if (destination !== 'Server')
          await hdd.getByText('Saved locally', { exact: true }).waitFor();
        if (destination !== 'Local')
          await hdd.getByText('Saved on Server', { exact: true }).waitFor();
        observe(`save${destination}Ms`, started);
        if (options.metrics) {
          const { usage } = await page.evaluate(
            () => Reflect.get(navigator, 'storage').estimate() as Promise<{ usage?: number }>,
          );
          if (usage !== undefined) options.metrics[`originUsageAfter${destination}Bytes`] = usage;
        }
      }
      async function reloadAndRead(
        value: string,
        source: 'Local' | 'Server',
        metric = `coldRestart${source}Ms`,
      ) {
        await reloadDiscardingVolatileState();
        await vi.waitFor(async () => expect(await state.textContent()).toBe('Ready'), {
          timeout: 30_000,
        });
        const started = performance.now();
        await control('Start').click();
        if (source === 'Server') {
          const choice = storage.getByRole('group', { name: 'Source selection' });
          await choice.getByText(/Divergent content/).waitFor();
          await choice.getByRole('button', { name: 'Use Server', exact: true }).click();
        }
        await boot('C');
        observe(metric, started);
        await command('type b2.txt');
        await waitForScreen(`${source} marker after full reload`, markerOnDisk(value));
      }
      await save('Local');
      await reloadAndRead(marker, 'Local');
      await writeMarker(`${marker}s`);
      await stopAndCapture('secondCaptureMs');
      await save('Server');
      await reloadAndRead(`${marker}s`, 'Server');
      await writeMarker(`${marker}b`);
      await stopAndCapture('thirdCaptureMs');
      await taskbar('Machine Control').click();
      await control('Storage Manager').click();
      page.once('dialog', (dialog) => dialog.accept());
      await storage
        .getByRole('button', { name: 'Review and Overwrite Local', exact: true })
        .click();
      await hdd.getByText('Saved locally', { exact: true }).waitFor();
      // Advance the capture again so Both must write the same new bytes to both destinations.
      await taskbar('Machine Control').click();
      await control('Start').click();
      await boot('C');
      await writeMarker(marker);
      await stopAndCapture('bothCaptureMs');
      await save('Both');
      await reloadAndRead(marker, 'Local', 'coldRestartBothMs');
      return;
    }
    if (options.saveLocal || options.saveServer) {
      await control('Storage Manager').click();
      const storage = page.getByRole('region', { name: 'Storage Manager', exact: true });
      const saving = performance.now();
      await storage
        .getByRole('button', {
          name: options.saveServer ? 'Save Server' : 'Save Local',
          exact: true,
        })
        .click();
      await storage
        .getByText(options.saveServer ? 'Saved on Server' : 'Saved locally', { exact: true })
        .waitFor();
      observe('saveMs', saving);
      await reloadDiscardingVolatileState();
      await vi.waitFor(async () => expect(await state.textContent()).toBe('Ready'), {
        timeout: 15_000,
      });
      const ejectInstall = page
        .getByRole('region', { name: 'Media Bay', exact: true })
        .getByRole('button', { name: 'Eject A', exact: true });
      if (await ejectInstall.isEnabled()) {
        await ejectInstall.click();
        await vi.waitFor(async () => expect(await ejectInstall.isEnabled()).toBe(false));
      }
    }
    const restoring = performance.now();
    await control('Start').click();
    await boot('C');
    observe('coldRestartToPromptMs', restoring);
    await command('type b2.txt');
    await waitForScreen(
      options.saveServer
        ? 'guest marker after Server save and full page reload'
        : options.saveLocal
          ? 'guest marker after Local save and full page reload'
          : 'guest marker after a second cold boot',
      new RegExp(`^\\s*${marker}\\s*$`, 'im'),
    );
    if (opticalSetup) {
      await command('type cdmark.txt');
      await waitForScreen('CD-ROM marker on the cold-booted HDD', /EMUCAT-B5F5-OPTICAL-MARKER/i);
    }
    if (options.personalMedia) await checkPersonalMedia();
  } finally {
    page.off('framenavigated', navigated);
  }
}
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
