import { createHash } from 'node:crypto';
import type { ArchivedHardwareIssue, ArchivedHardwareResponse } from '@emucat/contracts';
import type { FastifyBaseLogger } from 'fastify';
import type { Pool, RowDataPacket } from 'mysql2/promise';
import { ExtractError, readEntry } from './archives/extract.js';
import { ArchiveCheckError, inspectZip } from './archives/manifest.js';
import type { ArchivePolicy } from './archives/policy.js';
import { configByteLimit } from './box86-hardware/config.js';
import { releases, supportedRelease } from './box86-hardware/profile.js';
import { NOT_DELETED } from './cleanup/version-deletions.js';
import { withTransaction } from './db/pool.js';
import { ApiError } from './errors.js';
import { repositoryRecord } from './registration/repositories.js';
import { RepositoryAccessError, type RepositoryAccess } from './repository-access/ssh.js';
import { describeArchivedHardware } from './archived-hardware-description.js';

interface Version extends RowDataPacket {
  id: string;
  vm_name: string;
  repository_id: string;
  archive_key: string;
  archive_size_bytes: number | string;
  archive_sha256: string;
  manifest_sha256: string | null;
  server_clone_source: string | null;
  published_release: string | null;
  receipt_release: string | null;
  current_release: string | null;
}

interface Capture extends RowDataPacket {
  cfg_bytes: Buffer;
  cfg_sha256: string;
  manifest_sha256: string;
  registered_manifest: number;
  acquired_at: Date;
}

type CaptureResult = Pick<
  Capture,
  'cfg_bytes' | 'cfg_sha256' | 'manifest_sha256' | 'registered_manifest'
>;

class AcquisitionError extends Error {
  constructor(readonly issue: ArchivedHardwareIssue) {
    super(issue);
  }
}

const unavailable = () => new ApiError(404, 'version_not_found', 'Version not found');

export class ArchivedHardware {
  private readonly pending = new Map<
    string,
    { promise: Promise<ArchivedHardwareIssue | null>; refresh: boolean }
  >();
  private tail: Promise<unknown> = Promise.resolve();
  private readonly closing = new AbortController();

  constructor(
    private readonly pool: Pool,
    private readonly access: RepositoryAccess,
    private readonly policy: ArchivePolicy['inspection'],
    private readonly log: FastifyBaseLogger,
  ) {}

  published(id: string, cloneCfgSha256?: string): void {
    void this.enqueue(id, false, cloneCfgSha256);
  }

  async close(): Promise<void> {
    this.closing.abort();
    await this.tail;
  }

  async get(
    vmName: string,
    versionId: string,
    override: string | undefined,
    refresh = false,
  ): Promise<ArchivedHardwareResponse> {
    if (override !== undefined && !supportedRelease(override)) {
      throw new ApiError(400, 'invalid_hardware_release', 'Choose a supported 86Box release.');
    }
    let version = await this.version(versionId, vmName);
    let stored = await this.stored(versionId);
    const issue = refresh || !stored ? await this.enqueue(versionId, refresh) : null;
    if (refresh || !stored) {
      version = await this.version(versionId, vmName);
      stored = await this.stored(versionId);
    }
    const context: ArchivedHardwareResponse['context'] = version.published_release
      ? { release: version.published_release, source: 'publication' }
      : version.receipt_release
        ? { release: version.receipt_release, source: 'receipt' }
        : version.current_release
          ? { release: version.current_release, source: 'current_package' }
          : { release: null, source: 'unknown' };
    let description: ArchivedHardwareResponse['description'] = null;
    let reportIssue = issue;
    if (stored) {
      try {
        const text = new TextDecoder('utf-8', { fatal: true }).decode(stored.cfg_bytes);
        description = describeArchivedHardware(text, override ?? context.release);
      } catch {
        this.log.warn(
          { versionId, issue: 'not_interpretable' },
          'Cannot describe archived hardware',
        );
        reportIssue ??= 'not_interpretable';
      }
    }
    return {
      versionId: version.id,
      context,
      supportedReleases: Object.keys(releases),
      acquiredAt: stored?.acquired_at.toISOString() ?? null,
      issue: reportIssue,
      description,
    };
  }

