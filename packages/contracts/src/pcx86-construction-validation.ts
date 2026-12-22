import {
  canonicalPcx86Construction,
  PCX86_DEFINITION_MAX_BYTES,
  pcx86Compare,
  pcx86ConstructionSchema,
  pcx86Dip,
  pcx86DipMonitor,
  pcx86DiskGeometry,
  pcx86FloppySwitches,
  pcx86FontRoutes,
  pcx86M24OgcFirmware,
  pcx86RequiredCapabilities,
  pcx86SwitchMemory,
  pcx86XmlPath,
} from './pcx86-construction.js';
import type {
  Pcx86GeneratedComponent as Pcx86Component,
  Pcx86Graph,
  Pcx86ConstructionDefinition,
  Pcx86ConstructionDiagnostic,
} from './pcx86-construction.js';

type Result =
  | { ok: true; definition: Pcx86ConstructionDefinition }
  | { ok: false; errors: Pcx86ConstructionDiagnostic[] };

const diagnostic = (
  category: Pcx86ConstructionDiagnostic['category'],
  code: string,
  message: string,
  part?: Pcx86Component,
): Pcx86ConstructionDiagnostic => ({
  category,
  code,
  message,
  ...(part && { component: part.id }),
  ...(part &&
    'sourcePath' in part &&
    typeof part.sourcePath === 'string' && { sourcePath: part.sourcePath }),
});

function bounded(value: unknown): boolean {
  const stack = [{ value, depth: 0 }];
  let nodes = 0;
  let bytes = 0;
  while (stack.length) {
    const { value, depth } = stack.pop()!;
    if (++nodes > 16_384 || depth > 12) return false;
    if (typeof value === 'object' && value !== null) {
      if (Array.isArray(value)) {
        if (value.length > 128 || Object.keys(value).length !== value.length) return false;
        for (const item of value) stack.push({ value: item, depth: depth + 1 });
      } else {
        const prototype = Object.getPrototypeOf(value);
        if (prototype !== Object.prototype && prototype !== null) return false;
        const entries = Object.entries(value);
        if (entries.length > 24) return false;
        for (const [key, item] of entries) {
          if (key.length > 48 || !/^[A-Za-z][A-Za-z0-9]*$/.test(key)) return false;
          bytes += key.length;
          stack.push({ value: item, depth: depth + 1 });
        }
      }
    } else if (typeof value === 'string') {
      if (value.length > 256 || !/^[\x20-\x7e]*$/.test(value)) return false;
      bytes += value.length;
    } else if (
      value !== null &&
      value !== undefined &&
      typeof value !== 'boolean' &&
      !(typeof value === 'number' && Number.isSafeInteger(value) && !Object.is(value, -0))
    )
      return false;
    if (bytes > PCX86_DEFINITION_MAX_BYTES) return false;
  }
  return true;
}

export function validatePcx86Construction(value: unknown): Result {
  if (!bounded(value))
    return {
      ok: false,
      errors: [
        diagnostic(
          'structure',
          'definition_bounds',
          'Definition exceeds data bounds or is not plain canonical data.',
        ),
      ],
    };
  const parsed = pcx86ConstructionSchema.safeParse(value);
  if (!parsed.success) {
    return {
      ok: false,
      errors: parsed.error.issues.slice(0, 32).map((issue) => {
        const candidate =
          issue.path[0] === 'components' &&
          typeof issue.path[1] === 'number' &&
          value &&
          typeof value === 'object' &&
          'components' in value &&
          Array.isArray(value.components)
            ? (value.components as unknown[])[issue.path[1]]
            : undefined;
        const part = candidate && typeof candidate === 'object' ? candidate : {};
        const component =
          'id' in part &&
          typeof part.id === 'string' &&
          /^[A-Za-z][A-Za-z0-9_-]{0,47}$/.test(part.id)
            ? part.id
            : undefined;
        const source = pcx86XmlPath.safeParse('sourcePath' in part ? part.sourcePath : undefined);
        return {
          ...diagnostic(
            'structure',
            issue.path[0] === 'version' || issue.path[0] === 'schema'
              ? 'schema_version'
              : issue.path[0] === 'engine'
                ? 'engine_compatibility'
                : issue.path[0] === 'components' && issue.path[2] === 'type'
                  ? 'unknown_component_type'
                  : issue.code === 'unrecognized_keys'
                    ? 'unknown_field'
                    : 'invalid_field',
            'A field is absent, unsupported, or outside the schema bounds.',
          ),
          ...(component && { component }),
          ...(source.success && { sourcePath: source.data }),
        };
      }),
    };
  }
  const definition = parsed.data;
  if (canonicalPcx86Construction(definition).length + 76 > PCX86_DEFINITION_MAX_BYTES)
    return {
      ok: false,
      errors: [
        diagnostic(
          'structure',
          'definition_bounds',
          'Canonical definition exceeds the byte limit.',
        ),
      ],
    };
  const errors = validatePcx86Graph(definition, definition);
  return errors.length ? { ok: false, errors } : { ok: true, definition };
}

