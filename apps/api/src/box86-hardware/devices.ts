import { resolved, safeId } from './config.js';
import { releaseLayout } from './profile.js';
import type { Config, Field, Resolution } from './config.js';
import type {
  Device,
  DeviceCategory,
  Evidence,
  FirmwareSet,
  Machine,
  Named,
  Profile,
} from './profile.js';

export interface DeviceSummary {
  category: DeviceCategory | 'videoAddon' | 'legacyController';
  slot: number;
  device: Field<Named>;
  origin: 'integrated' | 'expansion' | 'unknown';
  state: 'selected' | 'disabled' | 'conditional' | 'unknown';
  flags?: string[];
  evidence?: Evidence;
  fmModel?: string;
  configuration?: ConfigurationDetails;
  videoMemoryBytes?: Field<number>;
  bios?: Field<string>;
  firmware?: FirmwareSet[];
  requestedId?: string | null;
  conditions?: string[];
  variant?: Named;
}

export interface ConfigurationDetails {
  section: string;
  evidence: Evidence;
  parameters: {
    key: string;
    label: string;
    kind: string;
    value: Field<number | string>;
    defaultValue?: number | string;
    choices?: { label: string; value: number | string }[];
    range?: { min: number; max: number; step: number };
    conditions?: string[];
    redacted?: boolean;
  }[];
}

const storage = 'Storage controllers';
const ports = 'Ports (COM & LPT)';
const peripherals = 'Other peripherals';
const legacyVideoSections: Record<string, string> = {
  'IBM CGA': 'CGA',
  'IBM MDA': 'MDA',
  'IBM EGA': 'EGA',
  '3Dfx Voodoo Graphics': '3DFX Voodoo Graphics',
  '3Dfx Voodoo Banshee': '3dfx Voodoo Banshee',
};

export function deviceOptionSection(cfg: Config, descriptor: Device, instance?: number): string {
  return instance
    ? `${descriptor.label} #${instance}`
    : cfg.preferSection(descriptor.label, legacyVideoSections[descriptor.label]);
}

export function biosSelection(
  cfg: Config,
  p: Profile,
  d: Device,
  section: string,
  migrated?: string,
): { bios?: Field<string>; firmware?: FirmwareSet[] } {
  const schema = d.schema ? p.schemas[d.schema] : undefined;
  const bios = schema?.options.find((o) => o.kind === 'CONFIG_BIOS');
  if (!bios) return migrated ? { bios: resolved(migrated, 'derived') } : {};
  const entry = cfg.get(section, bios.key);
  const defaultId = typeof bios.defaultValue === 'string' ? bios.defaultValue : undefined;
  const input = entry?.value ?? migrated ?? defaultId;
  const aliases = Object.hasOwn(p.biosMigrations, d.id) ? p.biosMigrations[d.id] : undefined;
  const id = input && aliases && Object.hasOwn(aliases, input) ? aliases[input] : input;
  const sets = schema?.firmware?.filter((set) => set.selector === bios.key) ?? [];
  const match = sets.find((set) => set.id === id);
  const line = entry?.line;
  if (!match && id && (entry || migrated)) cfg.note('unresolved_bios_selector', line, d.id);
  return {
    bios: match
      ? resolved(
          match.id,
          input !== id || (!entry && migrated) ? 'derived' : entry ? 'explicit' : 'defaulted',
          line,
        )
      : { value: id && (entry || migrated) ? safeId(id) : null, resolution: 'unknown', line },
    firmware: sets.length ? sets : undefined,
  };
}

const numericOptions = new Set([
  'CONFIG_INT',
  'CONFIG_BINARY',
  'CONFIG_SELECTION',
  'CONFIG_SPINNER',
  'CONFIG_MEMORY',
  'CONFIG_HEX12',
  'CONFIG_HEX16',
  'CONFIG_HEX20',
]);

