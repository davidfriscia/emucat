import {
  isRepositoryKey,
  isStagingKey,
  packageArchiveIdentity,
  packageStagingOperation,
  REPOSITORY_STAGING_PREFIX,
} from '@emucat/contracts';
import type { Pool, RowDataPacket } from 'mysql2/promise';
import { vmNotDeleting } from '../cleanup/vm-deletion-reservations.js';
import { ApiError } from '../errors.js';

/**
 * What an agent may do to a repository through the server's relay (decision 0055). Never more than the agent could
 * do with its own SFTP connection, and usually much less: it may read what EmuCat registered in that repository and
 * what its own operations wrote, write only the staging key of one of its own running operations, publish only that
 * operation's archive, and delete only what its own unfinished operations wrote or what a deletion asked it to.
 * Every decision is made from database rows; the request supplies keys, which are only ever compared with them.
 */

const STAGING = new RegExp(
  `^${REPOSITORY_STAGING_PREFIX.replace(/[.*+?^${}()|[\]\\/]/gu, '\\$&')}([0-9a-f-]{36})\\.part$`,
  'u',
);

/** The operation a staging key belongs to, when it is one an operation would use. */
export function operationOfStagingKey(key: string): string | null {
  return STAGING.exec(key)?.[1] ?? null;
}

const notAllowed = () =>
  new ApiError(
    403,
    'repository_not_authorized',
    'This agent may not use that object through the relay.',
  );

export interface ReadGrant {
  /** What the server registered for this object, when it did: a download is checked against it. */
  expectedSizeBytes: number | null;
  expectedSha256: string | null;
  packageOperation?: string;
  packageVerificationScope?: string;
}

export interface PackageGrant extends ReadGrant {
  packageOperation: string;
  packageVerificationScope: string;
  expectedSizeBytes: number;
  expectedSha256: string;
}

export class RelayAuthorization {
  constructor(
    private readonly pool: Pool,
    private readonly packagesEnabled = false,
  ) {}

  async download(agentId: string, repositoryId: string, key: string): Promise<ReadGrant> {
    if (!key.startsWith('emulator-packages/')) return this.read(agentId, repositoryId, key);
    const identity = packageArchiveIdentity(key);
    if (!this.packagesEnabled || !identity) throw notAllowed();
    const [rows] = await this.pool.execute<RowDataPacket[]>(
      `SELECT p.archive_size_bytes, p.archive_sha256
       FROM vm_sessions s JOIN virtual_machines v ON v.emulator_type = s.emulator_type AND v.vm_name = s.vm_name
       JOIN emulator_packages p ON p.package_id = s.emulator_package_id
       LEFT JOIN vm_workspaces w ON w.id = s.workspace_id AND w.session_id = s.id
       WHERE s.agent_id = ? AND s.emulator_type = '86box' AND s.execution_state IN ('requested', 'starting')
         AND p.package_id = ? AND p.repository_id = ? AND p.state = 'ready' AND p.verification = 'verified'
         AND ((!s.dry_run AND p.package_id = v.emulator_package_id)
           OR (s.dry_run AND w.purpose = 'dry_run' AND w.state = 'running'
             AND w.dry_run_package_id = p.package_id))
       LIMIT 1`,
      [agentId, identity, repositoryId],
    );
    if (!rows[0]) throw notAllowed();
    return {
      expectedSizeBytes: Number(rows[0].archive_size_bytes),
      expectedSha256: String(rows[0].archive_sha256),
    };
  }

