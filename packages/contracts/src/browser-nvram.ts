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

export const PCX86_RAW_NVRAM_CODEC = 'pcx86-at-cmos-ram-v1';
export const PCX86_RAW_NVRAM_BYTES = 47;
const rawBinding = {
  deviceModel: z.enum(['5170', 'deskpro386']),
  definitionDigest: digest.length(64),
  biosSha256: digest.length(64),
};
const rawIdentity = {
  codec: z.literal(PCX86_RAW_NVRAM_CODEC),
  ...rawBinding,
  definitionVersion: z.literal(2),
};
export const generatedRawNvramSchema = z.strictObject({
  codec: rawIdentity.codec,
  bindings: z
    .array(z.strictObject(rawBinding))
    .min(1)
    .max(32)
    .refine(
      (bindings) => new Set(bindings.map((item) => item.definitionDigest)).size === bindings.length,
    ),
});
export const browserRawNvramSchema = z.strictObject({
  ...rawIdentity,
  byteLength: z.literal(PCX86_RAW_NVRAM_BYTES),
  payloadHex: z
    .string()
    .length(94)
    .regex(/^[0-9a-f]{94}$/),
  sha256: digest.length(64),
});
export const browserRawNvramTargetSchema = z.strictObject({ ...rawIdentity, vmId: z.uuid() });
export const browserRawNvramRevisionSchema = browserNvramRevisionSchema.extend({
  target: browserRawNvramTargetSchema,
  record: browserRawNvramSchema.nullable(),
});
export const browserRawNvramSaveSchema = browserNvramSaveSchema.extend({
  target: browserRawNvramTargetSchema,
  record: browserRawNvramSchema.nullable(),
});
export const browserRawNvramReceiptSchema = browserRawNvramRevisionSchema.extend({
  attempt: z.uuid(),
});
export const browserRawNvramSourceSchema = z.strictObject({
  current: browserRawNvramRevisionSchema.nullable(),
});
export const workbenchNvramSaveSchema = z.union([
  browserNvramSaveSchema,
  browserRawNvramSaveSchema,
]);
export const workbenchNvramRevisionSchema = z.union([
  browserNvramRevisionSchema,
  browserRawNvramRevisionSchema,
]);
export const workbenchNvramReceiptSchema = z.union([
  browserNvramReceiptSchema,
  browserRawNvramReceiptSchema,
]);
export type BrowserRawNvram = z.infer<typeof browserRawNvramSchema>;
export type BrowserRawNvramTarget = z.infer<typeof browserRawNvramTargetSchema>;
export type BrowserRawNvramSave = z.infer<typeof browserRawNvramSaveSchema>;
export type WorkbenchNvram = BrowserNvram | BrowserRawNvram;
export type WorkbenchNvramTarget = BrowserNvramTarget | BrowserRawNvramTarget;
export type WorkbenchNvramSave = z.infer<typeof workbenchNvramSaveSchema>;
export type WorkbenchNvramRevision = z.infer<typeof workbenchNvramRevisionSchema>;
export type WorkbenchNvramReceipt = z.infer<typeof workbenchNvramReceiptSchema>;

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
    generatedRawNvram?: z.infer<typeof generatedRawNvramSchema> | undefined;
  };
  definition: { version: 1 | 2; digest: string; components: Pcx86Graph['components'] };
  firmware: readonly ({
    role: string;
    consumer: string;
    decoded: { sha256: string };
  } & ({ id: string } | { use: string }))[];
};

type NvramLaunch = NvramHardware & {
  storageIdentity?: { vmId: string } | undefined;
  media?: {
    hardDisk: {
      controller: string;
      model: string;
      table: string;
      interface: string;
      slots: readonly {
        index: number;
        selected: { chs: readonly number[]; driveType: number; readOnly: boolean } | null;
      }[];
    } | null;
  };
};

