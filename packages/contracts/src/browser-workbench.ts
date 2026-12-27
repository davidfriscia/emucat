import { z } from 'zod';
import { sha256HexSchema } from './version.js';
import { browserVmIdentitySchema, type BrowserVmIdentity } from './catalog.js';
import { API_PREFIX } from './api.js';
import {
  generatedNvramVideoSchema,
  generatedRawNvramSchema,
  PCX86_NVRAM_CODEC,
} from './browser-nvram.js';
import { firmwareAssetId } from './firmware-library.js';
import { generatedConstruction, hardwareRecipeReference } from './hardware-configuration.js';
import {
  browserCreatorDiskSchema,
  hardwareSelectionSchema,
  pcx86FirmwareRoleSchema,
  pcx86MachineSchema,
} from './browser-vm-creator.js';
import {
  canonicalPcx86Json,
  PCX86_ENGINE_REVISION,
  pcx86ConstructionSchema,
  pcx86DiskGeometry,
  pcx86FontRoutes,
  pcx86GeometrySchema,
  pcx86Revision,
  pcx86SourcePath,
  type Pcx86GeneratedComponent,
} from './pcx86-construction.js';

export const PCJS_REFERENCE_PROFILE = 'ibm-at-5170-rev3-cga';
export const PCJS_REFERENCE_NAME = 'IBM AT - Reference Machine';
export const PCJS_REFERENCE_HDD = { cylinders: 615, heads: 4, sectors: 17, sectorBytes: 512 };
export const PCJS_REFERENCE_BYTES = { bios: 65_536, cga: 8192, install: 368_640, disk: 21_411_840 };
export const BROWSER_SCREENSHOT_MAX_BYTES = 2 * 1024 * 1024;
export const browserRuntimeUrlSchema = z.url().refine((value) => {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return (
    (url.protocol === 'https:' ||
      (url.protocol === 'http:' &&
        (url.hostname === 'localhost' ||
          url.hostname.endsWith('.localhost') ||
          url.hostname === '127.0.0.1' ||
          url.hostname === '[::1]'))) &&
    !url.username &&
    !url.password &&
    !url.search &&
    !url.hash &&
    /^\/[a-f0-9]{64}\/runtime\.html$/.test(url.pathname)
  );
});

export const browserAssetSchema = z.enum(['bios', 'cga', 'install', 'disk']);
export type BrowserAsset = z.infer<typeof browserAssetSchema>;
const asset = (role: BrowserAsset) =>
  z.strictObject({ size: z.literal(PCJS_REFERENCE_BYTES[role]), sha256: sha256HexSchema });

const browserStorageIdentity = z.strictObject({ deploymentId: z.uuid(), vmId: z.uuid() });

export const browserLaunchSchema = z.strictObject({
  storageIdentity: browserStorageIdentity.optional(),
  workbenchLease: z.literal(true).optional(),
  serverPersistence: z.literal(true).optional(),
  profile: z.literal(PCJS_REFERENCE_PROFILE),
  runtime: z.strictObject({
    url: browserRuntimeUrlSchema,
    protocol: z.literal(1),
    adapter: z.literal(1),
  }),
  assets: z.strictObject({
    bios: asset('bios'),
    cga: asset('cga'),
    install: asset('install'),
    disk: asset('disk'),
  }),
});
export type BrowserLaunch = z.infer<typeof browserLaunchSchema>;

export const dynamicBrowserAssetSchema = z.union([pcx86FirmwareRoleSchema, z.literal('disk')]);
export type DynamicBrowserAsset = z.infer<typeof dynamicBrowserAssetSchema>;
const runtimeAsset = z.strictObject({
  size: z
    .number()
    .int()
    .positive()
    .max(50 * 1024 * 1024),
  sha256: sha256HexSchema,
});
export const dynamicBrowserLaunchSchema = z.strictObject({
  storageIdentity: browserStorageIdentity.optional(),
  workbenchLease: z.literal(true).optional(),
  serverPersistence: z.literal(true).optional(),
  machine: pcx86MachineSchema,
  engineVersion: z.literal('2.30'),
  runtime: z.strictObject({
    url: browserRuntimeUrlSchema,
    protocol: z.literal(2),
    adapter: z.literal(2),
  }),
  assets: z.strictObject({
    bios: runtimeAsset,
    font: runtimeAsset,
    basic: runtimeAsset.optional(),
    hdc: runtimeAsset.optional(),
    disk: runtimeAsset.optional(),
  }),
  referenceInstall: asset('install').optional(),
  title: z.string(),
  qualification: z.enum(['experimental', 'validated']),
  cpu: z.number().int().positive(),
  cpuHz: z.number().int().positive(),
  conventionalBytes: z.number().int().nonnegative(),
  extendedBytes: z.number().int().nonnegative(),
  video: z.literal('CGA'),
  floppyBays: z.tuple([
    z.array(z.literal([360, 1200])).max(2),
    z.array(z.literal([360, 1200])).max(2),
  ]),
  disk: browserCreatorDiskSchema.nullable(),
});
export type DynamicBrowserLaunch = z.infer<typeof dynamicBrowserLaunchSchema>;
export type LegacyBrowserWorkbenchLaunch = BrowserLaunch | DynamicBrowserLaunch;