  private async packageGrant(
    agentId: string,
    repositoryId: string,
    key: string,
    intent: 'read' | 'write' | 'remove',
  ): Promise<PackageGrant> {
    if (!this.packagesEnabled) throw notAllowed();
    const staging = packageStagingOperation(key);
    const identity = packageArchiveIdentity(key);
    if (!staging && !identity) throw notAllowed();
    if (identity && intent === 'write') throw notAllowed();
    const [rows] = await this.pool.execute<RowDataPacket[]>(
      `SELECT op.id, op.run_id, p.archive_size_bytes, p.archive_sha256
       FROM emulator_package_operations AS op
       JOIN emulator_packages AS p ON p.package_id = op.package_id
       WHERE op.agent_id = ? AND op.repository_id = ? AND p.repository_id = ?
         AND op.state = 'prepared' AND ${
           staging
             ? "op.id = ? AND op.kind = 'import' AND p.state = 'reserved'"
             : `op.package_id = ? AND (${
                 intent === 'remove'
                   ? ''
                   : "(op.kind = 'import' AND p.state = 'reserved') OR (op.kind = 'verify' AND p.state = 'ready') OR "
               }
               (op.kind = 'delete' AND p.state = 'deleting'))`
         }`,
      [agentId, repositoryId, repositoryId, staging ?? identity],
    );
    const row = rows[0];
    if (!row) throw notAllowed();
    return {
      packageOperation: String(row.id),
      packageVerificationScope: String(row.run_id ?? row.id),
      expectedSizeBytes: Number(row.archive_size_bytes),
      expectedSha256: String(row.archive_sha256),
    };
  }

  /** The agent is associated with an enabled repository. Everything else builds on this. */
  async requireRepository(agentId: string, repositoryId: string): Promise<void> {
    const [rows] = await this.pool.execute<RowDataPacket[]>(
      `SELECT r.enabled FROM repositories AS r
       JOIN agent_repositories AS ar ON ar.repository_id = r.id AND ar.agent_id = ?
       JOIN agents AS a ON a.id = ar.agent_id
       WHERE r.id = ? AND r.kind = 'sftp' AND a.revoked_at IS NULL`,
      [agentId, repositoryId],
    );
    if (!rows[0]) {
      throw new ApiError(
        403,
        'repository_not_authorized',
        'This agent is not associated with this repository.',
      );
    }
    if (!rows[0].enabled) {
      throw new ApiError(409, 'repository_disabled', 'This repository is disabled.');
    }
  }

  /** Stat, download and verify. */
  async read(agentId: string, repositoryId: string, key: string): Promise<ReadGrant> {
    if (!isRepositoryKey(key)) throw notAllowed();
    if (key.startsWith('emulator-packages/'))
      return this.packageGrant(agentId, repositoryId, key, 'read');
    const operationId = operationOfStagingKey(key);
    if (operationId) {
      const [own] = await this.pool.execute<RowDataPacket[]>(
        `SELECT 1 FROM registration_operations op WHERE id = ? AND agent_id = ? AND repository_id = ?
         AND ${vmNotDeleting('op')}`,
        [operationId, agentId, repositoryId],
      );
      if (own[0]) return { expectedSizeBytes: null, expectedSha256: null };
      throw notAllowed();
    }
    if (isStagingKey(key)) throw notAllowed();
    const [versions] = await this.pool.execute<RowDataPacket[]>(
      `SELECT archive_size_bytes, archive_sha256 FROM vm_versions v
       WHERE repository_id = ? AND archive_key = ? AND ${vmNotDeleting('v')}`,
      [repositoryId, key],
    );
    if (versions[0]) {
      return {
        expectedSizeBytes: Number(versions[0].archive_size_bytes),
        expectedSha256: versions[0].archive_sha256 as string,
      };
    }
    const [operations] = await this.pool.execute<RowDataPacket[]>(
      `SELECT archive_size_bytes, archive_sha256 FROM registration_operations op
       WHERE agent_id = ? AND repository_id = ? AND archive_key = ? AND ${vmNotDeleting('op')}
       UNION ALL
       SELECT clone_source_archive_size_bytes, clone_source_archive_sha256 FROM registration_operations op
       WHERE agent_id = ? AND repository_id = ? AND clone_source_archive_key = ?
         AND clone_workspace_id IS NULL
         AND EXISTS (SELECT 1 FROM vm_versions source
           WHERE source.id = op.clone_source_version_id AND ${vmNotDeleting('source')})
       LIMIT 1`,
      [agentId, repositoryId, key, agentId, repositoryId, key],
    );
    if (operations[0]) {
      const size = operations[0].archive_size_bytes;
      return {
        expectedSizeBytes: size === null ? null : Number(size),
        expectedSha256: (operations[0].archive_sha256 as string | null) ?? null,
      };
    }
    throw notAllowed();
  }

  /** A deletion Agent may stat its exact object without obtaining a download grant. */
  async statForDeletion(agentId: string, repositoryId: string, key: string): Promise<void> {
    if (!isRepositoryKey(key) || !(await this.assignedDeletion(agentId, repositoryId, key)))
      throw notAllowed();
  }

