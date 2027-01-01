import { resolved, safeId } from './config.js';
import { releaseLayout } from './profile.js';
import type { Config, Field } from './config.js';
import type { DriveModel, Named, Profile } from './profile.js';

type Address =
  | { kind: 'ide'; channel: number; device: number }
  | { kind: 'scsi'; bus: number; target: number }
  | { kind: 'legacy'; unit: number }
  | { kind: 'mke'; channel: number }
  | { kind: 'hitachi'; channel: number }
  | { kind: 'parallel'; port: number; bridge?: string | null }
  | { kind: 'usb'; port: string };
type Geometry = { cylinders: number; heads: number; sectorsPerTrack: number };

export interface Drive {
  kind: 'hdd' | 'floppy' | 'optical' | 'zip' | 'mo' | 'removable' | 'usbFlash';
  slot: number;
  state: 'configured' | 'disabled' | 'unknown';
  model?: Field<Named>;
  bus?: Field<string>;
  address?: Field<Address>;
  geometry?: Field<Geometry>;
  nominalBytes?: Field<number>;
  performancePreset?: Field<Named>;
  requestedPerformancePresetId?: string | null;
  speedMultiplier?: Field<number>;
  dvdSpeedMultiplier?: Field<number>;
  hdSpeedMultiplier?: Field<number>;
  requestedModelId?: string | null;
  audio?: boolean;
  writeProtected?: boolean;
  floppyOptions?: {
    turbo: Field<boolean>;
    checkBpb: Field<boolean>;
    writeProtect: Field<boolean>;
  };
  noMediaCheck?: Field<boolean>;
  media: 'referenced' | 'none' | 'inactive' | 'unknown';
}

const hard = 'Hard disks',
  optical = 'Floppy and CD-ROM drives',
  removable = 'Other removable devices';
const diskBuses = ['none', 'mfm', 'xta', 'esdi', 'ide', 'atapi', 'scsi'];
const slot = (base: string, index: number) => `${base}_${String(index + 1).padStart(2, '0')}`;
const geometry = (s: number, h: number, c: number): Geometry => ({
  cylinders: c,
  heads: h,
  sectorsPerTrack: s,
});

function adr(
  cfg: Config,
  p: Profile,
  section: string,
  prefix: string,
  bus: string,
  defaultChannel: number,
  defaultTarget: number,
): Field<Address> | undefined {
  const version = p.emulatorVersion;
  const { betaMedia } = releaseLayout(version);
  if (bus === 'ide' || bus === 'atapi' || bus === 'scsi') {
    const key = `${prefix}_${bus === 'scsi' ? 'scsi_location' : 'ide_channel'}`;
    const input = cfg.get(section, key);
    if (input) {
      const match = (
        bus === 'scsi'
          ? /^(\d):\s*(\d{1,2})$/
          : betaMedia
            ? /^(\d{1,10}):\s*(\d{1,10})$/
            : /^(\d):\s*(\d)$/
      ).exec(input.value.trim());
      if (!match) {
        cfg.note('malformed_drive_address', input.line, key);
        return { value: null, resolution: 'unknown', line: input.line };
      }
      const a = Number(match[1]),
        b = Number(match[2]);
      if (bus !== 'scsi')
        return resolved({ kind: 'ide', channel: a, device: b }, 'explicit', input.line);
      return resolved({ kind: 'scsi', bus: a, target: b }, 'explicit', input.line);
    }
    if (bus === 'scsi') {
      const legacy = cfg.int(section, `${prefix}_scsi_id`, defaultTarget, version);
      if (legacy.value === null || legacy.value < 0)
        return { value: null, resolution: 'unknown', line: legacy.line };
      return resolved(
        {
          kind: 'scsi',
          bus: 0,
          target: legacy.line === undefined ? Math.min(15, legacy.value) : legacy.value,
        },
        legacy.line ? 'derived' : 'defaulted',
        legacy.line,
      );
    }
    // The upstream synthesized channel uses %01u; multi-digit source slots do not form a portable default.
    if (!betaMedia && defaultChannel >> 1 > 9) {
      cfg.note('ide_default_address_unresolved', undefined, key);
      return { value: null, resolution: 'unknown' };
    }
    return resolved(
      {
        kind: 'ide',
        channel: betaMedia ? Math.min(11, defaultChannel >> 1) : (defaultChannel >> 1) & 3,
        device: defaultChannel & 1,
      },
      'defaulted',
    );
  }
  if (bus === 'mke' || bus === 'hitachi') {
    const channel = cfg.int(section, `${prefix}_${bus}_channel`, defaultChannel & 3, version);
    return channel.value === null || channel.value < 0
      ? { value: null, resolution: 'unknown', line: channel.line }
      : resolved({ kind: bus, channel: channel.value }, channel.resolution, channel.line);
  }
  if (bus === 'lpt') {
    const port = cfg.int(section, `${prefix}_lpt_port`, 0, version);
    const bridge = cfg.get(section, `${prefix}_lpt_bridge`)?.value;
    return port.value === null
      ? { value: null, resolution: 'unknown', line: port.line }
      : resolved(
          { kind: 'parallel', port: port.value, bridge: bridge ? safeId(bridge) : undefined },
          port.resolution,
          port.line,
        );
  }
  if (['mfm', 'xta', 'esdi', 'sasi'].includes(bus)) {
    const unit = cfg.int(section, `${prefix}_${bus}_channel`, defaultChannel & 1, version);
    return unit.value === null
      ? { value: null, resolution: 'unknown', line: unit.line }
      : resolved({ kind: 'legacy', unit: unit.value }, unit.resolution, unit.line);
  }
}

