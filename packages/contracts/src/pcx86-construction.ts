import { z } from 'zod';

export const PCX86_CONSTRUCTION_SCHEMA = 'emucat.pcx86.machine-construction';
export const PCX86_ENGINE_REVISION = '3f4b8fb08c8552256623b9ab93916beda1fa375c';
export const PCX86_DEFINITION_MAX_BYTES = 128 * 1024;
export const pcx86Revision = z.string().regex(/^[0-9a-f]{40}$/);
export const pcx86Sha256 = z.string().regex(/^[0-9a-f]{64}$/);
export const pcx86SourcePath = z
  .string()
  .max(256)
  .regex(/^(?:machines|devices)\/pcx86(?:\/[A-Za-z0-9_-][A-Za-z0-9_.-]*)+$/);
export const pcx86XmlPath = z
  .string()
  .max(256)
  .regex(/^machines\/pcx86(?:\/[A-Za-z0-9_-][A-Za-z0-9_.-]*)*\/[A-Za-z0-9_-][A-Za-z0-9_.-]*\.xml$/);
const id = z
  .string()
  .max(48)
  .regex(/^[A-Za-z][A-Za-z0-9_-]*$/);
const uint = z.number().int().min(0).max(0xffffffff);
const size = uint.min(1);
const switches = z.string().regex(/^[01]{8}$/);
const monitor = z.enum(['none', 'tv', 'mono', 'color', 'ega', 'vga']);
const chassis = z.enum([
  '4860',
  '5150',
  '5160',
  '5170',
  'att6300',
  'deskpro386',
  'mpc1600',
  'z150',
]);
const ramRole = z.enum(['conventional', 'extended', 'sparse', 'compaq-high']);
const videoModel = z.enum(['mda', 'cga', 'ega', 'vga', 'vdu']);
const fontLayout = z.enum(['ibm-cga-mda-8k', 'cga-2k']);
export const pcx86M24OgcFirmware = {
  bios: '708e321b6638ae26918d85ea2156af56b3aa098db41b723a5e2eb4b5d856982b',
  characterRom: '2e0388c9e5c53432679a4a87fbe7705f55585420a55d2004ad2c1ea78119fda8',
} as const;
const floppySize = z.union([z.literal(360), z.literal(1200), z.literal(1440)]);
const diskTable = z.enum(['XT', 'AT', 'COMPAQ']);
export const pcx86GeometrySchema = z.tuple([
  z.number().int().min(1).max(1024),
  z.number().int().min(1).max(16),
  z.number().int().min(1).max(63),
  z.literal(512),
]);
const floppySlot = z.strictObject({
  id: z.enum(['A', 'B', 'C', 'D']),
  capacityKiB: floppySize,
  empty: z.literal('no-medium'),
});
const diskSlot = z.strictObject({
  index: z.number().int().min(0).max(1),
  empty: z.literal('no-medium'),
  selection: z.literal('vm-specific'),
  constraint: z.strictObject({ type: uint.max(47), chs: pcx86GeometrySchema }).nullable(),
});
const romUse = z.strictObject({
  video: id,
  offsets: z.array(uint.max(0x7ffff)).max(4),
});
const romRole = z.enum(['bios', 'basic', 'disk-option', 'video-option', 'expansion']);
const firmwareRole = z.enum([...romRole.options, 'video-font']);
export const pcx86KeyboardModels = ['us62', 'us83', 'us84', 'us101', 'iso102'] as const;

function componentSchemaFor<
  T extends z.ZodRawShape,
  F extends z.ZodType,
  V extends z.ZodType,
  L extends z.ZodType,
