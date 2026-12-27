import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import {
  BROWSER_PERSISTENT_IMAGE_BYTES,
  canonicalPcx86Json,
  generatedBrowserLaunchSchema,
  generatedConstruction,
  generatedPresetOrigin,
  hardwarePreview,
  firmwareSelection,
  verifyGeneratedConstruction,
  vmNameKey,
  type BrowserVmIdentity,
  type CreateGeneratedBrowserVm,
  type GeneratedBrowserLaunch,
  type GeneratedConstruction,
  type HardwareIntent,
} from '@emucat/contracts';
import type { Pool, PoolConnection, RowDataPacket } from 'mysql2/promise';
import type { z } from 'zod';
import {
  constructionFloppyGeometries,
  evaluatePcx86Graph,
} from '../browser-construction/capability-profile.js';
import { withTransaction } from '../db/pool.js';
import { ApiError } from '../errors.js';
import { vmNotDeleting } from '../cleanup/vm-deletion-reservations.js';
import { readFirmwareRepresentation } from '../firmware/library.js';
import { sha256 } from '../firmware/originals.js';
import { part, resolveSeed } from '../hardware-configuration/catalog.js';
import { previewHardware } from '../hardware-configuration/generator.js';
import { readUserPreset } from '../hardware-configuration/presets.js';
import { UploadGate } from '../media/uploads.js';
import type { ConstructionRuntime } from './construction-runtime.js';
import { resolveSelection, selectedDisk } from './hardware-resolution.js';
import { createBrowserVm } from './vm-creator.js';

const unavailable = () =>
  new ApiError(
    503,
    'generated_runtime_unavailable',
    'No verified runtime with construction v2 is active',
  );
const integrity = () =>
  new ApiError(
    503,
    'generated_binding_invalid',
    'The generated machine binding failed verification',
  );
const json = (value: string | object): unknown =>
  typeof value === 'string' ? JSON.parse(value) : value;
const equal = (a: unknown, b: unknown) => canonicalPcx86Json(a) === canonicalPcx86Json(b);
const firmwareGate = new UploadGate(8);
const zeroBlock = Buffer.alloc(64 * 1024);
export function* blankGeneratedDisk(bytes: number) {
  for (let left = bytes; left > 0; left -= zeroBlock.length)
    yield zeroBlock.subarray(0, Math.min(left, zeroBlock.length));
}
const diskHashes = new Map<number, string>();
function blankHash(bytes: number) {
  const cached = diskHashes.get(bytes);
  if (cached) return cached;
  const hash = createHash('sha256');
  for (const piece of blankGeneratedDisk(bytes)) hash.update(piece);
  const digest = hash.digest('hex');
  if (diskHashes.size < 64) diskHashes.set(bytes, digest);
  return digest;
}

function diskOption(definition: GeneratedConstruction, runtime: ConstructionRuntime) {
  const disk = part(definition.components, 'hdc');
  const constraint = disk?.slots.find(({ index }) => index === 0)?.constraint;
  if (!disk || !constraint || !runtime.profile.parameters.hardDisk.selectable.includes(0))
    return null;
  const bytes = constraint.chs.reduce((sum, axis) => sum * axis, 1);
  const { hardDiskBytes, selectedMediaBytes } = runtime.profile.budgets;
  if (bytes > Math.min(BROWSER_PERSISTENT_IMAGE_BYTES, hardDiskBytes, selectedMediaBytes))
    return null;
  return { driveType: constraint.type, chs: constraint.chs, bytes };
}

type Preview = z.infer<typeof hardwarePreview>;
type Preset = z.infer<typeof generatedPresetOrigin>;
export interface GeneratedMachineOptions {
  root: string;
  runtime: ConstructionRuntime | undefined;
  enabled: boolean | undefined;
  onFirmwareError?: (error: unknown, asset: string) => void;
}
type Options = GeneratedMachineOptions;
const canExecute = ({ enabled, runtime }: Options): boolean =>
  Boolean(enabled && runtime?.constructionVersions.length === 2);

function previewSeal(preview: Preview, intent: HardwareIntent, secret: string) {
  return createHmac('sha256', secret)
    .update('emucat-generated-preview-v1\0')
    .update(
      canonicalPcx86Json({
        intent,
        definition: preview.definition?.digest ?? null,
        firmware: preview.firmware,
        runtime: preview.runtime,
        disk: preview.blankDisk,
      }),
    )
    .digest('hex');
}