const positiveBytes = (max: number) => z.number().int().min(1).max(max);
const abi3ComponentId = z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,47}$/);
const abi3MediaId = z.string().regex(/^[a-z0-9-]{1,48}$/);
const abi3Geometry = pcx86GeometrySchema.refine(
  ([cylinders, , sectors]) => cylinders <= 1023 && sectors <= 34,
);
const runtimeBudgets = z.strictObject({
  ramBytes: positiveBytes(33_554_432),
  firmwareBytes: positiveBytes(6_307_840),
  floppyBytes: positiveBytes(2_949_120),
  hardDiskBytes: positiveBytes(134_529_024),
  selectedMediaBytes: positiveBytes(137_478_144),
  transferBytes: positiveBytes(143_785_984),
  captureBytes: positiveBytes(137_478_144),
  screenshotBytes: positiveBytes(8_388_608),
});
const abi3AssetFingerprint = {
  sha256: sha256HexSchema,
};
export const constructionFirmwareUseSchema = z.strictObject({
  use: abi3ComponentId,
  assetId: z.string().regex(/^firmware-[0-9a-f]{32}$/),
  consumer: abi3ComponentId,
  role: z.enum(['bios', 'basic', 'disk-option', 'expansion', 'video-option', 'video-font']),
  sourcePath: pcx86SourcePath,
  sourceRevision: pcx86Revision,
  format: z.enum(['json5', 'json', 'bin', 'rom']),
  originalSha256: sha256HexSchema,
  originalBytes: positiveBytes(524_288),
  decoded: z.strictObject({ ...abi3AssetFingerprint, bytes: positiveBytes(524_288) }),
});
export const generatedFirmwareUseSchema = constructionFirmwareUseSchema
  .omit({ sourcePath: true, sourceRevision: true, format: true })
  .extend({ assetId: firmwareAssetId, encoding: z.literal('raw') });
const constructionFloppySelectionSchema = z.strictObject({
  id: abi3MediaId,
  chs: abi3Geometry,
  readOnly: z.literal(true),
  ...abi3AssetFingerprint,
});
const constructionMediaSchema = z.strictObject({
  floppy: z.strictObject({
    controller: abi3ComponentId,
    slots: z
      .array(
        z.strictObject({
          id: z.enum(['A', 'B', 'C', 'D']),
          capacityKiB: z.literal([180, 360, 1200, 1440]),
          supportedGeometries: z.array(abi3Geometry).min(1).max(8),
          selected: constructionFloppySelectionSchema.nullable(),
        }),
      )
      .min(1)
      .max(4),
  }),
  hardDisk: z
    .strictObject({
      controller: abi3ComponentId,
      model: z.enum(['XT', 'AT']),
      table: z.enum(['XT', 'AT', 'COMPAQ']),
      interface: z.enum(['xt-dma', 'at-pio']),
      slots: z
        .array(
          z.strictObject({
            index: z.union([z.literal(0), z.literal(1)]),
            selectable: z.boolean(),
            constraint: z
              .strictObject({ type: z.number().int().min(0).max(35), chs: abi3Geometry })
              .nullable(),
            selected: z
              .strictObject({
                id: abi3MediaId,
                driveType: z.number().int().min(0).max(35),
                chs: abi3Geometry,
                readOnly: z.literal(false),
                ...abi3AssetFingerprint,
              })
              .nullable(),
          }),
        )
        .length(2),
    })
    .nullable(),
});
const chsBytes = (chs: readonly number[]) => chs.reduce((size, part) => size * part, 1);
const same = (a: unknown, b: unknown) => canonicalPcx86Json(a) === canonicalPcx86Json(b);