export function describeOptions(
  cfg: Config,
  p: Profile,
  device: Device,
  section: string,
  bios?: Field<string>,
): ConfigurationDetails | undefined {
  const schema = device.schema ? p.schemas[device.schema] : undefined;
  if (!schema) return;
  const primary = schema.options.find((option) => option.kind === 'CONFIG_BIOS');
  const parameters: ConfigurationDetails['parameters'] = [];
  const seen = new Set<string>();
  for (const option of schema.options) {
    if (seen.has(option.key)) continue;
    seen.add(option.key);
    const entry = cfg.get(section, option.key);
    const base = {
      key: option.key,
      label: option.label ?? option.key,
      kind: option.kind,
      conditions: option.conditions,
    };
    if (option.kind === 'CONFIG_BIOS') {
      const choices = schema.firmware
        ?.filter((set) => set.selector === option.key)
        .map((set) => ({ value: set.id, label: set.label }));
      const id = entry?.value ?? option.defaultValue;
      const known = choices?.some((choice) => choice.value === id) && typeof id === 'string';
      parameters.push({
        ...base,
        defaultValue: option.defaultValue,
        choices,
        value:
          option === primary && bios
            ? bios
            : known
              ? resolved(id, entry ? 'explicit' : 'defaulted', entry?.line)
              : {
                  value: entry ? safeId(entry.value) : null,
                  resolution: 'unknown',
                  line: entry?.line,
                },
      });
    } else if (numericOptions.has(option.kind)) {
      const defaultValue =
        typeof option.defaultValue === 'number' ? option.defaultValue : undefined;
      let value: Field<number> = { value: null, resolution: 'unknown', line: entry?.line };
      if (entry && option.kind.startsWith('CONFIG_HEX')) {
        const width = Number(option.kind.slice(-2)) / 4;
        const match = /^[+]?(0[xX][0-9a-fA-F]+|[0-9a-fA-F]+)$/.exec(entry.value.trim());
        if (match && match[0].length <= width)
          value = resolved(Number.parseInt(match[1]!, 16), 'explicit', entry.line);
        else cfg.note('malformed_device_hex', entry.line, device.id);
      } else if (entry) {
        value = cfg.int(section, option.key, defaultValue ?? 0, p.emulatorVersion);
      } else if (defaultValue !== undefined && !option.conditions?.length) {
        value = resolved(defaultValue, 'defaulted');
      }
      if (
        entry &&
        value.value !== null &&
        option.choices?.length &&
        !option.choices.some((choice) => choice.value === value.value)
      )
        cfg.note('unknown_device_option', entry.line, device.id);
      parameters.push({
        ...base,
        value,
        defaultValue,
        choices: option.choices,
        range: option.range,
      });
    } else {
      // Free-form strings and host selectors may carry paths, addresses or other private data.
      parameters.push({
        ...base,
        redacted: true,
        value: { value: null, resolution: 'unknown', line: entry?.line },
      });
    }
  }
  return { section, evidence: schema.source, parameters };
}

