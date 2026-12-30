import { resolved, safeId } from './config.js';
import type { Config, Field } from './config.js';
import type { DriveModel, Named, Profile } from './profile.js';

type Address =
  | { kind: 'ide'; channel: number; device: number }
  | { kind: 'scsi'; bus: number; target: number }
  | { kind: 'legacy'; unit: number }
  | { kind: 'mke'; channel: number };
type Geometry = { cylinders: number; heads: number; sectorsPerTrack: number };

export interface Drive {
  kind: 'hdd' | 'floppy' | 'optical' | 'zip' | 'mo' | 'removable';
  slot: number;
  state: 'configured' | 'disabled' | 'unknown';
  model?: Field<Named>;
  bus?: Field<string>;
  address?: Field<Address>;
  geometry?: Field<Geometry>;
  configuredGeometry?: Geometry;
  nominalBytes?: Field<number>;
  speedMultiplier?: Field<number>;
  audio?: boolean;
  writeProtected?: boolean;
  media: 'referenced' | 'none' | 'inactive' | 'unknown';
}

const hard = 'Hard disks',
  optical = 'Floppy and CD-ROM drives',
  removable = 'Other removable devices';
const geometryLimits = {
  mfm: [26, 15, 2047],
  xta: [63, 16, 1023],
  esdi: [99, 16, 266305],
  ide: [255, 255, 266305],
  atapi: [255, 255, 266305],
  scsi: [255, 255, 266305],
} as const;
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
  if (bus === 'ide' || bus === 'atapi' || bus === 'scsi') {
    const key = `${prefix}_${bus === 'scsi' ? 'scsi_location' : 'ide_channel'}`;
    const input = cfg.get(section, key);
    if (input) {
      const match = (bus === 'scsi' ? /^(\d):\s*(\d{1,2})$/ : /^(\d):\s*(\d)$/).exec(
        input.value.trim(),
      );
      if (!match) {
        cfg.note('malformed_drive_address', input.line, key);
        return { value: null, resolution: 'unknown', line: input.line };
      }
      const a = Number(match[1]),
        b = Number(match[2]);
      if (bus !== 'scsi')
        return resolved(
          { kind: 'ide', channel: a & 3, device: b & 1 },
          a > 3 || b > 1 ? 'derived' : 'explicit',
          input.line,
        );
      if (a < 9)
        return resolved(
          { kind: 'scsi', bus: a, target: b & 15 },
          b > 15 ? 'derived' : 'explicit',
          input.line,
        );
    }
    if (bus === 'scsi') {
      const legacy = cfg.int(section, `${prefix}_scsi_id`, defaultTarget, version);
      if (legacy.value === null || legacy.value < 0)
        return { value: null, resolution: 'unknown', line: legacy.line };
      return resolved(
        { kind: 'scsi', bus: 0, target: Math.min(15, legacy.value) },
        legacy.line || input ? 'derived' : 'defaulted',
        legacy.line ?? input?.line,
      );
    }
    // The upstream synthesized channel uses %01u; multi-digit source slots do not form a portable default.
    if (defaultChannel >> 1 > 9) {
      cfg.note('ide_default_address_unresolved', undefined, key);
      return { value: null, resolution: 'unknown' };
    }
    return resolved(
      { kind: 'ide', channel: (defaultChannel >> 1) & 3, device: defaultChannel & 1 },
      'defaulted',
    );
  }
  if (bus === 'mke') {
    const channel = cfg.int(section, `${prefix}_mke_channel`, defaultChannel & 3, version);
    return channel.value === null || channel.value < 0
      ? { value: null, resolution: 'unknown', line: channel.line }
      : resolved(
          { kind: 'mke', channel: Math.min(3, channel.value) },
          channel.value > 3 ? 'derived' : channel.resolution,
          channel.line,
        );
  }
  if (bus === 'mfm' || bus === 'xta' || bus === 'esdi') {
    const unit = cfg.int(section, `${prefix}_${bus}_channel`, defaultChannel & 1, version);
    return unit.value === null
      ? { value: null, resolution: 'unknown', line: unit.line }
      : resolved({ kind: 'legacy', unit: Number(unit.value !== 0) }, unit.resolution, unit.line);
  }
}

function model(
  models: DriveModel[],
  id: string,
  reason: 'explicit' | 'defaulted' | 'derived',
  line?: number,
): Field<Named> {
  const matched = models.find((m) => m.id === id && !m.conditions);
  return matched
    ? resolved({ id: matched.id, label: matched.label }, reason, line)
    : { value: null, resolution: 'unknown', line };
}

