import {
  canonicalGeneratedConstruction,
  canonicalPcx86Json,
  hardwareCatalogResponse,
  hardwareSystemPresets,
  PCX86_CONSTRUCTION_SCHEMA,
  PCX86_ENGINE_REVISION,
  pcx86M24OgcFirmware,
  pcx86RequiredCapabilities,
  type HardwareIntent,
  type Pcx86GeneratedComponent,
} from '@emucat/contracts';
import type { ConstructionRuntime } from '../browser-workbench/construction-runtime.js';
import { sha256 } from '../firmware/originals.js';
import expansionData from './presets.b5g5b.json' with { type: 'json' };
import data from './presets.v1.json' with { type: 'json' };
import { expansionSchema, seedSchema, seedsSchema, type HardwareSeed } from './seeds.js';

const catalog = seedsSchema.parse(data);
const expansion = expansionSchema.parse(expansionData);
const historical5150 = catalog.seeds.filter(({ family }) => family === 'ibm-pc');
const singleSided = historical5150.map((source) => {
  const seed = structuredClone(source);
  for (const slot of part(seed.components, 'fdc')!.slots) slot.capacityKiB = 180;
  return seedSchema.parse({
    ...seed,
    id: `${seed.id}-1981`,
    name: `IBM PC 5150 · 1981 · ${displayOf(seed.components).toUpperCase()} · Single-sided`,
  });
});
const later5150 = structuredClone(historical5150.find(({ id }) => id === 'ibm-pc-mda')!);
part(later5150.components, 'bus')!.id = 'pc-mda-256k';
Object.assign(part(later5150.components, 'ram')!, { length: 256 * 1024, biosTest: false });
part(later5150.components, 'chipset')!.sw2 = '10011000';
const rev3 = later5150.firmware.find(({ use }) => use.role === 'bios')!;
rev3.sourcePath = 'machines/pcx86/ibm/5150/rom/bios/1982-10-27/PCBIOS-REV3.json5';
rev3.originalSha256 = 'aad00585e732b93939c73f5950d618daa4e203386e39ed7a13e152ce32d3f055';
rev3.use.decoded.sha256 = '9f97e95febfcb1374d04dba55fcbd53a51bf6f6fdbdda184ae5e76fa24663643';
rev3.assetId = `fw-${sha256(`raw:${rev3.use.decoded.sha256}`)}`;
const baseSeeds = [
  ...catalog.seeds.map((seed) =>
    seed.family === 'ibm-pc' ? { ...seed, name: `${seed.name} · Legacy recipe` } : seed,
  ),
  ...singleSided,
  seedSchema.parse({
    ...later5150,
    id: 'ibm-pc-mda-rev3',
    name: 'IBM PC 5150 · Rev 3 · MDA · Double-sided',
    evidence: {
      ...later5150.evidence,
      root: 'machines/pcx86/ibm/5150/mda/256kb/rev3/machine.xml',
      definitionDigest: '4c3c70f33f11fb9c8c2a81d58fc0f5a94af42852c2843e4ab32d685e18595138',
    },
  }),
  ...expansion.seeds,
  ...expansion.aliases.map(({ baseRecipe, biosSourcePath, ...alias }) => {
    const base = catalog.seeds.find(({ id }) => id === baseRecipe);
    if (!base) throw new Error('Hardware alias has no base recipe');
    return seedSchema.parse({
      ...alias,
      components: base.components,
      firmware: base.firmware.map((asset) =>
        asset.use.role === 'bios' ? { ...asset, sourcePath: biosSourcePath } : asset,
      ),
    });
  }),
];
export const hardwareRecipeRevision = catalog.revision;

