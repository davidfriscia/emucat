import { createHash, randomUUID } from 'node:crypto';
import {
  canonicalPcx86Json,
  sameNvramTarget,
  workbenchNvramDigestInput,
  workbenchNvramReceiptSchema,
  workbenchNvramRevisionSchema,
  type BrowserVmIdentity,
  type WorkbenchNvram,
  type WorkbenchNvramSave,
  type WorkbenchNvramTarget,
} from '@emucat/contracts';
import type { Pool, PoolConnection, RowDataPacket } from 'mysql2/promise';
import { ApiError } from '../errors.js';
import { vmNotDeleting } from '../cleanup/vm-deletion-reservations.js';
import { findGeneratedBinding } from './generated-machine.js';

type Database = Pool | PoolConnection;
type Master = RowDataPacket & { revision: string; target: unknown; record: unknown };
type Receipt = RowDataPacket & { fingerprint: string; receipt: unknown };
const hash = (text: string) => createHash('sha256').update(text).digest('hex');
const json = (value: unknown): unknown => (typeof value === 'string' ? JSON.parse(value) : value);
const conflict = () =>
  new ApiError(412, 'persistent_revision_conflict', 'The current server NVRAM revision changed');
const notFound = () =>
  new ApiError(404, 'persistent_media_not_found', 'Server NVRAM was not found');

function verifyRecord(target: WorkbenchNvramTarget, record: WorkbenchNvram | null) {
  if (record && record.sha256 !== hash(workbenchNvramDigestInput(target, record)))
    throw new Error('NVRAM did not pass SHA-256 verification');
}

export class BrowserNvramStore {
  constructor(private readonly pool: Pool) {}

  async current(owner: string, target: WorkbenchNvramTarget, db: Database = this.pool) {
    const [[row]] = await db.execute<Master[]>(
      `SELECT n.revision, n.target, n.record FROM browser_nvram n
       JOIN browser_vms v ON v.storage_id = n.vm_id
       WHERE n.vm_id = ? AND n.definition_digest = UNHEX(?) AND n.codec = ? AND v.owner_user_id = ?
         AND ${vmNotDeleting('v')}`,
      [target.vmId, target.definitionDigest, target.codec, owner],
    );
    if (!row) return null;
    try {
      const current = workbenchNvramRevisionSchema.parse({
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

  async save(
    owner: string,
    vm: BrowserVmIdentity,
    target: WorkbenchNvramTarget,
    save: WorkbenchNvramSave,
    authorizedDiskAttached?: boolean,
  ) {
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
      // The hardware revision path takes the same primary-key lock.
      const [[locked]] = await db.execute<(RowDataPacket & { id: string })[]>(
        `SELECT storage_id AS id FROM browser_vms v
         WHERE emulator_type = ? AND vm_name = ? AND owner_user_id = ?
           AND ${vmNotDeleting('v')} FOR UPDATE`,
        [vm.emulatorType, vm.vmName, owner],
      );
      if (locked?.id !== target.vmId) throw notFound();
      if (target.definitionVersion === 2) {
        const current = await findGeneratedBinding(db, owner, vm);
        if (
          !current ||
          current.vm_id !== target.vmId ||
          current.definition_digest !== target.definitionDigest ||
          authorizedDiskAttached === undefined ||
          Number(current.blank_disk) !== (authorizedDiskAttached ? 1 : 0)
        )
          throw conflict();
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
        let receipt;
        try {
          receipt = workbenchNvramReceiptSchema.parse(json(previous.receipt));
          if (
            !sameNvramTarget(receipt.target, target) ||
            receipt.attempt !== save.attempt ||
            receipt.record?.sha256 !== save.record?.sha256
          )
            throw new Error('NVRAM receipt identity changed');
          verifyRecord(target, receipt.record);
        } catch {
          throw new ApiError(
            503,
            'persistent_media_unavailable',
            'Server NVRAM receipt is invalid',
          );
        }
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
