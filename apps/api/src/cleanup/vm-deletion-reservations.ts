import { randomUUID } from 'node:crypto';
import { deletionCaptureIdsSchema, type CatalogVmIdentity } from '@emucat/contracts';
import type { Pool, PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { withTransaction } from '../db/pool.js';
import { ApiError } from '../errors.js';
import { readVmDeletionInventory } from './vm-deletion-inventory.js';
import { reserveArchiveCacheCleanup } from './archive-cache-cleanup.js';

interface Reservation extends RowDataPacket {
  id: string;
  request_id: string;
  emulator_type: CatalogVmIdentity['emulatorType'];
  vm_name: string;
  requested_by_user_id: string | null;
  state:
    | 'reserved'
    | 'deleting'
    | 'pending_agent_cleanup'
    | 'failed'
    | 'completed'
    | 'completed_unconfirmed';
}

/** Freeze the name and inventory atomically. Do not expose reservation creation before a worker can finish it. */
export async function reserveNativeVmDeletion(
  pool: Pool,
  input: CatalogVmIdentity,
  requestId: string,
  userId: string,
) {
  if (input.emulatorType === 'pcjs') {
    // Existing browser sessions lack a common stopped receipt.
    throw new ApiError(
      409,
      'vm_deletion_not_supported',
      'This VM needs a platform-specific deletion check.',
    );
  }
  return withTransaction(pool, async (db) => {
    const keys = [input.emulatorType, input.vmName];
    if (input.emulatorType === '86box' || input.emulatorType === 'qemu') {
      // Acquire locks in restore order: the cache inventory references every paired Agent.
      await db.execute(
        'SELECT id FROM agents WHERE paired_at IS NOT NULL ORDER BY id LOCK IN SHARE MODE',
      );
    }
    const [vms] = await db.execute<RowDataPacket[]>(
      `SELECT vm_name FROM virtual_machines
       WHERE emulator_type = ? AND vm_name = ? AND execution_model = 'native' FOR UPDATE`,
      keys,
    );
    const [existing] = await db.execute<Reservation[]>(
      `SELECT id, state FROM vm_deletion_reservations
       WHERE emulator_type = ? AND vm_name = ? AND request_id = ? FOR UPDATE`,
      [...keys, requestId],
    );
    const previous = existing[0];
    if (previous) return { id: previous.id, state: previous.state };
    const [fences] = await db.execute<RowDataPacket[]>(
      'SELECT 1 FROM vm_deletion_reservations WHERE emulator_type = ? AND vm_name = ? AND name_fenced = 1 FOR UPDATE',
      keys,
    );
    if (fences.length)
      throw new ApiError(409, 'vm_deleting', 'This VM name is reserved by another deletion.');
    if (!vms.length) throw new ApiError(404, 'vm_not_found', 'Virtual machine not found');

    // Even with a stopped session history, the Agent must still verify process and directory
    // identity before deletion. This function never grants permission to remove a path.
    const inventory = await readVmDeletionInventory(db, input);
    if (inventory.kind !== 'native')
      throw new ApiError(409, 'vm_deletion_not_supported', 'This VM is not native.');
    if (
      inventory.vm.emulatorType === 'virtualbox' &&
      (inventory.copies.some(
        (copy) =>
          copy.executionState !== 'absent' &&
          !inventory.machines.some((machine) => machine.agentId === copy.agentId),
      ) ||
        inventory.workspaces.length ||
        inventory.captures.length ||
        inventory.formerCopyAgentIds.length)
    )
      throw new ApiError(
        409,
        'vm_deletion_virtualbox_ownership_unverified',
        'The VM has linked or historical VirtualBox resources whose ownership has not been confirmed.',
      );
    const captures = new Map<string, string[]>();
    for (const capture of inventory.captures) {
      const ids = captures.get(capture.agentId) ?? [];
      ids.push(capture.id);
      captures.set(capture.agentId, ids);
    }
    for (const ids of captures.values()) {
      if (!deletionCaptureIdsSchema.safeParse(ids).success)
        throw new ApiError(409, 'vm_deletion_inventory_limit', 'Too many captures for one Agent.');
    }
    const id = randomUUID();
    await db.execute(
      `INSERT INTO vm_deletion_reservations (id, request_id, emulator_type, vm_name, requested_by_user_id, manifest)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [
        id,
        requestId,
        inventory.vm.emulatorType,
        inventory.vm.vmName,
        userId,
        JSON.stringify(inventory),
      ],
    );
    for (const machine of inventory.machines) {
      await db.execute(
        `INSERT INTO vm_deletion_virtualbox_tasks (id, reservation_id, agent_id, machine_uuid, machine_name)
         VALUES (?, ?, ?, ?, ?)`,
        [randomUUID(), id, machine.agentId, machine.uuid, machine.name],
      );
    }
    if (inventory.vm.emulatorType === 'virtualbox') {
      return { id, state: 'reserved' as const };
    }
    if (input.emulatorType === '86box' || input.emulatorType === 'qemu') {
      await reserveArchiveCacheCleanup(db, id, input.emulatorType, inventory.vm.vmName);
    }
    const present = new Set(
      inventory.copies
        .filter((copy) => copy.executionState !== 'absent')
        .map((copy) => copy.agentId),
    );
    for (const copy of inventory.copies) {
      if (!present.has(copy.agentId)) continue;
      await db.execute(
        `INSERT INTO vm_deletion_local_tasks (id, reservation_id, agent_id, expected_version_id, capture_ids)
         VALUES (?, ?, ?, ?, ?)`,
        [
          randomUUID(),
          id,
          copy.agentId,
          copy.expectedVersionId,
          JSON.stringify(captures.get(copy.agentId) ?? []),
        ],
      );
    }
    const mediaAgents = new Set([
      ...inventory.copies
        .filter((copy) => copy.executionState === 'absent')
        .map((copy) => copy.agentId),
      ...inventory.formerCopyAgentIds,
      ...captures.keys(),
      ...inventory.workspaces
        .filter((workspace) => workspace.purpose === 'manual' && workspace.state === 'ready')
        .map((workspace) => workspace.agentId),
    ]);
    for (const agentId of mediaAgents) {
      if (present.has(agentId)) continue;
      await db.execute(
        `INSERT INTO vm_deletion_local_tasks (id, reservation_id, agent_id, media_only, capture_ids)
         VALUES (?, ?, ?, TRUE, ?)`,
        [randomUUID(), id, agentId, JSON.stringify(captures.get(agentId) ?? [])],
      );
    }
    for (const workspace of inventory.workspaces) {
      if (workspace.purpose !== 'manual' || workspace.state !== 'ready') continue;
      await db.execute(
        `UPDATE vm_workspaces SET deletion_reservation_id = ?, state = 'discarding',
           discard_requested_at = UTC_TIMESTAMP(3), next_retry_at = NULL
         WHERE id = ? AND state = 'ready'`,
        [id, workspace.workspaceId],
      );
    }
    return { id, state: 'reserved' as const };
  }).catch((error: unknown) => {
    if ((error as { code?: string }).code === 'ER_DUP_ENTRY') {
      throw new ApiError(
        409,
        'request_id_reused',
        'This request ID already belongs to a deletion.',
      );
    }
    throw error;
  });
}

/** Revocation is a precondition, not evidence that the disk has been wiped. */
export async function retireVmDeletionCopy(
  pool: Pool,
  id: string,
  agentId: string,
  userId: string,
  reason: string,
): Promise<void> {
  const explanation = reason.trim();
  if (!explanation || explanation.length > 255)
    throw new ApiError(
      400,
      'vm_deletion_retirement_reason',
      'Supply a retirement reason (1–255 characters).',
    );
  await withTransaction(pool, async (db) => {
    const [result] = await db.execute<ResultSetHeader>(
      `UPDATE vm_deletion_local_tasks t
     JOIN vm_deletion_reservations d ON d.id = t.reservation_id
     JOIN agents a ON a.id = t.agent_id AND a.revoked_at IS NOT NULL
     LEFT JOIN local_copy_removals op ON op.id = t.removal_id AND op.deletion_task_id = t.id
     SET t.retired_at = UTC_TIMESTAMP(3), t.retired_by_user_id = ?, t.retirement_reason = ?
     WHERE t.reservation_id = ? AND t.agent_id = ?
       AND d.completed_at IS NULL AND t.retired_at IS NULL
       AND (op.state IS NULL OR op.state = 'failed' OR (op.state = 'succeeded' AND op.cleanup_pending))`,
      [userId, explanation, id, agentId],
    );
    const [virtualBox] = await db.execute<ResultSetHeader>(
      `UPDATE vm_deletion_virtualbox_tasks t
     JOIN vm_deletion_reservations d ON d.id = t.reservation_id
     JOIN agents a ON a.id = t.agent_id AND a.revoked_at IS NOT NULL
     SET t.retired_at = UTC_TIMESTAMP(3), t.retired_by_user_id = ?, t.retirement_reason = ?
     WHERE t.reservation_id = ? AND t.agent_id = ?
       AND d.completed_at IS NULL AND t.retired_at IS NULL
       AND t.removal_confirmed_at IS NULL`,
      [userId, explanation, id, agentId],
    );
    const [cache] = await db.execute<ResultSetHeader>(
      `UPDATE agent_archive_cache_cleanup t
       JOIN vm_deletion_reservations d ON d.id = t.reservation_id
       JOIN agents a ON a.id = t.agent_id AND a.revoked_at IS NOT NULL
       SET t.retired_at = UTC_TIMESTAMP(3), t.retired_by_user_id = ?, t.retirement_reason = ?
       WHERE t.reservation_id = ? AND t.agent_id = ?
         AND d.completed_at IS NULL AND t.retired_at IS NULL AND t.confirmed_at IS NULL`,
      [userId, explanation, id, agentId],
    );
    if (!result.affectedRows && !virtualBox.affectedRows && !cache.affectedRows)
      throw new ApiError(
        409,
        'vm_deletion_retirement_unavailable',
        'Only a revoked Agent with unresolved cleanup can be retired.',
      );
  });
}

export async function deletionCopyProgress(db: PoolConnection, id: string) {
  const [tasks] = await db.execute<
    (RowDataPacket & {
      agent_id: string;
      retired: number;
      confirmed: number;
    })[]
  >(
    `SELECT t.agent_id, t.retired_at IS NOT NULL AS retired,
        (op.state <=> 'succeeded' AND COALESCE(op.cleanup_pending = 0, FALSE)) AS confirmed
     FROM vm_deletion_local_tasks t
     LEFT JOIN local_copy_removals op ON op.id = t.removal_id AND op.deletion_task_id = t.id
     WHERE t.reservation_id = ? FOR UPDATE`,
    [id],
  );
  const [virtualBox] = await db.execute<
    (RowDataPacket & {
      agent_id: string;
      machine_uuid: string;
      retired: number;
      confirmed: number;
    })[]
  >(
    `SELECT agent_id, machine_uuid, retired_at IS NOT NULL AS retired,
        removal_confirmed_at IS NOT NULL AS confirmed
     FROM vm_deletion_virtualbox_tasks WHERE reservation_id = ? FOR UPDATE`,
    [id],
  );
  return {
    pending: tasks.some((task) => !task.retired && !task.confirmed),
    retired: new Set(tasks.filter((task) => task.retired).map((task) => task.agent_id)),
    machinesPending: virtualBox.some((task) => !task.retired && !task.confirmed),
    retiredMachines: new Set(
      virtualBox
        .filter((task) => task.retired)
        .map((task) => `${task.agent_id}/${task.machine_uuid}`),
    ),
    retiredMachineAgents: new Set(
      virtualBox.filter((task) => task.retired).map((task) => task.agent_id),
    ),
  };
}

/** Queue the same verified archive jobs used for snapshot deletion, including the master. */
export async function stageNativeVmArchives(pool: Pool, vm: CatalogVmIdentity, id: string) {
  return withTransaction(pool, async (db) => {
    const keys = [vm.emulatorType, vm.vmName];
    await db.execute(
      'SELECT 1 FROM virtual_machines WHERE emulator_type = ? AND vm_name = ? FOR UPDATE',
      keys,
    );
    const [reservations] = await db.execute<Reservation[]>(
      `SELECT * FROM vm_deletion_reservations
       WHERE emulator_type = ? AND vm_name = ? AND id = ? FOR UPDATE`,
      [...keys, id],
    );
    const reservation = reservations[0];
    if (!reservation) throw new ApiError(404, 'vm_deletion_not_found', 'VM deletion not found');
    if (['deleting', 'completed', 'completed_unconfirmed'].includes(reservation.state)) return;
    if (!['reserved', 'pending_agent_cleanup'].includes(reservation.state)) {
      throw new ApiError(
        409,
        'vm_deletion_state_changed',
        'VM deletion has moved to another phase',
      );
    }
    // Reservation checked every bounded archive identity under the same VM lock. Versions
    // cannot change behind the fence. Keep the rows until offline Agents finish.
    await db.execute("UPDATE vm_deletion_reservations SET state = 'deleting' WHERE id = ?", [id]);
    await db.execute(
      `INSERT INTO vm_version_deletions
         (version_id, emulator_type, vm_name, request_id, requested_by_user_id,
          repository_id, archive_key, archive_sha256, archive_size_bytes, vm_deletion_id)
       SELECT v.id, v.emulator_type, v.vm_name, UUID(), ?, v.repository_id,
              v.archive_key, v.archive_sha256, v.archive_size_bytes, ?
       FROM vm_versions v LEFT JOIN vm_version_deletions d ON d.version_id = v.id
       WHERE v.emulator_type = ? AND v.vm_name = ? AND d.version_id IS NULL`,
      [reservation.requested_by_user_id, id, ...keys],
    );
  });
}

/** Read filters never treat a failed cleanup as making the original VM available again. */
export const vmNotDeleting = (alias: string) =>
  `NOT EXISTS (SELECT 1 FROM vm_deletion_reservations AS deletion
    WHERE deletion.emulator_type = ${alias}.emulator_type AND deletion.vm_name = ${alias}.vm_name
      AND deletion.name_fenced = 1)`;

export async function isVmDeleting(pool: Pool, vm: CatalogVmIdentity): Promise<boolean> {
  const [rows] = await pool.execute<RowDataPacket[]>(
    'SELECT 1 FROM vm_deletion_reservations WHERE emulator_type = ? AND vm_name = ? AND name_fenced = 1',
    [vm.emulatorType, vm.vmName],
  );
  return rows.length !== 0;
}