function model(
  models: DriveModel[],
  id: string,
  reason: 'explicit' | 'defaulted' | 'derived',
  line?: number,
): Field<Named> {
  const matched = models.find((m) => m.id === id);
  return matched
    ? resolved({ id: matched.id, label: matched.label }, reason, line)
    : { value: null, resolution: 'unknown', line };
}

export function resolveStorage(cfg: Config, profile: Profile): Drive[] {
  const p = profile;
  const version = p.emulatorVersion;
  const { modern: newer, betaMedia } = releaseLayout(version);
  const drives: Drive[] = [];
  function media(section: string, key: string, enabled: boolean): Drive['media'] {
    const entry = cfg.get(section, key);
    if (!entry || (newer && entry.value === 'wp://')) return 'none';
    return enabled ? 'referenced' : 'inactive';
  }
  for (let i = 0; i < p.limits.hdd; i++) {
    const prefix = slot('hdd', i);
    const entry = cfg.get(hard, `${prefix}_parameters`);
    const present = media(hard, `${prefix}_fn`, true) === 'referenced';
    if (!entry && !present) continue;
    const disk: Drive = {
      kind: 'hdd',
      slot: i + 1,
      state: 'unknown',
      media: present ? 'unknown' : 'none',
    };
    drives.push(disk);
    if (!entry) {
      disk.state = 'disabled';
      disk.bus = resolved('none', 'defaulted');
      disk.media = 'inactive';
      continue;
    }
    const match =
      /^(\+?\d+)\s*,\s*(\+?\d+)\s*,\s*(\+?\d+)\s*,\s*([+-]?(?:0x[\da-f]+|\d+))\s*,\s*(\S+)\s*$/i.exec(
        entry.value,
      );
    if (!match || match.slice(1, 4).some((item) => Number(item) > 0xffffffff) || !match[4]) {
      cfg.note('malformed_hdd_parameters', entry.line, prefix);
      continue;
    }
    const protection = cfgInteger(match[4]);
    if (protection === undefined) {
      cfg.note('malformed_hdd_parameters', entry.line, prefix);
      continue;
    }
    const [s, h, c] = match.slice(1, 4).map(Number) as [number, number, number];
    disk.geometry = resolved(geometry(s, h, c), 'explicit', entry.line);
    disk.writeProtected = protection !== 0;
    const bus = match[5]!;
    if (bus === 'none') {
      disk.bus = resolved('none', 'explicit', entry.line);
      disk.state = 'disabled';
    } else if (diskBuses.includes(bus) || (betaMedia && ['sasi', 'lpt'].includes(bus))) {
      disk.bus = resolved(bus, 'explicit', entry.line);
      disk.address = adr(cfg, p, hard, prefix, bus, i, i + 2);
      const presetEntry = cfg.get(hard, `${prefix}_speed`);
      disk.requestedPerformancePresetId = presetEntry ? safeId(presetEntry.value) : undefined;
      const presetId =
        presetEntry?.value ??
        (['ide', 'esdi', 'atapi', 'scsi'].includes(bus) ? '1997_5400rpm' : 'ramdisk');
      disk.performancePreset = model(
        p.drives.hddPreset,
        presetId,
        presetEntry ? 'explicit' : 'defaulted',
        presetEntry?.line,
      );
      if (presetEntry && !disk.performancePreset.value)
        cfg.note('unknown_hdd_speed_preset', presetEntry.line, prefix);
      const bytes = c * h * s * 512;
      disk.state = 'configured';
      if (Number.isSafeInteger(bytes)) disk.nominalBytes = resolved(bytes, 'derived', entry.line);
      else cfg.note('nominal_capacity_out_of_range', entry.line, prefix);
    } else {
      cfg.note('unknown_storage_bus', entry.line, prefix);
      disk.bus = { value: safeId(bus), resolution: 'unknown', line: entry.line };
    }
    disk.media =
      disk.state === 'unknown' && present
        ? 'unknown'
        : media(hard, `${prefix}_fn`, disk.state === 'configured');
  }

  for (let i = 0; i < p.limits.floppy; i++) {
    const prefix = slot('fdd', i);
    const type = cfg.get(optical, `${prefix}_type`);
    const requested = type?.value ?? (i < 2 ? '525_2dd' : 'none');
    const id =
      betaMedia && requested === '35_2hd_nec'
        ? '35_2hd_3mode'
        : newer && (requested === '525_2hd_ps2' || requested === '35_2hd_ps2')
          ? requested.slice(0, -4)
          : requested;
    const driveModel = model(
      p.drives.floppy,
      id,
      type ? (id === requested ? 'explicit' : 'derived') : 'defaulted',
      type?.line,
    );
    if (!driveModel.value) cfg.note('unknown_floppy_type', type?.line, prefix);
    const state = !driveModel.value ? 'unknown' : id === 'none' ? 'disabled' : 'configured';
    const path = media(optical, `${prefix}_fn`, state === 'configured');
    drives.push({
      kind: 'floppy',
      slot: i + 1,
      state,
      model: driveModel,
      requestedModelId: type ? safeId(requested) : undefined,
      media: state === 'unknown' && path !== 'none' ? 'unknown' : path,
      floppyOptions: {
        turbo: cfg.flag(optical, `${prefix}_turbo`, false, version),
        checkBpb: cfg.flag(optical, `${prefix}_check_bpb`, true, version),
        writeProtect: cfg.flag(optical, `${prefix}_writeprot`, false, version),
      },
    });
  }

  function removableDrive(
    kind: Drive['kind'],
    section: string,
    prefix: string,
    i: number,
  ): Drive | undefined {
    const entry = cfg.get(section, `${prefix}_parameters`);
    const hasMedia = media(section, `${prefix}_image_path`, true) === 'referenced';
    const type = cfg.get(section, `${prefix}_type`);
    const speed = cfg.get(section, `${prefix}_speed`);
    if (!entry && !hasMedia && !type && !speed) return;
    const match = entry ? /^(\d+)\s*,\s*(\S+)\s*$/.exec(entry.value) : null;
    let mode = entry ? Number(match?.[1]) : kind === 'optical' && i === 0 ? 1 : 0;
    const token = entry ? match?.[2] : 'none';
    const buses = [
      'none',
      'atapi',
      'scsi',
      ...(kind === 'optical' && newer ? ['mitsumi', 'mke'] : []),
      ...(betaMedia
        ? [
            'ide',
            'lpt',
            ...(kind === 'optical' ? ['sony', 'philips', 'philips_cm100', 'hitachi'] : []),
          ]
        : []),
    ];
    const drive: Drive = {
      kind,
      slot: i + 1,
      state: 'unknown',
      media: hasMedia ? 'unknown' : 'none',
    };
    if (!token || !Number.isSafeInteger(mode) || (!betaMedia && kind !== 'mo' && mode > 9)) {
      cfg.note('malformed_removable_parameters', entry?.line, prefix);
      return drive;
    }
    if (!buses.includes(token)) {
      cfg.note('unknown_or_unsupported_removable_bus', entry?.line, prefix);
      drive.bus = { value: safeId(token), resolution: 'unknown', line: entry?.line };
      return drive;
    }
    drive.bus = resolved(token, entry ? 'explicit' : 'defaulted', entry?.line);
    drive.state = token === 'none' ? 'disabled' : 'configured';
    drive.media = media(section, `${prefix}_image_path`, drive.state === 'configured');
    if (kind === 'optical') {
      const choice = type;
      const defaultId = newer
        ? ((
            {
              mke: 'cr563',
              ...(betaMedia
                ? {
                    sony: 'sony_cdu31a',
                    philips_cm100: 'philips_cm100',
                    philips: 'philips_cm205',
                    hitachi: 'hitachi_1503s',
                  }
                : {}),
            } as Record<string, string>
          )[token] ?? '86cd')
        : (p.drives.optical[0]?.id ?? '');
      let id = choice?.value ?? defaultId;
      if (newer && id === 'goldstar') id = 'goldstar_r560b';
      if (newer && id === '86BOX_CD-ROM_1.00') id = '86Box_86B_CD_3.50';
      if (newer && id === 'TEAC_CD_532E_2.0A') id = 'TEAC_CD-532E_2.0A';
      if (betaMedia && id === 'toshiba_6720b') id = 'toshiba_6702b';
      if (!p.drives.optical.some((d) => d.id === id)) {
        const byName = newer ? p.drives.optical.find((d) => d.legacyId === id) : undefined;
        id = byName?.id ?? id;
        if (choice && !byName) cfg.note('unknown_optical_type', choice.line, prefix);
      }
      drive.requestedModelId = choice ? safeId(choice.value) : undefined;
      drive.model = model(
        p.drives.optical,
        id,
        choice ? (choice.value === id ? 'explicit' : 'derived') : 'defaulted',
        choice?.line,
      );
      drive.speedMultiplier = cfg.int(section, `${prefix}_speed`, 8, version);
      if (newer && version !== '5.0')
        drive.noMediaCheck = cfg.flag(section, `${prefix}_no_check`, false, version);
      if (betaMedia) {
        drive.dvdSpeedMultiplier = cfg.int(section, `${prefix}_dvd_speed`, 2, version);
        drive.hdSpeedMultiplier = cfg.int(section, `${prefix}_hd_speed`, 1, version);
      }
      drive.audio = mode !== 0;
    } else {
      if (kind === 'zip' && newer) mode++;
      drive.requestedModelId = entry ? match?.[1] : undefined;
      drive.model = model(
        kind === 'mo' ? p.drives.mo : p.drives.removable,
        String(mode),
        kind === 'zip' && newer ? 'derived' : 'explicit',
        entry?.line,
      );
      if (!drive.model.value) cfg.note('unknown_removable_type', entry?.line, prefix);
    }
    if (newer && cfg.get(section, `${prefix}_image_path`)?.value.startsWith('wp://'))
      drive.writeProtected = true;
    const offset = kind === 'optical' && newer ? i & 3 : i + 2;
    drive.address = adr(
      cfg,
      p,
      section,
      prefix,
      token,
      offset,
      kind === 'optical' && newer ? i & 3 : i + 2,
    );
    return drive;
  }

  for (let i = 0; i < p.limits.optical; i++) {
    const drive = removableDrive('optical', optical, slot('cdrom', i), i);
    if (drive) drives.push(drive);
  }
  for (let i = 0; i < p.limits.removable; i++) {
    const zip = removableDrive('zip', removable, slot('zip', i), i);
    const rdisk = newer ? removableDrive('removable', removable, slot('rdisk', i), i) : undefined;
    if (zip) drives.push(zip);
    if (rdisk) drives.push(rdisk);
  }
  for (let i = 0; i < p.limits.usbFlash; i++) {
    const key = slot('usb_flash', i);
    const port = cfg.get('USB flash drives', `${key}_port`);
    const path = cfg.get('USB flash drives', `${key}_fn`);
    if (!port && !path) continue;
    const portId = port && /^[0-9.:-]{1,40}$/.test(port.value) ? port.value : undefined;
    drives.push({
      kind: 'usbFlash',
      slot: i + 1,
      state: port && path ? 'configured' : 'unknown',
      address: portId ? resolved({ kind: 'usb', port: portId }, 'explicit', port?.line) : undefined,
      media: path ? 'referenced' : 'none',
      writeProtected: path?.value.startsWith('wp://'),
    });
  }
  for (let i = 0; i < p.limits.mo; i++) {
    const drive = removableDrive('mo', removable, slot('mo', i), i);
    if (drive) drives.push(drive);
  }
  return drives;
}

