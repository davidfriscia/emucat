import { releases, supportedRelease } from '../../src/box86-hardware/profile.js';
import type { Machine, Profile } from '../../src/box86-hardware/profile.js';
import { loadProfile } from '../../src/box86-hardware/profiles.js';

type Coverage = 'available' | 'notApplicable' | 'unresolved';
const properties = [
  'identifier',
  'displayName',
  'type',
  'family',
  'chipset',
  'buses',
  'cpuFamily',
  'memory',
  'integratedGraphics',
  'integratedAudio',
  'integratedStorage',
  'otherIntegrated',
  'firmware',
] as const;
type Property = (typeof properties)[number];

function evidence(p: Profile, machine: Machine): Record<Property, Coverage> {
  const resolved = (value: unknown): Coverage => (value ? 'available' : 'unresolved');
  const bySymbol = new Map(p.integratedDevices.map((device) => [device.symbol, device]));
  const integrated = (categories: string[], flags: string[]): Coverage => {
    const pointers = categories.map((category) => machine.integrated[category]).filter(Boolean);
    const indicated = flags.some((flag) => machine.features.includes(flag));
    if (pointers.length) return resolved(pointers.every((symbol) => bySymbol.has(symbol)));
    return indicated ? 'unresolved' : 'notApplicable';
  };
  const board = bySymbol.get(machine.integrated.board);
  const schema = board?.schema ? p.schemas[board.schema] : undefined;
  return {
    identifier: resolved(machine.id),
    displayName: resolved(machine.label),
    type: resolved(p.machineTypes.some((type) => type.id === machine.family.id)),
    family: resolved(machine.family.label !== machine.family.id),
    chipset:
      machine.chipset?.id === 'MACHINE_CHIPSET_NONE'
        ? 'notApplicable'
        : resolved(machine.chipset && machine.chipset.label !== machine.chipset.id),
    buses: resolved(Array.isArray(machine.buses)),
    cpuFamily: resolved(
      p.cpuFamilies.some((family) =>
        family.packages.some((pkg) => machine.cpu.packages.includes(pkg)),
      ),
    ),
    memory: resolved(machine.ram.maxKiB > 0 && machine.ram.stepKiB > 0),
    integratedGraphics: integrated(
      ['video'],
      ['MACHINE_VIDEO', 'MACHINE_VIDEO_ONLY', 'MACHINE_VIDEO_EXT'],
    ),
    integratedAudio: integrated(['sound'], ['MACHINE_SOUND', 'MACHINE_SOUND_FIXED']),
    integratedStorage: integrated(
      ['storage', 'floppyController'],
      [
        'MACHINE_FDC',
        'MACHINE_MFM',
        'MACHINE_XTA',
        'MACHINE_ESDI',
        'MACHINE_IDE_PRI',
        'MACHINE_IDE_SEC',
        'MACHINE_IDE_TER',
        'MACHINE_IDE_QUA',
        'MACHINE_SCSI',
      ],
    ),
    otherIntegrated: integrated(
      ['keyboard', 'keyboardController', 'superIo', 'network', 'pcmcia', 'rtc'],
      [
        'MACHINE_KEYBOARD',
        'MACHINE_MOUSE',
        'MACHINE_NIC_PRI',
        'MACHINE_NIC_SEC',
        'MACHINE_UART_PRI',
        'MACHINE_USB',
      ],
    ),
    firmware: resolved(
      machine.firmware?.files.length || schema?.firmware?.some((set) => set.files.length),
    ),
  };
}

function csv(value: string | number) {
  return typeof value === 'number' ? String(value) : `"${value.replaceAll('"', '""')}"`;
}

const rows: (string | number)[][] = [
  [
    'version',
    'machineType',
    'label',
    'definitions',
    'guarded',
    ...properties.flatMap((property) =>
      ['available', 'notApplicable', 'unresolved'].map((state) => `${property}_${state}`),
    ),
  ],
];
for (const version of Object.keys(releases).filter(supportedRelease)) {
  const p = loadProfile(version)!.profile;
  for (const type of [{ id: '*', label: 'All definitions' }, ...p.machineTypes]) {
    const matching =
      type.id === '*' ? p.machines : p.machines.filter((machine) => machine.family.id === type.id);
    const records = matching.map((machine) => evidence(p, machine));
    rows.push([
      version,
      type.id,
      type.label,
      matching.length,
      matching.filter((machine) => machine.conditions).length,
      ...properties.flatMap((property) =>
        (['available', 'notApplicable', 'unresolved'] as const).map(
          (state) => records.filter((record) => record[property] === state).length,
        ),
      ),
    ]);
  }
}
process.stdout.write(`${rows.map((row) => row.map(csv).join(',')).join('\n')}\n`);
