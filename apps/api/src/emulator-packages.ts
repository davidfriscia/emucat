import { randomUUID } from 'node:crypto';
import {
  packageMetadataSchema,
  packageWorkflowSchema,
  repositoryConfigSchema,
  type PackageCatalogItem,
  type PackageClaim,
  type PackageComplete,
  type PackageMetadata,
  type PackageOperation,
  type PackageOperationCreate,
  type PackageRunAction,
  type PackageRunReport,
} from '@emucat/contracts';
import type { Pool, PoolConnection, RowDataPacket } from 'mysql2/promise';
import { ApiError } from './errors.js';
import { bindablePackageRepository } from './managed-86box.js';

type Executor = Pool | PoolConnection;
type State = PackageCatalogItem['state'] | 'reserved';
interface PackageRow extends RowDataPacket {
  package_id: string;
  emulator_version: string;
  repository_id: string;
  repository_name: string;
  variant: string;
  archive_sha256: string;
  archive_size_bytes: string | number;
  expanded_size_bytes: string | number;
  file_count: number;
  state: State;
  verification: PackageCatalogItem['verification'];
  verified_at: Date | null;
}
interface OperationRow extends RowDataPacket {
  id: string;
  kind: PackageOperation['kind'];
  state: PackageOperation['state'];
  agent_id: string;
  repository_id: string;
  requested_by_user_id: string;
  package_id: string | null;
  variant: string | null;
  last_error: PackageOperation['lastError'];
  created_at: Date;
  phase: string | null;
  run_id: string | null;
  source_path: string | null;
  review: unknown;
  workflow_error: string | null;
  progress: unknown;
  transport: 'sftp' | 'relay' | null;
  diagnostic: string | null;
}

const runnable = [
  'inspecting',
  'queued',
  'building',
  'validating',
  'connecting',
  'uploading',
  'verifying',
  'registering',
];
function jsonColumn(value: unknown): unknown {
  return typeof value === 'string' ? JSON.parse(value) : value;
}

const packages = `SELECT p.*, r.name AS repository_name
  FROM emulator_packages AS p JOIN repositories AS r ON r.id = p.repository_id`;
const conflict = (message: string) => new ApiError(409, 'emulator_package_conflict', message);
const missing = () =>
  new ApiError(404, 'emulator_package_not_found', 'Package or operation not found');
const duplicate = (error: unknown) =>
  error instanceof Error && 'code' in error && error.code === 'ER_DUP_ENTRY';

function metadata(row: PackageRow): PackageMetadata {
  return packageMetadataSchema.parse({
    packageId: row.package_id,
    emulatorVersion: row.emulator_version,
    architecture: 'x64',
    formatVersion: 1,
    archiveSha256: row.archive_sha256,
    archiveSizeBytes: Number(row.archive_size_bytes),
    expandedSizeBytes: Number(row.expanded_size_bytes),
    fileCount: row.file_count,
  });
}

function catalogItem(row: PackageRow): PackageCatalogItem {
  if (row.state === 'reserved' || !row.verified_at) throw new Error('Package is not committed');
  return {
    ...metadata(row),
    repositoryId: row.repository_id,
    repositoryName: row.repository_name,
    state: row.state,
    variant: row.variant,
    verification: row.verification,
    verifiedAt: row.verified_at.toISOString(),
  };
}

export class EmulatorPackages {
  constructor(private readonly pool: Pool) {}

