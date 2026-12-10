import sharp from 'sharp';
import { expect, it } from 'vitest';
import { diagnosticFloppy, hasDiagnosticPattern } from '../e2e/diagnostic-floppy.js';

it('rejects a blank or altered framebuffer and distinguishes pre- and post-key output', async () => {
  const { pattern } = diagnosticFloppy('example');
  const width = 640;
  const height = 400;
  async function render(cells: readonly boolean[]) {
    const pixels = Buffer.alloc(width * height);
    for (const [index, on] of cells.entries()) {
      if (!on) continue;
      const x = (index % 16) * 32;
      const y = Math.floor(index / 16) * 16;
      for (let row = y; row < y + 16; row++)
        pixels.fill(255, row * width + x, row * width + x + 32);
    }
    return sharp(pixels, { raw: { width, height, channels: 1 } })
      .png()
      .toBuffer();
  }
  const before = await render(pattern);
  const after = await render(pattern.map((value) => !value));
  expect(await hasDiagnosticPattern(before, pattern, false)).toBe(true);
  expect(await hasDiagnosticPattern(before, pattern, true)).toBe(false);
  expect(await hasDiagnosticPattern(after, pattern, true)).toBe(true);
  expect(await hasDiagnosticPattern(await render([]), pattern, false)).toBe(false);
  expect(
    await hasDiagnosticPattern(
      await render(pattern.map((value, index) => (index === 32 ? !value : value))),
      pattern,
      false,
    ),
  ).toBe(false);
});