export function resolveStorage(cfg: Config, profile: Profile): Drive[] {
  const p = profile;
  const version = p.emulatorVersion,
    newer = version === '5.3';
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
    disk.configuredGeometry = geometry(s, h, c);
    disk.writeProtected = protection !== 0;
    const bus = match[5]!;
    if (bus === 'none') {
      disk.bus = resolved('none', 'explicit', entry.line);
      disk.state = 'disabled';
    } else if (Object.hasOwn(geometryLimits, bus)) {
      const max = geometryLimits[bus as keyof typeof geometryLimits];
      const dims = geometry(Math.min(s, max[0]), Math.min(h, max[1]), Math.min(c, max[2]));
      disk.bus = resolved(bus, 'explicit', entry.line);
      disk.geometry = resolved(
        dims,
        dims.cylinders !== c || dims.heads !== h || dims.sectorsPerTrack !== s
          ? 'derived'
          : 'explicit',
        entry.line,
      );
      disk.address = adr(cfg, p, hard, prefix, bus, i, i + 2);
      const bytes = dims.cylinders * dims.heads * dims.sectorsPerTrack * 512;
      disk.state = present && bytes > 0 ? 'configured' : 'disabled';
      if (bytes > 0) disk.nominalBytes = resolved(bytes, 'derived', entry.line);
    } else {
      cfg.note('unknown_storage_bus', entry.line, prefix);
      disk.bus = { value: null, resolution: 'unknown', line: entry.line };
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
    const canonical =
      newer && (requested === '525_2hd_ps2' || requested === '35_2hd_ps2')
        ? requested.slice(0, -4)
        : requested;
    const index = p.drives.floppy.findIndex((f) => f.id === canonical);
    const id = index > 13 ? p.drives.floppy[13]!.id : canonical;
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
      media: state === 'unknown' && path !== 'none' ? 'unknown' : path,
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
    if (!entry && !hasMedia) return;
    const match = entry ? /^(\d+)\s*,\s*(\S+)\s*$/.exec(entry.value) : null;
    let mode = entry ? Number(match?.[1]) : kind === 'optical' && i === 0 ? 1 : 0;
    const token = entry ? match?.[2] : 'none';
    const buses =
      kind === 'optical' && newer
        ? ['none', 'atapi', 'scsi', 'mitsumi', 'mke']
        : ['none', 'atapi', 'scsi'];
    const drive: Drive = {
      kind,
      slot: i + 1,
      state: 'unknown',
      media: hasMedia ? 'unknown' : 'none',
    };
    if (!token || !Number.isSafeInteger(mode) || (kind !== 'mo' && mode > 9)) {
      cfg.note('malformed_removable_parameters', entry?.line, prefix);
      return drive;
    }
    if (!buses.includes(token)) {
      cfg.note('unknown_or_unsupported_removable_bus', entry?.line, prefix);
      return drive;
    }
    drive.bus = resolved(token, entry ? 'explicit' : 'defaulted', entry?.line);
    drive.state = token === 'none' ? 'disabled' : 'configured';
    drive.media = media(section, `${prefix}_image_path`, drive.state === 'configured');
    if (drive.state === 'disabled') return drive;
    if (kind === 'optical') {
      const choice = cfg.get(section, `${prefix}_type`);
      const defaultId = newer
        ? token === 'mke'
          ? 'cr563'
          : '86cd'
        : (p.drives.optical[0]?.id ?? '');
      let id = choice?.value ?? defaultId;
      if (newer && id === 'goldstar') id = 'goldstar_r560b';
      if (newer && id === '86BOX_CD-ROM_1.00') id = '86Box_86B_CD_3.50';
      if (newer && id === 'TEAC_CD_532E_2.0A') id = 'TEAC_CD-532E_2.0A';
      if (!p.drives.optical.some((d) => d.id === id)) {
        const byName = newer ? p.drives.optical.find((d) => d.legacyId === id) : undefined;
        id = byName?.id ?? (newer ? '86cd' : defaultId);
        if (choice && !byName) cfg.note('optical_type_fallback', choice.line, prefix);
      }
      if (newer && token === 'mke' && !id.includes('cr56')) id = 'cr563_075';
      drive.model = model(
        p.drives.optical,
        id,
        choice ? (choice.value === id ? 'explicit' : 'derived') : 'defaulted',
        choice?.line,
      );
      drive.speedMultiplier = cfg.int(section, `${prefix}_speed`, 8, version);
      drive.audio = mode !== 0;
    } else {
      if (kind === 'zip' && newer) mode++;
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
  const legacyZip =
    !newer ||
    Array.from({ length: p.limits.removable }, (_, i) => i).some((i) =>
      cfg.get(removable, `${slot('zip', i)}_parameters`),
    );
  for (let i = 0; i < p.limits.removable; i++) {
    const drive = removableDrive(
      legacyZip ? 'zip' : 'removable',
      removable,
      slot(legacyZip ? 'zip' : 'rdisk', i),
      i,
    );
    if (drive) drives.push(drive);
    if (newer && legacyZip && cfg.get(removable, `${slot('rdisk', i)}_parameters`))
      cfg.note(
        'rdisk_shadowed_by_legacy_zip',
        cfg.get(removable, `${slot('rdisk', i)}_parameters`)?.line,
        slot('rdisk', i),
      );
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

export function declaredStorage(cfg: Config) {
  const declarations = [];
  for (const [section, prefix, count, mediaKey] of [
    [hard, 'hdd', 88, 'fn'],
    [optical, 'fdd', 4, 'fn'],
    [optical, 'cdrom', 8, 'image_path'],
    [removable, 'zip', 4, 'image_path'],
    [removable, 'rdisk', 4, 'image_path'],
    [removable, 'mo', 4, 'image_path'],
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
