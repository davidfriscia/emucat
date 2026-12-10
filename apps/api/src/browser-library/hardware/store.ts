import { randomUUID } from 'node:crypto';
import { link, lstat, mkdir, open, rm } from 'node:fs/promises';
import { join } from 'node:path';
import {
  PCJS_REFERENCE_BYTES,
  PCJS_REFERENCE_PROFILE,
  type BrowserHardwareConfiguration,
} from '@emucat/contracts';
import type { Pool, PoolConnection, RowDataPacket } from 'mysql2/promise';
import { decodeRom, readBoundedFile, sha256 } from '../../browser-workbench/reference-package.js';
import { readReferenceAsset } from '../../browser-workbench/reference-store.js';
import { withTransaction } from '../../db/pool.js';
import { ApiError } from '../../errors.js';
import {
  B2_FIRMWARE,
  B2_RUNTIME_DIGEST,
  B2_TUPLE,
  PC_5150_TUPLE,
  XT_5160_TUPLE,
  digestSchema,
  firmwareId,
  MAX_ORIGINAL_BYTES,
  SOURCE_COMMIT,
  SOURCE_REPOSITORY,
  type Tuple,
  type VerifiedHardwarePackage,
} from './package.js';

async function directory(path: string, create = false): Promise<string> {
  if (create)
    await mkdir(path, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'EEXIST') throw error;
    });
  if (!(await lstat(path)).isDirectory())
    throw new Error('Invalid browser hardware media directory');
  return path;
}

async function originalsDirectory(root: string, create = false): Promise<string> {
  await directory(root);
  const firmware = await directory(join(root, 'firmware'), create);
  return directory(join(firmware, 'originals'), create);
}

async function syncDirectory(path: string): Promise<void> {
  if (process.platform === 'win32') return;
  const handle = await open(path, 'r');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function verifyOriginal(directoryPath: string, digest: string, size: number) {
  const path = join(directoryPath, digestSchema.parse(digest));
  const bytes = await readBoundedFile(path, Math.min(size, MAX_ORIGINAL_BYTES));
  if (bytes.length !== size || sha256(bytes) !== digest)
    throw new Error(`Firmware original failed integrity: ${digest}`);
  return bytes;
}

export async function readDecodedFirmware(
  mediaRoot: string,
  original: { size: number; sha256: string },
  decoded: { size: number; sha256: string },
  format: 'bin' | 'rom' | 'json' | 'json5' = 'json5',
) {
  const source = await verifyOriginal(
    await originalsDirectory(mediaRoot),
    original.sha256,
    original.size,
  );
  const bytes = format === 'bin' || format === 'rom' ? source : decodeRom(source, decoded.size);
  if (bytes.length !== decoded.size || sha256(bytes) !== decoded.sha256)
    throw new Error('Decoded firmware failed integrity');
  return bytes;
}

async function installOriginal(
  directoryPath: string,
  digest: string,
  bytes: Buffer,
): Promise<void> {
  try {
    await verifyOriginal(directoryPath, digest, bytes.length);
    return;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const temporary = join(directoryPath, `.staging-${randomUUID()}`);
  const handle = await open(temporary, 'wx', 0o600);
  try {
    try {
      await handle.writeFile(bytes);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await link(temporary, join(directoryPath, digest)).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'EEXIST') throw error;
    });
    await verifyOriginal(directoryPath, digest, bytes.length);
  } finally {
    await rm(temporary, { force: true });
  }
}

