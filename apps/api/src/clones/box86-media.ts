import { entryPathProblem } from '../archives/manifest.js';

const hardDiskBuses = new Set(['mfm', 'xta', 'esdi', 'ide', 'atapi', 'scsi']);
const floppyTypes = new Set([
  '525_1dd',
  '525_2dd',
  '525_2qd',
  '525_2hd',
  '525_2hd_ps2',
  '525_2hd_dualrpm',
  '35_1dd',
  '35_2dd',
  '35_2hd',
  '35_2hd_ps2',
  '35_2hd_nec',
  '35_2hd_3mode',
  '35_2ed',
  '35_2ed_dualrpm',
]);

function firstSection(config: string, name: string) {
  // Match the exact, first section and first key, as in 86Box and the Agent.
  const entries = new Map<string, string>();
  let inside = false;
  for (const raw of config.split('\n')) {
    const line = raw.trim();
    const section = /^\[([^\]]*)]/.exec(line);
    if (section) {
      if (inside) break;
      inside = section[1] === name;
    } else if (inside && !/^[;#]/.test(line)) {
      const equals = line.indexOf('=');
      if (equals >= 0) {
        const key = line.slice(0, equals).trimEnd();
        if (!entries.has(key)) entries.set(key, line.slice(equals + 1).trim());
      }
    }
  }
  return entries;
}

type ArchivePath =
  { kind: 'internal'; key: string } | { kind: 'external' | 'absolute' | 'unresolved' };

function archivePath(configured: string, parent = ''): ArchivePath {
  const path = configured.replace(/^wp:\/\//, '').replaceAll('\\', '/');
  if (/^(?:[a-z]:\/|\/\/(?![?.]\/))/i.test(path)) return { kind: 'absolute' };
  if (path.startsWith('/') || path.startsWith('<') || path.includes(':'))
    return { kind: 'unresolved' };
  const parts = parent ? parent.split('/') : [];
  let escaped = false;
  for (const part of path.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (parts.pop() === undefined) escaped = true;
    } else if (entryPathProblem(part)) {
      return { kind: 'unresolved' };
    } else {
      parts.push(part);
    }
  }
  if (escaped) return { kind: 'external' };
  if (parts.length === 0) return { kind: 'unresolved' };
  return { kind: 'internal', key: parts.join('/').toLowerCase() };
}

export function archived86BoxHardDisks(config: string, files: ReadonlySet<string>) {
  const entries = firstSection(config, 'Hard disks');
  const problems: string[] = [];
  const disks = new Map<string, string>();
  for (let index = 1; index <= 88; ++index) {
    const drive = `hdd_${String(index).padStart(2, '0')}`;
    const configured = entries.get(`${drive}_fn`);
    const parameters = entries
      .get(`${drive}_parameters`)
      ?.split(',')
      .map((field) => field.trim());
    if (!configured || !parameters) continue;
    const geometry = parameters
      .slice(0, 3)
      .map((field) => (/^\+?\d+$/.test(field) && +field <= 0xffffffff ? +field : undefined));
    const wp = parameters[3];
    const bus = parameters[4]?.split(/\s+/, 1)[0];
    if (
      geometry.includes(0) ||
      (geometry.length === 3 &&
        geometry.every((value) => value !== undefined) &&
        wp !== undefined &&
        /^[+-]?\d+$/.test(wp) &&
        +wp >= -0x80000000 &&
        +wp <= 0x7fffffff &&
        bus &&
        !hardDiskBuses.has(bus))
    ) {
      continue;
    }
    const diagnostic = `Hard disk ${drive} (${JSON.stringify(configured)})`;
    const path = archivePath(configured);
    let reason: string;
    if (path.kind === 'absolute') {
      reason =
        'the archive cannot establish where this absolute hard disk reference originally resolved';
    } else if (path.kind === 'unresolved')
      reason = 'hard disk containment could not be established';
    else if (path.kind === 'external') reason = 'external hard disk reference';
    else if (path.kind === 'internal' && files.has(path.key)) {
      disks.set(
        path.key,
        `${diagnostic}: differencing VHD parent chain is not qualified for cloning`,
      );
      continue;
    } else reason = 'hard disk image is missing from this archive';
    problems.push(`${diagnostic}: ${reason}`);
  }
  return { disks, problems };
}

