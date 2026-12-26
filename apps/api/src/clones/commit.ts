import type { PoolConnection, RowDataPacket } from 'mysql2/promise';

/**
 * A clone's commit (decision 0052), inside the registration commit transaction: the new VM, its one master, and its
 * provenance and independent Gallery entries. No agent or VirtualBox machine is linked; VM tags, notes, sessions,
 * operation history and publication are not inherited. Only an explicit cross-package clone copies VM metadata.
 *
 * The provenance is copied as values. The source version's row is read here only to label it, and an absent source
 * does not stop the commit: the archive was verified against the values recorded when the clone was created.
 */
export async function commitCloneIn(connection: PoolConnection, row: RowDataPacket): Promise<void> {
  const [sources] = await connection.execute<RowDataPacket[]>(
    `SELECT version.kind, version.snapshot_name, version.title, vm.display_name, vm.description
     FROM vm_versions AS version
     LEFT JOIN virtual_machines AS vm
       ON vm.execution_model = 'native'
       AND vm.emulator_type = version.emulator_type AND vm.vm_name = version.vm_name
     WHERE version.id = ?`,
    [row.clone_source_version_id],
  );
  const source = sources[0];
  await connection.execute(
    `INSERT INTO virtual_machines
       (emulator_type, vm_name, registered_by_user_id, discovered_by_agent_id, emulator_package_id,
        display_name, description)
     VALUES (?, ?, ?, NULL, ?, ?, ?)`,
    [
      row.emulator_type,
      row.vm_name,
      row.requested_by_user_id,
      row.emulator_package_id,
      row.clone_to_emulator_version ? (source?.display_name ?? null) : null,
      row.clone_to_emulator_version ? (source?.description ?? null) : null,
    ],
  );
  await connection.execute(
    `INSERT INTO vm_versions
       (id, emulator_type, vm_name, kind, repository_id, archive_key, archive_sha256,
        archive_size_bytes, created_by_agent_id, created_by_user_id)
     VALUES (?, ?, ?, 'master', ?, ?, ?, ?, ?, ?)`,
    [
      row.version_id,
      row.emulator_type,
      row.vm_name,
      row.repository_id,
      row.archive_key,
      row.archive_sha256,
      row.archive_size_bytes,
      row.agent_id,
      row.requested_by_user_id,
    ],
  );

  await connection.execute(
    `INSERT INTO vm_clone_provenance
       (emulator_type, vm_name, source_vm_name, source_display_name, source_version_id,
        source_version_kind, source_snapshot_name, source_version_title, operation_id,
        cloned_by_user_id, cloned_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(3))`,
    [
      row.emulator_type,
      row.vm_name,
      row.clone_source_vm_name,
      (source?.display_name as string | null | undefined) ?? null,
      row.clone_source_version_id,
      (source?.kind as string | undefined) ?? 'master',
      (source?.snapshot_name as string | null | undefined) ?? null,
      (source?.title as string | null | undefined) ?? null,
      row.id,
      row.requested_by_user_id,
    ],
  );

  if (source && row.clone_source_vm_name) {
    // Serialize with source Gallery edits and deletion before reading its media rows.
    await connection.execute(
      `SELECT vm_name FROM virtual_machines
       WHERE emulator_type = ? AND vm_name = ? AND execution_model = 'native' FOR UPDATE`,
      [row.emulator_type, row.clone_source_vm_name],
    );
    await connection.execute(
      `INSERT INTO vm_media
         (id, emulator_type, vm_name, visibility, is_main, sort_order, original_filename,
          original_sha256, original_size_bytes, original_key, original_mime, jpeg_key,
          thumbnail_key, width_px, height_px, captured_at, uploaded_by_agent_id, created_at)
       SELECT UUID(), ?, ?, 'private', gallery.main_order = 1, gallery.sort_order,
              gallery.original_filename, gallery.original_sha256, gallery.original_size_bytes,
              gallery.original_key, gallery.original_mime, gallery.jpeg_key, gallery.thumbnail_key,
              gallery.width_px, gallery.height_px, gallery.captured_at, gallery.uploaded_by_agent_id,
              gallery.created_at
       FROM (
         SELECT media.*,
                ROW_NUMBER() OVER (ORDER BY media.is_main DESC,
                  COALESCE(media.captured_at, media.created_at) DESC, media.created_at DESC, media.id) AS main_order
         FROM vm_media AS media
         JOIN vm_versions AS version ON version.id = ?
         WHERE media.emulator_type = ? AND media.vm_name = ?
           AND (version.kind = 'master' OR
                (media.created_at <= version.created_at AND
                 (media.captured_at IS NULL OR media.captured_at <= version.created_at)))
       ) AS gallery`,
      [
        row.emulator_type,
        row.vm_name,
        row.clone_source_version_id,
        row.emulator_type,
        row.clone_source_vm_name,
      ],
    );
    await connection.execute(
      `INSERT INTO vm_media_tags (media_id, emulator_type, vm_name, tag_id)
       SELECT target.id, target.emulator_type, target.vm_name, tags.tag_id
       FROM vm_media AS target
       JOIN vm_media AS source
         ON source.emulator_type = target.emulator_type AND source.vm_name = ?
         AND source.original_sha256 = target.original_sha256
       JOIN vm_media_tags AS tags ON tags.media_id = source.id
       WHERE target.emulator_type = ? AND target.vm_name = ?`,
      [row.clone_source_vm_name, row.emulator_type, row.vm_name],
    );
  }

  // A clone has no local copy to clean up: the agent only ever wrote to its staging directory.
  await connection.execute(
    `UPDATE registration_operations
     SET state = 'succeeded', local_copy = 'preserved', committed_at = UTC_TIMESTAMP(3),
         finished_at = UTC_TIMESTAMP(3), progress_done_bytes = NULL, progress_total_bytes = NULL
     WHERE id = ?`,
    [row.id],
  );
}