const nativeOgcSeeds = baseSeeds
  .filter(({ id }) => id === 'att-6300' || id === 'olivetti-m24')
  .map((base) => {
    const seed = structuredClone(base);
    seed.id = `${base.id}-ogc`;
    seed.name = `${base.id === 'att-6300' ? 'AT&T PC 6300' : 'Olivetti M24'} · Native Olivetti Graphics Controller`;
    seed.sourceHardware = true;
    const display = part(seed.components, 'video')!;
    const sha = pcx86M24OgcFirmware.characterRom;
    Object.assign(display, {
      id: 'videoOGC',
      model: 'm24-ogc',
      memoryBytes: 32 * 1024,
      screenWidth: 640,
      screenHeight: 400,
      font: { kind: 'asset', firmware: 'fw-videoOGC', layout: 'm24-ogc-4k' },
    });
    seed.firmware = [
      ...seed.firmware.filter(({ use }) => use.role !== 'video-font'),
      {
        assetId: `fw-${sha256(`raw:${sha}`)}`,
        originalSha256: sha,
        format: 'bin',
        use: {
          id: 'fw-videoOGC',
          consumer: display.id,
          role: 'video-font',
          required: true,
          encoding: 'raw',
          decoded: { bytes: 4096, sha256: sha },
        },
        sourcePath: 'Olivetti GO380 258 PQBQ.bin',
        label: 'Olivetti GO380 258 PQBQ (8×16 character ROM)',
      },
    ];
    seed.evidence = {
      revision: 'B5g.5b.2a-B',
      root: 'docs/browser-emulation/b5g/b5g5b2a-m24-implementation.md',
      definitionDigest: sha256(
        canonicalGeneratedConstruction({
          schema: PCX86_CONSTRUCTION_SCHEMA,
          version: 2,
          engine: { id: 'pcx86', version: '2.30', revision: PCX86_ENGINE_REVISION },
          generation: {
            kind: 'board-recipe',
            recipe: { id: seed.id, revision: hardwareRecipeRevision },
          },
          components: seed.components,
          firmware: seed.firmware.map(({ use }) => use),
          capabilities: pcx86RequiredCapabilities(seed.components),
          digest: '0'.repeat(64),
        }),
      ),
    };
    return seedSchema.parse(seed);
  });
export const seeds = [...baseSeeds, ...nativeOgcSeeds];

export function resolveSeed({ id, revision }: HardwareIntent['recipe']) {
  return revision === hardwareRecipeRevision ? seeds.find((seed) => seed.id === id) : undefined;
}

export function part<T extends Pcx86GeneratedComponent['type']>(
  graph: readonly Pcx86GeneratedComponent[],
  type: T,
) {
  return graph.find(
    (value): value is Extract<Pcx86GeneratedComponent, { type: T }> => value.type === type,
  );
}

export function displayOf(
  graph: readonly Pcx86GeneratedComponent[],
): NonNullable<HardwareIntent['display']> {
  const displays = graph.filter((item) => item.type === 'video');
  if (displays.length === 2) return 'cga-mda';
  if (!displays[0]) throw new Error('Recipe has no display');
  return displays[0].model;
}

export const isDisplayComponent = (component: Pcx86GeneratedComponent) =>
  component.type === 'video' || (component.type === 'rom' && component.role === 'video-option');

export function compatibleDisplaySeeds(seed: HardwareSeed) {
  // Early boards encode display type, memory and floppy settings in DIP switches. Do not mix
  // their video cards independently except for the exact CGA/OGC alternatives sharing the att6300 switch bank.
  const board = part(seed.components, 'chipset');
  return board?.sw1 && board.model !== 'att6300'
    ? [seed]
    : [seed, ...seeds.filter((item) => item !== seed && item.family === seed.family)];
}

export function firmwareRoute(
  seed: HardwareSeed,
  asset: HardwareSeed['firmware'][number],
  consumer: Pcx86GeneratedComponent,
) {
  const board = part(seed.components, 'chipset');
  const bus = part(seed.components, 'bus');
  if (!board || !bus) throw new Error('Recipe lacks a board or bus');
  if (consumer.type !== 'rom' && consumer.type !== 'video')
    throw new Error('Invalid firmware consumer');
  const mapping =
    consumer.type === 'rom'
      ? {
          address: consumer.address,
          aliases: consumer.aliases,
          length: consumer.length,
          ...(consumer.notify && {
            notify: consumer.notify.offsets,
            adapter: seed.components.find(
              (part) => part.id === consumer.notify?.video && part.type === 'video',
            ),
          }),
        }
      : {
          model: consumer.model,
          font: consumer.font.kind === 'asset' ? consumer.font.layout : consumer.font.kind,
        };
  // Bind the owner decision to the device topology, not a display label or an upload filename.
  return {
    route: sha256(
      canonicalPcx86Json({
        board: board.model,
        bus: bus.addressBits,
        role: asset.use.role,
        mapping,
      }),
    ),
    bytes: asset.use.decoded.bytes,
    role: asset.use.role,
    component: consumer,
  };
}

