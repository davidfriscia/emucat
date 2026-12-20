import { z } from 'zod';
import type { Pcx86Graph } from './pcx86-construction.js';

export const PCX86_NVRAM_CODEC = 'pcx86-at-cmos-v1';
const digest = z.string().regex(/^[0-9a-f]{64}$/);
const identity = {
  codec: z.literal(PCX86_NVRAM_CODEC),
  definitionDigest: digest,
  biosSha256: digest,
};
export const browserNvramSchema = z.strictObject({
  ...identity,
  value: z.union([z.literal(1), z.literal(2)]),
  sha256: digest,
});
export const browserNvramTargetSchema = z.strictObject({
  ...identity,
  vmId: z.uuid(),
  definitionVersion: z.literal(2).optional(),
});
export const browserNvramRevisionSchema = z.strictObject({
  target: browserNvramTargetSchema,
  revision: z.uuid(),
  record: browserNvramSchema.nullable(),
});
export const browserNvramSaveSchema = z.strictObject({
  target: browserNvramTargetSchema,
  expected: z.uuid().nullable(),
  attempt: z.uuid(),
  record: browserNvramSchema.nullable(),
});
export const browserNvramReceiptSchema = browserNvramRevisionSchema.extend({ attempt: z.uuid() });
export const browserNvramSourceSchema = z.strictObject({
  current: browserNvramRevisionSchema.nullable(),
});
export type BrowserNvram = z.infer<typeof browserNvramSchema>;
export type BrowserNvramTarget = z.infer<typeof browserNvramTargetSchema>;
export type BrowserNvramSave = z.infer<typeof browserNvramSaveSchema>;
export type BrowserNvramReceipt = z.infer<typeof browserNvramReceiptSchema>;
export type BrowserNvramRevision = z.infer<typeof browserNvramRevisionSchema>;

const reviewed = {
  b9dab88ea3768d788dbac6feaa95b29f1610291742b0fc7e8fdcab99cdb46b2f: {
    chipset: 'deskpro386',
    bios: '834ce0ae3865e1be69c81eaedf32e7d663b4927c29dcea38748659bf15da4d43',
    max: 2,
  },
  ccef5f4323bb5d3f77800af5fa0df98bf801d1c5ab51d9c89c0bdb7c02e1d398: {
    chipset: '5170',
    bios: '872febf7d7034bfadf72ed1936e06600eca72456b9ded41d15b7a284de20337d',
    max: 1,
  },
} as const;
const cga = '37527f661580e5a09710051cec67422abfadf31c61b841537a91e7f27be19304';

function policy(definition: string) {
  return Object.hasOwn(reviewed, definition) ? reviewed[definition as keyof typeof reviewed] : null;
}
const codecBoards = Object.values(reviewed);
const ibmAt = reviewed.ccef5f4323bb5d3f77800af5fa0df98bf801d1c5ab51d9c89c0bdb7c02e1d398;
const deskpro = reviewed.b9dab88ea3768d788dbac6feaa95b29f1610291742b0fc7e8fdcab99cdb46b2f;

export const generatedNvramVideoSchema = z
  .array(z.strictObject({ model: z.enum(['ega', 'vga']), optionRomSha256: digest }))
  .max(2)
  .refine((routes) => new Set(routes.map(({ model }) => model)).size === routes.length);

export const nvramCapabilitySchema = z.enum([
  'supported',
  'not-supported',
  'not-applicable',
  'unqualified',
  'incompatible',
  'unresolved',
]);
export type NvramCapability = z.infer<typeof nvramCapabilitySchema>;

type NvramHardware = {
  runtime: {
    nvramCodec?: typeof PCX86_NVRAM_CODEC | undefined;
    generatedNvram?: true | undefined;
    generatedNvramVideo?: z.infer<typeof generatedNvramVideoSchema> | undefined;
  };
  definition: { version: 1 | 2; digest: string; components: Pcx86Graph['components'] };
  firmware: readonly ({
    role: string;
    consumer: string;
    decoded: { sha256: string };
  } & ({ id: string } | { use: string }))[];
};

