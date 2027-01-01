import type { ArchivedHardwareResponse, ArchivedHardwareSection } from '@emucat/contracts';
import type { Field } from './box86-hardware/config.js';
import type { ConfigurationDetails } from './box86-hardware/devices.js';
import { describe86BoxHardware } from './box86-hardware/inspect.js';
import type { Drive } from './box86-hardware/storage.js';

type Group = ArchivedHardwareSection['groups'][number];
type Item = Group['fields'][number];

const unknown = 'Not known';
const bytes = (value: number) =>
  value % (1024 * 1024) === 0 && value !== 0
    ? `${value / (1024 * 1024)} MiB`
    : value % 1024 === 0 && value !== 0
      ? `${value / 1024} KiB`
      : `${value} B`;
const mhz = (value: number) => `${value / 1_000_000} MHz`;
const flag = (value: boolean) => (value ? 'Yes' : 'No');
const text = (label: string, value?: string | number | null): Item => ({
  label,
  value: value === undefined || value === null ? unknown : String(value),
});
function field<T>(label: string, item: Field<T> | undefined, labelOf: (value: T) => string): Item {
  return {
    label,
    value: item?.value == null || item.resolution === 'unknown' ? unknown : labelOf(item.value),
    ...(item && { resolution: item.resolution }),
  };
}

function options(configuration?: ConfigurationDetails): Item[] {
  return (configuration?.parameters ?? []).map((parameter) => ({
    label: parameter.label,
    value: parameter.redacted
      ? 'Private value not shown'
      : (parameter.choices?.find(({ value }) => value === parameter.value.value)?.label ??
        (typeof parameter.value.value === 'number'
          ? parameter.kind.startsWith('CONFIG_HEX')
            ? `0x${parameter.value.value.toString(16).toUpperCase()}`
            : parameter.kind === 'CONFIG_BINARY' &&
                (parameter.value.value === 0 || parameter.value.value === 1)
              ? flag(Boolean(parameter.value.value))
              : String(parameter.value.value)
          : unknown)),
    resolution: parameter.value.resolution,
  }));
}

const sections = [
  ['machine', 'Machine'],
  ['display', 'Display'],
  ['input', 'Input devices'],
  ['audio', 'Audio'],
  ['network', 'Network'],
  ['ports', 'Ports'],
  ['controllers', 'Storage controllers'],
  ['disks', 'Hard disks'],
  ['drives', 'Floppy and optical drives'],
  ['removable', 'Other removable devices'],
  ['peripherals', 'Other peripherals'],
  ['firmware', 'Firmware information'],
] as const;
type SectionId = (typeof sections)[number][0];

const devices: Record<string, [SectionId, string]> = {
  video: ['display', 'Graphics adapter'],
  videoAddon: ['display', 'Graphics add-on'],
  keyboard: ['input', 'Keyboard'],
  keyboardController: ['input', 'Keyboard controller'],
  mouse: ['input', 'Mouse'],
  sound: ['audio', 'Sound adapter'],
  network: ['network', 'Network adapter'],
  parallel: ['ports', 'Parallel attachment'],
  fdc: ['controllers', 'Floppy controller'],
  floppyController: ['controllers', 'Floppy controller'],
  storage: ['controllers', 'Storage controller'],
  hdc: ['controllers', 'Hard disk controller'],
  scsi: ['controllers', 'SCSI controller'],
  legacyController: ['controllers', 'Legacy controller'],
  opticalInterface: ['controllers', 'Optical interface'],
  usbController: ['peripherals', 'USB controller'],
  usbHub: ['peripherals', 'USB hub'],
  usbStorage: ['peripherals', 'USB storage'],
  isaMemory: ['peripherals', 'ISA memory expansion'],
  isaRtc: ['peripherals', 'ISA real-time clock'],
  isaRom: ['peripherals', 'ISA option ROM'],
  superIo: ['peripherals', 'Super I/O'],
};