>(provenance: T, capacities: F, models: V, layouts: L) {
  const component = { id, ...provenance };
  return z.discriminatedUnion('type', [
    z.strictObject({
      ...component,
      type: z.literal('cpu'),
      model: z.union([
        z.literal(8088),
        z.literal(8086),
        z.literal(80188),
        z.literal(80286),
        z.literal(80386),
      ]),
      hz: uint.min(1).max(100_000_000),
    }),
    z.strictObject({
      ...component,
      type: z.literal('bus'),
      addressBits: z.union([z.literal(20), z.literal(24), z.literal(32)]),
    }),
    z.strictObject({
      ...component,
      type: z.literal('chipset'),
      model: chassis,
      sw1: switches.optional(),
      sw2: switches.optional(),
      monitor,
      speaker: z.boolean(),
    }),
    z.strictObject({
      ...component,
      type: z.literal('ram'),
      role: ramRole,
      address: uint,
      length: size,
      allocation: z.enum(['fixed', 'chipset-switches']),
      biosTest: z.boolean(),
    }),
    z.strictObject({
      ...component,
      type: z.literal('rom'),
      role: romRole,
      address: uint,
      length: size.max(512 * 1024),
      aliases: z.array(uint).max(8),
      firmware: id,
      notify: romUse.optional(),
    }),
    z.strictObject({
      ...component,
      type: z.literal('video'),
      model: models,
      memoryBytes: size.max(256 * 1024),
      screenWidth: size.max(4096),
      screenHeight: size.max(4096),
      switches: z
        .string()
        .regex(/^[01]{4}$/)
        .optional(),
      irq: uint.max(15).nullable().optional(),
      font: z.discriminatedUnion('kind', [
        z.strictObject({
          kind: z.literal('asset'),
          firmware: id,
          layout: layouts,
        }),
        z.strictObject({ kind: z.literal('option-rom'), rom: id }),
      ]),
    }),
    z.strictObject({
      ...component,
      type: z.literal('keyboard'),
      model: z.enum(pcx86KeyboardModels),
    }),
    z.strictObject({
      ...component,
      type: z.literal('fdc'),
      model: z.literal('pcx86-fdc'),
      slots: z
        .array(floppySlot.extend({ capacityKiB: capacities }))
        .min(1)
        .max(4),
    }),
    z.strictObject({
      ...component,
      type: z.literal('hdc'),
      model: z.enum(['XT', 'AT']),
      interface: z.enum(['xt-dma', 'at-pio']),
      table: diskTable,
      slots: z.array(diskSlot).min(1).max(2),
    }),
    z.strictObject({
      ...component,
      type: z.literal('soundblaster'),
      model: z.literal('sb2'),
      port: z.literal(0x220),
      irq: z.literal(7),
      dma: z.literal(1),
    }),
    z.strictObject({
      ...component,
      type: z.literal('atapi'),
      interface: z.literal('secondary-pio'),
      drive: z.strictObject({
        index: z.literal(0),
        model: z.literal('pcx86-cdrom'),
        empty: z.literal('no-medium'),
      }),
    }),
    z.strictObject({
      ...component,
      type: z.enum(['serial', 'parallel']),
      adapter: uint.min(1).max(3),
    }),
    z.strictObject({ ...component, type: z.literal('mouse'), serial: id }),
  ]);
}
const componentSchema = componentSchemaFor(
  { sourcePath: pcx86XmlPath },
  floppySize,
  videoModel,
  fontLayout,
);
export const pcx86FloppyDriveCapacity = z.literal([180, 360, 1200, 1440]);
export const pcx86GeneratedComponentSchema = componentSchemaFor(
  {},
  pcx86FloppyDriveCapacity,
  z.enum([...videoModel.options, 'm24-ogc']),
  z.enum([...fontLayout.options, 'm24-ogc-4k']),
);

const firmwareSchema = z.strictObject({
  id,
  consumer: id,
  role: firmwareRole,
  format: z.enum(['json5', 'json', 'bin', 'rom']),
  sourcePath: pcx86SourcePath,
  originalSha256: pcx86Sha256.optional(),
  decoded: z.strictObject({ bytes: size.max(512 * 1024), sha256: pcx86Sha256 }).optional(),
  required: z.literal(true),
});

export const pcx86CapabilitySchema = z.enum([
  'pcx86.v2',
  'cpu.8086',
  'cpu.8088',
  'cpu.80188',
  'cpu.80286',
  'cpu.80386',
  'bus.20',
  'bus.24',
  'bus.32',
  'chipset.4860',
  'chipset.5150',
  'chipset.5160',
  'chipset.5170',
  'chipset.att6300',
  'chipset.deskpro386',
  'chipset.mpc1600',
  'chipset.z150',
  'ram.conventional',
  'ram.extended',
  'ram.sparse',
  'ram.compaq-high',
  'ram.chipset-switches',
  'rom.mapped',
  'rom.aliases',
  'rom.video-notify',
  'video.font.ibm-cga-mda-8k',
  'video.font.cga-2k',
  'video.multi',
  'chipset.speaker',
  'video.cga',
  'video.mda',
  'video.ega',
  'video.vga',
  'video.vdu',
  'keyboard.us62',
  'keyboard.us83',
  'keyboard.iso102',
  'keyboard.us84',
  'keyboard.us101',
  'fdc.pcx86',
  'hdc.xt-dma',
  'hdc.at-pio',
  'disk-table.XT',
  'disk-table.AT',
  'disk-table.COMPAQ',
  'audio.soundblaster.sb2',
  'optical.atapi.secondary-pio',
  'peripheral.serial',
  'peripheral.parallel',
  'peripheral.mouse',
]);
export const pcx86GeneratedCapabilitySchema = z.enum([
  ...pcx86CapabilitySchema.options,
  'video.m24-ogc',
  'video.font.m24-ogc-4k',
]);

