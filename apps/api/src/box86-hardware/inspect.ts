import { Config, resolved } from './config.js';
import type { Field } from './config.js';
import { resolveCpu } from './cpu.js';
import {
  biosSelection,
  declaredSelectors,
  describeOptions,
  deviceOptionSection,
  resolveDevices,
} from './devices.js';
import type { ConfigurationDetails } from './devices.js';
import type { Evidence, FirmwareSet, Machine, Named, Profile } from './profile.js';
import { loadProfile } from './profiles.js';
import { declaredStorage, resolveStorage } from './storage.js';

type System = {
  id: string;
  label: string;
  family: Named;
  architecture: 'x86';
  chipset: Named | null;
  buses: string[];
  features: string[];
  conditions?: string[];
  cpuPackages: string[];
  integrated: {
    category: string;
    device: Named | null;
    evidence?: Evidence;
    configuration?: ConfigurationDetails;
  }[];
  evidence: Evidence;
};

function systemSummary(cfg: Config, p: Profile): { machine?: Machine; system: Field<System> } {
  const input = cfg.get('Machine', 'machine');
  const migration =
    input &&
    !p.machines.some((m) => m.id === input.value) &&
    Object.hasOwn(p.machineMigrations, input.value)
      ? p.machineMigrations[input.value]
      : undefined;
  const requested = migration?.id ?? input?.value;
  const machine =
    requested === undefined ? p.machines[0] : p.machines.find((m) => m.id === requested);
  if (!machine) {
    // Both releases use table row zero for an unknown name; do not make that look like the declared VM.
    cfg.note('unknown_machine_id', input?.line, 'machine');
    return { system: { value: null, resolution: 'unknown', line: input?.line } };
  }
  if (migration) cfg.note('machine_migrated', input?.line, 'machine');
  return {
    machine,
    system: resolved(
      {
        id: machine.id,
        label: machine.label,
        family: machine.family,
        architecture: machine.architecture,
        chipset: machine.chipset,
        buses: machine.buses.map((b) => b.replace(/^MACHINE_BUS_/, '')),
        features: machine.features,
        conditions: machine.conditions,
        cpuPackages: machine.cpu.packages,
        integrated: Object.entries(machine.integrated)
          .filter(([category]) => category !== 'board')
          .map(([category, symbol]) => {
            const device = p.integratedDevices.find((d) => d.symbol === symbol);
            const section = device ? deviceOptionSection(cfg, device) : undefined;
            return {
              category,
              device: device ? { id: device.id, label: device.label } : null,
              evidence: device?.source ?? machine.source,
              configuration:
                device && section && cfg.hasSection(section)
                  ? describeOptions(cfg, p, device, section)
                  : undefined,
            };
          }),
        evidence: machine.source,
      },
      migration ? 'derived' : input ? 'explicit' : 'defaulted',
      input?.line,
    ),
  };
}

function memorySummary(cfg: Config, profile: Profile, machine?: Machine) {
  const field = cfg.int('Machine', 'mem_size', 64, profile.emulatorVersion);
  const inputIsValid = field.value !== null && field.resolution !== 'derived';
  const requested = inputIsValid ? field.value! : null;
  const configuredBytes: Field<number> =
    field.line !== undefined && requested !== null && field.resolution === 'explicit'
      ? resolved(requested * 1024, 'explicit', field.line)
      : { value: null, resolution: 'unknown', line: field.line };
  const ram = machine?.ram;
  return {
    configuredBytes,
    bytes:
      requested === null
        ? { value: null, resolution: 'unknown' as const, line: field.line }
        : resolved(requested * 1024, field.resolution, field.line),
    constraints: ram
      ? { minBytes: ram.minKiB * 1024, maxBytes: ram.maxKiB * 1024, stepBytes: ram.stepKiB * 1024 }
      : null,
  };
}

