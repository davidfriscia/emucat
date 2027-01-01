import { resolved, safeId } from './config.js';
import type { Config, Field } from './config.js';
import type { Evidence, Machine, Named, Profile } from './profile.js';

interface Processor {
  family: Named | null;
  familyId: string | null;
  manufacturer?: string;
  selectionLabel?: string;
  type?: string;
  clockHz?: number;
  multiplier?: number;
  nominalBusHz?: number;
  capabilities?: string[];
  fpu: Field<Named>;
  declaredFpuId?: string | null;
  evidence?: Evidence;
  conditions?: string[];
}

export function resolveCpu(cfg: Config, p: Profile, machine?: Machine): Field<Processor> {
  const section = 'Machine';
  const familyEntry = cfg.get(section, 'cpu_family');
  const speed = cfg.int(section, 'cpu_speed', 0, p.emulatorVersion);
  const multi = cfg.double(section, 'cpu_multi', 0);
  const fpuEntry = cfg.get(section, 'fpu_type');
  if (!familyEntry && speed.line === undefined && multi.line === undefined && !fpuEntry)
    return { value: null, resolution: 'unknown' };

  const id = familyEntry?.value;
  const deskpro =
    machine?.init === 'machine_at_deskpro386_init' || machine?.id === 'deskpro386_05_1988';
  // This legacy family name identifies the same tuple in a board-specific table.
  const canonical = id === 'i386dx' && deskpro ? 'i386dx_deskpro386' : id;
  const matches = p.cpuFamilies.filter((family) => family.id === canonical);
  const candidates = matches.flatMap((family) =>
    family.selections.filter(
      (cpu) =>
        speed.resolution === 'explicit' &&
        multi.resolution === 'explicit' &&
        cpu.clockHz === speed.value &&
        cpu.multiplier === multi.value,
    ),
  );
  const cpu = candidates.length === 1 ? candidates[0] : undefined;
  const family = matches.length === 1 ? matches[0] : undefined;
  if (familyEntry && !family)
    cfg.note('unknown_or_ambiguous_cpu_family', familyEntry.line, 'cpu_family');
  if (family && !cpu) cfg.note('unresolved_cpu_tuple', familyEntry?.line, 'processor');
  const clockHz = speed.resolution === 'explicit' ? (speed.value ?? undefined) : undefined;
  const multiplier = multi.resolution === 'explicit' ? (multi.value ?? undefined) : undefined;
  const options = cpu ? p.fpuTables[cpu.fpuTable] : undefined;
  const fpu = fpuEntry
    ? Object.values(p.fpuTables)
        .flat()
        .find((option) => option.id === fpuEntry.value)
    : (options?.find((option) => option.id === 'none') ??
      (options?.length === 1 ? options[0] : undefined));
  if (fpuEntry && !fpu) cfg.note('unresolved_fpu_selector', fpuEntry.line, 'fpu_type');
  return resolved(
    {
      family: family ? { id: family.id, label: family.label } : null,
      familyId: id ? safeId(id) : null,
      manufacturer: family?.manufacturer,
      selectionLabel: cpu?.label,
      type: cpu?.type,
      clockHz,
      multiplier,
      nominalBusHz:
        clockHz !== undefined &&
        multiplier &&
        Number.isSafeInteger(Math.trunc(clockHz / multiplier))
          ? Math.trunc(clockHz / multiplier)
          : undefined,
      capabilities: cpu?.flags,
      fpu: fpu
        ? resolved(fpu, fpuEntry ? 'explicit' : 'defaulted', fpuEntry?.line)
        : { value: null, resolution: 'unknown', line: fpuEntry?.line },
      declaredFpuId: fpuEntry ? safeId(fpuEntry.value) : undefined,
      evidence: cpu?.source ?? family?.source,
      conditions: cpu?.conditions ?? family?.conditions,
    },
    cpu || canonical !== id
      ? 'derived'
      : family || clockHz !== undefined || multiplier !== undefined
        ? 'explicit'
        : 'unknown',
    familyEntry?.line,
  );
}
