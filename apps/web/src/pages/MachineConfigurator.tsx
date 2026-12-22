import {
  browserVmRoute,
  browserVmIdentitySchema,
  canonicalPcx86Json,
  createGeneratedBrowserVmSchema,
  hardwarePresetInput,
  type FirmwareSelection,
  type BrowserVmIdentity,
  type HardwareIntent,
  type Pcx86GeneratedComponent,
} from '@emucat/contracts';
import {
  ChevronRight,
  CircleCheck,
  Cpu,
  HardDrive,
  Keyboard,
  ListChecks,
  Microchip,
  Monitor,
  Plug,
  TriangleAlert,
} from 'lucide-react';
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import {
  ApiRequestError,
  applyVmHardwareRevision,
  createGeneratedBrowserVm,
  getVmHardwareRevision,
  getHardwareUserPreset,
  hardwareComponentCatalog,
  hardwareFirmwareChoicesForRoute,
  hardwareSystemPresetList,
  listHardwareUserPresetRevisions,
  listHardwareUserPresets,
  listVmHardwareRevisions,
  previewHardwareConfiguration,
  reviseHardwareUserPreset,
  saveHardwareUserPreset,
} from '../api';
import { hardwareFamilyLabel } from '../browser-hardware-labels';
import { ConfirmDialog } from '../components/Dialogs';
import { useModalDialog } from '../components/Gallery';
import { describeError, ErrorState, FormError, LoadingState } from '../components/States';
import { useAsync } from '../useAsync';
import { nvramCapabilityLabel } from '../nvram-labels';
import './machine-configurator.css';

type Preview = Awaited<ReturnType<typeof previewHardwareConfiguration>>;
type VmRevision = Awaited<ReturnType<typeof getVmHardwareRevision>>;
type Edit = { vm: BrowserVmIdentity; current: VmRevision; source: VmRevision; restore?: number };
type Recipe = Awaited<ReturnType<typeof hardwareComponentCatalog>>['recipes'][number];
type CustomPreset = Awaited<ReturnType<typeof getHardwareUserPreset>>;
type FirmwareRoute = NonNullable<Preview['firmwareRoutes']>[number];
type PortComponent = Extract<Pcx86GeneratedComponent, { adapter: number }>;
type Issue = Preview['issues'][number];
type Mode = 'system' | 'customize' | 'scratch' | 'saved';

const modes = [
  { id: 'system', label: 'Use system preset', detail: 'Start from a source-derived machine.' },
  {
    id: 'customize',
    label: 'Customize system preset',
    detail: 'Change a copy without altering the source.',
  },
  {
    id: 'scratch',
    label: 'Create from scratch',
    detail: 'Choose a board and configure its devices.',
  },
  {
    id: 'saved',
    label: 'Use saved preset revision',
    detail: 'Load or customize a private, frozen revision.',
  },
] as const;
const categories = [
  { id: 'system', label: 'System', Icon: Microchip },
  { id: 'cpu', label: 'CPU & Memory', Icon: Cpu },
  { id: 'firmware', label: 'Firmware', Icon: Microchip },
  { id: 'display', label: 'Display', Icon: Monitor },
  { id: 'input', label: 'Input', Icon: Keyboard },
  { id: 'storage', label: 'Storage', Icon: HardDrive },
  { id: 'expansion', label: 'Expansion', Icon: Plug },
  { id: 'review', label: 'Review', Icon: ListChecks },
] as const;
type Category = (typeof categories)[number]['id'];
type FirmwareGroup = 'display' | 'disk';

const identitySchema = createGeneratedBrowserVmSchema.pick({
  vmName: true,
  displayName: true,
  description: true,
});
const displayLabel = (display: string) =>
  display === 'cga-mda'
    ? 'CGA + MDA'
    : display === 'm24-ogc'
      ? 'Olivetti Graphics Controller'
      : display.toUpperCase();
const physicalKeyboardLabel = {
  us62: 'IBM PCjr · 62-key',
  us83: 'IBM PC/XT · 83-key',
  us84: 'IBM AT · 84-key',
  us101: 'Enhanced US · 101-key',
  iso102: 'Enhanced ISO · 102-key',
} satisfies Record<NonNullable<HardwareIntent['keyboard']> | 'us62', string>;
const cpuLabel = ({ model, hz }: NonNullable<HardwareIntent['cpu']>) =>
  `${model} · ${hz / 1e6} MHz`;
const cpuKey = ({ model, hz }: NonNullable<HardwareIntent['cpu']>) => `${model}:${hz}`;
const diskBytes = (chs: readonly number[]) => chs.reduce((size, value) => size * value, 1);
const diskGeometry = (chs: readonly number[]) =>
  `${chs.slice(0, 3).join(' × ')} CHS · ${chs[3]} B/sector · ${diskBytes(chs).toLocaleString()} bytes`;
const floppyLabel = (capacity: number) =>
  ({
    180: '5.25″ SS/DD · 40 tracks · 1 head (180 KiB max)',
    360: '5.25″ DS/DD · 40 tracks · 2 heads (360 KiB max)',
    1200: '5.25″ HD · 80 tracks · 2 heads (1,200 KiB max)',
    1440: '3.5″ HD · 80 tracks · 2 heads (1,440 KiB max)',
  })[capacity] ?? `${capacity.toLocaleString()} KiB`;
const recipeKey = ({ id, revision }: HardwareIntent['recipe']) => `${id}/${revision}`;
const selectionKey = ({ assetId, originalSha256, format }: FirmwareSelection) =>
  `${assetId}:${originalSha256}:${format}`;
const portNumbers = [1, 2] as const;
const parallelNumbers = [1, 2, 3] as const;
const serialLabel = (adapter: number) =>
  `COM${adapter} · ${adapter === 1 ? '3F8h / IRQ 4' : '2F8h / IRQ 3'}`;
const parallelLabel = (adapter: number) =>
  `Parallel adapter ${adapter} · ${['3BCh / IRQ 7', '378h / IRQ 7', '278h / IRQ 5'][adapter - 1]}`;
const firmwareLabels = {
  bios: 'System BIOS',
  basic: 'BASIC ROM',
  'disk-option': 'Disk controller ROM',
  'video-option': 'Video BIOS',
  'video-font': 'Font ROM',
  expansion: 'Expansion ROM',
} satisfies Record<FirmwareRoute['role'], string>;
const statusLabels: Record<Preview['status'], string> = {
  'experimental-untested': 'Experimental / Untested',
  'inventory-only': 'Inventory only',
  unsupported: 'Unsupported',
  validated: 'Validated',
  'tested-locally': 'Tested locally',
};
const presetLabel = {
  historical: 'Historical',
  extended: 'Extended',
  experimental: 'Experimental',
};
const roleGroup = (role: FirmwareRoute['role']): FirmwareGroup | undefined =>
  role === 'disk-option'
    ? 'disk'
    : role === 'video-option' || role === 'video-font'
      ? 'display'
      : undefined;

function findPart<T extends Pcx86GeneratedComponent['type']>(preview: Preview | null, type: T) {
  return preview?.effective.components.find(
    (part): part is Pcx86GeneratedComponent & { type: T } => part.type === type,
  );
}

function componentLabel(component: Pcx86GeneratedComponent) {
  switch (component.type) {
    case 'soundblaster':
      return 'Sound Blaster 2.0';
    case 'atapi':
      return 'ATAPI CD-ROM';
    case 'serial':
      return `COM${component.adapter}`;
    case 'parallel':
      return `Parallel adapter ${component.adapter}`;
    case 'hdc':
      return `${component.table} fixed disk controller`;
    case 'fdc':
      return 'Floppy controller';
    case 'rom':
      return firmwareLabels[component.role];
    case 'video':
      return displayLabel(component.model);
    case 'ram':
      return `${component.role} RAM`;
    case 'mouse':
      return 'Serial mouse';
    case 'cpu':
      return 'CPU';
    case 'keyboard':
      return 'Physical keyboard';
    case 'chipset':
      return 'Motherboard';
    case 'bus':
      return 'Bus';
  }
}

function revisionPart(component: Pcx86GeneratedComponent | undefined) {
  if (!component) return 'Not installed';
  switch (component.type) {
    case 'cpu':
      return cpuLabel(component);
    case 'keyboard':
      return physicalKeyboardLabel[component.model];
    case 'ram':
      return `${(component.length / 1024).toLocaleString()} KiB`;
    case 'video':
      return displayLabel(component.model);
    case 'fdc':
      return component.slots
        .map(({ id, capacityKiB }) => `${id}: ${floppyLabel(capacityKiB)}`)
        .join('; ');
    case 'hdc': {
      const disk = component.slots[0]?.constraint;
      return disk
        ? `${component.table} type ${disk.type} · ${diskGeometry(disk.chs)}`
        : 'No disk selected';
    }
    default:
      return componentLabel(component);
  }
}