  private async assignedDeletion(agentId: string, repositoryId: string, key: string) {
    const [rows] = await this.pool.execute<RowDataPacket[]>(
      `SELECT 1 FROM vm_version_deletions
       WHERE repository_id = ? AND archive_key = ? AND state = 'deleting' AND agent_id = ?
       LIMIT 1`,
      [repositoryId, key, agentId],
    );
    return rows.length !== 0;
  }

  /** An upload: only the staging key of one of this agent's own operations that is still running. */
  async write(
    agentId: string,
    repositoryId: string,
    key: string,
    size?: number,
    sha256?: string,
  ): Promise<PackageGrant | undefined> {
    if (key.startsWith('emulator-packages/')) {
      const grant = await this.packageGrant(agentId, repositoryId, key, 'write');
      if (grant.expectedSizeBytes !== size || grant.expectedSha256 !== sha256) throw notAllowed();
      return grant;
    }
    const operationId = operationOfStagingKey(key);
    if (!operationId) throw notAllowed();
    const [rows] = await this.pool.execute<RowDataPacket[]>(
      `SELECT 1 FROM registration_operations
       WHERE id = ? AND agent_id = ? AND repository_id = ? AND active_marker = 1
         AND state NOT IN ('committing', 'cleaning_local')`,
      [operationId, agentId, repositoryId],
    );
    if (!rows[0]) throw notAllowed();
  }

  /** A publication: that operation's staging key to that operation's own archive key, nothing else. */
  async publish(
    agentId: string,
    repositoryId: string,
    stagingKey: string,
    finalKey: string,
  ): Promise<PackageGrant | undefined> {
    if (stagingKey.startsWith('emulator-packages/') || finalKey.startsWith('emulator-packages/')) {
      if (!packageStagingOperation(stagingKey) || !packageArchiveIdentity(finalKey))
        throw notAllowed();
      const source = await this.packageGrant(agentId, repositoryId, stagingKey, 'write');
      const target = await this.packageGrant(agentId, repositoryId, finalKey, 'read');
      if (
        source.packageOperation !== target.packageOperation ||
        source.packageVerificationScope !== target.packageVerificationScope
      )
        throw notAllowed();
      return source;
    }
    const operationId = operationOfStagingKey(stagingKey);
    if (!operationId) throw notAllowed();
    const [rows] = await this.pool.execute<RowDataPacket[]>(
      `SELECT 1 FROM registration_operations
       WHERE id = ? AND agent_id = ? AND repository_id = ? AND archive_key = ? AND active_marker = 1`,
      [operationId, agentId, repositoryId, finalKey],
    );
    if (!rows[0]) throw notAllowed();
  }

  /**
   * A removal: what this agent's own operations wrote while they cannot have produced a version (their staging key
   * always; their archive only before a commit), or the archive of a version whose deletion was sent to this agent.
   */
  async remove(
    agentId: string,
    repositoryId: string,
    key: string,
  ): Promise<PackageGrant | undefined> {
    if (!isRepositoryKey(key)) throw notAllowed();
    if (key.startsWith('emulator-packages/'))
      return this.packageGrant(agentId, repositoryId, key, 'remove');
    const operationId = operationOfStagingKey(key);
    if (operationId) {
      const [own] = await this.pool.execute<RowDataPacket[]>(
        'SELECT 1 FROM registration_operations WHERE id = ? AND agent_id = ? AND repository_id = ?',
        [operationId, agentId, repositoryId],
      );
      if (own[0]) return;
      throw notAllowed();
    }
    const [uncommitted] = await this.pool.execute<RowDataPacket[]>(
      `SELECT 1 FROM registration_operations AS op
       WHERE op.agent_id = ? AND op.repository_id = ? AND op.archive_key = ?
         AND op.committed_at IS NULL
         AND op.state NOT IN ('succeeded', 'cleaning_local', 'partial_success')
         AND NOT EXISTS (SELECT 1 FROM vm_versions AS v WHERE v.archive_key = op.archive_key)`,
      [agentId, repositoryId, key],
    );
    if (uncommitted[0]) return;
    if (await this.assignedDeletion(agentId, repositoryId, key)) return;
    throw notAllowed();
  }
}
