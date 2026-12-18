import {
  browserFloppyCapacitySchema,
  browserFloppyShapes,
  canonicalPcx86Json,
  pcx86FontRoutes,
  pcx86GeometrySchema,
  pcx86Sha256,
  verifyPcx86Construction,
} from '@emucat/contracts';
import type { Pcx86GeneratedComponent as Pcx86Component, Pcx86Graph } from '@emucat/contracts';
import { z } from 'zod';
import { sha256 } from './source.js';

const positive = z
  .number()
  .int()
  .positive()
  .max(2 ** 31);
const names = z.array(z.string().min(1).max(80)).max(64);
const numbers = z.array(positive).max(64);
const shapeTable = z.record(z.string().regex(/^\d{1,4}$/), pcx86GeometrySchema);
const budgetsSchema = z.strictObject({
  ramBytes: positive,
  firmwareBytes: positive,
  floppyBytes: positive,
  hardDiskBytes: positive,
  selectedMediaBytes: positive,
  transferBytes: positive,
  captureBytes: positive,
  hardDiskSectors: positive,
  mouseQueueBytes: positive,
  concurrentCommands: z.literal(1),
  definitionBytes: positive,
  components: positive,
  declaredFirmwareUses: positive,
  effectiveFirmwareUses: positive,
  romBytesPerUse: positive,
  fontBytesPerUse: numbers,
  screenshotBytes: positive,
  physicalFloppySlots: positive,
  physicalHardDiskSlots: positive,
  nativeReadinessMs: positive,
});
const profileSchema = z.strictObject({
  id: z.literal('pcx86-2.30-construction-abi3'),
  version: z.literal(1),
  capabilities: names,
  parameters: z.strictObject({
    clockHz: z.record(z.string().regex(/^\d{4,5}$/), numbers),
    busWidths: numbers,
    chipsets: z.record(
      z.string().regex(/^[a-z0-9]{1,16}$/),
      z.strictObject({
        cpu: numbers,
        dips: z.enum(['absent', 'sw1-required', 'sw1-and-sw2-required']),
        monitor: names,
        hdc: z.enum(['XT', 'AT']).nullable(),
      }),
    ),
    ram: z.strictObject({
      alignment: positive,
      allocation: names,
      regions32Bit: positive,
      sparseBusWidths: numbers,
      extendedBase24Bit: positive,
      aggregateMaxBytes: positive,
    }),
    rom: z.strictObject({
      alignment: positive,
      aliases: z.literal('ordered-disjoint'),
      roles: names,
    }),
    video: z.strictObject({
      models: names,
      dual: names,
      maxPixelsPerDisplay: positive,
      egaSwitches: names,
      irqs: z.array(positive.nullable()).max(16),
      fontLayouts: names,
    }),
    keyboard: z.record(z.enum(['20', '24', '32']), names),
    floppy: z.strictObject({
      earlySlots: names,
      cmosSlots: names,
      mediaKiB: numbers,
      shapes: shapeTable,
      driveMediaKiB: z
        .partialRecord(
          z.literal(['180', '360', '1200', '1440']),
          z.array(browserFloppyCapacitySchema).min(1).max(4),
        )
        .optional(),
    }),
    hardDisk: z.strictObject({
      positions: z.array(z.literal([0, 1])).max(2),
      selectable: z.array(z.literal(0)).max(1),
      types: z.record(
        z.enum(['XT', 'AT', 'COMPAQ']),
        z.array(z.number().int().min(0).max(47)).max(48),
      ),
      interfaces: names,
      shapes: z.record(z.enum(['XT', 'AT', 'COMPAQ']), shapeTable),
    }),
    peripherals: names,
  }),
  budgets: budgetsSchema,
  operations: names,
  conditionalOperations: z.strictObject({
    mouse: z.literal('peripheral.mouse'),
    audio: z.literal('audio.soundblaster.sb2').optional(),
    mountOptical: z.literal('optical.atapi.secondary-pio').optional(),
  }),
  media: z.strictObject({
    explicitEmptySlots: z.literal(true),
    floppyReadOnly: z.literal(true),
    hardDiskWritable: z.literal(true),
    exchange: z.literal('floppy-only'),
    capture: z.literal('changed-floppies-and-selected-primary-hard-disk'),
    captureState: z.literal('paused'),
    terminalCapture: z.literal(true),
  }),
  display: z.strictObject({
    ordered: z.literal(true),
    nullSelection: z.literal('single-only'),
    initialSelection: z.literal('single-only'),
    screenshotType: z.literal('image/png'),
  }),
  input: z.strictObject({
    keyboard: z.literal('Set-1'),
    scanLengths: numbers,
    queuedScanBytes: positive,
    mouseDelta: positive,
    mouseButtons: positive,
    mouseReleaseReserveBytes: positive,
  }),
  sha256: pcx86Sha256,
});

