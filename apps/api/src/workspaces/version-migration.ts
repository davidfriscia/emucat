import { randomUUID } from 'node:crypto';
import { archiveObjectKey, type VmIdentity } from '@emucat/contracts';
import type { Pool, PoolConnection, RowDataPacket } from 'mysql2/promise';
import { withTransaction } from '../db/pool.js';
import { ApiError } from '../errors.js';
import { managedPackage } from '../managed-86box.js';

export type MigrationAction = 'change' | 'apply';

type MigrationWorkspace = RowDataPacket & {
  id: string;
  agent_id: string;
  vm_name: string;
  state: string;
  requested_by_user_id: string | null;
  base_version_id: string;
  dry_run_package_id: string;
  dry_run_source_package_id: string;
  dry_run_archive_sha256: string;
  dry_run_master_id: string | null;
  dry_run_master_attested: number;
  dry_run_completion_id: string | null;
  dry_run_migration: MigrationAction | null;
  dry_run_migration_committed_at: Date | null;
  abandoned_at: Date | null;
  snapshot_operation_id: string | null;
};

const stale = () =>
  new ApiError(
    409,
    'dry_run_source_changed',
    'The VM, master or package changed. Start a new Dry Run.',
  );

/** Call inside the transaction reserving a native operation. A per-VM lock orders competing reservations. */
export async function guardMigration(connection: PoolConnection, vm: VmIdentity): Promise<number> {
  if (vm.emulatorType !== '86box') return 0;
  const [vms] = await connection.execute<RowDataPacket[]>(
    `SELECT local_restore_generation FROM virtual_machines
     WHERE emulator_type = '86box' AND vm_name = ? FOR UPDATE`,
    [vm.vmName],
  );
  const [pending] = await connection.execute<RowDataPacket[]>(
    `SELECT 1 FROM vm_workspaces WHERE emulator_type = '86box' AND vm_name = ?
     AND dry_run_migration_active = 1 LOCK IN SHARE MODE`,
    [vm.vmName],
  );
  if (pending.length) {
    throw new ApiError(409, 'vm_busy', 'An emulator version migration is publishing for this VM.');
  }
  return Number(vms[0]?.local_restore_generation ?? 0);
}

async function workspaceIn(
  connection: PoolConnection,
  workspaceId: string,
): Promise<MigrationWorkspace> {
  const [identities] = await connection.execute<RowDataPacket[]>(
    `SELECT agent_id, vm_name FROM vm_workspaces WHERE id = ? AND purpose = 'dry_run'`,
    [workspaceId],
  );
  const identity = identities[0];
  if (!identity) throw new ApiError(404, 'dry_run_unavailable', 'Dry Run not found.');
  // Keep the Agent → VM order used by Start, then serialize with other decisions for this copy.
  await connection.execute('SELECT id FROM agents WHERE id = ? FOR UPDATE', [identity.agent_id]);
  await connection.execute(
    "SELECT vm_name FROM virtual_machines WHERE emulator_type = '86box' AND vm_name = ? FOR UPDATE",
    [identity.vm_name],
  );
  const [rows] = await connection.execute<MigrationWorkspace[]>(
    `SELECT * FROM vm_workspaces WHERE id = ? FOR UPDATE`,
    [workspaceId],
  );
  if (!rows[0]) throw new ApiError(404, 'dry_run_unavailable', 'Dry Run not found.');
  return rows[0];
}

