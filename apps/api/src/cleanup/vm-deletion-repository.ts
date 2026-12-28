import { archiveObjectKey, type ArchiveDeletePayload, type VmIdentity } from '@emucat/contracts';
import type { FastifyBaseLogger } from 'fastify';
import type { Pool, RowDataPacket } from 'mysql2/promise';
import { ApiError } from '../errors.js';
import { repositoryRecord } from '../registration/repositories.js';
import type { RepositoryAccess } from '../repository-access/ssh.js';
import { MAX_OBJECTS_PER_KIND } from './vm-deletion-inventory.js';

export async function removeVmRepositoryArchive(
  pool: Pool,
  access: RepositoryAccess,
  archive: Omit<ArchiveDeletePayload, 'operationId' | 'directoryOnly'>,
): Promise<'deleted' | 'already_absent'> {
  const key = archiveObjectKey(archive, archive.versionId);
  if (archive.archiveKey !== key || archive.emulatorType === 'virtualbox')
    throw new ApiError(
      409,
      'vm_deletion_archive_identity',
      'An archive path could not be verified.',
    );
  const repository = await repositoryRecord(pool, archive.repositoryId);
  if (!repository?.enabled)
    throw new ApiError(409, 'repository_unavailable', 'The VM repository is not available.');
  const session = await access.open(repository.endpoint);
  try {
    if (!session.removeVmArchive)
      throw new ApiError(
        409,
        'repository_unavailable',
        'Native VM archive cleanup is not available.',
      );
    return await session.removeVmArchive(key, archive.archiveSizeBytes);
  } finally {
    session.close();
  }
}

/** Reuse the relay's configured SFTP connection. No recursive removal and no client-supplied path. */
export async function removeVmRepositoryDirectories(
  pool: Pool,
  access: RepositoryAccess,
  vm: VmIdentity,
  id: string,
  log: FastifyBaseLogger,
  direct: (archive: Omit<ArchiveDeletePayload, 'operationId' | 'directoryOnly'>) => Promise<void>,
): Promise<void> {
  const [reservation] = await pool.execute<RowDataPacket[]>(
    `SELECT repository_dirs_cleaned_at FROM vm_deletion_reservations
     WHERE id = ? AND state = 'deleting' AND emulator_type = ? AND vm_name = ?`,
    [id, vm.emulatorType, vm.vmName],
  );
  if (!reservation[0] || reservation[0].repository_dirs_cleaned_at) return;
  const [archives] = await pool.execute<RowDataPacket[]>(
    `SELECT v.id, v.repository_id, v.archive_key, v.archive_sha256, v.archive_size_bytes, d.state
     FROM vm_versions v LEFT JOIN vm_version_deletions d ON d.version_id = v.id
     WHERE v.emulator_type = ? AND v.vm_name = ? LIMIT ${MAX_OBJECTS_PER_KIND + 1}`,
    [vm.emulatorType, vm.vmName],
  );
  if (archives.length > MAX_OBJECTS_PER_KIND)
    throw new ApiError(
      409,
      'vm_deletion_inventory_limit',
      'Too many versions to clean in one VM deletion.',
    );
  if (archives.some((row) => row.state !== 'deleted'))
    throw new ApiError(409, 'vm_deletion_cleanup_pending', 'Archive cleanup is in progress.');
  const targets = new Map<string, Omit<ArchiveDeletePayload, 'operationId' | 'directoryOnly'>>();
  for (const archive of archives) {
    const key = archiveObjectKey(vm, archive.id as string);
    if (archive.archive_key !== key)
      throw new ApiError(
        409,
        'vm_deletion_archive_identity',
        'An archive path could not be verified.',
      );
    const repositoryId = archive.repository_id as string;
    targets.set(repositoryId, {
      ...vm,
      repositoryId,
      versionId: archive.id as string,
      archiveKey: key,
      archiveSha256: archive.archive_sha256 as string,
      archiveSizeBytes: Number(archive.archive_size_bytes),
    });
  }
  for (const [repositoryId, archive] of targets) {
    if (!access.configured) {
      await direct(archive);
      continue;
    }
    const key = archive.archiveKey.slice(0, archive.archiveKey.lastIndexOf('/'));
    const repository = await repositoryRecord(pool, repositoryId);
    if (!repository?.enabled)
      throw new ApiError(
        409,
        'vm_deletion_repository_directory',
        'The VM repository is not available.',
      );
    try {
      const session = await access.open(repository.endpoint);
      try {
        if (!session.removeVmArchiveDirectory)
          throw new Error('Empty VM archive directory removal is not supported by this repository');
        await session.removeVmArchiveDirectory(key);
      } finally {
        session.close();
      }
    } catch (error) {
      log.warn(
        { err: error, repositoryId, deletionId: id },
        'Cannot remove the VM archive directory',
      );
      throw new ApiError(
        409,
        'vm_deletion_repository_directory',
        'The repository directory could not be removed.',
      );
    }
  }
  await pool.execute(
    'UPDATE vm_deletion_reservations SET repository_dirs_cleaned_at = UTC_TIMESTAMP(3) WHERE id = ?',
    [id],
  );
}