export function matchesGeneratedPreview(actual: string | null | undefined, expected: string) {
  return Boolean(
    actual && timingSafeEqual(Buffer.from(actual, 'hex'), Buffer.from(expected, 'hex')),
  );
}

export async function previewGeneratedMachine(
  pool: Pool,
  options: Options,
  intent: HardwareIntent,
  secret: string,
) {
  const { root, runtime } = options;
  const preview = await previewHardware(pool, root, runtime, intent);
  const enabled =
    canExecute(options) &&
    preview.runtime?.graphAdmitted === true &&
    preview.issues.length === 0 &&
    preview.definition !== null;
  const result: Preview = {
    ...preview,
    runtime: preview.runtime && { ...preview.runtime, executionEnabled: enabled },
    blankDisk: preview.definition && runtime ? diskOption(preview.definition, runtime) : null,
    creationToken: null,
  };
  if (enabled) result.creationToken = previewSeal(result, intent, secret);
  return result;
}

async function validatePreset(
  pool: Pool,
  owner: string,
  preset: Preset | undefined,
  preview: Preview,
  intent: HardwareIntent,
) {
  if (!preset || !preview.definition) return;
  if (preset.kind === 'system') {
    if (!resolveSeed(preset) || !equal(intent.recipe, { id: preset.id, revision: preset.revision }))
      throw new ApiError(
        422,
        'generated_preset_invalid',
        'The system preset does not match the selected recipe',
      );
  } else {
    const saved = await readUserPreset(pool, owner, preset.id, preset.revision);
    if (
      saved.constructionDigest !== preview.definition.digest ||
      !equal(saved.intent.firmware, preview.firmware)
    )
      throw new ApiError(
        409,
        'generated_preset_changed',
        'The selected hardware does not match this saved revision',
      );
  }
}

async function matchingHistorical(
  pool: Pool,
  options: Options,
  input: CreateGeneratedBrowserVm,
  preview: Preview,
) {
  const seed = input.preset?.kind === 'system' ? resolveSeed(input.preset) : undefined;
  if (
    seed?.kind !== 'historical' ||
    !preview.definition ||
    !equal(preview.definition.components, seed.components) ||
    !preview.definition.firmware.every(({ id, decoded }) =>
      seed.firmware.some(({ use }) => use.id === id && equal(use.decoded, decoded)),
    )
  )
    return null;
  const [rows] = await pool.execute<
    (RowDataPacket & {
      profileId: string;
      revision: number;
      tupleId: string;
      digest: string;
    })[]
  >(
    `SELECT m.profile_id AS profileId, m.revision, m.tuple_id AS tupleId,
            LOWER(HEX(m.definition_digest)) AS digest
       FROM browser_hardware_membership_construction m
       JOIN browser_machine_construction_definitions d USING (definition_digest)
       WHERE JSON_VALUE(d.source_provenance, '$.root') = ?
       ORDER BY m.revision DESC, m.profile_id, m.tuple_id LIMIT 32`,
    [seed.evidence.root],
  );
  const runtime = options.runtime;
  if (!runtime) return null;
  for (const { digest, ...selection } of rows) {
    const resolved = await resolveSelection(
      pool,
      selection,
      {
        mediaRoot: options.root,
        dynamicRuntime: false,
        constructionRuntime: runtime,
        onFirmwareError: options.onFirmwareError ?? (() => undefined),
      },
      false,
      false,
      digest,
    );
    const { construction, configuration } = resolved;
    if (!construction || configuration.reasons.length) continue;
    const parts = construction.definition.components.map((source) => {
      const { sourcePath, ...data } = source;
      return sourcePath ? data : source;
    });
    if (
      !equal(parts, preview.definition.components) ||
      !preview.definition.firmware.every(({ id, decoded }) =>
        construction.firmware.some((use) => use.use === id && equal(use.decoded, decoded)),
      )
    )
      continue;
    const table = construction.media.hardDisk?.table;
    const template =
      input.blankDisk && table && preview.blankDisk
        ? `${table.toLowerCase()}-type-${preview.blankDisk.driveType}`
        : null;
    const disk = selectedDisk(configuration, template);
    if (input.blankDisk && (!disk || !equal(disk.chs, preview.blankDisk?.chs))) continue;
    return { selection, digest, diskTemplateId: disk?.id ?? null };
  }
  return null;
}

