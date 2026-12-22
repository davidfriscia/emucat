import { pcx86FontRoutes, type Pcx86GeneratedComponent } from '@emucat/contracts';
import { decodeTextScreen, resumeSetupPrompt } from './reference-dos.js';

type Video = Extract<Pcx86GeneratedComponent, { type: 'video' }>;
type Layout = NonNullable<Parameters<typeof decodeTextScreen>[3]>;
export type FirmwarePrompt = {
  kind: 'rom-basic' | 'setup' | 'missing-boot-medium' | 'diagnostic';
  scan?: number;
};

export function displayGlyphs(
  display: Video,
  firmware: readonly { use: string; consumer: string; data: string }[],
) {
  const { font } = display;
  let key: string | undefined;
  let layouts: Layout[];
  if (font.kind === 'asset') {
    key = font.firmware;
    const offsets = pcx86FontRoutes[font.layout].offsets;
    layouts =
      display.model === 'mda' || display.model === 'vdu'
        ? [{ offset: offsets[1] ?? 0, height: 14, cellWidth: 9, split: 0x0800 }]
        : [{ offset: offsets[0], height: font.layout === 'm24-ogc-4k' ? 16 : 8 }];
  } else {
    key = firmware.find(({ consumer }) => consumer === font.rom)?.use;
    const model = display.model;
    if (model !== 'ega' && model !== 'vga') return null;
    // Option ROM glyph sizes follow the independently pinned video notification layout.
    layouts = pcx86FontRoutes[model].offsets.map((offset, i) => ({
      offset,
      height: [8, 14, 16][i]!,
      cellWidth: i === 0 ? 8 : 9,
      ...(model === 'vga' && i === 2 ? { alternateOffset: offset + 256 * 16 } : {}),
    }));
    layouts.push(
      ...layouts.slice(1).map(({ offset, height }) => ({ offset, height, cellWidth: 8 })),
    );
  }
  const input = firmware.find(({ use }) => use === key);
  return input ? { font: Buffer.from(input.data, 'base64'), layouts } : null;
}

export function classifyFirmwarePrompt(
  text: string,
  family: string,
  basic: boolean,
): FirmwarePrompt | null {
  if (basic && /IBM Personal Computer\s+Basic/i.test(text))
    return { kind: 'rom-basic', scan: 0x1e };
  if (['5170', 'deskpro386'].includes(family) && resumeSetupPrompt.test(text))
    return { kind: 'setup', scan: 0x3b };
  if (
    /(?:insert (?:a |the )?(?:system|boot|bootable) (?:disk|diskette)|no (?:bootable|boot) (?:device|disk))/i.test(
      text,
    )
  ) {
    if (/press (?:any|a) key/i.test(text)) return { kind: 'missing-boot-medium', scan: 0x1c };
    return { kind: 'missing-boot-medium' };
  }
  if (
    family === '5160' &&
    /^\s*1701\s*$/im.test(text) &&
    /error\.\s*\(resume\s*=\s*"?F1"? key\)/i.test(text)
  )
    return { kind: 'diagnostic', scan: 0x3b };
  if (/\b(?:system diagnostics|diagnostic menu|diagnostic diskette)\b/i.test(text))
    return { kind: 'diagnostic' };
  return null;
}

export async function inspectFirmwareScreen(
  png: Buffer,
  glyphs: NonNullable<ReturnType<typeof displayGlyphs>>,
  family: string,
  basic: boolean,
) {
  let best = '';
  const score = (text: string) => text.match(/[a-z0-9]{3,}/gi)?.join('').length ?? 0;
  for (const layout of glyphs.layouts) {
    for (const columns of layout.height === 8 ? [80, 40] : [80]) {
      const text = await decodeTextScreen(png, glyphs.font, columns, layout);
      const prompt = classifyFirmwarePrompt(text, family, basic);
      if (prompt) return { text, prompt };
      if (score(text) > score(best)) best = text;
    }
  }
  return { text: best, prompt: null };
}
