import type {
  BrowserCreatorConfiguration,
  BrowserCreatorDisk,
  BrowserVmIdentity,
  HardwareSelection,
  Pcx86FirmwareRole,
} from '@emucat/contracts';
import type { Pool, PoolConnection, RowDataPacket } from 'mysql2/promise';
import { z } from 'zod';
import { readDecodedFirmware } from '../browser-library/hardware/store.js';
import { ApiError } from '../errors.js';
import { curatedMachine } from './curated-hardware.js';

type Database = Pool | PoolConnection;
type ReadLog = (error: unknown, firmwareId: string) => void;

interface TupleRow extends RowDataPacket, HardwareSelection {
  family: string;
  profileTitle: string;
  state: 'draft' | 'published' | 'retired';
  qualification: BrowserCreatorConfiguration['qualification'];
  evidence: string | object;
}

interface FirmwareRow extends RowDataPacket {
  id: string;
  sourcePath: string;
  role: string | null;
  format: string | null;
  retired: number;
  originalSize: number | null;
  originalSha256: string | null;
  decodedSize: number | null;
  decodedSha256: string | null;
}

interface DiskRow extends RowDataPacket {
  id: string;
  controller: BrowserCreatorDisk['controller'];
  driveType: number;
  cylinders: number;
  heads: number;
  sectors: number;
  sectorBytes: number;
  logicalBytes: number;
  retired: number;
}

interface VmBinding extends RowDataPacket, HardwareSelection {
  vmName: string;
  diskTemplateId: string | null;
}

const tupleSelect = `SELECT p.id AS profileId, p.family, r.revision, r.title AS profileTitle, r.state,
  t.id AS tupleId, t.qualification, t.evidence
  FROM browser_hardware_revision_tuples rt
  JOIN browser_hardware_revisions r USING (profile_id, revision)
  JOIN browser_hardware_profiles p ON p.id = rt.profile_id
  JOIN browser_hardware_tuples t ON t.id = rt.tuple_id`;

const observedEvidence = z.object({
  display_name: z.string(),
  cpu: z.number().int().positive().nullable().optional(),
  cpu_hz: z.number().int().positive().nullable().optional(),
  conventional_bytes: z.number().int().nonnegative().nullable().optional(),
  extended_bytes: z.number().int().nonnegative().nullable().optional(),
  video: z
    .union([z.string(), z.array(z.object({ model: z.string().nullable(), source: z.string() }))])
    .optional(),
});

export interface HardwareResolutionOptions {
  mediaRoot: string;
  dynamicRuntime: boolean;
  onFirmwareError: ReadLog;
}

async function resolve(
  db: Database,
  row: TupleRow,
  options: HardwareResolutionOptions,
  forCreation: boolean,
  lock: boolean,
) {
  const machine = curatedMachine(row.tupleId);
  const reasons: BrowserCreatorConfiguration['reasons'] = [];
  if (forCreation && row.state !== 'published') reasons.push('revision_not_published');
  if (row.qualification === 'inventoried' || row.qualification === 'unsupported')
    reasons.push(row.qualification);
  if (!machine) reasons.push('machine_not_representable');
  if (!options.dynamicRuntime) reasons.push('runtime_not_compatible');

  const evidence = observedEvidence.parse(
    typeof row.evidence === 'string' ? JSON.parse(row.evidence) : row.evidence,
  );
  const video =
    typeof evidence.video === 'string'
      ? evidence.video
      : evidence.video
          ?.map((device) => device.model ?? device.source.split('/').at(-2))
          .filter(Boolean)
          .join(', ') || null;
  const configuration: BrowserCreatorConfiguration = {
    profileId: row.profileId,
    revision: row.revision,
    tupleId: row.tupleId,
    profileTitle: row.profileTitle,
    title: evidence.display_name,
    family: row.family,
    cpu: machine?.cpu ?? evidence.cpu ?? null,
    cpuHz: machine?.cpuHz ?? evidence.cpu_hz ?? null,
    conventionalBytes: machine?.conventionalBytes ?? evidence.conventional_bytes ?? null,
    extendedBytes: machine?.extendedBytes ?? evidence.extended_bytes ?? null,
    video: machine?.video ?? video,
    qualification: row.qualification,
    reasons,
    floppyBays: machine?.floppyBays ?? [],
    diskSlots: machine?.disk
      ? [{ id: 'C', controller: machine.disk.controller, templates: [] }]
      : [],
    firmware: machine?.firmware.map(({ role, label }) => ({ role, label })) ?? [],
  };
  const firmware: Partial<Record<Pcx86FirmwareRole, Buffer>> = {};
  if (!machine) return { configuration, machine, firmware };

  const [[assets], [disks]] = await Promise.all([
    db.execute<FirmwareRow[]>(
      `SELECT f.id, f.source_path AS sourcePath, f.retired,
         JSON_VALUE(f.evidence, '$.role') AS role, JSON_VALUE(f.evidence, '$.format') AS format,
         f.original_bytes AS originalSize, f.original_sha256 AS originalSha256,
         f.decoded_bytes AS decodedSize, f.decoded_sha256 AS decodedSha256
       FROM browser_hardware_tuple_firmware tf JOIN browser_firmware_assets f ON f.id = tf.firmware_id
       WHERE tf.tuple_id = ? ORDER BY tf.ordinal LIMIT 17${lock ? ' FOR UPDATE' : ''}`,
      [row.tupleId],
    ),
    machine.disk
      ? db.execute<DiskRow[]>(
          `SELECT d.id, d.controller, d.drive_type AS driveType, d.cylinders, d.heads,
         d.sectors_per_track AS sectors, d.bytes_per_sector AS sectorBytes,
         d.logical_bytes AS logicalBytes, d.retired
       FROM browser_hardware_tuple_disks td JOIN browser_disk_templates d ON d.id = td.disk_id
       WHERE td.tuple_id = ? AND td.controller_index = 0 AND td.drive_index = 0
       ${lock ? 'FOR UPDATE' : ''}`,
          [row.tupleId],
        )
      : Promise.resolve<[DiskRow[]]>([[]]),
  ]);
  const expected = machine.disk;
  const disk = disks[0];
  if (
    expected &&
    disk &&
    !disk.retired &&
    disk.id === expected.id &&
    disk.driveType === expected.driveType &&
    disk.controller === expected.controller &&
    disk.logicalBytes === expected.logicalBytes &&
    [disk.cylinders, disk.heads, disk.sectors, disk.sectorBytes].every(
      (value, index) => value === expected.chs[index],
    )
  )
    configuration.diskSlots[0]?.templates.push(expected);

  const issue = (reason: BrowserCreatorConfiguration['reasons'][number]) => {
    if (!reasons.includes(reason)) reasons.push(reason);
  };
  if (assets.length !== machine.firmware.length) issue('firmware_binding_mismatch');
  for (const required of machine.firmware) {
    const asset = assets.find((entry) => entry.id === required.id);
    if (
      !asset ||
      asset.sourcePath !== required.path ||
      asset.role !== required.sourceRole ||
      asset.format !== 'json5'
    ) {
      issue('firmware_binding_mismatch');
    } else if (asset.retired || !asset.originalSize || !asset.originalSha256) {
      issue('firmware_unavailable');
    } else if (asset.decodedSize !== required.size || asset.decodedSha256 !== required.sha256) {
      issue('firmware_binding_mismatch');
    } else {
      try {
        firmware[required.role] = await readDecodedFirmware(
          options.mediaRoot,
          { size: asset.originalSize, sha256: asset.originalSha256 },
          required,
        );
      } catch (error) {
        options.onFirmwareError(error, asset.id);
        issue(
          (error as NodeJS.ErrnoException).code === 'ENOENT'
            ? 'firmware_unavailable'
            : 'firmware_integrity_failed',
        );
      }
    }
  }
  return { configuration, machine, firmware };
}

