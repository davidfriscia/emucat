import { catalogVmIdentitySchema } from '@emucat/contracts';
import type { Pool, RowDataPacket } from 'mysql2/promise';
import { removeUnreferencedMediaFiles } from '../catalog/repository.js';
import { withTransaction } from '../db/pool.js';
import { ApiError } from '../errors.js';
import type { NotesStorage } from '../notes/storage.js';
import type { MediaStorage } from '../storage/media-storage.js';

interface MediaRow extends RowDataPacket {
  id: string;
  original_key: string | null;
  jpeg_key: string;
  thumbnail_key: string;
}

/** Remove a bounded Gallery batch; the VM stays hidden even if a filesystem operation fails. */
export async function cleanVmServerMedia(
  pool: Pool,
  id: string,
  storage: Pick<MediaStorage, 'remove'>,
  notes?: Pick<NotesStorage, 'deleteForVm'>,
): Promise<'more' | 'finished'> {
  return withTransaction(pool, async (db) => {
    const [reservations] = await db.execute<RowDataPacket[]>(
      `SELECT emulator_type, vm_name, server_media_cleaned_at FROM vm_deletion_reservations
       WHERE id = ? AND state = 'deleting' FOR UPDATE`,
      [id],
    );
    const reservation = reservations[0];
    if (!reservation)
      throw new ApiError(409, 'vm_deletion_state_changed', 'VM deletion is not in server cleanup');
    if (reservation.server_media_cleaned_at) return 'finished';
    const vm = catalogVmIdentitySchema.parse({
      emulatorType: reservation.emulator_type,
      vmName: reservation.vm_name,
    });
    const keys = [vm.emulatorType, vm.vmName];
    const [archives] = await db.execute<RowDataPacket[]>(
      "SELECT 1 FROM vm_version_deletions WHERE vm_deletion_id = ? AND state <> 'deleted' LIMIT 1 LOCK IN SHARE MODE",
      [id],
    );
    if (archives.length)
      throw new ApiError(
        409,
        'vm_deletion_cleanup_pending',
        'Archive cleanup is not yet confirmed.',
      );
    const [rows] = await db.execute<MediaRow[]>(
      `SELECT id, original_key, jpeg_key, thumbnail_key FROM vm_media
       WHERE emulator_type = ? AND vm_name = ? ORDER BY id LIMIT 25 FOR UPDATE`,
      keys,
    );
    if (rows.length) {
      const mediaKeys = rows.flatMap((row) => [row.original_key, row.jpeg_key, row.thumbnail_key]);
      if (
        mediaKeys.some(
          (key) => key !== null && (!key.startsWith('media/') || key.startsWith('media/staging/')),
        )
      ) {
        throw new ApiError(
          409,
          'vm_deletion_media_identity',
          'A Gallery key is outside managed media storage.',
        );
      }
      await db.execute(
        `DELETE FROM vm_media WHERE id IN (${rows.map(() => '?').join(', ')})`,
        rows.map((row) => row.id),
      );
      await removeUnreferencedMediaFiles(db, mediaKeys, (key) => storage.remove(key));
      return 'more';
    }
    if (vm.emulatorType !== 'pcjs') {
      if (!notes)
        throw new ApiError(
          503,
          'vm_deletion_storage_unavailable',
          'VM notes storage is not configured.',
        );
      await notes.deleteForVm({ emulatorType: vm.emulatorType, vmName: vm.vmName });
      await db.execute('DELETE FROM public_vm_notes WHERE emulator_type = ? AND vm_name = ?', keys);
    }
    await db.execute(
      'UPDATE vm_deletion_reservations SET server_media_cleaned_at = UTC_TIMESTAMP(3) WHERE id = ?',
      [id],
    );
    return 'finished';
  });
}
