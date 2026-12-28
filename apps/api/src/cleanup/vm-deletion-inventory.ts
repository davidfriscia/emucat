import {
  archiveObjectKey,
  catalogVmIdentitySchema,
  type CatalogVmIdentity,
} from '@emucat/contracts';
import type { PoolConnection, RowDataPacket } from 'mysql2/promise';
import { ApiError } from '../errors.js';

export const MAX_OBJECTS_PER_KIND = 10_000;

interface ArchiveRow extends RowDataPacket {
  id: string;
  repository_id: string;
  archive_key: string;
  archive_sha256: string;
  archive_size_bytes: number | string;
}

interface CopyRow extends RowDataPacket {
  agent_id: string;
  local_source_version_id: string | null;
  execution_state: string;
  revoked_at: Date | null;
}

interface MediaRow extends RowDataPacket {
  original_key: string | null;
  jpeg_key: string;
  thumbnail_key: string;
}

function bound<T>(rows: T[], kind: string): T[] {
  if (rows.length > MAX_OBJECTS_PER_KIND) {
    throw new ApiError(
      409,
      'vm_deletion_inventory_limit',
      `Too many ${kind} to reserve in one operation.`,
    );
  }
  return rows;
}

/**
 * Reads the exact object identities needed for a VM deletion under the VM row lock.
 * This is not a reservation or an authorization to delete: the caller must keep the transaction
 * open while recording a writer fence and persisting the manifest. It deliberately returns no
 * local paths, and a Gallery key is only a cleanup candidate until the last reference is checked.
 */