export function validatePcx86Graph(
  { components, firmware, capabilities }: Pcx86Graph,
  provenance?: Pick<Pcx86ConstructionDefinition, 'source' | 'defaults' | 'overrides' | 'excluded'>,
): Pcx86ConstructionDiagnostic[] {
  const errors: Pcx86ConstructionDiagnostic[] = [];
  function error(code: string, message: string, part?: Pcx86Component) {
    if (errors.length < 64) errors.push(diagnostic('semantics', code, message, part));
  }
  const selected = <T extends Pcx86Component['type']>(type: T) =>
    components.filter((part): part is Pcx86Component & { type: T } => part.type === type);
  const byId = new Map(components.map((part) => [part.id, part]));
  const assets = new Map(firmware.map((asset) => [asset.id, asset]));
  if (byId.size !== components.length)
    error('duplicate_component', 'Component IDs must be unique.');
  if (assets.size !== firmware.length)
    error('duplicate_firmware', 'Firmware binding IDs must be unique.');
  const source = provenance?.source;
  const sources = new Set(source?.closure.map((entry) => entry.path));
  if (
    source &&
    (!sources.has(source.root) ||
      source.closure.some(
        ({ path }, index) => index > 0 && pcx86Compare(source.closure[index - 1]!.path, path) >= 0,
      ))
  )
    error('source_closure', 'Closure must contain the root and sorted unique source paths.');
  const defaultKeys = new Set<string>();
  for (const entry of provenance?.defaults ?? []) {
    const part = byId.get(entry.component);
    const key = `${entry.component}:${entry.field}`;
    if (
      !part ||
      !Object.hasOwn(part, entry.field) ||
      ['id', 'type', 'sourcePath'].includes(entry.field) ||
      defaultKeys.has(key)
    )
      error(
        'invalid_provenance',
        'Default provenance must identify a unique parameter on an existing component.',
        part,
      );
    defaultKeys.add(key);
  }
  if (
    provenance?.overrides.some(
      (entry) =>
        !sources.has(entry.from) ||
        !sources.has(entry.target) ||
        entry.fields.some((field, i) => i > 0 && pcx86Compare(entry.fields[i - 1]!, field) >= 0),
    ) ||
    provenance?.excluded.some((entry) => !sources.has(entry.path))
  )
    error(
      'invalid_provenance',
      'Override or exclusion does not identify valid closure paths or fields.',
    );
  for (const type of ['cpu', 'bus', 'chipset', 'keyboard', 'fdc'] as const)
    if (selected(type).length !== 1)
      error('component_cardinality', `Exactly one ${type} is required.`);
  for (const [type, minimum, maximum] of [
    ['ram', 1, 8],
    ['rom', 1, 12],
    ['video', 1, 2],
    ['hdc', 0, 1],
    ['soundblaster', 0, 1],
    ['atapi', 0, 1],
    ['serial', 0, 2],
    ['parallel', 0, 3],
    ['mouse', 0, 1],
  ] as const) {
    const count = selected(type).length;
    if (count < minimum || count > maximum)
      error('component_cardinality', `Unsupported ${type} cardinality.`);
  }
  const [cpu] = selected('cpu');
  const [bus] = selected('bus');
  const [chipset] = selected('chipset');
  const floppySwitches = chipset && pcx86FloppySwitches(chipset);
  if (
    chipset &&
    ((floppySwitches && chipset.monitor !== pcx86DipMonitor(floppySwitches)) ||
      (chipset.model === 'att6300' && !chipset.sw2))
  )
    error(
      'chipset_switches',
      'The effective board monitor must agree with its model-specific DIP bank.',
      chipset,
    );
  if (cpu && bus && bus.addressBits !== (cpu.model === 80386 ? 32 : cpu.model === 80286 ? 24 : 20))
    error('address_width', 'CPU reset address is incompatible with the bus width.', bus);
  const busLimit = bus ? 2 ** bus.addressBits : 0;
  const spans: { start: number; end: number; part: Pcx86Component; alias: boolean }[] = [];
  const claimed = new Set<string>();
  function bind(
    key: string,
    part: Pcx86Component,
    role: (typeof firmware)[number]['role'],
    length?: number,
  ) {
    const asset = assets.get(key);
    if (!asset || asset.consumer !== part.id || asset.role !== role || claimed.has(key)) {
      error(
        'firmware_binding',
        'Required firmware binding is missing, has the wrong role, or is reused.',
        part,
      );
      return;
    }
    claimed.add(key);
    if (length !== undefined && asset.decoded && asset.decoded.bytes !== length)
      error('firmware_length', 'Decoded length does not match its mapped length.', part);
  }
  function span(start: number, length: number, part: Pcx86Component, alias = false) {
    const alignment = alias ? 4096 : 1024;
    if (start + length > busLimit || start % alignment || length % alignment)
      error(
        alias ? 'invalid_alias' : 'address_range',
        'The mapped range is unaligned or exceeds the address bus.',
        part,
      );
    spans.push({ start, end: start + length, part, alias });
  }
  const rams = selected('ram');
  if (rams.filter((part) => part.role === 'conventional').length !== 1)
    error('required_memory', 'Exactly one conventional RAM region is required.');
  for (const part of rams) {
    span(part.address, part.length, part);
    if (
      (part.role === 'conventional' && (part.address !== 0 || part.length > 0xa0000)) ||
      (part.role === 'extended' && part.address < 0x100000) ||
      (part.role === 'sparse' && part.address < 0xa0000) ||
      (part.role === 'compaq-high' &&
        (chipset?.model !== 'deskpro386' ||
          part.id !== 'ramCPQ' ||
          part.address !== 0xfa0000 ||
          part.length !== 0x60000))
    )
      error('ram_role', 'RAM mapping is incompatible with its construction role.', part);
    if (
      part.allocation === 'chipset-switches' &&
      (part.role !== 'conventional' || !chipset || pcx86SwitchMemory(chipset) !== part.length)
    )
      error(
        'switch_memory',
        'Switch-derived length must agree with the reviewed chipset switches.',
        part,
      );
  }
  const [compaq] = rams.filter((part) => part.role === 'compaq-high');
  if (compaq) {
    if (bus?.addressBits !== 32 || rams.filter((part) => part.role === 'compaq-high').length !== 1)
      error(
        'ram_role',
        'COMPAQ shadow hardware requires its unique high RAM region on a 32-bit bus.',
        compaq,
      );
    // The register occupies a bus block. The engine's dynamic E0000-FFFFF shadow
    // intentionally replaces BIOS mappings; it is not a second initial RAM span.
    span(0x80c00000, 0x1000, compaq);
  }
  const roms = selected('rom');
  if (roms.filter((part) => part.role === 'bios').length !== 1)
    error('required_bios', 'One system BIOS mapping is required.');
  for (const part of roms) {
    span(part.address, part.length, part);
    if (part.aliases.length && (part.address % 4096 || part.length % 4096))
      error('invalid_alias', 'Aliased ROMs must occupy complete 4 KiB PCx86 paging blocks.', part);
    for (const alias of part.aliases) span(alias, part.length, part, true);
    bind(part.firmware, part, part.role, part.length);
    if (part.role === 'bios') {
      const reset = bus?.addressBits === 20 ? 0xffff0 : busLimit - 16;
      if (
        ![part.address, ...part.aliases].some(
          (address) => address <= reset && reset < address + part.length,
        )
      )
        error('reset_vector', 'System BIOS does not map the CPU reset vector.', part);
    }
    if (part.notify) {
      const video = byId.get(part.notify.video);
      const route =
        video?.type === 'video' && (video.model === 'ega' || video.model === 'vga')
          ? pcx86FontRoutes[video.model]
          : undefined;
      if (
        part.role !== 'video-option' ||
        video?.type !== 'video' ||
        video.font.kind !== 'option-rom' ||
        video.font.rom !== part.id ||
        !route ||
        part.notify.offsets.length !== route.offsets.length ||
        part.notify.offsets.some(
          (offset, index) =>
            offset !== route.offsets[index] || offset + route.lengths[index]! > part.length,
        )
      )
        error(
          'video_rom_route',
          'ROM notification does not reference an admitted option-ROM font route.',
          part,
        );
    }
  }
  for (const [i, a] of spans.entries()) {
    for (const b of spans.slice(0, i)) {
      if (a.start < b.end && b.start < a.end)
        error(
          a.part === b.part && (a.alias || b.alias) ? 'invalid_alias' : 'memory_overlap',
          'Explicit RAM/ROM mappings overlap; aliases must map the same bytes to a disjoint destination.',
          a.part,
        );
      else if (
        a.part.type !== b.part.type &&
        Math.floor(a.start / 4096) <= Math.floor((b.end - 1) / 4096) &&
        Math.floor(b.start / 4096) <= Math.floor((a.end - 1) / 4096)
      )
        error(
          'memory_overlap',
          'Different mapping types cannot share one PCx86 paging block.',
          a.part,
        );
    }
  }
  const videos = selected('video');
  if (
    videos.length === 2 &&
    !['cga,mda', 'ega,mda', 'mda,vga'].includes(
      videos
        .map((part) => part.model)
        .sort(pcx86Compare)
        .join(','),
    )
  )
    error('video_topology', 'Dual-video declarations must use a reviewed pair.');
  for (const part of videos) {
    const legalMemory = {
      mda: [4096],
      cga: [16384],
      'm24-ogc': [32768],
      ega: [65536, 131072, 262144],
      vga: [262144],
      vdu: [4096, 16384],
    };
    if (
      !legalMemory[part.model].includes(part.memoryBytes) ||
      (part.switches && part.model !== 'ega') ||
      (part.irq !== undefined && !['ega', 'vga'].includes(part.model))
    )
      error(
        'video_options',
        'Video memory, switches, or IRQ are incompatible with the adapter.',
        part,
      );
    if (part.model === 'm24-ogc') {
      const bios = roms.find(({ role }) => role === 'bios');
      const { font } = part;
      if (
        chipset?.model !== 'att6300' ||
        chipset.monitor !== 'color' ||
        rams.length !== 1 ||
        rams[0]?.length !== 640 * 1024 ||
        rams[0].allocation !== 'fixed' ||
        selected('fdc')[0]?.slots.length !== 2 ||
        selected('hdc').length ||
        selected('atapi').length ||
        selected('soundblaster').length ||
        part.screenWidth !== 640 ||
        part.screenHeight !== 400 ||
        bios?.address !== 0xfc000 ||
        bios.aliases.length
      )
        error('video_topology', 'M24 OGC requires the reviewed color att6300 configuration.', part);
      if (
        font.kind !== 'asset' ||
        font.layout !== 'm24-ogc-4k' ||
        firmware.find(({ id }) => id === font.firmware)?.decoded?.sha256 !==
          pcx86M24OgcFirmware.characterRom ||
        firmware.find(({ id }) => id === bios?.firmware)?.decoded?.sha256 !==
          pcx86M24OgcFirmware.bios
      )
        error(
          'video_rom_route',
          'M24 OGC requires the exact BIOS 1.43 and GO380 character ROM.',
          part,
        );
    }
    if (part.font.kind === 'asset') {
      if (
        part.model === 'ega' ||
        part.model === 'vga' ||
        (part.font.layout === 'cga-2k' && part.model !== 'cga') ||
        (part.font.layout === 'm24-ogc-4k' && part.model !== 'm24-ogc')
      )
        error('video_rom_route', 'Character ROM layout is incompatible with this adapter.', part);
      bind(part.font.firmware, part, 'video-font', pcx86FontRoutes[part.font.layout].bytes);
    } else {
      const rom = byId.get(part.font.rom);
      if (rom?.type !== 'rom' || rom.notify?.video !== part.id)
        error('video_rom_route', 'Video option ROM must notify its consumer.', part);
    }
    const apertures = {
      mda: [[0xb0000, 0xb1000]],
      cga: [[0xb8000, 0xbc000]],
      'm24-ogc': [[0xb8000, 0xc0000]],
      vdu: [
        [0xb0000, 0xb1000],
        [0xb8000, 0xbc000],
      ],
      ega: [[0xa0000, 0xc0000]],
      vga: [[0xa0000, 0xc0000]],
    }[part.model];
    if (
      spans.some(({ start, end }) => apertures.some(([low, high]) => start < high! && low! < end))
    )
      error('video_aperture', 'A mapped RAM/ROM region intersects the video aperture.', part);
  }
  for (const asset of firmware) {
    if (
      ('sourcePath' in asset && !asset.sourcePath.endsWith(`.${asset.format}`)) ||
      !claimed.has(asset.id)
    )
      error(
        'unclaimed_firmware',
        'Firmware must have an exact source format and one compatible consumer.',
        byId.get(asset.consumer),
      );
  }
  const [fdc] = selected('fdc');
  if (
    fdc &&
    (fdc.slots.some((slot, index) => slot.id !== 'ABCD'[index]) ||
      fdc.slots.some(({ capacityKiB }) =>
        capacityKiB === 180
          ? chipset?.model !== '5150'
          : Boolean(floppySwitches && capacityKiB !== 360),
      ) ||
      (floppySwitches && fdc.slots.length !== 1 + (pcx86Dip(floppySwitches) >> 6)))
  )
    error(
      'floppy_slots',
      'Floppy slots must be in physical order and consistent with the chipset.',
      fdc,
    );
  const [hdc] = selected('hdc');
  if (hdc) {
    if (
      (hdc.model === 'XT' && (hdc.interface !== 'xt-dma' || hdc.table !== 'XT')) ||
      (hdc.model === 'AT' &&
        (hdc.interface !== 'at-pio' ||
          hdc.table !== (chipset?.model === 'deskpro386' ? 'COMPAQ' : 'AT')))
    )
      error('disk_controller', 'The controller, interface and disk table do not agree.', hdc);
    if (hdc.model === 'XT' && !roms.some((part) => part.role === 'disk-option'))
      error('required_disk_rom', 'XT DMA requires the controller option ROM.', hdc);
    if (hdc.slots.length !== 2 || hdc.slots.some((slot, index) => slot.index !== index))
      error(
        'disk_slots',
        'Hard disk slots must identify the two controller positions in order.',
        hdc,
      );
    for (const { constraint } of hdc.slots) {
      if (constraint) {
        const chs = pcx86DiskGeometry(hdc.table, constraint.type);
        if (!chs || chs.some((value, index) => value !== constraint.chs[index]))
          error(
            'disk_geometry',
            'Exact CHS does not match the selected controller table entry.',
            hdc,
          );
      }
    }
  }
  const [soundblaster] = selected('soundblaster');
  if (soundblaster && selected('parallel').some(({ adapter }) => adapter !== 3))
    error(
      'audio_resources',
      'The Sound Blaster and parallel adapter both use IRQ 7.',
      soundblaster,
    );
  const [atapi] = selected('atapi');
  if (atapi && (bus?.addressBits === 20 || hdc?.model === 'XT'))
    error('optical_controller', 'Secondary ATAPI requires an AT-class interface.', atapi);
  for (const kind of ['serial', 'parallel'] as const) {
    const ports = selected(kind);
    if (
      new Set(ports.map((part) => part.adapter)).size !== ports.length ||
      (kind === 'serial' && ports.some((part) => part.adapter > 2))
    )
      error('peripheral_port', 'Peripheral ports must be valid and unique.');
  }
  for (const part of selected('mouse')) {
    if (byId.get(part.serial)?.type !== 'serial')
      error('component_reference', 'Mouse must reference a declared serial port.', part);
  }
  for (const part of components)
    if (
      source &&
      (!('sourcePath' in part) ||
        typeof part.sourcePath !== 'string' ||
        !sources.has(part.sourcePath))
    )
      error('source_closure', 'Component source is not in the closure.', part);
  const expected = pcx86RequiredCapabilities(components);
  if (
    expected.length !== capabilities.length ||
    expected.some((capability, index) => capability !== capabilities[index])
  )
    error(
      'required_capabilities',
      'Capability list must exactly match the sorted component requirements.',
    );
  return errors;
}

export async function verifyPcx86Construction(value: unknown): Promise<Result> {
  const result = validatePcx86Construction(value);
  if (!result.ok) return result;
  const bytes = new TextEncoder().encode(canonicalPcx86Construction(result.definition));
  const hash = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  const digest = [...new Uint8Array(hash)]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
  return digest === result.definition.digest
    ? result
    : {
        ok: false,
        errors: [
          diagnostic(
            'integrity',
            'digest_mismatch',
            'Digest does not match the canonical definition.',
          ),
        ],
      };
}
