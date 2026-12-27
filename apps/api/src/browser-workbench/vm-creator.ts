import {
  vmNameKey,
  type BrowserVmIdentity,
  type CreateBrowserVm,
  type UpdateVmMetadataRequest,
  type VmVisibility,
} from '@emucat/contracts';
import type { Pool, PoolConnection, RowDataPacket } from 'mysql2/promise';
import { sha256 } from './reference-package.js';
import { withTransaction } from '../db/pool.js';
import { removeUnreferencedMediaFiles } from '../catalog/repository.js';
import { assertBrowserVmQuiet } from '../cleanup/browser-vm-deletion.js';
import { vmNotDeleting } from '../cleanup/vm-deletion-reservations.js';
import { ApiError } from '../errors.js';
import type { MediaStorage } from '../storage/media-storage.js';
import {
  resolveSelection,
  selectedDisk,
  type HardwareResolutionOptions,
} from './hardware-resolution.js';

const notFound = () => new ApiError(404, 'vm_not_found', 'Virtual machine not found');

export async function createBrowserVm(
  pool: Pool,
  owner: string,
  input: CreateBrowserVm,
  options: HardwareResolutionOptions,
) {
  const {
    emulatorType,
    vmName,
    displayName,
    description,
    hardware,
    diskTemplateId,
    constructionDigest,
  } = input;
  const digest = sha256(
    Buffer.from(
      JSON.stringify([
        vmNameKey(vmName),
        displayName,
        description,
        hardware.profileId,
        hardware.revision,
        hardware.tupleId,
        diskTemplateId,
        ...(constructionDigest ? [constructionDigest] : []),
      ]),
    ),
  );
  const retryOrConflict = async () => {
    const [rows] = await pool.execute<(RowDataPacket & { vmName: string; digest: string })[]>(
      `SELECT h.vm_name AS vmName, h.creation_sha256 AS digest
       FROM browser_vm_hardware h JOIN browser_vms b USING (emulator_type, vm_name)
       WHERE h.emulator_type = ? AND h.vm_name = ? AND b.owner_user_id = ?`,
      [emulatorType, vmName, owner],
    );
    const row = rows[0];
    if (row?.digest === digest) return { vm: { emulatorType, vmName: row.vmName }, created: false };
    throw new ApiError(409, 'vm_name_in_use', 'This PCjs VM name is already in use');
  };
  try {
    return await withTransaction(pool, async (db) => {
      // Claim the shared case-insensitive identity first, so concurrent identical requests are retries.
      await db.execute(
        `INSERT INTO virtual_machines
           (emulator_type, vm_name, execution_model, visibility, display_name, description, registered_by_user_id)
         VALUES (?, ?, 'browser', 'private', ?, ?, ?)`,
        [emulatorType, vmName, displayName, description, owner],
      );
      const { configuration, construction } = await resolveSelection(
        db,
        hardware,
        options,
        true,
        true,
        constructionDigest,
      );
      if (configuration.reasons.length > 0) {
        throw new ApiError(
          409,
          'browser_configuration_unavailable',
          `Hardware configuration is unavailable: ${configuration.reasons.join(', ')}`,
        );
      }
      if (diskTemplateId !== null && !selectedDisk(configuration, diskTemplateId)) {
        throw new ApiError(
          422,
          'invalid_disk_template',
          'This disk template does not match the selected hardware slot',
        );
      }
      if (construction && construction.definition.digest !== constructionDigest)
        throw new ApiError(
          409,
          'construction_binding_required',
          'Select the exact construction definition',
        );
      await db.execute(
        'INSERT INTO browser_vms (emulator_type, vm_name, owner_user_id) VALUES (?, ?, ?)',
        [emulatorType, vmName, owner],
      );
      await db.execute(
        `INSERT INTO browser_vm_hardware
           (emulator_type, vm_name, profile_id, revision, tuple_id, disk_template_id, creation_sha256)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [
          emulatorType,
          vmName,
          hardware.profileId,
          hardware.revision,
          hardware.tupleId,
          diskTemplateId,
          digest,
        ],
      );
      if (construction)
        await db.execute(
          `INSERT INTO browser_vm_construction_binding
         (emulator_type, vm_name, profile_id, revision, tuple_id, definition_digest)
         VALUES (?, ?, ?, ?, ?, ?)`,
          [
            emulatorType,
            vmName,
            hardware.profileId,
            hardware.revision,
            hardware.tupleId,
            Buffer.from(construction.definition.digest, 'hex'),
          ],
        );
      return { vm: { emulatorType, vmName }, created: true };
    });
  } catch (error) {
    if ((error as { code?: string }).code === 'ER_DUP_ENTRY') return retryOrConflict();
    throw error;
  }
}

async function lockOwnedVm(db: PoolConnection, owner: string, vm: BrowserVmIdentity) {
  const [rows] = await db.execute<(RowDataPacket & { storage_id: string })[]>(
    `SELECT b.storage_id FROM virtual_machines v JOIN browser_vms b USING (emulator_type, vm_name)
     WHERE v.emulator_type = ? AND v.vm_name = ? AND b.owner_user_id = ?
       AND v.execution_model = 'browser' AND ${vmNotDeleting('v')} FOR UPDATE`,
    [vm.emulatorType, vm.vmName, owner],
  );
  if (!rows[0]) throw notFound();
  return rows[0].storage_id;
}

export async function updateBrowserVmVisibility(
  pool: Pool,
  owner: string,
  vm: BrowserVmIdentity,
  visibility: VmVisibility,
) {
  await withTransaction(pool, async (db) => {
    await lockOwnedVm(db, owner, vm);
    await db.execute(
      'UPDATE virtual_machines SET visibility = ? WHERE emulator_type = ? AND vm_name = ?',
      [visibility, vm.emulatorType, vm.vmName],
    );
  });
}

export async function updateBrowserVm(
  pool: Pool,
  owner: string,
  vm: BrowserVmIdentity,
  metadata: UpdateVmMetadataRequest,
) {
  await withTransaction(pool, async (db) => {
    await lockOwnedVm(db, owner, vm);
    await db.execute(
      `UPDATE virtual_machines SET display_name = IF(?, ?, display_name), description = IF(?, ?, description)
       WHERE emulator_type = ? AND vm_name = ?`,
      [
        metadata.displayName !== undefined,
        metadata.displayName ?? null,
        metadata.description !== undefined,
        metadata.description ?? null,
        vm.emulatorType,
        vm.vmName,
      ],
    );
  });
}

export async function deleteCreatedBrowserVm(
  pool: Pool,
  owner: string,
  vm: BrowserVmIdentity,
  storage: MediaStorage,
) {
  await withTransaction(pool, async (db) => {
    const storageId = await lockOwnedVm(db, owner, vm);
    await assertBrowserVmQuiet(db, storageId);
    const [persisted] = await db.execute<RowDataPacket[]>(
      `SELECT 1 FROM browser_server_media WHERE vm_id = ?
       UNION ALL SELECT 1 FROM vm_deletion_reservations WHERE emulator_type = 'pcjs' AND vm_name = ?
       LIMIT 1`,
      [storageId, vm.vmName],
    );
    if (persisted.length) {
      throw new ApiError(
        409,
        'browser_vm_tracked_deletion_required',
        'Use tracked deletion for a VM with a server disk.',
      );
    }
    const keys = [vm.emulatorType, vm.vmName];
    const [binding] = await db.execute<RowDataPacket[]>(
      'SELECT 1 FROM browser_vm_hardware WHERE emulator_type = ? AND vm_name = ? FOR UPDATE',
      keys,
    );
    const [generated] = binding.length
      ? [[]]
      : await db.execute<RowDataPacket[]>(
          'SELECT 1 FROM browser_generated_vm_bindings WHERE emulator_type = ? AND vm_name = ? FOR UPDATE',
          keys,
        );
    if (!binding.length && !generated.length)
      throw new ApiError(
        409,
        'browser_vm_not_deletable',
        'The existing reference VM cannot be deleted here',
      );
    const [media] = await db.execute<
      (RowDataPacket & {
        original_key: string | null;
        jpeg_key: string;
        thumbnail_key: string;
      })[]
    >(
      'SELECT original_key, jpeg_key, thumbnail_key FROM vm_media WHERE emulator_type = ? AND vm_name = ? LIMIT 10001 FOR UPDATE',
      keys,
    );
    if (media.length > 10_000)
      throw new ApiError(
        409,
        'browser_gallery_limit',
        'The VM gallery is too large to delete in one request',
      );
    await db.execute('DELETE FROM vm_media WHERE emulator_type = ? AND vm_name = ?', keys);
    await db.execute(
      'DELETE FROM vm_media_suppressions WHERE emulator_type = ? AND vm_name = ?',
      keys,
    );
    await db.execute('DELETE FROM vm_tags WHERE emulator_type = ? AND vm_name = ?', keys);
    await db.execute(
      'DELETE FROM browser_vm_hardware WHERE emulator_type = ? AND vm_name = ?',
      keys,
    );
    await db.execute('DELETE FROM browser_vms WHERE emulator_type = ? AND vm_name = ?', keys);
    await db.execute('DELETE FROM virtual_machines WHERE emulator_type = ? AND vm_name = ?', keys);
    await removeUnreferencedMediaFiles(
      db,
      media.flatMap(({ original_key, jpeg_key, thumbnail_key }) => [
        original_key,
        jpeg_key,
        thumbnail_key,
      ]),
      (key) => storage.remove(key),
    );
  });
}