  private async version(id: string, vmName: string | null = null): Promise<Version> {
    const [rows] = await this.pool.execute<Version[]>(
      `SELECT v.id, v.vm_name, v.repository_id, v.archive_key, v.archive_size_bytes,
              v.archive_sha256, reg.manifest_sha256, v.published_86box_release AS published_release,
              IF(reg.agent_id IS NULL AND reg.mode = 'clone', reg.clone_source_version_id, NULL)
                AS server_clone_source,
              receipt.emulator_version AS receipt_release, current_package.emulator_version AS current_release
       FROM vm_versions v JOIN virtual_machines vm ON vm.emulator_type = v.emulator_type
         AND vm.vm_name = v.vm_name AND vm.execution_model = 'native'
       LEFT JOIN registration_operations reg ON reg.version_id = v.id AND reg.committed_at IS NOT NULL
       LEFT JOIN emulator_packages receipt ON receipt.package_id = reg.emulator_package_id
       LEFT JOIN emulator_packages current_package ON current_package.package_id = vm.emulator_package_id
       WHERE v.id = ? AND v.emulator_type = '86box' AND (? IS NULL OR v.vm_name = ?)
         AND ${NOT_DELETED('v')}`,
      [id, vmName, vmName],
    );
    if (!rows[0]) throw unavailable();
    return rows[0];
  }

  private async stored(id: string): Promise<Capture | undefined> {
    const [rows] = await this.pool.execute<Capture[]>(
      `SELECT cfg_bytes, cfg_sha256, manifest_sha256, registered_manifest, acquired_at
       FROM archived_86box_cfg WHERE version_id = ?`,
      [id],
    );
    return rows[0];
  }

  private enqueue(
    id: string,
    refresh: boolean,
    cloneCfgSha256?: string,
  ): Promise<ArchivedHardwareIssue | null> {
    const active = this.pending.get(id);
    if (active) {
      return refresh && !active.refresh
        ? active.promise.then(() => this.enqueue(id, true))
        : active.promise;
    }
    if (this.closing.signal.aborted || this.pending.size >= 8) {
      this.log.warn({ versionId: id, issue: 'busy' }, 'Archived hardware capture not queued');
      return Promise.resolve('busy');
    }
    const work = this.tail.then(async (): Promise<ArchivedHardwareIssue | null> => {
      if (this.closing.signal.aborted) return 'unavailable';
      const deadline = AbortSignal.timeout(15_000);
      const signal = AbortSignal.any([deadline, this.closing.signal]);
      try {
        const version = await this.version(id);
        if (!refresh && (await this.stored(id))) return null;
        const copy = await this.cloneCapture(version, cloneCfgSha256);
        const capture = copy ?? (await this.acquire(version, signal));
        signal.throwIfAborted();
        await this.save(version, capture);
        return null;
      } catch (error) {
        const issue = deadline.aborted
          ? 'timeout'
          : error instanceof AcquisitionError
            ? error.issue
            : error instanceof ArchiveCheckError || error instanceof ExtractError
              ? 'archive_integrity'
              : error instanceof RepositoryAccessError
                ? error.code === 'remote_object_missing'
                  ? 'archive_unavailable'
                  : 'repository_unavailable'
                : 'unavailable';
        this.log.warn({ versionId: id, issue }, 'Archived hardware capture unavailable');
        return issue;
      }
    });
    const tracked = work.finally(() => this.pending.delete(id));
    this.pending.set(id, { promise: tracked, refresh });
    this.tail = tracked;
    return tracked;
  }

  private async cloneCapture(version: Version, sha256?: string): Promise<CaptureResult | null> {
    if (!sha256 || !version.server_clone_source || !version.manifest_sha256) return null;
    const source = await this.stored(version.server_clone_source);
    return source?.cfg_sha256 === sha256
      ? { ...source, manifest_sha256: version.manifest_sha256, registered_manifest: 1 }
      : null;
  }