const constructionBrowserLaunchBody = z.strictObject({
  kind: z.literal('pcx86-construction'),
  storageIdentity: browserStorageIdentity.optional(),
  workbenchLease: z.literal(true).optional(),
  serverPersistence: z.literal(true).optional(),
  vm: browserVmIdentitySchema,
  binding: hardwareSelectionSchema.extend({ definitionDigest: sha256HexSchema }),
  title: z.string().min(1).max(255),
  qualification: z.enum(['experimental', 'validated']),
  engineVersion: z.literal('2.30'),
  runtime: z.strictObject({
    url: browserRuntimeUrlSchema,
    origin: z.string().url(),
    protocol: z.literal(3),
    adapter: z.literal(3),
    release: z.string().regex(/^pcx86-emucat-abi3-[a-z0-9][a-z0-9.-]{0,48}$/),
    sourceRepository: z.literal('davidfriscia/pcjs'),
    sourceRevision: pcx86Revision,
    engineBaseline: z.literal(PCX86_ENGINE_REVISION),
    archiveBytes: positiveBytes(16 * 1024 * 1024),
    archiveSha256: sha256HexSchema,
    manifestSha256: sha256HexSchema,
    nvramCodec: z.literal(PCX86_NVRAM_CODEC).optional(),
    generatedNvram: z.literal(true).optional(),
    generatedNvramVideo: generatedNvramVideoSchema.optional(),
    generatedRawNvram: generatedRawNvramSchema.optional(),
    profile: z.strictObject({
      id: z.literal('pcx86-2.30-construction-abi3'),
      version: z.literal(1),
      sha256: sha256HexSchema,
    }),
  }),
  definition: pcx86ConstructionSchema,
  firmware: z.array(constructionFirmwareUseSchema).min(1).max(14),
  media: constructionMediaSchema,
  budgets: runtimeBudgets,
});
export const constructionVersionsSchema = z.union([
  z.tuple([z.literal(1)]),
  z.tuple([z.literal(1), z.literal(2)]),
]);
const generatedBrowserLaunchBody = constructionBrowserLaunchBody.extend({
  binding: z.strictObject({ recipe: hardwareRecipeReference, definitionDigest: sha256HexSchema }),
  hardwareRevision: z.number().int().positive().optional(),
  diskAnchor: z
    .strictObject({
      recipe: hardwareRecipeReference,
      definitionDigest: sha256HexSchema,
    })
    .optional(),
  runtime: constructionBrowserLaunchBody.shape.runtime.extend({
    constructionVersions: z.tuple([z.literal(1), z.literal(2)]),
  }),
  definition: generatedConstruction,
  firmware: generatedFirmwareUseSchema.array().min(1).max(14),
  qualification: z.literal('experimental'),
});