const drives: Record<Drive['kind'], [SectionId, string]> = {
  hdd: ['disks', 'Hard disk'],
  floppy: ['drives', 'Floppy drive'],
  optical: ['drives', 'Optical drive'],
  zip: ['removable', 'ZIP drive'],
  mo: ['removable', 'Magneto-optical drive'],
  removable: ['removable', 'Removable drive'],
  usbFlash: ['removable', 'USB flash drive'],
};

// Inspector tokens can retain unknown identifier-shaped input. Only labels from the profile and
// typed hardware values are returned; unmatched strings and diagnostics stay on the server.
export function describeArchivedHardware(
  content: string,
  release: string | null,
): NonNullable<ArchivedHardwareResponse['description']> {
  const report = describe86BoxHardware(content, release ?? '');
  const hardware = report.hardware;
  if (!hardware) {
    const selectors = report.declared.selectors.map(({ key, value }) =>
      text(key, value && /^[-+]?\d+(?:\.\d+)?$/.test(value) ? value : 'Declared; not interpreted'),
    );
    const storage = report.declared.storage.map((drive) =>
      text(drive.slot, drive.mediaReference ? 'Media referenced' : 'Declared; not interpreted'),
    );
    return {
      documentVersion: report.documentVersion,
      release,
      level: report.level,
      profile: release ? 'unsupported' : 'unknown',
      sections: [
        {
          id: 'declared',
          title: 'Declared configuration',
          groups: [
            { title: 'Hardware settings', fields: selectors },
            { title: 'Storage declarations', fields: storage },
          ],
        },
      ],
    };
  }
  const groups = new Map<SectionId, Group[]>();
  const add = (category: SectionId, title: string, fields: Item[]) => {
    const list = groups.get(category) ?? [];
    list.push({ title, fields });
    groups.set(category, list);
  };
  const board = hardware.system.value;
  const cpu = hardware.processor.value;
  add('machine', 'System', [
    field('Machine', hardware.system, (value) => value.label),
    text('Chipset', board?.chipset?.label),
    text('Machine family', board?.family.label),
    text('Expansion buses', board?.buses.join(', ') || null),
    text(
      'Processor',
      cpu?.family ? [cpu.manufacturer, cpu.family.label].filter(Boolean).join(' ') : null,
    ),
    text('Clock', cpu?.clockHz == null ? null : mhz(cpu.clockHz)),
    text('Multiplier', cpu?.multiplier == null ? null : `${cpu.multiplier}×`),
    field('FPU', cpu?.fpu, (value) => value.label),
    field('Memory', hardware.memory.bytes, bytes),
  ]);
  add('machine', 'Board and processor settings', [
    field('CPU wait states', hardware.machineSettings.cpuWaitStates, String),
    field('PIT mode', hardware.machineSettings.pitMode, (value) =>
      value === -1 ? 'Automatic' : String(value),
    ),
    field('Software FPU', hardware.machineSettings.softwareFpu, flag),
    field('Dynamic recompiler', hardware.machineSettings.dynamicRecompiler, flag),
    ...options(hardware.boardConfiguration),
  ]);
  for (const integrated of board?.integrated ?? []) {
    const [category, label] = devices[integrated.category] ?? ['machine', integrated.category];
    add(category, `Onboard ${label.toLowerCase()}`, [
      text('Device', integrated.device?.label),
      ...options(integrated.configuration),
    ]);
  }
  for (const device of hardware.devices) {
    if (device.state === 'disabled' && device.device.resolution === 'defaulted') continue;
    const [category, label] = devices[device.category] ?? ['peripherals', device.category];
    add(category, `${label} ${device.slot}`, [
      field('Device', device.device, (value) => value.label),
      ...(device.variant ? [text('Variant', device.variant.label)] : []),
      ...(device.origin === 'integrated' ? [text('Location', 'Integrated')] : []),
      ...(device.videoMemoryBytes ? [field('Video memory', device.videoMemoryBytes, bytes)] : []),
      ...(device.fmModel ? [text('FM synthesis', device.fmModel.replace(/^FM_/, ''))] : []),
      ...options(device.configuration),
    ]);
    for (const firmware of device.firmware ?? []) {
      add('firmware', `${label} ${device.slot}: ${firmware.label}`, [
        text('Expected files', firmware.files.map((file) => file.split('/').at(-1)).join(', ')),
      ]);
    }
  }
  add('ports', 'Serial and parallel ports', [
    ...hardware.serial.map(({ slot, enabled }) => field(`COM ${slot}`, enabled, flag)),
    ...hardware.parallel.map(({ slot, enabled }) => field(`LPT ${slot}`, enabled, flag)),
  ]);
  for (const drive of hardware.drives) {
    const [category, label] = drives[drive.kind];
    const fields: Item[] = [
      text('Configuration', drive.state === 'unknown' ? unknown : drive.state),
    ];
    if (drive.model) fields.push(field('Type', drive.model, (value) => value.label));
    if (drive.bus) fields.push(field('Bus', drive.bus, (value) => value.toUpperCase()));
    if (drive.address) {
      fields.push(
        field('Address', drive.address, (address) => {
          switch (address.kind) {
            case 'ide':
              return `${address.channel}:${address.device}`;
            case 'scsi':
              return `Bus ${address.bus}, target ${address.target}`;
            case 'parallel':
              return `LPT ${address.port}`;
            case 'legacy':
              return `Unit ${address.unit}`;
            case 'usb':
              return 'USB port configured';
            default:
              return `Channel ${address.channel}`;
          }
        }),
      );
    }
    if (drive.geometry)
      fields.push(
        field('CHS', drive.geometry, (g) => `${g.cylinders} / ${g.heads} / ${g.sectorsPerTrack}`),
      );
    if (drive.nominalBytes) fields.push(field('Nominal capacity', drive.nominalBytes, bytes));
    if (drive.performancePreset)
      fields.push(field('Performance preset', drive.performancePreset, (value) => value.label));
    if (drive.speedMultiplier)
      fields.push(field('Speed', drive.speedMultiplier, (value) => `${value}×`));
    if (drive.dvdSpeedMultiplier)
      fields.push(field('DVD speed', drive.dvdSpeedMultiplier, (value) => `${value}×`));
    if (drive.hdSpeedMultiplier)
      fields.push(field('HD speed', drive.hdSpeedMultiplier, (value) => `${value}×`));
    if (drive.audio !== undefined) fields.push(text('Audio', flag(drive.audio)));
    if (drive.writeProtected !== undefined)
      fields.push(text('Write protected', flag(drive.writeProtected)));
    if (drive.floppyOptions)
      fields.push(
        field('Turbo', drive.floppyOptions.turbo, flag),
        field('Check BPB', drive.floppyOptions.checkBpb, flag),
        field('Write protected', drive.floppyOptions.writeProtect, flag),
      );
    if (drive.noMediaCheck) fields.push(field('Skip media check', drive.noMediaCheck, flag));
    fields.push(
      text(
        'Media',
        {
          referenced: 'Referenced',
          none: 'Not referenced',
          inactive: 'Inactive reference',
          unknown,
        }[drive.media],
      ),
    );
    add(category, `${label} ${drive.slot}`, fields);
  }
  const bios = hardware.firmware.bios;
  const candidates = hardware.firmware.candidates ?? [];
  const selection = candidates.find(({ id }) => id === bios?.value);
  add('firmware', 'System BIOS', [
    text('Configured BIOS', selection?.label),
    text(
      'ROM requirements',
      hardware.firmware.status === 'expected' ? 'Expected, not verified' : unknown,
    ),
  ]);
  for (const candidate of candidates) {
    add('firmware', candidate.label, [
      text(
        'Expected files',
        candidate.files.map((file) => file.split('/').at(-1)).join(', ') || null,
      ),
    ]);
  }
  return {
    documentVersion: report.documentVersion,
    release,
    level: report.level,
    profile: 'versionMatched',
    sections: sections.map(([id, title]) => ({ id, title, groups: groups.get(id) ?? [] })),
  };
}