export async function createGeneratedMachine(
  pool: Pool,
  options: Options,
  owner: string,
  secret: string,
  input: CreateGeneratedBrowserVm,
) {
  if (!canExecute(options)) throw unavailable();
  const preview = await previewGeneratedMachine(pool, options, input.intent, secret);
  if (!preview.definition || !preview.creationToken)
    throw new ApiError(
      409,
      'generated_preview_stale',
      'The selection is no longer available; refresh the hardware preview',
    );
  if (!matchesGeneratedPreview(preview.creationToken, input.expectedPreviewToken))
    throw new ApiError(
      409,
      'generated_preview_stale',
      'Hardware or runtime has changed; refresh the preview',
    );
  if (input.blankDisk && !preview.blankDisk)
    throw new ApiError(
      422,
      'generated_disk_unavailable',
      'The selected geometry is not available for persistent storage',
    );
  await validatePreset(pool, owner, input.preset, preview, input.intent);
  const legacy = await matchingHistorical(pool, options, input, preview);
  if (legacy)
    return createBrowserVm(
      pool,
      owner,
      {
        emulatorType: 'pcjs',
        vmName: input.vmName,
        displayName: input.displayName,
        description: input.description,
        hardware: legacy.selection,
        diskTemplateId: legacy.diskTemplateId,
        constructionDigest: legacy.digest,
      },
      {
        mediaRoot: options.root,
        dynamicRuntime: false,
        constructionRuntime: options.runtime,
        onFirmwareError: options.onFirmwareError ?? (() => undefined),
      },
    );
  const { definition } = preview;
  const title = [
    preview.effective.name,
    ...preview.effective.displays.map((value) => value.toUpperCase()),
    ...preview.effective.expansions,
  ].join(' — ');
  const creation = sha256(
    JSON.stringify([
      vmNameKey(input.vmName),
      input.displayName,
      input.description,
      definition.digest,
      preview.firmware,
      input.preset ?? null,
      input.blankDisk,
    ]),
  );
  const vm = { emulatorType: 'pcjs' as const, vmName: input.vmName };
  try {
    return await withTransaction(pool, async (db) => {
      await db.execute(
        `INSERT INTO virtual_machines
        (emulator_type, vm_name, execution_model, visibility, display_name, description, registered_by_user_id)
        VALUES ('pcjs', ?, 'browser', 'private', ?, ?, ?)`,
        [input.vmName, input.displayName, input.description, owner],
      );
      await db.execute(
        `INSERT INTO browser_vms (emulator_type, vm_name, owner_user_id)
        VALUES ('pcjs', ?, ?)`,
        [input.vmName, owner],
      );
      const content = canonicalPcx86Json(definition);
      try {
        await db.execute(
          `INSERT INTO browser_generated_definitions (definition_digest, definition)
          VALUES (?, ?)`,
          [definition.digest, content],
        );
      } catch (error) {
        if ((error as { code?: string }).code !== 'ER_DUP_ENTRY') throw error;
      }
      const [[known]] = await db.execute<(RowDataPacket & { definition: string })[]>(
        'SELECT definition FROM browser_generated_definitions WHERE definition_digest = ?',
        [definition.digest],
      );
      if (!known || !equal(json(known.definition), definition)) throw integrity();
      await db.execute(
        `INSERT INTO browser_generated_vm_bindings
        (emulator_type, vm_name, definition_digest, title, preset_origin, blank_disk, creation_sha256)
        VALUES ('pcjs', ?, ?, ?, ?, ?, ?)`,
        [
          input.vmName,
          definition.digest,
          title,
          input.preset ? JSON.stringify(input.preset) : null,
          input.blankDisk,
          creation,
        ],
      );
      for (const use of preview.firmware)
        await db.execute(
          `INSERT INTO browser_generated_vm_firmware
          (emulator_type, vm_name, use_id, asset_id, original_sha256, format)
          VALUES ('pcjs', ?, ?, ?, ?, ?)`,
          [input.vmName, use.use, use.assetId, use.originalSha256, use.format],
        );
      return { vm, created: true };
    });
  } catch (error) {
    if ((error as { code?: string }).code !== 'ER_DUP_ENTRY') throw error;
    const retry = await findGeneratedBinding(pool, owner, vm);
    if (retry?.creation_sha256 === creation)
      return { vm: { ...vm, vmName: retry.vm_name }, created: false };
    throw new ApiError(409, 'vm_name_in_use', 'This PCjs VM name is already in use');
  }
}

