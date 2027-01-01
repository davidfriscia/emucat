import { resolved, safeId } from './config.js';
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
  options?: Record<string, Field<number>>;
  videoMemoryBytes?: Field<number>;
  bios?: Field<string>;
  firmware?: FirmwareSet[];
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

function conditionallyUnavailable(device: Device, board?: Machine) {
  const requirements = {
    DEVICE_PCI: 'MACHINE_BUS_PCI',
    DEVICE_ISA: 'MACHINE_BUS_ISA',
    DEVICE_AT: 'MACHINE_BUS_ISA16',
    DEVICE_ISA16: 'MACHINE_BUS_ISA16',
    DEVICE_MCA: 'MACHINE_BUS_MCA',
    DEVICE_EISA: 'MACHINE_BUS_EISA',
    DEVICE_VLB: 'MACHINE_BUS_VLB',
    DEVICE_AGP: 'MACHINE_BUS_AGP',
    DEVICE_PS2: 'MACHINE_BUS_PS2_PORTS',
    DEVICE_CBUS: 'MACHINE_BUS_CBUS',
    DEVICE_PCMCIA: 'MACHINE_BUS_PCMCIA',
    DEVICE_CARDBUS: 'MACHINE_BUS_CARDBUS',
  };
  return (
    board &&
    Object.entries(requirements).some(
      ([flag, bus]) => device.flags?.includes(flag) && !board.buses.includes(bus),
    )
  );
}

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
  const id = migrated ?? entry?.value ?? defaultId;
  const sets = schema?.firmware ?? [];
  const match = sets.find((set) => set.id === id);
  const fallback =
    p.emulatorVersion === '5.3' && id !== undefined && !match
      ? sets.find((set) => set.id === defaultId)
      : undefined;
  const line = migrated ? undefined : entry?.line;
  if (fallback) cfg.note('bios_selector_fallback', line, d.id);
  else if (!match && id && (entry || migrated)) cfg.note('unresolved_bios_selector', line, d.id);
  return {
    bios: match
      ? resolved(match.id, migrated ? 'derived' : entry ? 'explicit' : 'defaulted', line)
      : fallback
        ? resolved(fallback.id, 'derived', line)
        : { value: null, resolution: 'unknown', line },
    firmware: sets.length ? sets : undefined,
  };
}

