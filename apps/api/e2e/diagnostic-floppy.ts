import { createHash } from 'node:crypto';
import sharp from 'sharp';

const columns = 16;
const rows = 8;
const base = 0x7c00;
const cmosProbeRegisters = [0x33, 0x10, 0x12, 0x14, 0x15, 0x16, 0x17, 0x18, 0x19, 0x1a, 0x2e, 0x2f];
const cmosProbeSignature = [0x96, 0x69];
export const cmosProbeMarkers = [
  [0x34, 0x59],
  [0x3f, 0x73],
] as const;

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

/** Observe live CMOS after POST; the disposable writer changes only two bytes outside the BIOS sum. */
export function cmosDiagnostic(writeMarkers = false, force80ColumnVideo = false) {
  const image = Buffer.alloc(360 * 1024);
  const code = [
    ...(force80ColumnVideo ? [0xb8, 0x03, 0, 0xcd, 0x10] : []),
    0xfa,
    0x31,
    0xc0,
    0x8e,
    0xd0,
    0xbc,
    0,
    0x7c,
    0xfc,
    0xb8,
    0,
    0xb8,
    0x8e,
    0xc0,
    0x31,
    0xff,
    0xba,
    0x70,
    0,
  ];
  if (writeMarkers) {
    for (const [address, value] of cmosProbeMarkers)
      code.push(0xb0, address, 0xee, 0x42, 0xb0, value, 0xee, 0x4a);
  }
  const registers = [...cmosProbeRegisters, ...cmosProbeMarkers.map(([address]) => address)];
  for (const [index, byte] of [...cmosProbeSignature, ...registers].entries()) {
    if (index < cmosProbeSignature.length)
      code.push(0xb3, byte); // mov bl, immediate
    else code.push(0xb0, byte, 0xee, 0x42, 0xec, 0x4a, 0x88, 0xc3); // read indexed CMOS
    code.push(
      0xb5,
      8,
      0xd0,
      0xe3,
      0xb8,
      0x20,
      7,
      0x73,
      2,
      0xb0,
      0xdb,
      0xab,
      0xab,
      0xab,
      0xab,
      0xfe,
      0xcd,
      0x75,
      0xef, // render BL as eight groups of four cells
    );
    if (index % 2 === 1) code.push(0x83, 0xc7, 32);
  }
  code.push(0xfb, 0xf4, 0xeb, 0xfd);
  image.set(code);
  image.set([0x55, 0xaa], 510);
  return image;
}

export async function readCmosDiagnostic(png: Buffer) {
  const { data, info } = await sharp(png)
    .removeAlpha()
    .greyscale()
    .raw()
    .toBuffer({ resolveWithObject: true });
  if (info.width < 160 || info.height < 100) return null;
  const bytes = Array.from(
    { length: cmosProbeRegisters.length + cmosProbeMarkers.length + cmosProbeSignature.length },
    (_, i) =>
      Array.from({ length: 8 }, (_, bit) => {
        const x = ((i % 2) * 8 + bit) * 4 + 1.5;
        const y = Math.floor(i / 2) + 0.5;
        return Number(
          data[
            Math.floor((y * info.height) / 25) * info.width + Math.floor((x * info.width) / 80)
          ]! > 110,
        );
      }).reduce((byte, bit) => (byte << 1) | bit, 0),
  );
  if (!cmosProbeSignature.every((byte, i) => byte === bytes[i])) return null;
  const [setup, ...registers] = bytes.slice(cmosProbeSignature.length);
  const split = cmosProbeRegisters.length - 1;
  return {
    setupCompleted: (setup! & 0x40) === 0,
    hardware: registers.slice(0, split),
    markers: registers.slice(split),
  };
}