function cfgInteger(text: string): number | undefined {
  const sign = text.startsWith('-') ? -1 : 1;
  const digits = text.replace(/^[+-]/, '');
  const radix = /^0x/i.test(digits) ? 16 : digits.startsWith('0') ? 8 : 10;
  const n = sign * Number.parseInt(digits, radix);
  return n >= -2147483648 && n <= 2147483647 ? n : undefined;
}

export function declaredStorage(cfg: Config, limits?: Profile['limits']) {
  const declarations = [];
  for (const [section, prefix, count, mediaKey] of [
    [hard, 'hdd', limits?.hdd ?? 88, 'fn'],
    [optical, 'fdd', limits?.floppy ?? 8, 'fn'],
    [optical, 'cdrom', limits?.optical ?? 88, 'image_path'],
    [removable, 'zip', limits?.removable ?? 88, 'image_path'],
    [removable, 'rdisk', limits?.removable ?? 88, 'image_path'],
    [removable, 'mo', limits?.mo ?? 88, 'image_path'],
    ['USB flash drives', 'usb_flash', limits?.usbFlash ?? 24, 'fn'],
  ] as const) {
    for (let i = 0; i < count; i++) {
      const key = slot(prefix, i);
      const entry = cfg.get(section, `${key}_parameters`);
      const model = cfg.get(section, `${key}_type`);
      const mediaReference = !!cfg.get(section, `${key}_${mediaKey}`);
      if (entry || model || mediaReference) {
        const tuple = entry?.value.split(',').map((part) => part.trim());
        declarations.push({
          slot: key,
          type: model ? safeId(model.value) : undefined,
          parameters:
            tuple &&
            tuple.length <= 5 &&
            tuple.every((part) => /^[-+]?\d{1,10}$/.test(part) || safeId(part))
              ? tuple
              : undefined,
          mediaReference,
          line: entry?.line ?? model?.line,
        });
      }
    }
  }
  return declarations;
}