const exactLaunchConfig = {
  engine: 'pcx86',
  pcjsVersion: '2.30',
  profile: PCJS_REFERENCE_PROFILE,
  adapter: 1,
  protocol: 1,
  cpu: 80286,
  cpuHz: 8_000_000,
  conventionalBytes: 655_360,
  extendedBytes: 393_216,
  video: 'cga',
  firmware: [
    {
      assetId: firmwareId(B2_FIRMWARE.bios.path),
      role: 'bios',
      address: 0xf0000,
      alias: 0xff0000,
      bytes: PCJS_REFERENCE_BYTES.bios,
      decodedSha256: B2_FIRMWARE.bios.decodedSha256,
    },
    {
      assetId: firmwareId(B2_FIRMWARE.cga.path),
      role: 'font',
      bytes: PCJS_REFERENCE_BYTES.cga,
      decodedSha256: B2_FIRMWARE.cga.decodedSha256,
    },
  ],
  floppyBays: [
    { id: 'A', capacityBytes: 1_228_800 },
    { id: 'B', capacityBytes: 1_228_800 },
  ],
  hardDisks: [{ id: 'C', templateId: 'at-type-2' }],
};

function qualification(tuple: Tuple, classification: string): string {
  if (tuple.id === B2_TUPLE) return 'validated';
  if (classification === 'OUT OF SCOPE') return 'unsupported';
  if (classification === 'EXTENSION REQUIRED') return 'experimental';
  return 'inventoried';
}

interface DigestRow extends RowDataPacket {
  package_sha256: string;
}

