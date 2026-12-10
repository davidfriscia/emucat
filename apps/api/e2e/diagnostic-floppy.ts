import { createHash } from 'node:crypto';
import sharp from 'sharp';

const columns = 16;
const rows = 8;
const base = 0x7c00;

/** Original test guest: draw a challenge, wait for BIOS Enter, then draw its inverse. */
export function diagnosticFloppy(challenge: string) {
  const pattern = [
    ...createHash('sha256').update(`emucat-boot-v1:${challenge}`).digest().subarray(0, 16),
  ].flatMap((byte) => Array.from({ length: 8 }, (_, bit) => Boolean(byte & (0x80 >> bit))));
  const image = Buffer.alloc(360 * 1024);
  const code = Buffer.from([
    0xfa,
    0x31,
    0xc0,
    0x8e,
    0xd0,
    0xbc,
    0x00,
    0x7c,
    0x8e,
    0xd8,
    0xfb,
    0xfc,
    // Keep the BIOS monochrome route; otherwise use 80-column color text.
    0xb4,
    0x0f,
    0xcd,
    0x10,
    0x24,
    0x7f,
    0x3c,
    0x07,
    0x74,
    0x02,
    0xb0,
    0x03,
    0x50,
    0x30,
    0xe4,
    0xcd,
    0x10,
    0x58,
    0xbb,
    0x00,
    0xb8,
    0x3c,
    0x07,
    0x75,
    0x03,
    0xbb,
    0x00,
    0xb0,
    0x8e,
    0xc3,
    0xbe,
    0,
    0,
    0xe8,
    0,
    0,
    0x30,
    0xe4,
    0xcd,
    0x16,
    0x3c,
    0x0d,
    0x75,
    0xf8,
    0xbe,
    0,
    0,
    0xe8,
    0,
    0,
    0xfb,
    0xf4,
    0xeb,
    0xfd,
    // ES:DI = text memory. Each bit occupies four characters, with 16 unused cells per row.
    0x31,
    0xff,
    0xba,
    rows,
    0x00,
    0xbb,
    columns,
    0x00,
    0xac,
    0xb4,
    0x07,
    0xb9,
    0x04,
    0x00,
    0xf3,
    0xab,
    0x4b,
    0x75,
    0xf5,
    0x83,
    0xc7,
    0x20,
    0x4a,
    0x75,
    0xec,
    0xc3,
  ]);
  const load = code.indexOf(Buffer.from([0xbe, 0, 0, 0xe8]));
  const second = code.indexOf(Buffer.from([0xbe, 0, 0, 0xe8]), load + 6);
  const draw = code.indexOf(Buffer.from([0x31, 0xff, 0xba, rows]));
  for (const [index, offset] of [load, second].entries()) {
    code.writeUInt16LE(base + code.length + index * columns * rows, offset + 1);
    code.writeInt16LE(draw - (offset + 6), offset + 4);
  }
  code.copy(image);
  for (const [index, on] of pattern.entries()) {
    image[code.length + index] = on ? 0xdb : 0x20;
    image[code.length + pattern.length + index] = on ? 0x20 : 0xdb;
  }
  image.set([0x55, 0xaa], 510);
  return { image, pattern };
}

/** Match only the fixture's cells, not text, glyph identities, or arbitrary firmware screens. */
export async function hasDiagnosticPattern(
  png: Buffer,
  pattern: readonly boolean[],
  inverse: boolean,
) {
  const { data, info } = await sharp(png)
    .removeAlpha()
    .greyscale()
    .raw()
    .toBuffer({ resolveWithObject: true });
  if (info.width < 160 || info.height < 100 || pattern.length !== columns * rows) return false;
  const sample = (x: number, y: number) =>
    data[Math.floor((y * info.height) / 25) * info.width + Math.floor((x * info.width) / 80)]!;
  for (const [index, on] of pattern.entries()) {
    const x = (index % columns) * 4;
    const y = Math.floor(index / columns);
    for (const dx of [1.4, 2.4]) {
      const value = sample(x + dx, y + 0.5);
      if (on !== inverse ? value < 110 : value > 35) return false;
    }
  }
  return true;
}