function ReviewRevision({ edit, preview }: { edit: Edit; preview: Preview | null }) {
  const previous = edit.current.definition;
  const next = preview?.definition;
  if (!next) return <p>A current preview is required to compare hardware.</p>;
  const parts = new Map<
    string,
    { before?: Pcx86GeneratedComponent; after?: Pcx86GeneratedComponent }
  >(previous.components.map((component) => [component.id, { before: component }]));
  for (const component of next.components) {
    const row = parts.get(component.id);
    if (row) row.after = component;
    else parts.set(component.id, { after: component });
  }
  const changes = [...parts].filter(
    ([, { before, after }]) =>
      canonicalPcx86Json(before ?? null) !== canonicalPcx86Json(after ?? null),
  );
  const firmware = next.firmware.filter(({ id, decoded }) =>
    previous.firmware.some((row) => row.id === id && row.decoded.sha256 !== decoded.sha256),
  );
  return (
    <>
      {changes.length || firmware.length ? (
        <ul className="list-group mb-3">
          {changes.map(([id, { before, after }]) => (
            <li className="list-group-item" key={id}>
              <strong>{componentLabel((after ?? before)!)}</strong>: {revisionPart(before)} →{' '}
              {revisionPart(after)}
            </li>
          ))}
          {firmware.map(({ id, role }) => (
            <li className="list-group-item" key={id}>
              <strong>{firmwareLabels[role]}</strong>: image changed
            </li>
          ))}
        </ul>
      ) : (
        <p>No hardware component or firmware has changed.</p>
      )}
      <p className="small">
        The VM identity, notes, screenshots and personal media are not changed. Guest settings or
        drivers may need adjustment.
      </p>
      <p className="small">
        {edit.restore === undefined
          ? 'Changing the definition resets NVRAM rather than copying CMOS bytes.'
          : 'Restoring hardware does not rewind the disk. Previously saved CMOS may be reused only for the exact compatible definition.'}
      </p>
    </>
  );
}

function issueCategories(issue: Issue, preview: Preview): Category[] {
  const found = new Set<Category>();
  const routes = preview.firmwareRoutes ?? [];
  for (const id of issue.components) {
    const component = preview.effective.components.find((part) => part.id === id);
    const type = component?.type ?? id;
    switch (type) {
      case 'chipset':
      case 'bus':
        found.add('system');
        break;
      case 'ram':
      case 'cpu':
        found.add('cpu');
        break;
      case 'rom':
        found.add('firmware');
        break;
      case 'video':
        found.add('display');
        break;
      case 'keyboard':
      case 'mouse':
        found.add('input');
        break;
      case 'fdc':
      case 'hdc':
      case 'atapi':
        found.add('storage');
        break;
      case 'serial':
      case 'parallel':
      case 'soundblaster':
        found.add('expansion');
        break;
    }
    if (
      routes.some(
        (route) =>
          route.use === id || (route.component.id === id && issue.code.startsWith('firmware_')),
      )
    )
      found.add('firmware');
  }
  if (issue.code.startsWith('firmware_')) found.add('firmware');
  return found.size ? [...found] : ['review'];
}

function useHardwarePreview(intent: HardwareIntent | null) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{
    intent: HardwareIntent;
    attempt: number;
    preview?: Preview;
    error?: unknown;
  }>();
  const [previous, setPrevious] = useState<{ intent: HardwareIntent; preview: Preview } | null>(
    null,
  );
  useEffect(() => {
    if (!intent) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void previewHardwareConfiguration(intent, controller.signal).then(
        (preview) => {
          if (controller.signal.aborted) return;
          setPrevious({ intent, preview });
          setResult({ intent, attempt, preview });
        },
        (error: unknown) => {
          if (!controller.signal.aborted) setResult({ intent, attempt, error });
        },
      );
    }, 200);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [intent, attempt]);
  // Object identity ties a write to this edit, including an A → B → A sequence.
  const current = result?.intent === intent && result.attempt === attempt ? result : null;
  return {
    preview: current?.preview ?? null,
    previous,
    error: current?.error,
    pending: Boolean(intent && !current),
    retry: () => setAttempt((value) => value + 1),
  };
}

function Select({
  label,
  value,
  options,
  onChange,
  disabled,
  hint,
}: {
  label: string;
  value: string;
  options: readonly (readonly [string, string])[];
  onChange: (value: string) => void;
  disabled?: boolean;
  hint?: string;
}) {
  const id = useId();
  return (
    <div className="mc-field">
      <label htmlFor={id} className="fw-semibold">
        {label}
      </label>
      <select
        id={id}
        aria-describedby={hint ? `${id}-hint` : undefined}
        className="form-select form-select-sm"
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      >
        {!options.some(([key]) => key === value) && (
          <option value={value}>Current selection (not in available choices)</option>
        )}
        {options.map(([key, text]) => (
          <option key={key} value={key}>
            {text}
          </option>
        ))}
      </select>
      {hint && (
        <small id={`${id}-hint`} className="text-body-secondary">
          {hint}
        </small>
      )}
    </div>
  );
}

function Toggle({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
}) {
  return (
    <label className="form-check mc-toggle">
      <input
        className="form-check-input"
        type="checkbox"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span className="form-check-label">{label}</span>
    </label>
  );
}

