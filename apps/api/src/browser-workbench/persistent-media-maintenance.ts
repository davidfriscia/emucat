import { constants } from 'node:fs';
import { lstat, open, opendir, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { persistentRevisionSchema } from '@emucat/contracts';
import type { Pool, RowDataPacket } from 'mysql2/promise';
import { z } from 'zod';
import { persistentFileDigest } from './persistent-media-file.js';

const uuid = z.uuid();
const pageSize = 100;

export async function* verifyPersistentMedia(pool: Pool, mediaRoot: string) {
  const committed = join(mediaRoot, 'persistent', 'committed');
  let after: string | undefined;
  for (;;) {
    const [rows] = await pool.execute<
      (RowDataPacket & {
        id: string;
        revision: string;
        metadata: unknown;
        sha256: string;
        size: number;
      })[]
    >(
      `SELECT file_id AS id, revision, metadata, sha256, byte_length AS size
       FROM browser_server_media WHERE file_id IS NOT NULL ${after ? 'AND file_id > ?' : ''}
       ORDER BY file_id LIMIT ${pageSize}`,
      after ? [after] : [],
    );
    for (const row of rows) {
      after = uuid.parse(row.id);
      const { size, sha256, revision, media } = persistentRevisionSchema.parse({
        size: row.size,
        sha256: row.sha256,
        revision: row.revision,
        format: 'raw',
        media: typeof row.metadata === 'string' ? JSON.parse(row.metadata) : row.metadata,
      });
      if (media.chs.reduce((bytes, value) => bytes * value, 1) !== size)
        throw new Error(`Incorrect persistent media metadata: ${after}`);
      const file = await open(
        join(committed, `${after}.raw`),
        constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0),
      );
      try {
        if ((await persistentFileDigest(file, size)) !== sha256)
          throw new Error(`Incorrect persistent media digest: ${after}`);
      } finally {
        await file.close();
      }
      yield { path: `persistent/committed/${after}.raw`, revision, sha256, size };
    }
    if (rows.length < pageSize) return;
  }
}

/** Call only while all API writers/readers are stopped and the deployment lock is held. */
export async function collectPersistentMedia(pool: Pool, mediaRoot: string) {
  const verification = verifyPersistentMedia(pool, mediaRoot);
  while (!(await verification.next()).done) {
    // Verify the complete reachable set before removing anything.
  }
  let reclaimed = 0;
  for (const kind of ['staging', 'committed']) {
    const path = join(mediaRoot, 'persistent', kind);
    const stat = await lstat(path).catch((error: unknown) => {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return null;
      throw error;
    });
    if (!stat) continue;
    if (!stat.isDirectory()) throw new Error(`Invalid persistent media directory: ${path}`);
    for await (const entry of await opendir(path)) {
      const id = /^([0-9a-f-]{36})\.raw$/.exec(entry.name)?.[1];
      if (!entry.isFile() || !id || !uuid.safeParse(id).success) continue;
      if (kind === 'committed') {
        const [rows] = await pool.execute<RowDataPacket[]>(
          'SELECT file_id FROM browser_server_media WHERE file_id = ?',
          [id],
        );
        if (rows.length) continue;
      }
      await unlink(join(path, entry.name));
      reclaimed++;
    }
  }
  await pool.execute(
    'DELETE FROM browser_server_media_receipts WHERE expires_at <= UTC_TIMESTAMP(3)',
  );
  return reclaimed;
}
