import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { generatorRevision, releases, ruleRevision } from '../../src/box86-hardware/profile.js';
import type {
  CpuFamily,
  CpuSelection,
  Device,
  DeviceCategory,
  DriveModel,
  Evidence,
  Machine,
  Named,
  Option,
  Profile,
  Release,
} from '../../src/box86-hardware/profile.js';
import { fields, flagNames, list, literal, macros, number, Source } from './c-initializers.js';
import type { Fragment } from './c-initializers.js';

const registry: Partial<Record<DeviceCategory, [string, string]>> = {
  video: ['src/video/vid_table.c', 'video_cards'],
  sound: ['src/sound/sound.c', 'sound_cards'],
  network: ['src/network/network.c', 'net_cards'],
  hdc: ['src/disk/hdc.c', 'controllers'],
  scsi: ['src/scsi/scsi.c', 'scsi_cards'],
  fdc: ['src/floppy/fdc.c', 'fdc_cards'],
  opticalInterface: ['src/cdrom/cdrom.c', 'controllers'],
  mouse: ['src/device/mouse.c', 'mouse_devices'],
  isaMemory: ['src/device/isamem.c', 'boards'],
  isaRtc: ['src/device/isartc.c', 'boards'],
};

const machPath = 'src/machine/machine_table.c';
const cpuPath = 'src/cpu/cpu_table.c';
const configPath = 'src/config.c';
const include = 'src/include/86box/';

const get = (row: Map<string, Fragment>, name: string) => row.get(name)?.text;
const str = (row: Map<string, Fragment>, name: string) => literal(get(row, name));
const parts = (row: Map<string, Fragment>, name: string) =>
  row.get(name) ? list(row.get(name)!) : [];
const symbolName = (text?: string) => text?.match(/^&?([A-Za-z_]\w*)$/)?.[1];
const absent = (text?: string) => !text || text === 'NULL' || text === '0';

interface Definition {
  source: Source;
  body: Fragment;
  internal: boolean;
}

