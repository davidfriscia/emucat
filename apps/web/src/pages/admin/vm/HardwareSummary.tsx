import type { ArchivedHardwareSection } from '@emucat/contracts';
import {
  AudioLines,
  ChevronDown,
  CircuitBoard,
  Cpu,
  Disc3,
  HardDrive,
  Keyboard,
  Layers,
  Monitor,
  Mouse,
  Network,
  Plug,
  Save,
  Usb,
  type LucideIcon,
} from 'lucide-react';
import type { ReactNode } from 'react';
import './hardware-summary.css';

type Group = ArchivedHardwareSection['groups'][number];
type Field = Group['fields'][number];
type Entry = { section: ArchivedHardwareSection; group: Group; index: number };

function value(group: Group, label: string) {
  return group.fields.find((field) => field.label === label)?.value;
}

function meaningful(input: string | undefined) {
  return input && input !== 'Not known' && input !== 'Private value not shown';
}

function compact(input: string) {
  const match = /^(-?\d+(?:\.\d+)?) (B|KiB|MiB|MHz)$/.exec(input);
  if (!match) return input;
  const unit = match[2]!;
  let amount = Number(match[1]);
  if (!Number.isFinite(amount)) return input;
  if (unit === 'MHz') {
    return `${new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(amount)} MHz`;
  }
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
  let index = units.indexOf(unit);
  while (Math.abs(amount) >= 1024 && index < units.length - 1) {
    amount /= 1024;
    index++;
  }
  return `${new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(amount)} ${units[index]}`;
}

