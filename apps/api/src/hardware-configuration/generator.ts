import {
  browserNvramCapability,
  canonicalGeneratedConstruction,
  canonicalPcx86Json,
  firmwareMetadata,
  generatedConstruction,
  hardwarePreview,
  PCX86_CONSTRUCTION_SCHEMA,
  PCX86_ENGINE_REVISION,
  pcx86DiskGeometry,
  pcx86RequiredCapabilities,
  validatePcx86Graph,
  type FirmwareSelection,
  type HardwareIntent,
  type hardwareFirmwareApproval,
  type hardwarePreviewIssue,
} from '@emucat/contracts';
import type { Pool, RowDataPacket } from 'mysql2/promise';
import type { z } from 'zod';
import { evaluatePcx86Graph } from '../browser-construction/capability-profile.js';
import type { ConstructionRuntime } from '../browser-workbench/construction-runtime.js';
import { ApiError } from '../errors.js';
import { verifyFirmwareRepresentation } from '../firmware/library.js';
import { sha256 } from '../firmware/originals.js';
import {
  availableRoutes,
  compatibleDisplaySeeds,
  displayOf,
  eligibleFirmwareAlternatives,
  firmwareRoute,
  isDisplayComponent,
  part,
  resolveSeed,
  sourceHardwareChoices,
} from './catalog.js';
import type { HardwareSeed } from './seeds.js';

type Issue = z.infer<typeof hardwarePreviewIssue>;
type Approval = z.infer<typeof hardwareFirmwareApproval>;
type BoundUse = HardwareSeed['firmware'][number];

export async function approveHardwareFirmware(
  pool: Pool,
  root: string,
  owner: string,
  input: Approval,
) {
  const seed = resolveSeed(input.recipe);
  const route = seed && availableRoutes(seed).find((route) => route.route === input.route);
  if (!route)
    throw new ApiError(
      422,
      'hardware_firmware_route_unknown',
      'Select a firmware route from this board recipe',
    );
  const { normalized } = await verifyFirmwareRepresentation(
    pool,
    root,
    input.assetId,
    input.originalSha256,
    input.format,
  );
  if (route.bytes !== normalized.bytes)
    throw new ApiError(
      422,
      'firmware_length_mismatch',
      'Decoded size does not match the reviewed firmware mapping',
    );
  if (
    route.component.type === 'video' &&
    route.component.model === 'm24-ogc' &&
    route.asset.use.decoded.sha256 !== normalized.sha256
  )
    throw new ApiError(
      422,
      'firmware_mapping_unverified',
      'The native Olivetti Graphics Controller requires the exact GO380 character ROM',
    );
  await pool.execute(
    `INSERT INTO hardware_firmware_associations (emulator, route_digest, asset_id, original_sha256, format, approved_by)
     VALUES ('pcx86', ?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE emulator = emulator`,
    [input.route, input.assetId, input.originalSha256, input.format, owner],
  );
  return input;
}

export async function listApprovedHardwareFirmware(
  pool: Pool,
  recipe: HardwareIntent['recipe'],
  route: string,
) {
  const seed = resolveSeed(recipe);
  if (!seed || !availableRoutes(seed).some((entry) => entry.route === route))
    throw new ApiError(
      404,
      'hardware_firmware_route_unknown',
      'This recipe has no such firmware route',
    );
  const [approved] = await pool.execute<(RowDataPacket & FirmwareSelection)[]>(
    `SELECT asset_id AS assetId, original_sha256 AS originalSha256, format
       FROM hardware_firmware_associations WHERE emulator = 'pcx86' AND route_digest = ?
       ORDER BY asset_id, original_sha256, format LIMIT 64`,
    [route],
  );
  const builtIn = availableRoutes(seed)
    .filter((entry) => entry.route === route)
    .map(({ asset }) => asset);
  const ids = [...new Set([...builtIn, ...approved].map(({ assetId }) => assetId))];
  const [rows] = await pool.query<(RowDataPacket & { id: string; metadata: string | object })[]>(
    'SELECT id, metadata FROM firmware_library_assets WHERE id IN (?)',
    [ids],
  );
  const labels = new Map(
    rows.map(({ id, metadata }) => {
      const { name, vendor, version } = firmwareMetadata.parse(
        typeof metadata === 'string' ? JSON.parse(metadata) : metadata,
      );
      return [id, { assetId: id, name, vendor, version }] as const;
    }),
  );
  for (const { assetId, sourcePath, label } of builtIn) {
    if (label || !labels.has(assetId))
      labels.set(assetId, {
        assetId,
        name: label ?? sourcePath.split('/').at(-1)!,
        vendor: null,
        version: null,
      });
  }
  return {
    builtIn: builtIn.map(({ assetId, originalSha256, format }) => ({
      assetId,
      originalSha256,
      format,
    })),
    approved,
    labels: [...labels.values()],
  };
}

