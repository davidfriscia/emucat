import { createHash } from 'node:crypto';
import { lstat, open } from 'node:fs/promises';
import { PCJS_REFERENCE_BYTES, PCJS_REFERENCE_PROFILE } from '@emucat/contracts';
import JSON5 from 'json5';
import { z } from 'zod';

export const referenceRoles = ['bios', 'cga', 'install'] as const;
export type ReferenceRole = (typeof referenceRoles)[number];
export const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
export const MAX_PACKAGE_BYTES = 1_300_000;
export const MARS_REFERENCE_ENV = 'test';

const inventory = {
  bios: {
    size: 474501,
    sha256: 'dce3fad2bbc4908e8c0e5c38a64ced4583718b8726d536a7ae4d769fa84381d7',
  },
  cga: {
    size: 57895,
    sha256: '05ea57a23f1acdfdc5f979b91ab8116a37ffaf22c1eeda29d595ceb257d5c81f',
  },
  install: {
    size: PCJS_REFERENCE_BYTES.install,
    sha256: '402efc0f1a4895215cdfdbf851ec678a539a6a929a9c729c43b433970536b432',
  },
};

const encoding = (role: ReferenceRole) =>
  z.strictObject({
    size: z.literal(inventory[role].size),
    sha256: z.literal(inventory[role].sha256),
    data: z.base64().length(4 * Math.ceil(inventory[role].size / 3)),
  });

const referenceShape = {
  profile: z.literal(PCJS_REFERENCE_PROFILE),
  target: z.literal('MARS'),
  sources: z.strictObject({
    bios: encoding('bios'),
    cga: encoding('cga'),
    install: encoding('install'),
  }),
};

const packageV1Schema = z.strictObject({
  ...referenceShape,
  version: z.literal(1),
  rights: z.strictObject({
    reference: z
      .string()
      .trim()
      .min(1)
      .max(255)
      .regex(/^[^\p{Cc}]+$/u),
    approvedBy: z
      .string()
      .trim()
      .min(1)
      .max(120)
      .regex(/^[^\p{Cc}]+$/u),
    approvedAt: z.iso.date(),
    purpose: z.literal('private-browser-serving'),
  }),
});
const packageV2Schema = z.strictObject({ ...referenceShape, version: z.literal(2) });
const packageSchema = z.discriminatedUnion('version', [packageV1Schema, packageV2Schema]);

export interface VerifiedReference {
  packageDigest: string;
  rightsReference: string | null;
  assets: Record<ReferenceRole, Buffer>;
}

export async function readBoundedFile(path: string, limit: number): Promise<Buffer> {
  const info = await lstat(path);
  if (!info.isFile()) throw new Error('Expected a regular browser media file');
  const handle = await open(path, 'r');
  try {
    const { size } = await handle.stat();
    if (size < 1 || size > limit) throw new Error('Browser media file is outside its size limit');
    const data = Buffer.alloc(size + 1);
    const { bytesRead } = await handle.read(data, 0, data.length, 0);
    if (bytesRead !== size) throw new Error('Browser media file changed while it was read');
    return data.subarray(0, size);
  } finally {
    await handle.close();
  }
}

export function decodeRom(source: Buffer, decodedSize: number): Buffer {
  const value: unknown = JSON5.parse(source.toString('utf8'));
  const shape = z
    .object({
      width: z.union([z.literal(8), z.literal(16), z.literal(32)]).optional(),
      values: z.array(z.number()).optional(),
      bytes: z.array(z.number()).optional(),
      words: z.array(z.number()).optional(),
      longs: z.array(z.number()).optional(),
    })
    .parse(value);
  const encodings = [
    { values: shape.values, width: shape.width },
    { values: shape.bytes, width: 8 },
    { values: shape.words, width: 16 },
    { values: shape.longs, width: 32 },
  ].filter(({ values }) => values !== undefined);
  const entry = encodings[0];
  if (encodings.length !== 1 || !entry?.values || !entry.width) {
    throw new Error('Firmware must declare one supported numeric data array');
  }
  const bytesPerValue = entry.width / 8;
  if (entry.values.length * bytesPerValue !== decodedSize) {
    throw new Error('Firmware decoded length does not match the qualified inventory');
  }
  const bytes = Buffer.alloc(decodedSize);
  const max = 2 ** entry.width - 1;
  const min = entry.width === 32 ? -(2 ** 31) : 0;
  for (const [index, number] of entry.values.entries()) {
    if (!Number.isInteger(number) || number < min || number > max) {
      throw new Error('Firmware contains an invalid numeric value');
    }
    bytes.writeUIntLE(number < 0 ? number + 2 ** 32 : number, index * bytesPerValue, bytesPerValue);
  }
  return bytes;
}

export function validateInstall(bytes: Buffer): Buffer {
  if (
    bytes.length !== PCJS_REFERENCE_BYTES.install ||
    bytes.readUInt16LE(11) !== 512 ||
    bytes.readUInt16LE(19) !== 720 ||
    bytes.readUInt16LE(24) !== 9 ||
    bytes.readUInt16LE(26) !== 2 ||
    bytes.readUInt16LE(22) !== 2 ||
    bytes[21] !== 0xfd
  )
    throw new Error('Installation floppy is not the qualified FAT12 40×2×9×512 geometry');
  return bytes;
}

function checkSource(role: ReferenceRole, data: Buffer): void {
  if (data.length !== inventory[role].size || sha256(data) !== inventory[role].sha256) {
    throw new Error(`${role} does not match the approved source length and SHA-256`);
  }
}

export function verifyPackage(contents: Buffer): VerifiedReference {
  if (contents.length > MAX_PACKAGE_BYTES)
    throw new Error('Browser reference package is too large');
  const manifest = packageSchema.parse(JSON.parse(contents.toString('utf8')));
  const decode = (role: ReferenceRole) => {
    const source = manifest.sources[role].data;
    const data = Buffer.from(source, 'base64');
    if (data.toString('base64') !== source)
      throw new Error('Noncanonical reference asset encoding');
    checkSource(role, data);
    return role === 'install' ? validateInstall(data) : decodeRom(data, PCJS_REFERENCE_BYTES[role]);
  };
  return {
    packageDigest: sha256(contents),
    rightsReference: manifest.version === 1 ? manifest.rights.reference : null,
    assets: { bios: decode('bios'), cga: decode('cga'), install: decode('install') },
  };
}

export async function preparePackage(input: Record<ReferenceRole, string>): Promise<Buffer> {
  const source = async (role: ReferenceRole) => {
    const bytes = await readBoundedFile(input[role], inventory[role].size);
    checkSource(role, bytes);
    return { ...inventory[role], data: bytes.toString('base64') };
  };
  const contents = Buffer.from(
    JSON.stringify({
      version: 2,
      profile: PCJS_REFERENCE_PROFILE,
      target: 'MARS',
      sources: {
        bios: await source('bios'),
        cga: await source('cga'),
        install: await source('install'),
      },
    }),
  );
  verifyPackage(contents);
  return contents;
}
