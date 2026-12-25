import { randomUUID } from 'node:crypto';
import {
  CLONE_REFUSAL_TEXT,
  archiveObjectKey,
  vmNameKey,
  type CloneOptionsResponse,
  type CloneVersionRefusal,
  type CloneVmRequest,
  type RegistrationOperation,
  type VmIdentity,
} from '@emucat/contracts';
import type { FastifyBaseLogger } from 'fastify';
import type { Pool, PoolConnection, RowDataPacket } from 'mysql2/promise';
import { lockUsableVersion, NOT_DELETED } from '../cleanup/version-deletions.js';
import { ApiError } from '../errors.js';
import { managedPackage } from '../managed-86box.js';
import type { RegistrationCoordinator } from '../registration/coordinator.js';
import type { ServerCloneRunner } from './server-runner.js';

const refuse = (code: CloneVersionRefusal) => new ApiError(409, code, CLONE_REFUSAL_TEXT[code]);

function isDuplicateEntry(error: unknown): boolean {
  return (error as { code?: string }).code === 'ER_DUP_ENTRY';
}

/** Which unique key a duplicate entry hit, from MariaDB's message. */
function duplicateKey(error: unknown): string {
  return (error as { sqlMessage?: string }).sqlMessage ?? '';
}

interface SourceVersion {
  id: string;
  kind: 'master' | 'snapshot';
  vmName: string;
  repositoryId: string;
  repositoryEnabled: boolean;
  archiveKey: string;
  archiveSha256: string;
  archiveSizeBytes: number;
  manifestSha256: string | null;
  snapshotName: string | null;
  title: string | null;
  deleted: boolean;
}

/**
 * Cloning one version of a VM into a new, independent VM (decision 0052). This only validates, reserves and
 * queues: the clone is a registration operation (`mode = 'clone'`) of the new VM with no agent, performed by the
 * server itself (decision 0055, {@link ServerCloneRunner}) and committed by the registration coordinator, so its
 * history, cancellation and recovery are those of every registration. Nothing about the source is changed, locked for longer than the request, or deleted.
 */
export class CloneCoordinator {
  constructor(
    private readonly pool: Pool,
    private readonly runner: ServerCloneRunner,
    private readonly registrations: RegistrationCoordinator,
    private readonly log: FastifyBaseLogger,
    private readonly emulatorLibraryEnabled: boolean,
  ) {}

  private async sourceVersion(
    executor: Pool | PoolConnection,
    vm: VmIdentity,
    versionId: string,
    lock: boolean,
  ): Promise<SourceVersion> {
    // Scoped to the VM: a version of another VM is simply not found.
    const [rows] = await executor.execute<RowDataPacket[]>(
      `SELECT version.id, version.kind, version.vm_name, version.repository_id, version.archive_key,
              version.archive_sha256, version.archive_size_bytes, version.snapshot_name, version.title,
              r.enabled AS repository_enabled, reg.manifest_sha256,
              NOT (${NOT_DELETED('version')}) AS deleted
       FROM vm_versions AS version
       JOIN repositories AS r ON r.id = version.repository_id
       LEFT JOIN registration_operations AS reg ON reg.version_id = version.id
       WHERE version.id = ? AND version.emulator_type = ? AND version.vm_name = ?${lock ? ' LOCK IN SHARE MODE' : ''}`,
      [versionId, vm.emulatorType, vm.vmName],
    );
    const row = rows[0];
    if (!row) throw new ApiError(404, 'version_not_found', 'Version not found');
    return {
      id: row.id as string,
      kind: row.kind as 'master' | 'snapshot',
      vmName: row.vm_name as string,
      repositoryId: row.repository_id as string,
      repositoryEnabled: Boolean(row.repository_enabled),
      archiveKey: row.archive_key as string,
      archiveSha256: row.archive_sha256 as string,
      archiveSizeBytes: Number(row.archive_size_bytes),
      manifestSha256: (row.manifest_sha256 as string | null) ?? null,
      snapshotName: (row.snapshot_name as string | null) ?? null,
      title: (row.title as string | null) ?? null,
      deleted: Boolean(Number(row.deleted)),
    };
  }

  /** What the dialog shows: the source, whether it can be cloned, and which agents could do it. */
  async options(vm: VmIdentity, versionId: string): Promise<CloneOptionsResponse> {
    const source = await this.sourceVersion(this.pool, vm, versionId, false);
    let refusal: CloneVersionRefusal | null = null;
    if (source.deleted) refusal = 'version_deleted';
    else if (!source.repositoryEnabled) refusal = 'repository_disabled';
    else {
      const [remasters] = await this.pool.execute<RowDataPacket[]>(
        `SELECT 1 FROM vm_remaster_operations
         WHERE emulator_type = ? AND vm_name = ? AND active_marker = 1`,
        [vm.emulatorType, source.vmName],
      );
      if (remasters.length > 0) refusal = 'remaster_in_progress';
    }

    if (refusal === null && !this.runner.configured) refusal = 'server_repository_unavailable';
    return {
      source: {
        emulatorType: vm.emulatorType,
        vmName: source.vmName,
        versionId: source.id,
        kind: source.kind,
        snapshotName: source.snapshotName,
        title: source.title,
        archiveSizeBytes: source.archiveSizeBytes,
      },
      refusal,
      performedBy: 'server',
      agents: [],
    };
  }

