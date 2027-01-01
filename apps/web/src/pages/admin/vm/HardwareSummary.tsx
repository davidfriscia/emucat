import type { ArchivedHardwareSection } from '@emucat/contracts';
import {
  AudioLines,
  ChevronRight,
  CircuitBoard,
  Cpu,
  Disc3,
  HardDrive,
  Keyboard,
  Layers,
  MemoryStick,
  Monitor,
  Mouse,
  Network,
  Plug,
  PowerOff,
  Save,
  SlidersHorizontal,
  Usb,
  type LucideIcon,
} from 'lucide-react';
import { useId, useRef, useState } from 'react';
import { DialogFrame } from '../../../components/Dialogs';
import './hardware-summary.css';

type Group = ArchivedHardwareSection['groups'][number];
type Field = Group['fields'][number];
type Entry = { section: ArchivedHardwareSection; group: Group; index: number };
type Card = {
  id: string;
  icon: LucideIcon;
  label: string;
  name: string;
  summary?: string;
  groups: Group[];
  detailLabel?: string;
};

function value(group: Group, label: string) {
  return group.fields.find((field) => field.label === label)?.value;
}

function meaningful(input: string | undefined) {
  return input && input !== 'Not known' && input !== 'Private value not shown';
}

function compact(input: string, disk = false) {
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
  return `${new Intl.NumberFormat(undefined, {
    maximumFractionDigits: 2,
    minimumFractionDigits: disk && index >= 3 ? 2 : 0,
  }).format(amount)} ${units[index]}`;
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

function HardwareDetail({ card, onClose }: { card: Card; onClose: () => void }) {
  const close = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const { icon: Icon } = card;
  return (
    <DialogFrame
      titleId={titleId}
      initialFocus={close}
      onClose={onClose}
      centered
      panelClassName="hardware-detail"
    >
      <div className="hardware-detail-header">
        <Icon size={24} className="text-primary flex-shrink-0" aria-hidden="true" />
        <div className="text-break">
          <div className="small text-body-secondary">{card.detailLabel ?? card.label}</div>
          <h2 id={titleId} className="h5 mb-0">
            {card.name}
          </h2>
        </div>
        <button
          type="button"
          ref={close}
          className="btn btn-sm btn-outline-secondary theme-button ms-auto"
          onClick={onClose}
        >
          Close
        </button>
      </div>
      <div
        className="hardware-detail-body"
        role="region"
        aria-label="Hardware parameters"
        tabIndex={0}
      >
        {card.groups.map((group, index) => (
          <section key={`${group.title}-${index}`}>
            {!card.detailLabel && <h3 className="h6 mb-2">{group.title}</h3>}
            <DetailFields fields={group.fields} />
          </section>
        ))}
      </div>
    </DialogFrame>
  );
}

function HardwareCard({
  card,
  onOpen,
}: {
  card: Card;
  onOpen: (button: HTMLButtonElement) => void;
}) {
  const { icon: Icon } = card;
  return (
    <button
      type="button"
      className="card hardware-card"
      aria-haspopup="dialog"
      onClick={(event) => onOpen(event.currentTarget)}
    >
      <Icon size={17} className="text-primary" aria-hidden="true" />
      <span className="hardware-card-text">
        <span className="small text-body-secondary">{card.label}</span>
        <strong>{card.name}</strong>
        <span className="small text-body-secondary">{card.summary}</span>
      </span>
      <ChevronRight className="text-body-secondary" size={16} aria-hidden="true" />
    </button>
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
        ? {
            icon: Layers,
            category:
              value(group, 'Device') === '3Dfx Voodoo Graphics'
                ? '3D accelerator'
                : 'Graphics add-on',
          }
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

function highlights(items: (string | undefined)[], name: string) {
  return [...new Set(items.filter(meaningful).map((item) => compact(item!)))]
    .filter((item) => item !== name)
    .join(' · ');
}

function graphicsMemoryBytes(input: string | undefined) {
  const match = /^(\d+(?:\.\d+)?)\s*(Ki?B|Mi?B)$/i.exec(input ?? '');
  if (!match) return undefined;
  return Number(match[1]) * (match[2]!.toLowerCase().startsWith('m') ? 1024 ** 2 : 1024);
}

function ports(group: Group) {
  const enabled = group.fields.filter(
    (field) => field.value === 'Yes' && /^(COM|LPT) \d+$/.test(field.label),
  );
  const serial = enabled.filter((field) => /^COM \d+$/.test(field.label));
  const parallel = enabled.filter((field) => /^LPT \d+$/.test(field.label));
  const counts = [
    serial.length && `${serial.length} serial`,
    parallel.length && `${parallel.length} parallel`,
  ].filter(Boolean);
  return {
    name: counts.join(' · ') || group.title,
    summary: enabled.map(({ label }) => label.replace(' ', '')).join(', '),
  };
}

function deviceCard(entry: Entry, storage = false): Card {
  const { group, section, index } = entry;
  const { icon: Icon, category } = identity(entry);
  const label = storage ? group.title : category;
  const base = {
    id: `${section.id}-${index}`,
    icon: Icon,
    label,
    detailLabel: group.title,
    groups: [group],
  };
  if (group.title === 'Serial and parallel ports') return { ...base, ...ports(group) };
  const capacity = value(group, 'Nominal capacity');
  const name =
    (section.id === 'disks' && meaningful(capacity) ? compact(capacity!, true) : undefined) ??
    value(group, 'Device') ??
    value(group, 'Type') ??
    (storage ? 'Model not known' : group.title);
  if (storage) {
    const preset = value(group, 'Performance preset');
    const media = value(group, 'Media');
    return {
      ...base,
      name,
      summary: highlights(
        [
          value(group, 'Bus'),
          meaningful(preset) ? `${preset!.replace(/^\[\d{4}\]\s+/, '')} preset` : undefined,
          value(group, 'Speed'),
          category === 'Floppy drive' && media === 'Not referenced'
            ? 'No media referenced'
            : undefined,
        ],
        name,
      ),
    };
  }
  const videoMemory = value(group, 'Video memory');
  const memorySize = value(group, 'Memory size');
  // The graphics option's MB/KB labels denote the profile's binary video memory units.
  const videoBytes = graphicsMemoryBytes(videoMemory);
  const sameGraphicsMemory =
    category === 'Graphics' &&
    videoBytes !== undefined &&
    videoBytes === graphicsMemoryBytes(memorySize);
  const onboardRam = value(group, 'Onboard RAM');
  return {
    ...base,
    name,
    summary: highlights(
      [
        videoMemory,
        sameGraphicsMemory ? undefined : memorySize,
        meaningful(onboardRam) ? `${onboardRam} onboard RAM` : undefined,
        ...['Variant', 'Location', 'Serial Port', 'Buttons', 'FM synthesis'].map((key) =>
          value(group, key),
        ),
      ],
      name,
    ),
  };
}

function driveOrder({ section, group }: Entry) {
  const kind = group.title.replace(/ \d+$/, '');
  const category =
    section.id === 'disks' ? 1 : section.id === 'drives' ? (kind === 'Floppy drive' ? 0 : 2) : 3;
  return { category, kind, slot: Number(/ (\d+)$/.exec(group.title)?.[1] ?? 0) };
}

function compareDrives(a: Entry, b: Entry) {
  const left = driveOrder(a);
  const right = driveOrder(b);
  return (
    left.category - right.category ||
    left.slot - right.slot ||
    (left.category === 3 ? left.kind.localeCompare(right.kind, 'en') : 0)
  );
}

function configurationCard(
  id: string,
  icon: LucideIcon,
  name: string,
  summary: string,
  entries: Entry[],
): Card[] {
  return entries.length
    ? [
        {
          id,
          icon,
          name,
          summary,
          label: 'Configuration',
          groups: entries.map(({ group }) => group),
        },
      ]
    : [];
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
  const [detailId, setDetailId] = useState<string | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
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
            {entries.map(({ section, group, index }) => (
              <div key={`${section.id}-${index}`}>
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
  const storage = active
    .filter(({ section }) => ['disks', 'drives', 'removable'].includes(section.id))
    .sort(compareDrives)
    .map((entry) => deviceCard(entry, true));
  const expansion = active
    .filter(
      ({ section }) =>
        !['machine', 'controllers', 'firmware', 'disks', 'drives', 'removable'].includes(
          section.id,
        ),
    )
    .map((entry) => deviceCard(entry));
  const section = (id: string) => active.filter((entry) => entry.section.id === id);
  const controllers = section('controllers');
  const additional = [
    ...configurationCard(
      'advanced',
      SlidersHorizontal,
      'Advanced machine settings',
      'CPU, FPU and board parameters',
      section('machine'),
    ),
    ...configurationCard(
      'controllers',
      CircuitBoard,
      'Storage controllers',
      `${controllers.length} controller ${controllers.length === 1 ? 'entry' : 'entries'}`,
      controllers,
    ),
    ...configurationCard(
      'disabled',
      PowerOff,
      'Disabled devices',
      `${off.length} disabled ${off.length === 1 ? 'entry' : 'entries'}`,
      off,
    ),
    ...configurationCard(
      'firmware',
      MemoryStick,
      'Firmware information',
      'System BIOS and device ROMs',
      section('firmware'),
    ),
  ];
  const grids = [
    { id: 'expansion', title: 'Expansion & peripherals', cards: expansion },
    { id: 'storage', title: 'Storage', cards: storage },
    { id: 'additional', title: 'Additional configuration', cards: additional },
  ];
  const selected = grids.flatMap(({ cards }) => cards).find(({ id }) => id === detailId);
  return (
    <>
      {system && <Machine system={system} />}
      {grids.map(
        ({ id, title, cards }) =>
          cards.length > 0 && (
            <section key={id} className="mb-3" aria-labelledby={`hardware-${id}`}>
              <h3 id={`hardware-${id}`} className="h6 mb-2">
                {title}
              </h3>
              <div className="hardware-card-grid">
                {cards.map((card) => (
                  <HardwareCard
                    key={card.id}
                    card={card}
                    onOpen={(button) => {
                      trigger.current = button;
                      setDetailId(card.id);
                    }}
                  />
                ))}
              </div>
            </section>
          ),
      )}
      {selected && (
        <HardwareDetail
          card={selected}
          onClose={() => {
            setDetailId(null);
            trigger.current?.focus({ preventScroll: true });
          }}
        />
      )}
    </>
  );
}
