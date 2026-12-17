import { randomUUID } from 'node:crypto';
import type { BrowserSoftwareKind, SaveBrowserSoftwareRecord } from '@emucat/contracts';
import type { FastifyBaseLogger } from 'fastify';
import type { Pool, RowDataPacket } from 'mysql2/promise';
import { withTransaction } from '../../db/pool.js';
import { storedDetectionDiagnostic } from './detection.js';
import { ApiError } from '../../errors.js';
import { validGeometry } from './assets.js';
import { imageMetadata, markSeen } from './catalog.js';
import {
  SoftwareFilesystem,
  sameSoftwareFingerprint,
  softwareFsCode,
  softwarePathPart,
} from './filesystem.js';
import { decodeFingerprint, insertLocation, locationById, locationByPath } from './locations.js';
import {
  advanceSet,
  compactSet,
  conflict,
  ensureAsset,
  getRecord,
  insertRecord,
  mapWriteError,
  notFound,
  requireRevision,
} from './store.js';

export function mapFilesystemError(error: unknown): never {
  const code = softwareFsCode(error);
  if (code === 'EEXIST')
    throw conflict('software_path_exists', 'A repository entry already uses this path');
  if (code === 'ENOTEMPTY')
    throw conflict('software_directory_not_empty', 'The directory contains other files or folders');
  if (code === 'invalid_path')
    throw new ApiError(
      422,
      'software_path_invalid',
      'The name is not a valid repository path component',
    );
  if (code === 'unstable_file' || code === 'unsafe_file' || code === 'unsafe_directory')
    throw conflict(
      'software_media_changed',
      'The repository entry changed; scan the library and retry',
    );
  if (
    code &&
    ['ENOENT', 'EPERM', 'EACCES', 'ENOTDIR', 'EIO', 'EROFS', 'EXDEV', 'invalid_marker'].includes(
      code,
    )
  )
    throw new ApiError(
      503,
      'software_storage_unavailable',
      'The repository is unavailable or does not support this operation',
    );
  return mapWriteError(error);
}

export async function saveFilesystemRecord(
  pool: Pool,
  fs: SoftwareFilesystem,
  input: SaveBrowserSoftwareRecord,
  log: FastifyBaseLogger,
) {
  let undo: (() => Promise<unknown>) | undefined;
  let committing = false;
  try {
    return await withTransaction(pool, async (db) => {
      const { id, kind, name, metadata, parentId } = input;
      if (!id) {
        const parent = parentId && (await locationById(db, parentId));
        if (parentId && !parent) throw notFound();
        const relative = [parent && parent.relativePath, softwarePathPart(name)]
          .filter(Boolean)
          .join('/');
        const newId = randomUUID();
        await insertRecord(db, { id: newId, kind, parentId, name, status: 'published', metadata });
        await insertLocation(db, newId, relative);
        return getRecord(db, kind, newId);
      }
      const current = await getRecord(db, kind, id, true);
      requireRevision(current.revision, input.revision);
      if (parentId !== current.parentId)
        throw conflict(
          'software_parent_locked',
          'Move this content using the filesystem and scan the library',
        );
      const location = await locationById(db, id);
      if (!location) throw notFound();
      const oldPath = location.relativePath;
      const oldName = oldPath.split('/').at(-1)!;
      const newName =
        input.kind !== 'image' && name === current.name
          ? oldName
          : softwarePathPart(input.kind === 'image' ? input.metadata.originalFilename : name);
      if (input.kind === 'image' && current.kind === 'image') {
        if (
          input.metadata.format !== current.metadata.format ||
          input.metadata.mediaKind !== current.metadata.mediaKind
        )
          throw conflict(
            'software_format_locked',
            'Format and media kind are detected from the file',
          );
        if (JSON.stringify(input.metadata.geometry) !== JSON.stringify(current.metadata.geometry)) {
          if (
            location.availability !== 'available' ||
            input.metadata.format !== 'raw' ||
            input.metadata.mediaKind !== 'floppy' ||
            !validGeometry(input.metadata.geometry, current.asset.size)
          )
            throw new ApiError(
              422,
              'invalid_geometry',
              'Override requires an available RAW floppy and exact-size geometry',
            );
          await fs.readMountable(oldPath, current.asset.size, current.asset.sha256);
          await db.execute(
            "UPDATE browser_software_locations SET diagnostic = 'override' WHERE record_id = ?",
            [id],
          );
        }
      }
      if (oldName !== newName) {
        if (location.availability === 'orphaned' || location.availability === 'modified')
          throw conflict(
            'software_media_unavailable',
            'Reconcile this image before renaming the file',
          );
        const newPath = [...oldPath.split('/').slice(0, -1), newName].join('/');
        if ((await locationByPath(db, newPath)) || (await fs.pathPresent(newPath)))
          throw conflict('software_path_exists', 'A repository entry already uses this path');
        const before = kind === 'image' ? await fs.fileFingerprint(oldPath) : null;
        const verified = decodeFingerprint(location.fingerprint);
        if (before && (!verified || !sameSoftwareFingerprint(before, verified)))
          throw conflict('software_media_changed', 'The media changed; scan before renaming');
        if (await fs.renameWithinParent(oldPath, newName))
          undo = () => fs.renameWithinParent(newPath, oldName);
        else if (kind === 'image')
          throw conflict('software_media_unavailable', 'The media file is no longer present');
        await db.execute(
          `UPDATE browser_software_locations
           SET relative_path = CONCAT(?, SUBSTRING(relative_path, CHAR_LENGTH(?) + 1))
           WHERE BINARY relative_path = BINARY ?
             OR BINARY LEFT(relative_path, CHAR_LENGTH(?) + 1) = BINARY CONCAT(?, '/')`,
          [newPath, oldPath, oldPath, oldPath, oldPath],
        );
        if (before) {
          const after = await fs.fileFingerprint(newPath);
          if (!sameSoftwareFingerprint({ ...before, changedMs: after.changedMs }, after))
            throw conflict('software_media_changed', 'The media changed while it was renamed');
          await markSeen(db, id, after, 'available');
        }
      }
      await db.execute(
        'UPDATE browser_software_records SET name = ?, status = ?, metadata = ?, revision = revision + 1 WHERE id = ?',
        [name, input.status === 'retired' ? 'retired' : 'published', JSON.stringify(metadata), id],
      );
      const result = await getRecord(db, kind, id);
      committing = true;
      return result;
    });
  } catch (error) {
    if (undo) {
      if (committing)
        log.error(
          { code: softwareFsCode(error), id: input.id },
          'Software rename commit uncertain; scan to reconcile',
        );
      else
        await undo().catch((rollback: unknown) => {
          log.error(
            { code: softwareFsCode(rollback), id: input.id },
            'Software rename rollback failed; scan to reconcile',
          );
        });
    }
    return mapFilesystemError(error);
  }
}