  /**
   * Validates, reserves the destination and dispatches. A repeated request ID returns the clone it already started,
   * whatever happened since; the same ID for anything else is refused.
   */
  async create(
    vm: VmIdentity,
    versionId: string,
    input: CloneVmRequest,
    userId: string,
    archiveSha256?: string,
    tested?: { workspaceId: string; agentId: string },
  ): Promise<RegistrationOperation> {
    const targetPackageId = input.targetPackageId;
    if (targetPackageId && (!this.emulatorLibraryEnabled || vm.emulatorType !== '86box')) {
      throw new ApiError(
        409,
        'clone_to_emulator_version_unavailable',
        'Cloning to an emulator version is available only for managed 86Box VMs.',
      );
    }
    const repeated = await this.byRequest(input.requestId);
    if (repeated)
      return this.sameRequest(repeated, vm, versionId, input, tested?.workspaceId, archiveSha256);

    const target = input.vmName;
    if (vmNameKey(target) === vmNameKey(vm.vmName)) {
      throw new ApiError(409, 'vm_already_registered', 'A clone needs a name of its own.');
    }
    if (!tested && !this.runner.configured) throw refuse('server_repository_unavailable');

    const operationId = randomUUID();
    const newVersionId = randomUUID();
    const archiveKey = archiveObjectKey(
      { emulatorType: vm.emulatorType, vmName: target },
      newVersionId,
    );
    const connection = await this.pool.getConnection();
    try {
      await connection.beginTransaction();
      if (tested) {
        const [agents] = await connection.execute<RowDataPacket[]>(
          'SELECT id FROM agents WHERE id = ? AND paired_at IS NOT NULL AND revoked_at IS NULL FOR UPDATE',
          [tested.agentId],
        );
        if (!agents.length)
          throw new ApiError(409, 'agent_revoked', 'The assigned Dry Run Agent is not available.');
      }
      // Before any row a deletion reads (decision 0041): either the deletion sees this clone, or this sees it.
      await lockUsableVersion(connection, versionId);
      const source = await this.sourceVersion(connection, vm, versionId, true);
      if (archiveSha256 && source.archiveSha256 !== archiveSha256) {
        throw new ApiError(
          409,
          'dry_run_archive_changed',
          'The exact archive tested by this Dry Run is no longer available.',
        );
      }
      const [sourceVms] = await connection.execute<RowDataPacket[]>(
        "SELECT emulator_package_id FROM virtual_machines WHERE execution_model = 'native' AND emulator_type = ? AND vm_name = ? LOCK IN SHARE MODE",
        [vm.emulatorType, source.vmName],
      );
      const sourcePackageId = sourceVms[0]?.emulator_package_id as string | null | undefined;
      if (source.deleted) throw refuse('version_deleted');
      if (!source.repositoryEnabled) throw refuse('repository_disabled');
      if (targetPackageId) {
        if (!sourcePackageId) {
          throw new ApiError(
            409,
            'clone_to_emulator_version_unavailable',
            'Bind this 86Box VM to a managed package before selecting a different package.',
          );
        }
        if (sourcePackageId === targetPackageId) {
          throw new ApiError(
            409,
            'clone_target_package_unchanged',
            'Select a different package, or use Clone VM to keep the current package.',
          );
        }
        // Package deletion uses this same lock before checking active registration reservations.
        await managedPackage(connection, targetPackageId, tested?.agentId, true);
      }
      if (tested) {
        const [ready] = await connection.execute<RowDataPacket[]>(
          `SELECT 1 FROM vm_workspaces w JOIN vm_sessions s ON s.id = w.session_id
           JOIN agent_repositories ar ON ar.agent_id = w.agent_id AND ar.repository_id = ?
           WHERE w.id = ? AND w.agent_id = ? AND w.emulator_type = '86box' AND w.vm_name = ?
             AND w.base_version_id = ? AND w.dry_run_package_id = ?
             AND w.purpose = 'dry_run' AND w.state = 'publishing' AND w.dry_run_clone_tested
             AND w.dry_run_completion_id = ? AND s.execution_state IN ('stopped', 'exited', 'failed')
           LIMIT 1 FOR UPDATE`,
          [
            source.repositoryId,
            tested.workspaceId,
            tested.agentId,
            source.vmName,
            source.id,
            targetPackageId ?? null,
            input.requestId,
          ],
        );
        if (!ready.length)
          throw new ApiError(
            409,
            'dry_run_unavailable',
            'The stopped test copy or its repository grant is unavailable.',
          );
      }

      // The destination: no VM of this emulator with this name, ignoring case as the collation does, and no
      // operation creating one. The unique active-VM key on the operation makes the second guarantee hold for
      // concurrent requests too, and the commit's insert makes a late collision fail rather than overwrite.
      const [existing] = await connection.execute<RowDataPacket[]>(
        "SELECT vm_name FROM virtual_machines WHERE execution_model = 'native' AND emulator_type = ? AND vm_name = ?",
        [vm.emulatorType, target],
      );
      if (existing[0]) {
        throw new ApiError(
          409,
          'vm_already_registered',
          `A ${vm.emulatorType} VM named ${existing[0].vm_name as string} already exists. Names ignore case.`,
        );
      }

      try {
        await connection.execute(
          `INSERT INTO registration_operations
             (id, agent_id, repository_id, requested_by_user_id, request_id, emulator_type, vm_name, mode,
              version_id, archive_key, clone_source_vm_name, clone_source_version_id,
              clone_source_archive_key, clone_source_archive_sha256, clone_source_archive_size_bytes,
              clone_source_manifest_sha256, emulator_package_id, clone_to_emulator_version, clone_workspace_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'clone', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            operationId,
            tested?.agentId ?? null,
            source.repositoryId,
            userId,
            input.requestId,
            vm.emulatorType,
            target,
            newVersionId,
            archiveKey,
            source.vmName,
            source.id,
            source.archiveKey,
            source.archiveSha256,
            source.archiveSizeBytes,
            source.manifestSha256,
            targetPackageId ?? sourcePackageId ?? null,
            Boolean(targetPackageId),
            tested?.workspaceId ?? null,
          ],
        );
      } catch (error) {
        if (isDuplicateEntry(error)) {
          const key = duplicateKey(error);
          if (key.includes('uq_registration_request')) {
            throw new ApiError(409, 'request_id_reused', 'This request ID was already used.');
          }
          if (key.includes('uq_registration_active_vm')) {
            throw new ApiError(
              409,
              'registration_in_progress',
              'A VM with this name is being created right now.',
            );
          }
          if (key.includes('active_agent')) {
            throw new ApiError(
              409,
              'agent_busy',
              'Finish the Agent’s active operation, then retry.',
            );
          }
        }
        throw error;
      }
      await connection.commit();
    } catch (error) {
      await connection.rollback();
      // Two identical requests at once: the loser finds the winner's clone.
      if (error instanceof ApiError && error.code === 'request_id_reused') {
        const winner = await this.byRequest(input.requestId);
        if (winner)
          return this.sameRequest(winner, vm, versionId, input, tested?.workspaceId, archiveSha256);
      }
      throw error;
    } finally {
      connection.release();
    }

    this.log.info({ operationId, source: vm.vmName, versionId, target }, 'Clone requested');
    // Queued in the database first: a restart before it runs starts it then.
    if (tested) await this.registrations.dispatchTestedClone(operationId, tested.agentId);
    else this.runner.enqueue(operationId);
    return this.require(operationId);
  }

  private async byRequest(requestId: string): Promise<RowDataPacket | null> {
    const [rows] = await this.pool.execute<RowDataPacket[]>(
      `SELECT id, mode, agent_id, emulator_type, vm_name, clone_source_vm_name, clone_source_version_id,
              emulator_package_id, clone_to_emulator_version, clone_workspace_id, clone_source_archive_sha256
       FROM registration_operations WHERE request_id = ?`,
      [requestId],
    );
    return rows[0] ?? null;
  }

  private async sameRequest(
    row: RowDataPacket,
    vm: VmIdentity,
    versionId: string,
    input: CloneVmRequest,
    workspaceId?: string,
    archiveSha256?: string,
  ): Promise<RegistrationOperation> {
    if (
      row.mode !== 'clone' ||
      row.emulator_type !== vm.emulatorType ||
      row.clone_workspace_id !== (workspaceId ?? null) ||
      (archiveSha256 !== undefined && row.clone_source_archive_sha256 !== archiveSha256) ||
      (row.clone_to_emulator_version ? row.emulator_package_id : undefined) !==
        input.targetPackageId ||
      row.clone_source_version_id !== versionId ||
      vmNameKey(row.clone_source_vm_name as string) !== vmNameKey(vm.vmName) ||
      vmNameKey(row.vm_name as string) !== vmNameKey(input.vmName)
    ) {
      throw new ApiError(409, 'request_id_reused', 'This request ID was used for something else.');
    }
    return this.require(row.id as string);
  }

  private async require(operationId: string): Promise<RegistrationOperation> {
    const operation = await this.registrations.get(operationId);
    if (!operation) throw new Error(`Clone ${operationId} disappeared`);
    return operation;
  }
}