function boardFirmware(
  cfg: Config,
  p: Profile,
  machine?: Machine,
): {
  bios?: Field<string>;
  candidates?: FirmwareSet[];
  evidence?: Evidence;
  configuration?: ConfigurationDetails;
  status: 'expected' | 'unknown';
} {
  if (!machine) return { status: 'unknown' };
  const board = p.integratedDevices.find((d) => d.symbol === machine.integrated.board);
  const input = cfg.get('Machine', 'machine');
  const migrated =
    input && input.value !== machine.id && Object.hasOwn(p.machineMigrations, input.value)
      ? p.machineMigrations[input.value]?.bios
      : undefined;
  if (board) {
    const section = deviceOptionSection(cfg, board);
    const { bios, firmware } = biosSelection(cfg, p, board, section, migrated);
    const configuration = describeOptions(cfg, p, board, section, bios);
    if (bios || firmware || configuration)
      return {
        status: firmware?.some((set) => set.files.length) ? 'expected' : 'unknown',
        bios,
        candidates: firmware,
        evidence: board.source,
        configuration,
      };
  }
  if (migrated) return { status: 'unknown', bios: resolved(migrated, 'derived') };
  if (machine.firmware)
    return {
      status: 'expected',
      candidates: [{ id: 'system-bios', label: 'System BIOS', files: machine.firmware.files }],
      evidence: machine.firmware.source,
    };
  return { status: 'unknown' };
}

export type ProfileMatch =
  | { status: 'unsupported'; declaredVersion: string }
  | {
      status: 'versionMatched' | 'verified';
      declaredVersion: string;
      source: Profile['upstream'];
      formatVersion: number;
      generatorRevision: number;
      ruleRevision: number;
      sha256: string;
    };

export interface MatchedProfile {
  profile: Profile;
  sha256: string;
}

// Profile bytes/identity are supplied by the caller; this interpreter performs no I/O.
export function inspectConfig(text: string, version: string, matched?: MatchedProfile) {
  if (matched && matched.profile.emulatorVersion !== version)
    throw new Error('The profile does not match the explicitly declared emulator version.');
  const cfg = new Config(text, matched?.profile.emulatorVersion !== '7.0-beta');
  const declared = {
    selectors: declaredSelectors(cfg),
    storage: declaredStorage(cfg, matched?.profile.limits),
  };
  if (!matched) {
    cfg.note('unsupported_emulator_version');
    return {
      documentVersion: 1 as const,
      profile: { status: 'unsupported', declaredVersion: version } satisfies ProfileMatch,
      level: 'declared' as const,
      declared,
      hardware: null,
      diagnostics: cfg.diagnostics,
    };
  }
  const p = matched.profile;
  const { machine, system } = systemSummary(cfg, p);
  const v = p.emulatorVersion;
  const { configuration: boardConfiguration, ...firmware } = boardFirmware(cfg, p, machine);
  const hardware = {
    system,
    processor: resolveCpu(cfg, p, machine),
    memory: memorySummary(cfg, p, machine),
    boardConfiguration,
    machineSettings: {
      cpuWaitStates: cfg.int('Machine', 'cpu_waitstates', 0, v),
      pitMode: cfg.int('Machine', 'pit_mode', -1, v),
      softwareFpu: cfg.flag('Machine', 'fpu_softfloat', false, v),
      dynamicRecompiler: cfg.flag('Machine', 'cpu_use_dynarec', false, v),
    },
    ...resolveDevices(cfg, p, machine),
    drives: resolveStorage(cfg, p),
    firmware,
  };
  return {
    documentVersion: 1 as const,
    profile: {
      status: 'versionMatched',
      declaredVersion: version,
      source: p.upstream,
      formatVersion: p.formatVersion,
      generatorRevision: p.generatorRevision,
      ruleRevision: p.ruleRevision,
      sha256: matched.sha256,
    } satisfies ProfileMatch,
    level: 'staticallyResolved' as const,
    declared,
    hardware,
    diagnostics: cfg.diagnostics,
  };
}

/** Describe CFG text using only bundled knowledge for the exact declared release. This does not acquire or modify data. */
export function describe86BoxHardware(content: string, version: string): HardwareDescription {
  return structuredClone(inspectConfig(content, version, loadProfile(version)));
}

export type HardwareDescription = ReturnType<typeof inspectConfig>;
