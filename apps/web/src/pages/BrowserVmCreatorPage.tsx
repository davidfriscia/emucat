import {
  browserVmRoute,
  createBrowserVmSchema,
  type BrowserCreatorConfiguration,
  type BrowserCreatorDisk,
} from '@emucat/contracts';
import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { createBrowserVm, fetchCreatorConfigurations } from '../api';
import { hardwareFamilyLabel, qualificationLabel } from '../browser-hardware-labels';
import { ErrorState, FormError, LoadingState } from '../components/States';
import { useAsync } from '../useAsync';

const reasons: Record<BrowserCreatorConfiguration['reasons'][number], string> = {
  revision_not_published: 'This revision is not published for new machines.',
  inventoried: 'This configuration has not been enabled for experimental use.',
  unsupported: 'This configuration is unsupported.',
  machine_not_representable: 'The runtime adapter cannot represent this hardware.',
  runtime_not_compatible: 'The required runtime version is not enabled.',
  firmware_binding_mismatch: 'The firmware bindings do not match this machine.',
  firmware_unavailable: 'Required firmware is missing or retired.',
  firmware_integrity_failed: 'Required firmware failed integrity verification.',
  firmware_verification_busy: 'Firmware verification is busy. Refresh and try again.',
  disk_template_unavailable: 'The selected disk template is unavailable.',
  construction_definition_invalid: 'The immutable construction definition failed verification.',
  construction_definition_unavailable: 'No verified definition is attached to this revision.',
  construction_runtime_unavailable: 'No verified runtime is enabled for this construction.',
  construction_retired: 'This construction or hardware revision is retired.',
  crosswalk_unresolved: 'This configuration has no reviewed construction attachment.',
  missing_capability: 'The runtime lacks a required hardware capability.',
  unsupported_parameter_combination: 'The runtime does not support this hardware combination.',
  unsupported_media_geometry: 'The runtime does not support this media geometry.',
  resource_budget_exceeded: 'This construction exceeds the runtime resource limits.',
  qualification_pending: 'This definition and runtime have not been qualified together.',
};

export function BrowserHardwareSummary({
  configuration,
  emptyDisk = false,
}: {
  configuration: BrowserCreatorConfiguration;
  emptyDisk?: boolean;
}) {
  const { cpu, cpuHz, conventionalBytes, extendedBytes, video, qualification, construction } =
    configuration;
  const conventionalLabel = conventionalMemoryLabel(configuration);
  return (
    <>
      <p className="mb-2">
        <strong>
          {configuration.bridgeProtocol === 3 ? 'ABI 3' : 'ABI 2 (Legacy)'} ·{' '}
          {emptyDisk ? 'No HDD selected' : qualificationLabel(qualification)}
        </strong>
        {' · '}
        {configuration.reasons.length ? 'Unavailable' : 'Technically available'}
      </p>
      {qualification === 'experimental' &&
        (!construction || configuration.reasons.length === 0) && (
          <p>Experimental hardware may not boot or work with every guest.</p>
        )}
      {emptyDisk && <p>The disk-specific qualification does not cover the empty slot.</p>}
      <dl className="vm-facts">
        <div>
          <dt>CPU</dt>
          <dd>
            {cpu ?? 'Unknown'}
            {cpuHz ? ` · ${cpuHz / 1_000_000} MHz` : ''}
          </dd>
        </div>
        <div>
          <dt>Memory</dt>
          <dd>
            {construction?.memoryBytes
              ? conventionalLabel && construction.memoryBytes !== conventionalBytes
                ? `${conventionalLabel} conventional · ${memoryLabel(construction.memoryBytes)} total`
                : memoryLabel(construction.memoryBytes)
              : conventionalBytes === null
                ? 'Unknown'
                : `${conventionalBytes / 1024} KiB conventional${extendedBytes ? ` + ${extendedBytes / 1024} KiB extended` : ''}`}
          </dd>
        </div>
        <div>
          <dt>Video</dt>
          <dd>{video ?? 'Unknown'}</dd>
        </div>
        {construction && (
          <>
            <div>
              <dt>Bus address width</dt>
              <dd>{construction.busAddressBits} bits</dd>
            </div>
            <div>
              <dt>Chipset</dt>
              <dd>{construction.chipset}</dd>
            </div>
            <div>
              <dt>Guest keyboard</dt>
              <dd>{construction.keyboard.toUpperCase()}</dd>
            </div>
            {construction.biosRevision && (
              <div>
                <dt>BIOS</dt>
                <dd>{construction.biosRevision}</dd>
              </div>
            )}
            <div>
              <dt>Declared peripherals</dt>
              <dd>{construction.peripherals.join(', ') || 'None'}</dd>
            </div>
          </>
        )}
        <div>
          <dt>Floppy bays</dt>
          <dd>
            {configuration.floppyBays
              .map(({ id, capacityKiB }) => `${id}: ${capacityKiB} KiB`)
              .join(', ') || 'No supported bays'}
          </dd>
        </div>
        <div>
          <dt>Fixed disk controller</dt>
          <dd>
            {construction
              ? construction.diskController
                ? `${construction.diskController} · ${construction.diskTable} disk table`
                : 'No controller'
              : configuration.diskSlots.map(({ controller }) => controller).join(', ') ||
                'No supported controller'}
          </dd>
        </div>
        <div>
          <dt>Required firmware</dt>
          <dd>
            {construction
              ? construction.firmwareUses.map((role) => role.replaceAll('-', ' ')).join(', ')
              : configuration.firmware.map(({ label }) => label).join(', ') ||
                'Not resolved by the adapter'}
          </dd>
        </div>
      </dl>
      {configuration.reasons.length > 0 && (
        <ul>
          {configuration.reasons.map((reason) => (
            <li key={reason}>{reasons[reason]}</li>
          ))}
        </ul>
      )}
    </>
  );
}