export async function readVmDeletionInventory(
  db: PoolConnection,
  input: CatalogVmIdentity,
  reservationId?: string,
) {
  const [vms] = await db.execute<RowDataPacket[]>(
    'SELECT emulator_type, vm_name, execution_model FROM virtual_machines WHERE emulator_type = ? AND vm_name = ? FOR UPDATE',
    [input.emulatorType, input.vmName],
  );
  const row = vms[0];
  if (!row) throw new ApiError(404, 'vm_not_found', 'Virtual machine not found');
  const vm = catalogVmIdentitySchema.parse({
    emulatorType: row.emulator_type,
    vmName: row.vm_name,
  });
  const keys = [vm.emulatorType, vm.vmName];
  const [galleryRows] = await db.execute<MediaRow[]>(
    `SELECT original_key, jpeg_key, thumbnail_key FROM vm_media
     WHERE emulator_type = ? AND vm_name = ? ORDER BY id LIMIT ${MAX_OBJECTS_PER_KIND + 1} FOR UPDATE`,
    keys,
  );
  const mediaCandidates = [
    ...new Set(
      bound(galleryRows, 'Gallery entries').flatMap(({ original_key, jpeg_key, thumbnail_key }) =>
        original_key === null ? [jpeg_key, thumbnail_key] : [original_key, jpeg_key, thumbnail_key],
      ),
    ),
  ].sort();

  if (vm.emulatorType === 'pcjs' && row.execution_model === 'browser') {
    const [browser] = await db.execute<RowDataPacket[]>(
      'SELECT storage_id FROM browser_vms WHERE emulator_type = ? AND vm_name = ? FOR UPDATE',
      keys,
    );
    const storageId = browser[0]?.storage_id as string | undefined;
    if (!storageId)
      throw new ApiError(
        409,
        'vm_deletion_missing_identity',
        'The browser storage identity is missing.',
      );
    const [files] = await db.execute<RowDataPacket[]>(
      `SELECT owner_id, file_id, revision, sha256 FROM browser_server_media
       WHERE vm_id = ? AND kind = 'hard-disk' ORDER BY owner_id LIMIT ${MAX_OBJECTS_PER_KIND + 1} FOR UPDATE`,
      [storageId],
    );
    // Current schemas do not establish that every offline/legacy browser execution is stopped.
    return {
      vm,
      kind: 'browser' as const,
      mediaCandidates,
      storageId,
      serverDisks: bound(files, 'browser server disks').map((file) => ({
        ownerId: file.owner_id as string,
        fileId: file.file_id as string,
        revision: file.revision as string,
        sha256: file.sha256 as string,
      })),
      needsExecutionFence: true as const,
    };
  }
  if (vm.emulatorType === 'pcjs' || row.execution_model !== 'native') {
    throw new ApiError(
      409,
      'vm_deletion_missing_identity',
      'The VM execution identity is inconsistent.',
    );
  }
  const nativeVm = { emulatorType: vm.emulatorType, vmName: vm.vmName };

  // Locking reads use the current state, even if the transaction already established a snapshot.
  // The unverified process case deliberately shares the same active marker as normal execution.
  const checks = [
    ['vm_sessions', 'active_marker = 1', 'a session is active or its termination is uncertain'],
    [
      'vm_workspaces',
      `active_marker = 1 AND NOT (purpose = 'manual' AND
         (state = 'ready' OR (state = 'discarding' AND deletion_reservation_id <=> ?)))`,
      'a working copy still needs reconciliation',
      [reservationId ?? null],
    ],
    ['restore_operations', 'active_marker = 1', 'a restore is pending'],
    ['registration_operations', 'active_marker = 1', 'a publication is pending'],
    ['vm_verifications', 'active_marker = 1', 'a verification is pending'],
    ['qemu_captures', 'active_marker = 1 OR uncertain', 'a capture is pending or uncertain'],
    ['vm_remaster_operations', "state IN ('exporting', 'cleaning')", 'a remaster is pending'],
    [
      'local_copy_removals',
      `(active_marker = 1 OR cleanup_pending) AND NOT EXISTS
      (SELECT 1 FROM vm_deletion_local_tasks t
       WHERE t.id = deletion_task_id AND (t.retired_at IS NOT NULL OR t.reservation_id <=> ?))`,
      'a local removal is pending',
      [reservationId ?? null],
    ],
    ['vm_version_deletions', "state = 'deleting'", 'an archive removal is pending'],
    [
      'virtualbox_operations',
      "(active_marker = 1 OR state = 'uncertain') AND deletion_task_id IS NULL",
      'a VirtualBox operation is pending or uncertain',
    ],
  ] as const;
  for (const [table, filter, message, values = []] of checks) {
    const [busy] = await db.execute<RowDataPacket[]>(
      `SELECT 1 FROM ${table} WHERE emulator_type = ? AND vm_name = ? AND (${filter}) LIMIT 1 LOCK IN SHARE MODE`,
      [...keys, ...values],
    );
    if (busy.length)
      throw new ApiError(409, 'vm_deletion_busy', `Cannot delete the VM: ${message}.`);
  }
  const [clones] = await db.execute<RowDataPacket[]>(
    `SELECT 1 FROM registration_operations
     WHERE emulator_type = ? AND clone_source_vm_name = ? AND active_marker = 1 LIMIT 1 LOCK IN SHARE MODE`,
    keys,
  );
  if (clones.length)
    throw new ApiError(409, 'vm_deletion_busy', 'A clone is still reading this VM.');

  const [versions] = await db.execute<ArchiveRow[]>(
    `SELECT v.id, v.repository_id, v.archive_key, v.archive_sha256, v.archive_size_bytes
     FROM vm_versions v LEFT JOIN vm_version_deletions d ON d.version_id = v.id
     WHERE v.emulator_type = ? AND v.vm_name = ? AND d.version_id IS NULL
     ORDER BY v.id LIMIT ${MAX_OBJECTS_PER_KIND + 1} FOR UPDATE`,
    keys,
  );
  const archives = bound(versions, 'archives').map((version) => {
    if (version.archive_key !== archiveObjectKey(nativeVm, version.id)) {
      throw new ApiError(
        409,
        'vm_deletion_archive_identity',
        'An archive key cannot be verified for this VM.',
      );
    }
    return {
      versionId: version.id,
      repositoryId: version.repository_id,
      key: version.archive_key,
      sha256: version.archive_sha256,
      sizeBytes: Number(version.archive_size_bytes),
    };
  });
  const [copies] = await db.execute<CopyRow[]>(
    `SELECT s.agent_id, s.local_source_version_id, s.execution_state,
            (SELECT a.revoked_at FROM agents a WHERE a.id = s.agent_id) AS revoked_at
     FROM agent_vm_state s
     WHERE s.emulator_type = ? AND s.vm_name = ?
     ORDER BY s.agent_id LIMIT ${MAX_OBJECTS_PER_KIND + 1} FOR UPDATE`,
    keys,
  );
  if (copies.some((copy) => !['idle', 'absent'].includes(copy.execution_state))) {
    throw new ApiError(409, 'vm_deletion_busy', 'An Agent does not report a stopped local copy.');
  }
  const [formerCopyHolders] = await db.execute<(RowDataPacket & { agent_id: string })[]>(
    `SELECT agent_id FROM local_copy_removals
     WHERE emulator_type = ? AND vm_name = ? AND state = 'succeeded' AND deletion_task_id IS NULL
     UNION
     SELECT agent_id FROM registration_operations
     WHERE emulator_type = ? AND vm_name = ? AND mode = 'transfer'
       AND state IN ('succeeded', 'partial_success') AND agent_id IS NOT NULL
     LIMIT ${MAX_OBJECTS_PER_KIND + 1}`,
    [...keys, ...keys],
  );
  const [workspaces] = await db.execute<RowDataPacket[]>(
    `SELECT id, agent_id, state, purpose, source_version_id, deletion_reservation_id FROM vm_workspaces
     WHERE emulator_type = ? AND vm_name = ? AND state <> 'discarded'
     ORDER BY id LIMIT ${MAX_OBJECTS_PER_KIND + 1} FOR UPDATE`,
    keys,
  );
  const [captureHistory] = await db.execute<(RowDataPacket & { id: string; agent_id: string })[]>(
    `SELECT id, agent_id FROM qemu_captures WHERE emulator_type = ? AND vm_name = ?
     ORDER BY id LIMIT ${MAX_OBJECTS_PER_KIND + 1} FOR UPDATE`,
    keys,
  );
  const [machine] =
    vm.emulatorType === 'virtualbox'
      ? await db.execute<RowDataPacket[]>(
          'SELECT agent_id, machine_uuid, display_name, present, state FROM virtualbox_sources WHERE emulator_type = ? AND vm_name = ? FOR UPDATE',
          keys,
        )
      : [[]];
  if (machine[0] && (machine[0].state !== 'powered_off' || !machine[0].present)) {
    throw new ApiError(
      409,
      'vm_deletion_busy',
      'The linked VirtualBox machine is not known to be powered off.',
    );
  }
  const [imports] =
    vm.emulatorType === 'virtualbox'
      ? await db.execute<RowDataPacket[]>(
          `SELECT op.agent_id, op.machine_uuid, op.machine_name, op.machine_state
       FROM virtualbox_operations op WHERE op.emulator_type = ? AND op.vm_name = ?
         AND op.kind = 'import' AND op.state = 'succeeded' AND op.machine_uuid IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM virtualbox_operations done
           WHERE done.kind = 'delete' AND done.state = 'succeeded' AND done.files_removed IS TRUE
             AND done.agent_id = op.agent_id AND done.machine_uuid = op.machine_uuid)
       ORDER BY op.created_at LIMIT ${MAX_OBJECTS_PER_KIND + 1} FOR UPDATE`,
          keys,
        )
      : [[]];
  const machines = new Map<string, { agentId: string; uuid: string; name: string }>();
  for (const row of bound(imports, 'VirtualBox machines')) {
    if (
      row.machine_state !== 'powered_off' ||
      typeof row.machine_name !== 'string' ||
      !row.machine_name
    )
      throw new ApiError(
        409,
        'vm_deletion_busy',
        'An imported VirtualBox machine is not known to be powered off.',
      );
    const copy = {
      agentId: row.agent_id as string,
      uuid: row.machine_uuid as string,
      name: row.machine_name,
    };
    machines.set(`${copy.agentId}/${copy.uuid}`, copy);
  }
  if (machine[0]) {
    const copy = {
      agentId: machine[0].agent_id as string,
      uuid: machine[0].machine_uuid as string,
      name: machine[0].display_name as string,
    };
    machines.set(`${copy.agentId}/${copy.uuid}`, copy);
  }
  for (const copy of machines.values()) {
    const [linkedElsewhere] = await db.execute<RowDataPacket[]>(
      `SELECT 1 FROM virtualbox_sources WHERE agent_id = ? AND machine_uuid = ? AND vm_name <> ?
       LIMIT 1 FOR UPDATE`,
      [copy.agentId, copy.uuid, vm.vmName],
    );
    if (linkedElsewhere.length) {
      throw new ApiError(
        409,
        'vm_deletion_busy',
        'An imported VirtualBox machine is linked to another VM.',
      );
    }
  }
  return {
    vm,
    kind: 'native' as const,
    captures: bound(captureHistory, 'capture receipts').map((row) => ({
      id: row.id,
      agentId: row.agent_id,
    })),
    mediaCandidates,
    archives,
    copies: bound(copies, 'Agent copies').map((copy) => ({
      agentId: copy.agent_id,
      expectedVersionId: copy.local_source_version_id,
      executionState: copy.execution_state,
      revoked: copy.revoked_at !== null,
    })),
    formerCopyAgentIds: bound(formerCopyHolders, 'former Agent copies').map((row) => row.agent_id),
    workspaces: bound(workspaces, 'working copies').map((workspace) => ({
      workspaceId: workspace.id as string,
      agentId: workspace.agent_id as string,
      state: workspace.state as string,
      purpose: workspace.purpose as string,
      sourceVersionId: workspace.source_version_id as string,
      reservationId: workspace.deletion_reservation_id as string | null,
    })),
    machines: [...machines.values()],
  };
}