export async function deleteFilesystemRecord(
  pool: Pool,
  fs: SoftwareFilesystem,
  kind: BrowserSoftwareKind,
  id: string,
  revision: number,
  physical: boolean,
  log: FastifyBaseLogger,
): Promise<void> {
  let quarantine: Awaited<ReturnType<SoftwareFilesystem['quarantine']>> | undefined;
  let committing = false;
  try {
    await withTransaction(pool, async (db) => {
      const current = await getRecord(db, kind, id, true);
      requireRevision(current.revision, revision);
      const location = await locationById(db, id);
      if (!location) throw notFound();
      if (kind === 'image') {
        if (location.availability === 'orphaned') {
          if (await fs.pathPresent(location.relativePath))
            throw conflict(
              'software_media_present',
              'The file is present again; scan before removing the entry',
            );
        } else {
          if (!physical || location.availability !== 'available' || current.kind !== 'image')
            throw conflict(
              'software_physical_confirmation',
              'Confirm physical deletion of the available file',
            );
          const fingerprint = await fs.fileFingerprint(location.relativePath);
          const verified = await fs.inspect(
            { relative: location.relativePath, fingerprint },
            Number.POSITIVE_INFINITY,
          );
          if (verified.sha256 !== current.asset.sha256)
            throw conflict('software_media_changed', 'The file changed; scan before deleting');
          quarantine = await fs.quarantine(location.relativePath, fingerprint);
        }
        await db.execute('DELETE FROM browser_software_set_items WHERE image_id = ?', [id]);
        if (location.setId) await compactSet(db, location.setId);
      } else {
        const [[child]] = await db.execute<RowDataPacket[]>(
          `SELECT id FROM browser_software_records WHERE parent_id = ?
           UNION ALL SELECT id FROM browser_software_set_items WHERE set_id = ? LIMIT 1`,
          [id, id],
        );
        if (child)
          throw conflict(
            'software_in_use',
            'Remove dependent catalog entries before deleting this directory',
          );
        await fs.removeEmptyDirectory(location.relativePath);
      }
      await db.execute('DELETE FROM browser_software_records WHERE id = ?', [id]);
      if (location.sha256)
        await db.execute(
          'DELETE FROM browser_software_assets WHERE sha256 = ? AND NOT EXISTS (SELECT 1 FROM browser_software_records WHERE asset_sha256 = ?)',
          [location.sha256, location.sha256],
        );
      committing = true;
    });
  } catch (error) {
    if (quarantine && !committing)
      await quarantine(true).catch((rollback: unknown) => {
        log.error(
          { code: softwareFsCode(rollback), id },
          'Software deletion rollback failed; file retained in quarantine',
        );
      });
    if (quarantine && committing)
      log.error(
        { code: softwareFsCode(error), id },
        'Software deletion commit uncertain; file retained in quarantine',
      );
    return mapFilesystemError(error);
  }
  if (quarantine)
    await quarantine(false).catch((error: unknown) => {
      log.error(
        { code: softwareFsCode(error), id },
        'Software deletion committed but quarantine cleanup failed',
      );
      throw new ApiError(
        503,
        'software_delete_cleanup',
        'The catalog entry was removed, but the quarantined file could not be deleted',
      );
    });
}