const keyOf = (item: BrowserCreatorConfiguration) =>
  `${item.profileId}/${item.revision}/${item.tupleId}${item.bridgeProtocol === 3 ? '/abi3' : ''}`;

const memoryLabel = (bytes: number) =>
  bytes % (1024 * 1024) === 0 ? `${bytes / (1024 * 1024)} MiB` : `${bytes / 1024} KiB`;
const conventionalMemoryLabel = ({
  conventionalBytes,
  extendedBytes,
}: BrowserCreatorConfiguration) =>
  extendedBytes === 0 && conventionalBytes ? memoryLabel(conventionalBytes) : null;
const storageGroup = (item: BrowserCreatorConfiguration) => item.construction?.deskProStorageGroup;
const configurationKey = (item: BrowserCreatorConfiguration) => storageGroup(item) ?? keyOf(item);
const available = (item: BrowserCreatorConfiguration) => item.reasons.length === 0;

function configurationLabel(item: BrowserCreatorConfiguration) {
  const construction = item.construction;
  const title =
    construction?.deskProStorageGroup && construction.memoryBytes
      ? [
          `${conventionalMemoryLabel(item) ?? memoryLabel(construction.memoryBytes)} RAM`,
          item.video && `IBM ${item.video}`,
          construction.biosRevision,
          construction.keyboard.toUpperCase(),
          item.floppyBays.map(({ id, capacityKiB }) => `${id}: ${capacityKiB} KiB`).join(' / '),
        ]
          .filter(Boolean)
          .join(', ')
      : item.title;
  return [
    title,
    ...(!storageGroup(item) ? [`Rev. ${item.revision}`] : []),
    item.bridgeProtocol === 3 ? 'ABI 3' : 'ABI 2 (Legacy)',
    ...(!storageGroup(item) ? [qualificationLabel(item.qualification)] : []),
    ...(item.reasons.length ? ['Unavailable'] : []),
  ].join(' · ');
}

const compaqNominalMB = new Map([
  [1, 10],
  [2, 20],
  [5, 50],
]);
function diskLabel(disk: BrowserCreatorDisk) {
  const nominal = disk.controller === 'COMPAQ' ? compaqNominalMB.get(disk.driveType) : undefined;
  const bytes = `${disk.logicalBytes.toLocaleString()} bytes`;
  return `${disk.controller} Type ${disk.driveType} · ${nominal ? `${nominal} MB` : bytes} · ${disk.chs.join(' × ')} (CHS × sector bytes)${nominal ? ` · ${bytes}` : ''}`;
}