function refineConstruction(
  {
    binding,
    budgets,
    definition,
    firmware,
    media,
    runtime,
  }: z.infer<typeof constructionBrowserLaunchBody> | z.infer<typeof generatedBrowserLaunchBody>,
  context: z.RefinementCtx,
) {
  const refuse = (path: string, message: string) =>
    context.addIssue({ code: 'custom', path: [path], message });
  if (runtime.generatedNvramVideo && (!runtime.nvramCodec || !runtime.generatedNvram))
    refuse('runtime', 'Generated NVRAM video support requires the generated CMOS codec');
  if (
    !URL.canParse(runtime.url) ||
    runtime.origin !== new URL(runtime.url).origin ||
    runtime.url !== `${runtime.origin}/${runtime.archiveSha256}/runtime.html`
  )
    refuse('runtime', 'Runtime URL does not match its pinned origin and archive digest.');
  if (binding.definitionDigest !== definition.digest)
    refuse('binding', 'The construction binding must name the exact definition.');
  if (
    definition.version === 2 &&
    (!('recipe' in binding) || !same(binding.recipe, definition.generation.recipe))
  )
    refuse('binding', 'The generated binding must name the exact board recipe.');

  const parts: readonly Pcx86GeneratedComponent[] = definition.components;
  if (
    firmware.length !== definition.firmware.length ||
    new Set(firmware.map(({ use }) => use)).size !== firmware.length
  )
    refuse('firmware', 'Every required firmware use must be authorized exactly once.');
  for (const descriptor of firmware) {
    const use = definition.firmware.find(({ id }) => id === descriptor.use);
    const consumer = parts.find(({ id }) => id === descriptor.consumer);
    const bytes =
      consumer?.type === 'rom'
        ? consumer.length
        : consumer?.type === 'video' && consumer.font.kind === 'asset'
          ? pcx86FontRoutes[consumer.font.layout].bytes
          : undefined;
    const sourceMatches =
      definition.version === 1
        ? 'sourcePath' in descriptor &&
          use &&
          'sourcePath' in use &&
          descriptor.sourceRevision === definition.source.revision &&
          descriptor.format === use.format &&
          descriptor.sourcePath === use.sourcePath &&
          descriptor.sourcePath.startsWith('machines/pcx86/') &&
          (use.originalSha256 === undefined || descriptor.originalSha256 === use.originalSha256)
        : 'encoding' in descriptor &&
          use &&
          'encoding' in use &&
          descriptor.encoding === use.encoding;
    if (
      !use ||
      !sourceMatches ||
      descriptor.consumer !== use.consumer ||
      descriptor.role !== use.role ||
      descriptor.decoded.bytes !== bytes ||
      (use.decoded !== undefined && !same(descriptor.decoded, use.decoded))
    )
      refuse('firmware', 'A firmware authorization does not match its exact consumer and source.');
  }
  const ramBytes = parts.reduce(
    (total, part) => total + (part.type === 'ram' ? part.length : 0),
    0,
  );
  const firmwareBytes = firmware.reduce((total, part) => total + part.decoded.bytes, 0);
  if (ramBytes > budgets.ramBytes || firmwareBytes > budgets.firmwareBytes)
    refuse('budgets', 'Construction memory or firmware exceeds the runtime budget.');

  const floppy = parts.find((part) => part.type === 'fdc');
  if (
    !floppy ||
    floppy.id !== media.floppy.controller ||
    !same(
      media.floppy.slots.map(({ id, capacityKiB }) => ({ id, capacityKiB, empty: 'no-medium' })),
      floppy.slots,
    )
  )
    refuse('media', 'Floppy authorizations do not match the physical slots.');
  const selectedFloppies = new Set<string>();
  let floppyBytes = 0;
  for (const slot of media.floppy.slots) {
    if (!slot.selected) continue;
    const { id, chs } = slot.selected;
    if (
      selectedFloppies.has(id) ||
      !slot.supportedGeometries.some((geometry) => same(geometry, chs))
    )
      refuse('media', 'A floppy selection is duplicated or has an unsupported exact geometry.');
    selectedFloppies.add(id);
    floppyBytes += chsBytes(chs);
  }
  const hardDisk = parts.find((part) => part.type === 'hdc');
  let hardDiskBytes = 0;
  if (hardDisk && media.hardDisk) {
    const authorized = media.hardDisk;
    if (
      authorized.controller !== hardDisk.id ||
      authorized.table !== hardDisk.table ||
      authorized.model !== hardDisk.model ||
      authorized.interface !== hardDisk.interface ||
      !same(
        authorized.slots.map(({ index, constraint }) => ({ index, constraint })),
        hardDisk.slots.map(({ index, constraint }) => ({ index, constraint })),
      )
    )
      refuse('media', 'Hard disk authorizations do not match the physical controller and slots.');
    for (const slot of authorized.slots) {
      if (slot.index !== 0 && (slot.selectable || slot.selected !== null))
        refuse('media', 'The secondary hard disk position cannot be selected.');
      if (slot.selected) {
        const expected = pcx86DiskGeometry(authorized.table, slot.selected.driveType);
        if (
          !slot.selectable ||
          !slot.constraint ||
          !expected ||
          !same(slot.selected.chs, expected) ||
          slot.selected.driveType !== slot.constraint.type ||
          !same(slot.selected.chs, slot.constraint.chs)
        )
          refuse('media', 'A hard disk selection does not match its table, type or exact CHS.');
        hardDiskBytes += chsBytes(slot.selected.chs);
      }
    }
  } else if (hardDisk || media.hardDisk)
    refuse('media', 'Hard disk controller presence does not match the definition.');
  const selectedBytes = floppyBytes + hardDiskBytes;
  if (
    floppyBytes > budgets.floppyBytes ||
    hardDiskBytes > budgets.hardDiskBytes ||
    selectedBytes > budgets.selectedMediaBytes ||
    selectedBytes + firmwareBytes > budgets.transferBytes
  )
    refuse('budgets', 'Selected media exceed the runtime transfer budget.');
}
export const constructionBrowserLaunchSchema =
  constructionBrowserLaunchBody.superRefine(refineConstruction);
export const generatedBrowserLaunchSchema =
  generatedBrowserLaunchBody.superRefine(refineConstruction);
export type ConstructionBrowserLaunch = z.infer<typeof constructionBrowserLaunchSchema>;
export type GeneratedBrowserLaunch = z.infer<typeof generatedBrowserLaunchSchema>;
export type AnyConstructionBrowserLaunch = ConstructionBrowserLaunch | GeneratedBrowserLaunch;
export const browserWorkbenchLaunchSchema = z.union([
  browserLaunchSchema,
  dynamicBrowserLaunchSchema,
  constructionBrowserLaunchSchema,
  generatedBrowserLaunchSchema,
]);
export type BrowserWorkbenchLaunch = z.infer<typeof browserWorkbenchLaunchSchema>;

export function browserWorkbenchRoute(vm: BrowserVmIdentity): string {
  return `/vms/${vm.emulatorType}/${encodeURIComponent(vm.vmName)}/workbench`;
}

export function browserGalleryPath(id: string, variant: 'full' | 'thumbnail'): string {
  return `${API_PREFIX}/browser/media/${encodeURIComponent(id)}/${variant}`;
}
