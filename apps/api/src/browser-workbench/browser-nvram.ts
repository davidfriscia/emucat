import { createHash, randomUUID } from 'node:crypto';
import {
  browserNvramReceiptSchema,
  browserNvramRevisionSchema,
  canonicalPcx86Json,
  nvramDigestInput,
  sameNvramTarget,
  type BrowserNvram,
  type BrowserNvramSave,
  type BrowserNvramTarget,
} from '@emucat/contracts';
import type { Pool, PoolConnection, RowDataPacket } from 'mysql2/promise';
import { ApiError } from '../errors.js';

type Database = Pool | PoolConnection;
type Master = RowDataPacket & { revision: string; target: unknown; record: unknown };
type Receipt = RowDataPacket & { fingerprint: string; receipt: unknown };
const hash = (text: string) => createHash('sha256').update(text).digest('hex');
const json = (value: unknown): unknown => (typeof value === 'string' ? JSON.parse(value) : value);
const conflict = () =>
  new ApiError(412, 'persistent_revision_conflict', 'The current server NVRAM revision changed');
const notFound = () =>
  new ApiError(404, 'persistent_media_not_found', 'Server NVRAM was not found');

function verifyRecord(target: BrowserNvramTarget, record: BrowserNvram | null) {
  if (record && record.sha256 !== hash(nvramDigestInput(target, record)))
    throw new Error('NVRAM did not pass SHA-256 verification');
}

export class BrowserNvramStore {
  constructor(private readonly pool: Pool) {}

  async current(owner: string, target: BrowserNvramTarget, db: Database = this.pool) {
    const [[row]] = await db.execute<Master[]>(
      `SELECT n.revision, n.target, n.record FROM browser_nvram n
       JOIN browser_vms v ON v.storage_id = n.vm_id
       WHERE n.vm_id = ? AND n.definition_digest = UNHEX(?) AND n.codec = ? AND v.owner_user_id = ?`,
      [target.vmId, target.definitionDigest, target.codec, owner],
    );
    if (!row) return null;
    try {
      const current = browserNvramRevisionSchema.parse({
        revision: row.revision,
        target: json(row.target),
        record: json(row.record),
      });
      if (!sameNvramTarget(current.target, target)) throw new Error('NVRAM identity changed');
      verifyRecord(target, current.record);
      return current;
    } catch {
      throw new ApiError(503, 'persistent_media_unavailable', 'Server NVRAM could not be verified');
    }
  }

  async save(owner: string, target: BrowserNvramTarget, save: BrowserNvramSave) {
    if (!sameNvramTarget(target, save.target))
      throw new ApiError(422, 'invalid_persistent_media', 'The NVRAM does not match its target');
    try {
      verifyRecord(target, save.record);
    } catch {
      throw new ApiError(
        422,
        'invalid_persistent_media',
        'The NVRAM record did not pass verification',
      );
    }
    const db = await this.pool.getConnection();
    try {
      await db.beginTransaction();
      const [[vm]] = await db.execute<RowDataPacket[]>(
        'SELECT storage_id FROM browser_vms WHERE storage_id = ? AND owner_user_id = ? FOR UPDATE',
        [target.vmId, owner],
      );
      if (!vm) throw notFound();
      if (target.definitionVersion === 2) {
        const [[current]] = await db.execute<(RowDataPacket & { digest: string })[]>(
          `SELECT COALESCE((
             SELECT r.definition_digest FROM browser_generated_hardware_revisions r
              WHERE r.vm_id = b.storage_id ORDER BY r.revision DESC LIMIT 1
           ), g.definition_digest) AS digest
           FROM browser_vms b JOIN browser_generated_vm_bindings g USING (emulator_type, vm_name)
           WHERE b.storage_id = ?`,
          [target.vmId],
        );
        if (current && current.digest !== target.definitionDigest) throw conflict();
      }
      const key = [target.vmId, target.definitionDigest, target.codec];
      const fingerprint = hash(canonicalPcx86Json(save));
      const [[previous]] = await db.execute<Receipt[]>(
        `SELECT fingerprint, receipt FROM browser_nvram_receipts
         WHERE vm_id = ? AND definition_digest = UNHEX(?) AND codec = ? AND attempt = ?`,
        [...key, save.attempt],
      );
      if (previous) {
        if (previous.fingerprint !== fingerprint) throw conflict();
        const receipt = browserNvramReceiptSchema.parse(json(previous.receipt));
        if (
          !sameNvramTarget(receipt.target, target) ||
          receipt.attempt !== save.attempt ||
          receipt.record?.sha256 !== save.record?.sha256
        )
          throw new ApiError(
            503,
            'persistent_media_unavailable',
            'Server NVRAM receipt is invalid',
          );
        verifyRecord(target, receipt.record);
        await db.commit();
        return receipt;
      }
      const current = await this.current(owner, target, db);
      if ((current?.revision ?? null) !== save.expected) throw conflict();
      const receipt = {
        target,
        revision: randomUUID(),
        record: save.record,
        attempt: save.attempt,
      };
      await db.execute(
        `INSERT INTO browser_nvram (vm_id, definition_digest, codec, revision, target, record)
         VALUES (?, UNHEX(?), ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE revision = VALUES(revision), target = VALUES(target), record = VALUES(record)`,
        [
          ...key,
          receipt.revision,
          JSON.stringify(target),
          save.record && JSON.stringify(save.record),
        ],
      );
      await db.execute(
        `INSERT INTO browser_nvram_receipts (vm_id, definition_digest, codec, attempt, fingerprint, receipt)
         VALUES (?, UNHEX(?), ?, ?, ?, ?)`,
        [...key, save.attempt, fingerprint, JSON.stringify(receipt)],
      );
      await db.execute(
        `DELETE FROM browser_nvram_receipts
         WHERE vm_id = ? AND definition_digest = UNHEX(?) AND codec = ? AND id < (
           SELECT cutoff.id FROM (
             SELECT id FROM browser_nvram_receipts
             WHERE vm_id = ? AND definition_digest = UNHEX(?) AND codec = ? ORDER BY id DESC LIMIT 1 OFFSET 7
           ) cutoff
         )`,
        [...key, ...key],
      );
      await db.commit();
      return receipt;
    } catch (error) {
      await db.rollback();
      throw error;
    } finally {
      db.release();
    }
  }
}