async function checkSource(
  connection: PoolConnection,
  w: MigrationWorkspace,
  action: MigrationAction,
): Promise<string> {
  if (!w.dry_run_master_id || w.abandoned_at) throw stale();
  if (
    action === 'apply' &&
    (!w.dry_run_master_attested || w.dry_run_master_id !== w.base_version_id)
  ) {
    throw new ApiError(
      409,
      'dry_run_apply_requires_master',
      'Only a Dry Run of the master can replace it.',
    );
  }
  const [rows] = await connection.execute<RowDataPacket[]>(
    `SELECT v.id, v.repository_id, v.archive_sha256, v.kind, v.retired_at,
            current.id AS master_id, m.emulator_package_id, s.execution_state, s.started_at,
            a.revoked_at, a.platform, a.architecture, r.enabled, r.kind AS repository_kind,
            actor.id AS administrator,
            ar.agent_id AS grant_id, d.version_id AS deleted
     FROM vm_workspaces w
     JOIN virtual_machines m ON m.emulator_type = w.emulator_type AND m.vm_name = w.vm_name
       AND m.execution_model = 'native'
     JOIN vm_versions v ON v.id = w.base_version_id AND v.emulator_type = w.emulator_type AND v.vm_name = w.vm_name
     JOIN vm_versions current ON current.emulator_type = w.emulator_type AND current.vm_name = w.vm_name
       AND current.master_marker = 1
     JOIN vm_sessions s ON s.id = w.session_id AND s.workspace_id = w.id AND s.agent_id = w.agent_id
       AND s.dry_run AND s.emulator_package_id = w.dry_run_package_id AND s.source_version_id = v.id
     JOIN agents a ON a.id = w.agent_id
     LEFT JOIN users actor ON actor.id = w.requested_by_user_id
       AND actor.role = 'admin' AND actor.disabled_at IS NULL
     JOIN repositories r ON r.id = v.repository_id
     LEFT JOIN agent_repositories ar ON ar.agent_id = a.id AND ar.repository_id = r.id
     LEFT JOIN vm_version_deletions d ON d.version_id = v.id
     WHERE w.id = ? FOR UPDATE`,
    [w.id],
  );
  const source = rows[0];
  if (
    !source ||
    source.deleted ||
    source.retired_at ||
    source.master_id !== w.dry_run_master_id ||
    source.archive_sha256 !== w.dry_run_archive_sha256 ||
    source.emulator_package_id !== w.dry_run_source_package_id
  )
    throw stale();
  if (!source.started_at || !['stopped', 'exited'].includes(String(source.execution_state))) {
    throw new ApiError(
      409,
      'dry_run_process_unconfirmed',
      'The assigned Agent must confirm the stopped test.',
    );
  }
  if (!source.administrator) {
    throw new ApiError(
      403,
      'dry_run_owner_required',
      'The administrator who started the Dry Run is no longer authorized.',
    );
  }
  if (
    source.revoked_at ||
    source.platform !== 'windows' ||
    source.architecture !== 'x86_64' ||
    !source.enabled ||
    source.repository_kind !== 'sftp' ||
    !source.grant_id
  ) {
    throw new ApiError(
      409,
      'repository_not_authorized',
      'The tested archive repository is not available to the assigned Agent.',
    );
  }
  await managedPackage(connection, w.dry_run_package_id, w.agent_id, true);
  return source.repository_id as string;
}

async function checkConflicts(
  connection: PoolConnection,
  w: MigrationWorkspace,
  currentOperation: string | null = null,
): Promise<void> {
  const tables = [
    ['vm_sessions', 'vm_name = ? AND active_marker = 1', [w.vm_name]],
    ['vm_workspaces', 'vm_name = ? AND id <> ? AND active_marker = 1', [w.vm_name, w.id]],
    ['restore_operations', 'vm_name = ? AND active_marker = 1', [w.vm_name]],
    [
      'registration_operations',
      'vm_name = ? AND NOT (id <=> ?) AND active_marker = 1',
      [w.vm_name, currentOperation],
    ],
    ['registration_operations', 'clone_source_vm_name = ? AND active_marker = 1', [w.vm_name]],
    ['vm_remaster_operations', 'vm_name = ? AND active_marker = 1', [w.vm_name]],
    ['vm_version_deletions', "vm_name = ? AND state = 'deleting'", [w.vm_name]],
    ['vm_verifications', 'vm_name = ? AND active_marker = 1', [w.vm_name]],
    ['local_copy_removals', 'vm_name = ? AND active_marker = 1', [w.vm_name]],
  ] as const;
  for (const [table, predicate, values] of tables) {
    const [busy] = await connection.execute<RowDataPacket[]>(
      `SELECT 1 FROM ${table} WHERE emulator_type = '86box' AND ${predicate} LIMIT 1 LOCK IN SHARE MODE`,
      [...values],
    );
    if (busy.length)
      throw new ApiError(
        409,
        'vm_busy',
        'Finish other VM operations before changing its emulator version.',
      );
  }
}

async function finish(
  connection: PoolConnection,
  w: MigrationWorkspace,
  action: MigrationAction,
): Promise<void> {
  await connection.execute(
    'UPDATE vm_workspaces SET dry_run_migration_committing = TRUE WHERE id = ?',
    [w.id],
  );
  const [result] = await connection.execute<import('mysql2/promise').ResultSetHeader>(
    `UPDATE virtual_machines SET emulator_package_id = ?,
       local_restore_generation = local_restore_generation + ?
     WHERE emulator_type = '86box' AND vm_name = ? AND emulator_package_id = ?`,
    [w.dry_run_package_id, action === 'apply' ? 1 : 0, w.vm_name, w.dry_run_source_package_id],
  );
  if (result.affectedRows !== 1) throw stale();
  await connection.execute(
    `UPDATE vm_workspaces SET dry_run_migration_committing = FALSE,
       dry_run_migration_committed_at = UTC_TIMESTAMP(3), state = 'discarding',
       discard_requested_at = UTC_TIMESTAMP(3), next_retry_at = NULL
     WHERE id = ?`,
    [w.id],
  );
}