export function generateProfile(root: string, version: Release): Profile {
  const { tag, commit } = releases[version];
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trimEnd();
  if (git('rev-parse', 'HEAD') !== commit || git('rev-parse', '--show-prefix') !== '') {
    throw new Error(`Expected the root of a local 86Box checkout at ${tag} (${commit}).`);
  }
  // Use only tracked paths and normalize Git's optional Windows checkout line endings.
  const paths = git('ls-tree', '-r', '--name-only', commit, '--', 'src').split('\n');
  if (git('status', '--porcelain', '--untracked-files=no', '--', 'src')) {
    throw new Error('Tracked 86Box source files must be clean.');
  }
  const raw = new Map<string, string>();
  const source = new Map<string, Source>();
  const read = (path: string) => {
    let text = raw.get(path);
    if (text === undefined) {
      text = readFileSync(join(root, path), 'utf8').replace(/\r\n/g, '\n');
      raw.set(path, text);
    }
    return text;
  };
  const file = (path: string) => {
    let result = source.get(path);
    if (!result) {
      result = new Source(path, read(path));
      source.set(path, result);
    }
    return result;
  };
  const array = (path: string, name: string) => {
    const result = file(path).array(name);
    if (!result) throw new Error(`Missing upstream initializer ${path}:${name}`);
    return result;
  };
  const unresolved: Profile['extraction']['unresolved'] = [];
  const issue = (at: Evidence, reason: string) => unresolved.push({ source: at, reason });
  let conditionalEntries = 0;
  function origin(src: Source, row: Fragment, symbol: string) {
    const conditions = src.conditions(row.offset);
    if (conditions) conditionalEntries++;
    return { source: src.evidence(row.offset, symbol), conditions };
  }

  const symbols = new Map<string, Definition[]>();
  const schemaDefinitions = new Map<string, Source[]>();
  for (const path of paths.filter((p) => p.endsWith('.c'))) {
    const text = read(path);
    if (!/\b(?:device_t|lpt_device_t|device_config_t)\s+\w+\s*(?:\[[^\]]*\])?\s*=\s*\{/.test(text))
      continue;
    const src = file(path);
    for (const match of src.code.matchAll(
      /^(?:[ \t]*)(static\s+)?(?:const\s+)?(?:device_t|lpt_device_t)\s+(\w+)\s*=\s*\{/gm,
    )) {
      const definitions = symbols.get(match[2]!) ?? [];
      definitions.push({
        source: src,
        body: src.group(match.index + match[0].length - 1),
        internal: !!match[1],
      });
      symbols.set(match[2]!, definitions);
    }
    for (const match of src.code.matchAll(/\bdevice_config_t\s+(\w+)\s*\[[^\]\n]*\]\s*=\s*\{/g)) {
      const definitions = schemaDefinitions.get(match[1]!) ?? [];
      definitions.push(src);
      schemaDefinitions.set(match[1]!, definitions);
    }
  }

  const machineMacros = macros(read(`${include}machine.h`), 'MACHINE_');
  const familyLabels = labels('machine_types');
  const chipsetLabels = labels('machine_chipsets');
  function labels(name: string) {
    return new Map(
      array(machPath, name).flatMap((row) => {
        const [label, id] = list(row);
        const value = literal(label?.text);
        if (!id || !value) {
          issue(file(machPath).evidence(row.offset, name), 'Unsupported machine label initializer');
          return [];
        }
        return [[id.text, value] as const];
      }),
    );
  }

  const machines: Machine[] = [];
  const onboard = new Set<string>();
  for (const row of array(machPath, 'machines')) {
    const f = fields(row);
    if (absent(get(f, 'init')) && absent(get(f, 'internal_name')) && f.size > 0) continue;
    const id = str(f, 'internal_name');
    const evidence = origin(file(machPath), row, `machines${id ? `:${id}` : ''}`);
    const label = str(f, 'name');
    const init = symbolName(get(f, 'init'));
    const family = get(f, 'type');
    const chipset = get(f, 'chipset');
    const buses = flagNames(get(f, 'bus_flags') ?? '0', machineMacros);
    const features = flagNames(get(f, 'flags') ?? '0', machineMacros);
    const ramFields = f.get('ram');
    const cpuFields = f.get('cpu');
    if (!id || !label || !init || !family || !buses || !features || !ramFields || !cpuFields) {
      issue(evidence.source, 'Unsupported machine initializer');
      continue;
    }
    const ram = fields(ramFields);
    const [minKiB, maxKiB, stepKiB] = ['min', 'max', 'step'].map((key) => number(get(ram, key)));
    const cf = fields(cpuFields);
    const packages = flagNames(get(cf, 'package') ?? '');
    const [minBusHz, maxBusHz, minMillivolts, maxMillivolts, minMultiplier, maxMultiplier] = [
      'min_bus',
      'max_bus',
      'min_voltage',
      'max_voltage',
      'min_multi',
      'max_multi',
    ].map((key) => {
      const value = get(cf, key) ?? '0';
      return number(value === 'MACHINE_MULTIPLIER_FIXED' ? machineMacros.get(value) : value);
    });
    if (
      minKiB === undefined ||
      maxKiB === undefined ||
      stepKiB === undefined ||
      !packages ||
      minBusHz === undefined ||
      maxBusHz === undefined ||
      minMillivolts === undefined ||
      maxMillivolts === undefined ||
      minMultiplier === undefined ||
      maxMultiplier === undefined
    ) {
      issue(evidence.source, 'Unsupported RAM or CPU eligibility initializer');
      continue;
    }
    const blockSource = get(cf, 'block') ?? '0';
    const blockList = /^CPU_BLOCK\(\s*(CPU_\w+(?:\s*,\s*CPU_\w+)*)\s*\)$/.exec(blockSource);
    const blocked = /^(0|NULL|CPU_BLOCK_NONE)$/.test(blockSource)
      ? []
      : blockList
        ? blockList[1]!.split(/\s*,\s*/)
        : null;
    if (!blocked) issue(evidence.source, 'Unresolved CPU blocklist expression');
    const integrated: Machine['integrated'] = {};
    for (const [category, key] of Object.entries({
      board: 'device',
      keyboardController: 'kbc_device',
      floppyController: 'fdc_device',
      superIo: 'sio_device',
      video: 'vid_device',
      sound: 'snd_device',
      network: 'net_device',
    })) {
      const part = f.get(key);
      const symbol = symbolName(part?.text);
      if (part && !absent(part.text)) {
        if (symbol && !file(machPath).conditions(part.offset)?.length) {
          integrated[category] = symbol;
          onboard.add(symbol);
        } else issue(evidence.source, `Conditional or unsupported integrated ${category} pointer`);
      }
    }
    machines.push({
      id,
      label,
      family: { id: family, label: familyLabels.get(family) ?? family },
      architecture: 'x86',
      chipset: chipset ? { id: chipset, label: chipsetLabels.get(chipset) ?? chipset } : null,
      init,
      buses,
      features,
      integrated,
      ram: { minKiB, maxKiB, stepKiB },
      cpu: {
        packages,
        blocked,
        minBusHz,
        maxBusHz,
        minMillivolts,
        maxMillivolts,
        minMultiplier,
        maxMultiplier,
      },
      ...evidence,
    });
  }

  const fpuTables: Profile['fpuTables'] = {};
  const cpu = file(cpuPath);
  for (const match of cpu.code.matchAll(/\bFPU\s+(fpus_\w+)\s*\[\]/g)) {
    const name = match[1]!;
    fpuTables[name] = array(cpuPath, name).flatMap((row) => {
      const f = fields(row);
      const id = str(f, 'internal_name'),
        label = str(f, 'name');
      if (id && label) return [{ id, label }];
      if (!absent(get(f, 'internal_name')))
        issue(cpu.evidence(row.offset, name), 'Unsupported FPU option');
      return [];
    });
  }
  const cpuFamilies: CpuFamily[] = [];
  for (const row of array(cpuPath, 'cpu_families')) {
    const f = fields(row);
    const id = str(f, 'internal_name'),
      label = str(f, 'name'),
      manufacturer = str(f, 'manufacturer');
    const packages = flagNames(get(f, 'package') ?? '0');
    const sourceRows = f.get('cpus');
    if (!sourceRows && (absent(get(f, 'package')) || /^\{\s*0\s*\}$/.test(row.text))) continue;
    const evidence = origin(cpu, row, `cpu_families${id ? `:${id}` : ''}`);
    const start = sourceRows?.text.indexOf('{') ?? -1;
    if (!sourceRows || start < 0 || !id || !label || !manufacturer || !packages) {
      issue(evidence.source, 'Unsupported CPU family initializer');
      continue;
    }
    const selections: CpuSelection[] = [];
    for (const model of list({
      text: sourceRows.text.slice(start),
      offset: sourceRows.offset + start,
    })) {
      const m = fields(model);
      const type = get(m, 'cpu_type');
      if (absent(type) && (absent(get(m, 'name')) || str(m, 'name') === '')) continue;
      const label = str(m, 'name');
      const clockHz = number(get(m, 'rspeed')),
        multiplier = number(get(m, 'multi'));
      const millivolts = number(get(m, 'voltage') ?? '0'),
        cyrixId = number(get(m, 'cyrix_id') ?? '0');
      const flags = flagNames(get(m, 'cpu_flags') ?? '0');
      const fpuTable = get(m, 'fpus');
      const source = origin(cpu, model, `cpu_families:${id}`);
      if (
        !label ||
        !type ||
        !clockHz ||
        !multiplier ||
        millivolts === undefined ||
        cyrixId === undefined ||
        !flags ||
        !fpuTable ||
        !Object.hasOwn(fpuTables, fpuTable)
      ) {
        issue(source.source, 'Unsupported CPU selection initializer');
        continue;
      }
      selections.push({
        label,
        type,
        clockHz,
        multiplier,
        millivolts,
        cyrixId,
        flags,
        fpuTable,
        ...source,
      });
    }
    cpuFamilies.push({ id, label, manufacturer, packages, selections, ...evidence });
  }

  const schemas: Profile['schemas'] = {};
  function schema(src: Source, name: string, evidence: Evidence): string | undefined {
    const definitions = schemaDefinitions.get(name) ?? [];
    const local =
      definitions.find((definition) => definition === src) ??
      (definitions.length === 1 ? definitions[0] : undefined);
    const rows = local?.array(name);
    if (!rows || !local) {
      issue(evidence, `Unresolved device schema ${name}`);
      return;
    }
    const key = `${local.path}:${name}`;
    if (Object.hasOwn(schemas, key)) return key;
    const options: Option[] = [];
    const firmware: NonNullable<Profile['schemas'][string]['firmware']> = [];
    for (const row of rows) {
      const f = fields(row);
      const type = get(f, 'type');
      if (type === 'CONFIG_END') continue;
      const id = str(f, 'name');
      if (!id || !type || local.conditions(row.offset) || type.includes('CONFIG_DEP')) {
        issue(local.evidence(row.offset, name), 'Unsupported or conditional device option');
        continue;
      }
      const choices = parts(f, 'selection').flatMap((selection) => {
        const sf = fields(selection);
        const [posLabel, posValue] = list(selection);
        const label = str(sf, 'description') ?? literal(posLabel?.text);
        if (label === '' || /^\{\s*0\s*\}$/.test(selection.text)) return [];
        const value = number(get(sf, 'value') ?? posValue?.text);
        if (label && value !== undefined) return [{ label, value }];
        issue(local.evidence(selection.offset, name), 'Unsupported selection option');
        return [];
      });
      const span = f.get('spinner');
      const sf = span ? fields(span) : new Map<string, Fragment>();
      const [min, max, step] = ['min', 'max', 'step'].map((attribute) =>
        number(get(sf, attribute)),
      );
      const range =
        min !== undefined && max !== undefined && step !== undefined
          ? { min, max, step }
          : undefined;
      const defaultValue = /^(CONFIG_BIOS|CONFIG_STRING|CONFIG_FNAME|CONFIG_SERPORT)$/.test(type)
        ? str(f, 'default_string')
        : number(get(f, 'default_int'));
      if (defaultValue === undefined && !absent(get(f, 'default_int')))
        issue(local.evidence(row.offset, name), 'Nonliteral device default');
      options.push({
        key: id,
        kind: type,
        defaultValue,
        choices: choices.length ? choices : undefined,
        range,
      });
      for (const bios of parts(f, 'bios')) {
        const bf = fields(bios);
        if (/^\{\s*(?:0|NULL)?\s*\}$/.test(bios.text)) continue;
        const id = str(bf, 'internal_name'),
          label = str(bf, 'name');
        const fileParts = parts(bf, 'files').map((part) => literal(part.text));
        if (
          id &&
          label &&
          fileParts.length &&
          !fileParts.includes(undefined) &&
          !local.conditions(bios.offset)
        ) {
          firmware.push({ id, label, files: fileParts.filter((p): p is string => !!p) });
        } else if (get(bf, 'internal_name') !== 'NULL') {
          issue(local.evidence(bios.offset, name), 'Unsupported BIOS alternative or filenames');
        }
      }
    }
    schemas[key] = {
      source: local.evidence(rows[0]?.offset ?? 0, name),
      options,
      firmware: firmware.length ? firmware : undefined,
    };
    return key;
  }

  function descriptor(
    symbol: string,
    at: Evidence,
    inFile?: Source,
    idOverride?: string,
  ): Device | undefined {
    const candidates = symbols.get(symbol) ?? [];
    const local = candidates.filter((candidate) => candidate.source === inFile);
    const candidatesInScope = local.length
      ? local
      : candidates.filter(
          (candidate) =>
            !candidate.internal &&
            !candidate.source.conditions(candidate.body.offset)?.includes('#if 0'),
        );
    const def = candidatesInScope.length === 1 ? candidatesInScope[0] : undefined;
    if (!def) {
      issue(at, `${candidates.length ? 'Ambiguous' : 'Missing'} device descriptor ${symbol}`);
      return;
    }
    const f = fields(def.body);
    const id = idOverride ?? str(f, 'internal_name'),
      label = str(f, 'name');
    const evidence = origin(def.source, def.body, symbol);
    if (!label || !id) {
      issue(evidence.source, 'Nonliteral device ID or label');
      return;
    }
    const config = get(f, 'config')?.replace(/^&(\w+)\[0\]$/, '$1');
    const availability = symbolName(get(f, 'available'));
    let firmwarePath: string | undefined;
    if (availability && availability !== 'NULL') {
      const probe = new RegExp(
        String.raw`\b${availability}\(void\)\s*\{\s*return\s+(?:\(\s*)?rom_present\((\w+)\)`,
      ).exec(def.source.code);
      if (probe) firmwarePath = literal(macros(read(def.source.path), 'ROM_').get(probe[1]!));
    }
    const flags = flagNames(get(f, 'flags') ?? '0');
    if (!flags) issue(evidence.source, 'Unsupported device flag expression');
    return {
      id,
      label,
      symbol,
      flags,
      modelCode: get(f, 'local')?.match(/^FM_YM\w+$/)?.[0],
      availabilityCallback: availability && availability !== 'NULL' ? true : undefined,
      schema: config && !absent(config) ? schema(def.source, config, evidence.source) : undefined,
      firmwarePath,
      ...evidence,
    };
  }
  const devices: Profile['devices'] = {};
  const registries = {
    ...registry,
    ...(version === '5.3'
      ? {
          keyboard: ['src/device/keyboard.c', 'keyboard_devices'],
          isaRom: ['src/device/isarom.c', 'boards'],
        }
      : {}),
    parallel: [version === '5.3' ? 'src/device/lpt.c' : 'src/lpt.c', 'lpt_devices'],
  } satisfies Partial<Record<DeviceCategory, [string, string]>>;
  for (const [category, [path, name]] of Object.entries(registries) as [
    DeviceCategory,
    [string, string],
  ][]) {
    const src = file(path);
    const rows = array(path, name);
    devices[category] = rows.flatMap((row) => {
      const symbol = /&\s*(\w+)/.exec(row.text)?.[1];
      const entry = origin(src, row, name);
      const parallelId = category === 'parallel' ? literal(list(row)[0]?.text) : undefined;
      if (!symbol) {
        if (parallelId === 'none') return [{ id: 'none', label: 'None', ...entry }];
        if (
          !/^(?:\{\s*(?:\.\w+\s*=\s*)?(?:NULL|0|"")\b|\{\s*"",\s*NULL|NULL$)/.test(row.text) &&
          !/^\{\s*(?:NULL|0)(?:\s*,[^}]*)?\s*\}$/.test(row.text)
        )
          issue(entry.source, 'Unsupported registry entry');
        return [];
      }
      const device = descriptor(symbol, entry.source, src, parallelId);
      if (!device) return [];
      const conditions = [...new Set([...(entry.conditions ?? []), ...(device.conditions ?? [])])];
      return [{ ...device, conditions: conditions.length ? conditions : undefined }];
    });
  }
  const integratedDevices = [...onboard].sort().flatMap((symbol) => {
    const d = descriptor(symbol, { path: machPath, line: 1, symbol: 'machines onboard pointers' });
    return d ? [d] : [];
  });

  function models(
    path: string,
    name: string,
    project: (row: string[], index: number) => Omit<DriveModel, 'source'> | undefined,
  ) {
    return array(path, name).flatMap((row, index) => {
      const entry = origin(file(path), row, name);
      const values = list(row).map((part) => part.text);
      const model = project(values, index);
      if (model) return [{ ...model, ...entry }];
      if (!values.includes('""') && !values.includes('NULL'))
        issue(entry.source, 'Unsupported drive model');
      return [];
    });
  }
  const named = (id: string | undefined, label: string | undefined): Named | undefined =>
    id && label ? { id, label } : undefined;
  const mo = models(`${include}mo.h`, 'mo_drive_types', (row, index) =>
    named(String(index), [literal(row[0]), literal(row[1])].filter(Boolean).join(' ')),
  );
  const optical = models(`${include}cdrom.h`, 'cdrom_drive_types', (row) => {
    const newer = version === '5.3';
    const vendor = row[0] === 'EMU_NAME' ? '86Box' : literal(row[0]);
    const part = literal(row[1])?.split('  ')[0];
    const revision =
      row[2] === 'CDV'
        ? literal(macros(read(`${include}version.h.in`), 'EMU_').get('EMU_VERSION_EX'))
        : literal(row[2])?.split(' ')[0];
    const speed = newer ? number(row[6]) : undefined;
    const model = named(
      literal(row[newer ? 3 : 4]),
      newer
        ? [vendor, part, revision, speed !== undefined && speed > 0 ? `(${speed}x)` : undefined]
            .filter(Boolean)
            .join(' ')
        : literal(row[3]),
    );
    return (
      model && {
        ...model,
        bus: row[newer ? 4 : 5],
        ratedSpeed: speed,
        legacyId:
          newer && vendor && part && revision
            ? [vendor, part.replaceAll(':', ''), revision].join('_').replaceAll(' ', '_')
            : undefined,
      }
    );
  });
  const drives = {
    floppy: models('src/floppy/fdd.c', 'drive_types', (row) => {
      const model = named(literal(row[3]), literal(row[2]));
      return model && { ...model, flags: flagNames(row[1] ?? '0') };
    }),
    optical,
    mo,
    removable:
      version === '5.3'
        ? models(`${include}rdisk.h`, 'rdisk_drive_types', (row, index) =>
            named(String(index), [literal(row[0]), literal(row[1])].filter(Boolean).join(' ')),
          )
        : ['ZIP 100', 'ZIP 250'].map((label, index) => ({
            id: String(index),
            label,
            source: { path: 'src/disk/zip.c', line: 1, symbol: 'zip_drives.is_250' },
          })),
  };
  const cfg = file(configPath);
  const machineMigrations: Profile['machineMigrations'] = {};
  if (version === '5.3') {
    for (const row of array(configPath, 'machine_migrations')) {
      const f = fields(row),
        old = str(f, 'old'),
        id = str(f, 'new');
      if (old && id) machineMigrations[old] = { id, bios: str(f, 'new_bios') };
      else if (!/^\{\s*0\s*\}$/.test(row.text))
        issue(cfg.evidence(row.offset, 'machine_migrations'), 'Unsupported migration');
    }
  } else {
    for (const match of cfg.code.matchAll(
      /!strcmp\(p, "([^"]+)"\)\)\s*\n\s*machine = machine_get_machine_from_internal_name\("([^"]+)"\);/g,
    )) {
      machineMigrations[match[1]!] = { id: match[2]! };
    }
  }
  function limit(header: string, key: string) {
    const value = number(macros(read(`${include}${header}`), key.slice(0, -1)).get(key));
    if (value === undefined || value < 1 || value > 256)
      throw new Error(`Unsupported slot limit ${header}:${key}`);
    return value;
  }
  if (!machines.length || !cpuFamilies.length || !Object.keys(machineMigrations).length)
    throw new Error('Upstream core profile extraction was empty.');
  return {
    formatVersion: 1,
    emulatorVersion: version,
    upstream: { repository: 'https://github.com/86Box/86Box', tag, commit },
    generatorRevision,
    ruleRevision,
    buildAssumptions: [
      'Stock Windows x64 release source, not a verified executable or preprocessed build.',
      'Entries under preprocessor guards are indexed but not assumed built.',
    ],
    limits: {
      hdd: limit('hdd.h', 'HDD_NUM'),
      optical: limit('cdrom.h', 'CDROM_NUM'),
      floppy: limit('fdd.h', 'FDD_NUM'),
      removable: version === '5.3' ? limit('rdisk.h', 'RDISK_NUM') : limit('zip.h', 'ZIP_NUM'),
      mo: limit('mo.h', 'MO_NUM'),
      network: limit('network.h', 'NET_CARD_MAX'),
      serial: limit('86box.h', 'SERIAL_MAX') - Number(version === '5.3'),
      parallel: limit('86box.h', 'PARALLEL_MAX'),
      hdc: version === '5.3' ? limit('hdc.h', 'HDC_MAX') : 1,
      scsi: limit('scsi.h', 'SCSI_CARD_MAX'),
    },
    machines,
    cpuFamilies,
    fpuTables,
    devices,
    integratedDevices,
    schemas,
    drives,
    machineMigrations,
    extraction: { unresolved, conditionalEntries },
    limitations: [
      'Literal designated and positional initializers only; no preprocessing or arbitrary C evaluation.',
      'Descriptor schemas are data, not runtime availability, resource assignment, or complete conditional widgets.',
      'Procedural board wiring and firmware requirements outside reviewed cases are incomplete.',
      'ROMs, disk files, build artifacts, host devices and NVR are not inputs.',
    ],
  };
}

export function canonicalProfile(profile: Profile): string {
  return `${JSON.stringify(profile)}\n`;
}