export function resolveDevices(cfg: Config, p: Profile, machine?: Machine) {
  const { modern: newer, betaMedia, groupedVideo } = releaseLayout(p.emulatorVersion);
  const devices: DeviceSummary[] = [];
  const claimedUnnumbered = new Set<string>();
  const has = (flag: string) => !!machine?.features.includes(flag);
  const hasBus = (flag: string) => !!machine?.buses.includes(flag);
  const cfgNumber = (section: string, key: string, fallback = 0) =>
    cfg.int(section, key, fallback, p.emulatorVersion);

  function add(
    category: DeviceCategory,
    slot: number,
    section: string,
    key: string,
    fallback?: string,
    override?: {
      id: string;
      resolution: Resolution;
      bios?: string;
      line?: number;
      legacySection?: string;
    },
    useInstance = false,
  ) {
    const entry = cfg.get(section, key);
    const id = override?.id ?? entry?.value ?? fallback;
    const resolution = override?.resolution ?? (entry ? 'explicit' : 'defaulted');
    const line = override?.line ?? entry?.line;
    const origin =
      !id || id === 'none'
        ? 'unknown'
        : id === 'internal'
          ? 'integrated'
          : ['keyboard', 'parallel'].includes(category)
            ? 'unknown'
            : 'expansion';
    const output: DeviceSummary = {
      category,
      slot,
      origin,
      state: 'unknown',
      device: { value: null, resolution: 'unknown', line },
      requestedId: entry ? safeId(entry.value) : undefined,
    };
    devices.push(output);
    if (!id) return;
    if (id === 'none') {
      output.state = 'disabled';
      output.device = resolved({ id, label: 'None' }, resolution, line);
      return;
    }

    const onboardKey =
      category === 'fdc' ? 'floppyController' : category === 'hdc' ? 'storage' : category;
    const onboard = machine?.integrated[onboardKey];
    const descriptor =
      id === 'internal' && onboard
        ? p.integratedDevices.find((d) => d.symbol === onboard)
        : p.devices[category]?.find((d) => d.id === id);
    if (id === 'internal' && (!descriptor || descriptor.id === 'internal')) {
      output.device = resolved(
        { id: 'internal', label: 'Internal device (model unresolved)' },
        resolution,
        line,
      );
      return;
    }
    if (!descriptor) {
      cfg.note('unknown_device_id', line, `${category}:${slot}`);
      return;
    }
    if (descriptor.conditions?.length) {
      output.conditions = descriptor.conditions;
    }
    output.device = resolved(
      { id: descriptor.id, label: descriptor.label },
      id === 'internal' ? 'derived' : resolution,
      line,
    );
    output.evidence = descriptor.source;
    output.flags = descriptor.flags;
    output.fmModel = descriptor.modelCode;
    output.state =
      descriptor.conditions?.length || descriptor.availabilityCallback || id === 'internal'
        ? 'conditional'
        : 'selected';
    const legacySection = deviceOptionSection(cfg, descriptor);
    let deviceSection = deviceOptionSection(cfg, descriptor, useInstance ? slot : undefined);
    if (
      useInstance &&
      !cfg.hasSection(deviceSection) &&
      cfg.hasSection(legacySection) &&
      !claimedUnnumbered.has(legacySection)
    ) {
      claimedUnnumbered.add(legacySection);
      deviceSection = legacySection;
    }
    if (
      !cfg.hasSection(deviceSection) &&
      override?.legacySection &&
      cfg.hasSection(override.legacySection)
    )
      deviceSection = override.legacySection;
    Object.assign(output, biosSelection(cfg, p, descriptor, deviceSection, override?.bios));
    // An old graphics ID encodes a board variant even when a shared section also declares a BIOS.
    const encoded = category === 'video' ? override?.bios : undefined;
    const variantId = encoded ?? output.bios?.value;
    const variant = output.firmware?.find((candidate) => candidate.id === variantId);
    if (variant) output.variant = { id: variant.id, label: variant.label };
    if (descriptor.firmwarePath)
      output.firmware = [
        ...(output.firmware ?? []),
        { id: 'device-rom', label: 'Device ROM', files: [descriptor.firmwarePath] },
      ];
    output.configuration = describeOptions(cfg, p, descriptor, deviceSection, output.bios);
    if (category === 'video') {
      const memory = output.configuration?.parameters.find((option) => option.key === 'memory');
      if (memory) {
        const selected = memory.choices?.find((choice) => choice.value === memory.value.value);
        const size = selected && /^(\d+)\s*(KB|MB)$/i.exec(selected.label);
        if (size)
          output.videoMemoryBytes = resolved(
            Number(size[1]) * (size[2]!.toUpperCase() === 'MB' ? 1024 ** 2 : 1024),
            'derived',
            memory.value.line,
          );
      }
    }
  }

  for (let slot = 1; slot <= p.limits.video; slot++) {
    const key = slot === 1 ? 'gfxcard' : `gfxcard_${slot}`;
    const input = cfg.get('Video', key)?.value;
    const alias =
      input === 'c&t_69000'
        ? 'chips_69000'
        : groupedVideo && input === 'cl_gd5428_boca_isa'
          ? 'cl_gd5422_boca_isa'
          : betaMedia && input === 'radius_isa'
            ? 'v7_vram_2_ergo'
            : input;
    const migration =
      alias && Object.hasOwn(p.videoMigrations, alias) ? p.videoMigrations[alias] : undefined;
    const id = migration?.id ?? alias;
    const descriptor = p.devices.video?.find((d) => d.id === id);
    const schema = descriptor?.schema ? p.schemas[descriptor.schema] : undefined;
    const variant = schema?.firmware?.find((bios) => bios.id === migration?.bios);
    const legacy =
      variant && descriptor
        ? [
            variant.label,
            `${descriptor.label} (${variant.label})`,
            `${variant.label} (${descriptor.label})`,
          ].find((name) => cfg.hasSection(name))
        : undefined;
    const legacyTseng =
      alias === 'et4000ax_tc6058af' ? 'Tseng Labs ET4000AX (TC6058AF) (ISA)' : undefined;
    add(
      'video',
      slot,
      'Video',
      key,
      slot > 1
        ? 'none'
        : machine
          ? has('MACHINE_VIDEO')
            ? 'internal'
            : has('MACHINE_VIDEO_EXT')
              ? 'external'
              : 'none'
          : undefined,
      id && (migration || id !== input)
        ? { id, bios: migration?.bios, resolution: 'derived', legacySection: legacyTseng ?? legacy }
        : undefined,
      betaMedia,
    );
  }
  for (const [index, id] of (newer
    ? ['voodoo', '8514a', 'xga', 'da2']
    : ['voodoo', '8514a', 'xga']
  ).entries()) {
    const flag = cfgNumber('Video', id);
    if (flag.value === 0 && flag.line === undefined) continue;
    devices.push({
      category: 'videoAddon',
      slot: index + 1,
      origin: 'expansion',
      state: flag.value === null ? 'unknown' : flag.value === 0 ? 'disabled' : 'selected',
      device: resolved(
        { id, label: id === 'voodoo' ? '3Dfx Voodoo Graphics' : id.toUpperCase() },
        flag.resolution,
        flag.line,
      ),
    });
  }
  for (let i = 1; i <= 4; i++)
    add(
      'sound',
      i,
      'Sound',
      i === 1 ? 'sndcard' : `sndcard${i}`,
      i === 1 && has('MACHINE_SOUND_FIXED') ? 'internal' : 'none',
      undefined,
      true,
    );
  for (let i = 1; i <= p.limits.network; i++) {
    const key = `net_${String(i).padStart(2, '0')}_card`;
    const legacy = i === 1 ? cfg.get('Network', 'net_card') : undefined;
    add(
      'network',
      i,
      'Network',
      key,
      'none',
      legacy && !cfg.get('Network', key)
        ? { id: legacy.value, resolution: 'derived', line: legacy.line }
        : undefined,
      true,
    );
  }

  add('fdc', 1, storage, 'fdc', 'internal');
  add('opticalInterface', 1, storage, 'cdrom_interface', 'none');
  for (let i = 1; i <= p.limits.scsi; i++)
    add('scsi', i, storage, `scsicard_${i}`, 'none', undefined, true);
  const internalHdc = [
    'MACHINE_MFM',
    'MACHINE_XTA',
    'MACHINE_ESDI',
    'MACHINE_IDE_PRI',
    'MACHINE_IDE_SEC',
    'MACHINE_IDE_TER',
    'MACHINE_IDE_QUA',
    'MACHINE_SCSI',
    'MACHINE_USB',
  ].some(has);
  const legacyHdc = cfg.get(storage, 'hdc');
  const hdcAlias = (value: string) =>
    value === 'xtide_plus'
      ? { id: 'xtide', bios: 'xt_plus' }
      : value === 'xtide_at_386'
        ? { id: 'xtide_at', bios: 'at_386' }
        : { id: value };
  if (!newer) {
    const alias = legacyHdc && hdcAlias(legacyHdc.value);
    add(
      'hdc',
      1,
      storage,
      'hdc',
      machine ? (internalHdc ? 'internal' : 'none') : undefined,
      alias?.bios ? { ...alias, resolution: 'derived' } : undefined,
    );
    for (const [i, id] of ['ide_ter', 'ide_qua'].entries()) {
      const enabled = cfgNumber(storage, id);
      if (enabled.value)
        devices.push({
          category: 'legacyController',
          slot: i + 3,
          origin: 'expansion',
          state: 'conditional',
          device: resolved(
            { id, label: i ? 'Quaternary IDE' : 'Tertiary IDE' },
            enabled.resolution,
            enabled.line,
          ),
        });
    }
  } else {
    const hdc = Array.from(
      { length: p.limits.hdc },
      (_, i) => cfg.get(storage, `hdc_${i + 1}`)?.value,
    );
    const legacy = [
      legacyHdc
        ? { ...hdcAlias(legacyHdc.value), line: legacyHdc.line }
        : internalHdc
          ? { id: 'internal' }
          : undefined,
      ...['ide_ter', 'ide_qua'].map((id) => {
        const flag = cfgNumber(storage, id);
        return flag.value === 1 ? { id, line: flag.line } : undefined;
      }),
    ];
    const migrated = new Map<number, NonNullable<(typeof legacy)[number]>>();
    for (const candidate of legacy) {
      if (!candidate) continue;
      const index = hdc.findIndex((id) => id === undefined);
      if (index >= 0) {
        // A missing legacy primary can only auto-select the onboard controller in slot zero.
        if (!legacyHdc && candidate.id === 'internal' && index !== 0) continue;
        if (candidate.id === 'none') continue;
        hdc[index] = candidate.id;
        migrated.set(index, candidate);
      } else
        cfg.note(
          'legacy_hdc_without_descriptive_slot',
          'line' in candidate ? candidate.line : undefined,
          'hdc',
        );
    }
    for (let i = 0; i < p.limits.hdc; i++) {
      const migration = migrated.get(i);
      add(
        'hdc',
        i + 1,
        storage,
        `hdc_${i + 1}`,
        'none',
        migration ? { ...migration, resolution: 'derived' } : undefined,
        true,
      );
    }
  }

  add('mouse', 1, 'Input devices', 'mouse_type', 'none');
  if (newer) {
    const jis = has('MACHINE_KEYBOARD_JIS');
    const fallback = !machine
      ? undefined
      : machine.init === 'machine_xt_pc5086_init'
        ? 'keyboard_pc_xt'
        : hasBus('MACHINE_BUS_PS2_PORTS')
          ? jis
            ? 'keyboard_ps55'
            : 'keyboard_ps2'
          : hasBus('MACHINE_BUS_ISA16') || hasBus('MACHINE_BUS_PCI')
            ? jis
              ? 'keyboard_ax'
              : 'keyboard_at'
            : 'keyboard_pc_xt';
    add('keyboard', 1, 'Input devices', 'keyboard_type', fallback);
  }
  const serial = Array.from({ length: p.limits.serial }, (_, index) => {
    const value = cfgNumber(ports, `serial${index + 1}_enabled`, index < 2 ? 1 : 0);
    return {
      slot: index + 1,
      enabled:
        value.value === null
          ? { ...value, value: null as boolean | null }
          : resolved(value.value !== 0, value.resolution, value.line),
    };
  });
  const parallel = Array.from({ length: p.limits.parallel }, (_, index) => {
    const value = cfgNumber(ports, `lpt${index + 1}_enabled`, index === 0 ? 1 : 0);
    const key = `lpt${index + 1}_device`;
    if (value.value || cfg.get(ports, key)) {
      add(
        'parallel',
        index + 1,
        ports,
        key,
        'none',
        betaMedia && cfg.get(ports, key)?.value === 'lpt_loopback'
          ? { id: 'loopback', resolution: 'derived' }
          : undefined,
      );
    }
    return {
      slot: index + 1,
      enabled:
        value.value === null
          ? { ...value, value: null as boolean | null }
          : resolved(value.value !== 0, value.resolution, value.line),
    };
  });
  for (let i = 0; i < 4; i++) {
    if (cfg.get(peripherals, `isamem${i}_type`))
      add('isaMemory', i + 1, peripherals, `isamem${i}_type`);
    if (newer && cfg.get(peripherals, `isarom${i}_type`))
      add('isaRom', i + 1, peripherals, `isarom${i}_type`);
  }
  if (cfg.get(peripherals, 'isartc_type')) add('isaRtc', 1, peripherals, 'isartc_type');
  if (newer && cfgNumber(storage, 'lba_enhancer_enabled').value === 1) {
    const index = Array.from({ length: 4 }, (_, i) => i).find((i) => {
      const stored = cfg.get(peripherals, `isarom${i}_type`);
      return !stored;
    });
    if (index !== undefined)
      add('isaRom', index + 1, peripherals, `isarom${index}_type`, undefined, {
        id: 'lba_enhancer',
        resolution: 'derived',
      });
    else cfg.note('no_free_isa_rom_slot');
  }
  if (groupedVideo) {
    for (let i = 1; i <= p.limits.serial; i++) {
      const key = `serial${i}_device`;
      if (cfg.get(ports, key)) add('serialAttachment', i, ports, key, undefined, undefined, true);
    }
  }
  if (betaMedia) {
    for (const [category, key] of [
      ['usbController', 'usb_card'],
      ['usbHub', 'usb_hub'],
      ['usbStorage', 'usb_msd'],
    ] as const)
      if (cfg.get(ports, key)) add(category, 1, ports, key);
    const pcmcia = cfg.get('PCMCIA', 'controller')?.value;
    if (pcmcia || machine?.integrated.pcmcia)
      add(
        'pcmcia',
        1,
        'PCMCIA',
        'controller',
        'internal',
        pcmcia === '1' ? { id: 'pcic_pd6722', resolution: 'derived' } : undefined,
      );
  }
  return { devices, serial, parallel };
}

