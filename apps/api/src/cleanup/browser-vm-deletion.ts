import { randomUUID } from 'node:crypto';
import type { BrowserVmIdentity } from '@emucat/contracts';
import type { Pool, PoolConnection, RowDataPacket } from 'mysql2/promise';
import { persistentFileDigest } from '../browser-workbench/persistent-media-file.js';
import { withTransaction } from '../db/pool.js';
import { ApiError } from '../errors.js';
import { constants } from 'node:fs';
import { lstat, open, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';

interface BrowserVmRow extends RowDataPacket {
  storage_id: string;
  namespace_id: string;
  vm_name: string;
}

interface BrowserDisk extends RowDataPacket {
  owner_id: string;
  file_id: string;
  sha256: string;
  byte_length: number;
}

interface CleanupTask extends RowDataPacket {
  owner_id: string;
  storage_id: string;
  namespace_id: string;
  disk_file_id: string | null;
  disk_sha256: string | null;
  disk_size_bytes: number | null;
  disk_removed_at: Date | null;
  vm_name: string;
  state: string;
  server_media_cleaned_at: Date | null;
}

const notFound = () => new ApiError(404, 'vm_not_found', 'Virtual machine not found');

async function lockBrowserVm(db: PoolConnection, vmName: string, owner: string) {
  const [rows] = await db.execute<BrowserVmRow[]>(
    `SELECT b.storage_id, v.vm_name, ns.id AS namespace_id FROM virtual_machines v
     JOIN browser_vms b USING (emulator_type, vm_name, execution_model)
     CROSS JOIN browser_storage_namespace ns
     WHERE ns.singleton = 1 AND v.emulator_type = 'pcjs' AND v.vm_name = ? AND b.owner_user_id = ? FOR UPDATE`,
    [vmName, owner],
  );
  return rows[0];
}

export async function assertBrowserVmQuiet(db: PoolConnection, storageId: string): Promise<void> {
  const [activity] = await db.execute<RowDataPacket[]>(
    `SELECT 1 FROM browser_generated_workbench_leases
     WHERE vm_id = ? AND expires_at > UTC_TIMESTAMP(3) LIMIT 1 FOR UPDATE`,
    [storageId],
  );
  const [writes] = await db.execute<RowDataPacket[]>(
    `SELECT 1 FROM browser_generated_disk_writes
     WHERE vm_id = ? AND expires_at > UTC_TIMESTAMP(3) LIMIT 1 FOR UPDATE`,
    [storageId],
  );
  if (activity.length || writes.length) {
    throw new ApiError(
      409,
      'browser_vm_busy',
      'Close the Workbench and finish server disk writes before deleting this VM.',
    );
  }
}

async function readDisks(db: PoolConnection, storageId: string): Promise<BrowserDisk[]> {
  const [rows] = await db.execute<BrowserDisk[]>(
    `SELECT owner_id, file_id, sha256, byte_length FROM browser_server_media
     WHERE vm_id = ? AND media_id = ? AND kind = 'hard-disk' LIMIT 2 FOR UPDATE`,
    [storageId, storageId],
  );
  return rows;
}

export async function reserveBrowserVmDeletion(
  pool: Pool,
  vm: BrowserVmIdentity,
  requestId: string,
  owner: string,
  mediaRoot: string | undefined,
): Promise<string> {
  return withTransaction(pool, async (db) => {
    const row = await lockBrowserVm(db, vm.vmName, owner);
    const [repeated] = await db.execute<RowDataPacket[]>(
      `SELECT d.id, t.owner_id FROM vm_deletion_reservations d
       JOIN browser_vm_deletion_tasks t ON t.reservation_id = d.id
       WHERE d.emulator_type = 'pcjs' AND d.vm_name = ? AND d.request_id = ? FOR UPDATE`,
      [vm.vmName, requestId],
    );
    if (repeated[0]) {
      if (repeated[0].owner_id !== owner) throw notFound();
      return z.uuid().parse(repeated[0].id);
    }
    if (!row) throw notFound();
    const [fences] = await db.execute<RowDataPacket[]>(
      `SELECT 1 FROM vm_deletion_reservations WHERE emulator_type = 'pcjs' AND vm_name = ?
        AND name_fenced = 1 FOR UPDATE`,
      [vm.vmName],
    );
    if (fences.length)
      throw new ApiError(409, 'vm_deleting', 'This VM name is reserved by another deletion.');
    await assertBrowserVmQuiet(db, row.storage_id);
    const disks = await readDisks(db, row.storage_id);
    const disk = disks[0];
    if (disks.length > 1 || (disk && disk.owner_id !== owner)) {
      throw new ApiError(
        409,
        'vm_deletion_media_identity',
        'The server disk identity is inconsistent.',
      );
    }
    if (disk && !mediaRoot) {
      throw new ApiError(
        503,
        'vm_deletion_storage_unavailable',
        'Browser server disk storage is not configured.',
      );
    }
    const id = randomUUID();
    await db.execute(
      `INSERT INTO vm_deletion_reservations (id, request_id, emulator_type, vm_name, requested_by_user_id, manifest, state)
       VALUES (?, ?, 'pcjs', ?, ?, ?, 'deleting')`,
      [
        id,
        requestId,
        row.vm_name,
        owner,
        JSON.stringify({ storageId: row.storage_id, disk: disk ?? null }),
      ],
    );
    await db.execute(
      `INSERT INTO browser_vm_deletion_tasks
       (reservation_id, storage_id, namespace_id, owner_id, disk_file_id, disk_sha256, disk_size_bytes)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        row.storage_id,
        row.namespace_id,
        owner,
        disk?.file_id ?? null,
        disk?.sha256 ?? null,
        disk?.byte_length ?? null,
      ],
    );
    return id;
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

const missingFile = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';

async function removeCommittedDisk(root: string, fileId: string, size: number, digest: string) {
  const persistent = join(root, 'persistent');
  const committed = join(persistent, 'committed');
  // ENOENT at the committed root does not prove that the configured disk mount is available.
  for (const directory of [root, persistent, committed]) {
    if (!(await lstat(directory)).isDirectory()) {
      throw new ApiError(
        409,
        'vm_deletion_media_identity',
        'The server disk store is not a real directory.',
      );
    }
  }
  const path = join(committed, `${z.uuid().parse(fileId)}.raw`);
  const metadata = await lstat(path).catch((error: unknown) => {
    if (missingFile(error)) return null;
    throw error;
  });
  if (!metadata) return;
  if (!metadata.isFile() || metadata.isSymbolicLink()) {
    throw new ApiError(
      409,
      'vm_deletion_media_identity',
      'The server disk path is not a regular file.',
    );
  }
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    if ((await persistentFileDigest(file, size)) !== digest) {
      throw new ApiError(
        409,
        'vm_deletion_media_integrity',
        'The server disk did not match its recorded digest.',
      );
    }
  } finally {
    await file.close();
  }
  await unlink(path);
}

export async function purgeBrowserVmDeletion(
  pool: Pool,
  id: string,
  mediaRoot?: string,
): Promise<void> {
  await withTransaction(pool, async (db) => {
    const [identities] = await db.execute<
      (RowDataPacket & { vm_name: string; owner_id: string })[]
    >(
      `SELECT d.vm_name, t.owner_id FROM browser_vm_deletion_tasks t
       JOIN vm_deletion_reservations d ON d.id = t.reservation_id WHERE t.reservation_id = ?`,
      [id],
    );
    const identity = identities[0];
    if (!identity) throw notFound();
    const row = await lockBrowserVm(db, identity.vm_name, identity.owner_id);
    const [tasks] = await db.execute<CleanupTask[]>(
      `SELECT t.*, d.vm_name, d.state, d.server_media_cleaned_at
       FROM browser_vm_deletion_tasks t JOIN vm_deletion_reservations d ON d.id = t.reservation_id
       WHERE t.reservation_id = ? FOR UPDATE`,
      [id],
    );
    const task = tasks[0];
    if (task?.state === 'completed_unconfirmed') return;
    if (task?.state !== 'deleting' || !task.server_media_cleaned_at)
      throw new ApiError(
        409,
        'vm_deletion_cleanup_pending',
        'Server Gallery cleanup is not confirmed.',
      );
    if (row?.storage_id !== task.storage_id || row.namespace_id !== task.namespace_id) {
      throw new ApiError(
        409,
        'vm_deletion_media_identity',
        'The Browser storage identity changed.',
      );
    }
    await assertBrowserVmQuiet(db, row.storage_id);
    const disks = await readDisks(db, row.storage_id);
    const disk = disks[0];
    if (
      disks.length > 1 ||
      (disk?.owner_id && disk.owner_id !== task.owner_id) ||
      (disk?.file_id ?? null) !== task.disk_file_id ||
      (disk?.sha256 ?? null) !== task.disk_sha256 ||
      (disk?.byte_length ?? null) !== task.disk_size_bytes
    ) {
      throw new ApiError(409, 'vm_deletion_media_identity', 'The recorded server disk changed.');
    }
    if (disk) {
      if (!mediaRoot)
        throw new ApiError(
          503,
          'vm_deletion_storage_unavailable',
          'Browser disk storage is not configured.',
        );
      await removeCommittedDisk(mediaRoot, disk.file_id, disk.byte_length, disk.sha256);
    }
    const scoped = [
      'vm_media_suppressions',
      'vm_tags',
      'browser_reference_bindings',
      'browser_vm_hardware',
    ];
    for (const table of scoped) {
      await db.execute(`DELETE FROM ${table} WHERE emulator_type = 'pcjs' AND vm_name = ?`, [
        row.vm_name,
      ]);
    }
    await db.execute('DELETE FROM browser_vms WHERE storage_id = ?', [task.storage_id]);
    await db.execute("DELETE FROM virtual_machines WHERE emulator_type = 'pcjs' AND vm_name = ?", [
      row.vm_name,
    ]);
    await db.execute(
      'UPDATE browser_vm_deletion_tasks SET disk_removed_at = UTC_TIMESTAMP(3) WHERE reservation_id = ?',
      [id],
    );
    await db.execute(
      `UPDATE vm_deletion_reservations SET state = 'completed_unconfirmed', completed_at = UTC_TIMESTAMP(3)
       WHERE id = ?`,
      [id],
    );
  });
}
