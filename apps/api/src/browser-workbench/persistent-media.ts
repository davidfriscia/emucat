import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { link, lstat, mkdir, open, unlink, type FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import { type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  BROWSER_PERSISTENT_IMAGE_BYTES,
  canonicalPcx86Json,
  persistentMediaSchema,
  persistentRevisionSchema,
  persistentSaveReceiptSchema,
  personalFloppyShapes,
  validatePersistentRawHeader,
  type PersistentMedia,
  type PersistentSave,
  type PersistentSaveReceipt,
} from '@emucat/contracts';
import type { FastifyBaseLogger } from 'fastify';
import type { Pool, PoolConnection, RowDataPacket } from 'mysql2/promise';
import { z } from 'zod';
import { ApiError } from '../errors.js';
import { vmNotDeleting } from '../cleanup/vm-deletion-reservations.js';
import { persistentFileDigest } from './persistent-media-file.js';

const receiptLimit = 256;
const recentReceiptLimit = 8;
export const personalPageSize = 50;
const uuid = z.uuid();
const geometryBytes = (chs: PersistentMedia['chs']) => chs.reduce((size, value) => size * value, 1);
const mediaId = (media: PersistentMedia) => (media.kind === 'hard-disk' ? media.vmId : media.id);
const fingerprint = (save: PersistentSave) =>
  createHash('sha256').update(canonicalPcx86Json(save)).digest('hex');
const unavailable = () =>
  new ApiError(503, 'persistent_media_unavailable', 'Server media storage is unavailable');
const conflict = () =>
  new ApiError(412, 'persistent_revision_conflict', 'The current server revision changed');
const notFound = () =>
  new ApiError(404, 'persistent_media_not_found', 'Server media was not found');

export interface MediaKey {
  kind: PersistentMedia['kind'];
  id: string;
}

interface Master extends RowDataPacket {
  revision: string;
  lastAttempt: string | null;
  fingerprint: string | null;
  metadata: unknown;
  fileId: string | null;
  sha256: string | null;
  size: number | null;
}

interface Recorded extends RowDataPacket {
  fingerprint: string;
  receipt: unknown;
}

const masterFields =
  'revision, last_attempt AS lastAttempt, fingerprint, metadata, file_id AS fileId, sha256, byte_length AS size';

function revision(row: Master) {
  return persistentRevisionSchema.parse({
    media: typeof row.metadata === 'string' ? JSON.parse(row.metadata) : row.metadata,
    format: 'raw',
    revision: row.revision,
    sha256: row.sha256,
    size: row.size,
  });
}

function sameMedia(a: PersistentMedia, b: PersistentMedia) {
  if (a.kind === 'hard-disk' || b.kind === 'hard-disk')
    return canonicalPcx86Json(a) === canonicalPcx86Json(b);
  return (
    a.id === b.id &&
    a.chs.every((value, index) => value === b.chs[index]) &&
    canonicalPcx86Json(a.provenance) === canonicalPcx86Json(b.provenance)
  );
}

export class PersistentMediaStore {
  readonly root: string;
  readonly published: string;
  readonly staging: string;
  private readonly users = new Map<string, number>();
  private active = 0;

  constructor(
    readonly pool: Pool,
    mediaRoot: string,
    readonly log: FastifyBaseLogger,
  ) {
    this.root = join(mediaRoot, 'persistent');
    this.published = join(this.root, 'committed');
    this.staging = join(this.root, 'staging');
  }

  async bounded<T>(owner: string, operation: () => Promise<T>): Promise<T> {
    const active = this.users.get(owner) ?? 0;
    if (active >= 2 || this.active >= 4)
      throw new ApiError(429, 'persistent_media_busy', 'Too many server media transfers');
    this.users.set(owner, active + 1);
    this.active++;
    try {
      return await operation();
    } catch (error) {
      if (error instanceof ApiError) throw error;
      this.log.error({ err: error }, 'Persistent browser media operation failed');
      if (isFsError(error, 'ENOSPC') || isFsError(error, 'EDQUOT'))
        throw new ApiError(507, 'persistent_media_no_space', 'Server media storage is full');
      throw unavailable();
    } finally {
      this.active--;
      const remaining = (this.users.get(owner) ?? 1) - 1;
      if (remaining) this.users.set(owner, remaining);
      else this.users.delete(owner);
    }
  }

  private async master(owner: string, key: MediaKey, db: Pool | PoolConnection = this.pool) {
    const [rows] = await db.execute<Master[]>(
      `SELECT ${masterFields} FROM browser_server_media
       WHERE owner_id = ? AND kind = ? AND media_id = ?`,
      [owner, key.kind, key.id],
    );
    return rows[0];
  }

  private async transaction<T>(
    owner: string,
    key: MediaKey,
    work: (connection: PoolConnection) => Promise<T>,
  ) {
    const connection = await this.pool.getConnection();
    try {
      await connection.beginTransaction();
      // Serialize metadata publication, first creation, and receipt pruning for this owner only.
      const [owners] = await connection.execute<RowDataPacket[]>(
        'SELECT id FROM users WHERE id = ? AND disabled_at IS NULL FOR UPDATE',
        [owner],
      );
      if (!owners.length) throw notFound();
      if (key.kind === 'hard-disk') {
        const [rows] = await connection.execute<RowDataPacket[]>(
          `SELECT storage_id FROM browser_vms v WHERE storage_id = ? AND owner_user_id = ?
             AND ${vmNotDeleting('v')} FOR UPDATE`,
          [key.id, owner],
        );
        if (!rows.length) throw notFound();
      }
      const result = await work(connection);
      await connection.commit();
      return result;
    } catch (error) {
      try {
        await connection.rollback();
      } catch (rollbackError) {
        this.log.error({ err: rollbackError }, 'Unconfirmed persistent media transaction');
        connection.destroy();
      }
      throw error;
    } finally {
      connection.release();
    }
  }

  private path(fileId: string) {
    return join(this.published, `${uuid.parse(fileId)}.raw`);
  }

  private async checkedFile(
    row: Master,
    expected: PersistentMedia | undefined,
    signal: AbortSignal,
  ) {
    const info = revision(row);
    if (!row.fileId || (expected && !sameMedia(info.media, expected))) throw unavailable();
    if (geometryBytes(info.media.chs) !== info.size) throw unavailable();
    const file = await open(
      this.path(row.fileId),
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0),
    );
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.size !== info.size) throw new Error('Incorrect master file size');
      signal.throwIfAborted();
      return { file, info };
    } catch (error) {
      await file.close();
      throw error;
    }
  }

  async discover(
    owner: string,
    key: MediaKey,
    expected: PersistentMedia | undefined,
    signal: AbortSignal,
  ) {
    const row = await this.master(owner, key);
    if (!row?.fileId) {
      // An inaccessible repository cannot assert absence.
      await lstat(this.root).catch((error: unknown) => {
        if (!isFsError(error, 'ENOENT')) throw error;
        return lstat(join(this.root, '..'));
      });
      return { state: 'absent' as const, revision: row?.revision ?? null };
    }
    const { file, info } = await this.checkedFile(row, expected, signal);
    try {
      if ((await persistentFileDigest(file, info.size, signal)) !== info.sha256)
        throw new Error('Persistent media digest mismatch');
    } finally {
      await file.close();
    }
    return { state: 'available' as const, value: info };
  }

  async download(
    owner: string,
    key: MediaKey,
    expected: PersistentMedia | undefined,
    selected: string,
    signal: AbortSignal,
  ) {
    const row = await this.master(owner, key);
    if (!row) throw notFound();
    if (row.revision !== selected) throw conflict();
    if (!row.fileId) throw notFound();
    return this.checkedFile(row, expected, signal);
  }

  private async prior(owner: string, save: PersistentSave, db: Pool | PoolConnection) {
    const [rows] = await db.execute<Recorded[]>(
      `SELECT fingerprint, receipt FROM browser_server_media_receipts
       WHERE owner_id = ? AND attempt = ? AND expires_at > UTC_TIMESTAMP(3)`,
      [owner, save.attempt],
    );
    const recorded = rows[0];
    if (recorded) {
      if (recorded.fingerprint !== fingerprint(save))
        throw new ApiError(409, 'persistent_attempt_reused', 'The save attempt is already in use');
      return persistentSaveReceiptSchema.parse(
        typeof recorded.receipt === 'string' ? JSON.parse(recorded.receipt) : recorded.receipt,
      );
    }
    const current = await this.master(
      owner,
      { kind: save.media.kind, id: mediaId(save.media) },
      db,
    );
    if (current?.lastAttempt !== save.attempt) return null;
    if (current.fingerprint !== fingerprint(save))
      throw new ApiError(409, 'persistent_attempt_reused', 'The save attempt is already in use');
    return { ...revision(current), attempt: save.attempt };
  }

  async receipt(owner: string, save: PersistentSave) {
    const value = await this.prior(owner, save, this.pool);
    return value ? { state: 'committed' as const, value } : { state: 'unresolved' as const };
  }

  async recentReceipts(owner: string, key: MediaKey) {
    const [rows] = await this.pool.execute<Recorded[]>(
      `SELECT fingerprint, receipt FROM browser_server_media_receipts
       WHERE owner_id = ? AND kind = ? AND media_id = ? AND expires_at > UTC_TIMESTAMP(3)
       ORDER BY expires_at DESC, attempt DESC LIMIT ${recentReceiptLimit}`,
      [owner, key.kind, key.id],
    );
    return {
      items: rows.map(({ receipt }) =>
        persistentSaveReceiptSchema.parse(
          typeof receipt === 'string' ? JSON.parse(receipt) : receipt,
        ),
      ),
    };
  }

  async save(
    owner: string,
    key: MediaKey,
    save: PersistentSave,
    body: Readable,
    length: number,
    signal: AbortSignal,
  ): Promise<PersistentSaveReceipt> {
    const { media, sha256, attempt, expected } = save;
    const size = geometryBytes(media.chs);
    if (size > BROWSER_PERSISTENT_IMAGE_BYTES || length > BROWSER_PERSISTENT_IMAGE_BYTES)
      throw new ApiError(413, 'persistent_media_too_large', 'Image exceeds the persistence limit');
    if (
      key.kind !== media.kind ||
      key.id !== mediaId(media) ||
      size !== length ||
      (media.kind === 'personal-floppy' &&
        !Object.values(personalFloppyShapes).some((geometry) =>
          geometry.every((value, index) => value === media.chs[index]),
        ))
    )
      throw new ApiError(422, 'invalid_persistent_geometry', 'Invalid media geometry or length');

    await lstat(join(this.root, '..'));
    await mkdir(this.staging, { recursive: true, mode: 0o700 });
    await mkdir(this.published, { recursive: true, mode: 0o700 });
    const fileId = randomUUID();
    const staging = join(this.staging, `${fileId}.raw`);
    const file = await open(staging, 'wx+', 0o600);
    try {
      try {
        await this.receive(file, body, save, size, signal);
      } finally {
        await file.close();
      }
      return await this.transaction(owner, key, async (db) => {
        await db.execute(
          'DELETE FROM browser_server_media_receipts WHERE owner_id = ? AND expires_at <= UTC_TIMESTAMP(3)',
          [owner],
        );
        const repeated = await this.prior(owner, save, db);
        if (repeated) return repeated;
        const row = await this.master(owner, key, db);
        if ((row?.revision ?? null) !== expected || (row && !row.fileId)) throw conflict();
        const current = row && revision(row);
        if (current && !sameMedia(current.media, media))
          throw new ApiError(422, 'invalid_persistent_geometry', 'The media identity is immutable');
        const [receipts] = await db.execute<(RowDataPacket & { count: number })[]>(
          'SELECT COUNT(*) AS count FROM browser_server_media_receipts WHERE owner_id = ?',
          [owner],
        );
        if (Number(receipts[0]?.count) >= receiptLimit)
          throw new ApiError(429, 'persistent_receipt_limit', 'Server save rate limit reached');
        signal.throwIfAborted();
        await link(staging, this.path(fileId));
        await syncDirectory(this.published);
        await syncDirectory(this.root);
        await syncDirectory(join(this.root, '..'));
        signal.throwIfAborted();
        const value: PersistentSaveReceipt = {
          media: current?.media ?? media,
          revision: randomUUID(),
          attempt,
          sha256,
          size,
          format: 'raw',
        };
        const metadata = JSON.stringify(value.media);
        const proof = fingerprint(save);
        // On an uncertain COMMIT the candidate must survive. Only offline reconciliation reclaims it.
        if (row) {
          await db.execute(
            `UPDATE browser_server_media SET revision = ?, last_attempt = ?, metadata = ?, fingerprint = ?,
               file_id = ?, sha256 = ?, byte_length = ?
             WHERE owner_id = ? AND kind = ? AND media_id = ?`,
            [
              value.revision,
              attempt,
              metadata,
              proof,
              fileId,
              sha256,
              size,
              owner,
              key.kind,
              key.id,
            ],
          );
        } else {
          await db.execute(
            `INSERT INTO browser_server_media
               (owner_id, kind, media_id, vm_id, revision, last_attempt, metadata, fingerprint, file_id, sha256, byte_length)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              owner,
              key.kind,
              key.id,
              key.kind === 'hard-disk' ? key.id : null,
              value.revision,
              attempt,
              metadata,
              proof,
              fileId,
              sha256,
              size,
            ],
          );
        }
        await db.execute(
          `INSERT INTO browser_server_media_receipts
             (owner_id, kind, media_id, attempt, fingerprint, receipt, expires_at)
           VALUES (?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(3) + INTERVAL 1 DAY)`,
          [owner, key.kind, key.id, attempt, proof, JSON.stringify(value)],
        );
        return value;
      });
    } finally {
      await unlink(staging).catch((error: unknown) =>
        this.log.warn({ err: error }, 'Persistent media staging requires offline cleanup'),
      );
    }
  }

  private async receive(
    file: FileHandle,
    body: Readable,
    save: PersistentSave,
    size: number,
    signal: AbortSignal,
  ) {
    let length = 0;
    const boot = Buffer.alloc(512);
    await pipeline(
      body,
      async function (source) {
        for await (const chunk of source) {
          if (!Buffer.isBuffer(chunk)) throw new Error('Expected a byte stream');
          if (length + chunk.length > size)
            throw new ApiError(413, 'persistent_media_too_large', 'Image exceeds declared length');
          if (length < boot.length) chunk.copy(boot, length, 0, boot.length - length);
          length += chunk.length;
          let offset = 0;
          while (offset < chunk.length) {
            const { bytesWritten } = await file.write(chunk, offset, chunk.length - offset);
            if (!bytesWritten) throw new Error('Persistent media write made no progress');
            offset += bytesWritten;
          }
        }
      },
      { signal },
    );
    if (length !== size)
      throw new ApiError(422, 'invalid_persistent_geometry', 'Incomplete RAW image');
    const invalid = validatePersistentRawHeader(
      new DataView(boot.buffer, boot.byteOffset, boot.byteLength),
      save.media.chs,
      save.media.kind === 'personal-floppy',
    );
    if (invalid) throw new ApiError(422, 'invalid_persistent_media', invalid);
    if ((await persistentFileDigest(file, size, signal)) !== save.sha256)
      throw new ApiError(422, 'persistent_digest_mismatch', 'Image digest does not match');
    await file.sync();
  }

  async list(owner: string, after: string | undefined) {
    const [rows] = await this.pool.execute<Master[]>(
      `SELECT ${masterFields} FROM browser_server_media
       WHERE owner_id = ? AND kind = 'personal-floppy' AND file_id IS NOT NULL
         ${after ? 'AND media_id > ?' : ''}
       ORDER BY media_id LIMIT ${personalPageSize + 1}`,
      after ? [owner, after] : [owner],
    );
    const items = rows.slice(0, personalPageSize).map(revision);
    const last = items.at(-1)?.media;
    return {
      items,
      next: rows.length > personalPageSize && last?.kind === 'personal-floppy' ? last.id : null,
    };
  }

  async changePersonal(owner: string, id: string, expected: string, label?: string) {
    const key = { kind: 'personal-floppy', id } as const;
    return this.transaction(owner, key, async (db) => {
      const row = await this.master(owner, key, db);
      if (!row) throw notFound();
      if (row.revision !== expected) throw conflict();
      if (!row.fileId) throw notFound();
      const current = revision(row);
      const media = persistentMediaSchema.parse(
        label === undefined ? current.media : { ...current.media, label },
      );
      const next = randomUUID();
      await db.execute(
        `UPDATE browser_server_media
         SET revision = ?, metadata = ?, last_attempt = NULL, fingerprint = NULL,
             file_id = ?, sha256 = ?, byte_length = ?
         WHERE owner_id = ? AND kind = 'personal-floppy' AND media_id = ?`,
        [
          next,
          JSON.stringify(media),
          label === undefined ? null : row.fileId,
          label === undefined ? null : row.sha256,
          label === undefined ? null : row.size,
          owner,
          id,
        ],
      );
    });
  }
}

function isFsError(error: unknown, code: string) {
  return error instanceof Error && 'code' in error && error.code === code;
}

async function syncDirectory(path: string) {
  // Node cannot open a Windows directory for fsync. Production publication runs on Linux.
  if (process.platform === 'win32') return;
  const directory = await open(path, constants.O_RDONLY | constants.O_DIRECTORY);
  try {
    await directory.sync();
  } finally {
    await directory.close();
  }
}