function compose(intent: HardwareIntent, seed: HardwareSeed, issues: Issue[]) {
  let graph = structuredClone(seed.components);
  const issue = (code: string, message: string, ...components: string[]) =>
    issues.push({ code, message, components });
  const active = displayOf(graph);
  const videoSeed =
    intent.display && intent.display !== active
      ? compatibleDisplaySeeds(seed).find(
          (option) => displayOf(option.components) === intent.display,
        )
      : seed;
  const board = part(graph, 'chipset')!;
  const bus = part(graph, 'bus')!;
  const cpu = part(graph, 'cpu')!;
  if (seed.sourceHardware) {
    const source = sourceHardwareChoices(seed);
    if (intent.cpu && (intent.cpu.model !== source.cpu.model || intent.cpu.hz !== source.cpu.hz))
      issue('source_cpu_fixed', 'This recipe requires its source CPU and clock', cpu.id);
    if (intent.keyboard && intent.keyboard !== source.keyboard)
      issue('source_keyboard_fixed', 'This recipe requires its source keyboard', board.id);
    if (intent.conventionalKiB !== undefined || intent.extendedKiB !== undefined)
      issue('source_ram_fixed', 'This recipe uses the source memory map', board.id);
    if (
      intent.floppyDrives &&
      canonicalPcx86Json(intent.floppyDrives) !== canonicalPcx86Json(source.floppy)
    )
      issue('source_floppy_fixed', 'This recipe requires its source floppy bays', board.id);
  }
  let assets = seed.firmware.map((asset) => ({ asset, origin: seed }));
  if (!videoSeed) {
    issue('display_not_supported', 'No compatible display route for this board recipe', board.id);
  } else if (videoSeed !== seed) {
    const index = graph.findIndex(isDisplayComponent);
    const replaced = new Set(graph.filter(isDisplayComponent).map((component) => component.id));
    const replacement = structuredClone(videoSeed.components.filter(isDisplayComponent));
    const added = new Set(replacement.map((component) => component.id));
    graph = graph.filter((component) => !replaced.has(component.id));
    graph.splice(index, 0, ...replacement);
    assets = assets.filter(({ asset }) => !replaced.has(asset.use.consumer));
    assets.push(
      ...videoSeed.firmware
        .filter(({ use }) => added.has(use.consumer))
        .map((asset) => ({
          asset,
          origin: videoSeed,
        })),
    );
    const monitor = part(videoSeed.components, 'chipset')?.monitor;
    if (monitor) board.monitor = monitor;
  }
  if (intent.cpu) Object.assign(cpu, intent.cpu);
  const keyboard = part(graph, 'keyboard')!;
  if (intent.keyboard) keyboard.model = intent.keyboard;
  const conventional = graph.find(
    (component) => component.type === 'ram' && component.role === 'conventional',
  );
  if (intent.conventionalKiB !== undefined && conventional?.type === 'ram') {
    if (board.sw1)
      issue(
        'ram_switches_fixed',
        'Conventional memory is fixed by this recipe’s switch bank',
        conventional.id,
        board.id,
      );
    else conventional.length = intent.conventionalKiB * 1024;
  }
  if (intent.extendedKiB !== undefined) {
    const extended = graph.find(
      (component) => component.type === 'ram' && component.role === 'extended',
    );
    if (bus.addressBits === 20 && intent.extendedKiB > 0) {
      issue('ram_address_limit', 'This board has no extended memory address space', board.id);
    } else if (!intent.extendedKiB) {
      graph = graph.filter(
        (component) => component.type !== 'ram' || component.role !== 'extended',
      );
    } else if (extended?.type === 'ram') {
      extended.length = intent.extendedKiB * 1024;
    } else {
      graph.push({
        type: 'ram',
        id: 'configuredExtendedRam',
        role: 'extended',
        address: 0x100000,
        length: intent.extendedKiB * 1024,
        allocation: 'fixed',
        biosTest: true,
      });
    }
  }
  if (intent.speaker !== undefined) board.speaker = intent.speaker;
  const floppy = part(graph, 'fdc')!;
  if (intent.floppyDrives)
    floppy.slots = intent.floppyDrives.map((capacityKiB, n) => ({
      id: (['A', 'B', 'C', 'D'] as const)[n]!,
      capacityKiB,
      empty: 'no-medium',
    }));
  const disk = part(graph, 'hdc');
  if (intent.hardDisk === null) {
    graph = graph.filter(
      (component) =>
        component.type !== 'hdc' && !(component.type === 'rom' && component.role === 'disk-option'),
    );
  } else if (intent.hardDisk) {
    const chs = disk && pcx86DiskGeometry(disk.table, intent.hardDisk.driveType);
    if (!disk || !chs || !disk.slots[0])
      issue(
        'disk_geometry_unavailable',
        'This board/controller has no such disk type',
        disk?.id ?? board.id,
      );
    else disk.slots[0].constraint = { type: intent.hardDisk.driveType, chs };
  }
  const updatePorts = (type: 'serial' | 'parallel', adapters: (1 | 2 | 3)[] | undefined) => {
    if (!adapters) return;
    if (new Set(adapters).size !== adapters.length) {
      issue('duplicate_port', `Select each ${type} adapter only once`, type);
      return;
    }
    const existing = graph.filter((component) => component.type === type);
    graph = graph.filter((component) => component.type !== type);
    for (const adapter of [...adapters].sort((a, b) => a - b)) {
      const current = existing.find(
        (component) => 'adapter' in component && component.adapter === adapter,
      );
      graph.push(current ?? { id: `${type}${adapter}`, type, adapter });
    }
  };
  updatePorts('serial', intent.serial);
  updatePorts('parallel', intent.parallel);
  if (intent.mouse !== undefined) {
    const mouse = part(graph, 'mouse');
    if (intent.mouse === null) graph = graph.filter((component) => component.type !== 'mouse');
    else {
      const serial = graph.find(
        (component) => component.type === 'serial' && component.adapter === intent.mouse,
      );
      if (!serial)
        issue(
          'mouse_serial_required',
          'The serial mouse requires the selected serial adapter',
          mouse?.id ?? 'mouse',
          'serial',
        );
      else if (mouse) mouse.serial = serial.id;
      else graph.push({ id: 'configuredMouse', type: 'mouse', serial: serial.id });
    }
  }
  const sound = part(graph, 'soundblaster');
  if (intent.soundBlaster && !sound)
    graph.push({
      id: 'configuredSb2',
      type: 'soundblaster',
      model: 'sb2',
      port: 0x220,
      irq: 7,
      dma: 1,
    });
  if (intent.soundBlaster === false)
    graph = graph.filter((component) => component.type !== 'soundblaster');
  const cd = part(graph, 'atapi');
  if (intent.cdRom && !cd)
    graph.push({
      id: 'configuredCdRom',
      type: 'atapi',
      interface: 'secondary-pio',
      drive: { index: 0, model: 'pcx86-cdrom', empty: 'no-medium' },
    });
  if (intent.cdRom === false) graph = graph.filter((component) => component.type !== 'atapi');
  const selected = new Set(graph.map(({ id }) => id));
  return { graph, assets: assets.filter(({ asset }) => selected.has(asset.use.consumer)) };
}

