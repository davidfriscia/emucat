import type { VmIdentity } from '@emucat/contracts';
import type { Pool, PoolConnection, RowDataPacket } from 'mysql2/promise';
import { withTransaction } from '../db/pool.js';
import { ApiError } from '../errors.js';
import { MAX_OBJECTS_PER_KIND, readVmDeletionInventory } from './vm-deletion-inventory.js';
import { deletionCopyProgress } from './vm-deletion-reservations.js';

interface VersionNode extends RowDataPacket {
  id: string;
  parent_version_id: string | null;
  promoted_from_parent_version_id: string | null;
}

/** Delete in dependency order without weakening either version-tree foreign key. */
async function purgeVersionTree(db: PoolConnection, keys: [string, string]): Promise<void> {
  const [nodes] = await db.execute<VersionNode[]>(
    `SELECT id, parent_version_id, promoted_from_parent_version_id FROM vm_versions
     WHERE emulator_type = ? AND vm_name = ? LIMIT ${MAX_OBJECTS_PER_KIND + 1} FOR UPDATE`,
    keys,
  );
  if (nodes.length > MAX_OBJECTS_PER_KIND)
    throw new ApiError(409, 'vm_deletion_inventory_limit', 'Too many versions to purge.');
  const parents = new Map<string, string[]>();
  const children = new Map(nodes.map(({ id }) => [id, 0]));
  for (const node of nodes) {
    const refs = [node.parent_version_id, node.promoted_from_parent_version_id].filter(
      (id): id is string => id !== null,
    );
    parents.set(node.id, refs);
    for (const id of refs) {
      const count = children.get(id);
      if (count === undefined)
        throw new ApiError(409, 'vm_deletion_version_tree', 'The version has an unknown parent.');
      children.set(id, count + 1);
    }
  }
  let leaves = nodes.filter(({ id }) => children.get(id) === 0).map(({ id }) => id);
  let deleted = 0;
  while (leaves.length) {
    const next: string[] = [];
    for (let offset = 0; offset < leaves.length; offset += 100) {
      const batch = leaves.slice(offset, offset + 100);
      await db.execute(
        `DELETE FROM vm_versions WHERE emulator_type = ? AND vm_name = ?
           AND id IN (${batch.map(() => '?').join(', ')})`,
        [...keys, ...batch],
      );
      deleted += batch.length;
    }
    for (const id of leaves) {
      for (const parent of parents.get(id) ?? []) {
        const remaining = (children.get(parent) ?? 0) - 1;
        children.set(parent, remaining);
        if (remaining === 0) next.push(parent);
      }
    }
    leaves = next;
  }
  if (deleted !== nodes.length)
    throw new ApiError(
      409,
      'vm_deletion_version_tree',
      'The version tree cannot be purged safely.',
    );
}

/** Final native metadata transaction. Physical cleanup is checked, never inferred from a missing row. */
export async function purgeNativeVmDeletion(pool: Pool, vm: VmIdentity, id: string): Promise<void> {
  await withTransaction(pool, async (db) => {
    const keys: [string, string] = [vm.emulatorType, vm.vmName];
    await db.execute(
      'SELECT 1 FROM virtual_machines WHERE emulator_type = ? AND vm_name = ? FOR UPDATE',
      keys,
    );
    const [rows] = await db.execute<RowDataPacket[]>(
      `SELECT state, server_media_cleaned_at FROM vm_deletion_reservations
       WHERE id = ? AND emulator_type = ? AND vm_name = ? FOR UPDATE`,
      [id, ...keys],
    );
    const reservation = rows[0];
    if (reservation && ['completed', 'completed_unconfirmed'].includes(reservation.state)) return;
    if (reservation?.state !== 'deleting' || !reservation.server_media_cleaned_at)
      throw new ApiError(
        409,
        'vm_deletion_cleanup_pending',
        'Server media cleanup is not confirmed.',
      );

    const inventory = await readVmDeletionInventory(db, vm);
    const copies = await deletionCopyProgress(db, id);
    const [cache] = await db.execute<RowDataPacket[]>(
      `SELECT retired_at FROM agent_archive_cache_cleanup
       WHERE reservation_id = ? AND confirmed_at IS NULL
       ORDER BY retired_at LIMIT 1 FOR UPDATE`,
      [id],
    );
    if (cache[0]?.retired_at === null) {
      throw new ApiError(
        409,
        'vm_deletion_cleanup_pending',
        'Agent archive cache cleanup is not confirmed.',
      );
    }
    if (
      inventory.kind !== 'native' ||
      inventory.machines.some(
        (machine) => !copies.retiredMachines.has(`${machine.agentId}/${machine.uuid}`),
      ) ||
      inventory.mediaCandidates.length ||
      inventory.workspaces.some(
        (workspace) => workspace.reservationId !== id || !copies.retired.has(workspace.agentId),
      ) ||
      inventory.copies.some(
        (copy) =>
          copy.executionState !== 'absent' &&
          !copies.retired.has(copy.agentId) &&
          !copies.retiredMachineAgents.has(copy.agentId),
      )
    )
      throw new ApiError(409, 'vm_deletion_cleanup_pending', 'VM cleanup is not confirmed.');
    const [archives] = await db.execute<RowDataPacket[]>(
      `SELECT 1 FROM vm_versions v LEFT JOIN vm_version_deletions d
         ON d.version_id = v.id AND d.emulator_type = v.emulator_type AND d.vm_name = v.vm_name
         AND d.repository_id = v.repository_id AND d.archive_key = v.archive_key
         AND d.archive_sha256 = v.archive_sha256 AND d.archive_size_bytes = v.archive_size_bytes
         AND d.state = 'deleted'
       WHERE v.emulator_type = ? AND v.vm_name = ? AND d.version_id IS NULL
       LIMIT 1 LOCK IN SHARE MODE`,
      keys,
    );
    if (archives.length || copies.pending || copies.machinesPending)
      throw new ApiError(
        409,
        'vm_deletion_cleanup_pending',
        'Archive or copy cleanup is not confirmed.',
      );

    await db.execute(
      `UPDATE vm_deletion_local_tasks
       SET removal_confirmed_at = IF(retired_at IS NULL, UTC_TIMESTAMP(3), NULL), removal_id = NULL
       WHERE reservation_id = ?`,
      [id],
    );
    await db.execute(
      `DELETE c FROM qemu_captures c
       JOIN vm_sessions s ON s.id = c.session_id AND s.emulator_type = c.emulator_type
         AND s.vm_name = c.vm_name
       WHERE s.emulator_type = ? AND s.vm_name = ?`,
      keys,
    );
    const metadata = [
      'vm_remaster_operations',
      'registration_operations',
      'restore_operations',
      'vm_verifications',
      'vm_sessions',
      'vm_workspaces',
      'virtualbox_operations',
      'virtualbox_sources',
      'local_copy_removals',
      'agent_vm_state',
      'vm_tags',
      'vm_media_suppressions',
    ] as const;
    for (const table of metadata) {
      await db.execute(`DELETE FROM ${table} WHERE emulator_type = ? AND vm_name = ?`, keys);
    }
    await purgeVersionTree(db, keys);
    await db.execute('DELETE FROM virtual_machines WHERE emulator_type = ? AND vm_name = ?', keys);
    await db.execute(
      'UPDATE vm_deletion_reservations SET state = ?, completed_at = UTC_TIMESTAMP(3) WHERE id = ?',
      [
        copies.retired.size || copies.retiredMachines.size || cache.length
          ? 'completed_unconfirmed'
          : 'completed',
        id,
      ],
    );
  });
}