function admitsIbmOptionRom({ definition, firmware, runtime }: NvramHardware) {
  const displays = definition.components.filter((part) => part.type === 'video');
  const roms = definition.components.filter((part) => part.type === 'rom');
  const font = displays[0]?.font;
  const chipset = definition.components.find((part) => part.type === 'chipset');
  if (
    displays.length !== 1 ||
    roms.length !== 2 ||
    chipset?.monitor !== 'ega' ||
    font?.kind !== 'option-rom' ||
    firmware.length !== 2
  )
    return false;
  const system = roms.find((part) => part.role === 'bios');
  const rom = roms.find((part) => part.id === font.rom);
  const bios = firmware.find((row) => row.role === 'bios');
  const option = firmware.find((row) => row.role === 'video-option');
  if (
    !system ||
    !bios ||
    bios.consumer !== system.id ||
    ('use' in bios ? bios.use : bios.id) !== system.firmware ||
    rom?.role !== 'video-option' ||
    rom.notify?.video !== displays[0]?.id ||
    !option ||
    option.consumer !== rom.id ||
    ('use' in option ? option.use : option.id) !== rom.firmware
  )
    return false;
  return runtime.generatedNvramVideo?.some(
    ({ model, optionRomSha256 }) =>
      model === displays[0]?.model && optionRomSha256 === option.decoded.sha256,
  );
}

function nvramBios({ runtime, definition, firmware }: NvramHardware) {
  const chipset = definition.components.find((part) => part.type === 'chipset');
  const systemFirmware = firmware.filter((row) => row.role === 'bios');
  const bios = systemFirmware[0]?.decoded.sha256;
  const board =
    definition.version === 1
      ? policy(definition.digest)
      : runtime.generatedNvram
        ? codecBoards.find(
            ({ bios: hash, chipset: model }) => hash === bios && model === chipset?.model,
          )
        : null;
  if (
    !board ||
    runtime.nvramCodec !== PCX86_NVRAM_CODEC ||
    chipset?.model !== board.chipset ||
    systemFirmware.length !== 1 ||
    bios !== board.bios
  )
    return null;
  if (
    firmware.length === 2 &&
    firmware.some((row) => row.role === 'video-font' && row.decoded.sha256 === cga)
  )
    return board.bios;
  if (
    definition.version === 2 &&
    board === ibmAt &&
    admitsIbmOptionRom({ runtime, definition, firmware })
  )
    return board.bios;
  return null;
}

export function browserNvramCapability(hardware: NvramHardware | null): NvramCapability {
  if (!hardware) return 'unresolved';
  if (nvramBios(hardware)) return 'supported';
  const { definition, firmware, runtime } = hardware;
  const chipset = definition.components.find((part) => part.type === 'chipset');
  if (!chipset) return 'unresolved';
  if (!codecBoards.some(({ chipset: model }) => model === chipset.model)) return 'not-applicable';
  if (!runtime.nvramCodec || (definition.version === 2 && !runtime.generatedNvram))
    return 'not-supported';
  const bios = firmware.find((row) => row.role === 'bios')?.decoded.sha256;
  if (
    bios === deskpro.bios &&
    chipset.model === deskpro.chipset &&
    definition.components.some((part) => part.type === 'video' && part.model !== 'cga')
  )
    return 'incompatible';
  return bios ? 'unqualified' : 'unresolved';
}

export function browserNvramTarget(
  launch: NvramHardware & { storageIdentity?: { vmId: string } | undefined },
): BrowserNvramTarget | null {
  const bios = nvramBios(launch);
  if (!bios || !launch.storageIdentity) return null;
  const { definition, storageIdentity } = launch;
  return {
    codec: PCX86_NVRAM_CODEC,
    vmId: storageIdentity.vmId,
    definitionDigest: definition.digest,
    biosSha256: bios,
    ...(definition.version === 2 ? { definitionVersion: 2 } : {}),
  };
}

export function sameNvramTarget(a: BrowserNvramTarget, b: BrowserNvramTarget) {
  return (
    a.vmId === b.vmId &&
    a.codec === b.codec &&
    a.definitionDigest === b.definitionDigest &&
    a.definitionVersion === b.definitionVersion &&
    a.biosSha256 === b.biosSha256
  );
}

export function nvramDigestInput(target: BrowserNvramTarget, record: BrowserNvram) {
  const board =
    target.definitionVersion === 2
      ? codecBoards.find(({ bios }) => bios === target.biosSha256)
      : policy(target.definitionDigest);
  if (
    !board ||
    target.codec !== record.codec ||
    target.definitionDigest !== record.definitionDigest ||
    target.biosSha256 !== board.bios ||
    target.biosSha256 !== record.biosSha256 ||
    (record.value !== 1 && (record.value !== 2 || board.max !== 2))
  )
    throw new Error('NVRAM does not match the machine binding and firmware.');
  return `${record.codec}:${record.definitionDigest}:${record.biosSha256}:${record.value}`;
}

export async function verifyBrowserNvram(target: BrowserNvramTarget, record: BrowserNvram | null) {
  if (!record) return;
  const bytes = new TextEncoder().encode(nvramDigestInput(target, record));
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const actual = Array.from(hash, (byte) => byte.toString(16).padStart(2, '0')).join('');
  if (actual !== record.sha256) throw new Error('NVRAM did not pass SHA-256 verification.');
}