export async function previewHardware(
  pool: Pool,
  root: string,
  runtime: ConstructionRuntime | undefined,
  intent: HardwareIntent,
) {
  const seed = resolveSeed(intent.recipe);
  if (!seed)
    throw new ApiError(
      422,
      'hardware_recipe_unknown',
      'This board recipe version is not available',
    );
  const issues: Issue[] = [];
  const { graph, assets } = compose(intent, seed, issues);
  const chosen = new Map((intent.firmware ?? []).map((selection) => [selection.use, selection]));
  if (chosen.size !== (intent.firmware?.length ?? 0))
    issues.push({
      code: 'firmware_duplicate_selection',
      message: 'Select one image per firmware use',
      components: [],
    });
  const extras = [...chosen.keys()].filter(
    (id) => !assets.some(({ asset }) => id === asset.use.id),
  );
  if (extras.length)
    issues.push({
      code: 'firmware_use_removed',
      message: 'The selected hardware no longer has these firmware uses',
      components: extras,
    });
  const alternatives = eligibleFirmwareAlternatives(seed, graph);
  for (const alternative of alternatives) {
    if (
      !alternative.videoMemoryBytes ||
      chosen.get(alternative.use.id)?.assetId !== alternative.assetId
    )
      continue;
    const rom = graph.find(({ id }) => id === alternative.use.consumer);
    const video = rom?.type === 'rom' && graph.find(({ id }) => id === rom.notify?.video);
    if (!video || video.type !== 'video') throw new Error('Alternative display consumer missing');
    video.memoryBytes = alternative.videoMemoryBytes;
  }
  const capabilities = pcx86RequiredCapabilities(graph);
  const structural = validatePcx86Graph({
    components: graph,
    firmware: assets.map(({ asset }) => asset.use),
    capabilities,
  });
  const disk = part(graph, 'hdc');
  const parallelOnIrq5 = graph.find(
    (component) => component.type === 'parallel' && component.adapter === 3,
  );
  if (disk?.interface === 'xt-dma' && parallelOnIrq5)
    issues.push({
      code: 'hardware_irq_conflict',
      message: 'XT disk controller and parallel adapter 3 both use IRQ 5',
      components: [disk.id, parallelOnIrq5.id],
    });
  for (const error of structural) {
    const conflicts =
      error.code === 'audio_resources'
        ? graph
            .filter((component) => component.type === 'parallel' && component.adapter !== 3)
            .map(({ id }) => id)
        : [];
    issues.push({
      code: error.code,
      message: error.message,
      components: [...(error.component ? [error.component] : []), ...conflicts],
    });
  }
  const firmware: BoundUse['use'][] = [];
  const bindings: (FirmwareSelection & { use: string })[] = [];
  const structurallyValid = !issues.length;
  const nativeOgc = part(graph, 'video')?.model === 'm24-ogc';
  if (structurallyValid)
    for (const { asset, origin } of assets) {
      const selected = chosen.get(asset.use.id) ?? asset;
      const consumer = graph.find((component) => component.id === asset.use.consumer)!;
      const mapping = firmwareRoute(origin, asset, consumer);
      const problem = (code: string, message: string) =>
        issues.push({ code, message, components: [consumer.id, asset.use.id] });
      try {
        const { normalized } = await verifyFirmwareRepresentation(
          pool,
          root,
          selected.assetId,
          selected.originalSha256,
          selected.format,
        );
        if (normalized.bytes !== mapping.bytes) {
          problem(
            'firmware_length_mismatch',
            'Decoded byte length differs from this firmware mapping',
          );
          continue;
        }
        if (
          nativeOgc &&
          (asset.use.role === 'bios' || asset.use.role === 'video-font') &&
          normalized.sha256 !== asset.use.decoded.sha256
        ) {
          problem(
            'firmware_mapping_unverified',
            'Native Olivetti graphics requires the exact BIOS 1.43 and GO380 character ROM',
          );
          continue;
        }
        if (
          normalized.sha256 !== asset.use.decoded.sha256 &&
          !availableRoutes(seed, false).some(
            (route) =>
              route.route === mapping.route && route.asset.use.decoded.sha256 === normalized.sha256,
          ) &&
          !alternatives.some(
            (item) => item.use.id === asset.use.id && item.use.decoded.sha256 === normalized.sha256,
          )
        ) {
          const [approved] = await pool.execute<RowDataPacket[]>(
            `SELECT 1 FROM hardware_firmware_associations WHERE emulator = 'pcx86' AND route_digest = ?
           AND asset_id = ? AND original_sha256 = ? AND format = ?`,
            [mapping.route, selected.assetId, selected.originalSha256, selected.format],
          );
          if (!approved.length) {
            problem(
              'firmware_mapping_unverified',
              'This image has not been associated with the selected firmware route',
            );
            continue;
          }
        }
        firmware.push({ ...asset.use, decoded: normalized });
        bindings.push({
          assetId: selected.assetId,
          originalSha256: selected.originalSha256,
          format: selected.format,
          use: asset.use.id,
        });
      } catch (error) {
        if (!(error instanceof ApiError) || error.code !== 'firmware_representation_unavailable')
          throw error;
        problem(error.code, error.message);
      }
    }
  // Use native component order, not user order, for serialized firmware uses.
  const order = new Map(graph.map(({ id }, index) => [id, index]));
  firmware.sort((a, b) => order.get(a.consumer)! - order.get(b.consumer)!);
  const definition = issues.length
    ? null
    : generatedConstruction.parse({
        schema: PCX86_CONSTRUCTION_SCHEMA,
        version: 2,
        engine: { id: 'pcx86', version: '2.30', revision: PCX86_ENGINE_REVISION },
        generation: { kind: 'board-recipe', recipe: intent.recipe },
        components: graph,
        firmware,
        capabilities,
        digest: '0'.repeat(64),
      });
  if (definition) definition.digest = sha256(canonicalGeneratedConstruction(definition));
  const report =
    runtime &&
    definition &&
    evaluatePcx86Graph(
      definition,
      Buffer.byteLength(canonicalPcx86Json(definition)),
      runtime.profile,
    );
  if (report && !report.admitted)
    issues.push({
      code: report.reason.code,
      message: report.reason.message,
      components: report.reason.component ? [report.reason.component] : [],
    });
  return hardwarePreview.parse({
    status:
      !structurallyValid || (report && !report.admitted)
        ? 'unsupported'
        : report && report.admitted
          ? 'experimental-untested'
          : 'inventory-only',
    runtime: runtime
      ? {
          archiveSha256: runtime.identity.archiveSha256,
          profileSha256: runtime.identity.profile.sha256,
          graphAdmitted: Boolean(report && report.admitted),
          executionEnabled: false,
        }
      : null,
    issues,
    definition,
    nvramCapability: browserNvramCapability(
      runtime && definition && report?.admitted
        ? { runtime: runtime.identity, definition, firmware }
        : null,
    ),
    firmware: bindings,
    firmwareRoutes: assets.map(({ asset, origin }) => {
      const owner = graph.find(({ id }) => id === asset.use.consumer)!;
      return { use: asset.use.id, ...firmwareRoute(origin, asset, owner) };
    }),
    effective: {
      name: seed.name.split(' · ')[0]!,
      displays: graph.filter((component) => component.type === 'video').map(({ model }) => model),
      components: graph,
      expansions: [
        ...(part(graph, 'soundblaster') ? ['Sound Blaster 2.0'] : []),
        ...(part(graph, 'atapi') ? ['ATAPI CD-ROM'] : []),
      ],
      ramKiB: graph.reduce(
        (size, component) => size + (component.type === 'ram' ? component.length / 1024 : 0),
        0,
      ),
    },
  });
}
