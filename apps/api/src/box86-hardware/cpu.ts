import { resolved } from './config.js';
import type { Config, Field } from './config.js';
import type { CpuFamily, CpuSelection, Evidence, Machine, Named, Profile } from './profile.js';

const section = 'Machine';

interface Choice {
  family: CpuFamily;
  cpu: CpuSelection;
}

interface Processor {
  family: Named;
  manufacturer: string;
  selectionLabel: string;
  type: string;
  clockHz: number;
  multiplier: number;
  nominalBusHz: number;
  capabilities: string[];
  fpu: Field<Named>;
  evidence: Evidence;
}

function eligible(machine: Machine, family: CpuFamily, cpu: CpuSelection, override: number) {
  if (override > 1) return true;
  const c = machine.cpu;
  const packages = c.packages.includes('CPU_PKG_SOCKET3')
    ? [...c.packages, 'CPU_PKG_SOCKET1']
    : c.packages.includes('CPU_PKG_SLOT1')
      ? [...c.packages, 'CPU_PKG_SOCKET370', 'CPU_PKG_SOCKET8']
      : c.packages;
  if (!family.packages.some((p) => packages.includes(p))) return false;
  if (override !== 0) return true;
  if (!c.blocked || c.blocked.includes(cpu.type)) return false;
  if ((cpu.cyrixId & 0xff00) === 0x0400 && machine.init === 'machine_at_nupro592_init')
    return false;
  const bus = Math.trunc(cpu.clockHz / cpu.multiplier);
  if (
    (c.minBusHz && bus < c.minBusHz - 840907) ||
    (c.maxBusHz && bus > c.maxBusHz + 840907) ||
    (c.minMillivolts && cpu.millivolts < c.minMillivolts - 100) ||
    (c.maxMillivolts && cpu.millivolts > c.maxMillivolts + 100)
  )
    return false;
  if (cpu.flags.includes('CPU_FIXED_MULTIPLIER')) return true;
  const multi = family.packages.includes('CPU_PKG_SOCKET5_7')
    ? socket7Multiplier(cpu.multiplier, cpu.type, c.minMultiplier)
    : cpu.multiplier;
  return multi >= c.minMultiplier && (!c.maxMultiplier || multi <= c.maxMultiplier);
}

// Jumper multiplier, not the nominal CPU clock multiplier returned to callers.
function socket7Multiplier(multi: number, type: string, min: number): number {
  const winChip = type === 'CPU_WINCHIP' || type === 'CPU_WINCHIP2';
  const cyrix = type === 'CPU_Cx6x86' || type === 'CPU_Cx6x86L';
  if (multi === 1.5 && type === 'CPU_5K86' && min > 1.5) return 2;
  if (multi === 1.75) return 2.5;
  if (multi === 2) {
    if (type === 'CPU_5K86') return 3;
    if (type === 'CPU_K6_2P' || type === 'CPU_K6_3P' || (winChip && min > 2)) return 2.5;
  }
  if (multi === 7 / 3) return 5;
  if (multi === 8 / 3) return 5.5;
  if (multi === 3 && cyrix) return 1.5;
  if (multi === 10 / 3) return 2;
  if (multi === 3.5) return 1.5;
  if (multi === 4 && winChip && min >= 1.5) return 1.5;
  if (multi === 4 && cyrix) return 3;
  if (multi === 5 && winChip && min > 5) return 5.5;
  return multi === 6 ? 2 : multi;
}

export function resolveCpu(config: Config, profile: Profile, machine?: Machine): Field<Processor> {
  if (!machine) return { value: null, resolution: 'unknown' };
  const familyEntry = config.get(section, 'cpu_family');
  const speed = config.int(section, 'cpu_speed', 0, profile.emulatorVersion);
  const multi = config.double(section, 'cpu_multi', 0);
  const override = config.int(section, 'cpu_override', 0, profile.emulatorVersion);
  if (
    override.value === null ||
    (!machine.cpu.blocked && override.value === 0) ||
    (familyEntry && (speed.value === null || multi.value === null))
  ) {
    config.note('cpu_selection_unresolved', familyEntry?.line);
    return { value: null, resolution: 'unknown' };
  }
  const deskpro =
    profile.emulatorVersion === '4.2.1'
      ? machine.id === 'deskpro386' || machine.id === 'deskpro386_05_1988'
      : machine.init === 'machine_at_deskpro386_init';
  const familyId = familyEntry && deskpro ? 'i386dx_deskpro386' : familyEntry?.value;
  const candidates = profile.cpuFamilies.flatMap((family) =>
    family.selections
      .filter(
        (cpu) =>
          !family.conditions?.includes('#if 0') &&
          !cpu.conditions?.includes('#if 0') &&
          eligible(machine, family, cpu, override.value!),
      )
      .map((cpu): Choice => ({ family, cpu })),
  );
  const active = (choice: Choice) => !(choice.family.conditions || choice.cpu.conditions);
  const familyChoices = candidates.filter((choice) => choice.family.id === familyId);
  let choice: Choice | undefined;
  let exact = false;
  const wanted = familyChoices.find(
    (c) => c.cpu.clockHz === speed.value && c.cpu.multiplier === multi.value,
  );
  if (wanted) {
    choice = wanted;
    exact = true;
  } else if (familyChoices.length) {
    const ceiling = familyChoices.findIndex((c) => c.cpu.clockHz >= speed.value!);
    choice = familyChoices[ceiling === -1 ? familyChoices.length - 1 : ceiling];
  } else {
    choice = candidates[0];
  }
  if (!choice || !active(choice)) {
    config.note(choice ? 'cpu_build_condition' : 'no_eligible_cpu', familyEntry?.line);
    return { value: null, resolution: 'unknown' };
  }
  if (familyEntry && (!exact || familyId !== familyEntry.value))
    config.note(
      !familyChoices.length ? 'cpu_family_fallback' : 'cpu_tuple_resolved',
      familyEntry.line,
    );
  const { family, cpu } = choice;
  const fpuEntry = config.get(section, 'fpu_type');
  const fpus = profile.fpuTables[cpu.fpuTable] ?? [];
  const selectedFpu = fpus.find((fpu) => fpu.id === (fpuEntry?.value ?? 'none'));
  const fpu = selectedFpu ?? fpus[0];
  if (fpuEntry && !selectedFpu) config.note('fpu_fallback', fpuEntry.line);
  return resolved(
    {
      family: { id: family.id, label: family.label },
      manufacturer: family.manufacturer,
      selectionLabel: cpu.label,
      type: cpu.type,
      clockHz: cpu.clockHz,
      multiplier: cpu.multiplier,
      nominalBusHz: Math.trunc(cpu.clockHz / cpu.multiplier),
      capabilities: cpu.flags,
      fpu: fpu
        ? resolved(
            fpu,
            fpuEntry ? (selectedFpu ? 'explicit' : 'derived') : 'defaulted',
            fpuEntry?.line,
          )
        : { value: null, resolution: 'unknown' },
      evidence: cpu.source,
    },
    familyEntry ? 'derived' : 'defaulted',
    familyEntry?.line,
  );
}