/** Enter a standard BIOS mode, confirm its mode number, then draw two distinct pixel blocks. */
export function graphicsDiagnostic(mode: 0x06 | 0x10 | 0x13) {
  const image = Buffer.alloc(360 * 1024);
  image.set([0xeb, 0x3c, 0x90]);
  image.write('EMUCAT  ', 3, 'ascii');
  image.set([0, 2, 2, 1, 0, 2, 112, 0, 0xd0, 2, 0xfd, 2, 0, 9, 0, 2, 0], 11);
  image.set(
    [
      0xfa,
      0x31,
      0xc0,
      0x8e,
      0xd0,
      0xbc,
      0x00,
      0x7c,
      0xfb,
      0xb8,
      mode,
      0x00,
      0xcd,
      0x10,
      0xb4,
      0x0f,
      0xcd,
      0x10,
      0x24,
      0x7f,
      0x3c,
      mode,
      0x75,
      0x27,
      0x31,
      0xdb,
      0xba,
      0x10,
      0x00, // Page 0; y = 16
      0xb9,
      0x10,
      0x00, // x = 16
      0xb8,
      mode === 0x06 ? 1 : 15,
      0x0c,
      0xcd,
      0x10,
      0x41,
      0x83,
      0xf9,
      0x30,
      0x72,
      0xf5, // Draw x = 16..47
      0xb9,
      0x40,
      0x00,
      0xb8,
      mode === 0x06 ? 1 : 15,
      0x0c,
      0xcd,
      0x10,
      0x41,
      0x83,
      0xf9,
      0x60,
      0x72,
      0xf5, // Draw x = 64..95
      0x42,
      0x83,
      0xfa,
      0x30,
      0x72,
      0xde, // Repeat for y = 16..47
      0xfb,
      0xf4,
      0xeb,
      0xfd,
    ],
    62,
  );
  image.set([0x55, 0xaa], 510);
  return image;
}

/** Original 8086 guest probe. Wait for an explicit I before selecting background intensity. */
export function m24TextDiagnostic() {
  const image = Buffer.alloc(360 * 1024);
  image.set([
    0xfa,
    0x31,
    0xc0,
    0x8e,
    0xd0,
    0xbc,
    0,
    0x7c,
    0xfb, // SS:SP = 0000:7C00
    0xb8,
    3,
    0,
    0xcd,
    0x10,
    0xba,
    0xd4,
    3,
    0xb0,
    0x0a,
    0xee,
    0x42,
    0xb0,
    0x20,
    0xee, // Disable the cursor.
    0xba,
    0xd8,
    3,
    0xb0,
    0x29,
    0xee, // Enable text blink.
    0xb8,
    0,
    0xb8,
    0x8e,
    0xc0,
    0x26,
    0xc7,
    0x06,
    0,
    0,
    0x41,
    0x0f, // Intense A.
    0x26,
    0xc7,
    0x06,
    2,
    0,
    0x41,
    0x07, // Normal A.
    0x26,
    0xc7,
    0x06,
    4,
    0,
    0x41,
    0x8f, // Blinking A.
    0x26,
    0xc7,
    0x06,
    6,
    0,
    0x20,
    0x97, // Blue background.
    0x31,
    0xc0,
    0xcd,
    0x16,
    0x3c,
    0x69,
    0x75,
    0xf8,
    0xba,
    0xd8,
    3,
    0xb0,
    9,
    0xee, // The high attribute bit now brightens the background.
    0xfb,
    0xf4,
    0xeb,
    0xfd,
  ]);
  image.set([0x55, 0xaa], 510);
  return image;
}

export async function hasGraphicsPattern(png: Buffer, mode: 0x06 | 0x10 | 0x13) {
  const { data, info } = await sharp(png)
    .greyscale()
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const width = mode === 0x13 ? 320 : 640;
  const height = mode === 0x10 ? 350 : 200;
  const at = (x: number, y: number) =>
    data[
      Math.floor((y * info.height) / height) * info.width + Math.floor((x * info.width) / width)
    ]!;
  return at(28, 27) > 100 && at(76, 27) > 100 && at(54, 27) < 30 && at(28, 54) < 30;
}