type Profile = z.infer<typeof profileSchema>;
const authenticated = Symbol('Externally pinned ABI 3 profile');
export type AuthenticatedProfile = Profile & { [authenticated]: true };

export function authenticatePcx86CapabilityProfile(
  raw: unknown,
  pinnedDigest: string,
): AuthenticatedProfile {
  const { sha256: digest, ...body } = profileSchema.parse(raw);
  if (digest !== pinnedDigest || sha256(canonicalPcx86Json(body)) !== pinnedDigest)
    throw new Error('Runtime capability profile does not match its externally verified pin.');
  const { driveMediaKiB, mediaKiB, shapes } = body.parameters.floppy;
  if (
    driveMediaKiB &&
    Object.values(driveMediaKiB).some(
      (sizes) =>
        new Set(sizes).size !== sizes.length ||
        sizes.some(
          (size) =>
            !mediaKiB.includes(size) ||
            canonicalPcx86Json(shapes[size] ?? null) !==
              canonicalPcx86Json(browserFloppyShapes[size]),
        ),
    )
  )
    throw new Error('Runtime capability profile has inconsistent floppy geometry.');
  return { ...body, sha256: digest, [authenticated]: true };
}

type DriveCapacity = Extract<
  Pcx86Graph['components'][number],
  { type: 'fdc' }
>['slots'][number]['capacityKiB'];
const legacyDriveMedia = {
  180: [],
  360: [360],
  1200: [360, 1200],
  1440: [360, 1200, 1440],
} as const;

export function constructionFloppyGeometries(
  profile: AuthenticatedProfile,
  capacity: DriveCapacity,
) {
  const { mediaKiB, shapes, driveMediaKiB } = profile.parameters.floppy;
  const sizes = driveMediaKiB ? (driveMediaKiB[capacity] ?? []) : legacyDriveMedia[capacity];
  return sizes.flatMap((size) => {
    const shape = shapes[size];
    return mediaKiB.includes(size) && shape ? [shape] : [];
  });
}

type Refusal = {
  code:
    | 'definition_invalid'
    | 'missing_capability'
    | 'unsupported_parameter_combination'
    | 'unsupported_media_geometry'
    | 'resource_budget_exceeded';
  message: string;
  component?: string;
};
const refuse = (code: Refusal['code'], message: string, part?: Pcx86Component) => ({
  admitted: false as const,
  reason: { code, message, ...(part ? { component: part.id } : {}) },
});

export async function evaluatePcx86Capability(raw: unknown, profile: AuthenticatedProfile) {
  const verified = await verifyPcx86Construction(raw);
  if (!verified.ok)
    return refuse('definition_invalid', 'The construction definition failed verification.');
  const { definition } = verified;
  const admission = evaluatePcx86Graph(
    definition,
    Buffer.byteLength(canonicalPcx86Json(definition)),
    profile,
  );
  return admission.admitted ? { ...admission, definition } : admission;
}