export interface GeneratedBinding extends RowDataPacket {
  vm_name: string;
  vm_id: string;
  title: string;
  definition_digest: string;
  definition: string | object;
  original_definition: string | object;
  original_disk: number;
  hardware_revision: number;
  revision_intent: string | object | null;
  preset_origin: string | object | null;
  blank_disk: number;
  creation_sha256: string;
}
export async function findGeneratedBinding(
  pool: Pool | PoolConnection,
  owner: string,
  vm: BrowserVmIdentity,
  at?: number,
) {
  const [[row]] = await pool.execute<GeneratedBinding[]>(
    `SELECT g.vm_name, b.storage_id AS vm_id, g.creation_sha256, g.preset_origin,
            COALESCE(r.title, g.title) AS title, g.blank_disk AS original_disk,
            COALESCE(r.disk_attached, g.blank_disk) AS blank_disk,
            COALESCE(r.revision, 1) AS hardware_revision, r.intent AS revision_intent,
            d.definition_digest, d.definition, base.definition AS original_definition
     FROM browser_generated_vm_bindings g
     JOIN browser_vms b USING (emulator_type, vm_name)
     JOIN browser_generated_definitions base ON base.definition_digest = g.definition_digest
     LEFT JOIN browser_generated_hardware_revisions r
       ON r.vm_id = b.storage_id AND r.revision = COALESCE(?, (
         SELECT MAX(rr.revision) FROM browser_generated_hardware_revisions rr WHERE rr.vm_id = b.storage_id
       ))
     JOIN browser_generated_definitions d ON d.definition_digest = COALESCE(r.definition_digest, g.definition_digest)
     WHERE g.emulator_type = ? AND g.vm_name = ? AND b.owner_user_id = ? AND ${vmNotDeleting('b')}`,
    [at ?? null, vm.emulatorType, vm.vmName, owner],
  );
  if (!row) return undefined;
  const revision = Number(row.hardware_revision);
  if (!Number.isSafeInteger(revision) || revision < 1) throw integrity();
  return at === undefined || revision === at ? { ...row, hardware_revision: revision } : undefined;
}