export function declaredSelectors(cfg: Config) {
  const entries = [];
  for (const [section, keys] of [
    ['Machine', ['machine', 'cpu_family', 'cpu_speed', 'cpu_multi', 'fpu_type', 'mem_size']],
    ['Video', ['gfxcard', 'gfxcard_2', 'gfxcard_3', 'gfxcard_4', 'voodoo', '8514a', 'xga', 'da2']],
    ['Sound', ['sndcard', 'sndcard2', 'sndcard3', 'sndcard4']],
    ['Input devices', ['keyboard_type', 'mouse_type']],
    ['Network', ['net_card', 'net_01_card', 'net_02_card', 'net_03_card', 'net_04_card']],
    [
      storage,
      [
        'hdc',
        'hdc_1',
        'hdc_2',
        'hdc_3',
        'hdc_4',
        'fdc',
        'cdrom_interface',
        'scsicard_1',
        'scsicard_2',
        'scsicard_3',
        'scsicard_4',
        'ide_ter',
        'ide_qua',
        'lba_enhancer_enabled',
      ],
    ],
    [
      ports,
      [
        ...Array.from({ length: 7 }, (_, i) => `serial${i + 1}_enabled`),
        ...Array.from({ length: 4 }, (_, i) => [
          `lpt${i + 1}_enabled`,
          `lpt${i + 1}_device`,
        ]).flat(),
      ],
    ],
  ] as const) {
    for (const key of keys) {
      const entry = cfg.get(section, key);
      if (!entry) continue;
      const safe = /^[-+]?\d{1,10}(?:\.\d{1,12})?$/.test(entry.value)
        ? entry.value
        : safeId(entry.value);
      entries.push({
        section,
        key,
        value: safe,
        resolution: 'explicit' as const,
        line: entry.line,
      });
    }
  }
  return entries;
}