export async function reconcileMedia(
  pool: Pool,
  fs: SoftwareFilesystem,
  id: string,
  revision: number,
  replacementId?: string,
) {
  return withTransaction(pool, async (db) => {
    const current = await getRecord(db, 'image', id, true);
    if (current.kind !== 'image') throw notFound();
    requireRevision(current.revision, revision);
    const location = await locationById(db, id);
    if (!location) throw notFound();
    if (replacementId) {
      const replacement = await locationById(db, replacementId);
      if (
        location.availability !== 'orphaned' ||
        !replacement ||
        replacement.availability !== 'available' ||
        location.sha256 !== replacement.sha256 ||
        !replacement.setId ||
        !location.setId ||
        (await fs.pathPresent(location.relativePath))
      )
        throw conflict(
          'software_relocation_invalid',
          'Choose an available file with the verified identity of the orphan',
        );
      const fingerprint = await fs.fileFingerprint(replacement.relativePath);
      const verified = await fs.inspect({ relative: replacement.relativePath, fingerprint });
      if (verified.sha256 !== current.asset.sha256)
        throw conflict('software_media_changed', 'The replacement file has a different identity');
      const [[oldItem]] = await db.execute<RowDataPacket[]>(
        'SELECT id, label FROM browser_software_set_items WHERE image_id = ?',
        [id],
      );
      const [[newItem]] = await db.execute<RowDataPacket[]>(
        'SELECT ordinal FROM browser_software_set_items WHERE image_id = ?',
        [replacementId],
      );
      if (!oldItem || !newItem)
        throw conflict('software_catalog_inconsistent', 'A media item has no set');
      await db.execute('DELETE FROM browser_software_set_items WHERE image_id = ?', [
        replacementId,
      ]);
      if (location.setId !== replacement.setId) {
        await db.execute(
          'UPDATE browser_software_set_items SET set_id = ?, ordinal = ? WHERE id = ?',
          [replacement.setId, newItem.ordinal, oldItem.id],
        );
        await advanceSet(db, replacement.setId);
      }
      await compactSet(db, location.setId);
      await db.execute('DELETE FROM browser_software_records WHERE id = ?', [replacementId]);
      await db.execute(
        'UPDATE browser_software_locations SET relative_path = ? WHERE record_id = ?',
        [replacement.relativePath, id],
      );
      await db.execute(
        "UPDATE browser_software_records SET metadata = JSON_SET(metadata, '$.originalFilename', ?), revision = revision + 1 WHERE id = ?",
        [replacement.relativePath.split('/').at(-1)!, id],
      );
      await markSeen(db, id, fingerprint, 'available');
      return getRecord(db, 'image', id);
    }
    if (location.availability !== 'modified')
      throw conflict('software_not_modified', 'The media is not awaiting content review');
    const fingerprint = await fs.fileFingerprint(location.relativePath);
    const observed = decodeFingerprint(location.fingerprint);
    if (!observed || !sameSoftwareFingerprint(observed, fingerprint))
      throw conflict(
        'software_media_changed',
        'The modified file changed again; scan before accepting it',
      );
    const { sha256, detection } = await fs.inspect({
      relative: location.relativePath,
      fingerprint,
    });
    const metadata = {
      ...current.metadata,
      ...imageMetadata(current.metadata.originalFilename, detection),
    };
    await ensureAsset(db, sha256, fingerprint.size);
    await db.execute(
      'UPDATE browser_software_records SET asset_sha256 = ?, metadata = ?, revision = revision + 1 WHERE id = ?',
      [sha256, JSON.stringify(metadata), id],
    );
    await db.execute('UPDATE browser_software_locations SET diagnostic = ? WHERE record_id = ?', [
      storedDetectionDiagnostic(detection.diagnostic),
      id,
    ]);
    await markSeen(db, id, fingerprint, 'available');
    return getRecord(db, 'image', id);
  }).catch(mapFilesystemError);
}