export const pcx86ExcludedDirectiveSchema = z.enum([
  'site-style',
  'site-polyfill',
  'presentation',
  'debugger',
  'demo-mount',
  'demo-state',
  'page-typing',
  'external-library',
  'startup',
  'external-binding',
]);
const definitionBody = z.strictObject({
  schema: z.literal(PCX86_CONSTRUCTION_SCHEMA),
  version: z.literal(1),
  engine: z.strictObject({
    id: z.literal('pcx86'),
    version: z.literal('2.30'),
    revision: z.literal(PCX86_ENGINE_REVISION),
  }),
  source: z.strictObject({
    repository: z.literal('davidfriscia/pcjs'),
    revision: pcx86Revision,
    root: pcx86XmlPath,
    compiler: z.literal('1.0.0'),
    closure: z
      .array(z.strictObject({ path: pcx86XmlPath, sha256: pcx86Sha256 }))
      .min(1)
      .max(64),
  }),
  components: z.array(componentSchema).min(1).max(48),
  firmware: z.array(firmwareSchema).max(16),
  capabilities: z.array(pcx86CapabilitySchema).min(1).max(48),
  defaults: z
    .array(
      z.strictObject({
        component: id,
        field: id,
        kind: z.enum(['engine-default', 'engine-derived']),
      }),
    )
    .max(96),
  overrides: z
    .array(
      z.strictObject({
        from: pcx86XmlPath,
        target: pcx86XmlPath,
        tag: id,
        fields: z.array(id).min(1).max(24),
      }),
    )
    .max(64),
  excluded: z
    .array(z.strictObject({ path: pcx86XmlPath, directive: pcx86ExcludedDirectiveSchema }))
    .max(128),
});
export const pcx86ConstructionSchema = definitionBody.extend({ digest: pcx86Sha256 });
export type Pcx86ConstructionBody = z.infer<typeof definitionBody>;
export type Pcx86ConstructionDefinition = z.infer<typeof pcx86ConstructionSchema>;
export type Pcx86Component = z.infer<typeof componentSchema>;
export type Pcx86GeneratedComponent = z.infer<typeof pcx86GeneratedComponentSchema>;
export type Pcx86FirmwareBinding = z.infer<typeof firmwareSchema>;
export type Pcx86Capability = z.infer<typeof pcx86GeneratedCapabilitySchema>;
export type Pcx86ExcludedDirective = z.infer<typeof pcx86ExcludedDirectiveSchema>;
export const pcx86NormalizedFirmwareUse = firmwareSchema
  .pick({ id: true, consumer: true, role: true, required: true })
  .extend({ encoding: z.literal('raw'), decoded: firmwareSchema.shape.decoded.unwrap() });

export interface Pcx86Graph {
  components: Pcx86GeneratedComponent[];
  firmware: (Pcx86FirmwareBinding | z.infer<typeof pcx86NormalizedFirmwareUse>)[];
  capabilities: Pcx86Capability[];
}

export interface Pcx86ConstructionDiagnostic {
  category: 'structure' | 'semantics' | 'integrity';
  code: string;
  message: string;
  component?: string;
  sourcePath?: string;
}

export function pcx86ConstructionJsonSchema() {
  return z.toJSONSchema(pcx86ConstructionSchema, { target: 'draft-2020-12' });
}

