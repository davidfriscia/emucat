import { Config, resolved } from './config.js';
import type { Field } from './config.js';
import { resolveCpu } from './cpu.js';
import {
  biosSelection,
  declaredSelectors,
  deviceOptionSection,
  resolveDevices,
} from './devices.js';
import type { Evidence, FirmwareSet, Machine, Named, Profile } from './profile.js';
import { declaredStorage, resolveStorage } from './storage.js';

type System = {
  id: string;
  label: string;
  family: Named;
  architecture: 'x86';
  chipset: Named | null;
  buses: string[];
  integrated: { category: string; device: Named | null; evidence?: Evidence }[];
  evidence: Evidence;
};

function systemSummary(cfg: Config, p: Profile): { machine?: Machine; system: Field<System> } {
  const input = cfg.get('Machine', 'machine');
  const migration =
    input && Object.hasOwn(p.machineMigrations, input.value)
      ? p.machineMigrations[input.value]
      : undefined;
  const requested = migration?.id ?? input?.value;
  const machine =
    requested === undefined ? p.machines[0] : p.machines.find((m) => m.id === requested);
  if (!machine || machine.conditions) {
    // Both releases use table row zero for an unknown name; do not make that look like the declared VM.
    cfg.note(machine ? 'machine_build_condition' : 'unknown_machine_id', input?.line, 'machine');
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
        integrated: Object.entries(machine.integrated)
          .filter(([category]) => category !== 'board')
          .map(([category, symbol]) => {
            const device = p.integratedDevices.find((d) => d.symbol === symbol && !d.conditions);
            return {
              category,
              device: device ? { id: device.id, label: device.label } : null,
              evidence: device?.source ?? machine.source,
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
  const inputIsValid = field.value !== null && field.value >= 0;
  const requested = inputIsValid ? field.value! : null;
  if (!inputIsValid) cfg.note('ram_out_of_range', field.line, 'mem_size');
  const configuredBytes: Field<number> =
    field.line !== undefined && requested !== null && field.resolution === 'explicit'
      ? resolved(requested * 1024, 'explicit', field.line)
      : { value: null, resolution: 'unknown', line: field.line };
  const ram = machine?.ram;
  const maxKiB = ram ? Math.min(ram.maxKiB, 3145728) : null;
  const result = maxKiB !== null && requested !== null ? Math.min(requested, maxKiB) : null;
  return {
    configuredBytes,
    loaderBytes:
      result === null
        ? { value: null, resolution: 'unknown' as const, line: field.line }
        : resolved(result * 1024, result !== requested ? 'derived' : field.resolution, field.line),
    constraints: ram
      ? { minBytes: ram.minKiB * 1024, maxBytes: maxKiB! * 1024, stepBytes: ram.stepKiB * 1024 }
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
  status: 'expected' | 'unknown';
} {
  if (!machine) return { status: 'unknown' };
  const board = p.integratedDevices.find(
    (d) => d.symbol === machine.integrated.board && !d.conditions,
  );
  const input = cfg.get('Machine', 'machine');
  const migrated =
    input && Object.hasOwn(p.machineMigrations, input.value)
      ? p.machineMigrations[input.value]?.bios
      : undefined;
  const newer = p.emulatorVersion === '5.3';
  if (board) {
    const { bios, firmware } = biosSelection(
      cfg,
      p,
      board,
      deviceOptionSection(cfg, board),
      migrated,
    );
    if (bios || firmware)
      return {
        status: firmware ? 'expected' : 'unknown',
        bios,
        candidates: firmware,
        evidence: board.source,
      };
  }
  if (migrated) return { status: 'unknown', bios: resolved(migrated, 'derived') };
  const known: Record<string, { files: string[]; evidence: Evidence }> = {
    ...(!newer
      ? {
          ibmpc: {
            files: ['roms/machines/ibmpc/BIOS_5150_24APR81_U33.BIN'],
            evidence: { path: 'src/machine/m_xt.c', line: 40, symbol: 'machine_pc_init' },
          },
          ibmat: {
            files: ['roms/machines/ibmat/62x0820.u27', 'roms/machines/ibmat/62x0821.u47'],
            evidence: { path: 'src/machine/m_at.c', line: 153, symbol: 'machine_at_ibm_init' },
          },
        }
      : {}),
    p55t2p4: {
      files: ['roms/machines/p55t2p4/0207_j2.bin'],
      evidence: {
        path: 'src/machine/m_at_socket7.c',
        line: newer ? 79 : 117,
        symbol: 'machine_at_p55t2p4_init',
      },
    },
  };
  const requirement = Object.hasOwn(known, machine.id) ? known[machine.id] : undefined;
  return requirement
    ? {
        status: 'expected',
        candidates: [{ id: 'system-bios', label: 'System BIOS', files: requirement.files }],
        evidence: requirement.evidence,
      }
    : { status: 'unknown' };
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
  const cfg = new Config(text);
  const declared = { selectors: declaredSelectors(cfg), storage: declaredStorage(cfg) };
  if (!matched) {
    cfg.note('unsupported_emulator_version');
    return {
      profile: { status: 'unsupported', declaredVersion: version } satisfies ProfileMatch,
      level: 'declared' as const,
      declared,
      hardware: null,
      diagnostics: cfg.diagnostics,
    };
  }
  const p = matched.profile;
  const { machine, system } = systemSummary(cfg, p);
  const hardware = {
    system,
    processor: resolveCpu(cfg, p, machine),
    memory: memorySummary(cfg, p, machine),
    ...resolveDevices(cfg, p, machine),
    drives: resolveStorage(cfg, p),
    firmware: boardFirmware(cfg, p, machine),
  };
  return {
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