export async function importHardwareLibrary(
  pool: Pool,
  mediaRoot: string,
  data: VerifiedHardwarePackage,
): Promise<'imported' | 'already_imported'> {
  const digest = data.preview.packageSha256;
  const commit = data.preview.source.commit;
  const pinned = commit === SOURCE_COMMIT;
  const scopeTuple = (id: string) =>
    pinned ? id : `config-${sha256(Buffer.from(`${commit}:${id}`)).slice(0, 20)}`;
  const scopeFirmware = (path: string) => firmwareId(pinned ? path : `${commit}:${path}`);
  return withTransaction(pool, async (db) => {
    if (!pinned) {
      const [baseline] = await db.execute<DigestRow[]>(
        'SELECT package_sha256 FROM browser_hardware_imports WHERE source_commit = ? FOR UPDATE',
        [SOURCE_COMMIT],
      );
      if (!baseline.length)
        throw new Error('Import the B3 baseline before importing later source revisions');
    }
    const [existing] = await db.execute<DigestRow[]>(
      `SELECT package_sha256 FROM browser_hardware_imports WHERE source_commit = ?`,
      [commit],
    );
    if (!existing.length) {
      await db.execute(
        `INSERT INTO browser_hardware_imports (package_sha256, source_commit, preview)
         VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE package_sha256 = package_sha256`,
        [digest, commit, JSON.stringify(data.preview)],
      );
    }
    // Serialize exact retries via the source row, including restoration of a missing original.
    const [current] = await db.execute<DigestRow[]>(
      `SELECT package_sha256 FROM browser_hardware_imports WHERE source_commit = ? FOR UPDATE`,
      [commit],
    );
    if (current[0]?.package_sha256 !== digest)
      throw new Error(`Conflicting hardware package for source ${commit}`);
    const [inventoryRows] = await db.execute<RowDataPacket[]>(
      `SELECT document FROM browser_hardware_inventory WHERE package_sha256 = ? AND document = 'inventory-summary'`,
      [digest],
    );
    const destination = await originalsDirectory(mediaRoot, true);
    for (const [hash, bytes] of data.originals) await installOriginal(destination, hash, bytes);
    await syncDirectory(destination);
    await syncDirectory(join(mediaRoot, 'firmware'));
    await syncDirectory(mediaRoot);
    if (inventoryRows.length) return 'already_imported';

    for (const [name, evidence] of Object.entries(data.inventory)) {
      await db.execute(
        'INSERT INTO browser_hardware_inventory (package_sha256, document, evidence) VALUES (?, ?, ?)',
        [digest, name, JSON.stringify(evidence)],
      );
    }
    const profiles = new Map(data.profiles.map((profile) => [profile.id, profile]));
    const tuples = new Map(data.tuples.map((tuple) => [tuple.id, tuple]));
    for (const profile of data.profiles) {
      if (!pinned) {
        const [rows] = await db.execute<(RowDataPacket & { family: string })[]>(
          'SELECT family FROM browser_hardware_profiles WHERE id = ? FOR UPDATE',
          [profile.id],
        );
        if (rows[0]) {
          if (rows[0].family !== profile.family)
            throw new Error(`Conflicting hardware family for profile ${profile.id}`);
          continue;
        }
      }
      await db.execute(
        'INSERT INTO browser_hardware_profiles (id, package_sha256, family, evidence) VALUES (?, ?, ?, ?)',
        [profile.id, digest, profile.family, JSON.stringify(profile)],
      );
    }
    for (const disk of data.disks) {
      if (!pinned) {
        const [rows] = await db.execute<RowDataPacket[]>(
          `SELECT cylinders, heads, sectors_per_track AS sectors, bytes_per_sector AS sectorBytes
           FROM browser_disk_templates WHERE id = ? FOR UPDATE`,
          [disk.id],
        );
        const existingDisk = rows[0];
        if (existingDisk) {
          if (
            [
              existingDisk.cylinders,
              existingDisk.heads,
              existingDisk.sectors,
              existingDisk.sectorBytes,
            ].join('/') !== disk.chs.join('/')
          )
            throw new Error(`Conflicting geometry for disk template ${disk.id}`);
          continue;
        }
      }
      await db.execute(
        `INSERT INTO browser_disk_templates
         (id, package_sha256, controller, drive_type, cylinders, heads, sectors_per_track,
          bytes_per_sector, logical_bytes, evidence) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          disk.id,
          digest,
          disk.controller,
          disk.drive_type,
          ...disk.chs,
          disk.bytes,
          JSON.stringify(disk),
        ],
      );
    }
    for (const entry of data.firmware) {
      await db.execute(
        `INSERT INTO browser_firmware_assets
         (id, package_sha256, source_path, original_sha256, original_bytes, decoded_sha256, decoded_bytes,
          evidence) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          scopeFirmware(entry.path),
          digest,
          entry.path,
          entry.original_sha256,
          entry.original_bytes,
          entry.decoded_sha256,
          entry.decoded_bytes,
          JSON.stringify(entry),
        ],
      );
    }
    for (const [role, entry] of pinned ? Object.entries(B2_FIRMWARE) : []) {
      await db.execute(
        'INSERT INTO browser_firmware_reference_assets (firmware_id, reference_role, decoded_sha256) VALUES (?, ?, ?)',
        [firmwareId(entry.path), role, entry.decodedSha256],
      );
    }
    const [bindingMigration] = pinned
      ? await db.execute<RowDataPacket[]>(
          "SELECT version FROM schema_migrations WHERE version = '0027_browser_vm_hardware_binding' AND finished_at IS NOT NULL",
        )
      : [[]];
    const creatorBaseline = bindingMigration.length > 0;
    for (const tuple of data.tuples) {
      const profile = profiles.get(tuple.normalized_profile);
      if (!profile?.members.includes(tuple.id) || profile.family !== tuple.family) {
        throw new Error(`Tuple has an inconsistent profile association: ${tuple.id}`);
      }
      const validated = pinned && tuple.id === B2_TUPLE;
      const launch = validated ? JSON.stringify(exactLaunchConfig) : null;
      await db.execute(
        `INSERT INTO browser_hardware_tuples (id, profile_id, qualification, runtime_sha256, launch_config, evidence)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [
          scopeTuple(tuple.id),
          profile.id,
          pinned
            ? creatorBaseline && tuple.id === PC_5150_TUPLE
              ? 'experimental'
              : qualification(tuple, profile.classification)
            : tuple.runtime_versions.includes('2.30')
              ? 'inventoried'
              : 'unsupported',
          validated ? B2_RUNTIME_DIGEST : null,
          launch,
          JSON.stringify(pinned ? tuple : { ...tuple, sourceCommit: commit }),
        ],
      );
      for (const [index, path] of tuple.firmware.entries()) {
        await db.execute(
          'INSERT INTO browser_hardware_tuple_firmware (tuple_id, firmware_id, ordinal) VALUES (?, ?, ?)',
          [scopeTuple(tuple.id), scopeFirmware(path), index],
        );
      }
    }
    for (const { tupleId, controllerIndex, driveIndex, diskId } of data.diskBindings) {
      await db.execute(
        'INSERT INTO browser_hardware_tuple_disks (tuple_id, controller_index, drive_index, disk_id) VALUES (?, ?, ?, ?)',
        [scopeTuple(tupleId), controllerIndex, driveIndex, diskId],
      );
    }
    for (const profile of data.profiles) {
      const defaultTuple = tuples.get(profile.default);
      if (!defaultTuple) throw new Error(`Profile has no default tuple: ${profile.id}`);
      let revision = 1;
      if (!pinned) {
        const [current] = await db.execute<RevisionRow[]>(
          'SELECT revision FROM browser_hardware_revisions WHERE profile_id = ? ORDER BY revision DESC LIMIT 1',
          [profile.id],
        );
        const [counts] = await db.execute<RowDataPacket[]>(
          'SELECT COUNT(*) AS total FROM browser_hardware_tuples WHERE profile_id = ?',
          [profile.id],
        );
        if (Number(counts[0]?.total) > 130)
          throw new Error(`Profile ${profile.id} exceeds the supported tuple limit`);
        revision = (current[0]?.revision ?? 0) + 1;
      }
      const memberIds = profile.members.map(scopeTuple);
      await insertRevision(
        db,
        profile.id,
        revision,
        {
          title: defaultTuple.display_name,
          defaultTupleId: scopeTuple(defaultTuple.id),
          tupleIds: memberIds,
        },
        memberIds,
      );
      if (creatorBaseline) {
        const creatorTuple = profile.members.find((id) =>
          [B2_TUPLE, PC_5150_TUPLE, XT_5160_TUPLE].includes(id),
        );
        const observed = creatorTuple ? tuples.get(creatorTuple) : undefined;
        if (observed) {
          await insertRevision(
            db,
            profile.id,
            2,
            { title: observed.display_name, defaultTupleId: observed.id, tupleIds: [observed.id] },
            [observed.id],
          );
          await db.execute(
            "UPDATE browser_hardware_revisions SET state = 'published' WHERE profile_id = ? AND revision = 2",
            [profile.id],
          );
        }
      }
    }
    return 'imported';
  });
}

export interface DraftRevision {
  title: string;
  defaultTupleId: string;
  tupleIds: string[];
}
interface RevisionRow extends RowDataPacket {
  revision: number;
  state: 'draft' | 'published' | 'retired';
}

function validateSelection(input: DraftRevision, observed: string[]): void {
  if (
    !input.tupleIds.includes(input.defaultTupleId) ||
    new Set(input.tupleIds).size !== input.tupleIds.length ||
    input.tupleIds.some((id) => !observed.includes(id))
  ) {
    throw new ApiError(
      422,
      'invalid_hardware_tuple',
      'Choose explicit observed tuples of this profile, including its default',
    );
  }
}

async function insertRevision(
  db: PoolConnection,
  profileId: string,
  revision: number,
  input: DraftRevision,
  observed: string[],
): Promise<void> {
  validateSelection(input, observed);
  await db.execute(
    `INSERT INTO browser_hardware_revisions (profile_id, revision, title, default_tuple_id) VALUES (?, ?, ?, ?)`,
    [profileId, revision, input.title, input.defaultTupleId],
  );
  await addSelection(db, profileId, revision, input.tupleIds);
}

async function addSelection(
  db: PoolConnection,
  profileId: string,
  revision: number,
  tupleIds: string[],
): Promise<void> {
  for (const id of tupleIds) {
    await db.execute(
      'INSERT INTO browser_hardware_revision_tuples (profile_id, revision, tuple_id) VALUES (?, ?, ?)',
      [profileId, revision, id],
    );
  }
}

export const hardwareNotFound = () =>
  new ApiError(404, 'hardware_library_not_found', 'Hardware library record not found');

export async function createConfigurationDraft(
  pool: Pool,
  profileId: string,
  input: BrowserHardwareConfiguration,
  authorId: string,
): Promise<number> {
  return withTransaction(pool, async (db) => {
    const [profiles] = await db.execute<RowDataPacket[]>(
      'SELECT id FROM browser_hardware_profiles WHERE id = ? FOR UPDATE',
      [profileId],
    );
    if (!profiles.length) throw hardwareNotFound();
    const [current] = await db.execute<RevisionRow[]>(
      'SELECT revision FROM browser_hardware_revisions WHERE profile_id = ? ORDER BY revision DESC LIMIT 1',
      [profileId],
    );
    const [counts] = await db.execute<RowDataPacket[]>(
      'SELECT COUNT(*) AS total FROM browser_hardware_tuples WHERE profile_id = ?',
      [profileId],
    );
    if (Number(counts[0]?.total) >= 130)
      throw new ApiError(409, 'hardware_tuple_limit', 'The profile has reached its tuple limit');
    const invalidBinding = () =>
      new ApiError(
        422,
        'invalid_hardware_binding',
        'Choose distinct available firmware and disk templates from one controller family',
      );
    if (new Set(input.firmwareIds).size !== input.firmwareIds.length) throw invalidBinding();
    for (const id of [...input.firmwareIds].sort()) {
      const [rows] = await db.execute<RowDataPacket[]>(
        'SELECT id FROM browser_firmware_assets WHERE id = ? AND retired = FALSE AND original_sha256 IS NOT NULL FOR UPDATE',
        [id],
      );
      if (!rows.length) throw invalidBinding();
    }
    const controllers = new Set<string>();
    for (const id of [...new Set(input.diskTemplateIds)].sort()) {
      const [rows] = await db.execute<(RowDataPacket & { controller: string })[]>(
        'SELECT controller FROM browser_disk_templates WHERE id = ? AND retired = FALSE FOR UPDATE',
        [id],
      );
      if (!rows[0]) throw invalidBinding();
      controllers.add(rows[0].controller);
    }
    if (controllers.size > 1) throw invalidBinding();
    const id = `config-${randomUUID().replaceAll('-', '').slice(0, 20)}`;
    const evidence = {
      display_name: input.title,
      manufacturer: null,
      model: null,
      source: input.source,
      authored_by: authorId,
      cpu: input.cpu,
      cpu_hz: input.cpuHz,
      conventional_bytes: input.conventionalBytes,
      extended_bytes: input.extendedBytes,
      video: input.video,
      floppy_capacity_kib: input.floppyKiB,
      runtime_versions: [],
    };
    await db.execute(
      `INSERT INTO browser_hardware_tuples (id, profile_id, qualification, evidence)
       VALUES (?, ?, 'experimental', ?)`,
      [id, profileId, JSON.stringify(evidence)],
    );
    for (const [index, firmware] of input.firmwareIds.entries())
      await db.execute(
        'INSERT INTO browser_hardware_tuple_firmware (tuple_id, firmware_id, ordinal) VALUES (?, ?, ?)',
        [id, firmware, index],
      );
    for (const [index, disk] of input.diskTemplateIds.entries())
      await db.execute(
        'INSERT INTO browser_hardware_tuple_disks (tuple_id, controller_index, drive_index, disk_id) VALUES (?, 0, ?, ?)',
        [id, index, disk],
      );
    const revision = (current[0]?.revision ?? 0) + 1;
    await insertRevision(
      db,
      profileId,
      revision,
      { title: input.title, defaultTupleId: id, tupleIds: [id] },
      [id],
    );
    return revision;
  });
}

export async function createDraft(
  pool: Pool,
  profileId: string,
  input: DraftRevision,
): Promise<number> {
  return withTransaction(pool, async (db) => {
    const [profile] = await db.execute<RowDataPacket[]>(
      'SELECT id FROM browser_hardware_profiles WHERE id = ? FOR UPDATE',
      [profileId],
    );
    if (!profile.length) throw hardwareNotFound();
    const [[latest], [observed]] = await Promise.all([
      db.execute<RevisionRow[]>(
        'SELECT revision FROM browser_hardware_revisions WHERE profile_id = ? ORDER BY revision DESC LIMIT 1',
        [profileId],
      ),
      db.execute<(RowDataPacket & { id: string })[]>(
        'SELECT id FROM browser_hardware_tuples WHERE profile_id = ?',
        [profileId],
      ),
    ]);
    const revision = (latest[0]?.revision ?? 0) + 1;
    await insertRevision(
      db,
      profileId,
      revision,
      input,
      observed.map(({ id }) => id),
    );
    return revision;
  });
}

export async function updateDraft(
  pool: Pool,
  profileId: string,
  revision: number,
  input: DraftRevision,
): Promise<void> {
  await withTransaction(pool, async (db) => {
    const [rows] = await db.execute<RevisionRow[]>(
      'SELECT state FROM browser_hardware_revisions WHERE profile_id = ? AND revision = ? FOR UPDATE',
      [profileId, revision],
    );
    if (!rows[0]) throw hardwareNotFound();
    if (rows[0].state !== 'draft') {
      throw new ApiError(
        409,
        'hardware_revision_conflict',
        'Only a draft hardware revision can be edited',
      );
    }
    const [observed] = await db.execute<(RowDataPacket & { id: string })[]>(
      'SELECT id FROM browser_hardware_tuples WHERE profile_id = ?',
      [profileId],
    );
    validateSelection(
      input,
      observed.map(({ id }) => id),
    );
    await db.execute(
      'UPDATE browser_hardware_revisions SET title = ?, default_tuple_id = ? WHERE profile_id = ? AND revision = ?',
      [input.title, input.defaultTupleId, profileId, revision],
    );
    await db.execute(
      'DELETE FROM browser_hardware_revision_tuples WHERE profile_id = ? AND revision = ?',
      [profileId, revision],
    );
    await addSelection(db, profileId, revision, input.tupleIds);
  });
}

export async function transitionRevision(
  pool: Pool,
  profileId: string,
  revision: number,
  action: 'publish' | 'retire',
): Promise<void> {
  await withTransaction(pool, (db) => transitionHardwareRevision(db, profileId, revision, action));
}

export async function transitionHardwareRevision(
  db: PoolConnection,
  profileId: string,
  revision: number,
  action: 'publish' | 'retire',
): Promise<void> {
  const [rows] = await db.execute<RevisionRow[]>(
    'SELECT state FROM browser_hardware_revisions WHERE profile_id = ? AND revision = ? FOR UPDATE',
    [profileId, revision],
  );
  const row = rows[0];
  if (!row) throw hardwareNotFound();
  const next = action === 'publish' ? 'published' : 'retired';
  if (row.state === next) return;
  if (
    (action === 'publish' && row.state !== 'draft') ||
    (action === 'retire' && row.state !== 'published')
  ) {
    throw new ApiError(
      409,
      'hardware_revision_conflict',
      'Hardware revision cannot make that transition',
    );
  }
  await db.execute(
    'UPDATE browser_hardware_revisions SET state = ? WHERE profile_id = ? AND revision = ?',
    [next, profileId, revision],
  );
}

interface FirmwareRow extends RowDataPacket {
  referenceRole: keyof typeof B2_FIRMWARE | null;
  sourcePath: string | null;
  decodedSha256: string | null;
  originalSha256: string | null;
  originalBytes: number | null;
}

export type B2LibraryReconciliation =
  | { status: 'not_imported' | 'verified' }
  | { status: 'unavailable'; reason: 'reference_digest_mismatch' | 'firmware_missing_or_corrupt' };

export async function verifyB2LibraryReconciliation(
  pool: Pool,
  mediaRoot: string,
  binding: { bios_sha256: string; cga_sha256: string },
): Promise<B2LibraryReconciliation> {
  const [assets] = await pool.execute<FirmwareRow[]>(
    `SELECT a.reference_role AS referenceRole, a.decoded_sha256 AS decodedSha256,
            f.source_path AS sourcePath, f.original_sha256 AS originalSha256, f.original_bytes AS originalBytes
     FROM browser_hardware_imports i
     LEFT JOIN browser_firmware_assets f ON f.package_sha256 = i.package_sha256
       AND f.id IN (?, ?)
     LEFT JOIN browser_firmware_reference_assets a ON a.firmware_id = f.id
       AND a.decoded_sha256 = f.decoded_sha256
     WHERE i.source_commit = ?`,
    [firmwareId(B2_FIRMWARE.bios.path), firmwareId(B2_FIRMWARE.cga.path), SOURCE_COMMIT],
  );
  if (!assets.length) return { status: 'not_imported' };
  const roles = ['bios', 'cga'] as const;
  const missing = roles.some((role) => {
    const source = B2_FIRMWARE[role];
    const asset = assets.find((row) => row.referenceRole === role);
    return (
      asset?.sourcePath !== source.path ||
      asset.decodedSha256 !== source.decodedSha256 ||
      asset.decodedSha256 !== binding[`${role}_sha256`]
    );
  });
  if (assets.length !== 2 || missing)
    return { status: 'unavailable', reason: 'reference_digest_mismatch' };
  try {
    const destination = await originalsDirectory(mediaRoot);
    for (const asset of assets) {
      if (!asset.originalSha256 || !asset.originalBytes) {
        return { status: 'unavailable', reason: 'firmware_missing_or_corrupt' };
      }
      await verifyOriginal(destination, asset.originalSha256, asset.originalBytes);
    }
    for (const role of roles) await readReferenceAsset(mediaRoot, role, binding[`${role}_sha256`]);
  } catch {
    return { status: 'unavailable', reason: 'firmware_missing_or_corrupt' };
  }
  return { status: 'verified' };
}

export async function referenceAvailability(
  pool: Pool,
  mediaRoot: string,
  runtimeUrl: string | undefined,
): Promise<{ available: boolean; reason: string | null }> {
  const unavailable = (reason: string) => ({ available: false, reason });
  if (!runtimeUrl || new URL(runtimeUrl).pathname !== `/${B2_RUNTIME_DIGEST}/runtime.html`) {
    return unavailable('runtime_not_qualified');
  }
  const [[assets], [disks]] = await Promise.all([
    pool.execute<(RowDataPacket & { retired: number })[]>(
      `SELECT f.retired
       FROM browser_hardware_tuple_firmware l JOIN browser_firmware_assets f ON f.id = l.firmware_id
       WHERE l.tuple_id = ?`,
      [B2_TUPLE],
    ),
    pool.execute<RowDataPacket[]>(
      `SELECT d.id FROM browser_hardware_tuple_disks l JOIN browser_disk_templates d ON d.id = l.disk_id
       WHERE l.tuple_id = ? AND d.id = 'at-type-2' AND d.retired = FALSE AND d.logical_bytes = ?
       AND d.cylinders = 615 AND d.heads = 4 AND d.sectors_per_track = 17 AND d.bytes_per_sector = 512`,
      [B2_TUPLE, PCJS_REFERENCE_BYTES.disk],
    ),
  ]);
  if (disks.length !== 1 || assets.length !== 2 || assets.some((asset) => asset.retired)) {
    return unavailable('dependency_unavailable');
  }
  const reconciled = await verifyB2LibraryReconciliation(pool, mediaRoot, {
    bios_sha256: B2_FIRMWARE.bios.decodedSha256,
    cga_sha256: B2_FIRMWARE.cga.decodedSha256,
  });
  if (reconciled.status === 'verified') return { available: true, reason: null };
  return unavailable(
    reconciled.status === 'unavailable' ? reconciled.reason : 'dependency_unavailable',
  );
}

export const sourceProvenance = { repository: SOURCE_REPOSITORY, commit: SOURCE_COMMIT };