// This subset is shared with the fork. Arrays are never sorted by the serializer.
export function canonicalPcx86Json(value: unknown): string {
  if (value === null) return 'null';
  if (typeof value === 'string' && /^[\x20-\x7e]*$/.test(value)) return JSON.stringify(value);
  if (
    typeof value === 'boolean' ||
    (typeof value === 'number' && Number.isSafeInteger(value) && !Object.is(value, -0))
  )
    return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalPcx86Json).join(',')}]`;
  if (
    typeof value === 'object' &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
  ) {
    const properties = Object.entries(value).filter(([, entry]) => entry !== undefined);
    return `{${properties
      .sort(([a], [b]) => pcx86Compare(a, b))
      .map(([key, entry]) => `${canonicalPcx86Json(key)}:${canonicalPcx86Json(entry)}`)
      .join(',')}}`;
  }
  throw new TypeError('Not a canonical PCx86 JSON value');
}

export function pcx86Compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function canonicalPcx86Construction(definition: Pcx86ConstructionDefinition): string {
  const body: Pcx86ConstructionBody & { digest?: string } = { ...definition };
  delete body.digest;
  return canonicalPcx86Json(body);
}

export function pcx86RequiredCapabilities(
  components: readonly Pcx86Component[],
): z.infer<typeof pcx86CapabilitySchema>[];
export function pcx86RequiredCapabilities(
  components: readonly Pcx86GeneratedComponent[],
): Pcx86Capability[];
export function pcx86RequiredCapabilities(
  components: readonly Pcx86GeneratedComponent[],
): Pcx86Capability[] {
  const caps = new Set<Pcx86Capability>(['pcx86.v2']);
  if (components.filter((part) => part.type === 'video').length > 1) caps.add('video.multi');
  for (const part of components) {
    switch (part.type) {
      case 'cpu':
        caps.add(`cpu.${part.model}`);
        break;
      case 'bus':
        caps.add(`bus.${part.addressBits}`);
        break;
      case 'chipset':
        caps.add(`chipset.${part.model}`);
        if (part.speaker) caps.add('chipset.speaker');
        break;
      case 'ram':
        caps.add(`ram.${part.role}`);
        if (part.allocation === 'chipset-switches') caps.add('ram.chipset-switches');
        break;
      case 'rom':
        caps.add('rom.mapped');
        if (part.aliases.length) caps.add('rom.aliases');
        if (part.notify) caps.add('rom.video-notify');
        break;
      case 'video':
        caps.add(`video.${part.model}`);
        if (part.font.kind === 'asset') caps.add(`video.font.${part.font.layout}`);
        break;
      case 'keyboard':
        caps.add(`keyboard.${part.model}`);
        break;
      case 'fdc':
        caps.add('fdc.pcx86');
        break;
      case 'hdc':
        caps.add(`hdc.${part.interface}`);
        caps.add(`disk-table.${part.table}`);
        break;
      case 'soundblaster':
        caps.add('audio.soundblaster.sb2');
        break;
      case 'atapi':
        caps.add('optical.atapi.secondary-pio');
        break;
      default:
        caps.add(`peripheral.${part.type}`);
    }
  }
  return [...caps].sort(pcx86Compare);
}

// Reviewed hard-disk subset of PCx86 2.30 driveinfo.js; type 0 on AT/COMPAQ is optical.
const diskTypes: Record<
  z.infer<typeof diskTable>,
  Readonly<Record<number, readonly [number, number, number?]>>
> = {
  XT: { 0: [306, 2], 1: [375, 8], 2: [306, 6], 3: [306, 4] },
  AT: { 1: [306, 4], 2: [615, 4], 4: [940, 8], 5: [940, 6], 10: [820, 3] },
  COMPAQ: {
    1: [306, 4],
    2: [615, 4],
    4: [1023, 8],
    5: [940, 6],
    10: [980, 5],
    25: [966, 16],
    35: [966, 8, 34],
  },
};

export function pcx86DiskGeometry(
  table: z.infer<typeof diskTable>,
  type: number,
): z.infer<typeof pcx86GeometrySchema> | undefined {
  const geometry = diskTypes[table][type];
  return geometry && [geometry[0], geometry[1], geometry[2] ?? 17, 512];
}

export function pcx86Dip(switches: string): number {
  return [...switches].reduce(
    (bits, setting, index) => bits | (setting === '0' ? 1 << index : 0),
    0,
  );
}

export function pcx86SwitchMemory(
  chipset: Extract<Pcx86GeneratedComponent, { type: 'chipset' }>,
): number | undefined {
  if (!chipset.sw1 || !['5150', '5160'].includes(chipset.model)) return undefined;
  const expansion = (chipset.sw2 ? pcx86Dip(chipset.sw2) : 0) & 31;
  const increment = chipset.model === '5150' ? 16 : 64;
  if (expansion <= 18)
    return (increment * (1 + ((pcx86Dip(chipset.sw1) >> 2) & 3)) + 32 * expansion) * 1024;
}

export function pcx86FloppySwitches(
  chipset: Extract<Pcx86GeneratedComponent, { type: 'chipset' }>,
) {
  return chipset.model === 'att6300' ? chipset.sw2 : chipset.sw1;
}

export function pcx86DipMonitor(switches: string) {
  return (['none', 'tv', 'color', 'mono'] as const)[(pcx86Dip(switches) >> 4) & 3]!;
}

export function pcx86FloppyLimits(capacityKiB: 360 | 1200 | 1440) {
  return {
    cylinders: capacityKiB === 360 ? 40 : 80,
    heads: 2,
    nominalSectors: { 360: 9, 1200: 15, 1440: 18 }[capacityKiB],
  };
}

export const pcx86FontRoutes = {
  'ibm-cga-mda-8k': { bytes: 8192, offsets: [0x1800, 0] },
  'cga-2k': { bytes: 2048, offsets: [0] },
  'm24-ogc-4k': { bytes: 4096, offsets: [0] },
  ega: { offsets: [0x3160, 0x2230], lengths: [0x800, 0xe00] },
  vga: { offsets: [0x378d, 0x3f8d, 0x4eba], lengths: [0x800, 0xe00, 0x1000] },
} as const;