export async function listCreatorConfigurations(
  pool: Pool,
  { offset, limit, q }: { offset: number; limit: number; q?: string },
  options: HardwareResolutionOptions,
) {
  const [rows] = await pool.execute<TupleRow[]>(
    `${tupleSelect}
     WHERE (r.state = 'published' OR r.revision = (
       SELECT MAX(member.revision) FROM browser_hardware_revision_tuples member
       WHERE member.profile_id = rt.profile_id AND member.tuple_id = rt.tuple_id
     )) AND (LOCATE(?, p.family) OR LOCATE(?, r.title) OR LOCATE(?, JSON_VALUE(t.evidence, '$.display_name')))
     ORDER BY p.family, r.title, r.revision DESC, t.id LIMIT ? OFFSET ?`,
    [q ?? '', q ?? '', q ?? '', limit + 1, offset],
  );
  const items = [];
  for (const row of rows.slice(0, limit)) {
    items.push((await resolve(pool, row, options, true, false)).configuration);
  }
  return { items, nextOffset: rows.length > limit ? offset + limit : null };
}

export async function resolveSelection(
  db: Database,
  selection: HardwareSelection,
  options: HardwareResolutionOptions,
  forCreation: boolean,
  lock = false,
) {
  const [rows] = await db.execute<TupleRow[]>(
    `${tupleSelect} WHERE rt.profile_id = ? AND rt.revision = ? AND rt.tuple_id = ? ${lock ? 'FOR UPDATE' : ''}`,
    [selection.profileId, selection.revision, selection.tupleId],
  );
  const row = rows[0];
  if (!row)
    throw new ApiError(
      422,
      'invalid_hardware_tuple',
      'Choose an exact hardware revision and configuration',
    );
  return resolve(db, row, options, forCreation, lock);
}

export async function findOwnedVmBinding(pool: Pool, owner: string, vm: BrowserVmIdentity) {
  const [rows] = await pool.execute<VmBinding[]>(
    `SELECT h.vm_name AS vmName, h.profile_id AS profileId, h.revision,
       h.tuple_id AS tupleId, h.disk_template_id AS diskTemplateId
     FROM browser_vm_hardware h JOIN browser_vms b USING (emulator_type, vm_name)
     WHERE b.owner_user_id = ? AND b.emulator_type = ? AND b.vm_name = ?`,
    [owner, vm.emulatorType, vm.vmName],
  );
  return rows[0];
}

export function selectedDisk(configuration: BrowserCreatorConfiguration, id: string | null) {
  return id === null
    ? null
    : (configuration.diskSlots
        .flatMap((slot) => slot.templates)
        .find((template) => template.id === id) ?? null);
}