function Facts({ items }: { items: readonly (readonly [string, ReactNode])[] }) {
  return (
    <dl className="mc-facts">
      {items.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function IssueList({
  preview,
  issues,
  onNavigate,
}: {
  preview: Preview;
  issues: Issue[];
  onNavigate?: (category: Category) => void;
}) {
  return (
    <ul className="mc-issues">
      {issues.map((issue, index) => {
        const parts = preview.effective.components
          .filter(({ id }) => issue.components.includes(id))
          .map(componentLabel);
        const links = categories.filter(({ id }) => issueCategories(issue, preview).includes(id));
        return (
          <li key={`${issue.code}-${index}`}>
            <div>
              <TriangleAlert size={14} aria-hidden="true" /> <strong>Blocking:</strong>{' '}
              {issue.message}
            </div>
            {parts.length > 0 && (
              <div className="small">Affected: {[...new Set(parts)].join(', ')}</div>
            )}
            {onNavigate && (
              <div className="mc-issue-links">
                {links.map(({ id, label }) => (
                  <button
                    key={id}
                    type="button"
                    className="btn btn-link btn-sm"
                    onClick={() => onNavigate(id)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function FirmwareField({
  recipe,
  route,
  selected,
  resolved,
  requiresChoice,
  disabled,
  onChange,
}: {
  recipe: Recipe;
  route: FirmwareRoute;
  selected: FirmwareSelection | undefined;
  resolved: FirmwareSelection | undefined;
  requiresChoice: boolean;
  disabled: boolean;
  onChange: (selected: FirmwareSelection | undefined) => void;
}) {
  const load = useCallback(
    (signal: AbortSignal) =>
      hardwareFirmwareChoicesForRoute(
        recipe.recipe.id,
        recipe.recipe.revision,
        route.route,
        signal,
      ),
    [recipe.recipe.id, recipe.recipe.revision, route.route],
  );
  const { state, reload } = useAsync(load);
  const choices = new Map<string, { selection: FirmwareSelection; source: string }>();
  if (state.status === 'success') {
    for (const selection of state.data.builtIn)
      choices.set(selectionKey(selection), { selection, source: 'Built-in' });
    for (const selection of state.data.approved) {
      const key = selectionKey(selection);
      if (!choices.has(key)) choices.set(key, { selection, source: 'Administrator-associated' });
    }
  }
  const labels = new Map(
    (state.status === 'success' ? (state.data.labels ?? []) : []).map((metadata) => [
      metadata.assetId,
      metadata,
    ]),
  );
  function firmwareLabel(selection: FirmwareSelection) {
    const metadata = labels.get(selection.assetId);
    return [metadata?.name ?? firmwareLabels[route.role], metadata?.vendor, metadata?.version]
      .filter(Boolean)
      .join(' · ');
  }
  const key = selected ? selectionKey(selected) : '';
  const options = [...choices].map(
    ([id, { selection, source }]) =>
      [id, `${firmwareLabel(selection)} · ${selection.format} · ${source}`] as const,
  );
  const component = route.component;
  const label = `${firmwareLabels[route.role]}${component.type === 'video' ? ` · ${displayLabel(component.model)}` : ''}`;
  return (
    <div className="mc-firmware">
      <Select
        label={label}
        value={key}
        disabled={disabled || state.status !== 'success'}
        options={[
          [
            '',
            requiresChoice
              ? 'Select firmware…'
              : resolved
                ? `Default: ${firmwareLabel(resolved)}`
                : 'Use recipe default',
          ],
          ...(selected && !choices.has(key)
            ? [[key, `${firmwareLabel(selected)} · unavailable`] as const]
            : []),
          ...options,
        ]}
        onChange={(value) => onChange(choices.get(value)?.selection)}
      />
      {state.status === 'loading' && (
        <p className="small mb-1" role="status">
          Loading exact route representations…
        </p>
      )}
      {state.status === 'error' && (
        <p className="small mb-1" role="alert">
          {describeError(state.error)}{' '}
          <button type="button" className="btn btn-link btn-sm" onClick={reload}>
            Retry choices
          </button>
        </p>
      )}
      <details className="small">
        <summary>Route and representation details</summary>
        <Facts
          items={[
            [
              'Mapping',
              component.type === 'rom'
                ? `${component.address.toString(16).toUpperCase()}h${component.aliases.length ? ` · reset alias ${component.aliases.map((alias) => `${alias.toString(16).toUpperCase()}h`).join(', ')}` : ''}`
                : componentLabel(component),
            ],
            ['Decoded size', `${route.bytes.toLocaleString()} bytes`],
            ['Exact route', <code>{route.route}</code>],
            [
              'Original SHA-256',
              (selected ?? resolved) ? (
                <code>{(selected ?? resolved)?.originalSha256}</code>
              ) : (
                'Not resolved'
              ),
            ],
            ['Representation', (selected ?? resolved)?.assetId ?? 'Not resolved'],
          ]}
        />
      </details>
    </div>
  );
}

function SavePresetDialog({
  source,
  draft,
  existing,
  close,
  onSaved,
}: {
  source: string;
  draft: HardwareIntent;
  existing?: CustomPreset;
  close: () => void;
  onSaved: (preset: CustomPreset) => void;
}) {
  const dialog = useRef<HTMLDivElement>(null);
  const first = useRef<HTMLInputElement>(null);
  const [name, setName] = useState(existing?.name ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [head, setHead] = useState<CustomPreset>();
  const [useHead, setUseHead] = useState(false);
  const conflict =
    error instanceof ApiRequestError && error.code === 'hardware_preset_revision_conflict';
  const parsed = hardwarePresetInput.safeParse({ name, intent: draft });
  useModalDialog(dialog, first, () => {
    if (!busy) close();
  });

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || !parsed.success || (conflict && !useHead)) return;
    setBusy(true);
    setError(null);
    try {
      const stored = existing
        ? await reviseHardwareUserPreset(existing.id, {
            ...parsed.data,
            expectedRevision: head && useHead ? head.revision : existing.revision,
          })
        : await saveHardwareUserPreset(parsed.data);
      onSaved(stored);
    } catch (failure) {
      setHead(undefined);
      setUseHead(false);
      setError(failure);
    } finally {
      setBusy(false);
    }
  }

  async function reloadHead() {
    if (!existing || busy) return;
    setBusy(true);
    try {
      setHead(await getHardwareUserPreset(existing.id));
    } catch (failure) {
      setError(
        new ApiRequestError(
          409,
          'hardware_preset_revision_conflict',
          `Could not reload the latest revision. ${describeError(failure)}`,
        ),
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-backdrop-custom">
      <div
        className="card restore-dialog mc-preset-dialog"
        ref={dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby="mc-save-title"
      >
        <form className="card-body" onSubmit={(event) => void submit(event)}>
          <h2 className="h5" id="mc-save-title">
            {existing ? 'Save a new preset revision' : 'Save as custom preset'}
          </h2>
          <p className="small">
            Source: {source}. Saves exact hardware and firmware choices. No VM or media is created.
          </p>
          <FormError error={error} />
          {conflict && !head && (
            <p>
              <button
                type="button"
                className="btn btn-sm btn-outline-secondary"
                disabled={busy}
                onClick={() => void reloadHead()}
              >
                Reload latest revision
              </button>
            </p>
          )}
          {head && (
            <div className="alert alert-warning small">
              The current version is {head.name}, revision {head.revision}. Your draft was kept and
              may differ from that revision. Saving appends a new revision without overwriting it.
              <details>
                <summary>Latest construction digest</summary>
                <code>{head.constructionDigest}</code>
              </details>
              <Toggle
                label={`Append my draft after revision ${head.revision}`}
                checked={useHead}
                onChange={setUseHead}
              />
            </div>
          )}
          <label className="mc-field">
            <span>Preset name</span>
            <input
              ref={first}
              className="form-control form-control-sm"
              value={name}
              maxLength={120}
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          <div className="mc-actions mt-3">
            <button
              type="submit"
              className="btn btn-primary"
              disabled={busy || !parsed.success || (conflict && !useHead)}
            >
              {busy ? 'Working…' : existing ? 'Append revision' : 'Save preset'}
            </button>
            <button
              type="button"
              className="btn btn-outline-secondary"
              onClick={close}
              disabled={busy}
            >
              Cancel
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

export function MachineConfiguratorPage() {
  return <MachineConfigurator />;
}

export function EditBrowserHardwarePage() {
  const { emulatorType, vmName } = useParams();
  const [query] = useSearchParams();
  const restore = query.has('restore') ? Number(query.get('restore')) : undefined;
  const load = useCallback(
    async (signal: AbortSignal): Promise<Edit> => {
      const vm = browserVmIdentitySchema.parse({ emulatorType, vmName });
      const current = await getVmHardwareRevision(vm, undefined, signal);
      const source =
        restore === undefined ? current : await getVmHardwareRevision(vm, restore, signal);
      return { vm, current, source, ...(restore !== undefined ? { restore } : {}) };
    },
    [emulatorType, vmName, restore],
  );
  const result = useAsync(load);
  if (result.state.status === 'loading')
    return <LoadingState label="Loading the exact hardware revision" />;
  if (result.state.status === 'error')
    return (
      <ErrorState
        title="Hardware could not be opened for editing"
        error={result.state.error}
        onRetry={result.reload}
      />
    );
  const edit = result.state.data;
  return (
    <MachineConfigurator
      key={`${edit.current.currentRevision}/${edit.restore ?? 'edit'}`}
      edit={edit}
      reloadEdit={result.reload}
    />
  );
}

export function BrowserHardwareHistoryPage() {
  const { emulatorType, vmName } = useParams();
  const [before, setBefore] = useState<number>();
  const load = useCallback(
    async (signal: AbortSignal) => {
      const vm = browserVmIdentitySchema.parse({ emulatorType, vmName });
      return { vm, history: await listVmHardwareRevisions(vm, before, signal) };
    },
    [emulatorType, vmName, before],
  );
  const result = useAsync(load);
  if (result.state.status === 'loading')
    return <LoadingState label="Loading hardware revision history" />;
  if (result.state.status === 'error')
    return (
      <ErrorState
        title="Hardware history could not be loaded"
        error={result.state.error}
        onRetry={result.reload}
      />
    );
  const { vm, history } = result.state.data;
  return (
    <section className="machine-configurator">
      <header className="mc-header">
        <div>
          <h1>Hardware revision history</h1>
          <p>Restoring hardware creates a new revision. It does not roll back disk contents.</p>
        </div>
        <Link to={browserVmRoute(vm)} className="btn btn-sm btn-outline-secondary">
          Back to VM
        </Link>
      </header>
      <ul className="list-group">
        {history.items.map((row) => (
          <li
            className="list-group-item d-flex gap-3 justify-content-between align-items-center flex-wrap"
            key={row.revision}
          >
            <div>
              <strong>
                Revision {row.revision} · {row.title}
              </strong>
              <div>
                {row.revision === history.currentRevision ? 'Current · ' : ''}
                {row.restoredFrom !== null ? `Restored from revision ${row.restoredFrom} · ` : ''}
                {row.diskAttached ? 'Disk attached' : 'No disk attached'}
                {row.createdAt
                  ? ` · ${new Date(row.createdAt).toLocaleString()}`
                  : ' · Original binding'}
              </div>
            </div>
            {row.revision !== history.currentRevision && (
              <Link
                className="btn btn-sm btn-outline-primary"
                to={`${browserVmRoute(vm)}/hardware-edit?restore=${row.revision}`}
              >
                Restore previous hardware
              </Link>
            )}
          </li>
        ))}
      </ul>
      {before !== undefined && (
        <button className="btn btn-link" onClick={() => setBefore(undefined)}>
          Latest revisions
        </button>
      )}
      {history.nextBefore !== null && (
        <button className="btn btn-link" onClick={() => setBefore(history.nextBefore ?? undefined)}>
          Older revisions
        </button>
      )}
    </section>
  );
}

function MachineConfigurator({ edit, reloadEdit }: { edit?: Edit; reloadEdit?: () => void } = {}) {
  const navigate = useNavigate();
  const catalog = useAsync(hardwareComponentCatalog);
  const systemPresets = useAsync(hardwareSystemPresetList);
  const firstSavedPage = useCallback(
    (signal: AbortSignal) => listHardwareUserPresets(undefined, signal),
    [],
  );
  const customPresets = useAsync(firstSavedPage);
  const [morePresets, setMorePresets] = useState<
    Awaited<ReturnType<typeof listHardwareUserPresets>>[]
  >([]);
  const [listBusy, setListBusy] = useState(false);
  const [listError, setListError] = useState<unknown>(null);
  const [mode, setMode] = useState<Mode>(edit ? 'customize' : 'system');
  const [category, setCategory] = useState<Category>(
    edit?.restore === undefined ? 'system' : 'review',
  );
  const [family, setFamily] = useState('');
  const [systemId, setSystemId] = useState('');
  const [presetFilter, setPresetFilter] = useState('');
  const [presetSearch, setPresetSearch] = useState('');
  const [intent, setIntent] = useState<HardwareIntent | null>(edit?.source.intent ?? null);
  const [base, setBase] = useState<HardwareIntent | null>(edit?.source.intent ?? null);
  const [firmwareReview, setFirmwareReview] = useState<FirmwareGroup[]>([]);
  const [saved, setSaved] = useState<CustomPreset>();
  const [savedRequest, setSavedRequest] = useState<{
    id: string;
    revision: number;
    cached?: boolean;
  }>();
  const [historyCursors, setHistoryCursors] = useState<number[]>([]);
  const [vmName, setVmName] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [description, setDescription] = useState('');
  const [blankDisk, setBlankDisk] = useState(edit?.current.diskAttached ?? false);
  const [diskDisposition, setDiskDisposition] = useState<'keep' | 'detach'>('keep');
  const [submitError, setSubmitError] = useState<unknown>(null);
  const [creating, setCreating] = useState(false);
  const [notice, setNotice] = useState('');
  const [saveDialog, setSaveDialog] = useState<'new' | 'append'>();
  const [confirmation, setConfirmation] = useState<{ message: string; action: () => void }>();
  const dialogOpener = useRef<HTMLElement | null>(null);
  const sectionHeading = useRef<HTMLHeadingElement>(null);
  const memoryFieldId = useId();
  const moveFocus = useRef(false);
  const {
    preview,
    previous,
    error: previewError,
    pending,
    retry: retryPreview,
  } = useHardwarePreview(intent);
  const savedId = savedRequest?.id;
  const before = historyCursors.at(-1);
  const loadHistory = useCallback(
    (signal: AbortSignal) =>
      savedId
        ? listHardwareUserPresetRevisions(savedId, before, signal)
        : Promise.resolve({ items: [], nextBefore: null }),
    [savedId, before],
  );
  const history = useAsync(loadHistory);
  const recipes = catalog.state.status === 'success' ? catalog.state.data.recipes : [];
  const families = [...new Set(recipes.map((recipe) => recipe.family))];
  const recipe = recipes.find(
    (item) => intent && recipeKey(item.recipe) === recipeKey(intent.recipe),
  );
  const systems = systemPresets.state.status === 'success' ? systemPresets.state.data : [];
  const system = systems.find(({ id }) => id === systemId);
  const allCustom = [
    ...(customPresets.state.status === 'success' ? customPresets.state.data.items : []),
    ...morePresets.flatMap((page) => page.items),
  ];
  const presetsById = new Map(allCustom.map((preset) => [preset.id, preset]));
  if (saved && (presetsById.get(saved.id)?.revision ?? 0) <= saved.revision)
    presetsById.set(saved.id, saved);
  const headFromHistory =
    before === undefined && history.state.status === 'success'
      ? history.state.data.items[0]
      : undefined;
  const listedHead = savedRequest ? presetsById.get(savedRequest.id) : undefined;
  const savedHead =
    headFromHistory && headFromHistory.revision > (listedHead?.revision ?? 0)
      ? headFromHistory
      : listedHead;
  const next = morePresets.length
    ? morePresets.at(-1)?.next
    : customPresets.state.status === 'success'
      ? customPresets.state.data.next
      : null;
  const visibleSystems = systems.filter((preset) => {
    const sourceRecipe = recipes.find(
      (item) => recipeKey(item.recipe) === recipeKey(preset.intent.recipe),
    );
    return (
      preset.id === systemId ||
      ((!presetFilter || preset.kind === presetFilter) &&
        [preset.name, sourceRecipe ? hardwareFamilyLabel(sourceRecipe.family) : '']
          .join(' ')
          .toLowerCase()
          .includes(presetSearch.trim().toLowerCase()))
    );
  });
  const previousForRecipe =
    previous && intent && recipeKey(previous.intent.recipe) === recipeKey(intent.recipe)
      ? previous
      : null;
  const sameTopology =
    previousForRecipe &&
    intent &&
    previousForRecipe.intent.display === intent.display &&
    (previousForRecipe.intent.hardDisk === null) === (intent.hardDisk === null);
  const activeRoutes =
    preview?.firmwareRoutes ??
    (sameTopology ? previousForRecipe.preview.firmwareRoutes : undefined) ??
    [];
  const staleSelections = preview?.firmwareRoutes
    ? (intent?.firmware?.filter(({ use }) => !activeRoutes.some((route) => route.use === use)) ??
      [])
    : [];
  const unresolved = activeRoutes.filter((route) => {
    const group = roleGroup(route.role);
    return (
      group &&
      firmwareReview.includes(group) &&
      !intent?.firmware?.some(({ use }) => use === route.use)
    );
  });
  const current = Boolean(
    intent &&
    preview?.definition &&
    !preview.issues.length &&
    !unresolved.length &&
    (!firmwareReview.length || preview.firmwareRoutes),
  );
  const identity = identitySchema.safeParse({
    vmName: vmName.trim(),
    displayName: displayName.trim() || null,
    description: description.trim() || null,
  });
  const canBlank = Boolean(preview?.blankDisk);
  const executionReady = Boolean(
    current &&
    preview?.runtime?.graphAdmitted &&
    preview.runtime.executionEnabled &&
    preview.creationToken,
  );
  const canCreate =
    executionReady &&
    (edit
      ? !edit.current.leaseActive && category === 'review'
      : identity.success && (!blankDisk || canBlank));
  const dirty = Boolean(base && intent && canonicalPcx86Json(base) !== canonicalPcx86Json(intent));
  const provenance =
    mode === 'saved' && saved
      ? `${saved.name} · Custom · Revision ${saved.revision}`
      : system && mode !== 'scratch'
        ? `${system.name} · ${presetLabel[system.kind]} · Revision ${system.intent.recipe.revision}`
        : recipe
          ? `${recipe.label} · Board recipe revision ${recipe.recipe.revision}`
          : 'No source selected';
  const summary = intent ? (preview ?? previous?.preview ?? null) : null;
  const sameRecipe = preview ?? previousForRecipe?.preview ?? null;
  const identityFields = (
    <div className="mc-fields">
      <label className="mc-field">
        <span>VM name</span>
        <input
          className="form-control form-control-sm"
          required
          value={vmName}
          autoComplete="off"
          onChange={(event) => setVmName(event.target.value)}
        />
      </label>
      <label className="mc-field">
        <span>Display name (optional)</span>
        <input
          className="form-control form-control-sm"
          value={displayName}
          onChange={(event) => setDisplayName(event.target.value)}
        />
      </label>
      <label className="mc-field mc-full">
        <span>Description (optional)</span>
        <textarea
          className="form-control form-control-sm"
          rows={2}
          value={description}
          onChange={(event) => setDescription(event.target.value)}
        />
      </label>
      {(vmName || displayName || description) && !identity.success && (
        <p className="mc-full text-danger small mb-0">{identity.error.issues[0]?.message}</p>
      )}
    </div>
  );
  const blankField = (
    <Select
      label="New disk contents"
      value={blankDisk ? 'blank' : ''}
      options={
        canBlank || blankDisk
          ? [
              ['', 'Leave empty'],
              ['blank', 'Create compatible blank disk'],
            ]
          : [['', 'Leave empty']]
      }
      onChange={(value) => setBlankDisk(value === 'blank')}
      hint={
        blankDisk && preview && !canBlank
          ? 'Blank media is no longer available for this geometry. Select Leave empty.'
          : preview && !canBlank
            ? 'No selected HDD geometry can take a persistent blank disk.'
            : 'No floppy or optical media is inserted.'
      }
    />
  );

  useEffect(() => {
    if (moveFocus.current) {
      sectionHeading.current?.focus();
      moveFocus.current = false;
    }
  }, [category, mode]);

  useEffect(() => {
    if (confirmation || saveDialog || !dialogOpener.current) return;
    const opener = dialogOpener.current;
    dialogOpener.current = null;
    opener.focus();
    if (document.activeElement !== opener) sectionHeading.current?.focus();
  }, [confirmation, saveDialog]);

  useEffect(() => {
    if (!savedRequest || savedRequest.cached) return;
    const controller = new AbortController();
    void getHardwareUserPreset(savedRequest.id, savedRequest.revision, controller.signal).then(
      (preset) => {
        if (controller.signal.aborted) return;
        setSaved(preset);
        setIntent(preset.intent);
        setBase(preset.intent);
      },
      (error: unknown) => {
        if (!controller.signal.aborted) setListError(error);
      },
    );
    return () => controller.abort();
  }, [savedRequest]);

  function chooseCategory(id: Category, focus = false) {
    if (focus && id === category && mode !== 'system') sectionHeading.current?.focus();
    else if (focus) moveFocus.current = true;
    if (mode === 'system') setMode('customize');
    setCategory(id);
  }

  function replaceDraft(
    action: () => void,
    message = 'Switching the source discards unsaved hardware changes.',
  ): void {
    if (dirty || firmwareReview.length) {
      dialogOpener.current = document.activeElement as HTMLElement | null;
      setConfirmation({ message, action });
    } else action();
  }

  function resetDraft(nextIntent: HardwareIntent | null) {
    setIntent(nextIntent ? { ...nextIntent } : null);
    setBase(nextIntent);
    setFirmwareReview([]);
    setBlankDisk(false);
    setSubmitError(null);
    setNotice('');
  }

  function switchMode(nextMode: Mode) {
    if (mode === nextMode || creating) return;
    if (mode === 'system' && nextMode === 'customize') {
      setMode(nextMode);
      setCategory('system');
      return;
    }
    replaceDraft(() => {
      setMode(nextMode);
      setCategory('system');
      setSavedRequest(undefined);
      setHistoryCursors([]);
      setSaved(undefined);
      setListError(null);
      resetDraft(
        nextMode === 'system' || nextMode === 'customize' ? (system?.intent ?? null) : null,
      );
    });
  }

  function chooseSystem(id: string) {
    if (id === systemId) return;
    replaceDraft(() => {
      setSystemId(id);
      resetDraft(systems.find((item) => item.id === id)?.intent ?? null);
    });
  }

  function chooseSaved(id: string, revision: number) {
    if (id === savedRequest?.id && revision === savedRequest.revision && !listError) return;
    replaceDraft(() => {
      if (id !== savedRequest?.id) setHistoryCursors([]);
      setListError(null);
      setSavedRequest(id ? { id, revision } : undefined);
      setSaved(undefined);
      resetDraft(null);
    });
  }

  async function loadMore() {
    if (!next || listBusy) return;
    setListBusy(true);
    setListError(null);
    try {
      const page = await listHardwareUserPresets(next);
      setMorePresets((pages) => [...pages, page]);
    } catch (error) {
      setListError(error);
    } finally {
      setListBusy(false);
    }
  }

  function changeIntent<K extends keyof HardwareIntent>(key: K, value: HardwareIntent[K]) {
    if (!intent || creating) return;
    const next = { ...intent, [key]: value };
    if (value === undefined) delete next[key];
    setSubmitError(null);
    setIntent(next);
  }

  function changeWithFirmware<K extends 'display' | 'hardDisk'>(
    key: K,
    value: HardwareIntent[K],
    group: FirmwareGroup,
  ) {
    if (!intent) return;
    if (key === 'hardDisk' && (value === null) === (intent.hardDisk === null)) {
      changeIntent(key, value);
      setBlankDisk(false);
      return;
    }
    const affected = new Set(
      activeRoutes.filter((route) => roleGroup(route.role) === group).map(({ use }) => use),
    );
    const proposed = { ...intent, [key]: value };
    if (value === undefined) delete proposed[key];
    const apply = () => {
      if (intent.firmware?.length)
        proposed.firmware = intent.firmware.filter(({ use }) => !affected.has(use));
      setIntent(proposed);
      setSubmitError(null);
      setFirmwareReview((current) => [...new Set([...current, group])]);
      if (key === 'hardDisk') setBlankDisk(false);
    };
    if (intent.firmware?.some(({ use }) => affected.has(use))) {
      dialogOpener.current = document.activeElement as HTMLElement | null;
      setConfirmation({
        message:
          'Changing this device clears its exact firmware selections. Review the affected routes before saving or creating.',
        action: apply,
      });
    } else apply();
  }

  function closeDialog() {
    setSaveDialog(undefined);
    setConfirmation(undefined);
  }

  async function create() {
    if (creating || !intent || !canCreate || !preview?.creationToken) return;
    if (edit) {
      setSubmitError(null);
      setCreating(true);
      try {
        await applyVmHardwareRevision(edit.vm, {
          intent,
          expectedRevision: edit.current.currentRevision,
          expectedPreviewToken: preview.creationToken,
          expectedServerDiskRevision: edit.current.serverDiskRevision,
          diskDisposition,
          ...(edit.restore !== undefined ? { restoreFrom: edit.restore } : {}),
        });
        void navigate(`${browserVmRoute(edit.vm)}/hardware-history`);
      } catch (error) {
        setSubmitError(error);
        if (error instanceof ApiRequestError && error.code === 'generated_preview_stale')
          retryPreview();
      } finally {
        setCreating(false);
      }
      return;
    }
    if (!identity.success) return;
    setSubmitError(null);
    setCreating(true);
    const preset =
      mode === 'system' && system
        ? { kind: 'system' as const, id: system.id, revision: system.intent.recipe.revision }
        : mode === 'saved' && saved && !dirty
          ? { kind: 'custom' as const, id: saved.id, revision: saved.revision }
          : undefined;
    try {
      const { vm } = await createGeneratedBrowserVm({
        ...identity.data,
        intent,
        expectedPreviewToken: preview.creationToken,
        ...(preset ? { preset } : {}),
        blankDisk,
      });
      void navigate(browserVmRoute(vm));
    } catch (error) {
      setSubmitError(error);
      if (error instanceof ApiRequestError && error.code === 'generated_preview_stale')
        retryPreview();
    } finally {
      setCreating(false);
    }
  }

  function handleSaved(preset: CustomPreset) {
    setSaved(preset);
    setSaveDialog(undefined);
    setMorePresets([]);
    customPresets.reload();
    if (mode === 'saved') {
      resetDraft(preset.intent);
      setSavedRequest({ id: preset.id, revision: preset.revision, cached: true });
      setHistoryCursors([]);
      history.reload();
    }
    setNotice(`Saved ${preset.name} · Custom · Revision ${preset.revision}. No VM was created.`);
  }

  function firmwareFields(routes: FirmwareRoute[]) {
    return routes.map((route) => (
      <FirmwareField
        key={`${route.use}:${route.route}`}
        recipe={recipe!}
        route={route}
        selected={intent?.firmware?.find(({ use }) => use === route.use)}
        resolved={(preview ?? (sameTopology ? previousForRecipe.preview : null))?.firmware.find(
          ({ use }) => use === route.use,
        )}
        requiresChoice={unresolved.includes(route)}
        disabled={creating}
        onChange={(selection) =>
          changeIntent('firmware', [
            ...(intent?.firmware?.filter(({ use }) => use !== route.use) ?? []),
            ...(selection ? [{ ...selection, use: route.use }] : []),
          ])
        }
      />
    ));
  }

  const systemPicker =
    systemPresets.state.status === 'loading' ? (
      <LoadingState label="Loading system presets" />
    ) : systemPresets.state.status === 'error' ? (
      <ErrorState
        title="System presets could not be loaded"
        error={systemPresets.state.error}
        onRetry={systemPresets.reload}
      />
    ) : (
      <>
        <div className="mc-fields">
          <label className="mc-field">
            <span>Search system presets</span>
            <input
              type="search"
              className="form-control form-control-sm"
              value={presetSearch}
              onChange={(event) => setPresetSearch(event.target.value)}
            />
          </label>
          <Select
            label="Preset type"
            value={presetFilter}
            onChange={setPresetFilter}
            options={[['', 'All types'], ...Object.entries(presetLabel)]}
          />
          <div className="mc-full">
            <Select
              label="System preset"
              value={systemId}
              onChange={chooseSystem}
              options={[
                ['', 'Choose a system preset…'],
                ...visibleSystems.map(
                  (preset) =>
                    [
                      preset.id,
                      `${preset.name} · ${presetLabel[preset.kind]} · Rev. ${preset.intent.recipe.revision}`,
                    ] as const,
                ),
              ]}
            />
          </div>
        </div>
        {!visibleSystems.length && (
          <p className="text-body-secondary small">No system presets match.</p>
        )}
        {system && (
          <details className="small">
            <summary>Source evidence</summary>
            <Facts
              items={[
                ['Source revision', <code>{system.evidence.revision}</code>],
                ['Source configuration', system.evidence.root],
                ['Definition digest', <code>{system.evidence.definitionDigest}</code>],
              ]}
            />
          </details>
        )}
      </>
    );

  const listing = [...presetsById.values()].sort(
    (a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id),
  );
  const revisionOptions = new Map<number, string>();
  if (history.state.status === 'success')
    for (const { revision, name } of history.state.data.items)
      revisionOptions.set(
        revision,
        `Revision ${revision} · ${name}${revision === savedHead?.revision ? ' (latest)' : ''}`,
      );
  if (savedRequest && !revisionOptions.has(savedRequest.revision))
    revisionOptions.set(savedRequest.revision, `Revision ${savedRequest.revision} (selected)`);
  const savedPicker = (
    <>
      {customPresets.state.status === 'loading' && <LoadingState label="Loading saved presets" />}
      {customPresets.state.status === 'error' && (
        <ErrorState
          title="Saved presets could not be loaded"
          error={customPresets.state.error}
          onRetry={customPresets.reload}
        />
      )}
      <Select
        label="Saved preset"
        value={savedRequest?.id ?? ''}
        options={[
          ['', listing.length ? 'Choose a saved preset…' : 'No saved presets loaded'],
          ...listing.map(
            ({ id, name, revision }) => [id, `${name} · Custom · Rev. ${revision}`] as const,
          ),
        ]}
        onChange={(id) => chooseSaved(id, presetsById.get(id)?.revision ?? 1)}
      />
      {next && (
        <button
          type="button"
          className="btn btn-sm btn-outline-secondary mb-2"
          disabled={listBusy}
          onClick={() => void loadMore()}
        >
          {listBusy ? 'Loading…' : 'Load more saved presets'}
        </button>
      )}
      {savedRequest && (
        <>
          <Select
            label="Saved revision"
            value={String(savedRequest.revision)}
            options={[...revisionOptions].map(([revision, label]) => [String(revision), label])}
            onChange={(value) => chooseSaved(savedRequest.id, Number(value))}
          />
          {history.state.status === 'loading' && (
            <p className="small" role="status">
              Loading preset history…
            </p>
          )}
          {history.state.status === 'error' && (
            <ErrorState
              title="Preset history could not be loaded"
              error={history.state.error}
              onRetry={history.reload}
            />
          )}
          <div className="mc-actions mb-2">
            {before !== undefined && (
              <button
                type="button"
                className="btn btn-sm btn-outline-secondary"
                onClick={() => setHistoryCursors((pages) => pages.slice(0, -1))}
              >
                Newer revisions
              </button>
            )}
            {history.state.status === 'success' && history.state.data.nextBefore !== null && (
              <button
                type="button"
                className="btn btn-sm btn-outline-secondary"
                onClick={() => {
                  const nextBefore =
                    history.state.status === 'success' ? history.state.data.nextBefore : null;
                  if (nextBefore !== null) setHistoryCursors((pages) => [...pages, nextBefore]);
                }}
              >
                Older revisions
              </button>
            )}
          </div>
        </>
      )}
      {savedRequest && !saved && !listError && (
        <p className="small" role="status">
          Loading exact preset revision…
        </p>
      )}
      <FormError error={listError} />
      {listError && savedRequest && !saved && (
        <button
          type="button"
          className="btn btn-sm btn-outline-secondary"
          onClick={() => chooseSaved(savedRequest.id, savedRequest.revision)}
        >
          Retry preset revision
        </button>
      )}
      {saved && (
        <details className="small">
          <summary>Frozen construction digest</summary>
          <code>{saved.constructionDigest}</code>
        </details>
      )}
    </>
  );

  const canChangeFirmwareRoute =
    !intent?.firmware?.length || Boolean(preview?.firmwareRoutes || sameTopology);
  let editor: ReactNode;
  if (mode === 'system') {
    editor = (
      <>
        {systemPicker}
        {!edit && (
          <>
            <h3 className="h6 mt-3">General information</h3>
            {identityFields}
          </>
        )}
        {blankField}
      </>
    );
  } else if (category === 'system') {
    const chipset = findPart(sameRecipe, 'chipset');
    const bus = findPart(sameRecipe, 'bus');
    editor = (
      <>
        {mode === 'customize' && !edit && systemPicker}
        {mode === 'saved' && savedPicker}
        {mode === 'scratch' && (
          <div className="mc-fields">
            <Select
              label="Machine family"
              value={family}
              options={[
                ['', 'Choose a machine family…'],
                ...families.map((key) => [key, hardwareFamilyLabel(key)] as const),
              ]}
              onChange={(value) =>
                replaceDraft(() => {
                  setFamily(value);
                  resetDraft(null);
                })
              }
            />
            <Select
              label="Motherboard / recipe"
              value={intent ? recipeKey(intent.recipe) : ''}
              disabled={!family}
              options={[
                ['', 'Choose a board recipe…'],
                ...recipes
                  .filter((item) => item.family === family)
                  .map((item) => [recipeKey(item.recipe), item.label] as const),
              ]}
              onChange={(value) =>
                replaceDraft(() =>
                  resetDraft(
                    recipes.find((item) => recipeKey(item.recipe) === value)?.defaultIntent ?? null,
                  ),
                )
              }
            />
          </div>
        )}
        {recipe && (
          <Facts
            items={[
              ['Family', hardwareFamilyLabel(recipe.family)],
              ['Board', recipe.label],
              ['Bus', bus ? `${bus.addressBits}-bit addressing` : 'Derived by preview'],
              ['Chipset', recipe.board.toUpperCase()],
              ...(chipset?.sw1
                ? [
                    [
                      'DIP switches',
                      `${chipset.sw1}${chipset.sw2 ? ` / ${chipset.sw2}` : ''} (fixed by recipe)`,
                    ] as const,
                  ]
                : []),
            ]}
          />
        )}
        <h3 className="h6 mt-3">General information</h3>
        {identityFields}
      </>
    );
  } else if (category === 'review') {
    editor = (
      <>
        <Facts
          items={[
            ['Origin', provenance],
            [
              'Construction',
              preview?.definition ? 'Generated PCx86 · version 2' : 'Not yet resolved',
            ],
            ['Qualification', preview ? statusLabels[preview.status] : 'Pending preview'],
            ['Execution', executionReady ? 'Available' : 'Not authorized by this preview'],
          ]}
        />
        {edit ? (
          <>
            <ReviewRevision edit={edit} preview={preview} />
            {edit.current.originalDisk && (
              <Select
                label="Existing hard disk"
                value={diskDisposition}
                options={[
                  ['keep', 'Keep current contents only if compatible'],
                  ['detach', 'Detach without deleting or changing existing contents'],
                ]}
                onChange={(value) => setDiskDisposition(value === 'detach' ? 'detach' : 'keep')}
              />
            )}
          </>
        ) : (
          <>
            {identityFields}
            {blankField}
          </>
        )}
        <p className="small text-body-secondary">
          The generated preview does not certify guest compatibility.
        </p>
        {preview?.definition && (
          <details className="small">
            <summary>Exact construction and firmware</summary>
            <Facts
              items={[
                ['Construction digest', <code>{preview.definition.digest}</code>],
                ...preview.firmware.map(
                  (entry) =>
                    [
                      `${firmwareLabels[activeRoutes.find(({ use }) => use === entry.use)?.role ?? 'expansion']} (${entry.use})`,
                      <>
                        {entry.format} · <code>{entry.originalSha256}</code>
                      </>,
                    ] as const,
                ),
              ]}
            />
          </details>
        )}
      </>
    );
  } else if (!recipe || !intent) {
    editor = (
      <p>
        Choose a recipe or preset in{' '}
        <button
          type="button"
          className="btn btn-link btn-sm"
          onClick={() => chooseCategory('system', true)}
        >
          System
        </button>{' '}
        first.
      </p>
    );
  } else if (category === 'cpu') {
    const effectiveCpu = findPart(sameRecipe, 'cpu');
    const memory = (role: 'conventional' | 'extended') =>
      sameRecipe?.effective.components.find((part) => part.type === 'ram' && part.role === role);
    const memoryField = (
      key: 'conventionalKiB' | 'extendedKiB',
      label: string,
      min: number,
      max: number,
      enabled: boolean,
    ) => {
      const bank = memory(key === 'conventionalKiB' ? 'conventional' : 'extended');
      const id = `${memoryFieldId}-${key}`;
      return (
        <div className="mc-field">
          <label htmlFor={id}>{label}</label>
          <input
            id={id}
            aria-describedby={`${id}-hint`}
            className="form-control form-control-sm"
            type="number"
            min={min}
            max={max}
            step={4}
            disabled={!enabled}
            placeholder={bank?.type === 'ram' ? String(bank.length / 1024) : undefined}
            value={intent[key] ?? ''}
            onChange={(event) =>
              changeIntent(key, event.target.value === '' ? undefined : Number(event.target.value))
            }
          />
          <small id={`${id}-hint`} className="text-body-secondary">
            {enabled
              ? 'Blank uses the recipe value. Sizes must be a multiple of 4 KiB.'
              : 'Fixed by the board recipe.'}
          </small>
        </div>
      );
    };
    editor = (
      <div className="mc-fields">
        <div className="mc-full">
          <Select
            label="CPU / clock"
            value={intent.cpu ? cpuKey(intent.cpu) : ''}
            options={[
              [
                '',
                effectiveCpu && !intent.cpu
                  ? `Recipe default · ${cpuLabel(effectiveCpu)}`
                  : 'Recipe default',
              ],
              ...recipe.options.cpu.map((cpu) => [cpuKey(cpu), cpuLabel(cpu)] as const),
            ]}
            onChange={(value) =>
              changeIntent(
                'cpu',
                recipe.options.cpu.find((option) => cpuKey(option) === value),
              )
            }
          />
        </div>
        {memoryField(
          'conventionalKiB',
          'Conventional memory (KiB)',
          4,
          640,
          recipe.options.conventionalMemory,
        )}
        {memoryField(
          'extendedKiB',
          'Extended memory (KiB)',
          0,
          32768,
          recipe.options.extendedMemory,
        )}
      </div>
    );
  } else if (category === 'firmware') {
    editor = (
      <>
        <p className="small text-body-secondary">
          Choose a built-in or administrator-associated representation for each exact active route.
          Mappings are read-only.
        </p>
        {!preview && (
          <p className="small text-body-secondary">
            An up-to-date preview is needed to show the active firmware routes.
          </p>
        )}
        {preview && !activeRoutes.length && (
          <p>No firmware routes were returned for this configuration.</p>
        )}
        {firmwareFields(activeRoutes)}
        {staleSelections.map(({ use, originalSha256 }) => (
          <p key={use} className="alert alert-warning small">
            The selected representation for {use} is no longer routed ({originalSha256.slice(0, 12)}
            …).
            <button
              type="button"
              className="btn btn-sm btn-link"
              onClick={() =>
                changeIntent(
                  'firmware',
                  intent.firmware?.filter((choice) => choice.use !== use),
                )
              }
            >
              Remove unresolved selection
            </button>
          </p>
        ))}
      </>
    );
  } else if (category === 'display') {
    const displays = preview?.effective.components.filter((part) => part.type === 'video') ?? [];
    editor = (
      <>
        <Select
          label="Video adapter"
          value={intent.display ?? ''}
          disabled={!canChangeFirmwareRoute}
          options={[
            ['', 'Recipe default'],
            ...recipe.options.display.map((value) => [value, displayLabel(value)] as const),
          ]}
          onChange={(value) =>
            changeWithFirmware(
              'display',
              recipe.options.display.find((option) => option === value),
              'display',
            )
          }
        />
        <Facts
          items={displays.map((display) => [
            displayLabel(display.model),
            display.model === 'm24-ogc'
              ? '32 KiB · Color monitor · 40/80-column 8×16 text · 320×200 and 640×200 CGA · 640×400 native graphics'
              : `${display.memoryBytes / 1024} KiB · ${display.screenWidth} × ${display.screenHeight}`,
          ])}
        />
        {firmwareFields(activeRoutes.filter((route) => roleGroup(route.role) === 'display'))}
      </>
    );
  } else if (category === 'input') {
    editor = (
      <div className="mc-fields">
        <Select
          label="Physical keyboard"
          value={intent.keyboard ?? ''}
          options={[
            ['', 'Recipe default'],
            ...recipe.options.keyboard.map(
              (value) => [value, physicalKeyboardLabel[value]] as const,
            ),
          ]}
          onChange={(value) =>
            changeIntent(
              'keyboard',
              recipe.options.keyboard.find((option) => option === value),
            )
          }
        />
        <Select
          label="Mouse"
          value={intent.mouse === null ? 'none' : String(intent.mouse ?? '')}
          options={[
            ['', 'Recipe default'],
            ['none', 'None'],
            ['1', 'Serial mouse · COM1'],
            ['2', 'Serial mouse · COM2'],
          ]}
          hint="A serial mouse requires the matching serial port in Expansion."
          onChange={(value) =>
            changeIntent(
              'mouse',
              value === 'none' ? null : portNumbers.find((port) => String(port) === value),
            )
          }
        />
        <p className="mc-full small text-body-secondary">
          The physical model is independent of guest layout and Workbench legend preferences.
        </p>
      </div>
    );
  } else if (category === 'storage') {
    const bays = findPart(sameRecipe, 'fdc')?.slots;
    const drives = intent.floppyDrives ?? bays?.map(({ capacityKiB }) => capacityKiB);
    const disk = findPart(sameRecipe, 'hdc');
    const bootDrive = disk?.slots[0]?.constraint;
    editor = (
      <>
        <div className="mc-fields">
          <Select
            label="Physical floppy drive count"
            value={intent.floppyDrives ? String(intent.floppyDrives.length) : ''}
            disabled={!drives?.length || Boolean(findPart(sameRecipe, 'chipset')?.sw1)}
            options={[
              ['', `Recipe default${bays ? ` (${bays.length})` : ''}`],
              ...[1, 2, 3, 4].map((n) => [String(n), String(n)] as const),
            ]}
            onChange={(value) =>
              changeIntent(
                'floppyDrives',
                value && drives?.length
                  ? Array.from({ length: Number(value) }, (_, index) => drives[index] ?? drives[0]!)
                  : undefined,
              )
            }
          />
          {drives?.map((size, index) => (
            <Select
              key={index}
              label={`Floppy ${['A', 'B', 'C', 'D'][index]}`}
              value={String(size)}
              disabled={Boolean(findPart(sameRecipe, 'chipset')?.sw1)}
              options={recipe.options.floppy.map(
                (value) => [String(value), floppyLabel(value)] as const,
              )}
              onChange={(value) =>
                changeIntent(
                  'floppyDrives',
                  drives.map((old, i) =>
                    i === index
                      ? (recipe.options.floppy.find((option) => String(option) === value) ?? old)
                      : old,
                  ),
                )
              }
            />
          ))}
          <div className="mc-full">
            <Select
              label="Fixed disk type"
              value={intent.hardDisk === null ? 'none' : String(intent.hardDisk?.driveType ?? '')}
              disabled={!canChangeFirmwareRoute}
              options={[
                ['', 'Recipe default'],
                ['none', 'No HDD controller'],
                ...recipe.options.hardDisk.map(
                  ({ driveType, chs }) =>
                    [String(driveType), `Type ${driveType} · ${diskGeometry(chs)}`] as const,
                ),
              ]}
              onChange={(value) =>
                changeWithFirmware(
                  'hardDisk',
                  value === 'none' ? null : value ? { driveType: Number(value) } : undefined,
                  'disk',
                )
              }
            />
          </div>
          <Select
            label="ATAPI CD-ROM"
            value={intent.cdRom === undefined ? '' : String(intent.cdRom)}
            options={[
              ['', 'Recipe default'],
              ['false', 'None'],
              ...(recipe.options.cdRom
                ? [['true', 'ATAPI CD-ROM · secondary PIO (empty)'] as const]
                : []),
            ]}
            hint={
              recipe.options.cdRom
                ? 'One empty drive for compatible data ISOs.'
                : 'Not offered by the current recipe/runtime catalog.'
            }
            onChange={(value) => changeIntent('cdRom', value === '' ? undefined : value === 'true')}
          />
          {blankField}
        </div>
        {disk && (
          <Facts
            items={[
              ['Controller', `${disk.model} · ${disk.interface === 'xt-dma' ? 'DMA' : 'PIO'}`],
              ['Drive table', disk.table],
              ['First slot', bootDrive ? diskGeometry(bootDrive.chs) : 'No fixed geometry'],
            ]}
          />
        )}
        <p className="small text-body-secondary">
          Physical bays are not mounted media. Only the first fixed disk can be provisioned.
        </p>
      </>
    );
  } else {
    const toggleOption = (key: 'speaker' | 'soundBlaster', label: string, supported = true) => (
      <Select
        label={label}
        value={intent[key] === undefined ? '' : String(intent[key])}
        options={[
          ['', 'Recipe default'],
          ['false', 'Off'],
          ...(supported ? [['true', 'On'] as const] : []),
        ]}
        onChange={(value) => changeIntent(key, value === '' ? undefined : value === 'true')}
      />
    );
    const explicitPorts = <T extends number>(values: readonly T[], label: (value: T) => string) =>
      Array.from({ length: 1 << values.length }, (_, mask) => {
        const ports = values.filter((_, i) => mask & (1 << i));
        return [ports.join(',') || 'none', ports.map(label).join(' + ') || 'None'] as const;
      });
    editor = (
      <>
        <div className="mc-fields">
          {toggleOption('speaker', 'PC speaker')}
          {toggleOption('soundBlaster', 'Sound Blaster 2.0', recipe.options.soundBlaster)}
          <Select
            label="Serial ports"
            value={intent.serial ? intent.serial.join(',') || 'none' : ''}
            options={[
              ['', 'Recipe default'],
              ...explicitPorts(portNumbers, (port) => `COM${port}`),
            ]}
            onChange={(value) =>
              changeIntent(
                'serial',
                value
                  ? portNumbers.filter((port) => value.split(',').includes(String(port)))
                  : undefined,
              )
            }
          />
          <Select
            label="Parallel adapters"
            value={intent.parallel ? intent.parallel.join(',') || 'none' : ''}
            options={[
              ['', 'Recipe default'],
              ...explicitPorts(parallelNumbers, (port) => `Adapter ${port}`),
            ]}
            onChange={(value) =>
              changeIntent(
                'parallel',
                value
                  ? parallelNumbers.filter((port) => value.split(',').includes(String(port)))
                  : undefined,
              )
            }
          />
        </div>
        <h3 className="h6 mt-3">Effective resource allocation</h3>
        {sameRecipe && (
          <Facts
            items={sameRecipe.effective.components.flatMap<readonly [string, string]>((part) => {
              if (part.type === 'soundblaster')
                return [
                  [
                    'Sound Blaster 2.0',
                    `I/O ${part.port.toString(16)}h · IRQ ${part.irq} · DMA ${part.dma}`,
                  ] as const,
                ];
              if (part.type === 'serial')
                return [[`COM${part.adapter}`, serialLabel(part.adapter)] as const];
              if (part.type === 'parallel')
                return [[`Adapter ${part.adapter}`, parallelLabel(part.adapter)] as const];
              return [];
            })}
          />
        )}
        <p className="small text-body-secondary">
          Resources are fixed by the adapter. Conflicts require an explicit change; nothing is
          removed automatically.
        </p>
      </>
    );
  }

  const section = categories.find(({ id }) => id === category)!;
  const sectionIssues =
    preview?.issues.filter(
      (issue) => category === 'review' || issueCategories(issue, preview).includes(category),
    ) ?? [];
  if (catalog.state.status === 'loading') return <LoadingState label="Loading hardware catalog" />;

  return (
    <section className="machine-configurator" aria-labelledby="mc-title">
      <header className="mc-header">
        <div>
          <h1 id="mc-title">
            {!edit
              ? 'Create browser VM'
              : edit.restore === undefined
                ? 'Edit hardware'
                : 'Restore previous hardware'}
          </h1>
          <p className="text-body-secondary mb-0">
            {edit
              ? `Current revision ${edit.current.currentRevision} · ${edit.current.title}`
              : 'Configure a private PCjs machine from the hardware catalog.'}
          </p>
        </div>
        <Link
          className="btn btn-sm btn-outline-secondary"
          to={edit ? `${browserVmRoute(edit.vm)}/hardware-history` : '/browser-vms/new'}
        >
          {edit ? 'Hardware revision history' : 'Open legacy Creator'}
        </Link>
      </header>
      {catalog.state.status === 'error' ? (
        <ErrorState
          title="Hardware catalog could not be loaded"
          error={catalog.state.error}
          onRetry={catalog.reload}
        />
      ) : (
        <div inert={Boolean(confirmation || saveDialog || creating)}>
          {!edit && (
            <div className="mc-modes" role="group" aria-label="Configuration mode">
              {modes.map(({ id, label, detail }) => (
                <button
                  key={id}
                  type="button"
                  className="mc-mode"
                  aria-pressed={mode === id}
                  onClick={() => switchMode(id)}
                >
                  <strong>{label}</strong>
                  <small>{detail}</small>
                </button>
              ))}
            </div>
          )}
          {edit?.current.leaseActive && (
            <p className="alert alert-warning">
              The Workbench is open. Complete or discard pending saves and close it before editing.{' '}
              <button type="button" className="btn btn-link btn-sm" onClick={reloadEdit}>
                Check again
              </button>
            </p>
          )}
          {notice && (
            <p className="alert alert-success py-2" role="status">
              {notice}
            </p>
          )}
          <div className={`mc-layout${mode === 'system' ? ' mc-quick' : ''}`}>
            {mode !== 'system' && (
              <nav className="mc-categories" aria-label="Hardware categories">
                {categories.map(({ id, label, Icon }) => {
                  const blocked =
                    (id === 'firmware' && unresolved.length > 0) ||
                    Boolean(
                      preview?.issues.some((issue) => issueCategories(issue, preview).includes(id)),
                    );
                  return (
                    <button
                      type="button"
                      key={id}
                      aria-current={category === id ? 'step' : undefined}
                      disabled={edit?.restore !== undefined && id !== 'review'}
                      aria-label={blocked ? `${label} (has blocking issues)` : undefined}
                      onClick={() => chooseCategory(id)}
                    >
                      <Icon size={16} aria-hidden="true" />
                      <span>{label}</span>
                      {blocked && (
                        <>
                          <TriangleAlert size={14} className="text-danger" aria-hidden="true" />
                        </>
                      )}
                    </button>
                  );
                })}
              </nav>
            )}
            <section className="mc-panel mc-editor" aria-labelledby="mc-section">
              <h2 id="mc-section" ref={sectionHeading} tabIndex={-1}>
                {mode === 'system' ? 'Choose a system preset' : section.label}
              </h2>
              {editor}
              {sectionIssues.length > 0 && mode !== 'system' && preview && (
                <IssueList preview={preview} issues={sectionIssues} />
              )}
            </section>
            <aside className="mc-panel mc-summary" aria-labelledby="mc-summary">
              <h2 id="mc-summary">Machine summary</h2>
              {pending && (
                <p className="small text-body-secondary" role="status">
                  Validating hardware…{summary ? ' Showing the previous preview.' : ''}
                </p>
              )}
              {previewError != null && (
                <div className="alert alert-danger py-2" role="alert">
                  {describeError(previewError)}
                  {summary ? ' The summary below is from the previous preview.' : ''}
                  <button type="button" className="btn btn-link btn-sm" onClick={retryPreview}>
                    Retry preview
                  </button>
                </div>
              )}
              {!intent && (
                <p className="text-body-secondary">
                  Choose a preset or board recipe to preview the hardware.
                </p>
              )}
              {summary && <MachineSummary preview={summary} blankDisk={blankDisk} />}
              {unresolved.length > 0 && (
                <p className="alert alert-warning py-2 small" role="status">
                  Select an exact representation for{' '}
                  {unresolved.map(({ role }) => firmwareLabels[role]).join(', ')} in{' '}
                  <button
                    type="button"
                    className="btn btn-link btn-sm"
                    onClick={() => chooseCategory('firmware', true)}
                  >
                    Firmware
                  </button>
                  .
                </p>
              )}
              {preview &&
                (preview.issues.length ? (
                  <IssueList
                    preview={preview}
                    issues={preview.issues}
                    onNavigate={(id) => chooseCategory(id, true)}
                  />
                ) : (
                  <p className="small mc-check">
                    <CircleCheck size={14} aria-hidden="true" /> No server-reported blockers.
                  </p>
                ))}
              <FormError error={submitError} />
              <div className="mc-summary-actions">
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={creating || !canCreate}
                  aria-describedby="mc-create-status"
                  onClick={() => void create()}
                >
                  {creating
                    ? edit
                      ? 'Applying…'
                      : 'Creating…'
                    : edit
                      ? 'Apply hardware revision'
                      : 'Create generated VM'}
                </button>
                <p id="mc-create-status" className="small text-body-secondary mb-0">
                  {edit
                    ? 'Review checks the current hardware revision and disk before applying.'
                    : !current
                      ? 'A current, valid hardware preview is required.'
                      : !executionReady
                        ? 'Generated creation is not authorized by this runtime preview.'
                        : !identity.success
                          ? 'Enter a valid VM name and metadata to continue.'
                          : blankDisk && !canBlank
                            ? 'Select Leave empty or choose a compatible HDD geometry.'
                            : 'Creates a private VM without starting it.'}
                </p>
                {!edit && (
                  <button
                    type="button"
                    className="btn btn-outline-secondary"
                    disabled={!current || creating}
                    aria-haspopup="dialog"
                    onClick={(event) => {
                      dialogOpener.current = event.currentTarget;
                      setSaveDialog('new');
                    }}
                  >
                    Save as custom preset
                  </button>
                )}
                {mode === 'saved' && saved && (
                  <button
                    type="button"
                    className="btn btn-outline-secondary"
                    disabled={
                      !current ||
                      creating ||
                      (savedHead?.revision ?? saved.revision) !== saved.revision
                    }
                    aria-haspopup="dialog"
                    onClick={(event) => {
                      dialogOpener.current = event.currentTarget;
                      setSaveDialog('append');
                    }}
                  >
                    Save a new preset revision
                  </button>
                )}
                {mode === 'saved' && saved && savedHead && saved.revision < savedHead.revision && (
                  <p className="small text-body-secondary mb-0">
                    Older revisions are immutable. Select the latest revision to append, or save
                    this draft as a separate preset.
                  </p>
                )}
                {mode === 'system' && system && (
                  <button
                    type="button"
                    className="btn btn-link btn-sm"
                    onClick={() => switchMode('customize')}
                  >
                    Customize this preset <ChevronRight size={14} aria-hidden="true" />
                  </button>
                )}
              </div>
            </aside>
          </div>
        </div>
      )}
      {confirmation && (
        <ConfirmDialog
          title="Replace hardware selections?"
          action="Continue"
          onClose={closeDialog}
          onConfirm={async () => {
            confirmation.action();
            closeDialog();
          }}
        >
          {confirmation.message}
        </ConfirmDialog>
      )}
      {saveDialog && intent && (
        <SavePresetDialog
          source={provenance}
          draft={intent}
          {...(saveDialog === 'append' && saved ? { existing: saved } : {})}
          close={closeDialog}
          onSaved={handleSaved}
        />
      )}
    </section>
  );
}

function MachineSummary({ preview, blankDisk }: { preview: Preview; blankDisk: boolean }) {
  const cpu = findPart(preview, 'cpu');
  const keyboard = findPart(preview, 'keyboard');
  const mouse = findPart(preview, 'mouse');
  const serial = preview.effective.components.filter(
    (part): part is PortComponent => part.type === 'serial',
  );
  const parallel = preview.effective.components.filter(
    (part): part is PortComponent => part.type === 'parallel',
  );
  const mousePort = serial.find(({ id }) => id === mouse?.serial);
  const floppy = findPart(preview, 'fdc');
  const disk = findPart(preview, 'hdc');
  const boot = disk?.slots[0]?.constraint;
  const sound = findPart(preview, 'soundblaster');
  const cd = preview.effective.expansions.includes('ATAPI CD-ROM');
  const speaker = findPart(preview, 'chipset')?.speaker;
  return (
    <>
      <p className="fw-semibold mb-1">{preview.effective.name}</p>
      <div className="mc-status">
        <span className="badge text-bg-secondary">{statusLabels[preview.status]}</span>
        <span className="badge text-bg-secondary">
          {preview.issues.length
            ? 'Blocked'
            : preview.runtime?.graphAdmitted
              ? 'Graph admitted'
              : 'Graph not admitted'}
        </span>
      </div>
      <Facts
        items={[
          ['CPU', cpu ? cpuLabel(cpu) : 'Not resolved'],
          ...(preview.nvramCapability
            ? ([['NVRAM persistence', nvramCapabilityLabel[preview.nvramCapability]]] as const)
            : []),
          ['Memory', `${preview.effective.ramKiB.toLocaleString()} KiB total`],
          ['Display', preview.effective.displays.map(displayLabel).join(' + ') || 'None'],
          ['Keyboard', keyboard ? physicalKeyboardLabel[keyboard.model] : 'None'],
          [
            'Mouse',
            mouse
              ? mousePort
                ? `Serial mouse · COM${mousePort.adapter}`
                : 'Serial mouse · unresolved port'
              : 'None',
          ],
          [
            'Floppy bays',
            floppy?.slots
              .map(({ id, capacityKiB }) => `${id}: ${floppyLabel(capacityKiB)}`)
              .join(' / ') ?? 'None',
          ],
          [
            'Fixed disk',
            disk ? (
              <>
                {disk.table} {disk.interface === 'xt-dma' ? 'DMA' : 'PIO'}
                {boot ? ` · Type ${boot.type} · ${diskGeometry(boot.chs)}` : ' · no fixed geometry'}
                <br />
                {blankDisk
                  ? preview.blankDisk
                    ? 'Blank disk requested'
                    : 'Blank disk not available'
                  : 'No media'}
              </>
            ) : (
              'No HDD controller'
            ),
          ],
          ['Sound', sound ? 'Sound Blaster 2.0 · 220h / IRQ 7 / DMA 1' : 'None'],
          ['PC speaker', speaker ? 'On' : 'Off'],
          ['CD-ROM', cd ? 'ATAPI CD-ROM · empty' : 'None'],
          ['Serial', serial.map(({ adapter }) => `COM${adapter}`).join(', ') || 'None'],
          ['Parallel', parallel.map(({ adapter }) => parallelLabel(adapter)).join(', ') || 'None'],
        ]}
      />
    </>
  );
}