export async function reserveMigration(
  pool: Pool,
  workspaceId: string,
  requestId: string,
  action: MigrationAction,
  userId: string,
  capable: (agentId: string) => boolean,
): Promise<{ operationId: string; agentId: string } | null> {
  return withTransaction(pool, async (connection) => {
    const w = await workspaceIn(connection, workspaceId);
    if (w.requested_by_user_id !== userId) {
      throw new ApiError(
        403,
        'dry_run_owner_required',
        'Only the administrator who started this test can migrate its VM.',
      );
    }
    if (
      w.dry_run_completion_id &&
      (w.dry_run_completion_id !== requestId || w.dry_run_migration !== action)
    ) {
      throw new ApiError(
        409,
        'dry_run_completion_in_progress',
        'This Dry Run already has a different completion request.',
      );
    }
    if (w.dry_run_migration_committed_at || w.state === 'publishing') return null;
    if (!['held', 'publish_failed'].includes(w.state)) {
      throw new ApiError(409, 'dry_run_unavailable', 'This Dry Run is not awaiting a decision.');
    }
    if (!capable(w.agent_id)) {
      throw new ApiError(
        409,
        'agent_cannot_migrate',
        'Reconnect the updated Windows Agent that ran this test.',
      );
    }
    const repositoryId = await checkSource(connection, w, action);
    await checkConflicts(connection, w);
    const operationId = action === 'apply' ? randomUUID() : null;
    await connection.execute(
      `UPDATE vm_workspaces SET dry_run_migration = ?, dry_run_completion_id = ?,
         state = 'publishing', snapshot_operation_id = ?,
         error_code = NULL, error_message = NULL, next_retry_at = NULL
       WHERE id = ?`,
      // The registration row is linked below after insertion, because snapshot_operation_id is a FK.
      [action, requestId, null, w.id],
    );
    if (!operationId) {
      await finish(connection, w, action);
      return null;
    }
    const versionId = randomUUID();
    await connection.execute(
      `INSERT INTO registration_operations
       (id, agent_id, repository_id, requested_by_user_id, emulator_type, vm_name,
        mode, version_id, archive_key, emulator_package_id, dry_run_migration_workspace_id)
       VALUES (?, ?, ?, ?, '86box', ?, 'remaster', ?, ?, ?, ?)`,
      [
        operationId,
        w.agent_id,
        repositoryId,
        userId,
        w.vm_name,
        versionId,
        archiveObjectKey({ emulatorType: '86box', vmName: w.vm_name }, versionId),
        w.dry_run_package_id,
        w.id,
      ],
    );
    await connection.execute(
      `UPDATE vm_workspaces SET snapshot_operation_id = ?, publish_attempts = publish_attempts + 1 WHERE id = ?`,
      [operationId, w.id],
    );
    return { operationId, agentId: w.agent_id };
  }).catch((error: unknown) => {
    if ((error as { code?: string }).code === 'ER_DUP_ENTRY') {
      throw new ApiError(
        409,
        'operation_in_progress',
        'This request ID or its Agent already has an active operation.',
      );
    }
    if (
      ['ER_LOCK_DEADLOCK', 'ER_LOCK_WAIT_TIMEOUT', 'ER_CHECKREAD'].includes(
        (error as { code?: string }).code ?? '',
      )
    ) {
      throw new ApiError(
        409,
        'vm_busy',
        'The VM changed during the reservation. Review its current state and retry.',
      );
    }
    throw error;
  });
}

/** The Agent has published an immutable archive; the catalog switch and both receipts commit together. */
export async function commitMigrationIn(
  connection: PoolConnection,
  operation: RowDataPacket,
): Promise<void> {
  const w = await workspaceIn(connection, operation.dry_run_migration_workspace_id as string);
  if (
    w.state !== 'publishing' ||
    w.dry_run_migration !== 'apply' ||
    w.snapshot_operation_id !== operation.id ||
    w.agent_id !== operation.agent_id ||
    w.vm_name !== operation.vm_name ||
    w.dry_run_package_id !== operation.emulator_package_id ||
    w.requested_by_user_id !== operation.requested_by_user_id
  )
    throw stale();
  const repositoryId = await checkSource(connection, w, 'apply');
  if (repositoryId !== operation.repository_id) throw stale();
  await checkConflicts(connection, w, operation.id as string);
  await connection.execute('UPDATE vm_versions SET retired_at = UTC_TIMESTAMP(3) WHERE id = ?', [
    w.dry_run_master_id,
  ]);
  await connection.execute(
    `INSERT INTO vm_versions
       (id, emulator_type, vm_name, kind, repository_id, archive_key, archive_sha256,
        archive_size_bytes, created_by_agent_id, created_by_user_id)
     VALUES (?, '86box', ?, 'master', ?, ?, ?, ?, ?, ?)`,
    [
      operation.version_id,
      w.vm_name,
      repositoryId,
      operation.archive_key,
      operation.archive_sha256,
      operation.archive_size_bytes,
      operation.agent_id,
      operation.requested_by_user_id,
    ],
  );
  await finish(connection, w, 'apply');
  await connection.execute(
    `UPDATE registration_operations SET state = 'succeeded', local_copy = 'preserved',
       committed_at = UTC_TIMESTAMP(3), finished_at = UTC_TIMESTAMP(3),
       progress_done_bytes = NULL, progress_total_bytes = NULL WHERE id = ?`,
    [operation.id],
  );
}
