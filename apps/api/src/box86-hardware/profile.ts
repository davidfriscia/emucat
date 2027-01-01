export const releases = {
  '4.2.1': { tag: 'v4.2.1', commit: 'f6948478adddc31b768e9a1117402e7b56623166' },
  '5.3': { tag: 'v5.3', commit: '69a7db1af627fd4b36ee08579429bfd08fdb8c1e' },
} as const;

export type Release = keyof typeof releases;
export const ruleRevision = 2;
export const generatorRevision = 1;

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
  integrated: Partial<Record<string, string>>;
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
  kind: string;
  defaultValue?: number | string;
  choices?: { label: string; value: number }[];
  range?: { min: number; max: number; step: number };
}

export interface FirmwareSet extends Named {
  files: string[];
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
  upstream: { repository: string; tag: string; commit: string };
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
  };
  machineMigrations: Record<string, { id: string; bios?: string }>;
  extraction: {
    unresolved: { source: Evidence; reason: string }[];
    conditionalEntries: number;
  };
  limitations: string[];
}
