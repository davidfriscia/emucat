import { packageMetadataSchema } from '@emucat/contracts';
import type { Pool, PoolConnection, RowDataPacket } from 'mysql2/promise';
import { ApiError } from './errors.js';

type Executor = Pool | PoolConnection;

const windowsRepositoryGrants = `SELECT 1 FROM agent_repositories ar JOIN agents a ON a.id = ar.agent_id
  WHERE ar.repository_id = r.id AND a.paired_at IS NOT NULL AND a.revoked_at IS NULL
    AND a.platform = 'windows' AND a.architecture = 'x86_64'`;

export const bindablePackageRepository = `r.enabled = 1 AND r.kind = 'sftp'
  AND EXISTS (${windowsRepositoryGrants})`;

export async function managedPackage(
  executor: Executor,
  id: string,
  agentId?: string,
  lock = false,
) {
  const [rows] = await executor.execute<RowDataPacket[]>(
    `SELECT p.*, r.name AS repository_name, r.enabled FROM emulator_packages p
      JOIN repositories r ON r.id = p.repository_id AND r.kind = 'sftp'
      WHERE p.package_id = ?${lock ? ' FOR UPDATE' : ''}`,
    [id],
  );
  const p = rows[0];
  if (!p || p.state !== 'ready' || p.verification !== 'verified' || !p.enabled) {
    throw new ApiError(
      409,
      'emulator_package_unavailable',
      'The exact 86Box package must be verified and its repository enabled.',
    );
  }
  const repositoryId = String(p.repository_id);
  if (agentId) {
    const [grants] = await executor.execute<RowDataPacket[]>(
      'SELECT 1 FROM agent_repositories WHERE agent_id = ? AND repository_id = ?',
      [agentId, repositoryId],
    );
    if (!grants.length)
      throw new ApiError(
        409,
        'repository_not_authorized',
        'This Agent is not associated with the emulator package repository.',
      );
  } else {
    const [grants] = await executor.execute<RowDataPacket[]>(
      `SELECT 1 FROM repositories r WHERE r.id = ? AND EXISTS (${windowsRepositoryGrants})`,
      [repositoryId],
    );
    if (!grants.length)
      throw new ApiError(
        409,
        'repository_not_authorized',
        'Associate an eligible Windows x64 Agent with the package repository first.',
      );
  }
  return {
    repositoryId,
    package: packageMetadataSchema.parse({
      packageId: p.package_id,
      emulatorVersion: p.emulator_version,
      architecture: 'x64',
      formatVersion: 1,
      archiveSha256: p.archive_sha256,
      archiveSizeBytes: Number(p.archive_size_bytes),
      expandedSizeBytes: Number(p.expanded_size_bytes),
      fileCount: Number(p.file_count),
    }),
  };
}

export async function associate86BoxPackage(pool: Pool, vmName: string, packageId: string) {
  const db = await pool.getConnection();
  try {
    await db.beginTransaction();
    const [rows] = await db.execute<RowDataPacket[]>(
      "SELECT emulator_package_id FROM virtual_machines WHERE emulator_type = '86box' AND vm_name = ? FOR UPDATE",
      [vmName],
    );
    if (!rows[0]) throw new ApiError(404, 'vm_not_found', '86Box VM not found.');
    if (rows[0].emulator_package_id === packageId) {
      await db.commit();
      return;
    }
    if (rows[0].emulator_package_id !== null) {
      throw new ApiError(
        409,
        'emulator_package_bound',
        'This VM already has a permanent emulator package.',
      );
    }
    const [busy] = await db.execute<RowDataPacket[]>(
      `SELECT 1 FROM vm_sessions WHERE emulator_type = '86box' AND vm_name = ? AND active_marker = 1
       UNION ALL SELECT 1 FROM vm_workspaces WHERE emulator_type = '86box' AND vm_name = ? AND active_marker = 1
       UNION ALL SELECT 1 FROM restore_operations WHERE emulator_type = '86box' AND vm_name = ? AND active_marker = 1
       UNION ALL SELECT 1 FROM registration_operations WHERE emulator_type = '86box' AND
         (vm_name = ? OR clone_source_vm_name = ?) AND active_marker = 1
       UNION ALL SELECT 1 FROM vm_verifications WHERE emulator_type = '86box' AND vm_name = ? AND active_marker = 1
       UNION ALL SELECT 1 FROM local_copy_removals WHERE emulator_type = '86box' AND vm_name = ? AND active_marker = 1
       UNION ALL SELECT 1 FROM vm_remaster_operations WHERE emulator_type = '86box' AND vm_name = ? AND active_marker = 1
       UNION ALL SELECT 1 FROM vm_version_deletions WHERE emulator_type = '86box' AND vm_name = ? AND state = 'deleting'
       LIMIT 1`,
      Array<string>(9).fill(vmName),
    );
    if (busy.length)
      throw new ApiError(
        409,
        'vm_busy',
        'Stop the VM and finish its active operations before associating a package.',
      );
    await managedPackage(db, packageId, undefined, true);
    await db.execute(
      "UPDATE virtual_machines SET emulator_package_id = ? WHERE emulator_type = '86box' AND vm_name = ?",
      [packageId, vmName],
    );
    await db.commit();
  } catch (error) {
    await db.rollback();
    throw error;
  } finally {
    db.release();
  }
}