export async function resolveGeneratedLaunch(
  pool: Pool,
  options: Options,
  binding: GeneratedBinding,
  verify: boolean,
) {
  const { runtime, root } = options;
  if (!canExecute(options) || !runtime || runtime.constructionVersions.length !== 2)
    throw unavailable();
  const verified = await verifyGeneratedConstruction(json(binding.definition));
  if (!verified.ok || binding.definition_digest !== verified.definition.digest) throw integrity();
  const definition = verified.definition;
  const original = generatedConstruction.parse(json(binding.original_definition));
  const admission = evaluatePcx86Graph(
    definition,
    canonicalPcx86Json(definition).length,
    runtime.profile,
  );
  if (!admission.admitted)
    throw new ApiError(503, 'generated_hardware_unavailable', admission.reason.message);
  const physical = part(definition.components, 'hdc');
  const option = binding.blank_disk ? diskOption(definition, runtime) : null;
  if (binding.blank_disk && !option) throw integrity();
  const controller = part(definition.components, 'fdc');
  if (!controller) throw integrity();
  const floppySlots = controller.slots.map(({ id, capacityKiB }) => ({
    id,
    capacityKiB,
    supportedGeometries: constructionFloppyGeometries(runtime.profile, capacityKiB),
    selected: null,
  }));
  const [rows] = await pool.execute<
    (RowDataPacket & {
      use: string;
      assetId: string;
      originalSha256: string;
      format: string;
      originalBytes: number;
      bytes: number;
      sha256: string;
    })[]
  >(
    `SELECT f.use_id AS \`use\`, f.asset_id AS assetId, f.original_sha256 AS originalSha256, f.format,
            r.original_bytes AS originalBytes, a.decoded_bytes AS bytes, a.decoded_sha256 AS sha256
       FROM ${binding.hardware_revision === 1 ? 'browser_generated_vm_firmware' : 'browser_generated_revision_firmware'} f
       JOIN firmware_library_representations r USING (asset_id, original_sha256, format)
       JOIN firmware_library_assets a ON a.id = f.asset_id
       WHERE ${binding.hardware_revision === 1 ? "f.emulator_type = 'pcjs' AND f.vm_name = ?" : 'f.vm_id = ? AND f.revision = ?'} LIMIT 15`,
    binding.hardware_revision === 1
      ? [binding.vm_name]
      : [binding.vm_id, binding.hardware_revision],
  );
  if (rows.length !== definition.firmware.length) throw integrity();
  const representations = new Map(
    rows.map((row) => [
      row.use,
      firmwareSelection.parse({
        assetId: row.assetId,
        originalSha256: row.originalSha256,
        format: row.format,
      }),
    ]),
  );
  const firmware: GeneratedBrowserLaunch['firmware'] = [];
  for (const use of definition.firmware) {
    const row = rows.find((row) => row.use === use.id);
    if (!row || row.bytes !== use.decoded.bytes || row.sha256 !== use.decoded.sha256)
      throw integrity();
    firmware.push({
      use: use.id,
      assetId: row.assetId,
      consumer: use.consumer,
      role: use.role,
      encoding: 'raw',
      originalSha256: row.originalSha256,
      originalBytes: row.originalBytes,
      decoded: use.decoded,
    });
  }
  async function getFirmware(id: string) {
    const expected = firmware.find((row) => row.use === id);
    const asset = representations.get(id);
    if (!expected || !asset)
      throw new ApiError(404, 'browser_asset_not_found', 'Machine asset not found');
    if (!firmwareGate.tryEnter())
      throw new ApiError(503, 'browser_media_busy', 'Too many firmware reads');
    try {
      const result = await readFirmwareRepresentation(
        pool,
        root,
        asset.assetId,
        asset.originalSha256,
        asset.format,
      );
      if (!equal(result.normalized, expected.decoded)) throw integrity();
      return result.decoded;
    } catch (error) {
      options.onFirmwareError?.(error, asset.assetId);
      throw new ApiError(503, 'browser_media_unavailable', 'The machine firmware is unavailable');
    } finally {
      firmwareGate.leave();
    }
  }
  if (verify) for (const { use } of firmware) await getFirmware(use);
  const diskId =
    physical && option ? `${physical.table.toLowerCase()}-type-${option.driveType}` : null;
  const media: GeneratedBrowserLaunch['media'] = {
    floppy: { controller: controller.id, slots: floppySlots },
    hardDisk: physical
      ? {
          controller: physical.id,
          model: physical.model,
          table: physical.table,
          interface: physical.interface,
          slots: physical.slots.flatMap(({ index, constraint }) =>
            index !== 0 && index !== 1
              ? []
              : [
                  {
                    index,
                    constraint,
                    selectable: index === 0 && Boolean(option),
                    selected:
                      index === 0 && diskId && option
                        ? {
                            id: diskId,
                            driveType: option.driveType,
                            chs: option.chs,
                            readOnly: false,
                            sha256: blankHash(option.bytes),
                          }
                        : null,
                  },
                ],
          ),
        }
      : null,
  };
  return {
    definition,
    firmware,
    editorFirmware: [...representations].map(([use, selection]) => ({ use, ...selection })),
    media,
    getFirmware,
    diskBytes: option?.bytes ?? 0,
    launch(storageIdentity: GeneratedBrowserLaunch['storageIdentity'], serverPersistence: boolean) {
      return generatedBrowserLaunchSchema.parse({
        kind: 'pcx86-construction',
        vm: { emulatorType: 'pcjs', vmName: binding.vm_name },
        binding: { recipe: definition.generation.recipe, definitionDigest: definition.digest },
        hardwareRevision: binding.hardware_revision,
        ...(binding.hardware_revision > 1 && option
          ? {
              diskAnchor: { recipe: original.generation.recipe, definitionDigest: original.digest },
            }
          : {}),
        engineVersion: '2.30',
        title: binding.title,
        qualification: 'experimental',
        storageIdentity,
        ...(serverPersistence ? { serverPersistence: true } : {}),
        runtime: { ...runtime.identity, constructionVersions: runtime.constructionVersions },
        definition,
        firmware,
        media,
        budgets: Object.fromEntries(
          [
            'ramBytes',
            'firmwareBytes',
            'floppyBytes',
            'hardDiskBytes',
            'selectedMediaBytes',
            'transferBytes',
            'captureBytes',
            'screenshotBytes',
          ].map((key) => [
            key,
            runtime.profile.budgets[key as keyof typeof runtime.profile.budgets],
          ]),
        ),
      });
    },
  };
}
