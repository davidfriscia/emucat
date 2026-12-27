import { createHash, randomUUID } from 'node:crypto';
import {
  canonicalPcx86Json,
  generatedConstruction,
  hardwareIntent,
  persistentHardDiskBinding,
  vmHardwareHistory,
  vmHardwareRevision,
  type BrowserVmIdentity,
  type CommitVmHardware,
  type GeneratedConstruction,
} from '@emucat/contracts';
import type { FastifyBaseLogger } from 'fastify';
import type { Pool, PoolConnection, RowDataPacket } from 'mysql2/promise';
import { withTransaction } from '../db/pool.js';
import { ApiError } from '../errors.js';
import { vmNotDeleting } from '../cleanup/vm-deletion-reservations.js';
import { displayOf, part, resolveSeed } from '../hardware-configuration/catalog.js';
import {
  findGeneratedBinding,
  matchesGeneratedPreview,
  previewGeneratedMachine,
  resolveGeneratedLaunch,
  type GeneratedBinding,
  type GeneratedMachineOptions,
} from './generated-machine.js';
import { PersistentMediaStore } from './persistent-media.js';

const same = (left: unknown, right: unknown) =>
  canonicalPcx86Json(left) === canonicalPcx86Json(right);
const json = (value: string | object) => (typeof value === 'string' ? JSON.parse(value) : value);
const missing = () =>
  new ApiError(404, 'hardware_revision_not_found', 'Editable PCjs hardware was not found');
const stale = () =>
  new ApiError(409, 'hardware_revision_changed', 'Hardware changed; reload before applying');
const active = () =>
  new ApiError(
    409,
    'hardware_workbench_active',
    'Close the Workbench and complete or discard pending saves before editing hardware',
  );

async function requireBinding(
  db: Pool | PoolConnection,
  owner: string,
  vm: BrowserVmIdentity,
  at?: number,
) {
  const binding = await findGeneratedBinding(db, owner, vm, at);
  if (!binding) throw missing();
  return binding;
}

async function ownLocked(db: PoolConnection, owner: string, vm: BrowserVmIdentity) {
  const [[row]] = await db.execute<(RowDataPacket & { id: string })[]>(
    `SELECT storage_id AS id FROM browser_vms v
     WHERE emulator_type = ? AND vm_name = ? AND owner_user_id = ? AND ${vmNotDeleting('v')} FOR UPDATE`,
    [vm.emulatorType, vm.vmName, owner],
  );
  if (!row) throw missing();
  return row.id;
}

type LeaseRow = RowDataPacket & { token: string; epoch: number; active: number };
async function workbenchLease(db: Pool | PoolConnection, id: string) {
  const [[row]] = await db.execute<LeaseRow[]>(
    'SELECT token, epoch, expires_at > UTC_TIMESTAMP(3) AS active FROM browser_generated_workbench_leases WHERE vm_id = ?',
    [id],
  );
  return row;
}

export async function maintainHardwareLease(
  pool: Pool,
  owner: string,
  vm: BrowserVmIdentity,
  revision: number | null,
  token: string,
  epoch: number,
  release = false,
) {
  return withTransaction(pool, async (db) => {
    const id = await ownLocked(db, owner, vm);
    if (release) {
      await db.execute(
        'DELETE FROM browser_generated_workbench_leases WHERE vm_id = ? AND token = ? AND epoch = ?',
        [id, token, epoch],
      );
      return;
    }
    const binding = await findGeneratedBinding(db, owner, vm);
    if ((binding?.hardware_revision ?? null) !== revision) throw stale();
    const lease = await workbenchLease(db, id);
    if (lease?.active && lease.token !== token) throw active();
    if (lease?.token === token && lease.epoch > epoch) throw stale();
    await db.execute(
      `INSERT INTO browser_generated_workbench_leases (vm_id, token, epoch, expires_at)
       VALUES (?, ?, ?, TIMESTAMPADD(SECOND, 90, UTC_TIMESTAMP(3)))
       ON DUPLICATE KEY UPDATE token = VALUES(token), epoch = VALUES(epoch), expires_at = VALUES(expires_at)`,
      [id, token, epoch],
    );
  });
}