export function evaluatePcx86Graph(
  definition: Pcx86Graph,
  definitionBytes: number,
  profile: AuthenticatedProfile,
) {
  const { parameters: p, budgets } = profile;
  const missing = definition.capabilities.filter(
    (capability) => !profile.capabilities.includes(capability),
  );
  if (missing.length)
    return refuse(
      'missing_capability',
      `The runtime lacks required capabilities: ${missing.join(', ')}.`,
    );
  if (
    definition.capabilities.includes('audio.soundblaster.sb2') &&
    profile.conditionalOperations.audio !== 'audio.soundblaster.sb2'
  )
    return refuse('missing_capability', 'The runtime does not expose Sound Blaster audio control.');
  if (
    definition.capabilities.includes('optical.atapi.secondary-pio') &&
    profile.conditionalOperations.mountOptical !== 'optical.atapi.secondary-pio'
  )
    return refuse('missing_capability', 'The runtime does not expose ATAPI media mounting.');
  const parts = definition.components;
  const find = <T extends Pcx86Component['type']>(type: T) =>
    parts.find((part): part is Extract<Pcx86Component, { type: T }> => part.type === type);
  const bus = find('bus');
  const cpu = find('cpu');
  const board = find('chipset');
  const keyboard = find('keyboard');
  const fdc = find('fdc');
  const hdc = find('hdc');
  if (!bus || !cpu || !board || !keyboard || !fdc)
    return refuse('definition_invalid', 'A required construction component is missing.');

  const combination = (message: string, part?: Pcx86Component) =>
    refuse('unsupported_parameter_combination', message, part);
  const budget = (message: string, part?: Pcx86Component) =>
    refuse('resource_budget_exceeded', message, part);
  const geometry = (message: string, part: Pcx86Component) =>
    refuse('unsupported_media_geometry', message, part);

  const boardParameters = p.chipsets[board.model];
  if (!boardParameters || !p.busWidths.includes(bus.addressBits))
    return combination('The bus or chipset is not supported.', board);
  const early = boardParameters.dips !== 'absent';
  const twoBanks = boardParameters.dips === 'sw1-and-sw2-required';
  if (
    !boardParameters.monitor.includes(board.monitor) ||
    (early
      ? !board.sw1 || (twoBanks && !board.sw2)
      : board.sw1 !== undefined || board.sw2 !== undefined)
  )
    return combination('The board DIP and monitor combination is not supported.', board);
  if (early && board.sw1?.[twoBanks ? 4 : 1] !== '1')
    return combination('The early-board coprocessor switch must be off.', board);
  if (twoBanks && board.sw2?.[0] !== '1')
    return combination('The floppy switch must select 48 TPI for declared 360 KiB drives.', fdc);
  if (!boardParameters.cpu.includes(cpu.model) || !p.clockHz[cpu.model]?.includes(cpu.hz))
    return combination('The CPU model or clock is not supported on this chipset.', cpu);
  if (!p.keyboard[bus.addressBits].includes(keyboard.model))
    return combination('The keyboard is not supported on this bus.', keyboard);
  if (
    fdc.slots.some((slot) => !(early ? p.floppy.earlySlots : p.floppy.cmosSlots).includes(slot.id))
  )
    return combination('The floppy topology is not supported on this chipset.', fdc);
  if (fdc.slots.length > budgets.physicalFloppySlots)
    return budget('The physical floppy-slot budget is exceeded.', fdc);
  if (fdc.slots.some((slot) => !constructionFloppyGeometries(profile, slot.capacityKiB).length))
    return geometry('A physical floppy drive has an unsupported capacity.', fdc);
  if (hdc) {
    if (hdc.model !== boardParameters.hdc || !p.hardDisk.interfaces.includes(hdc.interface))
      return combination('The hard-disk controller is not supported on this chipset.', hdc);
    if (hdc.slots.length > budgets.physicalHardDiskSlots)
      return budget('The physical hard-disk-slot budget is exceeded.', hdc);
    for (const { index, constraint } of hdc.slots) {
      if (
        !p.hardDisk.positions.some((slot) => slot === index) ||
        (constraint && !p.hardDisk.selectable.some((slot) => slot === index))
      )
        return combination('The constrained physical hard-disk position is not selectable.', hdc);
      if (!constraint) continue;
      const expected = p.hardDisk.shapes[hdc.table][constraint.type];
      if (
        !p.hardDisk.types[hdc.table].includes(constraint.type) ||
        !expected ||
        expected.some((value, axis) => value !== constraint.chs[axis])
      )
        return geometry(
          'The hard disk does not match the supported table, drive type and exact CHS.',
          hdc,
        );
      if (expected.reduce((total, value) => total * value, 1) > budgets.hardDiskBytes)
        return budget('The hard-disk byte budget is exceeded.', hdc);
    }
  }

  const displays = parts.filter((part) => part.type === 'video');
  if (
    displays.length > 1 &&
    !p.video.dual.includes(
      displays
        .map((part) => part.model)
        .sort()
        .join(','),
    )
  )
    return combination('The displays do not have independent native port ownership.');
  if (
    definitionBytes > budgets.definitionBytes ||
    parts.length > budgets.components ||
    definition.firmware.length > budgets.declaredFirmwareUses ||
    definition.firmware.length > budgets.effectiveFirmwareUses
  )
    return budget('The construction definition exceeds the runtime allocation limits.');
  let extended = 0;
  let ram = 0;
  let firmwareBytes = 0;
  const mappings = parts.filter((part) => part.type === 'ram' || part.type === 'rom');
  for (const part of parts) {
    if (part.type === 'video') {
      if (part.screenWidth * part.screenHeight > p.video.maxPixelsPerDisplay)
        return budget('A display exceeds the canvas pixel budget.', part);
      if (
        !p.video.models.includes(part.model) ||
        (part.switches && !p.video.egaSwitches.includes(part.switches)) ||
        (part.irq !== undefined && (!p.video.irqs.includes(part.irq) || (early && part.irq === 9)))
      )
        return combination('The display model, switch or IRQ setting is not supported.', part);
      if (
        part.model === 'vdu' &&
        (!['mono', 'color'].includes(board.monitor) ||
          part.memoryBytes !== (board.monitor === 'mono' ? 4096 : 16384))
      )
        return combination(
          'VDU memory must match the adapter inferred from the board monitor.',
          part,
        );
      if (['cga', 'mda', 'vdu'].includes(part.model)) {
        const address = part.memoryBytes === 4096 ? 0xb0000 : 0xb8000;
        if (
          mappings.some((region) =>
            [region.address, ...(region.type === 'rom' ? region.aliases : [])].some(
              (start) => start < address + 0x8000 && address < start + region.length,
            ),
          )
        )
          return combination('A memory mapping intersects the native video mirrors.', part);
      }
      if (part.font.kind === 'asset') {
        if (!p.video.fontLayouts.includes(part.font.layout))
          return combination('The font layout is not supported.', part);
        firmwareBytes += pcx86FontRoutes[part.font.layout].bytes;
      }
    }
    if (part.type === 'ram' || part.type === 'rom') {
      const alignment = p[part.type].alignment;
      if (part.address % alignment !== 0 || part.length % alignment !== 0)
        return combination('A memory region does not match the runtime block alignment.', part);
    }
    if (part.type === 'ram') {
      ram += part.length;
      if (ram > Math.min(budgets.ramBytes, p.ram.aggregateMaxBytes))
        return budget('Physical RAM exceeds the aggregate byte budget.', part);
      if (
        part.role === 'compaq-high' &&
        !mappings.some(
          (region) =>
            region.type === 'ram' && region.role === 'conventional' && region.length === 0xa0000,
        )
      )
        return combination('COMPAQ high memory requires 640 KiB of conventional memory.', part);
      if (
        !p.ram.allocation.includes(part.allocation) ||
        (part.role === 'sparse' &&
          (!p.ram.sparseBusWidths.includes(bus.addressBits) ||
            (bus.addressBits === 32 && part.address < 0x100000))) ||
        (part.role === 'extended' &&
          bus.addressBits !== 32 &&
          (early || ++extended > 1 || part.address !== p.ram.extendedBase24Bit))
      )
        return combination('A RAM region is not supported by the board memory topology.', part);
    }
    if (part.type === 'rom') {
      if (!p.rom.roles.includes(part.role))
        return combination('The ROM role is not supported.', part);
      if (part.length > budgets.romBytesPerUse)
        return budget('A ROM exceeds its per-use byte budget.', part);
      firmwareBytes += part.length;
    }
  }
  if (firmwareBytes > budgets.firmwareBytes)
    return budget('Decoded firmware exceeds the aggregate byte budget.');
  const operations = [
    ...profile.operations,
    ...Object.entries(profile.conditionalOperations)
      .filter(([, capability]) => definition.capabilities.includes(capability))
      .map(([operation]) => operation),
  ];
  return { admitted: true as const, operations, ram, firmwareBytes };
}