  private async acquire(version: Version, signal: AbortSignal): Promise<CaptureResult> {
    const repository = await repositoryRecord(this.pool, version.repository_id);
    if (!this.access.configured || !repository?.enabled) {
      throw new AcquisitionError('repository_unavailable');
    }
    const session = await this.access.open(repository.endpoint, signal);
    const abort = () => session.close();
    signal.addEventListener('abort', abort, { once: true });
    try {
      signal.throwIfAborted();
      const reader = await session.openReader(version.archive_key);
      try {
        if (reader.sizeBytes !== Number(version.archive_size_bytes)) {
          throw new AcquisitionError('archive_integrity');
        }
        const source = {
          sizeBytes: reader.sizeBytes,
          read: (offset: number, length: number) => reader.read(offset, length, signal),
        };
        const zip = await inspectZip(
          source,
          {
            emulatorType: '86box',
            vmName: version.vm_name,
            manifestSha256: version.manifest_sha256,
          },
          this.policy,
        );
        const entry = zip.entries.find(({ name }) => name === '86box.cfg');
        const sha256 = zip.manifest.entries.find(({ path }) => path === '86box.cfg')?.sha256;
        if (!entry || !sha256) throw new AcquisitionError('cfg_missing');
        if (entry.uncompressedSize > configByteLimit || entry.compressedSize > configByteLimit) {
          throw new AcquisitionError('cfg_too_large');
        }
        const { data } = await readEntry(
          source,
          { ...entry, format: 'zip', limit: zip.directoryOffset },
          configByteLimit,
          { sha256, signal },
        );
        const current = await session.stat(version.archive_key);
        if (
          current?.sizeBytes !== reader.sizeBytes ||
          (reader.modifiedAt !== null &&
            current.modifiedAt != null &&
            current.modifiedAt !== reader.modifiedAt)
        ) {
          throw new AcquisitionError('archive_integrity');
        }
        return {
          cfg_bytes: data,
          cfg_sha256: createHash('sha256').update(data).digest('hex'),
          manifest_sha256: zip.manifestSha256,
          registered_manifest: Number(version.manifest_sha256 !== null),
        };
      } finally {
        if (!signal.aborted) await reader.close();
      }
    } finally {
      signal.removeEventListener('abort', abort);
      session.close();
    }
  }

  private async save(version: Version, capture: CaptureResult): Promise<void> {
    await withTransaction(this.pool, async (db) => {
      // Same lock order as deletion: VM fence, then version, then tombstone. No locks during SFTP.
      await db.execute('CALL assert_vm_not_deleting(?, ?, TRUE)', ['86box', version.vm_name]);
      const [rows] = await db.execute<Version[]>(
        `SELECT id, repository_id, archive_key, archive_size_bytes, archive_sha256
         FROM vm_versions WHERE id = ? AND emulator_type = '86box' AND vm_name = ?
           AND retired_at IS NULL FOR UPDATE`,
        [version.id, version.vm_name],
      );
      const target = rows[0];
      if (
        !target ||
        target.repository_id !== version.repository_id ||
        target.archive_key !== version.archive_key ||
        Number(target.archive_size_bytes) !== Number(version.archive_size_bytes) ||
        target.archive_sha256 !== version.archive_sha256
      )
        throw unavailable();
      const [deleted] = await db.execute<RowDataPacket[]>(
        'SELECT 1 FROM vm_version_deletions WHERE version_id = ? LOCK IN SHARE MODE',
        [version.id],
      );
      if (deleted.length) throw unavailable();
      const [previous] = await db.execute<Capture[]>(
        'SELECT cfg_sha256, manifest_sha256 FROM archived_86box_cfg WHERE version_id = ? FOR UPDATE',
        [version.id],
      );
      if (
        previous[0] &&
        (previous[0].cfg_sha256 !== capture.cfg_sha256 ||
          previous[0].manifest_sha256 !== capture.manifest_sha256)
      ) {
        throw new AcquisitionError('archive_integrity');
      }
      await db.execute(
        `INSERT INTO archived_86box_cfg
           (version_id, cfg_bytes, cfg_sha256, manifest_sha256, registered_manifest, acquired_at)
         VALUES (?, ?, ?, ?, ?, UTC_TIMESTAMP(3))
         ON DUPLICATE KEY UPDATE acquired_at = VALUES(acquired_at),
           registered_manifest = GREATEST(registered_manifest, VALUES(registered_manifest))`,
        [
          version.id,
          capture.cfg_bytes,
          capture.cfg_sha256,
          capture.manifest_sha256,
          capture.registered_manifest,
        ],
      );
    });
  }
}