function rawNvramBinding({ runtime, definition, firmware, media }: NvramLaunch) {
  if (
    definition.version !== 2 ||
    !media ||
    runtime.generatedRawNvram?.codec !== PCX86_RAW_NVRAM_CODEC
  )
    return null;
  const { components } = definition;
  const chipsets = components.filter(({ type }) => type === 'chipset');
  const bios = firmware.filter(({ role }) => role === 'bios');
  const system = components.filter((part) => part.type === 'rom' && part.role === 'bios');
  const [chipset] = chipsets;
  const [descriptor] = bios;
  const [rom] = system;
  if (
    chipsets.length !== 1 ||
    chipset?.type !== 'chipset' ||
    bios.length !== 1 ||
    !descriptor ||
    system.length !== 1 ||
    rom?.type !== 'rom' ||
    descriptor.consumer !== rom.id ||
    ('use' in descriptor ? descriptor.use : descriptor.id) !== rom.firmware ||
    components.some(({ type }) => type === 'atapi')
  )
    return null;
  const binding = runtime.generatedRawNvram.bindings.find(
    (route) =>
      route.definitionDigest === definition.digest &&
      route.deviceModel === chipset.model &&
      route.biosSha256 === descriptor.decoded.sha256,
  );
  if (!binding) return null;
  const controllers = components.filter((part) => part.type === 'hdc');
  const disk = media.hardDisk;
  if (!controllers.length && disk === null) return { binding, diskAttached: false };
  const [controller] = controllers;
  if (
    controllers.length !== 1 ||
    !controller ||
    !disk ||
    controller.model !== 'AT' ||
    controller.interface !== 'at-pio' ||
    controller.slots.some(({ index, constraint }) => index !== 0 && constraint !== null) ||
    disk.controller !== controller.id ||
    disk.model !== controller.model ||
    disk.table !== controller.table ||
    disk.interface !== controller.interface
  )
    return null;
  const primary = controller.slots.find(({ index }) => index === 0)?.constraint;
  const selected = disk.slots.filter((slot) => slot.selected !== null);
  const [slot] = selected;
  if (
    !primary ||
    selected.length !== 1 ||
    slot?.index !== 0 ||
    !slot.selected ||
    slot.selected.readOnly ||
    slot.selected.driveType !== primary.type ||
    !primary.chs.every((part, index) => part === slot.selected?.chs[index]) ||
    slot.selected.chs.length !== primary.chs.length
  )
    return null;
  return { binding, diskAttached: true };
}

export function browserRawNvramTarget(launch: NvramLaunch) {
  const match = rawNvramBinding(launch);
  if (!match || !launch.storageIdentity) return null;
  const target: BrowserRawNvramTarget = {
    ...match.binding,
    definitionVersion: 2,
    codec: PCX86_RAW_NVRAM_CODEC,
    vmId: launch.storageIdentity.vmId,
  };
  return { target, diskAttached: match.diskAttached };
}

export function browserActiveNvramTarget(launch: NvramLaunch) {
  return browserRawNvramTarget(launch)?.target ?? browserNvramTarget(launch);
}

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

export function browserNvramCapability(hardware: NvramLaunch | null): NvramCapability {
  if (!hardware) return 'unresolved';
  if (rawNvramBinding(hardware) || nvramBios(hardware)) return 'supported';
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

export function sameNvramTarget(a: WorkbenchNvramTarget, b: WorkbenchNvramTarget) {
  return (
    a.vmId === b.vmId &&
    a.codec === b.codec &&
    a.definitionDigest === b.definitionDigest &&
    a.definitionVersion === b.definitionVersion &&
    a.biosSha256 === b.biosSha256 &&
    (a.codec !== PCX86_RAW_NVRAM_CODEC ||
      (b.codec === PCX86_RAW_NVRAM_CODEC && a.deviceModel === b.deviceModel))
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
  return verifyWorkbenchNvram(target, record);
}

export function rawNvramDigestInput(target: BrowserRawNvramTarget, record: BrowserRawNvram) {
  const parsed = browserRawNvramSchema.parse(record);
  if (!sameNvramTarget(target, { ...parsed, vmId: target.vmId }))
    throw new Error('Raw NVRAM does not match the device, definition and BIOS.');
  return JSON.stringify([
    parsed.codec,
    parsed.deviceModel,
    parsed.definitionVersion,
    parsed.definitionDigest,
    parsed.biosSha256,
    parsed.byteLength,
    parsed.payloadHex,
  ]);
}

export function workbenchNvramDigestInput(target: WorkbenchNvramTarget, record: WorkbenchNvram) {
  if (target.codec === PCX86_NVRAM_CODEC && record.codec === PCX86_NVRAM_CODEC)
    return nvramDigestInput(target, record);
  if (target.codec === PCX86_RAW_NVRAM_CODEC && record.codec === PCX86_RAW_NVRAM_CODEC) {
    const input = rawNvramDigestInput(target, record);
    // Both reviewed BIOSes store the sum of indices 0x10..0x2d in bytes 0x2e/0x2f.
    let sum = 0;
    for (let i = 0; i < 30; i++)
      sum += Number.parseInt(record.payloadHex.slice(i * 2, i * 2 + 2), 16);
    if (sum !== Number.parseInt(record.payloadHex.slice(60, 64), 16))
      throw new Error('Raw NVRAM did not pass the BIOS checksum.');
    return input;
  }
  throw new Error('NVRAM does not match the target codec.');
}

export async function verifyWorkbenchNvram(
  target: WorkbenchNvramTarget,
  record: WorkbenchNvram | null,
) {
  if (!record) return;
  const bytes = new TextEncoder().encode(workbenchNvramDigestInput(target, record));
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const actual = Array.from(hash, (byte) => byte.toString(16).padStart(2, '0')).join('');
  if (actual !== record.sha256) throw new Error('NVRAM did not pass SHA-256 verification.');
}