export async function duringGeneratedDiskWrite<T>(
  pool: Pool,
  owner: string,
  vm: BrowserVmIdentity,
  log: FastifyBaseLogger,
  run: () => Promise<T>,
) {
  const token = randomUUID();
  const marked = await withTransaction(pool, async (db) => {
    const binding = await findGeneratedBinding(db, owner, vm);
    if (!binding) return null;
    const id = await ownLocked(db, owner, vm);
    await db.execute(
      'DELETE FROM browser_generated_disk_writes WHERE vm_id = ? AND expires_at <= UTC_TIMESTAMP(3)',
      [id],
    );
    await db.execute(
      'INSERT INTO browser_generated_disk_writes (vm_id, token, expires_at) VALUES (?, ?, TIMESTAMPADD(SECOND, 90, UTC_TIMESTAMP(3)))',
      [id, token],
    );
    return id;
  });
  try {
    return await run();
  } finally {
    if (marked)
      try {
        await pool.execute(
          'DELETE FROM browser_generated_disk_writes WHERE vm_id = ? AND token = ?',
          [marked, token],
        );
      } catch (error) {
        log.error({ err: error }, 'Generated disk write marker will expire');
      }
  }
}
const definitionOf = (binding: GeneratedBinding) =>
  generatedConstruction.parse(json(binding.definition));
function diskTopology(definition: GeneratedConstruction) {
  return {
    controller: part(definition.components, 'hdc') ?? null,
    firmware: definition.firmware
      .filter(({ role }) => role === 'bios' || role === 'disk-option')
      .map(({ role, decoded, consumer }) => ({ role, decoded, consumer })),
    mappings: definition.components.filter(
      (component) =>
        component.type === 'rom' && (component.role === 'bios' || component.role === 'disk-option'),
    ),
  };
}

async function reconstruct(
  pool: Pool,
  options: GeneratedMachineOptions,
  binding: GeneratedBinding,
  secret: string,
) {
  if (binding.revision_intent) return hardwareIntent.parse(json(binding.revision_intent));
  const current = await resolveGeneratedLaunch(pool, options, binding, false);
  const { definition } = current;
  const recipe = definition.generation.recipe;
  const seed = resolveSeed(recipe);
  if (!seed) throw missing();
  const graph = definition.components;
  const base = seed.components;
  const changed = <T>(a: T, b: T) => (same(a, b) ? undefined : a);
  const cpu = part(graph, 'cpu')!;
  const ram = (components: typeof graph, role: 'conventional' | 'extended') =>
    (components.flatMap((item) =>
      item.type === 'ram' && item.role === role ? [item.length] : [],
    )[0] ?? 0) / 1024;
  const fdc = (components: typeof graph) =>
    part(components, 'fdc')!.slots.map(({ capacityKiB }) => capacityKiB);
  const hdc = (components: typeof graph) => {
    const constraint = part(components, 'hdc')?.slots[0]?.constraint;
    return constraint ? { driveType: constraint.type } : null;
  };
  const ports = (components: typeof graph, type: 'serial' | 'parallel') =>
    components.flatMap((item) => (item.type === type && 'adapter' in item ? [item.adapter] : []));
  const mouse = (components: typeof graph) => {
    const port = part(components, 'mouse')?.serial;
    return (
      components.flatMap((item) =>
        item.id === port && 'adapter' in item ? [item.adapter] : [],
      )[0] ?? null
    );
  };
  const draft = {
    recipe,
    cpu: changed(
      { model: cpu.model, hz: cpu.hz },
      { model: part(base, 'cpu')!.model, hz: part(base, 'cpu')!.hz },
    ),
    conventionalKiB: changed(ram(graph, 'conventional'), ram(base, 'conventional')),
    extendedKiB: changed(ram(graph, 'extended'), ram(base, 'extended')),
    display: changed(displayOf(graph), displayOf(base)),
    keyboard: changed(part(graph, 'keyboard')!.model, part(base, 'keyboard')!.model),
    floppyDrives: changed(fdc(graph), fdc(base)),
    hardDisk: changed(hdc(graph), hdc(base)),
    mouse: changed(mouse(graph), mouse(base)),
    speaker: changed(part(graph, 'chipset')!.speaker, part(base, 'chipset')!.speaker),
    soundBlaster: changed(
      Boolean(part(graph, 'soundblaster')),
      Boolean(part(base, 'soundblaster')),
    ),
    cdRom: changed(Boolean(part(graph, 'atapi')), Boolean(part(base, 'atapi'))),
    firmware: current.editorFirmware,
  };
  const serial = ports(graph, 'serial');
  const parallel = ports(graph, 'parallel');
  for (const [s, p] of [
    [changed(serial, ports(base, 'serial')), changed(parallel, ports(base, 'parallel'))],
    [serial, changed(parallel, ports(base, 'parallel'))],
    [changed(serial, ports(base, 'serial')), parallel],
    [serial, parallel],
  ]) {
    const result = hardwareIntent.safeParse({ ...draft, serial: s, parallel: p });
    if (!result.success) continue;
    const intent = result.data;
    const preview = await previewGeneratedMachine(pool, options, intent, secret);
    if (preview.definition?.digest === definition.digest) return intent;
  }
  throw new ApiError(
    409,
    'hardware_revision_not_editable',
    'This binding does not round-trip through the current configurator',
  );
}

