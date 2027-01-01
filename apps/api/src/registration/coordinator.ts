import { randomUUID } from 'node:crypto';
import {
  SNAPSHOT_INELIGIBLE_TEXT,
  archiveFormatFor,
  archiveObjectKey,
  encodeRegistrationCursor,
  formatSnapshotName,
  isRegistrationCommitted,
  isRegistrationTerminal,
  isRetryableCleanup,
  registrationRecovery,
  VM_OPERATION_LIST_LIMIT,
  VM_OPERATION_OWN_MODES,
  VM_OPERATION_RETENTION_HOURS,
  type CloneRequestPayload,
  type CreateRegistrationRequest,
  type RegistrationAckPayload,
  type RegistrationCleanupPayload,
  type RegistrationErrorPayload,
  type RegistrationListQuery,
  type RegistrationListResponse,
  type RegistrationOperation,
  type RegistrationProgressPayload,
  type RegistrationRequestPayload,
  type CloneTestedRequestPayload,
  type RegistrationResultPayload,
  type RegistrationState,
  type RegistrationSyncPayload,
  type RepositoryHealthResultPayload,
  type ServerMessage,
  type SnapshotIneligibleReason,
  type VirtualBoxRegistrationRequestPayload,
  type VirtualBoxRegistrationResultPayload,
  type VmIdentity,
  type VmOperationListResponse,
} from '@emucat/contracts';
import type { FastifyBaseLogger } from 'fastify';
import type { Pool, PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import type { DiscoveryRecord } from '../agents/discovery.js';
import { lockUsableVersion } from '../cleanup/version-deletions.js';
import { ApiError } from '../errors.js';
import { vmNotDeleting } from '../cleanup/vm-deletion-reservations.js';
import { commitCloneIn } from '../clones/commit.js';
import { managedPackage } from '../managed-86box.js';
import { commitMigrationIn, guardMigration } from '../workspaces/version-migration.js';
import { filesystemOnly } from '../virtualbox/policy.js';
import { recordHealthResult } from './repositories.js';

/** What the coordinator needs from the hub, which owns the sockets. */
export interface AgentLink {
  box86Mode?(agentId: string): 'managed' | 'external' | undefined;
  validatesBox86PersistentMedia(agentId: string): boolean;
  isOnline(agentId: string): boolean;
  isRegistrationCapable(agentId: string): boolean;
  /** Whether this connection's agent said it can create snapshots. */
  isSnapshotCapable(agentId: string): boolean;
  /** Whether this connection's agent said it can export and run VirtualBox machines (decision 0045). */
  isVirtualBoxCapable(agentId: string): boolean;
  /** Whether this connection's agent said it can clone versions into new VMs (decision 0052). */
  isCloneCapable?(agentId: string): boolean;
  isDryRunMigrationCapable?(agentId: string): boolean;
  activeConnectionId(agentId: string): string | null;
  latestDiscovery(agentId: string): DiscoveryRecord | null;
  send(agentId: string, message: Pick<ServerMessage, 'type' | 'payload'>): boolean;
}

export interface RegistrationPolicy {
  /** A discovery older than this says too little about the disk to act on. */
  discoveryMaxAgeMs: number;
  healthCheckTimeoutMs: number;
}

export const DEFAULT_REGISTRATION_POLICY: RegistrationPolicy = {
  discoveryMaxAgeMs: 15 * 60 * 1000,
  healthCheckTimeoutMs: 120_000,
};

interface OperationRow extends RowDataPacket {
  emulator_package_id: string | null;
  id: string;
  /** Null for a clone the server performs itself (decision 0055). */
  agent_id: string | null;
  agent_name: string | null;
  agent_revoked_at: Date | null;
  repository_id: string;
  repository_name: string;
  requested_by_user_id: string | null;
  requested_by_display_name: string | null;
  emulator_type: RegistrationOperation['emulatorType'];
  vm_name: string;
  virtualbox_uuid: string | null;
  mode: RegistrationOperation['mode'];
  state: RegistrationState;
  version_id: string;
  parent_version_id: string | null;
  snapshot_name: string | null;
  workspace_id: string | null;
  request_id: string | null;
  import_size_bytes: number | string | null;
  import_sha256: string | null;
  import_source_name: string | null;
  clone_source_vm_name: string | null;
  clone_source_version_id: string | null;
  clone_source_archive_key: string | null;
  clone_source_archive_sha256: string | null;
  clone_source_archive_size_bytes: number | string | null;
  clone_source_manifest_sha256: string | null;
  clone_workspace_id: string | null;
  dry_run_migration_workspace_id: string | null;
  migration_source_version_id: string | null;
  archive_key: string;
  progress_done_bytes: number | string | null;
  progress_total_bytes: number | string | null;
  archive_size_bytes: number | string | null;
  archive_sha256: string | null;
  manifest_version: number | null;
  manifest_sha256: string | null;
  file_count: number | string | null;
  total_uncompressed_bytes: number | string | null;
  local_copy: RegistrationOperation['localCopy'];
  error_code: string | null;
  error_message: string | null;
  cancel_requested_at: Date | null;
  committed_at: Date | null;
  finished_at: Date | null;
  acknowledged_at: Date | null;
  acknowledged_by_display_name: string | null;
  parent_snapshot_name: string | null;
  version_deletion: 'deleting' | 'deleted' | null;
  created_at: Date;
  updated_at: Date;
}

const OPERATION_QUERY = `
  SELECT op.id, op.agent_id, a.name AS agent_name, a.revoked_at AS agent_revoked_at,
         op.repository_id, r.name AS repository_name,
         op.requested_by_user_id, u.display_name AS requested_by_display_name,
         op.emulator_type, op.vm_name, op.virtualbox_uuid, op.mode, op.state, op.version_id, op.emulator_package_id,
         op.archive_key,
         op.parent_version_id, op.snapshot_name, op.workspace_id, op.request_id,
         op.import_size_bytes, op.import_sha256, op.import_source_name,
         op.clone_source_vm_name, op.clone_source_version_id, op.clone_source_archive_key,
         op.clone_source_archive_sha256, op.clone_source_archive_size_bytes,
         op.clone_source_manifest_sha256, op.clone_workspace_id, op.dry_run_migration_workspace_id,
         migration.base_version_id AS migration_source_version_id,
         op.progress_done_bytes, op.progress_total_bytes,
         op.archive_size_bytes, op.archive_sha256, op.manifest_version, op.manifest_sha256,
         op.file_count, op.total_uncompressed_bytes, op.local_copy,
         op.error_code, op.error_message, op.cancel_requested_at,
         op.committed_at, op.finished_at, op.created_at, op.updated_at,
         op.acknowledged_at, ack.display_name AS acknowledged_by_display_name,
         parent.snapshot_name AS parent_snapshot_name, deletion.state AS version_deletion
  FROM registration_operations AS op
  LEFT JOIN agents AS a ON a.id = op.agent_id
  JOIN repositories AS r ON r.id = op.repository_id
  LEFT JOIN users AS u ON u.id = op.requested_by_user_id
  LEFT JOIN users AS ack ON ack.id = op.acknowledged_by_user_id
  LEFT JOIN vm_versions AS parent ON parent.id = op.parent_version_id
  LEFT JOIN vm_workspaces AS migration ON migration.id = op.dry_run_migration_workspace_id
  LEFT JOIN vm_version_deletions AS deletion ON deletion.version_id = op.version_id`;

const ACTIVE_STATES = [
  'queued',
  'validating',
  'archiving',
  'uploading',
  'verifying',
  'committing',
  'cleaning_local',
] as const;

/** The states from which an agent's report of progress at each stage is believed. */
const STAGE_ALLOWED_FROM: Record<
  RegistrationProgressPayload['stage'],
  readonly RegistrationState[]
> = {
  validating: ['queued', 'validating'],
  archiving: ['queued', 'validating', 'archiving'],
  // Back and forth, since a failed verification is retried by uploading again.
  uploading: ['queued', 'validating', 'archiving', 'uploading', 'verifying'],
  verifying: ['uploading', 'verifying'],
  cleaning_local: ['cleaning_local'],
};

const toNumber = (value: number | string | null): number | null =>
  value === null ? null : Number(value);

function toOperation(row: OperationRow, online: boolean): RegistrationOperation {
  const format = archiveFormatFor(row.emulator_type);
  // An OVA has no EmuCat manifest, so its size and hash are all there is (decision 0045).
  const hasArchive =
    row.archive_sha256 !== null && (format === 'ova' || row.manifest_sha256 !== null);
  const optional = (value: number | string | null) => (value === null ? null : Number(value));
  const performedBy = row.agent_id === null ? 'server' : 'agent';
  return {
    id: row.id,
    agentId: row.agent_id,
    agentName: row.agent_name,
    agentOnline: online,
    performedBy,
    repositoryId: row.repository_id,
    repositoryName: row.repository_name,
    emulatorType: row.emulator_type,
    vmName: row.vm_name,
    mode: row.mode,
    state: row.state,
    versionId: row.version_id,
    parentVersionId: row.parent_version_id,
    snapshotName: row.snapshot_name,
    workspaceId: row.workspace_id,
    archiveKey: row.archive_key,
    progress: {
      doneBytes: toNumber(row.progress_done_bytes),
      totalBytes: toNumber(row.progress_total_bytes),
    },
    archive: hasArchive
      ? {
          format,
          sizeBytes: Number(row.archive_size_bytes),
          sha256: row.archive_sha256 as string,
          manifestVersion: optional(row.manifest_version),
          manifestSha256: row.manifest_sha256,
          fileCount: optional(row.file_count),
          totalUncompressedBytes: optional(row.total_uncompressed_bytes),
          verifiedBy: performedBy,
        }
      : null,
    virtualboxUuid: row.virtualbox_uuid,
    localCopy: row.local_copy,
    error: row.error_code ? { code: row.error_code, message: row.error_message ?? '' } : null,
    recovery: row.error_code ? registrationRecovery(row.error_code) : null,
    cancelRequested: row.cancel_requested_at !== null,
    requestedByDisplayName: row.requested_by_display_name,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    committedAt: row.committed_at?.toISOString() ?? null,
    finishedAt: row.finished_at?.toISOString() ?? null,
    acknowledgedAt: row.acknowledged_at?.toISOString() ?? null,
    acknowledgedByDisplayName: row.acknowledged_by_display_name,
    parentSnapshotName: row.parent_snapshot_name,
    versionDeletion: row.version_deletion,
    cloneSource:
      row.clone_source_vm_name && row.clone_source_version_id
        ? { vmName: row.clone_source_vm_name, versionId: row.clone_source_version_id }
        : null,
  };
}

function isDuplicateEntry(error: unknown): boolean {
  return (error as { code?: string }).code === 'ER_DUP_ENTRY';
}

type RequestMessage =
  | { type: 'server.registration_request'; payload: RegistrationRequestPayload }
  | {
      type: 'server.virtualbox_registration_request';
      payload: VirtualBoxRegistrationRequestPayload;
    }
  | { type: 'server.clone_request'; payload: CloneRequestPayload }
  | { type: 'server.clone_tested_request'; payload: CloneTestedRequestPayload };

/** The columns of a clone that go to its agent. Absent on every other mode's rows. */
type CloneColumns = Partial<
  Pick<
    OperationRow,
    | 'clone_source_vm_name'
    | 'clone_source_version_id'
    | 'clone_source_archive_key'
    | 'clone_source_archive_sha256'
    | 'clone_source_archive_size_bytes'
    | 'clone_source_manifest_sha256'
    | 'clone_workspace_id'
    | 'dry_run_migration_workspace_id'
    | 'migration_source_version_id'
  >
>;

/**
 * A clone's command (decision 0052): the source version's archive, which the agent verifies against what was
 * registered, and the new VM's identities. Both keys are derived again by the agent, which refuses any other.
 */
export function cloneRequestFor(
  row: Pick<
    OperationRow,
    'id' | 'emulator_type' | 'vm_name' | 'repository_id' | 'version_id' | 'archive_key'
  > &
    CloneColumns,
): { type: 'server.clone_request'; payload: CloneRequestPayload } {
  return {
    type: 'server.clone_request',
    payload: {
      operationId: row.id,
      emulatorType: row.emulator_type,
      repositoryId: row.repository_id,
      source: {
        vmName: row.clone_source_vm_name ?? '',
        versionId: row.clone_source_version_id ?? '',
        archiveKey: row.clone_source_archive_key ?? '',
        archiveSizeBytes: Number(row.clone_source_archive_size_bytes),
        archiveSha256: row.clone_source_archive_sha256 ?? '',
        manifestSha256: row.clone_source_manifest_sha256 ?? null,
      },
      target: { vmName: row.vm_name, versionId: row.version_id, archiveKey: row.archive_key },
    },
  };
}

/**
 * What goes to the agent for an operation, from its row. Snapshot fields only when there are any. A VirtualBox
 * operation is its own command, naming the machine by UUID, since it reads no directory (decision 0045).
 */
function requestFor(
  row: Pick<
    OperationRow,
    | 'id'
    | 'emulator_type'
    | 'vm_name'
    | 'virtualbox_uuid'
    | 'mode'
    | 'repository_id'
    | 'version_id'
    | 'archive_key'
    | 'parent_version_id'
    | 'workspace_id'
  > &
    CloneColumns,
): RequestMessage {
  const testedWorkspace = row.clone_workspace_id ?? row.dry_run_migration_workspace_id;
  if (testedWorkspace) {
    const sourceName = row.dry_run_migration_workspace_id ? row.vm_name : row.clone_source_vm_name;
    const sourceVersion = row.dry_run_migration_workspace_id
      ? row.migration_source_version_id
      : row.clone_source_version_id;
    if (!sourceName || !sourceVersion || row.emulator_type !== '86box') {
      throw new Error('A tested-state clone requires a Dry Run source');
    }
    return {
      type: 'server.clone_tested_request',
      payload: {
        registration: {
          operationId: row.id,
          emulatorType: '86box',
          vmName: row.vm_name,
          mode: 'copy',
          repositoryId: row.repository_id,
          versionId: row.version_id,
          archiveKey: row.archive_key,
        },
        source: {
          workspaceId: testedWorkspace,
          vmName: sourceName,
          versionId: sourceVersion,
          ...(row.dry_run_migration_workspace_id ? { applyMigration: true as const } : {}),
        },
      },
    };
  }
  // Before the emulator: a clone of any type is the same command, and reads no machine and no directory.
  if (row.mode === 'clone') return cloneRequestFor(row);
  if (row.emulator_type === 'virtualbox') {
    return {
      type: 'server.virtualbox_registration_request',
      payload: {
        operationId: row.id,
        vmName: row.vm_name,
        machineUuid: row.virtualbox_uuid ?? '',
        repositoryId: row.repository_id,
        versionId: row.version_id,
        archiveKey: row.archive_key,
      },
    };
  }
  // Unreachable: an import is always a VirtualBox VM's, and never sent to an agent (decision 0049).
  if (row.mode === 'import') throw new Error('An OVA import is never sent to an agent');
  return {
    type: 'server.registration_request',
    payload: {
      operationId: row.id,
      emulatorType: filesystemOnly(row.emulator_type),
      vmName: row.vm_name,
      // A remaster is a copy to the agent: it exports and keeps its copy. Only the commit differs (decision 0048).
      mode: row.mode === 'remaster' ? 'copy' : row.mode,
      repositoryId: row.repository_id,
      versionId: row.version_id,
      archiveKey: row.archive_key,
      ...(row.parent_version_id ? { parentVersionId: row.parent_version_id } : {}),
      ...(row.workspace_id ? { workspaceId: row.workspace_id } : {}),
    },
  };
}

/** What the agent verified about the archive, whichever kind it is. */
interface VerifiedArchive {
  operationId: string;
  versionId: string;
  archiveKey: string;
  archiveSizeBytes: number;
  archiveSha256: string;
  manifest: {
    manifestVersion: number;
    manifestSha256: string;
    fileCount: number;
    totalUncompressedBytes: number;
  } | null;
}

const refuseSnapshot = (reason: SnapshotIneligibleReason, status = 409) =>
  new ApiError(status, reason, SNAPSHOT_INELIGIBLE_TEXT[reason]);

export interface SnapshotInput {
  agentId: string;
  parentVersionId: string;
  requestId: string;
  /** Preserve this Remote Snapshot working copy, rather than the persistent local VM. */
  workspaceId?: string | undefined;
  /** The new snapshot's title and description, already normalized (decision 0048). */
  title?: string | null | undefined;
  description?: string | null | undefined;
}

const FAILURE_TEXT: Record<string, string> = {
  virtualbox_unavailable: 'The agent no longer says that it can export VirtualBox machines.',
  agent_revoked: 'The agent was revoked before this finished.',
  agent_lost_operation: 'The agent no longer knows about this operation.',
  invalid_result: 'The agent reported a result that does not belong to this operation.',
  duplicate_registration: 'This VM was registered by something else in the meantime.',
  repository_not_authorized: 'This agent is no longer allowed to use this repository.',
  hash_mismatch:
    'The agent reported an archive other than the one it declared when the import began.',
  clone_unavailable: 'The agent no longer says that it can clone VMs. Nothing was created.',
};

/**
 * Registration on the server's side. It holds no state of its own: everything is in
 * `registration_operations`, so a restart loses nothing. Everything an agent reports is checked against
 * that row, and only an operation an administrator created can ever produce a master.
 *
 * All the handlers are idempotent, because an agent repeats a report until it gets an answer.
 */
export class RegistrationCoordinator {
  mediaConfirmations?: import('../box86/media-confirmations.js').MediaConfirmations;

  private readonly healthTimers = new Map<string, NodeJS.Timeout>();
  /** `repositoryId/agentId` of the health checks in progress. Their results are stored when they come. */
  private readonly healthChecks = new Map<string, string>();

  constructor(
    private readonly pool: Pool,
    private readonly link: AgentLink,
    private readonly log: FastifyBaseLogger,
    private readonly policy: RegistrationPolicy = DEFAULT_REGISTRATION_POLICY,
  ) {}

  /**
   * Called when a snapshot of a working copy may have changed state, so that a remote session can move
   * on (decision 0040). A missed call is harmless: the remote sessions' sweep looks again.
   */
  onWorkspaceSnapshot: ((workspaceId: string) => void) | null = null;

  private async notifyWorkspace(operationId: string, migrationOnly = false): Promise<void> {
    if (!this.onWorkspaceSnapshot) return;
    const [rows] = await this.pool.execute<RowDataPacket[]>(
      `SELECT COALESCE(workspace_id, dry_run_migration_workspace_id) AS workspace_id
       FROM registration_operations WHERE id = ?
         AND (NOT ? OR dry_run_migration_workspace_id IS NOT NULL)`,
      [operationId, migrationOnly],
    );
    const workspaceId = rows[0]?.workspace_id as string | null | undefined;
    if (workspaceId) this.onWorkspaceSnapshot(workspaceId);
  }

  /**
   * Called once a VirtualBox master is committed, so that the agent starts watching its machine at once. A missed
   * call is harmless: the next welcome sends the whole list again.
   */
  onVirtualBoxRegistered: ((agentId: string) => void) | null = null;
  on86BoxPublished: ((versionId: string, cloneCfgSha256?: string) => void) | null = null;

  private async notifyVirtualBox(operationId: string): Promise<void> {
    if (!this.onVirtualBoxRegistered) return;
    const [rows] = await this.pool.execute<RowDataPacket[]>(
      `SELECT agent_id FROM registration_operations
       WHERE id = ? AND emulator_type = 'virtualbox' AND mode NOT IN ('import', 'clone')`,
      [operationId],
    );
    const agentId = rows[0]?.agent_id as string | undefined;
    if (agentId) this.onVirtualBoxRegistered(agentId);
  }

  /** Commits remasters (decision 0048). Without it, a remaster's registration is refused at its commit. */
  remasters: import('../versions/remaster.js').RemasterCommitter | null = null;

  /** Stops a clone the server performs itself (decision 0055), once its cancellation is recorded. */
  onServerCancel: ((operationId: string) => void) | null = null;

  private onlineOf(row: Pick<OperationRow, 'agent_id'>): boolean {
    return row.agent_id !== null && this.link.isOnline(row.agent_id);
  }

  /**
   * Progress of an operation the server performs itself. Like an agent's report, it only moves forward from the
   * states the stage allows, so a cancellation recorded meanwhile is never overwritten.
   */
  async serverProgress(
    operationId: string,
    stage: RegistrationProgressPayload['stage'],
    doneBytes: number | null,
    totalBytes: number | null,
  ): Promise<boolean> {
    const allowed = STAGE_ALLOWED_FROM[stage];
    const placeholders = allowed.map(() => '?').join(', ');
    const [result] = await this.pool.execute<ResultSetHeader>(
      `UPDATE registration_operations
       SET state = ?, progress_done_bytes = ?, progress_total_bytes = ?
       WHERE id = ? AND agent_id IS NULL AND cancel_requested_at IS NULL AND state IN (${placeholders})`,
      [stage, doneBytes, totalBytes, operationId, ...allowed],
    );
    return result.affectedRows > 0;
  }

  /** Ends an operation the server performs itself with a failure. One already ended keeps its outcome. */
  async serverFailed(operationId: string, code: string, message: string): Promise<void> {
    const [result] = await this.pool.execute<ResultSetHeader>(
      `UPDATE registration_operations
       SET state = IF(cancel_requested_at IS NULL AND ? <> 'cancelled', 'failed', 'cancelled'),
           error_code = IF(cancel_requested_at IS NULL, ?, 'cancelled'),
           error_message = IF(cancel_requested_at IS NULL, ?, 'Cancelled by an administrator.'),
           finished_at = UTC_TIMESTAMP(3), progress_done_bytes = NULL, progress_total_bytes = NULL
       WHERE id = ? AND agent_id IS NULL AND state NOT IN ('succeeded', 'failed', 'cancelled',
         'partial_success', 'committing')`,
      [code, code, message, operationId],
    );
    if (result.affectedRows > 0) await this.showMediaBlock(operationId, null, code, message);
  }

  private async showMediaBlock(
    operationId: string,
    agentId: string | null,
    code: string,
    message: string,
  ): Promise<void> {
    if (code !== 'source_media_invalid') return;
    await this.mediaConfirmations
      ?.showBlock(operationId, agentId, message)
      .catch((error: unknown) =>
        this.log.warn(
          { err: error, operationId },
          'Cannot show the blocking 86Box media diagnostics',
        ),
      );
  }

  /**
   * The server's own clone, published and verified: the same commit an agent's verified result gets, through the
   * same checks of identities. `false` when it was refused (cancelled meanwhile, or the name was taken), in which
   * case the caller removes the object it published.
   */
  async commitServerClone(
    payload: VerifiedArchive,
    cloneCfgSha256?: string,
  ): Promise<RegistrationAckPayload> {
    const [rows] = await this.pool.execute<OperationRow[]>(
      `${OPERATION_QUERY} WHERE op.id = ? AND op.agent_id IS NULL AND op.mode = 'clone'`,
      [payload.operationId],
    );
    const row = rows[0] ?? null;
    if (!row) return { operationId: payload.operationId, outcome: 'rejected' };
    if (row.cancel_requested_at && !isRegistrationTerminal(row.state)) {
      await this.serverFailed(payload.operationId, 'cancelled', 'Cancelled by an administrator.');
      return { operationId: payload.operationId, outcome: 'rejected', deletePublished: true };
    }
    return this.verifiedOutcome('server', payload, row, cloneCfgSha256);
  }

  close(): void {
    for (const timer of this.healthTimers.values()) clearTimeout(timer);
    this.healthTimers.clear();
  }

  /** Sends a queued operation's request, once its row exists. Undelivered, it goes out at the next welcome. */
  async dispatchOperation(agentId: string, operationId: string): Promise<void> {
    const row = await this.rowFor(agentId, operationId);
    // An import is driven by the agent's command line over HTTP: there is nothing to send (decision 0049).
    if (row?.state !== 'queued' || row.mode === 'import') return;
    if (row.emulator_type === '86box' && !this.link.validatesBox86PersistentMedia(agentId)) {
      if (this.link.isRegistrationCapable(agentId)) {
        await this.markFailed(row.id, 'agent_cannot_validate_86box_media');
      }
      return;
    }
    this.dispatch(requestFor(row), agentId);
  }

  // What an administrator does.

  async create(input: CreateRegistrationRequest, userId: string): Promise<RegistrationOperation> {
    const { agentId, repositoryId, emulatorType, vmName, mode } = input;
    const machineUuid = input.virtualboxUuid ?? null;
    const packageId = input.emulatorPackageId ?? null;
    this.requireBox86MediaValidation(emulatorType, agentId);
    if (
      emulatorType === '86box' &&
      (this.link.box86Mode?.(agentId) === 'managed') !== (packageId !== null)
    ) {
      throw new ApiError(
        409,
        'emulator_package_mode',
        'Managed 86Box registration requires a selected package and a managed Agent.',
      );
    }
    this.requireFreshDiscovery(input);

    const operationId = randomUUID();
    const versionId = randomUUID();
    const archiveKey = archiveObjectKey({ emulatorType, vmName }, versionId);

    const connection = await this.pool.getConnection();
    try {
      await connection.beginTransaction();
      const [agents] = await connection.execute<RowDataPacket[]>(
        'SELECT revoked_at FROM agents WHERE id = ? LOCK IN SHARE MODE',
        [agentId],
      );
      if (!agents[0]) throw new ApiError(404, 'agent_not_found', 'Agent not found');
      if (agents[0].revoked_at) {
        throw new ApiError(409, 'agent_revoked', 'This agent has been revoked.');
      }
      // A restore creating itself holds this row's exclusive lock, so the two cannot start together.
      const [restores] = await connection.execute<RowDataPacket[]>(
        `SELECT 'restore' AS kind FROM restore_operations WHERE agent_id = ? AND active_marker = 1
         UNION ALL
         SELECT 'verification' FROM vm_verifications WHERE agent_id = ? AND active_marker = 1
         UNION ALL
         SELECT 'local copy removal' FROM local_copy_removals
           WHERE agent_id = ? AND active_marker = 1`,
        [agentId, agentId, agentId],
      );
      if (restores.length > 0) {
        throw new ApiError(
          409,
          'registration_in_progress',
          `A ${restores[0]?.kind as string} is running on this agent. Wait for it to finish.`,
        );
      }
      const [repositories] = await connection.execute<RowDataPacket[]>(
        `SELECT r.enabled, ar.agent_id
         FROM repositories AS r
         LEFT JOIN agent_repositories AS ar ON ar.repository_id = r.id AND ar.agent_id = ?
         WHERE r.id = ?`,
        [agentId, repositoryId],
      );
      const repository = repositories[0];
      if (!repository) throw new ApiError(404, 'repository_not_found', 'Repository not found');
      if (!repository.enabled) {
        throw new ApiError(409, 'repository_disabled', 'This repository is disabled.');
      }
      if (!repository.agent_id) {
        throw new ApiError(
          409,
          'repository_not_authorized',
          'This agent is not associated with this repository.',
        );
      }
      const [existing] = await connection.execute<RowDataPacket[]>(
        "SELECT 1 FROM virtual_machines WHERE execution_model = 'native' AND emulator_type = ? AND vm_name = ?",
        [emulatorType, vmName],
      );
      if (existing[0]) {
        throw new ApiError(409, 'vm_already_registered', 'This VM is already registered.');
      }
      if (packageId) await managedPackage(connection, packageId, agentId, true);
      if (machineUuid) {
        // One master per machine: the unique key on virtualbox_sources makes the commit fail too.
        const [sources] = await connection.execute<RowDataPacket[]>(
          'SELECT vm_name FROM virtualbox_sources WHERE agent_id = ? AND machine_uuid = ?',
          [agentId, machineUuid],
        );
        if (sources[0]) {
          throw new ApiError(
            409,
            'virtualbox_already_registered',
            `This VirtualBox machine is already registered, as ${sources[0].vm_name as string}.`,
          );
        }
      }
      try {
        await connection.execute(
          `INSERT INTO registration_operations
             (id, agent_id, repository_id, requested_by_user_id, emulator_type, vm_name,
              virtualbox_uuid, mode, version_id, archive_key, emulator_package_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            operationId,
            agentId,
            repositoryId,
            userId,
            emulatorType,
            vmName,
            machineUuid,
            mode,
            versionId,
            archiveKey,
            packageId,
          ],
        );
      } catch (error) {
        if (isDuplicateEntry(error)) {
          throw new ApiError(
            409,
            'registration_in_progress',
            'A registration is already running for this VM or on this agent.',
          );
        }
        throw error;
      }
      await connection.commit();
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }

    // If this cannot be delivered, the operation stays queued and goes out when the agent reconnects.
    await this.dispatchOperation(agentId, operationId);
    return this.require(operationId);
  }

  requireBox86MediaValidation(emulatorType: string, agentId: string): void {
    if (
      emulatorType === '86box' &&
      this.link.isRegistrationCapable(agentId) &&
      !this.link.validatesBox86PersistentMedia(agentId)
    ) {
      throw new ApiError(
        409,
        'agent_cannot_validate_86box_media',
        'Update this Agent before registering or saving a persistent 86Box version.',
      );
    }
  }

  /**
   * A snapshot of a registered VM: the agent's persistent copy, or one of its working copies. The parent
   * must be the version those files came from; the agent checks that again against its own state. A
   * repeated request finds the operation it already created, whatever happened since. See decision 0037.
   */
  async createSnapshot(
    vm: VmIdentity,
    input: SnapshotInput,
    userId: string | null,
  ): Promise<RegistrationOperation> {
    const { agentId, parentVersionId, requestId } = input;
    const workspaceId = input.workspaceId ?? null;
    const repeated = await this.byRequest(requestId);
    if (repeated) return this.sameSnapshotRequest(repeated, vm, input);

    // A VirtualBox snapshot is a fresh OVA export of the linked machine, made by the same command as its
    // master (decision 0046). It has no working copies: a VirtualBox machine only runs in place.
    const virtualbox = vm.emulatorType === 'virtualbox';
    if (virtualbox && workspaceId) throw refuseSnapshot('not_supported');
    if (!this.link.isOnline(agentId)) throw refuseSnapshot('agent_offline');
    this.requireBox86MediaValidation(vm.emulatorType, agentId);
    const capable = virtualbox
      ? this.link.isVirtualBoxCapable(agentId)
      : this.link.isSnapshotCapable(agentId);
    if (!this.link.isRegistrationCapable(agentId) || !capable) {
      throw refuseSnapshot('agent_cannot_snapshot');
    }
    let machineUuid: string | null = null;

    const operationId = randomUUID();
    const versionId = randomUUID();
    let canonicalName: string;
    let repositoryId: string;
    const connection = await this.pool.getConnection();
    try {
      await connection.beginTransaction();
      // Shared, as a registration's: restore and launch take it exclusively, so none start alongside.
      const [agents] = await connection.execute<RowDataPacket[]>(
        'SELECT revoked_at, paired_at FROM agents WHERE id = ? LOCK IN SHARE MODE',
        [agentId],
      );
      if (!agents[0] || !agents[0].paired_at) {
        throw new ApiError(404, 'agent_not_found', 'Agent not found');
      }
      if (agents[0].revoked_at) throw refuseSnapshot('agent_revoked');
      const generation = await guardMigration(connection, vm);

      // Scoped to the VM: a version of another VM is simply not found.
      const [versions] = await connection.execute<RowDataPacket[]>(
        `SELECT version.vm_name, version.repository_id, r.enabled, ar.agent_id AS authorized
         FROM vm_versions AS version
         JOIN repositories AS r ON r.id = version.repository_id
         LEFT JOIN agent_repositories AS ar
           ON ar.repository_id = version.repository_id AND ar.agent_id = ?
         WHERE version.id = ? AND version.emulator_type = ? AND version.vm_name = ?`,
        [agentId, parentVersionId, vm.emulatorType, vm.vmName],
      );
      const parent = versions[0];
      if (!parent) throw new ApiError(404, 'version_not_found', 'Version not found');
      canonicalName = parent.vm_name as string;
      repositoryId = parent.repository_id as string;
      if (!parent.enabled) throw refuseSnapshot('repository_disabled');
      if (!parent.authorized) throw refuseSnapshot('repository_not_authorized');
      // A deleted parent can have no children (decision 0041).
      await lockUsableVersion(connection, parentVersionId);

      const [busy] = await connection.execute<RowDataPacket[]>(
        `SELECT 1 FROM restore_operations WHERE agent_id = ? AND active_marker = 1
         UNION ALL SELECT 1 FROM vm_verifications WHERE agent_id = ? AND active_marker = 1
         UNION ALL SELECT 1 FROM registration_operations WHERE agent_id = ? AND active_marker = 1
         UNION ALL SELECT 1 FROM local_copy_removals WHERE agent_id = ? AND active_marker = 1
         UNION ALL SELECT 1 FROM registration_operations
           WHERE emulator_type = ? AND vm_name = ? AND active_marker = 1
         UNION ALL SELECT 1 FROM virtualbox_operations
           WHERE (agent_id = ? OR (emulator_type = ? AND vm_name = ?)) AND active_marker = 1`,
        [
          agentId,
          agentId,
          agentId,
          agentId,
          vm.emulatorType,
          canonicalName,
          agentId,
          vm.emulatorType,
          canonicalName,
        ],
      );
      if (busy.length > 0) throw refuseSnapshot('operation_in_progress');
      // Unknown sessions count: an emulator that may be running describes no moment of its disks.
      const [sessions] = await connection.execute<RowDataPacket[]>(
        `SELECT 1 FROM vm_sessions
         WHERE agent_id = ? AND emulator_type = ? AND vm_name = ? AND active_marker = 1`,
        [agentId, vm.emulatorType, canonicalName],
      );
      if (sessions.length > 0) throw refuseSnapshot('vm_running');

      if (workspaceId) {
        const [workspaces] = await connection.execute<RowDataPacket[]>(
          `SELECT state, purpose, source_version_id FROM vm_workspaces
           WHERE id = ? AND agent_id = ? AND emulator_type = ? AND vm_name = ?`,
          [workspaceId, agentId, vm.emulatorType, canonicalName],
        );
        const workspace = workspaces[0];
        if (!workspace) throw new ApiError(404, 'workspace_not_found', 'Working copy not found');
        // A Remote Volatile copy is never published, and a Remote Snapshot one only by its own lifecycle,
        // once its session has ended (decision 0040). A Milestone 7 one is preserved by hand when ready.
        if (workspace.purpose === 'remote_volatile' || workspace.purpose === 'dry_run') {
          throw new ApiError(
            409,
            'workspace_purpose_mismatch',
            'This is a Remote Volatile session: its changes are never published.',
          );
        }
        const publishable = workspace.purpose === 'manual' ? 'ready' : 'publishing';
        if (workspace.state !== publishable) {
          throw new ApiError(
            409,
            'workspace_unavailable',
            'This working copy is not ready, so it cannot be preserved.',
          );
        }
        if (workspace.source_version_id !== parentVersionId) {
          throw refuseSnapshot('snapshot_parent_mismatch');
        }
      } else if (virtualbox) {
        machineUuid = await this.snapshotSourceIn(
          connection,
          agentId,
          canonicalName,
          parentVersionId,
        );
      } else {
        const [states] = await connection.execute<RowDataPacket[]>(
          `SELECT execution_state, local_source_version_id, local_restore_generation FROM agent_vm_state
           WHERE agent_id = ? AND emulator_type = ? AND vm_name = ?`,
          [agentId, vm.emulatorType, canonicalName],
        );
        const state = states[0];
        if (!state || state.execution_state === 'absent')
          throw refuseSnapshot('local_copy_missing');
        if (Number(state.local_restore_generation) !== generation) {
          throw new ApiError(
            409,
            'local_copy_stale',
            'Sync this local copy before publishing changes after emulator migration.',
          );
        }
        if (state.execution_state === 'error') throw refuseSnapshot('local_copy_unsafe');
        // Discovery saw it disappear and come back: it may be another directory with the same name, so
        // what is recorded about it proves nothing until a verification says otherwise.
        if (state.execution_state === 'unknown')
          throw refuseSnapshot('snapshot_lineage_unverified');
        if (!state.local_source_version_id) throw refuseSnapshot('snapshot_parent_unknown');
        if (state.local_source_version_id !== parentVersionId) {
          throw refuseSnapshot('snapshot_parent_mismatch');
        }
      }

      try {
        await connection.execute(
          `INSERT INTO registration_operations
             (id, agent_id, repository_id, requested_by_user_id, request_id, emulator_type, vm_name,
              virtualbox_uuid, mode, version_id, parent_version_id, snapshot_name, snapshot_title,
              snapshot_description, workspace_id, archive_key)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'snapshot', ?, ?, ?, ?, ?, ?, ?)`,
          [
            operationId,
            agentId,
            repositoryId,
            userId,
            requestId,
            vm.emulatorType,
            canonicalName,
            machineUuid,
            versionId,
            parentVersionId,
            formatSnapshotName(canonicalName, new Date()),
            input.title ?? null,
            input.description ?? null,
            workspaceId,
            archiveObjectKey({ emulatorType: vm.emulatorType, vmName: canonicalName }, versionId),
          ],
        );
      } catch (error) {
        if (isDuplicateEntry(error)) throw refuseSnapshot('operation_in_progress');
        throw error;
      }
      await connection.commit();
    } catch (error) {
      await connection.rollback();
      // Two identical requests at once: the loser finds the winner's operation.
      if (error instanceof ApiError && error.code === 'operation_in_progress') {
        const winner = await this.byRequest(requestId);
        if (winner) return this.sameSnapshotRequest(winner, vm, input);
      }
      throw error;
    } finally {
      connection.release();
    }

    // If this cannot be delivered, the operation stays queued and goes out when the agent reconnects.
    await this.dispatchOperation(agentId, operationId);
    return this.require(operationId);
  }

  /**
   * The machine a VirtualBox snapshot exports: the one linked to this VM on this agent, present, readable and
   * last seen powered off. The agent inspects it again before exporting, so a machine started since is still
   * refused. Its lineage is known when EmuCat registered, snapshotted or imported it, and then the parent must
   * be that version; a machine linked by hand has none, and the administrator's choice of parent stands.
   */
  private async snapshotSourceIn(
    connection: PoolConnection,
    agentId: string,
    vmName: string,
    parentVersionId: string,
  ): Promise<string> {
    const [sources] = await connection.execute<RowDataPacket[]>(
      `SELECT src.machine_uuid, src.state, src.present, src.is_accessible, s.local_source_version_id
       FROM virtualbox_sources AS src
       LEFT JOIN agent_vm_state AS s
         ON s.agent_id = src.agent_id AND s.emulator_type = src.emulator_type AND s.vm_name = src.vm_name
       WHERE src.emulator_type = 'virtualbox' AND src.vm_name = ? AND src.agent_id = ?
       LOCK IN SHARE MODE`,
      [vmName, agentId],
    );
    const source = sources[0];
    if (!source || !source.present || !source.is_accessible) {
      throw refuseSnapshot('source_unavailable');
    }
    if (source.state !== 'powered_off') throw refuseSnapshot('vm_not_powered_off');
    const lineage = source.local_source_version_id as string | null;
    if (lineage && lineage !== parentVersionId) throw refuseSnapshot('snapshot_parent_mismatch');
    return source.machine_uuid as string;
  }

  private async byRequest(requestId: string): Promise<OperationRow | null> {
    const [rows] = await this.pool.execute<OperationRow[]>(
      `${OPERATION_QUERY} WHERE op.request_id = ?`,
      [requestId],
    );
    return rows[0] ?? null;
  }

  private sameSnapshotRequest(
    row: OperationRow,
    vm: VmIdentity,
    input: SnapshotInput,
  ): RegistrationOperation {
    if (
      row.mode !== 'snapshot' ||
      row.agent_id !== input.agentId ||
      row.emulator_type !== vm.emulatorType ||
      row.vm_name.toLowerCase() !== vm.vmName.toLowerCase() ||
      row.parent_version_id !== input.parentVersionId ||
      row.workspace_id !== (input.workspaceId ?? null)
    ) {
      throw new ApiError(409, 'request_id_reused', 'This request ID belongs to another operation.');
    }
    return toOperation(row, this.onlineOf(row));
  }

  private requireFreshDiscovery(input: CreateRegistrationRequest): void {
    const { agentId, emulatorType, vmName, discoveryOperationId } = input;
    if (!this.link.isOnline(agentId)) {
      throw new ApiError(409, 'agent_offline', 'This agent is offline.');
    }
    if (!this.link.isRegistrationCapable(agentId)) {
      throw new ApiError(
        409,
        'agent_cannot_register',
        'This agent’s version cannot register VMs. Update it.',
      );
    }
    const stale = () =>
      new ApiError(
        409,
        'discovery_stale',
        'This discovery is out of date. Run discovery again, and choose the VM from the new report.',
      );
    const discovery = this.link.latestDiscovery(agentId);
    if (
      !discovery ||
      discovery.id !== discoveryOperationId ||
      discovery.status !== 'completed' ||
      !discovery.finishedAt ||
      Date.now() - discovery.finishedAt.getTime() > this.policy.discoveryMaxAgeMs ||
      discovery.connectionId !== this.link.activeConnectionId(agentId)
    ) {
      throw stale();
    }
    if (emulatorType === 'virtualbox') {
      if (!this.link.isVirtualBoxCapable(agentId)) {
        throw new ApiError(
          409,
          'agent_cannot_register',
          'This agent cannot export VirtualBox machines: update it, and configure VirtualBox on it.',
        );
      }
      // By UUID only. The agent checks the state again right before it exports anything.
      const machine = discovery.virtualbox?.vms.find((vm) => vm.uuid === input.virtualboxUuid);
      if (!machine) throw stale();
      if (machine.state !== 'powered_off' || machine.accessible !== true) {
        throw new ApiError(
          409,
          'virtualbox_not_powered_off',
          'Only a powered-off VirtualBox machine can be registered. Shut it down in the guest or in VirtualBox (a saved state does not count), run discovery again, and choose it from the new report.',
        );
      }
      return;
    }
    // Exactly as discovered: a different capitalization would be a different directory on some hosts.
    const found = discovery.vms.some(
      (vm) => vm.emulatorType === emulatorType && vm.vmName === vmName,
    );
    if (!found) throw stale();
  }

  async get(operationId: string): Promise<RegistrationOperation | null> {
    const [rows] = await this.pool.execute<OperationRow[]>(`${OPERATION_QUERY} WHERE op.id = ?`, [
      operationId,
    ]);
    return rows[0] ? toOperation(rows[0], this.onlineOf(rows[0])) : null;
  }

  private async require(operationId: string): Promise<RegistrationOperation> {
    const operation = await this.get(operationId);
    if (!operation) throw new ApiError(404, 'registration_not_found', 'Registration not found');
    return operation;
  }

  /**
   * A page of operations, newest first by creation time and then by ID, so that a cursor names one
   * exact place in the order: rows created while someone pages through are newer, and never shift a
   * later page. The attention view also says how many match in all, so nothing that needs an
   * administrator is hidden by the page size.
   */
  async list(query: RegistrationListQuery): Promise<RegistrationListResponse> {
    const conditions = [vmNotDeleting('op')];
    const parameters: (string | Date)[] = [];
    if (query.view === 'attention') conditions.push('op.attention_marker = 1');
    if (query.view === 'history') conditions.push('op.active_marker IS NULL');
    if (query.agentId) {
      conditions.push('op.agent_id = ?');
      parameters.push(query.agentId);
    }
    if (query.emulatorType) {
      conditions.push('op.emulator_type = ?');
      parameters.push(query.emulatorType);
    }
    if (query.vmName) {
      conditions.push('op.vm_name = ?');
      parameters.push(query.vmName);
    }
    if (query.q) {
      conditions.push("op.vm_name LIKE ? ESCAPE '\\\\'");
      parameters.push(`%${query.q.replace(/[\\%_]/g, (character) => `\\${character}`)}%`);
    }
    if (query.mode) {
      conditions.push('op.mode = ?');
      parameters.push(query.mode);
    }
    if (query.state) {
      conditions.push(`op.state IN (${query.state.map(() => '?').join(', ')})`);
      parameters.push(...query.state);
    }
    if (query.createdFrom) {
      conditions.push('op.created_at >= ?');
      parameters.push(new Date(query.createdFrom));
    }
    if (query.createdBefore) {
      conditions.push('op.created_at < ?');
      parameters.push(new Date(query.createdBefore));
    }
    const filters = [...conditions];
    const filterParameters = [...parameters];
    if (query.cursor) {
      const after = new Date(query.cursor.createdAt);
      conditions.push('(op.created_at < ? OR (op.created_at = ? AND op.id < ?))');
      parameters.push(after, after, query.cursor.id);
    }
    const where = (list: string[]) => (list.length > 0 ? `WHERE ${list.join(' AND ')}` : '');

    // One more than asked, to know whether there is a next page without counting.
    const [rows] = await this.pool.query<OperationRow[]>(
      `${OPERATION_QUERY} ${where(conditions)}
       ORDER BY op.created_at DESC, op.id DESC LIMIT ${query.limit + 1}`,
      parameters,
    );
    const page = rows.slice(0, query.limit);
    const last = page.at(-1);
    const nextCursor =
      rows.length > query.limit && last
        ? encodeRegistrationCursor({ createdAt: last.created_at.toISOString(), id: last.id })
        : null;
    const response: RegistrationListResponse = {
      operations: page.map((row) => toOperation(row, this.onlineOf(row))),
      nextCursor,
    };
    if (query.view === 'attention') {
      const [counted] = await this.pool.query<RowDataPacket[]>(
        `SELECT COUNT(*) AS total FROM registration_operations AS op ${where(filters)}`,
        filterParameters,
      );
      response.total = Number(counted[0]?.total ?? 0);
    }
    return response;
  }

  /**
   * The operations that concern one VM's versions, for its management pages (decision 0060): the snapshots and
   * remasters of this VM, and the clones made from any of its versions. Each is the durable row the operation always
   * was, read as `get` reads it; nothing is tracked anew. Listed while active, while a partial success still needs
   * attention, and for `retentionHours` after it ended. Active operations come first, so that ended ones can never
   * crowd them out of the limit.
   *
   * Both halves use an index: this VM's rows by `ix_registration_vm_created`, and clones by
   * `ix_registration_clone_source`, through the ids of this VM's own versions; a version of another VM cannot match.
   */
  async listForVm(
    vm: VmIdentity,
    retentionHours: number = VM_OPERATION_RETENTION_HOURS,
  ): Promise<VmOperationListResponse> {
    const recent =
      '(op.attention_marker = 1 OR op.finished_at >= UTC_TIMESTAMP(3) - INTERVAL ? HOUR)';
    const own = VM_OPERATION_OWN_MODES.map(() => '?').join(', ');
    const [rows] = await this.pool.query<OperationRow[]>(
      `SELECT * FROM (
         (${OPERATION_QUERY}
          WHERE op.emulator_type = ? AND op.vm_name = ? AND op.mode IN (${own}) AND ${recent})
         UNION ALL
         (${OPERATION_QUERY}
          WHERE op.mode = 'clone' AND op.clone_source_version_id IN (
            SELECT v.id FROM vm_versions AS v WHERE v.emulator_type = ? AND v.vm_name = ?)
            AND ${recent})
       ) AS listed
       ORDER BY (state IN (${ACTIVE_STATES.map(() => '?').join(', ')})) DESC, created_at DESC, id DESC
       LIMIT ${VM_OPERATION_LIST_LIMIT}`,
      [
        vm.emulatorType,
        vm.vmName,
        ...VM_OPERATION_OWN_MODES,
        retentionHours,
        vm.emulatorType,
        vm.vmName,
        retentionHours,
        ...ACTIVE_STATES,
      ],
    );
    // How each agent last reached each repository. Not recorded per operation, and said so where it is shown.
    const pairs = [
      ...new Set(
        rows
          .filter((row) => row.agent_id !== null)
          .map((row) => `${row.agent_id as string}/${row.repository_id}`),
      ),
    ];
    const transports = new Map<string, 'sftp' | 'relay'>();
    if (pairs.length > 0) {
      const [found] = await this.pool.query<RowDataPacket[]>(
        `SELECT agent_id, repository_id, last_transport FROM agent_repositories
         WHERE (agent_id, repository_id) IN (${pairs.map(() => '(?, ?)').join(', ')})`,
        pairs.flatMap((pair) => pair.split('/')),
      );
      for (const row of found) {
        if (row.last_transport === 'sftp' || row.last_transport === 'relay') {
          transports.set(
            `${row.agent_id as string}/${row.repository_id as string}`,
            row.last_transport,
          );
        }
      }
    }
    return {
      operations: rows.map((row) => ({
        relation: row.mode === 'clone' ? 'clone_source' : 'this_vm',
        operation: toOperation(row, this.onlineOf(row)),
        transport:
          row.agent_id === null
            ? 'server'
            : (transports.get(`${row.agent_id}/${row.repository_id}`) ?? null),
      })),
      retentionHours,
      serverTime: new Date().toISOString(),
    };
  }

  /**
   * Records that an administrator has dealt with a partial success, so that it leaves the operations
   * needing attention and stays only in the history. Nothing else changes: the version, the local copy
   * and what the agent knows are exactly as they were. Repeating it changes nothing either.
   */
  async acknowledge(operationId: string, userId: string): Promise<RegistrationOperation> {
    const [result] = await this.pool.execute<ResultSetHeader>(
      `UPDATE registration_operations
       SET acknowledged_at = UTC_TIMESTAMP(3), acknowledged_by_user_id = ?
       WHERE id = ? AND state = 'partial_success' AND acknowledged_at IS NULL`,
      [userId, operationId],
    );
    const operation = await this.require(operationId);
    if (result.affectedRows === 0 && operation.acknowledgedAt === null) {
      throw new ApiError(
        409,
        'registration_not_acknowledgeable',
        'Only a registration that ended with a problem on the agent can be acknowledged.',
      );
    }
    return operation;
  }

  /**
   * Allowed until the master exists. The commit holds the same row lock, so the two cannot overlap: a
   * cancellation either stops the commit, or finds that it is too late.
   */
  async cancel(operationId: string): Promise<RegistrationOperation> {
    const connection = await this.pool.getConnection();
    let tell: string | null;
    let serverRun: boolean;
    try {
      await connection.beginTransaction();
      const [rows] = await connection.execute<RowDataPacket[]>(
        'SELECT agent_id, state, mode FROM registration_operations WHERE id = ? FOR UPDATE',
        [operationId],
      );
      const row = rows[0];
      if (!row) throw new ApiError(404, 'registration_not_found', 'Registration not found');
      const state = row.state as RegistrationState;
      if (isRegistrationCommitted(state)) {
        throw new ApiError(
          409,
          'registration_committed',
          'The master is already registered, so this can no longer be cancelled.',
        );
      }
      if (isRegistrationTerminal(state)) {
        throw new ApiError(409, 'registration_finished', 'This registration has already ended.');
      }
      // An import's command line is not reachable from here: it finds out at its next report (decision 0049). A
      // clone the server performs is stopped in-process, below.
      const agentId = (row.agent_id as string | null) ?? null;
      const online = row.mode !== 'import' && agentId !== null && this.link.isOnline(agentId);
      // With no agent to wait for, or only a commit to stop, there is nothing to wait for.
      const immediate = state === 'queued' || state === 'committing' || !online;
      await connection.execute(
        `UPDATE registration_operations
         SET cancel_requested_at = COALESCE(cancel_requested_at, UTC_TIMESTAMP(3))${
           immediate
             ? `, state = 'cancelled', finished_at = UTC_TIMESTAMP(3), error_code = 'cancelled',
                error_message = 'Cancelled by an administrator.'`
             : ''
         }
         WHERE id = ?`,
        [operationId],
      );
      await connection.commit();
      tell = online ? agentId : null;
      serverRun = agentId === null;
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
    if (tell) {
      this.link.send(tell, { type: 'server.registration_cancel', payload: { operationId } });
    }
    if (serverRun) this.onServerCancel?.(operationId);
    await this.notifyWorkspace(operationId);
    return this.require(operationId);
  }

  /** Tries a commit again, from what the agent already reported. For when that first failed. */
  async reconcile(operationId: string): Promise<RegistrationOperation> {
    const before = await this.require(operationId);
    if (before.state === 'committing') {
      const ack = await this.commit(operationId);
      // An import's command line asks for its outcome itself (decision 0049); the server's own clone needs no answer.
      if (before.mode !== 'import' && before.agentId !== null) {
        this.link.send(before.agentId, { type: 'server.registration_ack', payload: ack });
      }
    } else if (!isRegistrationCommitted(before.state)) {
      throw new ApiError(
        409,
        'registration_not_reconcilable',
        'There is no verified archive waiting to be committed.',
      );
    }
    return this.require(operationId);
  }

  /**
   * Tries removing a local VM again, after a screenshot blocked its removal. This only asks: the agent
   * checks everything again, and the master was never in question. It holds the operation's row lock,
   * and the state goes back to `cleaning_local` so that the usual report ends it the usual way.
   */
  async retryCleanup(operationId: string): Promise<RegistrationOperation> {
    const before = await this.require(operationId);
    if (
      before.state !== 'partial_success' ||
      before.mode !== 'transfer' ||
      !isRetryableCleanup(before.error?.code)
    ) {
      throw new ApiError(
        409,
        'registration_not_retryable',
        'Only a transfer whose removal was blocked by a screenshot or a running VM can be retried.',
      );
    }
    const agentId = before.agentId;
    if (agentId === null || !this.link.isOnline(agentId)) {
      throw new ApiError(409, 'agent_offline', 'This agent is offline.');
    }
    // The agent checks again right before removing anything. This only spares it a request it refuses.
    const [sessions] = await this.pool.execute<RowDataPacket[]>(
      `SELECT 1 FROM vm_sessions
       WHERE agent_id = ? AND emulator_type = ? AND vm_name = ? AND active_marker = 1`,
      [agentId, before.emulatorType, before.vmName],
    );
    if (sessions.length > 0) {
      throw new ApiError(409, 'vm_running', 'The VM is running on this agent. Stop it first.');
    }
    try {
      const [result] = await this.pool.execute<ResultSetHeader>(
        `UPDATE registration_operations
         SET state = 'cleaning_local', local_copy = NULL, error_code = NULL, error_message = NULL,
             finished_at = NULL, progress_done_bytes = NULL, progress_total_bytes = NULL,
             acknowledged_at = NULL, acknowledged_by_user_id = NULL
         WHERE id = ? AND state = 'partial_success'
           AND error_code IN ('transfer_blocked_media', 'transfer_blocked_running')`,
        [operationId],
      );
      if (result.affectedRows === 0) {
        throw new ApiError(409, 'registration_not_retryable', 'This has already been retried.');
      }
    } catch (error) {
      if (isDuplicateEntry(error)) {
        throw new ApiError(
          409,
          'registration_in_progress',
          'A registration is already running on this agent.',
        );
      }
      throw error;
    }
    // If this is lost, the agent's next sync lists the operation as blocked, and it is sent again.
    this.link.send(agentId, {
      type: 'server.registration_retry_cleanup',
      payload: { operationId, versionId: before.versionId },
    });
    return this.require(operationId);
  }

  startHealthCheck(repositoryId: string, agentId: string): void {
    if (!this.link.isOnline(agentId)) {
      throw new ApiError(409, 'agent_offline', 'This agent is offline.');
    }
    if (!this.link.isRegistrationCapable(agentId)) {
      throw new ApiError(
        409,
        'agent_cannot_register',
        'This agent’s version cannot use repositories. Update it.',
      );
    }
    const key = `${repositoryId}/${agentId}`;
    if (this.healthChecks.has(key)) return;
    const operationId = randomUUID();
    this.healthChecks.set(key, operationId);
    const timer = setTimeout(() => {
      this.finishHealthCheck(key);
      void recordHealthResult(
        this.pool,
        repositoryId,
        agentId,
        false,
        'repository_unreachable',
        'The agent did not answer in time.',
        null,
        null,
      ).catch((error: unknown) => {
        this.log.warn({ err: error }, 'Cannot record a health check');
      });
    }, this.policy.healthCheckTimeoutMs);
    timer.unref();
    this.healthTimers.set(key, timer);
    const sent = this.link.send(agentId, {
      type: 'server.repository_health_request',
      payload: { operationId, repositoryId },
    });
    if (!sent) {
      this.finishHealthCheck(key);
      throw new ApiError(409, 'agent_offline', 'This agent is offline.');
    }
  }

  isHealthCheckRunning(repositoryId: string, agentId: string): boolean {
    return this.healthChecks.has(`${repositoryId}/${agentId}`);
  }

  private finishHealthCheck(key: string): void {
    this.healthChecks.delete(key);
    const timer = this.healthTimers.get(key);
    if (timer) clearTimeout(timer);
    this.healthTimers.delete(key);
  }

  // What an agent reports. The agent's identity comes from its connection, and nowhere else.

  async dispatchTestedClone(operationId: string, agentId: string): Promise<void> {
    const row = await this.rowFor(agentId, operationId);
    if (
      row?.state === 'queued' &&
      (row.clone_workspace_id || (row.dry_run_migration_workspace_id && this.canMigrate(agentId)))
    ) {
      await this.dispatchOperation(agentId, operationId);
    }
  }

  canMigrate(agentId: string): boolean {
    return (
      this.link.isOnline(agentId) &&
      this.link.validatesBox86PersistentMedia(agentId) &&
      this.link.isDryRunMigrationCapable?.(agentId) === true
    );
  }

  private dispatch(request: RequestMessage, agentId: string): boolean {
    return this.link.send(agentId, request);
  }

  private ack(agentId: string, payload: RegistrationAckPayload): void {
    this.link.send(agentId, { type: 'server.registration_ack', payload });
  }

  private async rowFor(agentId: string, operationId: string): Promise<OperationRow | null> {
    const [rows] = await this.pool.execute<OperationRow[]>(
      `${OPERATION_QUERY} WHERE op.id = ? AND op.agent_id = ?`,
      [operationId, agentId],
    );
    return rows[0] ?? null;
  }

  /**
   * Compares what an agent has with what this server expects. Runs after each welcome, which is how a
   * restart on either side is recovered from.
   */
  async synced(agentId: string, payload: RegistrationSyncPayload): Promise<void> {
    const listed = new Map(payload.operations.map((entry) => [entry.operationId, entry.phase]));

    const placeholders = ACTIVE_STATES.map(() => '?').join(', ');
    const [active] = await this.pool.execute<OperationRow[]>(
      // An import belongs to the agent's command line, which its connection never lists (decision 0049).
      `${OPERATION_QUERY} WHERE op.agent_id = ? AND op.mode <> 'import' AND op.state IN (${placeholders})`,
      [agentId, ...ACTIVE_STATES],
    );
    for (const row of active) {
      if (row.state === 'committing' && row.dry_run_migration_workspace_id) {
        // The archive receipt was recorded before the server restarted. Finish the SQL switch,
        // even if the Agent has not replayed that result yet.
        this.ack(agentId, await this.commit(row.id));
        continue;
      }
      if (listed.has(row.id)) continue;
      if (
        row.state === 'queued' &&
        row.dry_run_migration_workspace_id &&
        !payload.dryRunMigration
      ) {
        await this.markFailed(row.id, 'agent_cannot_migrate');
      } else if (
        row.state === 'queued' &&
        row.mode === 'clone' &&
        (row.clone_workspace_id ? payload.dryRunClone !== true : payload.clones !== true)
      ) {
        // Replaced by an agent that cannot clone. Nothing was done, and the name is free again.
        await this.markFailed(row.id, 'clone_unavailable');
      } else if (
        row.state === 'queued' &&
        row.mode !== 'clone' &&
        row.emulator_type === 'virtualbox' &&
        !payload.virtualbox
      ) {
        // The agent was replaced by one that cannot export VirtualBox machines. Nothing was done.
        await this.markFailed(row.id, 'virtualbox_unavailable');
      } else if (row.state === 'queued') {
        await this.dispatchOperation(agentId, row.id);
      } else if (row.state === 'cleaning_local') {
        await this.markPartial(row.id, 'agent_lost_operation', 'unknown');
      } else {
        await this.markFailed(row.id, 'agent_lost_operation');
      }
    }

    for (const [operationId, phase] of listed) {
      if (phase === 'media_blocked') {
        const row = await this.rowFor(agentId, operationId);
        if (row?.state === 'cleaning_local') {
          this.link.send(agentId, {
            type: 'server.registration_retry_cleanup',
            payload: { operationId, versionId: row.version_id },
          });
        }
        continue;
      }
      if (phase !== 'running' && phase !== 'publishing') continue;
      const row = await this.rowFor(agentId, operationId);
      // Finished here while the agent was away, or unknown here altogether: it should stop.
      if (!row || isRegistrationTerminal(row.state)) {
        this.link.send(agentId, { type: 'server.registration_cancel', payload: { operationId } });
      }
    }
  }

  async progress(agentId: string, payload: RegistrationProgressPayload): Promise<void> {
    const { operationId, stage, doneBytes, totalBytes } = payload;
    const allowed = STAGE_ALLOWED_FROM[stage];
    const placeholders = allowed.map(() => '?').join(', ');
    await this.pool.execute(
      `UPDATE registration_operations
       SET state = ?, progress_done_bytes = ?, progress_total_bytes = ?
       WHERE id = ? AND agent_id = ? AND state IN (${placeholders})`,
      [stage, doneBytes, totalBytes, operationId, agentId, ...allowed],
    );
  }

  async result(agentId: string, payload: RegistrationResultPayload): Promise<void> {
    await this.verified(agentId, {
      operationId: payload.operationId,
      versionId: payload.versionId,
      archiveKey: payload.archiveKey,
      archiveSizeBytes: payload.archiveSizeBytes,
      archiveSha256: payload.archiveSha256,
      manifest: {
        manifestVersion: payload.manifestVersion,
        manifestSha256: payload.manifestSha256,
        fileCount: payload.fileCount,
        totalUncompressedBytes: payload.totalUncompressedBytes,
      },
    });
  }

  /** A published OVA (decision 0045). The same checks and the same commit, with no manifest. */
  async virtualBoxResult(
    agentId: string,
    payload: VirtualBoxRegistrationResultPayload,
  ): Promise<void> {
    await this.verified(agentId, { ...payload, manifest: null });
  }

  private async verified(agentId: string, payload: VerifiedArchive): Promise<void> {
    const row = await this.rowFor(agentId, payload.operationId);
    if (row?.mode === 'import') {
      // Only the command line that created an import completes it, over HTTP (decision 0049).
      this.log.warn(
        { agentId, operationId: payload.operationId },
        'An import reported over the socket',
      );
      this.ack(agentId, { operationId: payload.operationId, outcome: 'rejected' });
      return;
    }
    this.ack(agentId, await this.verifiedOutcome(agentId, payload, row));
  }

  /**
   * The published OVA of an import from the agent's command line (decision 0049): the checks and the commit of any
   * registration, with the answer returned rather than sent, since the command line asked for it. The archive must
   * also be exactly the one the agent declared when it reserved the name.
   */
  async completeImport(
    agentId: string,
    payload: Omit<VerifiedArchive, 'manifest'>,
  ): Promise<RegistrationAckPayload> {
    const row = await this.rowFor(agentId, payload.operationId);
    if (!row || row.mode !== 'import') {
      return { operationId: payload.operationId, outcome: 'rejected' };
    }
    return this.verifiedOutcome(agentId, { ...payload, manifest: null }, row);
  }

  private async verifiedOutcome(
    agentId: string,
    payload: VerifiedArchive,
    row: OperationRow | null,
    cloneCfgSha256?: string,
  ): Promise<RegistrationAckPayload> {
    const { operationId } = payload;
    if (!row) {
      // Not this agent's, or not known at all. Nothing is deleted on the word of an unknown operation.
      this.log.warn({ agentId, operationId }, 'A registration result for an unknown operation');
      return { operationId, outcome: 'rejected' };
    }

    if (isRegistrationCommitted(row.state)) {
      // The earlier acknowledgement was lost. Removal is allowed only while cleanup is what is left.
      return {
        operationId,
        outcome: 'committed',
        versionId: row.version_id,
        removeLocal: row.mode === 'transfer' && row.state === 'cleaning_local',
      };
    }
    if (isRegistrationTerminal(row.state)) {
      return {
        operationId,
        outcome: 'rejected',
        deletePublished: payload.versionId === row.version_id,
      };
    }
    if (
      row.agent_id !== null &&
      row.emulator_type === '86box' &&
      row.state !== 'committing' &&
      !this.link.validatesBox86PersistentMedia(agentId)
    ) {
      await this.markFailed(operationId, 'agent_cannot_validate_86box_media');
      return {
        operationId,
        outcome: 'rejected',
        deletePublished:
          payload.versionId === row.version_id && payload.archiveKey === row.archive_key,
      };
    }
    if (row.dry_run_migration_workspace_id && row.state === 'committing') {
      if (
        payload.versionId !== row.version_id ||
        payload.archiveKey !== row.archive_key ||
        payload.archiveSha256 !== row.archive_sha256 ||
        payload.archiveSizeBytes !== Number(row.archive_size_bytes) ||
        payload.manifest?.manifestSha256 !== row.manifest_sha256
      ) {
        // Do not overwrite a verified receipt or authorize deletion on a conflicting replay.
        this.log.error({ agentId, operationId }, 'Ignored a conflicting migration archive receipt');
        return { operationId, outcome: 'rejected' };
      }
      return this.commit(operationId);
    }

    // Only the identities this server issued count, and only the kind of archive this VM has: a ZIP with
    // its manifest, or an OVA without one. Neither can stand in for the other.
    const expectsOva = archiveFormatFor(row.emulator_type) === 'ova';
    if (
      payload.versionId !== row.version_id ||
      payload.archiveKey !== row.archive_key ||
      expectsOva !== (payload.manifest === null)
    ) {
      this.log.error({ agentId, operationId }, 'A registration result with the wrong identities');
      await this.markFailed(operationId, 'invalid_result');
      return { operationId, outcome: 'rejected' };
    }
    if (
      row.mode === 'import' &&
      (payload.archiveSha256 !== row.import_sha256 ||
        payload.archiveSizeBytes !== Number(row.import_size_bytes))
    ) {
      // Not the file that was declared: it is not registered, and nothing refers to it.
      this.log.error({ agentId, operationId }, 'An import completed with another archive');
      await this.markFailed(operationId, 'hash_mismatch');
      return { operationId, outcome: 'rejected', deletePublished: true };
    }

    await this.pool.execute(
      `UPDATE registration_operations
       SET state = 'committing', archive_size_bytes = ?, archive_sha256 = ?, manifest_version = ?,
           manifest_sha256 = ?, file_count = ?, total_uncompressed_bytes = ?
       WHERE id = ? AND agent_id <=> ? AND state NOT IN ('succeeded', 'failed', 'cancelled',
         'partial_success', 'cleaning_local')
         AND (dry_run_migration_workspace_id IS NULL OR state <> 'committing')`,
      [
        payload.archiveSizeBytes,
        payload.archiveSha256,
        payload.manifest?.manifestVersion ?? null,
        payload.manifest?.manifestSha256 ?? null,
        payload.manifest?.fileCount ?? null,
        payload.manifest?.totalUncompressedBytes ?? null,
        operationId,
        row.agent_id,
      ],
    );
    // If this throws, nothing was committed and no answer is sent. The agent will report this again,
    // and the archive stays where it is, ready for that.
    return this.commit(operationId, cloneCfgSha256);
  }

  /**
   * One transaction: the VM, its master, and what this agent's copy is, together with the operation's
   * new state. It either all exists afterwards, or none of it does.
   */
  private async commit(
    operationId: string,
    cloneCfgSha256?: string,
  ): Promise<RegistrationAckPayload> {
    const connection = await this.pool.getConnection();
    let published86Box: string | undefined;
    let outcome: RegistrationAckPayload;
    try {
      await connection.beginTransaction();
      outcome = await this.commitIn(connection, operationId, (versionId) => {
        published86Box = versionId;
      });
      await connection.commit();
    } catch (error) {
      await connection.rollback();
      if (isDuplicateEntry(error)) {
        this.log.warn({ operationId }, 'A registration conflicted at commit');
        await this.markFailed(operationId, 'duplicate_registration');
        return { operationId, outcome: 'rejected', deletePublished: true };
      }
      throw error;
    } finally {
      connection.release();
    }
    if (published86Box) {
      try {
        this.on86BoxPublished?.(published86Box, cloneCfgSha256);
      } catch {
        this.log.warn({ versionId: published86Box }, 'Cannot dispatch archived hardware capture');
      }
    }
    await this.notifyWorkspace(operationId, outcome.outcome === 'committed');
    if (outcome.outcome === 'committed') {
      await this.notifyVirtualBox(operationId);
      await this.notifyRemaster(operationId);
    }
    return outcome;
  }

  /** A remaster's obsolete archives go once its new master is durable. A missed call is retried by the sweep. */
  private async notifyRemaster(operationId: string): Promise<void> {
    if (!this.remasters) return;
    const [rows] = await this.pool.execute<RowDataPacket[]>(
      `SELECT 1 FROM registration_operations WHERE id = ? AND mode = 'remaster'`,
      [operationId],
    );
    if (rows.length === 0) return;
    try {
      await this.remasters.committed(operationId);
    } catch (error) {
      this.log.error({ err: error, operationId }, 'Cannot start a remaster’s cleanup');
    }
  }

  private async commitIn(
    connection: PoolConnection,
    operationId: string,
    published86Box: (versionId: string) => void,
  ): Promise<RegistrationAckPayload> {
    const [rows] = await connection.execute<RowDataPacket[]>(
      `SELECT op.*, a.revoked_at AS agent_revoked_at, ar.agent_id AS authorized, r.enabled
       FROM registration_operations AS op
       LEFT JOIN agents AS a ON a.id = op.agent_id
       JOIN repositories AS r ON r.id = op.repository_id
       LEFT JOIN agent_repositories AS ar
         ON ar.agent_id = op.agent_id AND ar.repository_id = op.repository_id
       WHERE op.id = ? FOR UPDATE`,
      [operationId],
    );
    const row = rows[0] as RowDataPacket | undefined;
    if (!row) return { operationId, outcome: 'rejected' };
    const committed: RegistrationAckPayload = {
      operationId,
      outcome: 'committed',
      versionId: row.version_id as string,
      removeLocal: row.mode === 'transfer',
    };
    if (row.state !== 'committing') {
      return isRegistrationCommitted(row.state as RegistrationState)
        ? committed
        : { operationId, outcome: 'rejected', deletePublished: true };
    }

    const refuse = async (state: 'failed' | 'cancelled', code: string, message: string) => {
      await connection.execute(
        `UPDATE registration_operations
         SET state = ?, error_code = ?, error_message = ?, finished_at = UTC_TIMESTAMP(3)
         WHERE id = ?`,
        [state, code, message, operationId],
      );
      const ack: RegistrationAckPayload = {
        operationId,
        outcome: 'rejected',
        deletePublished: true,
      };
      return ack;
    };
    if (row.cancel_requested_at) {
      return refuse('cancelled', 'cancelled', 'Cancelled by an administrator.');
    }
    // The server's own clone (decision 0055) has no agent to revoke or authorize: only the repository counts.
    const serverRun = row.agent_id === null;
    if (serverRun && row.mode !== 'clone') {
      return refuse('failed', 'invalid_result', FAILURE_TEXT.invalid_result ?? 'invalid_result');
    }
    if (!serverRun && row.agent_revoked_at) {
      return refuse('failed', 'agent_revoked', FAILURE_TEXT.agent_revoked as string);
    }
    if ((!serverRun && !row.authorized) || !row.enabled) {
      return refuse(
        'failed',
        'repository_not_authorized',
        FAILURE_TEXT.repository_not_authorized as string,
      );
    }

    const outcome = await this.commitPublicationIn(connection, row, committed, refuse);
    if (row.emulator_type === '86box' && outcome.outcome === 'committed') {
      await connection.execute(
        `UPDATE vm_versions v JOIN virtual_machines vm
           ON vm.emulator_type = v.emulator_type AND vm.vm_name = v.vm_name
         LEFT JOIN emulator_packages p ON p.package_id = COALESCE(?, vm.emulator_package_id)
         SET v.published_86box_release = p.emulator_version WHERE v.id = ?`,
        [row.emulator_package_id, row.version_id],
      );
      published86Box(row.version_id as string);
    }
    return outcome;
  }

  private async commitPublicationIn(
    connection: PoolConnection,
    row: RowDataPacket,
    committed: RegistrationAckPayload,
    refuse: (
      state: 'failed' | 'cancelled',
      code: string,
      message: string,
    ) => Promise<RegistrationAckPayload>,
  ): Promise<RegistrationAckPayload> {
    const operationId = committed.operationId;
    if (row.mode === 'snapshot') {
      await this.commitSnapshotIn(connection, row);
      return committed;
    }
    if (row.mode === 'import') {
      await this.commitImportIn(connection, row);
      return committed;
    }
    if (row.mode === 'clone') {
      await commitCloneIn(connection, row);
      return committed;
    }
    if (row.mode === 'remaster') {
      if (row.dry_run_migration_workspace_id) {
        await connection.query('SAVEPOINT commit_migration');
        try {
          await commitMigrationIn(connection, row);
        } catch (error) {
          if (!(error instanceof ApiError)) throw error;
          await connection.query('ROLLBACK TO SAVEPOINT commit_migration');
          return refuse('failed', error.code, error.message);
        }
        return committed;
      }
      // The new master replaces every version of the VM, in this transaction (decision 0048).
      const problem = this.remasters
        ? await this.remasters.commitIn(connection, row)
        : { code: 'internal_error', message: 'This server cannot commit remasters.' };
      if (problem) return refuse('failed', problem.code, problem.message);
      await connection.execute(
        `UPDATE registration_operations
         SET state = 'cleaning_local', committed_at = UTC_TIMESTAMP(3),
             progress_done_bytes = NULL, progress_total_bytes = NULL
         WHERE id = ?`,
        [operationId],
      );
      return committed;
    }

    await connection.execute(
      `INSERT INTO virtual_machines
         (emulator_type, vm_name, registered_by_user_id, discovered_by_agent_id, emulator_package_id)
       VALUES (?, ?, ?, ?, ?)`,
      [
        row.emulator_type,
        row.vm_name,
        row.requested_by_user_id,
        row.agent_id,
        row.emulator_package_id,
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
    if (row.emulator_type === 'virtualbox') {
      await this.commitVirtualBoxSourceIn(connection, row);
    } else {
      await connection.execute(
        `INSERT INTO agent_vm_state
           (agent_id, emulator_type, vm_name, local_source_version_id, execution_state,
            content_status, last_verified_at, last_verified_sha256)
         VALUES (?, ?, ?, ?, 'idle', 'verified', UTC_TIMESTAMP(3), ?)`,
        [row.agent_id, row.emulator_type, row.vm_name, row.version_id, row.manifest_sha256],
      );
    }
    await connection.execute(
      `UPDATE registration_operations
       SET state = 'cleaning_local', committed_at = UTC_TIMESTAMP(3),
           progress_done_bytes = NULL, progress_total_bytes = NULL
       WHERE id = ?`,
      [operationId],
    );
    return committed;
  }

  /**
   * An imported OVA (decision 0049): a new VirtualBox VM and its master, and nothing else. No machine is linked and
   * no agent holds a copy of it, so there is no source and no agent state: the VM is imported into VirtualBox from
   * its master, which links the machine that creates. Nothing is left to clean up, so it ends here.
   */
  private async commitImportIn(connection: PoolConnection, row: RowDataPacket): Promise<void> {
    await connection.execute(
      `INSERT INTO virtual_machines
         (emulator_type, vm_name, description, registered_by_user_id, discovered_by_agent_id)
       VALUES ('virtualbox', ?, ?, NULL, ?)`,
      [row.vm_name, row.import_description ?? null, row.agent_id],
    );
    await connection.execute(
      `INSERT INTO vm_versions
         (id, emulator_type, vm_name, kind, repository_id, archive_key, archive_sha256,
          archive_size_bytes, created_by_agent_id, created_by_user_id)
       VALUES (?, 'virtualbox', ?, 'master', ?, ?, ?, ?, ?, NULL)`,
      [
        row.version_id,
        row.vm_name,
        row.repository_id,
        row.archive_key,
        row.archive_sha256,
        row.archive_size_bytes,
        row.agent_id,
      ],
    );
    await connection.execute(
      `UPDATE registration_operations
       SET state = 'succeeded', local_copy = 'preserved', committed_at = UTC_TIMESTAMP(3),
           finished_at = UTC_TIMESTAMP(3), progress_done_bytes = NULL, progress_total_bytes = NULL
       WHERE id = ?`,
      [row.id],
    );
  }

  /**
   * Where the new VM's machine is: this agent, this UUID. The machine stays the operational VM, and the master
   * is what it was when it was exported, which is what `local_source_version_id` says. Nothing verifies a
   * VirtualBox machine against an OVA, so its content is never recorded as verified (decision 0045).
   */
  private async commitVirtualBoxSourceIn(
    connection: PoolConnection,
    row: RowDataPacket,
  ): Promise<void> {
    const machineUuid = row.virtualbox_uuid as string;
    const seen = this.link
      .latestDiscovery(row.agent_id as string)
      ?.virtualbox?.vms.find((vm) => vm.uuid === machineUuid);
    await connection.execute(
      `INSERT INTO virtualbox_sources
         (emulator_type, vm_name, agent_id, machine_uuid, display_name, state, raw_state,
          state_changed_at, present, is_accessible, observed_at)
       VALUES ('virtualbox', ?, ?, ?, ?, 'powered_off', 'poweroff', ?, TRUE, TRUE, UTC_TIMESTAMP(3))`,
      [
        row.vm_name,
        row.agent_id,
        machineUuid,
        seen?.name ?? row.vm_name,
        seen?.stateChangedAt ? new Date(seen.stateChangedAt) : null,
      ],
    );
    if (seen?.name) {
      await connection.execute(
        `UPDATE virtual_machines SET display_name = ?
         WHERE emulator_type = 'virtualbox' AND vm_name = ? AND display_name IS NULL`,
        [seen.name.slice(0, 255), row.vm_name],
      );
    }
    await connection.execute(
      `INSERT INTO agent_vm_state
         (agent_id, emulator_type, vm_name, local_source_version_id, execution_state, content_status)
       VALUES (?, 'virtualbox', ?, ?, 'idle', 'unverified')`,
      [row.agent_id, row.vm_name, row.version_id],
    );
  }

  /**
   * A snapshot's commit: one immutable version under its parent, and the copy it was made from now being a
   * verified copy of it. The parent's foreign key keeps it in the same VM, and the version's trigger keeps
   * every earlier one as it was. A working copy's source moves instead; the persistent copy is untouched.
   */
  private async commitSnapshotIn(connection: PoolConnection, row: RowDataPacket): Promise<void> {
    await connection.execute(
      `INSERT INTO vm_versions
         (id, emulator_type, vm_name, kind, parent_version_id, snapshot_name, title, description,
          repository_id, archive_key, archive_sha256, archive_size_bytes, created_by_agent_id,
          created_by_user_id)
       VALUES (?, ?, ?, 'snapshot', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        row.version_id,
        row.emulator_type,
        row.vm_name,
        row.parent_version_id,
        row.snapshot_name,
        row.snapshot_title ?? null,
        row.snapshot_description ?? null,
        row.repository_id,
        row.archive_key,
        row.archive_sha256,
        row.archive_size_bytes,
        row.agent_id,
        row.requested_by_user_id,
      ],
    );
    if (row.workspace_id) {
      await connection.execute(
        `UPDATE vm_workspaces SET source_version_id = ?, may_have_changes = FALSE
         WHERE id = ? AND agent_id = ?`,
        [row.version_id, row.workspace_id, row.agent_id],
      );
    } else if (row.emulator_type === 'virtualbox') {
      // The machine is now what this snapshot was exported from. Nothing verifies it against the OVA, so it is
      // never recorded as verified (decision 0046).
      await connection.execute(
        `INSERT INTO agent_vm_state
           (agent_id, emulator_type, vm_name, local_source_version_id, execution_state, content_status)
         VALUES (?, 'virtualbox', ?, ?, 'idle', 'unverified')
         ON DUPLICATE KEY UPDATE local_source_version_id = VALUES(local_source_version_id),
           content_status = 'unverified'`,
        [row.agent_id, row.vm_name, row.version_id],
      );
    } else {
      await connection.execute(
        `INSERT INTO agent_vm_state
           (agent_id, emulator_type, vm_name, local_source_version_id, execution_state,
            content_status, last_verified_at, last_verified_sha256)
         VALUES (?, ?, ?, ?, 'idle', 'verified', UTC_TIMESTAMP(3), ?)
         ON DUPLICATE KEY UPDATE local_source_version_id = VALUES(local_source_version_id),
           execution_state = 'idle', content_status = 'verified',
           last_verified_at = VALUES(last_verified_at),
           last_verified_sha256 = VALUES(last_verified_sha256)`,
        [row.agent_id, row.emulator_type, row.vm_name, row.version_id, row.manifest_sha256],
      );
    }
    await connection.execute(
      `UPDATE registration_operations
       SET state = 'cleaning_local', committed_at = UTC_TIMESTAMP(3),
           progress_done_bytes = NULL, progress_total_bytes = NULL
       WHERE id = ?`,
      [row.id],
    );
  }

  async failed(agentId: string, payload: RegistrationErrorPayload): Promise<void> {
    const { operationId, code, message } = payload;
    const row = await this.rowFor(agentId, operationId);
    if (!row || isRegistrationTerminal(row.state)) {
      this.ack(agentId, { operationId, outcome: 'closed' });
      return;
    }
    // An agent reports a failure only for work that did not publish, so these are not reachable from
    // a healthy agent, and nothing here may undo what they represent.
    if (row.state === 'committing' || row.state === 'cleaning_local') {
      this.log.warn({ agentId, operationId, code }, 'Ignored a failure after a verified result');
      return;
    }
    const cancelled = code === 'cancelled' || row.cancel_requested_at !== null;
    await this.pool.execute(
      `UPDATE registration_operations
       SET state = ?, error_code = ?, error_message = ?, finished_at = UTC_TIMESTAMP(3),
           local_copy = 'preserved'
       WHERE id = ? AND agent_id = ?`,
      [cancelled ? 'cancelled' : 'failed', code, message, operationId, agentId],
    );
    await this.notifyWorkspace(operationId);
    if (!cancelled) await this.showMediaBlock(operationId, agentId, code, message);
    this.ack(agentId, { operationId, outcome: 'closed' });
  }

  async cleanedUp(agentId: string, payload: RegistrationCleanupPayload): Promise<void> {
    const { operationId, versionId, localCopy, code, message } = payload;
    const row = await this.rowFor(agentId, operationId);
    if (!row || isRegistrationTerminal(row.state)) {
      this.ack(agentId, { operationId, outcome: 'closed' });
      return;
    }
    if (row.state !== 'cleaning_local' || row.version_id !== versionId) {
      this.log.warn({ agentId, operationId }, 'Ignored a cleanup report that does not fit');
      return;
    }
    // A copy or a snapshot cannot have removed anything, whatever a report says, and nothing here may
    // conclude otherwise about the local VM.
    if (row.mode !== 'transfer') {
      if (localCopy !== 'preserved') {
        this.log.error({ agentId, operationId }, 'A copy reported something other than preserved');
      }
      await this.pool.execute(
        `UPDATE registration_operations
         SET state = 'succeeded', local_copy = 'preserved', finished_at = UTC_TIMESTAMP(3)
         WHERE id = ? AND state = 'cleaning_local'`,
        [operationId],
      );
      await this.notifyWorkspace(operationId);
      this.ack(agentId, { operationId, outcome: 'closed' });
      return;
    }
    const connection = await this.pool.getConnection();
    try {
      await connection.beginTransaction();
      if (localCopy === 'cleanup_failed') {
        await connection.execute(
          `UPDATE registration_operations
           SET state = 'partial_success', local_copy = 'cleanup_failed', error_code = ?,
               error_message = ?, finished_at = UTC_TIMESTAMP(3)
           WHERE id = ?`,
          [code ?? 'cleanup_incomplete', message ?? 'The local VM was not removed.', operationId],
        );
        await connection.execute(
          `UPDATE agent_vm_state SET execution_state = 'error', content_status = 'unverified',
             last_verified_at = NULL, last_verified_sha256 = NULL
           WHERE agent_id = ? AND emulator_type = ? AND vm_name = ?`,
          [agentId, row.emulator_type, row.vm_name],
        );
      } else {
        await connection.execute(
          `UPDATE registration_operations
           SET state = 'succeeded', local_copy = ?, finished_at = UTC_TIMESTAMP(3)
           WHERE id = ?`,
          [localCopy, operationId],
        );
        if (localCopy === 'removed') {
          await connection.execute(
            `UPDATE agent_vm_state SET execution_state = 'absent', content_status = 'unverified',
               local_source_version_id = NULL, last_verified_at = NULL, last_verified_sha256 = NULL
             WHERE agent_id = ? AND emulator_type = ? AND vm_name = ?`,
            [agentId, row.emulator_type, row.vm_name],
          );
        }
      }
      await connection.commit();
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
    this.ack(agentId, { operationId, outcome: 'closed' });
  }

  async healthResult(agentId: string, payload: RepositoryHealthResultPayload): Promise<void> {
    const key = `${payload.repositoryId}/${agentId}`;
    // Only an answer to the question that was asked, by the agent that was asked.
    if (this.healthChecks.get(key) !== payload.operationId) {
      this.log.warn({ agentId }, 'Ignored an unexpected repository health result');
      return;
    }

    const [rows] = await this.pool.execute<RowDataPacket[]>(
      'SELECT config FROM repositories WHERE id = ?',
      [payload.repositoryId],
    );
    let { ok, code, message } = payload;
    // An agent that only uses the relay has no SFTP settings of its own to compare (decision 0055).
    const relayOnly = payload.transport === 'relay' && payload.configuration === null;
    if (ok && rows[0] && !relayOnly) {
      // The agent's settings are local, so they may have drifted from this record. That only matters
      // if they point somewhere else, which is reported rather than trusted.
      const expected = (
        typeof rows[0].config === 'string' ? JSON.parse(rows[0].config) : rows[0].config
      ) as { host: string; port: number; username: string; remoteRoot: string };
      const actual = payload.configuration;
      const matches =
        actual !== null &&
        actual.host === expected.host &&
        actual.port === expected.port &&
        actual.username === expected.username &&
        actual.remoteRoot === expected.remoteRoot;
      if (!matches) {
        ok = false;
        code = 'repository_config_mismatch';
        message =
          'The agent’s local settings for this repository differ from the ones recorded here.';
      }
    }
    await recordHealthResult(
      this.pool,
      payload.repositoryId,
      agentId,
      ok,
      code,
      message,
      payload.hostKeyFingerprint,
      payload.freeBytes,
      payload.transport,
    );
    // Only now: until the result is stored, a reader must not see "finished, with no result".
    this.finishHealthCheck(key);
  }

  /** Revocation ends everything the agent was doing, and never undoes a committed master. */
  async agentRevoked(agentId: string): Promise<void> {
    const [active] = await this.pool.execute<RowDataPacket[]>(
      `SELECT id, state FROM registration_operations
       WHERE agent_id = ? AND active_marker = 1`,
      [agentId],
    );
    for (const row of active) {
      if (row.state === 'cleaning_local') {
        await this.markPartial(row.id as string, 'agent_revoked', 'unknown');
      } else {
        await this.markFailed(row.id as string, 'agent_revoked');
      }
    }
  }

  private async markFailed(operationId: string, code: string): Promise<void> {
    await this.pool.execute<ResultSetHeader>(
      `UPDATE registration_operations
       SET state = 'failed', error_code = ?, error_message = ?, finished_at = UTC_TIMESTAMP(3)
       WHERE id = ? AND active_marker = 1 AND state <> 'cleaning_local'`,
      [code, FAILURE_TEXT[code] ?? code, operationId],
    );
    await this.notifyWorkspace(operationId);
  }

  private async markPartial(
    operationId: string,
    code: string,
    localCopy: 'unknown',
  ): Promise<void> {
    await this.pool.execute<ResultSetHeader>(
      `UPDATE registration_operations
       SET state = 'partial_success', local_copy = ?, error_code = ?, error_message = ?,
           finished_at = UTC_TIMESTAMP(3)
       WHERE id = ? AND state = 'cleaning_local'`,
      [localCopy, code, FAILURE_TEXT[code] ?? code, operationId],
    );
    await this.notifyWorkspace(operationId);
  }
}