export function availableRoutes(seed: HardwareSeed, includeAlternatives = true) {
  const routes = compatibleDisplaySeeds(seed).flatMap((item) =>
    item.firmware.map((asset) => {
      const owner = item.components.find((component) => component.id === asset.use.consumer);
      if (!owner) throw new Error('Seed firmware consumer missing');
      return { ...firmwareRoute(item, asset, owner), asset };
    }),
  );
  if (includeAlternatives)
    for (const asset of expansion.firmwareAlternatives[seed.id] ?? []) {
      const owner = seed.components.find((component) => component.id === asset.use.consumer);
      if (!owner) throw new Error('Alternative firmware consumer missing');
      routes.push({ ...firmwareRoute(seed, asset, owner), asset });
    }
  // Multiple BIOS revisions with the same reviewed mapping are choices in the same slot.
  return [
    ...new Map(routes.map((item) => [`${item.route}:${item.asset.originalSha256}`, item])).values(),
  ];
}

export function eligibleFirmwareAlternatives(
  seed: HardwareSeed,
  graph: readonly Pcx86GeneratedComponent[],
) {
  const topology = (graph: readonly Pcx86GeneratedComponent[]) =>
    canonicalPcx86Json(
      graph.filter(({ type }) =>
        ['bus', 'cpu', 'chipset', 'ram', 'fdc', 'hdc', 'keyboard', 'video', 'rom'].includes(type),
      ),
    );
  const choices = expansion.firmwareAlternatives[seed.id];
  return choices && topology(seed.components) === topology(graph) ? choices : [];
}

export function sourceHardwareChoices(seed: HardwareSeed) {
  const { model, hz } = part(seed.components, 'cpu')!;
  return {
    cpu: { model, hz },
    keyboard: part(seed.components, 'keyboard')!.model,
    floppy: part(seed.components, 'fdc')!.slots.map(({ capacityKiB }) => capacityKiB),
  };
}

const unique = <T>(list: readonly T[]) => [...new Set(list)];
const ref = (seed: HardwareSeed) => ({ id: seed.id, revision: hardwareRecipeRevision });
export const systemPresets = hardwareSystemPresets.parse(
  seeds.map(({ id, kind, name, evidence }) => ({
    id,
    kind,
    name,
    evidence,
    intent: { recipe: { id, revision: hardwareRecipeRevision } },
  })),
);

export function hardwareCatalog(runtime: ConstructionRuntime | undefined) {
  const profile = runtime?.profile.parameters;
  return hardwareCatalogResponse.parse({
    recipes: seeds.map((seed) => {
      const board = part(seed.components, 'chipset')!;
      const bus = part(seed.components, 'bus')!;
      const cpu = part(seed.components, 'cpu')!;
      const hdc = part(seed.components, 'hdc');
      const bootDrive = hdc?.slots[0]?.constraint;
      const floppy = part(seed.components, 'fdc')!;
      const checked = profile?.chipsets[board.model];
      const source = seed.sourceHardware ? sourceHardwareChoices(seed) : null;
      const nativeOgc = displayOf(seed.components) === 'm24-ogc';
      return {
        recipe: ref(seed),
        family: seed.family,
        label: seed.name,
        board: board.model,
        defaultIntent: { recipe: ref(seed) },
        options: {
          cpu:
            !source && checked && profile
              ? checked.cpu.flatMap((model) => profile.clockHz[model]!.map((hz) => ({ model, hz })))
              : [{ model: cpu.model, hz: cpu.hz }],
          display: unique(compatibleDisplaySeeds(seed).map((item) => displayOf(item.components))),
          keyboard: (!source && profile?.keyboard[bus.addressBits]) || [
            part(seed.components, 'keyboard')!.model,
          ],
          floppy:
            !source && board.model === '5150' && profile?.floppy.driveMediaKiB?.[180]
              ? [180, 360]
              : source || board.sw1 || !profile
                ? unique(floppy.slots.map(({ capacityKiB }) => capacityKiB))
                : [360, 1200, 1440],
          hardDisk:
            hdc && profile
              ? profile.hardDisk.types[hdc.table].map((driveType) => ({
                  driveType,
                  chs: profile.hardDisk.shapes[hdc.table][driveType],
                }))
              : bootDrive
                ? [{ driveType: bootDrive.type, chs: bootDrive.chs }]
                : [],
          extendedMemory: !source && bus.addressBits !== 20,
          conventionalMemory: !source && !board.sw1,
          soundBlaster:
            !nativeOgc &&
            (runtime?.profile.capabilities.includes('audio.soundblaster.sb2') ?? false),
          cdRom:
            bus.addressBits > 20 &&
            Boolean(runtime?.profile.capabilities.includes('optical.atapi.secondary-pio')),
        },
        firmwareRoutes: [
          ...new Map(
            availableRoutes(seed).map(({ route, bytes, role, component }) => [
              route,
              { route, bytes, role, component },
            ]),
          ).values(),
        ],
      };
    }),
  });
}