export function BrowserVmCreatorPage() {
  const navigate = useNavigate();
  const [q, setQuery] = useState('');
  const [family, setFamily] = useState('');
  const [configurationId, setConfigurationId] = useState('');
  const [includeUnavailable, setIncludeUnavailable] = useState(false);
  const [disk, setDisk] = useState('');
  const [vmName, setVmName] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [description, setDescription] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const { state, reload } = useAsync(fetchCreatorConfigurations);
  const query = q.trim().toLowerCase();
  const groups = new Map<string, BrowserCreatorConfiguration[]>();
  if (state.status === 'success') {
    for (const item of state.data) {
      const key = configurationKey(item);
      const entries = groups.get(key);
      if (entries) entries.push(item);
      else groups.set(key, [item]);
    }
  }
  const items = [...groups.values()].flatMap((members) => {
    const representative =
      members.find(
        (item) =>
          available(item) && item.diskSlots[0]?.templates.some(({ id }) => id === 'compaq-type-5'),
      ) ??
      members.find(available) ??
      members[0]!;
    return (includeUnavailable || available(representative)) &&
      members.some((item) =>
        [
          hardwareFamilyLabel(item.family, item.familyTitle),
          item.family,
          item.profileTitle,
          item.profileId,
          configurationLabel(item),
          item.title,
          item.tupleId,
        ].some((value) => value.toLowerCase().includes(query)),
      )
      ? [representative]
      : [];
  });
  const families = new Map(
    items.map((item) => [item.family, hardwareFamilyLabel(item.family, item.familyTitle)]),
  );
  const options = items.filter((item) => item.family === family);
  const labelCounts = new Map<string, number>();
  for (const item of options) {
    const label = configurationLabel(item);
    labelCounts.set(label, (labelCounts.get(label) ?? 0) + 1);
  }
  const representative = options.find((item) => configurationKey(item) === configurationId);
  const diskChoices = new Map<
    string,
    { item: BrowserCreatorConfiguration; template: BrowserCreatorDisk }
  >();
  for (const item of representative ? (groups.get(configurationId) ?? []) : []) {
    for (const template of item.diskSlots[0]?.templates ?? []) {
      const previous = diskChoices.get(template.id)?.item;
      if (
        !previous ||
        (available(item) && !available(previous)) ||
        (available(item) === available(previous) && item.revision > previous.revision)
      )
        diskChoices.set(template.id, { item, template });
    }
  }
  const selected = disk ? diskChoices.get(disk)?.item : representative;
  function resetSelection() {
    setFamily('');
    setConfigurationId('');
    setDisk('');
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || !selected || selected.reasons.length) return;
    setError(null);
    const parsed = createBrowserVmSchema.safeParse({
      emulatorType: 'pcjs',
      vmName: vmName.trim(),
      displayName: displayName.trim() || null,
      description: description || null,
      hardware: {
        profileId: selected.profileId,
        revision: selected.revision,
        tupleId: selected.tupleId,
      },
      diskTemplateId: disk || null,
      ...(selected.construction
        ? { constructionDigest: selected.construction.definitionDigest }
        : {}),
    });
    if (!parsed.success) {
      setError(new Error(parsed.error.issues[0]?.message ?? 'Review your selections'));
      return;
    }
    setBusy(true);
    try {
      const vm = await createBrowserVm(parsed.data);
      void navigate(browserVmRoute(vm));
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <title>Create browser VM · EmuCat</title>
      <h1 className="h3">Create browser VM</h1>
      <p>
        Create a private PCjs machine. Native virtual machines are registered separately through an
        Agent.
      </p>
      <form onSubmit={(event) => void submit(event)}>
        <fieldset disabled={busy}>
          <legend className="h5">General information</legend>
          <label className="form-label" htmlFor="creator-name">
            VM name
          </label>
          <input
            id="creator-name"
            className="form-control mb-2"
            required
            maxLength={64}
            value={vmName}
            onChange={(event) => setVmName(event.target.value)}
          />
          <label className="form-label" htmlFor="creator-display">
            Display name (optional)
          </label>
          <input
            id="creator-display"
            className="form-control mb-2"
            maxLength={255}
            value={displayName}
            onChange={(event) => setDisplayName(event.target.value)}
          />
          <label className="form-label" htmlFor="creator-description">
            Description (optional)
          </label>
          <textarea
            id="creator-description"
            className="form-control mb-3"
            maxLength={10000}
            value={description}
            onChange={(event) => setDescription(event.target.value)}
          />
          <p>
            <strong>Browser engine:</strong> PCjs (PCx86 2.30)
          </p>
        </fieldset>
        <fieldset disabled={busy} className="mb-3">
          <legend className="h5">Hardware and storage</legend>
          <label className="form-label" htmlFor="creator-search">
            Search families and configurations
          </label>
          <input
            id="creator-search"
            className="form-control mb-2"
            maxLength={100}
            value={q}
            onChange={(event) => {
              setQuery(event.target.value);
              resetSelection();
            }}
          />
          <div className="form-check mb-2">
            <input
              id="creator-unavailable"
              className="form-check-input"
              type="checkbox"
              checked={includeUnavailable}
              onChange={(event) => {
                setIncludeUnavailable(event.target.checked);
                resetSelection();
              }}
            />
            <label className="form-check-label" htmlFor="creator-unavailable">
              Show unavailable configurations
            </label>
          </div>
          {state.status === 'loading' && <LoadingState label="Loading hardware configurations" />}
          {state.status === 'error' && (
            <ErrorState
              title="Hardware configurations could not be loaded"
              error={state.error}
              onRetry={reload}
            />
          )}
          {state.status === 'success' && (
            <>
              {items.length === 0 && (
                <p>No {includeUnavailable ? '' : 'available '}configurations match.</p>
              )}
              <label className="form-label" htmlFor="creator-family">
                Hardware family
              </label>
              <select
                id="creator-family"
                className="form-select mb-2"
                value={family}
                onChange={(event) => {
                  setFamily(event.target.value);
                  setConfigurationId('');
                  setDisk('');
                }}
              >
                <option value="">Select a family</option>
                {[...families]
                  .sort((a, b) => a[1].localeCompare(b[1]))
                  .map(([id, name]) => (
                    <option key={id} value={id}>
                      {name}
                    </option>
                  ))}
              </select>
              <label className="form-label" htmlFor="creator-tuple">
                Configuration
              </label>
              <select
                id="creator-tuple"
                className="form-select mb-3"
                disabled={!family}
                value={configurationId}
                onChange={(event) => {
                  setConfigurationId(event.target.value);
                  setDisk('');
                }}
              >
                <option value="">Select an exact configuration</option>
                {options.map((item) => {
                  const label = configurationLabel(item);
                  return (
                    <option key={configurationKey(item)} value={configurationKey(item)}>
                      {label}
                      {(labelCounts.get(label) ?? 0) > 1 ? ` · ${item.tupleId}` : ''}
                    </option>
                  );
                })}
              </select>
            </>
          )}
          {representative && selected && (
            <>
              <BrowserHardwareSummary
                configuration={selected}
                emptyDisk={!!storageGroup(selected) && !disk}
              />
              <p>CPU, memory, video, firmware and floppy drives are fixed by this configuration.</p>
              {representative.diskSlots.map((slot) => (
                <div key={slot.id}>
                  <label className="form-label" htmlFor="creator-disk">
                    Compatible storage configuration · slot {slot.id} ({slot.controller})
                  </label>
                  <select
                    id="creator-disk"
                    className="form-select"
                    disabled={diskChoices.size === 0}
                    value={disk}
                    onChange={(event) => setDisk(event.target.value)}
                  >
                    <option value="">Leave empty</option>
                    {[...diskChoices.values()]
                      .sort((a, b) => a.template.driveType - b.template.driveType)
                      .map(({ item, template }) => (
                        <option key={template.id} value={template.id}>
                          {diskLabel(template)}
                          {storageGroup(item)
                            ? ` · ${available(item) ? qualificationLabel(item.qualification) : 'Unavailable'}`
                            : ''}
                        </option>
                      ))}
                  </select>
                  {slot.controller === 'XT' && disk === '' && (
                    <p className="form-text">
                      With no disk attached, the Xebec adapter reports 1701 at startup. Press F1 to
                      continue with a bootable floppy in drive A.
                    </p>
                  )}
                </div>
              ))}
              <p className="mt-2">
                New disks are blank. Use the Workbench save controls to persist guest changes where
                supported.
              </p>
            </>
          )}
        </fieldset>
        <FormError error={error} />
        <button
          type="submit"
          className="btn btn-primary me-2"
          disabled={busy || !selected || selected.reasons.length > 0}
        >
          Create private VM
        </button>
        <Link to="/" className="btn btn-outline-secondary">
          Back to catalog
        </Link>
      </form>
    </>
  );
}
