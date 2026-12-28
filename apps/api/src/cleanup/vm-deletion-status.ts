import { vmDeletionStatusSchema, type VmDeletionStatus } from '@emucat/contracts';
import type { Pool, RowDataPacket } from 'mysql2/promise';
import { withTransaction } from '../db/pool.js';
import { ApiError } from '../errors.js';

export async function readVmDeletionStatus(
  pool: Pool,
  id: string,
  browserOwner?: string,
): Promise<VmDeletionStatus> {
  return withTransaction(pool, async (db) => {
    const [rows] = await db.execute<RowDataPacket[]>(
      `SELECT d.id, d.emulator_type, d.vm_name, d.state, d.last_error_code, d.created_at, d.completed_at,
         b.namespace_id, b.storage_id,
         (SELECT COALESCE(a.error_code, 'vm_deletion_repository_timeout') FROM vm_version_deletions a
           WHERE a.vm_deletion_id = d.id AND a.state = 'deleting'
             AND (a.error_code IS NOT NULL OR a.attempts > 1)
           ORDER BY a.version_id LIMIT 1) AS archive_error,
         (SELECT w.error_code FROM vm_workspaces w
           WHERE w.deletion_reservation_id = d.id AND w.state = 'discarding' AND w.error_code IS NOT NULL
           ORDER BY w.id LIMIT 1) AS workspace_error,
         (SELECT COUNT(*) FROM vm_version_deletions a
           WHERE a.vm_deletion_id = d.id AND a.state <> 'deleted') AS pending_archives,
         (SELECT COUNT(*) FROM vm_workspaces w
           WHERE w.deletion_reservation_id = d.id AND w.state <> 'discarded'
             AND NOT EXISTS (SELECT 1 FROM vm_deletion_local_tasks t
               WHERE t.reservation_id = d.id AND t.agent_id = w.agent_id AND t.retired_at IS NOT NULL))
           AS pending_workspaces
       FROM vm_deletion_reservations d LEFT JOIN browser_vm_deletion_tasks b ON b.reservation_id = d.id
       WHERE d.id = ? AND ${
         browserOwner ? "d.emulator_type = 'pcjs' AND b.owner_id = ?" : "d.emulator_type <> 'pcjs'"
       }`,
      browserOwner ? [id, browserOwner] : [id],
    );
    const row = rows[0];
    if (!row) throw new ApiError(404, 'vm_deletion_not_found', 'VM deletion not found.');
    const [tasks] = await db.execute<RowDataPacket[]>(
      `SELECT a.id, a.name, a.revoked_at, t.media_only, t.retirement_reason, op.error_code,
         op.state = 'requested' AND op.created_at < UTC_TIMESTAMP(3) - INTERVAL 90 SECOND AS stalled,
         CASE
           WHEN t.retired_at IS NOT NULL THEN 'retired_unconfirmed'
           WHEN t.removal_confirmed_at IS NOT NULL THEN 'confirmed'
           WHEN op.state = 'succeeded' THEN IF(op.cleanup_pending, 'cleaning_leftovers', 'confirmed')
           WHEN op.state IN ('requested', 'failed') THEN op.state
           ELSE 'queued'
         END AS state
       FROM vm_deletion_local_tasks t
       JOIN agents a ON a.id = t.agent_id
       LEFT JOIN local_copy_removals op ON op.id = t.removal_id
       WHERE t.reservation_id = ? ORDER BY a.name, a.id`,
      [id],
    );
    const [machines] = await db.execute<RowDataPacket[]>(
      `SELECT t.id, a.id AS agent_id, a.name AS agent_name, a.revoked_at, t.machine_name,
         t.retirement_reason, op.error_code, op.error_message,
         CASE WHEN t.removal_confirmed_at IS NOT NULL THEN 'confirmed'
              WHEN t.retired_at IS NOT NULL THEN 'retired_unconfirmed'
              WHEN op.state = 'failed' THEN 'failed'
              WHEN op.state IN ('succeeded', 'uncertain') THEN 'unconfirmed'
              WHEN op.state = 'running' THEN 'running'
              ELSE 'queued' END AS state
       FROM vm_deletion_virtualbox_tasks t
       JOIN agents a ON a.id = t.agent_id
       LEFT JOIN virtualbox_operations op ON op.id = (SELECT previous.id FROM virtualbox_operations previous
         WHERE previous.deletion_task_id = t.id ORDER BY previous.created_at DESC, previous.id DESC LIMIT 1)
       WHERE t.reservation_id = ? ORDER BY a.name, t.id`,
      [id],
    );
    const [cache] = await db.execute<RowDataPacket[]>(
      `SELECT a.id, a.name, a.revoked_at, SUM(t.retired_at IS NULL) AS pending,
         SUM(t.retired_at IS NOT NULL) AS retired, MAX(t.last_error) AS last_error
       FROM agent_archive_cache_cleanup t JOIN agents a ON a.id = t.agent_id
       WHERE t.reservation_id = ? AND t.confirmed_at IS NULL
       GROUP BY a.id, a.name, a.revoked_at ORDER BY a.name, a.id`,
      [id],
    );
    return vmDeletionStatusSchema.parse({
      id: row.id,
      emulatorType: row.emulator_type,
      vmName: row.vm_name,
      state: row.state,
      pendingArchives: Number(row.pending_archives),
      cacheAgents: cache.map((agent) => ({
        id: agent.id,
        name: agent.name,
        revoked: agent.revoked_at !== null,
        pending: Number(agent.pending),
        retired: Number(agent.retired),
        lastError: agent.last_error,
      })),
      pendingWorkspaces: Number(row.pending_workspaces),
      virtualBoxMachines: machines.map((machine) => ({
        id: machine.id,
        agentId: machine.agent_id,
        agentName: machine.agent_name,
        revoked: machine.revoked_at !== null,
        machineName: machine.machine_name,
        state: machine.state,
        errorCode: machine.error_code,
        message: machine.retirement_reason ?? machine.error_message,
      })),
      lastErrorCode:
        row.completed_at || !['86box', 'qemu'].includes(row.emulator_type)
          ? row.last_error_code
          : (row.last_error_code ??
            row.archive_error ??
            row.workspace_error ??
            tasks.find((task) => task.state === 'failed' && !task.revoked_at)?.error_code ??
            (tasks.some((task) => task.stalled) ? 'vm_deletion_agent_timeout' : null)),
      requestedAt: row.created_at.toISOString(),
      completedAt: row.completed_at?.toISOString() ?? null,
      ...(row.storage_id
        ? { browserStorageIdentity: { deploymentId: row.namespace_id, vmId: row.storage_id } }
        : {}),
      agents: tasks.map((task) => ({
        id: task.id,
        name: task.name,
        revoked: task.revoked_at !== null,
        mediaOnly: Boolean(task.media_only),
        state: task.state,
        errorCode: task.error_code,
        retirementReason: task.retirement_reason,
      })),
    });
  });
}