export function resolveDevices(cfg: Config, p: Profile, machine?: Machine) {
  const newer = p.emulatorVersion === '5.3';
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
    override?: { id: string; resolution: Resolution; bios?: string; line?: number },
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
    };
    devices.push(output);
    if (!id) return;
    if (id === 'none') {
      output.state = 'disabled';
      output.device = resolved({ id, label: 'None' }, resolution, line);
      return;
    }

    const onboardKey = category === 'fdc' ? 'floppyController' : category;
    const onboard = machine?.integrated[onboardKey];
    const descriptor =
      id === 'internal' && onboard
        ? p.integratedDevices.find((d) => d.symbol === onboard)
        : p.devices[category]?.find((d) => d.id === id);
    if (id === 'internal' && (!descriptor || descriptor.id === 'internal')) {
      if (category === 'hdc' && machine?.id === 'p55t2p4') {
        output.device = resolved(
          { id: 'piix3', label: 'Intel PIIX3 integrated IDE' },
          'inferred',
          line,
        );
        output.evidence = {
          path: 'src/machine/m_at_socket7.c',
          line: newer ? 79 : 117,
          symbol: 'machine_at_p55t2p4_init',
        };
        output.state = 'conditional';
      } else {
        output.device = resolved(
          { id: 'internal', label: 'Internal device (model unresolved)' },
          resolution,
          line,
        );
      }
      return;
    }
    if (!descriptor) {
      cfg.note('unknown_device_id', line, `${category}:${slot}`);
      return;
    }
    if (descriptor.conditions?.length) {
      cfg.note('device_build_condition', line, `${category}:${slot}`);
      output.device = resolved({ id: descriptor.id, label: descriptor.label }, 'inferred', line);
      output.evidence = descriptor.source;
      output.state = 'conditional';
      return;
    }
    output.device = resolved(
      { id: descriptor.id, label: descriptor.label },
      id === 'internal' ? 'derived' : resolution,
      line,
    );
    output.evidence = descriptor.source;
    output.flags = descriptor.flags;
    output.fmModel = descriptor.modelCode;
    const incompatible = id !== 'internal' && conditionallyUnavailable(descriptor, machine);
    if (incompatible) cfg.note('machine_bus_mismatch', line, `${category}:${slot}`);
    output.state =
      incompatible || descriptor.availabilityCallback || id === 'internal'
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
    Object.assign(output, biosSelection(cfg, p, descriptor, deviceSection, override?.bios));
    if (descriptor.firmwarePath)
      output.firmware = [
        ...(output.firmware ?? []),
        { id: 'device-rom', label: 'Device ROM', files: [descriptor.firmwarePath] },
      ];
    const schema = descriptor.schema ? p.schemas[descriptor.schema] : undefined;
    const options: Record<string, Field<number>> = {};
    for (const option of schema?.options ?? []) {
      if (
        ![
          'CONFIG_INT',
          'CONFIG_BINARY',
          'CONFIG_SELECTION',
          'CONFIG_SPINNER',
          'CONFIG_MEMORY',
          'CONFIG_HEX16',
          'CONFIG_HEX20',
        ].includes(option.kind)
      )
        continue;
      if (typeof option.defaultValue !== 'number') continue;
      const property = cfg.get(deviceSection, option.key);
      let value = resolved(option.defaultValue, 'defaulted');
      if (property) {
        if (option.kind === 'CONFIG_HEX16' || option.kind === 'CONFIG_HEX20') {
          const width = option.kind === 'CONFIG_HEX16' ? 4 : 5;
          const hex = new RegExp(
            String.raw`^[+]?(?:0[xX][0-9a-fA-F]{1,${width - 2}}|[0-9a-fA-F]{1,${width}})$`,
          ).exec(property.value.trim());
          value = hex
            ? resolved(Number.parseInt(hex[0], 16), 'explicit', property.line)
            : resolved(0, 'derived', property.line);
          if (!hex) cfg.note('malformed_device_hex', property.line, descriptor.id);
        } else {
          value = cfgNumber(deviceSection, option.key, option.defaultValue);
        }
      }
      if (
        option.choices?.length &&
        !option.choices.some((choice) => choice.value === value.value)
      ) {
        cfg.note('unknown_device_option', property?.line, descriptor.id);
        options[option.key] = { value: null, resolution: 'unknown', line: property?.line };
      } else options[option.key] = value;
      if (category === 'video' && option.key === 'memory') {
        const selected = option.choices?.find((choice) => choice.value === value.value);
        const size = selected && /^(\d+)\s*(KB|MB)$/i.exec(selected.label);
        if (size)
          output.videoMemoryBytes = resolved(
            Number(size[1]) * (size[2]!.toUpperCase() === 'MB' ? 1024 ** 2 : 1024),
            'derived',
            value.line,
          );
      }
    }
    if (Object.keys(options).length) output.options = options;
  }

  const video = cfg.get('Video', 'gfxcard');
  if (has('MACHINE_VIDEO_ONLY')) {
    if (video && video.value !== 'internal')
      cfg.note('fixed_internal_video', video.line, 'video:1');
    add('video', 1, 'Video', 'gfxcard', undefined, { id: 'internal', resolution: 'derived' });
  } else {
    add(
      'video',
      1,
      'Video',
      'gfxcard',
      machine ? (has('MACHINE_VIDEO') ? 'internal' : 'none') : undefined,
      video?.value === 'c&t_69000' ? { id: 'chips_69000', resolution: 'derived' } : undefined,
    );
  }
  add('video', 2, 'Video', 'gfxcard_2', 'none');
  for (const [index, id] of (newer
    ? ['voodoo', '8514a', 'xga', 'da2']
    : ['voodoo', '8514a', 'xga']
  ).entries()) {
    const flag = cfgNumber('Video', id);
    if (flag.value === 0) continue;
    const primary = devices.find((d) => d.category === 'video' && d.slot === 1);
    // At least the machine-integrated conflicts are independent of device-table video type flags.
    const integratedFlag =
      id === '8514a' ? 'MACHINE_VIDEO_8514A' : id === 'xga' && !newer ? 'MACHINE_VIDEO_XGA' : '';
    const suppressed = primary?.origin === 'integrated' && !!integratedFlag && has(integratedFlag);
    if (suppressed) cfg.note('integrated_addon_overrides_selection', flag.line, id);
    devices.push({
      category: 'videoAddon',
      slot: index + 1,
      origin: 'expansion',
      state: flag.value === null ? 'unknown' : suppressed ? 'disabled' : 'conditional',
      device: resolved(
        { id, label: id === 'voodoo' ? '3Dfx Voodoo Graphics' : id.toUpperCase() },
        suppressed ? 'derived' : flag.resolution,
        flag.line,
      ),
    });
  }
  for (let i = 1; i <= 4; i++)
    add('sound', i, 'Sound', i === 1 ? 'sndcard' : `sndcard${i}`, 'none', undefined, true);
  for (let i = 1; i <= p.limits.network; i++) {
    const key = `net_${String(i).padStart(2, '0')}_card`;
    const legacy = i === 1 ? cfg.get('Network', 'net_card') : undefined;
    add(
      'network',
      i,
      'Network',
      key,
      'none',
      legacy ? { id: legacy.value, resolution: 'derived', line: legacy.line } : undefined,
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
    const knownHdcIds = new Set(p.devices.hdc?.map((controller) => controller.id));
    const occupiesSlot = (id: string) => id !== 'none' && knownHdcIds.has(id);
    const hdc = Array.from(
      { length: p.limits.hdc },
      (_, i) => cfg.get(storage, `hdc_${i + 1}`)?.value ?? 'none',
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
      const index = hdc.findIndex((id) => !occupiesSlot(id));
      if (index >= 0) {
        // A missing legacy primary can only auto-select the onboard controller in slot zero.
        if (!legacyHdc && candidate.id === 'internal' && index !== 0) continue;
        if (candidate.id === 'none') continue;
        const key = `hdc_${index + 1}`;
        if (hdc[index] !== 'none' && !migrated.has(index))
          cfg.note('unknown_device_id', cfg.get(storage, key)?.line, `hdc:${index + 1}`);
        if (!occupiesSlot(candidate.id))
          cfg.note(
            'unknown_legacy_hdc_id',
            'line' in candidate ? candidate.line : undefined,
            'hdc',
          );
        else hdc[index] = candidate.id;
        migrated.set(index, candidate);
      } else cfg.note('no_free_hdc_slot', 'line' in candidate ? candidate.line : undefined, 'hdc');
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
    if (value.value) add('parallel', index + 1, ports, `lpt${index + 1}_device`, 'none');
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
      return !stored || stored.value === 'none';
    });
    if (index !== undefined)
      add('isaRom', index + 1, peripherals, `isarom${index}_type`, undefined, {
        id: 'lba_enhancer',
        resolution: 'derived',
      });
    else cfg.note('no_free_isa_rom_slot');
  }
  return { devices, serial, parallel };
}

export function declaredSelectors(cfg: Config) {
  const entries = [];
  for (const [section, keys] of [
    ['Machine', ['machine', 'cpu_family', 'cpu_speed', 'cpu_multi', 'fpu_type', 'mem_size']],
    ['Video', ['gfxcard', 'gfxcard_2', 'voodoo', '8514a', 'xga', 'da2']],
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