type Entry = RowDataPacket & {
  revision: number;
  digest: string;
  title: string;
  createdAt: Date;
  restoredFrom: number | null;
  diskAttached: number;
};
async function historyRows(
  db: Pool | PoolConnection,
  id: string,
  before: number,
): Promise<ReturnType<typeof vmHardwareHistory.parse>['items']> {
  const [rows] = await db.execute<Entry[]>(
    `SELECT revision, definition_digest AS digest, title, created_at AS createdAt,
            restored_from AS restoredFrom, disk_attached AS diskAttached
     FROM browser_generated_hardware_revisions WHERE vm_id = ? AND revision < ?
     ORDER BY revision DESC LIMIT 51`,
    [id, before],
  );
  return rows.map(({ revision, digest, title, createdAt, restoredFrom, diskAttached }) => ({
    revision,
    digest,
    title,
    createdAt: createdAt.toISOString(),
    restoredFrom,
    diskAttached: Boolean(diskAttached),
  }));
}
const originalEntry = (row: GeneratedBinding) => ({
  revision: 1,
  digest: row.definition_digest,
  title: row.title,
  createdAt: null,
  restoredFrom: null,
  diskAttached: Boolean(row.original_disk),
});

export async function listHardwareRevisions(
  pool: Pool,
  owner: string,
  vm: BrowserVmIdentity,
  before?: number,
) {
  const head = await requireBinding(pool, owner, vm);
  const rows = await historyRows(pool, head.vm_id, before ?? 0x80000000);
  if (rows.length <= 50 && (before ?? 2) > 1)
    rows.push(originalEntry(await requireBinding(pool, owner, vm, 1)));
  return vmHardwareHistory.parse({
    currentRevision: head.hardware_revision,
    items: rows.slice(0, 50),
    nextBefore: rows.length > 50 ? rows[49]!.revision : null,
  });
}

async function originalDisk(
  pool: Pool,
  owner: string,
  vm: BrowserVmIdentity,
  options: GeneratedMachineOptions,
  log: FastifyBaseLogger,
  signal: AbortSignal,
) {
  const row = await requireBinding(pool, owner, vm, 1);
  if (!row.original_disk) return { revision: null, disk: false };
  const original = await resolveGeneratedLaunch(pool, options, row, false);
  const launch = original.launch({ vmId: row.vm_id, deploymentId: row.vm_id }, true);
  const selected = persistentHardDiskBinding(launch);
  if (!selected)
    throw new ApiError(
      409,
      'hardware_disk_unverified',
      'The original disk binding is not available',
    );
  const store = new PersistentMediaStore(pool, options.root, log);
  const found = await store.bounded(owner, () =>
    store.discover(
      owner,
      { kind: 'hard-disk', id: row.vm_id },
      {
        kind: 'hard-disk',
        vmId: row.vm_id,
        chs: selected.chs,
        slot: 0,
        binding: createHash('sha256').update(canonicalPcx86Json(selected.binding)).digest('hex'),
      },
      signal,
    ),
  );
  return {
    revision: found.state === 'available' ? found.value.revision : found.revision,
    disk: true,
  };
}

export async function readHardwareRevision(
  pool: Pool,
  owner: string,
  vm: BrowserVmIdentity,
  options: GeneratedMachineOptions,
  secret: string,
  log: FastifyBaseLogger,
  signal: AbortSignal,
  at?: number,
) {
  const head = await requireBinding(pool, owner, vm);
  const row = at === undefined ? head : await requireBinding(pool, owner, vm, at);
  const record =
    row.hardware_revision === 1
      ? originalEntry(row)
      : (await historyRows(pool, row.vm_id, row.hardware_revision + 1))[0]!;
  const disk = await originalDisk(pool, owner, vm, options, log, signal);
  return vmHardwareRevision.parse({
    ...record,
    currentRevision: head.hardware_revision,
    intent: await reconstruct(pool, options, row, secret),
    definition: definitionOf(row),
    leaseActive: Boolean((await workbenchLease(pool, row.vm_id))?.active),
    originalDisk: disk.disk,
    serverDiskRevision: disk.revision,
  });
}

