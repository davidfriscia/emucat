import type { ArchiveCachePurgeResult, ServerMessage } from '@emucat/contracts';
import type { FastifyBaseLogger } from 'fastify';
import type { Pool, PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { withTransaction } from '../db/pool.js';

interface ArchiveIdentity extends RowDataPacket {
  version_id: string;
  archive_sha256: string;
}

interface CacheTask extends ArchiveIdentity {
  id: string;
}

/** Extend the durable inventory with all known ZIP identities, including retained tombstones. */
export async function reserveArchiveCacheCleanup(
  db: PoolConnection,
  id: string,
  emulatorType: '86box' | 'qemu',
  vmName: string,
): Promise<void> {
  await db.execute(
    `INSERT INTO agent_archive_cache_cleanup (agent_id, version_id, archive_sha256, reservation_id)
     SELECT a.id, versions.version_id, versions.archive_sha256, ?
     FROM agents a
     CROSS JOIN (
       SELECT id AS version_id, archive_sha256 FROM vm_versions WHERE emulator_type = ? AND vm_name = ?
       UNION
       SELECT version_id, archive_sha256 FROM vm_version_deletions
       WHERE emulator_type = ? AND vm_name = ? AND vm_deletion_id IS NULL
         AND EXISTS (SELECT 1 FROM vm_versions v WHERE v.id = vm_version_deletions.version_id)
     ) versions WHERE a.paired_at IS NOT NULL
     ON DUPLICATE KEY UPDATE reservation_id = COALESCE(reservation_id, VALUES(reservation_id))`,
    [id, emulatorType, vmName, emulatorType, vmName],
  );
}

type Link = {
  capableAgentIds(): readonly string[];
  send(agentId: string, message: Pick<ServerMessage, 'type' | 'payload'>): boolean;
};

/** An exact unlink can be retried even if the Agent restarted after deleting but before reporting. */
export class ArchiveCacheCleanup {
  private timer: NodeJS.Timeout | null = null;
  private sweep: Promise<void> | null = null;

  constructor(
    private readonly pool: Pool,
    private readonly link: Link,
    private readonly log: FastifyBaseLogger,
  ) {}

  start(): void {
    this.timer = setInterval(() => {
      if (this.sweep) return;
      this.sweep = this.tick().finally(() => {
        this.sweep = null;
      });
    }, 5_000);
    this.timer.unref();
  }

  async close(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    await this.sweep;
  }

  private async tick(): Promise<void> {
    try {
      await this.expandInvalidations();
    } catch (error) {
      this.log.error({ err: error }, 'Cannot expand archive cache invalidations');
    }
    for (const agentId of this.link.capableAgentIds()) {
      try {
        await this.dispatch(agentId);
      } catch (error) {
        this.log.error({ err: error, agentId }, 'Cannot dispatch archive cache cleanup');
      }
    }
  }

  private async expandInvalidations(): Promise<void> {
    const [identities] = await this.pool.execute<ArchiveIdentity[]>(
      `SELECT version_id, archive_sha256 FROM archive_cache_invalidation
       ORDER BY version_id, archive_sha256 LIMIT 16`,
    );
    if (!identities.length) return;
    await withTransaction(this.pool, async (db) => {
      await db.execute(
        'SELECT id FROM agents WHERE paired_at IS NOT NULL ORDER BY id LOCK IN SHARE MODE',
      );
      for (const identity of identities) {
        const params = [identity.version_id, identity.archive_sha256];
        const [claimed] = await db.execute<ResultSetHeader>(
          'DELETE FROM archive_cache_invalidation WHERE version_id = ? AND archive_sha256 = ?',
          params,
        );
        if (!claimed.affectedRows) continue;
        await db.execute(
          `INSERT INTO agent_archive_cache_cleanup (agent_id, version_id, archive_sha256)
           SELECT id, ?, ? FROM agents WHERE paired_at IS NOT NULL
           ON DUPLICATE KEY UPDATE confirmed_at = agent_archive_cache_cleanup.confirmed_at`,
          params,
        );
      }
    });
  }

  async reconnected(agentId: string): Promise<void> {
    await this.pool.execute(
      `UPDATE agent_archive_cache_cleanup SET next_attempt_at = UTC_TIMESTAMP(3)
       WHERE agent_id = ? AND confirmed_at IS NULL AND retired_at IS NULL`,
      [agentId],
    );
    await this.dispatch(agentId);
  }

  async dispatchVmDeletion(id: string): Promise<void> {
    for (const agentId of this.link.capableAgentIds()) await this.dispatch(agentId, id);
  }

  private async dispatch(agentId: string, reservationId?: string): Promise<void> {
    const [tasks] = await this.pool.execute<CacheTask[]>(
      `SELECT id, version_id, archive_sha256 FROM agent_archive_cache_cleanup
       WHERE agent_id = ? AND confirmed_at IS NULL AND retired_at IS NULL AND next_attempt_at <= UTC_TIMESTAMP(3)
         ${reservationId ? 'AND reservation_id = ?' : ''}
       ORDER BY next_attempt_at, id LIMIT 16`,
      reservationId ? [agentId, reservationId] : [agentId],
    );
    for (const task of tasks) {
      const [claimed] = await this.pool.execute<ResultSetHeader>(
        `UPDATE agent_archive_cache_cleanup SET next_attempt_at = UTC_TIMESTAMP(3) + INTERVAL 30 SECOND
         WHERE id = ? AND confirmed_at IS NULL AND retired_at IS NULL AND next_attempt_at <= UTC_TIMESTAMP(3)`,
        [task.id],
      );
      if (claimed.affectedRows)
        this.link.send(agentId, {
          type: 'server.archive_cache_purge',
          payload: {
            taskId: task.id,
            versionId: task.version_id,
            archiveSha256: task.archive_sha256,
          },
        });
    }
  }

  async result(agentId: string, result: ArchiveCachePurgeResult): Promise<string | undefined> {
    const [changed] = await this.pool.execute<ResultSetHeader>(
      `UPDATE agent_archive_cache_cleanup
       SET confirmed_at = IF(? = 'confirmed', UTC_TIMESTAMP(3), NULL),
           last_error = NULLIF(?, 'confirmed')
       WHERE id = ? AND agent_id = ? AND confirmed_at IS NULL AND retired_at IS NULL`,
      [result.outcome, result.outcome, result.taskId, agentId],
    );
    if (!changed.affectedRows) return;
    const [rows] = await this.pool.execute<(RowDataPacket & { reservation_id: string | null })[]>(
      'SELECT reservation_id FROM agent_archive_cache_cleanup WHERE id = ? AND agent_id = ?',
      [result.taskId, agentId],
    );
    return rows[0]?.reservation_id ?? undefined;
  }
}
