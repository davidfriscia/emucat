export const releases = {
  '4.2.1': { tag: 'v4.2.1', commit: 'f6948478adddc31b768e9a1117402e7b56623166' },
  '5.0': { tag: 'v5.0', commit: '0b66fccf0ca8b7d80182557f770834f94a85792f' },
  '5.1': { tag: 'v5.1', commit: 'ee1c77f56b1aa0db53b659ed41fd5d61f0fc3ac6' },
  '5.2': { tag: 'v5.2', commit: '3b43627f38f8a5a5d9faa5a2640820d9be8b4663' },
  '5.3': { tag: 'v5.3', commit: '69a7db1af627fd4b36ee08579429bfd08fdb8c1e' },
  '6.0': { tag: 'v6.0', commit: '4fef696a4eead1d55a28d6ac0e5bd2864e5454da' },
  '7.0-beta': {
    tag: 'v7.0-beta',
    commit: '182f9624249c983939ee475017e8f9e63716c5da',
    prerelease: true,
  },
} as const;

export type Release = keyof typeof releases;
export const ruleRevision = 3;
export const generatorRevision = 2;

export function releaseLayout(version: Release) {
  return {
    modern: version !== '4.2.1',
    groupedVideo: version === '6.0' || version === '7.0-beta',
    betaMedia: version === '7.0-beta',
  };
}

export function supportedRelease(version: string): version is Release {
  return Object.hasOwn(releases, version);
}

export interface Evidence {
  path: string;
  line: number;
  symbol: string;
}

export interface SourceRow {
  source: Evidence;
  conditions?: string[];
}

export interface Named {
  id: string;
  label: string;
}

export interface Machine extends Named, SourceRow {
  family: Named;
  chipset: Named | null;
  init: string;
  architecture: 'x86';
  buses: string[];
  features: string[];
  availabilityFlag?: string;
  integrated: Partial<Record<string, string>>;
  firmware?: { files: string[]; source: Evidence };
  ram: { minKiB: number; maxKiB: number; stepKiB: number };
  cpu: {
    packages: string[];
    blocked: string[] | null;
    minBusHz: number;
    maxBusHz: number;
    minMillivolts: number;
    maxMillivolts: number;
    minMultiplier: number;
    maxMultiplier: number;
  };
}

export interface CpuSelection extends SourceRow {
  label: string;
  type: string;
  clockHz: number;
  multiplier: number;
  millivolts: number;
  cyrixId: number;
  flags: string[];
  fpuTable: string;
}

export interface CpuFamily extends Named, SourceRow {
  manufacturer: string;
  packages: string[];
  selections: CpuSelection[];
}

export interface Option {
  key: string;
  label?: string;
  kind: string;
  defaultValue?: number | string;
  choices?: { label: string; value: number }[];
  range?: { min: number; max: number; step: number };
  conditions?: string[];
}

export interface FirmwareSet extends Named {
  files: string[];
  selector?: string;
  conditions?: string[];
}

export interface Device extends Named, SourceRow {
  symbol?: string;
  flags?: string[];
  availabilityCallback?: boolean;
  modelCode?: string;
  schema?: string;
  firmwarePath?: string;
}

export const deviceCategories = [
  'video',
  'sound',
  'network',
  'hdc',
  'scsi',
  'fdc',
  'opticalInterface',
  'mouse',
  'keyboard',
  'parallel',
  'serialAttachment',
  'mcaMemory',
  'pcmcia',
  'usbController',
  'usbHub',
  'usbStorage',
  'isaMemory',
  'isaRtc',
  'isaRom',
] as const;
export type DeviceCategory = (typeof deviceCategories)[number];

export interface DriveModel extends Named, SourceRow {
  bus?: string;
  legacyId?: string;
  ratedSpeed?: number;
  flags?: string[];
}

export interface Profile {
  formatVersion: 1;
  emulatorVersion: Release;
  upstream: { repository: string; tag: string; commit: string; prerelease: boolean };
  generatorRevision: number;
  ruleRevision: number;
  buildAssumptions: string[];
  limits: {
    hdd: number;
    optical: number;
    floppy: number;
    removable: number;
    mo: number;
    network: number;
    serial: number;
    parallel: number;
    hdc: number;
    scsi: number;
    video: number;
    usbFlash: number;
  };
  machines: Machine[];
  cpuFamilies: CpuFamily[];
  fpuTables: Record<string, Named[]>;
  devices: Partial<Record<DeviceCategory, Device[]>>;
  integratedDevices: Device[];
  schemas: Record<string, { source: Evidence; options: Option[]; firmware?: FirmwareSet[] }>;
  drives: {
    floppy: DriveModel[];
    optical: DriveModel[];
    mo: DriveModel[];
    removable: DriveModel[];
    hddPreset: DriveModel[];
  };
  machineMigrations: Record<string, { id: string; bios?: string }>;
  videoMigrations: Record<string, { id: string; bios?: string }>;
  biosMigrations: Record<string, Record<string, string>>;
  machineTypes: Named[];
  extraction: {
    unresolved: { source: Evidence; reason: string }[];
    conditionalEntries: number;
    registryRows: Partial<
      Record<DeviceCategory, { recognized: number; unresolved: number; conditional: number }>
    >;
  };
  limitations: string[];
}