export async function applyHardwareRevision(
  pool: Pool,
  owner: string,
  vm: BrowserVmIdentity,
  options: GeneratedMachineOptions,
  secret: string,
  log: FastifyBaseLogger,
  signal: AbortSignal,
  input: CommitVmHardware,
) {
  const preview = await previewGeneratedMachine(pool, options, input.intent, secret);
  if (
    !preview.definition ||
    !matchesGeneratedPreview(preview.creationToken, input.expectedPreviewToken)
  )
    throw new ApiError(
      409,
      'generated_preview_stale',
      'Refresh the hardware preview before applying',
    );
  const definition = preview.definition;
  const captured = await originalDisk(pool, owner, vm, options, log, signal);
  if (captured.revision !== input.expectedServerDiskRevision) throw stale();
  return withTransaction(pool, async (db) => {
    const id = await ownLocked(db, owner, vm);
    const head = await requireBinding(db, owner, vm);
    if (head.hardware_revision !== input.expectedRevision) throw stale();
    if ((await workbenchLease(db, id))?.active) throw active();
    const [[pending]] = await db.execute<RowDataPacket[]>(
      'SELECT token FROM browser_generated_disk_writes WHERE vm_id = ? AND expires_at > UTC_TIMESTAMP(3) LIMIT 1',
      [id],
    );
    if (pending) throw active();
    const [[master]] = await db.execute<(RowDataPacket & { revision: string })[]>(
      `SELECT revision FROM browser_server_media WHERE owner_id = ? AND kind = 'hard-disk' AND media_id = ?`,
      [owner, id],
    );
    if ((master?.revision ?? null) !== captured.revision) throw stale();
    const initial = await requireBinding(db, owner, vm, 1);
    if (input.restoreFrom !== undefined) {
      const restored = await requireBinding(db, owner, vm, input.restoreFrom);
      if (restored.definition_digest !== definition.digest)
        throw new ApiError(
          409,
          'hardware_restore_changed',
          'Restore must use the exact prior hardware definition',
        );
    } else if (head.definition_digest !== definition.digest) {
      const [[prior]] = await db.execute<RowDataPacket[]>(
        'SELECT revision FROM browser_generated_hardware_revisions WHERE vm_id = ? AND definition_digest = ? LIMIT 1',
        [id, definition.digest],
      );
      if (prior || initial.definition_digest === definition.digest)
        throw new ApiError(
          409,
          'hardware_restore_required',
          'Use Restore Previous Hardware for a configuration in the revision history',
        );
    }
    const compatible =
      captured.disk && same(diskTopology(definitionOf(initial)), diskTopology(definition));
    if (captured.disk && !compatible && input.diskDisposition !== 'detach')
      throw new ApiError(
        422,
        'hardware_disk_incompatible',
        'The existing hard disk cannot be attached to these settings. Detach it without deleting its contents, or keep the current hardware.',
      );
    const attached = compatible && input.diskDisposition === 'keep';
    if (head.definition_digest === definition.digest && Boolean(head.blank_disk) === attached)
      throw new ApiError(
        409,
        'hardware_revision_unchanged',
        'There is no hardware or disk attachment change to apply',
      );
    signal.throwIfAborted();
    try {
      await db.execute(
        `INSERT INTO browser_generated_definitions (definition_digest, definition) VALUES (?, ?)`,
        [definition.digest, canonicalPcx86Json(definition)],
      );
    } catch (error) {
      if ((error as { code?: string }).code !== 'ER_DUP_ENTRY') throw error;
    }
    const [[known]] = await db.execute<(RowDataPacket & { definition: string | object })[]>(
      'SELECT definition FROM browser_generated_definitions WHERE definition_digest = ?',
      [definition.digest],
    );
    if (!known || !same(json(known.definition), definition)) throw stale();
    const revision = head.hardware_revision + 1;
    await db.execute(
      `INSERT INTO browser_generated_hardware_revisions
       (vm_id, revision, definition_digest, title, intent, disk_attached, restored_from)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        revision,
        definition.digest,
        [
          preview.effective.name,
          ...preview.effective.displays.map((value) => value.toUpperCase()),
          ...preview.effective.expansions,
        ].join(' — '),
        canonicalPcx86Json({ ...input.intent, firmware: preview.firmware }),
        attached,
        input.restoreFrom ?? null,
      ],
    );
    for (const { use, assetId, originalSha256, format } of preview.firmware)
      await db.execute(
        `INSERT INTO browser_generated_revision_firmware
         (vm_id, revision, use_id, asset_id, original_sha256, format) VALUES (?, ?, ?, ?, ?, ?)`,
        [id, revision, use, assetId, originalSha256, format],
      );
    return { revision };
  });
}
