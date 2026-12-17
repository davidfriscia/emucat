import {
  canonicalPcx86Json,
  hardwareCatalogResponse,
  hardwareSystemPresets,
  type HardwareIntent,
  type Pcx86GeneratedComponent,
} from '@emucat/contracts';
import type { ConstructionRuntime } from '../browser-workbench/construction-runtime.js';
import { sha256 } from '../firmware/originals.js';
import data from './presets.v1.json' with { type: 'json' };
import { seedsSchema, type HardwareSeed } from './seeds.js';

const catalog = seedsSchema.parse(data);
export const seeds = catalog.seeds;
export const hardwareRecipeRevision = catalog.revision;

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
  // their video cards independently: select a complete preset with the correct switch bank.
  const board = part(seed.components, 'chipset');
  return board?.sw1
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

export function availableRoutes(seed: HardwareSeed) {
  const routes = compatibleDisplaySeeds(seed).flatMap((item) =>
    item.firmware.map((asset) => {
      const owner = item.components.find((component) => component.id === asset.use.consumer);
      if (!owner) throw new Error('Seed firmware consumer missing');
      return { ...firmwareRoute(item, asset, owner), asset };
    }),
  );
  // Multiple BIOS revisions with the same reviewed mapping are choices in the same slot.
  return [
    ...new Map(routes.map((item) => [`${item.route}:${item.asset.originalSha256}`, item])).values(),
  ];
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
      return {
        recipe: ref(seed),
        family: seed.family,
        label: seed.name,
        board: board.model,
        defaultIntent: { recipe: ref(seed) },
        options: {
          cpu:
            checked && profile
              ? checked.cpu.flatMap((model) => profile.clockHz[model]!.map((hz) => ({ model, hz })))
              : [{ model: cpu.model, hz: cpu.hz }],
          display: unique(compatibleDisplaySeeds(seed).map((item) => displayOf(item.components))),
          keyboard: profile?.keyboard[bus.addressBits] ?? [
            part(seed.components, 'keyboard')!.model,
          ],
          floppy:
            board.sw1 || !profile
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
          extendedMemory: bus.addressBits !== 20,
          conventionalMemory: !board.sw1,
          soundBlaster: runtime?.profile.capabilities.includes('audio.soundblaster.sb2') ?? false,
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