export async function archived86BoxRemovableMedia(
  config: string,
  files: ReadonlySet<string>,
  directories: ReadonlySet<string>,
  readCue: (key: string) => Promise<string>,
): Promise<string[]> {
  const entries = firstSection(config, 'Floppy and CD-ROM drives');
  const warnings: string[] = [];
  function busOf(group: ReadonlyMap<string, string>, drive: string) {
    return group.get(`${drive}_parameters`)?.split(',')[1]?.trim().split(/\s+/, 1)[0];
  }
  function describe(label: string, configured: string, parent = '', optical = false) {
    const path = archivePath(configured, parent);
    const reason =
      path.kind === 'internal'
        ? files.has(path.key) || (optical && directories.has(path.key))
          ? null
          : 'not included in this archive'
        : path.kind === 'external'
          ? 'external reference'
          : 'location cannot be established from the archive';
    if (reason) warnings.push(`${label} (${JSON.stringify(configured)}): ${reason}`);
    return path.kind === 'internal' && !reason ? path.key : null;
  }
  for (let index = 1; index <= 8; ++index) {
    const id = String(index).padStart(2, '0');
    const floppy = entries.get(`fdd_${id}_fn`);
    if (
      index <= 4 &&
      floppy &&
      floppyTypes.has(entries.get(`fdd_${id}_type`) ?? (index <= 2 ? '525_2dd' : 'none'))
    ) {
      describe(`Floppy fdd_${id}`, floppy);
    }
    const cd = entries.get(`cdrom_${id}_image_path`);
    const bus = busOf(entries, `cdrom_${id}`);
    if (!cd || !bus || !['ide', 'atapi', 'scsi', 'xta', 'mitsumi', 'mke'].includes(bus)) continue;
    const label = `CD-ROM cdrom_${id}`;
    const key = describe(label, cd, '', true);
    if (key?.endsWith('.mds')) {
      warnings.push(`${label}: MDS track dependencies were not inspected.`);
    }
    if (!key?.endsWith('.cue')) continue;
    try {
      const cue = await readCue(key);
      const parent = key.includes('/') ? key.slice(0, key.lastIndexOf('/')) : '';
      let tracks = 0;
      for (const line of cue.split('\n')) {
        const match = /^\s*FILE\s+(?:"([^"]+)"|(\S+))\s+(BINARY|MOTOROLA|WAVE|AIFF|MP3)\b/i.exec(
          line,
        );
        if (!match) continue;
        if (++tracks > 1000) {
          warnings.push(`${label}: additional CUE tracks were not inspected.`);
          break;
        }
        describe(`${label} CUE track`, match[1] ?? match[2]!, parent, true);
      }
    } catch {
      warnings.push(`${label}: the CUE tracks could not be inspected.`);
    }
  }
  const cartridges = firstSection(config, 'Other removable devices');
  for (const prefix of ['mo', 'zip', 'rdisk']) {
    for (let index = 1; index <= 4; ++index) {
      const drive = `${prefix}_0${index}`;
      const path = cartridges.get(`${drive}_image_path`);
      const bus = busOf(cartridges, drive);
      if (path && bus && ['atapi', 'scsi', 'ide'].includes(bus))
        describe(`Removable disk ${drive}`, path);
    }
  }
  return warnings;
}

export function hasVhdParent(footer: Buffer): boolean {
  return (
    footer.length === 512 &&
    footer.toString('ascii', 0, 8) === 'conectix' &&
    footer.readUInt32BE(60) === 4
  );
}
