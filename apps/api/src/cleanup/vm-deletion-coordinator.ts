import { vmIdentitySchema, type ArchiveDeletePayload } from '@emucat/contracts';
import type { FastifyBaseLogger } from 'fastify';
import type { Pool, ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { ApiError } from '../errors.js';
import type { NotesStorage } from '../notes/storage.js';
import type { MediaStorage } from '../storage/media-storage.js';
import { purgeNativeVmDeletion } from './vm-deletion-purge.js';
import { stageNativeVmArchives } from './vm-deletion-reservations.js';
import { cleanVmServerMedia } from './vm-deletion-server-media.js';
import { purgeBrowserVmDeletion } from './browser-vm-deletion.js';
import type { VirtualBoxManagement } from '../virtualbox/management.js';
import type { RepositoryAccess } from '../repository-access/ssh.js';
import { removeVmRepositoryDirectories } from './vm-deletion-repository.js';

interface ReadyDeletion extends RowDataPacket {
  id: string;
  emulator_type: string;
  vm_name: string;
  state: string;
}

/** Drive durable phases; no filesystem action is the responsibility of an HTTP request. */
export class VmDeletionCoordinator {
  private timer: NodeJS.Timeout | null = null;
  private closed = false;
  private sweeping: Promise<void> | null = null;
  private readonly signaled = new Set<string>();
  private readonly intervalMs: number;

  constructor(
    private readonly pool: Pool,
    private readonly storage: MediaStorage,
    private readonly notes: NotesStorage | undefined,
    private readonly log: FastifyBaseLogger,
    private readonly options: {
      intervalMs?: number | undefined;
      browserEnabled?: boolean | undefined;
      browserMediaRoot?: string | undefined;
      virtualbox?: VirtualBoxManagement;
      zip?: {
        access: RepositoryAccess;
        dispatchArchives(id: string): Promise<boolean>;
        removeDirectory(
          archive: Omit<ArchiveDeletePayload, 'operationId' | 'directoryOnly'>,
        ): Promise<void>;
        dispatchLocal(id: string): Promise<void>;
        waitForAgent(id: string, resource?: 'workspace'): boolean;
        onlineCacheAgents(): string[];
      };
    } = {},
  ) {
    this.intervalMs = options.intervalMs ?? 15_000;
  }

  start(): void {
    if (this.timer || this.intervalMs === 0) return;
    this.timer = setInterval(() => void this.sweep(), this.intervalMs);
    this.timer.unref();
    void this.sweep();
  }

  async close(): Promise<void> {
    this.closed = true;
    this.signaled.clear();
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.sweeping;
  }

  wake(id: string): void {
    if (this.closed) return;
    this.signaled.add(id);
    void this.sweep();
  }

  async sweep(): Promise<void> {
    if (this.sweeping) return this.sweeping;
    this.sweeping = this.run()
      .catch((error: unknown) => {
        this.log.error({ err: error }, 'Cannot scan whole-VM deletions');
      })
      .finally(() => {
        this.sweeping = null;
        if (!this.closed && this.signaled.size) void this.sweep();
      });
    return this.sweeping;
  }

  private async run(): Promise<void> {
    const signaled = [...this.signaled].slice(0, 25);
    for (const id of signaled) this.signaled.delete(id);
    const [rows] = await this.pool.execute<ReadyDeletion[]>(
      `SELECT id, emulator_type, vm_name, state FROM vm_deletion_reservations
       WHERE state IN ('reserved', 'pending_agent_cleanup', 'deleting')
         AND ((? AND emulator_type IN ('86box', 'qemu', 'virtualbox'))
           OR (? AND emulator_type = 'pcjs'))
         AND (next_retry_at IS NULL OR next_retry_at <= UTC_TIMESTAMP(3)
           ${signaled.length ? `OR id IN (${signaled.map(() => '?').join(',')})` : ''})
       ORDER BY next_retry_at, created_at, id LIMIT 50`,
      [Boolean(this.notes), Boolean(this.options.browserEnabled), ...signaled],
    );
    for (const row of rows) {
      try {
        const [claim] = await this.pool.execute<ResultSetHeader>(
          `UPDATE vm_deletion_reservations
           SET next_retry_at = DATE_ADD(UTC_TIMESTAMP(3), INTERVAL ? MICROSECOND)
           WHERE id = ? AND state = ? AND (? OR next_retry_at IS NULL OR next_retry_at <= UTC_TIMESTAMP(3))`,
          [Math.max(this.intervalMs, 250) * 1000, row.id, row.state, signaled.includes(row.id)],
        );
        if (claim.affectedRows === 0) continue;
        if (row.emulator_type === 'pcjs') {
          const media = await cleanVmServerMedia(this.pool, row.id, this.storage);
          if (media === 'finished')
            await purgeBrowserVmDeletion(this.pool, row.id, this.options.browserMediaRoot);
        } else {
          const vm = vmIdentitySchema.parse({
            emulatorType: row.emulator_type,
            vmName: row.vm_name,
          });
          if (vm.emulatorType === 'virtualbox')
            await this.dispatchVirtualBoxTasks(row.id, vm.vmName);
          const zip = vm.emulatorType !== 'virtualbox' ? this.options.zip : undefined;
          if (zip) {
            await zip.dispatchLocal(row.id);
            const [copies] = await this.pool.execute<(RowDataPacket & { agent_id: string })[]>(
              `SELECT t.agent_id FROM vm_deletion_local_tasks t
               LEFT JOIN local_copy_removals op ON op.id = t.removal_id
               WHERE t.reservation_id = ? AND NOT t.media_only AND t.retired_at IS NULL
                 AND NOT (op.state <=> 'succeeded')`,
              [row.id],
            );
            if (
              row.state !== 'deleting' &&
              copies.some(({ agent_id }) => zip.waitForAgent(agent_id))
            )
              continue;
          }
          if (row.state !== 'deleting') await stageNativeVmArchives(this.pool, vm, row.id);
          if (zip) {
            if (await zip.dispatchArchives(row.id)) {
              this.signaled.add(row.id);
              continue;
            }
            await removeVmRepositoryDirectories(
              this.pool,
              zip.access,
              vm,
              row.id,
              this.log,
              zip.removeDirectory,
            );
          }
          const media = await cleanVmServerMedia(this.pool, row.id, this.storage, this.notes);
          if (media === 'finished') {
            if (zip && (await this.cacheCleanupInProgress(row.id, zip.onlineCacheAgents())))
              continue;
            await purgeNativeVmDeletion(this.pool, vm, row.id, zip?.waitForAgent);
          } else if (zip) this.signaled.add(row.id);
        }

        await this.pool.execute(
          'UPDATE vm_deletion_reservations SET last_error_code = NULL WHERE id = ? AND last_error_code IS NOT NULL',
          [row.id],
        );
      } catch (error) {
        if (
          error instanceof ApiError &&
          [
            'vm_deletion_busy',
            'browser_vm_busy',
            'vm_deletion_cleanup_pending',
            'vm_deletion_state_changed',
          ].includes(error.code)
        )
          continue;
        this.log.error({ err: error, deletionId: row.id }, 'Whole-VM deletion will be retried');
        await this.pool.execute(
          `UPDATE vm_deletion_reservations SET last_error_code = ?,
             next_retry_at = DATE_ADD(UTC_TIMESTAMP(3), INTERVAL 60 SECOND)
           WHERE id = ? AND completed_at IS NULL`,
          [error instanceof ApiError ? error.code : 'vm_deletion_cleanup_failed', row.id],
        );
      }
    }
  }

  private async cacheCleanupInProgress(id: string, online: string[]): Promise<boolean> {
    if (!online.length) return false;
    const [rows] = await this.pool.execute<RowDataPacket[]>(
      `SELECT 1 FROM agent_archive_cache_cleanup t
       JOIN vm_deletion_reservations d ON d.id = t.reservation_id
       WHERE t.reservation_id = ? AND t.confirmed_at IS NULL AND t.retired_at IS NULL AND t.last_error IS NULL
         AND d.created_at > UTC_TIMESTAMP(3) - INTERVAL 15 SECOND
         AND t.agent_id IN (${online.map(() => '?').join(',')}) LIMIT 1`,
      [id, ...online],
    );
    return rows.length !== 0;
  }

  private async dispatchVirtualBoxTasks(id: string, vmName: string): Promise<void> {
    const [tasks] = await this.pool.execute<
      (RowDataPacket & {
        id: string;
        agent_id: string;
        machine_uuid: string;
        machine_name: string;
        requested_by_user_id: string | null;
        retried: number;
      })[]
    >(
      `SELECT t.id, t.agent_id, t.machine_uuid, t.machine_name, d.requested_by_user_id,
         op.id IS NOT NULL AS retried
       FROM vm_deletion_virtualbox_tasks t
       JOIN vm_deletion_reservations d ON d.id = t.reservation_id
       LEFT JOIN virtualbox_operations op ON op.id = (SELECT previous.id FROM virtualbox_operations previous
         WHERE previous.deletion_task_id = t.id ORDER BY previous.created_at DESC, previous.id DESC LIMIT 1)
       WHERE t.reservation_id = ? AND t.removal_confirmed_at IS NULL AND t.retired_at IS NULL
         AND (op.id IS NULL OR (op.state = 'failed' AND op.error_code IN
             ('vm_running', 'operation_in_progress', 'agent_busy', 'virtualbox_storage_unverified',
              'machine_not_powered_off', 'machine_inaccessible') AND op.finished_at < UTC_TIMESTAMP(3) - INTERVAL 30 SECOND))
       ORDER BY t.id LIMIT 25`,
      [id],
    );
    for (const task of tasks) {
      try {
        await this.options.virtualbox?.deleteOwnedMachine(
          { emulatorType: 'virtualbox', vmName },
          {
            id: task.id,
            agentId: task.agent_id,
            uuid: task.machine_uuid,
            name: task.machine_name,
            retry: Boolean(task.retried),
          },
          task.requested_by_user_id,
        );
      } catch (error) {
        if (
          error instanceof ApiError &&
          [
            'agent_offline',
            'operation_in_progress',
            'agent_cannot_verify_virtualbox_storage',
          ].includes(error.code)
        )
          continue;
        throw error;
      }
    }
  }
}
