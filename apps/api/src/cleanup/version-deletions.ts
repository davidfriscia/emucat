import { randomUUID } from 'node:crypto';
import {
  REMASTER_REFUSAL_TEXT,
  SNAPSHOT_DELETE_REFUSAL_TEXT,
  VERSION_DELETED_TEXT,
  type ArchiveDeletePayload,
  type ArchiveDeleteResultPayload,
  type DeleteSnapshotRequest,
  type RestoreSyncPayload,
  type SnapshotDeleteRefusal,
  type VersionDeletability,
  type VersionDeletion,
  type VmIdentity,
} from '@emucat/contracts';
import type { FastifyBaseLogger } from 'fastify';
import type { Pool, PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { ApiError } from '../errors.js';
import type { CleanupLink } from './local-removals.js';
import { guardMigration } from '../workspaces/version-migration.js';
import { vmNotDeleting } from './vm-deletion-reservations.js';

/** "Record has changed since last read": a locking read found a row newer than the read view. */
const ER_CHECKREAD = 1020;

/**
 * Every creator of a new reference to a version calls this inside its transaction, before inserting
 * anything, and before locking any other row that a deletion reads (decision 0041). Either it locks
 * first, and the deletion then sees its reference and refuses, or the deletion locked first, and this sees
 * the tombstone and refuses.
 */
export async function lockUsableVersion(
  connection: PoolConnection,
  versionId: string,
): Promise<void> {
  try {
    const [identities] = await connection.execute<RowDataPacket[]>(
      'SELECT emulator_type, vm_name FROM vm_versions WHERE id = ?',
      [versionId],
    );
    if (identities[0]?.emulator_type === '86box') {
      await guardMigration(connection, {
        emulatorType: '86box',
        vmName: identities[0].vm_name as string,
      });
    }
    if (identities[0]) {
      await connection.execute('CALL assert_vm_not_deleting(?, ?, TRUE)', [
        identities[0].emulator_type,
        identities[0].vm_name,
      ]);
    }
    const [versions] = await connection.execute<RowDataPacket[]>(
      'SELECT emulator_type, vm_name, retired_at FROM vm_versions WHERE id = ? LOCK IN SHARE MODE',
      [versionId],
    );
    const [tombstones] = await connection.execute<RowDataPacket[]>(
      'SELECT 1 FROM vm_version_deletions WHERE version_id = ? LOCK IN SHARE MODE',
      [versionId],
    );
    if (tombstones.length > 0 || versions[0]?.retired_at) {
      throw new ApiError(409, 'version_deleted', VERSION_DELETED_TEXT);
    }
    // While a local copy is exported to replace every version of this VM, none gains a new reference: its
    // commit makes them all obsolete (decision 0048). The export took every version's lock exclusively
    // before it was recorded, so either it saw this reference, or this sees it.
    const version = versions[0];
    if (version) {
      const [remasters] = await connection.execute<RowDataPacket[]>(
        `SELECT 1 FROM vm_remaster_operations
         WHERE emulator_type = ? AND vm_name = ? AND active_marker = 1 LOCK IN SHARE MODE`,
        [version.emulator_type, version.vm_name],
      );
      if (remasters.length > 0) {
        throw new ApiError(409, 'remaster_in_progress', REMASTER_REFUSAL_TEXT.remaster_in_progress);
      }
    }
  } catch (error) {
    // With snapshot isolation (MariaDB 11.6 and later), a locking read of a row committed after this
    // transaction's first read is refused rather than returned. Versions never change, so the row is
    // a tombstone that won the race: the version is deleted.
    if ((error as { errno?: number }).errno === ER_CHECKREAD) {
      throw new ApiError(409, 'version_deleted', VERSION_DELETED_TEXT);
    }
    throw error;
  }
}

/** `NOT EXISTS` clause leaving out versions that are deleted or being deleted. */
export const NOT_DELETED = (alias: string) =>
  `(${alias}.retired_at IS NULL AND ${vmNotDeleting(alias)} AND NOT EXISTS
    (SELECT 1 FROM vm_version_deletions AS deletion WHERE deletion.version_id = ${alias}.id))`;

interface DeletionRow extends RowDataPacket {
  version_id: string;
  emulator_type: VersionDeletion['emulatorType'];
  vm_name: string;
  snapshot_name: string | null;
  parent_version_id: string | null;
  repository_id: string;
  repository_name: string;
  archive_key: string;
  archive_sha256: string;
  archive_size_bytes: number | string;
  version_created_at: Date;
  state: VersionDeletion['state'];
  archive_outcome: VersionDeletion['archiveOutcome'];
  attempt_id: string | null;
  agent_id: string | null;
  attempts: number;
  next_retry_at: Date | null;
  error_code: string | null;
  error_message: string | null;
  requested_by_display_name: string | null;
  requested_at: Date;
  completed_at: Date | null;
  vm_deletion_id: string | null;
}

const DELETION_QUERY = `
  SELECT d.version_id, d.emulator_type, d.vm_name, version.snapshot_name, version.parent_version_id,
         d.repository_id, r.name AS repository_name, d.archive_key, d.archive_sha256,
         d.archive_size_bytes, version.created_at AS version_created_at, d.state, d.archive_outcome,
         d.attempt_id, d.agent_id, d.attempts, d.next_retry_at, d.error_code, d.error_message,
         u.display_name AS requested_by_display_name,                            d.requested_at, d.completed_at, d.vm_deletion_id
  FROM vm_version_deletions AS d
  JOIN vm_versions AS version ON version.id = d.version_id
  JOIN repositories AS r ON r.id = d.repository_id
  LEFT JOIN users AS u ON u.id = d.requested_by_user_id`;

function toDeletion(row: DeletionRow): VersionDeletion {
  return {
    versionId: row.version_id,
    emulatorType: row.emulator_type,
    vmName: row.vm_name,
    snapshotName: row.snapshot_name,
    parentVersionId: row.parent_version_id,
    repositoryName: row.repository_name,
    archiveSizeBytes: Number(row.archive_size_bytes),
    archiveSha256: row.archive_sha256,
    versionCreatedAt: row.version_created_at.toISOString(),
    state: row.state,
    archiveOutcome: row.archive_outcome,
    attempts: Number(row.attempts),
    nextRetryAt: row.state === 'deleting' ? (row.next_retry_at?.toISOString() ?? null) : null,
    error: row.error_code ? { code: row.error_code, message: row.error_message ?? '' } : null,
    requestedByDisplayName: row.requested_by_display_name,
    requestedAt: row.requested_at.toISOString(),
    completedAt: row.completed_at?.toISOString() ?? null,
  };
}

const refuse = (reason: SnapshotDeleteRefusal) =>
  new ApiError(409, reason, SNAPSHOT_DELETE_REFUSAL_TEXT[reason]);

export interface VersionDeletionOptions {
  /** The first retry's delay. Each later one doubles, up to `retryMaxMs`. */
  retryBaseMs: number;
  retryMaxMs: number;
  /** How often due retries are looked for. */
  sweepIntervalMs: number;
}

const DEFAULT_OPTIONS: VersionDeletionOptions = {
  retryBaseMs: 30_000,
  retryMaxMs: 60 * 60_000,
  sweepIntervalMs: 15_000,
};

/**
 * Permanently deleting a leaf snapshot (decision 0041). The tombstone is recorded first, in one transaction
 * that checks every rule under the version's exclusive lock; from then on the version is unusable. The
 * archive is then deleted by an agent configured for its repository, since the server holds no repository
 * credentials (decision 0012), and the tombstone becomes `deleted` once the agent has looked and found
 * nothing at the key. Nothing is cascaded, reparented or collected.
 */
export class VersionDeletionCoordinator {
  private readonly options: VersionDeletionOptions;
  private timer: NodeJS.Timeout | null = null;
  private sweeping: Promise<void> | null = null;
  private readonly directoryRequests = new Map<
    string,
    {
      agentId: string;
      versionId: string;
      complete(result: ArchiveDeleteResultPayload): void;
    }
  >();

  constructor(
    private readonly pool: Pool,
    private readonly link: CleanupLink,
    private readonly log: FastifyBaseLogger,
    options: Partial<VersionDeletionOptions> = {},
  ) {
    this.options = { ...DEFAULT_OPTIONS, ...options };
  }

  /** How long a new tombstone waits for its first attempt before the sweep sends one. */
  get firstRetryDelayMs(): number {
    return this.options.retryBaseMs;
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.sweep();
    }, this.options.sweepIntervalMs);
    this.timer.unref();
  }

  async close(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.sweeping;
  }

  /**
   * An online agent that can delete from this repository, or `null`. A VirtualBox version's OVA needs an agent
   * that says it can delete those too (decision 0048): an older one could not read the request.
   */
  async deleterFor(
    repositoryId: string,
    emulatorType: string | null = null,
    directoryOnly = false,
  ): Promise<string | null> {
    const [rows] = await this.pool.execute<RowDataPacket[]>(
      `SELECT a.id FROM agents AS a
       JOIN agent_repositories AS ar ON ar.agent_id = a.id AND ar.repository_id = ?
       WHERE a.revoked_at IS NULL AND a.paired_at IS NOT NULL
       ORDER BY a.name, a.id`,
      [repositoryId],
    );
    for (const row of rows) {
      const agentId = row.id as string;
      const capabilities = this.link.restoreCapabilities(agentId);
      if (
        this.link.isOnline(agentId) &&
        capabilities?.deleteArchives === true &&
        (!directoryOnly || capabilities.removeEmptyArchiveDirectory === true) &&
        (emulatorType !== 'virtualbox' || capabilities.deleteVirtualBoxArchives === true) &&
        capabilities.repositoryIds.includes(repositoryId)
      ) {
        return agentId;
      }
    }
    return null;
  }

  /**
   * Why a version cannot be deleted now, or `null`. Inside the deletion's transaction every read locks;
   * outside it, this only informs the interface.
   */
  private async refusal(
    executor: Pool | PoolConnection,
    version: RowDataPacket,
    lock: boolean,
  ): Promise<SnapshotDeleteRefusal | null> {
    if (version.kind !== 'snapshot') return 'master_cannot_be_deleted';
    const id = version.id as string;
    const shared = lock ? ' LOCK IN SHARE MODE' : '';
    // A child being deleted still counts: only a deleted one does not.
    const [children] = await executor.execute<RowDataPacket[]>(
      `SELECT 1 FROM vm_versions AS child
       LEFT JOIN vm_version_deletions AS d ON d.version_id = child.id
       WHERE child.parent_version_id = ? AND (d.state IS NULL OR d.state <> 'deleted')
       LIMIT 1${shared}`,
      [id],
    );
    if (children.length > 0) return 'snapshot_has_descendants';
    // One locking read per table: a lock after a UNION would not cover every part of it.
    const uses: [string, string[]][] = [
      [
        'restore_operations WHERE active_marker = 1 AND (version_id = ? OR replaced_version_id = ?)',
        [id, id],
      ],
      ['registration_operations WHERE active_marker = 1 AND parent_version_id = ?', [id]],
      // A clone reading this version's archive (decision 0052).
      ['registration_operations WHERE active_marker = 1 AND clone_source_version_id = ?', [id]],
      [
        'vm_workspaces WHERE active_marker = 1 AND (base_version_id = ? OR source_version_id = ?)',
        [id, id],
      ],
      ['vm_sessions WHERE active_marker = 1 AND source_version_id = ?', [id]],
      ['vm_verifications WHERE active_marker = 1 AND version_id = ?', [id]],
      ['local_copy_removals WHERE active_marker = 1 AND expected_version_id = ?', [id]],
    ];
    for (const [from, values] of uses) {
      const [rows] = await executor.execute<RowDataPacket[]>(
        `SELECT 1 FROM ${from} LIMIT 1${shared}`,
        values,
      );
      if (rows.length > 0) return 'snapshot_in_use';
    }
    // A revoked agent can neither remove nor replace its copy, so it does not hold the snapshot back.
    // Only `agent_vm_state` is locked, never `agents`: a restore or launch holds its agent's row
    // exclusively while it waits for this version's lock, so locking it here would deadlock.
    const [installed] = await executor.execute<RowDataPacket[]>(
      `SELECT agent_id FROM agent_vm_state
       WHERE local_source_version_id = ? AND execution_state <> 'absent'${shared}`,
      [id],
    );
    if (installed.length > 0) {
      const ids = installed.map((row) => row.agent_id as string);
      const [holders] = await this.pool.execute<RowDataPacket[]>(
        `SELECT 1 FROM agents WHERE revoked_at IS NULL AND id IN (${ids.map(() => '?').join(', ')})
         LIMIT 1`,
        ids,
      );
      if (holders.length > 0) return 'snapshot_installed';
    }
    if (!version.repository_enabled) return 'repository_unavailable';
    const emulatorType = (version.emulator_type as string | undefined) ?? null;
    if ((await this.deleterFor(version.repository_id as string, emulatorType)) === null) {
      return 'repository_unavailable';
    }
    return null;
  }

  /** Whether each listed version could be deleted now, for the version tree. */
  async deletability(vm: VmIdentity): Promise<Map<string, VersionDeletability>> {
    const [versions] = await this.pool.execute<RowDataPacket[]>(
      `SELECT version.id, version.kind, version.emulator_type, version.repository_id,
              r.enabled AS repository_enabled
       FROM vm_versions AS version
       JOIN repositories AS r ON r.id = version.repository_id
       WHERE version.emulator_type = ? AND version.vm_name = ? AND ${NOT_DELETED('version')}`,
      [vm.emulatorType, vm.vmName],
    );
    const result = new Map<string, VersionDeletability>();
    for (const version of versions) {
      const reason = await this.refusal(this.pool, version, false);
      result.set(version.id as string, { eligible: reason === null, reason });
    }
    return result;
  }

  async create(
    vm: VmIdentity,
    input: DeleteSnapshotRequest,
    userId: string,
  ): Promise<VersionDeletion> {
    const { versionId, requestId } = input;
    const repeated = await this.byRequest(requestId);
    if (repeated) return this.sameRequest(repeated, vm, versionId);

    const connection = await this.pool.getConnection();
    try {
      await connection.beginTransaction();
      await guardMigration(connection, vm);
      await connection.execute('CALL assert_vm_not_deleting(?, ?, TRUE)', [
        vm.emulatorType,
        vm.vmName,
      ]);
      // First, and exclusively: every creator of a reference to this version takes it shared first.
      const [versions] = await connection.execute<RowDataPacket[]>(
        `SELECT version.id, version.kind, version.emulator_type, version.vm_name,
                version.repository_id, version.archive_key, version.archive_sha256,
                version.archive_size_bytes
         FROM vm_versions AS version
         WHERE version.id = ? AND version.emulator_type = ? AND version.vm_name = ?
         FOR UPDATE`,
        [versionId, vm.emulatorType, vm.vmName],
      );
      const version = versions[0];
      if (!version) throw new ApiError(404, 'version_not_found', 'Version not found');
      const [existing] = await connection.execute<RowDataPacket[]>(
        'SELECT 1 FROM vm_version_deletions WHERE version_id = ? FOR UPDATE',
        [versionId],
      );
      if (existing.length > 0) {
        // Asked again: the same tombstone.
        await connection.commit();
        return this.require(versionId);
      }
      const [repositories] = await connection.execute<RowDataPacket[]>(
        'SELECT enabled FROM repositories WHERE id = ? LOCK IN SHARE MODE',
        [version.repository_id],
      );
      const reason = await this.refusal(
        connection,
        { ...version, repository_enabled: repositories[0]?.enabled },
        true,
      );
      if (reason) throw refuse(reason);
      await connection.execute(
        `INSERT INTO vm_version_deletions
           (version_id, emulator_type, vm_name, request_id, requested_by_user_id, repository_id,
            archive_key, archive_sha256, archive_size_bytes, next_retry_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?,
                 DATE_ADD(UTC_TIMESTAMP(3), INTERVAL ? MICROSECOND))`,
        [
          versionId,
          version.emulator_type,
          version.vm_name,
          requestId,
          userId,
          version.repository_id,
          version.archive_key,
          version.archive_sha256,
          version.archive_size_bytes,
          // The first attempt is this request's own, right after the commit; the sweep only takes over
          // if that one never happens.
          this.options.retryBaseMs * 1000,
        ],
      );
      await connection.commit();
    } catch (error) {
      await connection.rollback();
      if ((error as { code?: string }).code === 'ER_DUP_ENTRY') {
        const winner = await this.byRequest(requestId);
        if (winner) return this.sameRequest(winner, vm, versionId);
      }
      throw error;
    } finally {
      connection.release();
    }
    this.log.info({ versionId, vmName: vm.vmName }, 'Snapshot deletion recorded');
    await this.attempt(versionId);
    return this.require(versionId);
  }

  private async byRequest(requestId: string): Promise<DeletionRow | null> {
    const [rows] = await this.pool.execute<DeletionRow[]>(
      `${DELETION_QUERY} WHERE d.request_id = ?`,
      [requestId],
    );
    return rows[0] ?? null;
  }

  private sameRequest(row: DeletionRow, vm: VmIdentity, versionId: string): VersionDeletion {
    if (
      row.version_id !== versionId ||
      row.emulator_type !== vm.emulatorType ||
      row.vm_name.toLowerCase() !== vm.vmName.toLowerCase()
    ) {
      throw new ApiError(409, 'request_id_reused', 'This request ID belongs to another operation.');
    }
    return toDeletion(row);
  }

  async get(versionId: string): Promise<VersionDeletion | null> {
    const [rows] = await this.pool.execute<DeletionRow[]>(
      `${DELETION_QUERY} WHERE d.version_id = ?`,
      [versionId],
    );
    return rows[0] ? toDeletion(rows[0]) : null;
  }

  private async require(versionId: string): Promise<VersionDeletion> {
    const deletion = await this.get(versionId);
    if (!deletion) throw new ApiError(404, 'deletion_not_found', 'Deletion not found');
    return deletion;
  }

  async list(vm: VmIdentity): Promise<VersionDeletion[]> {
    const [rows] = await this.pool.execute<DeletionRow[]>(
      `${DELETION_QUERY} WHERE d.emulator_type = ? AND d.vm_name = ?
       ORDER BY d.requested_at DESC, d.version_id LIMIT 100`,
      [vm.emulatorType, vm.vmName],
    );
    return rows.map(toDeletion);
  }

  /** An administrator's retry: sent now, rather than when the delay ends. */
  async retry(vm: VmIdentity, versionId: string): Promise<VersionDeletion> {
    const deletion = await this.get(versionId);
    if (
      !deletion ||
      deletion.emulatorType !== vm.emulatorType ||
      deletion.vmName.toLowerCase() !== vm.vmName.toLowerCase()
    ) {
      throw new ApiError(404, 'deletion_not_found', 'Deletion not found');
    }
    if (deletion.state === 'deleted') {
      throw new ApiError(409, 'deletion_finished', 'This snapshot has already been deleted.');
    }
    if (!(await this.attempt(versionId))) throw refuse('repository_unavailable');
    return this.require(versionId);
  }

  private delay(attempts: number): number {
    return Math.min(
      this.options.retryBaseMs * 2 ** Math.max(0, attempts - 1),
      this.options.retryMaxMs,
    );
  }

  /**
   * Sends one attempt to an eligible agent, with a new attempt ID, and schedules the next one in case
   * no answer comes. Returns whether one was sent.
   */
  /**
   * Sends the first attempt for each of these tombstones, recorded by a remaster's commit (decision 0048). What
   * is not sent now is sent by the sweep, or when an eligible agent says hello.
   */
  async dispatch(versionIds: readonly string[]): Promise<void> {
    for (const versionId of versionIds) {
      try {
        await this.attempt(versionId);
      } catch (error) {
        this.log.error({ err: error, versionId }, 'Cannot send an archive deletion');
      }
    }
  }

  async dispatchVmArchives(
    id: string,
    fallback?: (
      archive: Omit<ArchiveDeletePayload, 'operationId' | 'directoryOnly'>,
    ) => Promise<'deleted' | 'already_absent'>,
  ): Promise<boolean> {
    const [rows] = await this.pool.execute<(RowDataPacket & { version_id: string })[]>(
      `SELECT v.id AS version_id FROM vm_deletion_reservations r
       JOIN vm_versions v ON v.emulator_type = r.emulator_type AND v.vm_name = r.vm_name
       JOIN vm_version_deletions d ON d.version_id = v.id
       WHERE r.id = ? AND r.state = 'deleting' AND d.state = 'deleting'
         AND (d.next_retry_at IS NULL OR d.next_retry_at <= UTC_TIMESTAMP(3))
       ORDER BY d.requested_at, d.version_id LIMIT 50`,
      [id],
    );
    let completed = 0;
    for (const row of rows) {
      if (fallback) {
        const [archives] = await this.pool.execute<DeletionRow[]>(
          `${DELETION_QUERY} WHERE d.version_id = ? AND d.state = 'deleting'
             AND (d.next_retry_at IS NULL OR d.next_retry_at <= UTC_TIMESTAMP(3))`,
          [row.version_id],
        );
        const archive = archives[0];
        if (!archive) continue;
        if (!(await this.deleterFor(archive.repository_id, archive.emulator_type))) {
          const outcome = await fallback({
            versionId: archive.version_id,
            vmName: archive.vm_name,
            emulatorType: archive.emulator_type,
            repositoryId: archive.repository_id,
            archiveKey: archive.archive_key,
            archiveSizeBytes: Number(archive.archive_size_bytes),
            archiveSha256: archive.archive_sha256,
          });
          await this.pool.execute(
            `UPDATE vm_version_deletions
             SET state = 'deleted', completed_at = UTC_TIMESTAMP(3), archive_outcome = ?,
                 next_retry_at = NULL, error_code = NULL, error_message = NULL
             WHERE version_id = ? AND state = 'deleting'`,
            [outcome, archive.version_id],
          );
          ++completed;
          continue;
        }
      }
      await this.attempt(row.version_id, undefined, true);
    }
    return completed === 50;
  }

  /** Direct-only setups use their existing repository Agent. The reservation still fences the name. */
  async removeVmArchiveDirectory(
    payload: Omit<ArchiveDeletePayload, 'operationId' | 'directoryOnly'>,
  ) {
    const agentId = await this.deleterFor(payload.repositoryId, payload.emulatorType, true);
    if (!agentId)
      throw new ApiError(
        409,
        'vm_deletion_directory_agent_unavailable',
        'Connect an updated Agent that can access this repository over SFTP.',
      );
    const operationId = randomUUID();
    try {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(
          () =>
            reject(
              new ApiError(
                504,
                'vm_deletion_repository_directory',
                'The repository Agent did not confirm directory removal.',
              ),
            ),
          30_000,
        );
        timer.unref();
        this.directoryRequests.set(operationId, {
          agentId,
          versionId: payload.versionId,
          complete: (result) => {
            clearTimeout(timer);
            if (result.outcome === 'failed') {
              this.log.warn(
                { code: result.code, agentId, versionId: payload.versionId },
                'Cannot remove an empty VM archive directory',
              );
              reject(
                new ApiError(
                  409,
                  'vm_deletion_repository_directory',
                  'The repository directory could not be removed.',
                ),
              );
            } else resolve();
          },
        });
        if (
          !this.link.send(agentId, {
            type: 'server.archive_delete',
            payload: { ...payload, operationId, directoryOnly: true },
          })
        ) {
          clearTimeout(timer);
          reject(refuse('repository_unavailable'));
        }
      });
    } finally {
      this.directoryRequests.delete(operationId);
    }
  }

  private async attempt(
    versionId: string,
    reconnectingAgentId?: string,
    onlyDue = false,
  ): Promise<boolean> {
    const [rows] = await this.pool.execute<DeletionRow[]>(
      `${DELETION_QUERY} WHERE d.version_id = ? AND d.state = 'deleting'`,
      [versionId],
    );
    const row = rows[0];
    if (!row) return false;
    if (onlyDue && row.next_retry_at && row.next_retry_at.getTime() > Date.now()) return false;
    if (
      row.vm_deletion_id &&
      row.attempt_id &&
      row.agent_id === reconnectingAgentId &&
      row.next_retry_at &&
      row.next_retry_at.getTime() > Date.now()
    ) {
      // A due sweep may have just sent this to the reconnecting Agent. Keep that exact receipt valid.
      return false;
    }
    const agentId = await this.deleterFor(row.repository_id, row.emulator_type);
    if (!agentId) {
      await this.pool.execute(
        `UPDATE vm_version_deletions
         SET error_code = 'repository_unavailable', error_message = ?,
             next_retry_at = DATE_ADD(UTC_TIMESTAMP(3), INTERVAL ? MICROSECOND)
         WHERE version_id = ? AND state = 'deleting'`,
        [
          SNAPSHOT_DELETE_REFUSAL_TEXT.repository_unavailable,
          this.options.retryBaseMs * 1000,
          versionId,
        ],
      );
      return false;
    }
    const attemptId = randomUUID();
    const attempts = Number(row.attempts) + 1;
    const [claimed] = await this.pool.execute<ResultSetHeader>(
      `UPDATE vm_version_deletions
       SET attempt_id = ?, agent_id = ?, attempts = ?, dispatched_at = UTC_TIMESTAMP(3),
           next_retry_at = DATE_ADD(UTC_TIMESTAMP(3), INTERVAL ? MICROSECOND)
       WHERE version_id = ? AND state = 'deleting' AND attempt_id <=> ?
         ${onlyDue ? 'AND (next_retry_at IS NULL OR next_retry_at <= UTC_TIMESTAMP(3))' : ''}`,
      [attemptId, agentId, attempts, this.delay(attempts) * 1000, versionId, row.attempt_id],
    );
    if (claimed.affectedRows === 0) return false;
    // A VirtualBox OVA only goes to an agent that said it can delete one: deleterFor chose such an agent.
    const payload: ArchiveDeletePayload = {
      operationId: attemptId,
      versionId,
      emulatorType: row.emulator_type,
      vmName: row.vm_name,
      repositoryId: row.repository_id,
      archiveKey: row.archive_key,
      archiveSizeBytes: Number(row.archive_size_bytes),
      archiveSha256: row.archive_sha256,
    };
    return this.link.send(agentId, { type: 'server.archive_delete', payload });
  }

  /** Every due attempt. Runs on a timer; one sweep at a time. */
  async sweep(): Promise<void> {
    if (this.sweeping) return this.sweeping;
    this.sweeping = (async () => {
      try {
        const [due] = await this.pool.execute<RowDataPacket[]>(
          `SELECT version_id FROM vm_version_deletions
           WHERE state = 'deleting' AND (next_retry_at IS NULL OR next_retry_at <= UTC_TIMESTAMP(3))
             AND (vm_deletion_id IS NULL OR emulator_type = 'virtualbox')
           ORDER BY requested_at LIMIT 50`,
        );
        for (const row of due) await this.attempt(row.version_id as string, undefined, true);
      } catch (error) {
        this.log.error({ err: error }, 'Cannot retry snapshot deletions');
      } finally {
        this.sweeping = null;
      }
    })();
    return this.sweeping;
  }

  /**
   * After an agent's welcome: deletions waiting on its repositories go to it now, unless the last attempt
   * went to an agent that is still online and may yet answer.
   */
  async synced(agentId: string, payload: RestoreSyncPayload): Promise<void> {
    const { capabilities } = payload;
    if (capabilities.deleteArchives !== true || capabilities.repositoryIds.length === 0) return;
    const ids = capabilities.repositoryIds;
    const [rows] = await this.pool.execute<RowDataPacket[]>(
      `SELECT d.version_id, d.agent_id FROM vm_version_deletions AS d
       JOIN agent_repositories AS ar ON ar.repository_id = d.repository_id AND ar.agent_id = ?
       WHERE d.state = 'deleting' AND d.repository_id IN (${ids.map(() => '?').join(', ')})
         ${capabilities.deleteVirtualBoxArchives === true ? '' : "AND d.emulator_type <> 'virtualbox'"}`,
      [agentId, ...ids],
    );
    for (const row of rows) {
      const last = row.agent_id as string | null;
      if (last && last !== agentId && this.link.isOnline(last)) continue;
      await this.attempt(row.version_id as string, agentId);
    }
  }

  async result(agentId: string, payload: ArchiveDeleteResultPayload): Promise<string | undefined> {
    const { versionId, operationId, outcome } = payload;
    const directory = this.directoryRequests.get(operationId);
    if (directory) {
      if (directory.versionId === versionId && directory.agentId === agentId)
        directory.complete(payload);
      return;
    }
    const connection = await this.pool.getConnection();
    try {
      await connection.beginTransaction();
      const [rows] = await connection.execute<RowDataPacket[]>(
        `SELECT d.state, d.attempt_id, d.attempts, d.remaster_operation_id,
                d.vm_deletion_id, d.agent_id AS sent_to,
                ar.agent_id AS authorized
         FROM vm_version_deletions AS d
         LEFT JOIN agent_repositories AS ar ON ar.repository_id = d.repository_id AND ar.agent_id = ?
         WHERE d.version_id = ? FOR UPDATE`,
        [agentId, versionId],
      );
      const row = rows[0];
      if (!row || row.state !== 'deleting' || row.authorized === null) {
        await connection.commit();
        if (!row || row.authorized === null) {
          this.log.warn({ agentId, versionId }, 'An archive deletion result nobody asked for');
        }
        return;
      }
      if (row.vm_deletion_id && (row.sent_to !== agentId || row.attempt_id !== operationId)) {
        await connection.commit();
        this.log.warn(
          { agentId, versionId, operationId },
          'Archive result does not match the VM deletion attempt',
        );
        return;
      }
      if (outcome === 'deleted' || outcome === 'absent') {
        // Final from any attempt: the agent looked and found nothing at the key. Absent on the first
        // attempt means the repository never had it, as far as anyone here can tell.
        const archiveOutcome =
          outcome === 'absent' && Number(row.attempts) <= 1 ? 'already_absent' : 'deleted';
        await connection.execute(
          `UPDATE vm_version_deletions
           SET state = 'deleted', archive_outcome = ?, completed_at = UTC_TIMESTAMP(3),
               error_code = NULL, error_message = NULL, next_retry_at = NULL
           WHERE version_id = ?`,
          [archiveOutcome, versionId],
        );
        // A remaster is complete only once every archive in its deletion manifest is confirmed gone.
        if (row.remaster_operation_id) {
          await connection.execute(
            `UPDATE vm_remaster_operations
             SET state = 'completed', finished_at = UTC_TIMESTAMP(3)
             WHERE id = ? AND state = 'cleaning'
               AND NOT EXISTS (SELECT 1 FROM vm_version_deletions
                               WHERE remaster_operation_id = ? AND state <> 'deleted')`,
            [row.remaster_operation_id, row.remaster_operation_id],
          );
        }
        this.log.info({ versionId, archiveOutcome }, 'Archive deleted');
      } else if (operationId === row.attempt_id) {
        // Only the current attempt's failure counts; it is retried when its delay ends.
        await connection.execute(
          `UPDATE vm_version_deletions SET error_code = ?, error_message = ?
           WHERE version_id = ?`,
          [
            payload.code ?? 'internal_error',
            payload.message ?? 'The agent did not say why.',
            versionId,
          ],
        );
        this.log.warn({ versionId, code: payload.code }, 'Archive deletion failed; will retry');
      }
      await connection.commit();
      return typeof row.vm_deletion_id === 'string' ? row.vm_deletion_id : undefined;
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  }
}