  private async transaction<T>(work: (connection: PoolConnection) => Promise<T>): Promise<T> {
    const connection = await this.pool.getConnection();
    try {
      await connection.beginTransaction();
      const result = await work(connection);
      await connection.commit();
      return result;
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  }

  private async readPackage(
    executor: Executor,
    id: string,
    lock = false,
  ): Promise<PackageRow | undefined> {
    const [rows] = await executor.execute<PackageRow[]>(
      `${packages} WHERE p.package_id = ?${lock ? ' FOR UPDATE' : ''}`,
      [id],
    );
    return rows[0];
  }

  private async readOperation(
    executor: Executor,
    id: string,
    lock = false,
  ): Promise<OperationRow | undefined> {
    const [rows] = await executor.execute<OperationRow[]>(
      `SELECT * FROM emulator_package_operations WHERE id = ?${lock ? ' FOR UPDATE' : ''}`,
      [id],
    );
    return rows[0];
  }

  private async operation(executor: Executor, row: OperationRow): Promise<PackageOperation> {
    const stored = row.package_id ? await this.readPackage(executor, row.package_id) : undefined;
    const workflow =
      row.phase === null
        ? undefined
        : packageWorkflowSchema.parse({
            phase: row.phase,
            runId: row.run_id,
            source: row.source_path,
            review: jsonColumn(row.review),
            duplicate: false,
            error: row.workflow_error,
            progress: jsonColumn(row.progress),
          });
    if (workflow?.phase === 'review' && workflow.review) {
      workflow.duplicate =
        (await this.readPackage(executor, workflow.review.packageId))?.state === 'ready';
    }
    return {
      id: row.id,
      kind: row.kind,
      state: row.state,
      agentId: row.agent_id,
      repositoryId: row.repository_id,
      package: stored ? metadata(stored) : null,
      variant: row.variant,
      lastError: row.last_error,
      createdAt: row.created_at.toISOString(),
      transportParity: true,
      ...(workflow ? { workflow } : {}),
      ...(row.transport ? { transport: row.transport } : {}),
      ...(row.diagnostic ? { diagnostic: row.diagnostic } : {}),
    };
  }

  async list(after?: string, excludeBinding?: string) {
    const eligible = excludeBinding
      ? `p.package_id <> ? AND p.state = 'ready' AND p.verification = 'verified'
         AND ${bindablePackageRepository}`
      : "p.state IN ('ready', 'deleting')";
    const [rows] = await this.pool.execute<PackageRow[]>(
      `${packages} WHERE p.package_id > ? AND ${eligible} ORDER BY p.package_id LIMIT 51`,
      excludeBinding ? [after ?? '', excludeBinding] : [after ?? ''],
    );
    return {
      packages: rows.slice(0, 50).map(catalogItem),
      next: rows.length > 50 ? rows[49]!.package_id : null,
    };
  }

  async detail(id: string) {
    const row = await this.readPackage(this.pool, id);
    if (!row || row.state === 'reserved') throw missing();
    return catalogItem(row);
  }

  async operations() {
    const [rows] = await this.pool.execute<OperationRow[]>(
      `SELECT * FROM emulator_package_operations
       ORDER BY (active_marker IS NULL), created_at DESC, id LIMIT 50`,
    );
    return { operations: await Promise.all(rows.map((row) => this.operation(this.pool, row))) };
  }

  async get(id: string, agentId?: string) {
    const row = await this.readOperation(this.pool, id);
    if (!row || (agentId && row.agent_id !== agentId)) throw missing();
    return this.operation(this.pool, row);
  }

  private async eligible(connection: PoolConnection, agentId: string, repositoryId: string) {
    const [rows] = await connection.execute<RowDataPacket[]>(
      `SELECT r.config FROM repositories AS r
       JOIN agent_repositories AS ar ON ar.repository_id = r.id
       JOIN agents AS a ON a.id = ar.agent_id
       WHERE r.id = ? AND r.kind = 'sftp' AND r.enabled AND a.id = ? AND a.revoked_at IS NULL
         AND a.platform = 'windows' AND a.architecture = 'x86_64' LOCK IN SHARE MODE`,
      [repositoryId, agentId],
    );
    const row = rows[0];
    if (!row) {
      throw new ApiError(
        403,
        'emulator_package_repository_denied',
        'An approved Windows x64 Agent must be associated with the enabled SFTP repository',
      );
    }
    return repositoryConfigSchema.parse(
      typeof row.config === 'string' ? JSON.parse(row.config) : row.config,
    );
  }

  async create(userId: string, input: PackageOperationCreate) {
    const replay = async (executor: Executor, row: OperationRow) => {
      if (
        row.requested_by_user_id !== userId ||
        row.agent_id !== input.agentId ||
        row.kind !== input.kind ||
        (input.kind === 'import'
          ? row.repository_id !== input.repositoryId ||
            row.variant !== input.variant ||
            (input.source &&
              row.source_path &&
              input.source !== row.source_path &&
              !(input.source === '@configured' && row.review))
          : row.package_id !== input.packageId)
      ) {
        throw conflict('This request ID already belongs to a different operation');
      }
      return this.operation(executor, row);
    };
    try {
      return await this.transaction(async (connection) => {
        const row = await this.readOperation(connection, input.requestId);
        if (row) return replay(connection, row);
        const pkg =
          input.kind === 'import'
            ? null
            : await this.readPackage(connection, input.packageId, true);
        if (input.kind !== 'import' && pkg?.state !== 'ready')
          throw conflict('The package is not ready');
        if (input.kind === 'delete') await this.requireUnreferenced(connection, input.packageId);
        const repositoryId = input.kind === 'import' ? input.repositoryId : pkg!.repository_id;
        await this.eligible(connection, input.agentId, repositoryId);
        const phase =
          input.kind === 'import'
            ? input.source
              ? 'inspecting'
              : null
            : input.frontend
              ? 'queued'
              : null;
        await connection.execute(
          `INSERT INTO emulator_package_operations
           (id, kind, agent_id, repository_id, requested_by_user_id, package_id, variant, phase, run_id, source_path)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            input.requestId,
            input.kind,
            input.agentId,
            repositoryId,
            userId,
            input.kind === 'import' ? null : input.packageId,
            input.kind === 'import' ? input.variant : null,
            phase,
            phase ? randomUUID() : null,
            input.kind === 'import' ? (input.source ?? null) : null,
          ],
        );
        return this.operation(connection, (await this.readOperation(connection, input.requestId))!);
      });
    } catch (error) {
      if (!duplicate(error)) throw error;
      const row = await this.readOperation(this.pool, input.requestId);
      if (row) return replay(this.pool, row);
      throw conflict('An unfinished operation already uses this Agent or package');
    }
  }

  async dispatchable(online: string[]) {
    if (!online.length) return [];
    const [rows] = await this.pool.execute<OperationRow[]>(
      `SELECT id, agent_id FROM emulator_package_operations
       WHERE phase IN (${runnable.map(() => '?').join(',')}) AND active_marker = 1
         AND agent_id IN (${online.map(() => '?').join(',')})
       ORDER BY created_at, id`,
      [...runnable, ...online],
    );
    return rows;
  }

  private async requireUnreferenced(connection: PoolConnection, packageId: string) {
    const [vms] = await connection.execute<RowDataPacket[]>(
      'SELECT 1 FROM virtual_machines WHERE emulator_package_id = ? LIMIT 1 LOCK IN SHARE MODE',
      [packageId],
    );
    const [registrations] = await connection.execute<RowDataPacket[]>(
      'SELECT 1 FROM registration_operations WHERE emulator_package_id = ? AND active_marker = 1 LIMIT 1 LOCK IN SHARE MODE',
      [packageId],
    );
    const [tests] = await connection.execute<RowDataPacket[]>(
      'SELECT 1 FROM vm_workspaces WHERE dry_run_package_id = ? AND active_marker = 1 LIMIT 1 LOCK IN SHARE MODE',
      [packageId],
    );
    if (vms.length || registrations.length || tests.length)
      throw conflict('This package is required by a VM or pending registration.');
  }

  async run(id: string, input: PackageRunAction, capable: (agentId: string) => boolean) {
    return this.transaction(async (connection) => {
      const row = await this.readOperation(connection, id, true);
      if (!row) throw missing();
      if (row.state === 'succeeded') return this.operation(connection, row);
      if (row.state === 'cancelled') throw conflict('This operation was cancelled');
      if (!capable(row.agent_id))
        throw new ApiError(
          409,
          'emulator_package_agent_unavailable',
          'Connect an updated Windows x64 Agent to continue.',
        );
      await this.eligible(connection, row.agent_id, row.repository_id);
      const workflow = (await this.operation(connection, row)).workflow;
      let phase: 'inspecting' | 'queued';
      let source = row.source_path;
      let review = row.review;
      if (input.action === 'inspect') {
        if (row.kind !== 'import' || (row.phase && !['failed', 'review'].includes(row.phase))) {
          throw conflict('This operation cannot re-inspect its source now');
        }
        source = input.source;
        review = null;
        phase = 'inspecting';
      } else if (input.action === 'confirm') {
        if (row.phase !== 'review') {
          if (
            workflow?.review?.packageId === input.packageId &&
            row.phase &&
            runnable.includes(row.phase)
          )
            return this.operation(connection, row);
          throw conflict('Review the current source before confirming');
        }
        if (workflow?.review?.packageId !== input.packageId)
          throw conflict('The inspected package identity has changed');
        phase = 'queued';
      } else {
        if (row.phase && row.phase !== 'failed')
          throw conflict('This operation is not awaiting retry');
        if (row.kind === 'import' && row.state === 'pending' && !workflow?.review) {
          throw conflict('Inspect the local source before registering');
        }
        phase = 'queued';
      }
      await connection.execute(
        `UPDATE emulator_package_operations SET phase = ?, run_id = ?, source_path = ?, review = ?,
          workflow_error = NULL, progress = NULL, last_error = NULL, diagnostic = NULL WHERE id = ?`,
        [
          phase,
          randomUUID(),
          source,
          review === null ? null : JSON.stringify(jsonColumn(review)),
          id,
        ],
      );
      return this.operation(connection, (await this.readOperation(connection, id))!);
    });
  }

  async report(agentId: string, id: string, { runId, update }: PackageRunReport) {
    return this.transaction(async (connection) => {
      const row = await this.readOperation(connection, id, true);
      if (!row || row.agent_id !== agentId) throw missing();
      if (
        row.run_id !== runId ||
        !row.phase ||
        !runnable.includes(row.phase) ||
        !['pending', 'prepared'].includes(row.state)
      )
        throw conflict('This run is no longer active');
      await this.eligible(connection, agentId, row.repository_id);
      if (update.type === 'review') {
        if (row.phase !== 'inspecting' || row.kind !== 'import')
          throw conflict('This operation is not inspecting');
        if (
          (row.package_id && row.package_id !== update.review.packageId) ||
          (row.source_path !== '@configured' && row.source_path !== update.review.sourcePath)
        ) {
          await connection.execute(
            "UPDATE emulator_package_operations SET phase = 'failed', workflow_error = 'source_changed' WHERE id = ?",
            [id],
          );
        } else {
          await connection.execute(
            "UPDATE emulator_package_operations SET phase = 'review', review = ?, source_path = ?, workflow_error = NULL WHERE id = ?",
            [JSON.stringify(update.review), update.review.sourcePath, id],
          );
        }
      } else if (update.type === 'failure') {
        await connection.execute(
          "UPDATE emulator_package_operations SET phase = 'failed', workflow_error = ? WHERE id = ?",
          [update.code, id],
        );
      } else {
        if (
          row.phase === 'inspecting' ||
          (update.progress.bytes ?? 0) > (update.progress.total ?? 0)
        )
          throw conflict('Invalid operation progress');
        await connection.execute(
          'UPDATE emulator_package_operations SET phase = ?, progress = ? WHERE id = ?',
          [update.progress.phase, JSON.stringify(update.progress), id],
        );
      }
      return this.operation(connection, (await this.readOperation(connection, id))!);
    });
  }

  async cancel(id: string) {
    return this.transaction(async (connection) => {
      const row = await this.readOperation(connection, id, true);
      if (!row) throw missing();
      if (row.state === 'cancelled') return this.operation(connection, row);
      if (row.state !== 'pending')
        throw conflict('The Agent has already claimed this operation; reconcile it instead');
      await connection.execute(
        "UPDATE emulator_package_operations SET state = 'cancelled', phase = NULL, source_path = NULL, review = NULL, progress = NULL WHERE id = ?",
        [id],
      );
      return this.operation(connection, { ...row, state: 'cancelled', phase: null });
    });
  }

  async claim(agentId: string, id: string, input: PackageClaim) {
    try {
      return await this.transaction(async (connection) => {
        const row = await this.readOperation(connection, id, true);
        if (!row || row.agent_id !== agentId) throw missing();
        if (row.state === 'succeeded') return this.operation(connection, row);
        if (row.state === 'cancelled') throw conflict('The operation was cancelled');
        const expected = await this.eligible(connection, agentId, row.repository_id);
        if (
          input.repository &&
          (expected.host.toLowerCase() !== input.repository.host.toLowerCase() ||
            expected.port !== input.repository.port ||
            expected.username !== input.repository.username ||
            expected.remoteRoot.replace(/\/+$/, '') !==
              input.repository.remoteRoot.replace(/\/+$/, ''))
        ) {
          throw conflict('The Agent configuration does not match the authorized repository');
        }
        if ((row.kind === 'import') !== (input.package !== null))
          throw conflict('Wrong operation payload');
        if (row.phase && (!runnable.includes(row.phase) || row.phase === 'inspecting')) {
          throw conflict('This operation has not been confirmed');
        }
        if (row.state === 'prepared') {
          const previous = await this.operation(connection, row);
          if (input.package && JSON.stringify(previous.package) !== JSON.stringify(input.package)) {
            throw conflict('Retry must use the exact reserved archive');
          }
          return previous;
        }
        const inputPackage = input.package;
        if (inputPackage) {
          if (
            row.phase &&
            (await this.operation(connection, row)).workflow?.review?.packageId !==
              inputPackage.packageId
          ) {
            throw conflict('The archive does not match the confirmed review');
          }
          const existing = await this.readPackage(connection, inputPackage.packageId, true);
          if (existing) {
            if (existing.state !== 'ready')
              throw conflict('Package ID is reserved, deleting, or has been deleted');
            if (
              existing.emulator_version !== inputPackage.emulatorVersion ||
              Number(existing.expanded_size_bytes) !== inputPackage.expandedSizeBytes ||
              existing.file_count !== inputPackage.fileCount
            ) {
              throw conflict('Package metadata conflicts with the registered identity');
            }
            await connection.execute(
              "UPDATE emulator_package_operations SET state = 'succeeded', package_id = ?, phase = NULL, source_path = NULL, review = NULL, progress = NULL WHERE id = ?",
              [existing.package_id, id],
            );
            return this.operation(connection, {
              ...row,
              state: 'succeeded',
              package_id: existing.package_id,
              phase: null,
            });
          }
          await connection.execute(
            `INSERT INTO emulator_packages
             (package_id, emulator_version, repository_id, variant, archive_sha256, archive_size_bytes,
              expanded_size_bytes, file_count, state)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'reserved')`,
            [
              inputPackage.packageId,
              inputPackage.emulatorVersion,
              row.repository_id,
              row.variant,
              inputPackage.archiveSha256,
              inputPackage.archiveSizeBytes,
              inputPackage.expandedSizeBytes,
              inputPackage.fileCount,
            ],
          );
        } else if (row.kind === 'delete') {
          const packageId = row.package_id;
          if (!packageId) throw missing();
          await this.readPackage(connection, packageId, true);
          await this.requireUnreferenced(connection, packageId);
          await connection.execute(
            "UPDATE emulator_packages SET state = 'deleting' WHERE package_id = ? AND state = 'ready'",
            [row.package_id],
          );
        }
        return this.prepare(connection, row, inputPackage?.packageId ?? row.package_id);
      });
    } catch (error) {
      if (duplicate(error))
        throw conflict('Another operation reserved this package; retry after it finishes');
      throw error;
    }
  }

  private async prepare(connection: PoolConnection, row: OperationRow, packageId: string | null) {
    await connection.execute(
      "UPDATE emulator_package_operations SET package_id = ?, state = 'prepared' WHERE id = ?",
      [packageId, row.id],
    );
    return this.operation(connection, { ...row, state: 'prepared', package_id: packageId });
  }

  async complete(agentId: string, id: string, input: PackageComplete) {
    return this.transaction(async (connection) => {
      const row = await this.readOperation(connection, id, true);
      if (!row || row.agent_id !== agentId) throw missing();
      if (row.state === 'succeeded') return this.operation(connection, row);
      if (row.state !== 'prepared' || !row.package_id)
        throw conflict('The operation is not prepared');
      await this.eligible(connection, agentId, row.repository_id);
      const pkg = await this.readPackage(connection, row.package_id, true);
      if (!pkg) throw missing();
      if (input.result === 'failed') {
        await connection.execute(
          'UPDATE emulator_package_operations SET last_error = ?, diagnostic = ? WHERE id = ?',
          [input.code, input.diagnostic ?? null, id],
        );
        if (row.kind === 'verify' && input.code !== 'sftp_unavailable') {
          await connection.execute(
            "UPDATE emulator_packages SET verification = 'failed' WHERE package_id = ?",
            [row.package_id],
          );
        }
        return this.operation(connection, {
          ...row,
          last_error: input.code,
          diagnostic: input.diagnostic ?? null,
        });
      }
      if (row.kind === 'delete' && input.result === 'deleted' && pkg.state === 'deleting') {
        await connection.execute(
          "UPDATE emulator_packages SET state = 'deleted' WHERE package_id = ?",
          [pkg.package_id],
        );
      } else if (
        row.kind !== 'delete' &&
        input.result === 'verified' &&
        pkg.state === (row.kind === 'import' ? 'reserved' : 'ready') &&
        input.archiveSha256 === pkg.archive_sha256 &&
        input.archiveSizeBytes === Number(pkg.archive_size_bytes)
      ) {
        await connection.execute(
          "UPDATE emulator_packages SET state = 'ready', verification = 'verified', verified_at = UTC_TIMESTAMP(3) WHERE package_id = ?",
          [pkg.package_id],
        );
      } else {
        throw conflict('The result disagrees with the authorized operation or archive');
      }
      await connection.execute(
        `UPDATE emulator_package_operations SET state = 'succeeded', last_error = NULL, phase = NULL,
           source_path = NULL, review = NULL, progress = NULL, workflow_error = NULL, diagnostic = NULL, transport = ? WHERE id = ?`,
        [input.transport ?? null, id],
      );
      return this.operation(connection, {
        ...row,
        state: 'succeeded',
        last_error: null,
        diagnostic: null,
        phase: null,
        transport: input.transport ?? null,
      });
    });
  }
}