function DetailFields({ fields }: { fields: Field[] }) {
  return (
    <dl className="hardware-fields small mb-0">
      {fields.map((field, index) => (
        <div key={`${field.label}-${index}`}>
          <dt className="fw-normal text-body-secondary">{field.label}</dt>
          <dd className="mb-0">
            {field.value}
            {field.resolution === 'defaulted' && (
              <span className="text-body-secondary"> (default)</span>
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function Details({ label, entries }: { label: string; entries: Entry[] }) {
  if (!entries.length) return null;
  return (
    <details className="hardware-advanced">
      <summary className="py-2">
        <span className="fw-medium">{label}</span>
        <ChevronDown size={16} aria-hidden="true" />
      </summary>
      <div className="hardware-detail-groups pb-3">
        {entries.map(({ section, group, index }) => (
          <div key={`${section.id}-${index}`}>
            <h4 className="small fw-semibold mb-1">{group.title}</h4>
            <DetailFields fields={group.fields} />
          </div>
        ))}
      </div>
    </details>
  );
}

function Machine({ system }: { system: Group }) {
  const machine = value(system, 'Machine');
  const family = value(system, 'Machine family');
  // The profile already supplies the machine label and a bracketed family year, when known.
  const model = machine?.replace(/^\[[^\]]+\]\s+/, '') ?? 'Not known';
  const datedFamily = /^\[(\d{4})\]\s+(.+)$/.exec(family ?? '');
  const identity = [
    ...new Set(
      [value(system, 'Chipset'), datedFamily?.[2] ?? family, datedFamily?.[1]].filter(meaningful),
    ),
  ];
  return (
    <section className="card hardware-machine mb-3" aria-labelledby="hardware-machine-title">
      <div className="d-flex align-items-center gap-3">
        <Cpu className="text-primary flex-shrink-0" size={30} aria-hidden="true" />
        <div className="text-break">
          <h3 id="hardware-machine-title" className="h5 mb-0">
            {model}
          </h3>
          {identity.length > 0 && (
            <p className="small text-body-secondary mb-0">{identity.join(' · ')}</p>
          )}
        </div>
      </div>
      <dl className="hardware-machine-specs mb-0">
        {(
          [
            ['Processor', 'Processor'],
            ['Frequency', 'Clock'],
            ['Memory', 'Memory'],
          ] as const
        ).map(([label, key]) => (
          <div key={key}>
            <dt className="small fw-normal text-body-secondary">{label}</dt>
            <dd className="fw-semibold mb-0">{compact(value(system, key) ?? 'Not known')}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function identity({ section, group }: Entry): { icon: LucideIcon; category: string } {
  switch (section.id) {
    case 'display':
      return group.title.startsWith('Graphics add-on')
        ? { icon: Layers, category: 'Graphics add-on' }
        : { icon: Monitor, category: 'Graphics' };
    case 'audio':
      return { icon: AudioLines, category: 'Audio' };
    case 'network':
      return { icon: Network, category: 'Network' };
    case 'input':
      return /mouse/i.test(group.title)
        ? { icon: Mouse, category: 'Mouse' }
        : {
            icon: Keyboard,
            category: /controller/i.test(group.title) ? 'Keyboard controller' : 'Keyboard',
          };
    case 'ports':
      return { icon: Plug, category: 'Ports' };
    case 'disks':
      return { icon: HardDrive, category: 'Hard disk' };
    case 'drives':
      return group.title.startsWith('Floppy')
        ? { icon: Save, category: 'Floppy drive' }
        : { icon: Disc3, category: 'Optical drive' };
    case 'removable':
      return { icon: Usb, category: 'Removable storage' };
    default:
      return { icon: CircuitBoard, category: 'Peripheral' };
  }
}

function highlights(group: Group, labels: string[], name: string) {
  return [...new Set(labels.map((label) => value(group, label)).filter(meaningful))]
    .map((item) => compact(item!))
    .filter((item) => item !== name)
    .join(' · ');
}

function PortSummary({ group }: { group: Group }) {
  const enabled = group.fields.filter((field) => field.value === 'Yes');
  const serial = enabled.filter((field) => /^COM \d+$/.test(field.label));
  const parallel = enabled.filter((field) => /^LPT \d+$/.test(field.label));
  const counts = [
    serial.length && `${serial.length} serial`,
    parallel.length && `${parallel.length} parallel`,
  ].filter(Boolean);
  return (
    <>
      <strong>{counts.join(' · ') || group.title}</strong>
      {enabled.length > 0 && (
        <span className="small text-body-secondary">
          {enabled.map(({ label }) => label.replace(' ', '')).join(', ')}
        </span>
      )}
    </>
  );
}

function Component({ entry, storage }: { entry: Entry; storage?: boolean }) {
  const { group } = entry;
  const { icon: Icon, category } = identity(entry);
  const name = value(group, 'Device') ?? value(group, 'Type') ?? group.title;
  const secondary = highlights(
    group,
    storage
      ? ['Bus', 'Nominal capacity', 'Performance preset', 'Speed']
      : [
          'Video memory',
          'Memory size',
          'Onboard RAM',
          'Variant',
          'Location',
          'Serial Port',
          'Buttons',
          'FM synthesis',
        ],
    name,
  );
  const ports = group.title === 'Serial and parallel ports';
  const body: ReactNode = ports ? (
    <PortSummary group={group} />
  ) : (
    <>
      <strong>{name}</strong>
      {secondary && <span className="small text-body-secondary">{secondary}</span>}
    </>
  );
  return (
    <details className={storage ? 'hardware-storage-item' : 'card hardware-device'}>
      <summary>
        <Icon size={17} className="text-primary flex-shrink-0" aria-hidden="true" />
        <div className="hardware-component-summary">
          <span className="small text-body-secondary">{storage ? group.title : category}</span>
          {body}
        </div>
        <ChevronDown size={16} aria-hidden="true" />
      </summary>
      <div className="px-3 pb-3">
        {!storage && !ports && <p className="small text-body-secondary mb-1">{group.title}</p>}
        <DetailFields fields={group.fields} />
      </div>
    </details>
  );
}

function disabled({ group }: Entry) {
  return (
    value(group, 'Configuration') === 'disabled' ||
    value(group, 'Device') === 'None' ||
    (group.title === 'Serial and parallel ports' &&
      group.fields.every((field) => field.value === 'No'))
  );
}

export function HardwareSummary({
  sections,
  declared,
}: {
  sections: ArchivedHardwareSection[];
  declared: boolean;
}) {
  const entries = sections.flatMap((section) =>
    section.groups.flatMap((group, index): Entry[] =>
      group.fields.length ? [{ section, group, index }] : [],
    ),
  );
  if (declared) {
    return (
      <section aria-labelledby="hardware-declared" className="card p-3">
        <h3 id="hardware-declared" className="h6">
          Declared configuration
        </h3>
        {entries.length ? (
          <div className="hardware-detail-groups">
            {entries.map(({ group, index }) => (
              <div key={index}>
                <h4 className="small fw-semibold mb-1">{group.title}</h4>
                <DetailFields fields={group.fields} />
              </div>
            ))}
          </div>
        ) : (
          <p className="small text-body-secondary mb-0">No information available.</p>
        )}
      </section>
    );
  }
  const system = entries.find(
    ({ section, group }) => section.id === 'machine' && group.title === 'System',
  )?.group;
  const off = entries.filter(disabled);
  const active = entries.filter((entry) => !disabled(entry));
  const storage = active.filter(({ section }) =>
    ['disks', 'drives', 'removable'].includes(section.id),
  );
  const expansion = active.filter(
    ({ section }) =>
      !['machine', 'controllers', 'firmware', 'disks', 'drives', 'removable'].includes(section.id),
  );
  const section = (id: string) => active.filter((entry) => entry.section.id === id);
  return (
    <div key={system ? value(system, 'Machine') : undefined}>
      {system && <Machine system={system} />}
      {expansion.length > 0 && (
        <section className="mb-3" aria-labelledby="hardware-expansion">
          <h3 id="hardware-expansion" className="h6 mb-2">
            Expansion &amp; peripherals
          </h3>
          <div className="hardware-device-grid">
            {expansion.map((entry) => (
              <Component key={`${entry.section.id}-${entry.index}`} entry={entry} />
            ))}
          </div>
        </section>
      )}
      {storage.length > 0 && (
        <section className="mb-3" aria-labelledby="hardware-storage">
          <h3 id="hardware-storage" className="h6 mb-2">
            Storage
          </h3>
          <div className="card">
            {storage.map((entry) => (
              <Component key={`${entry.section.id}-${entry.index}`} entry={entry} storage />
            ))}
          </div>
        </section>
      )}
      <Details label="Advanced machine settings" entries={section('machine')} />
      <Details label="Storage controllers" entries={section('controllers')} />
      <Details label="Disabled devices" entries={off} />
      <Details label="Firmware information" entries={section('firmware')} />
    </div>
  );
}
