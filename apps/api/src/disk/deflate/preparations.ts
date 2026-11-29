import { randomBytes } from 'node:crypto';
import type { DiskAccess, DiskPreparation, DiskPreparationState } from '@emucat/contracts';
import type { FastifyBaseLogger } from 'fastify';
import {
  ExtractError,
  checkLocator,
  zipDataOffset,
  type ExtractSource,
} from '../../archives/extract.js';
import type { ArchiveInspection, ResolvedEntry } from '../../archives/inspection.js';
import { ApiError } from '../../errors.js';
import type { EntrySource } from '../entry-source.js';
import { DiskError } from '../errors.js';
import { MemoryBudget, type Reservation } from '../io.js';
import { indexUpperBound, type DiskPolicy } from '../policy.js';
import { probeDiskHead } from './head-probe.js';
import { parseSeekIndex, type SeekIndex } from './esi.js';
import { buildIndex, engineProblem, type DeflateIndex } from './index.js';
import { DecodeSlots, SeekableDeflateSource } from './seekable-source.js';
import { IndexedDeflateSource } from './source.js';
import { EngineError, EngineWorkers, extract } from './workers.js';

/**
 * Preparing large deflated disk images (decision 0063): the index cache, the shared builds, and the preparations
 * people ask for.
 *
 * **Identity.** An index is bound to exactly the archive object and entry it was built from: the repository, the
 * archive's key, size, catalogued SHA-256 and modification time in the repository (as the open disks of decision 0062
 * are), and the entry's name, local header offset, compressed and uncompressed sizes, CRC-32 and method. Archives are
 * immutable once published (decision 0055), and a replaced one has another size or time (or is caught by the CRC-32 of
 * a build); an in-place change that keeps both is not detectable by a cache, and no stronger claim is made. The cache
 * is shared by everyone, since what it holds is derived from the archive alone; every request is authorized and
 * resolves its own entry (the version's row read again) before it is used.
 *
 * **Builds.** One per index key at a time: everyone asking for the same entry waits for the same build. At most
 * `maxBuilds` run, `maxQueuedBuilds` wait (beyond, `disk_preparation_busy`). Before a build starts, its index's upper
 * bound is reserved in the cache's budget, idle indexes being dropped to make room (`disk_resource_limit` when nothing
 * can be); the reservation shrinks to the index's real size when it is published, and is released if it fails. A
 * build is published only after the whole stream was checked and the archive was confirmed, with one `STAT`, to be the
 * object it opened. A failed or cancelled build leaves nothing behind.
 *
 * **Preparations.** A preparation is one person's request for an index: an opaque id, made here, held in memory,
 * usable only by the user who made it and only under the version it was made for. Each one is a consumer of its build.
 * Cancelling one, or a browser that stops asking about it for `heartbeatMs`, removes that consumer only; when the last
 * consumer of a build is gone, the build is stopped (worker ended, reads settled, connection closed, reservation
 * released). A server restart forgets every index and preparation: they are memory only, and nothing is persisted.
 */

const MiB = 1024 * 1024;

interface CachedIndex {
  key: string;
  archive: string;
  index: DeflateIndex;
  reservation: Reservation;
  lastUsedAt: number;
  pins: number;
  dropped: boolean;
}

/** Built indexes, bounded by bytes, dropped when idle; one in use is kept alive until released. */
export class DeflateIndexCache {
  private readonly entries = new Map<string, CachedIndex>();

  constructor(
    readonly memory: MemoryBudget,
    private readonly idleMs: number,
    private readonly now: () => number,
  ) {}

  get size(): number {
    return this.entries.size;
  }

  has(key: string): boolean {
    return this.entries.has(key);
  }

  peek(key: string): DeflateIndex | null {
    return this.entries.get(key)?.index ?? null;
  }

  /** The index of `key`, pinned until `release` is called. */
  acquire(key: string): { index: DeflateIndex; release: () => void } | null {
    const entry = this.entries.get(key);
    if (!entry) return null;
    entry.pins += 1;
    entry.lastUsedAt = this.now();
    this.entries.delete(key);
    this.entries.set(key, entry);
    let released = false;
    return {
      index: entry.index,
      release: () => {
        if (released) return;
        released = true;
        entry.pins -= 1;
        entry.lastUsedAt = this.now();
        if (entry.dropped && entry.pins === 0) entry.reservation.release();
      },
    };
  }

  /** Room for an index of at most `bytes`: idle indexes are dropped, oldest first, until it fits. */
  admit(bytes: number): Reservation | null {
    let reservation = this.memory.tryReserve(bytes);
    while (!reservation) {
      const idle = [...this.entries.values()].find((entry) => entry.pins === 0);
      if (!idle) return null;
      this.drop(idle);
      reservation = this.memory.tryReserve(bytes);
    }
    return reservation;
  }

  /** Publishes a built index in place of its admission, which was at least its size. */
  publish(key: string, archive: string, index: DeflateIndex, admission: Reservation): void {
    admission.release();
    const reservation = this.memory.reserve(index.bytes);
    const existing = this.entries.get(key);
    if (existing) this.drop(existing);
    this.entries.set(key, {
      key,
      archive,
      index,
      reservation,
      lastUsedAt: this.now(),
      pins: 0,
      dropped: false,
    });
  }

  private drop(entry: CachedIndex): void {
    if (this.entries.get(entry.key) === entry) this.entries.delete(entry.key);
    if (entry.dropped) return;
    entry.dropped = true;
    if (entry.pins === 0) entry.reservation.release();
  }

  /** Forgets every index of an archive, as when it was found replaced. Readers using one keep it until they end. */
  invalidateArchive(archive: string): number {
    let count = 0;
    for (const entry of [...this.entries.values()]) {
      if (entry.archive === archive) {
        this.drop(entry);
        count += 1;
      }
    }
    return count;
  }

  sweep(): void {
    const now = this.now();
    for (const entry of [...this.entries.values()]) {
      if (entry.pins === 0 && now - entry.lastUsedAt >= this.idleMs) this.drop(entry);
    }
  }

  clear(): void {
    for (const entry of [...this.entries.values()]) this.drop(entry);
  }
}

interface Build {
  key: string;
  archive: string;
  resolved: ResolvedEntry;
  state: DiskPreparationState;
  compressedDone: number;
  queuedAt: number;
  error: string | null;
  consumers: Set<string>;
  controller: AbortController;
  admission: Reservation | null;
  timer: NodeJS.Timeout | null;
  index: DeflateIndex | null;
}

interface Preparation {
  id: string;
  userId: string;
  scope: string;
  resolved: ResolvedEntry;
  key: string;
  build: Build | null;
  createdAt: number;
  lastSeenAt: number;
  /** Set once the preparation ended for this person, whatever the build does next. */
  final: { state: DiskPreparationState; error: string | null; at: number } | null;
}

export interface PreparationStats {
  builds: number;
  running: number;
  queued: number;
  preparations: number;
  indexes: number;
  indexBytes: number;
  segmentBytes: number;
  workers: number;
  workerBytes: number;
  seekDecodes: number;
  seekDecodesQueued: number;
  seekIndexesRejected: number;
}

/** What a deflated entry's seek index allows (decision 0065). */
export type SeekIndexUse =
  { index: SeekIndex } | { ignored: 'unsupported' | 'invalid' | 'rejected'; reason: string };

/** The archive part of an index key: one repository object. */
export function archiveIdentityOf(resolved: ResolvedEntry): string {
  const { identity } = resolved;
  return JSON.stringify([
    identity.repositoryId,
    identity.archiveKey,
    identity.sizeBytes,
    identity.sha256,
    resolved.remoteModifiedAt,
  ]);
}

/** The key of a deflated ZIP entry's index, or `null` for anything else. */
export function indexKeyOf(resolved: ResolvedEntry): string | null {
  const { locator } = resolved;
  if (locator.format !== 'zip' || locator.method !== 8) return null;
  return JSON.stringify([
    archiveIdentityOf(resolved),
    locator.name,
    locator.localHeaderOffset,
    locator.compressedSize,
    locator.uncompressedSize,
    locator.crc32 >>> 0,
    locator.method,
  ]);
}

const problemCode = (error: unknown): string => {
  if (error instanceof DiskError) return error.code;
  if (error instanceof EngineError) return engineProblem(error.code).code;
  if (error instanceof ApiError) return error.code;
  if (error instanceof ExtractError) {
    return error.kind === 'integrity'
      ? 'disk_entry_integrity'
      : error.kind === 'encrypted' || error.kind === 'unsupported_compression'
        ? 'disk_format_unsupported'
        : 'disk_malformed';
  }
  if (error && typeof error === 'object' && 'code' in error) {
    const code = (error as { code?: unknown }).code;
    // A lost repository connection says so (M3), rather than blaming the engine's worker.
    if (
      code === 'server_repository_unavailable' ||
      code === 'repository_error' ||
      code === 'upload_interrupted' ||
      code === 'repository_unreachable'
    ) {
      return code;
    }
  }
  return 'disk_worker_failed';
};

/** What the Disk overview shows of a seek index. */
export function seekIndexSummary(index: SeekIndex) {
  return {
    version: index.version,
    intervalBytes: index.intervalBytes,
    restartPoints: index.starts.length - 1,
    bytes: index.payloadBytes,
  };
}

export class DeflatePreparations {
  readonly workers: EngineWorkers;
  readonly cache: DeflateIndexCache;
  readonly segmentMemory: MemoryBudget;
  /** Segment decodes of seekable images (decision 0065), across every open disk. */
  readonly decodeSlots: DecodeSlots;
  /**
   * Entries (by index key) whose seek index did not match their compressed data when read, and why: from then on they
   * are read through the legacy path, never through that index again, until the server restarts. Bounded; the oldest
   * is forgotten first.
   */
  private readonly rejectedSeekIndexes = new Map<string, string>();
  /** Index keys whose ignored seek index has been logged, so that it is logged once. */
  private readonly reportedSeekIndexes = new Set<string>();
  private readonly builds = new Map<string, Build>();
  private readonly queue: Build[] = [];
  private running = 0;
  private readonly preparations = new Map<string, Preparation>();
  private readonly sweeper: NodeJS.Timeout;
  private closed = false;

  constructor(
    private readonly inspection: ArchiveInspection,
    private readonly log: FastifyBaseLogger,
    readonly policy: DiskPolicy,
    private readonly now: () => number = Date.now,
  ) {
    const index = policy.index;
    this.workers = new EngineWorkers(
      index,
      new MemoryBudget(index.workers * index.workerReservationBytes),
    );
    this.cache = new DeflateIndexCache(new MemoryBudget(index.cacheBytes), index.idleMs, now);
    this.segmentMemory = new MemoryBudget(index.segmentCacheBytes);
    this.decodeSlots = new DecodeSlots(policy.seekable.decodes, policy.seekable.maxQueuedDecodes);
    this.sweeper = setInterval(() => this.sweep(), 5_000);
    this.sweeper.unref();
  }

  stats(): PreparationStats {
    return {
      builds: this.builds.size,
      running: this.running,
      queued: this.queue.length,
      preparations: this.preparations.size,
      indexes: this.cache.size,
      indexBytes: this.cache.memory.usedBytes,
      segmentBytes: this.segmentMemory.usedBytes,
      workers: this.workers.count,
      workerBytes: this.workers.memory.usedBytes,
      seekDecodes: this.decodeSlots.active,
      seekDecodesQueued: this.decodeSlots.queued,
      seekIndexesRejected: this.rejectedSeekIndexes.size,
    };
  }

  /**
   * The seek index of a deflated ZIP entry, checked against its central record, or why it is not used; `null` when the
   * entry has none. Cheap (the record is in the archive index already): nothing is read or decoded.
   */
  seekIndex(resolved: ResolvedEntry): SeekIndexUse | null {
    const { locator } = resolved;
    if (locator.format !== 'zip' || locator.method !== 8 || !locator.seekIndex) return null;
    const key = indexKeyOf(resolved) ?? '';
    const rejected = this.rejectedSeekIndexes.get(key);
    if (rejected !== undefined) return { ignored: 'rejected', reason: rejected };
    let use: SeekIndexUse;
    const record = locator.seekIndex;
    if (!record.payload) {
      use = { ignored: 'invalid', reason: record.problem ?? 'record' };
    } else if ((locator.flags & 1) !== 0) {
      use = { ignored: 'invalid', reason: 'encrypted' };
    } else {
      const parsed = parseSeekIndex(
        record.payload,
        {
          compressedSize: locator.compressedSize,
          uncompressedSize: locator.uncompressedSize,
          crc32: locator.crc32,
        },
        this.policy.seekable.maxIntervalBytes,
      );
      use =
        'index' in parsed
          ? { index: parsed.index }
          : { ignored: parsed.problem.status, reason: parsed.problem.reason };
    }
    if ('ignored' in use && !this.reportedSeekIndexes.has(key)) {
      if (this.reportedSeekIndexes.size >= this.policy.seekable.rejectedKept) {
        this.reportedSeekIndexes.clear();
      }
      this.reportedSeekIndexes.add(key);
      this.log.info(
        { versionId: resolved.identity.versionId, status: use.ignored, reason: use.reason },
        'Seek index not used: the image is read through the legacy path',
      );
    }
    return use;
  }

  /** Stops using an entry's seek index, found not to match its compressed data. */
  rejectSeekIndex(resolved: ResolvedEntry, reason: string): void {
    const key = indexKeyOf(resolved);
    if (!key) return;
    this.rejectedSeekIndexes.delete(key);
    this.rejectedSeekIndexes.set(key, reason);
    while (this.rejectedSeekIndexes.size > this.policy.seekable.rejectedKept) {
      const oldest = this.rejectedSeekIndexes.keys().next().value as string;
      this.rejectedSeekIndexes.delete(oldest);
    }
    this.log.warn(
      { versionId: resolved.identity.versionId, reason },
      'Seek index rejected: its segments do not match it; the legacy path is used from now on',
    );
  }

  /** A source for an entry through its valid seek index, or `null` when it has none it can use. */
  seekableOpener(
    resolved: ResolvedEntry,
  ): (archive: ExtractSource, dataOffset: number) => EntrySource | null {
    return (archive, dataOffset) => {
      const use = this.seekIndex(resolved);
      const { locator } = resolved;
      if (!use || !('index' in use) || locator.format !== 'zip') return null;
      return new SeekableDeflateSource(
        archive,
        dataOffset,
        {
          compressedSize: locator.compressedSize,
          uncompressedSize: locator.uncompressedSize,
          crc32: locator.crc32,
        },
        use.index,
        this.decodeSlots,
        this.segmentMemory,
        {
          segmentsPerSource: this.policy.seekable.segmentsPerSource,
          decodeTimeoutMs: this.policy.seekable.decodeTimeoutMs,
        },
        (reason) => this.rejectSeekIndex(resolved, reason),
      );
    };
  }

  /** How an entry's bytes are read, and whether its index is ready. Starts nothing. */
  access(resolved: ResolvedEntry): DiskAccess {
    const { locator } = resolved;
    const compressed = locator.format === 'zip' ? locator.compressedSize : locator.sizeBytes;
    const size = locator.format === 'zip' ? locator.uncompressedSize : locator.sizeBytes;
    let access: DiskAccess['access'];
    if (locator.format === 'tar' || (locator.format === 'zip' && locator.method === 0)) {
      access = 'direct';
    } else if (locator.method !== 8 || (locator.flags & 1) !== 0) {
      access = 'unsupported';
    } else if (size <= this.policy.deflate.maxEntryBytes) {
      access = 'memory';
    } else {
      access = 'index';
    }
    // A small entry is still inflated whole and checked against its CRC-32, even when seekable: it costs little more
    // than one segment, and proves more.
    const seek = access === 'index' ? this.seekIndex(resolved) : null;
    if (seek && 'index' in seek) access = 'seekable';
    const key = indexKeyOf(resolved);
    const ready =
      access === 'index' ? key !== null && this.cache.has(key) : access !== 'unsupported';
    const build = key ? this.builds.get(key) : undefined;
    return {
      entry: {
        view: resolved.view,
        path: resolved.entry.path,
        name: resolved.entry.name,
        compressedSizeBytes: compressed,
        sizeBytes: size,
      },
      access,
      ready,
      preparing: build !== undefined && !ready,
      autoPrepare:
        access === 'index' && compressed <= this.policy.index.autoPrepareMaxCompressedBytes,
      autoPrepareMaxCompressedBytes: this.policy.index.autoPrepareMaxCompressedBytes,
      seekIndex: seek && 'index' in seek ? seekIndexSummary(seek.index) : null,
      seekIndexIgnored: seek && 'ignored' in seek ? seek.ignored : null,
    };
  }

  /** A source for an entry from its prepared index, pinned for as long as the source is open; or `null`. */
  opener(
    resolved: ResolvedEntry,
  ): (archive: ExtractSource, dataOffset: number) => EntrySource | null {
    return (archive, dataOffset) => {
      const key = indexKeyOf(resolved);
      if (!key) return null;
      const pinned = this.cache.acquire(key);
      if (!pinned) return null;
      return new IndexedDeflateSource(
        archive,
        dataOffset,
        pinned.index,
        pinned.release,
        this.workers,
        this.policy.index,
        this.segmentMemory,
      );
    };
  }

  /** Forgets every index and stops every build of an archive found replaced in the repository. */
  invalidate(resolved: ResolvedEntry): void {
    const archive = archiveIdentityOf(resolved);
    const dropped = this.cache.invalidateArchive(archive);
    for (const build of this.builds.values()) {
      if (build.archive === archive) {
        build.controller.abort(new ApiError(409, 'archive_changed', 'archive_changed'));
      }
    }
    if (dropped > 0) {
      this.log.info({ versionId: resolved.identity.versionId, dropped }, 'Deflate indexes dropped');
    }
  }

  /**
   * Starts (or joins) the preparation of an entry for a user, under the version `scope` names. The entry was resolved
   * through an authorized index by the caller.
   */
  start(userId: string, scope: string, resolved: ResolvedEntry): DiskPreparation {
    if (this.closed) throw new DiskError('disk_preparation_busy', 'Closed');
    const access = this.access(resolved);
    if (access.access === 'unsupported') throw new DiskError('disk_format_unsupported');
    const key = indexKeyOf(resolved);
    // Only a preparation still under way is joined or counted: one whose build ended (even if no sweep has noticed
    // yet) says nothing about what is in the cache now.
    const mine = [...this.preparations.values()].filter(
      (preparation) =>
        preparation.userId === userId &&
        preparation.final === null &&
        preparation.build !== null &&
        !this.isFinal(preparation.build.state),
    );
    // Asking again for what is already being prepared for this person joins it rather than adding another.
    const same = mine.find((preparation) => preparation.key === key && preparation.scope === scope);
    if (same) {
      same.lastSeenAt = this.now();
      return this.snapshot(same);
    }
    if (mine.length >= this.policy.index.preparations.perUser) {
      throw new DiskError('disk_preparation_busy', 'Too many preparations for one user');
    }
    if (this.preparations.size >= this.policy.index.preparations.max) {
      this.sweep();
      if (this.preparations.size >= this.policy.index.preparations.max) {
        throw new DiskError('disk_preparation_busy', 'Too many preparations');
      }
    }
    const now = this.now();
    const preparation: Preparation = {
      id: randomBytes(16).toString('base64url'),
      userId,
      scope,
      resolved,
      key: key ?? '',
      build: null,
      createdAt: now,
      lastSeenAt: now,
      final: null,
    };
    if (access.access !== 'index' || (key && this.cache.has(key))) {
      // Nothing to build: the image is read directly, from memory, or its index is ready.
      preparation.final = { state: 'ready', error: null, at: now };
    } else {
      preparation.build = this.buildFor(key as string, resolved);
      preparation.build.consumers.add(preparation.id);
    }
    this.preparations.set(preparation.id, preparation);
    return this.snapshot(preparation);
  }

  /** A preparation of this user under this version, or a refusal that says nothing about anyone else's. */
  private mine(userId: string, scope: string, id: string): Preparation {
    const preparation = this.preparations.get(id);
    if (!preparation || preparation.userId !== userId || preparation.scope !== scope) {
      throw new DiskError('disk_preparation_not_found');
    }
    return preparation;
  }

  status(userId: string, scope: string, id: string): DiskPreparation {
    const preparation = this.mine(userId, scope, id);
    preparation.lastSeenAt = this.now();
    return this.snapshot(preparation);
  }

  cancel(userId: string, scope: string, id: string): DiskPreparation {
    const preparation = this.mine(userId, scope, id);
    if (!preparation.final) this.leave(preparation, 'cancelled');
    const result = this.snapshot(preparation);
    this.preparations.delete(id);
    return result;
  }

  private leave(
    preparation: Preparation,
    state: 'cancelled' | 'failed',
    error: string | null = null,
  ) {
    preparation.final = { state, error, at: this.now() };
    const build = preparation.build;
    if (!build) return;
    build.consumers.delete(preparation.id);
    if (build.consumers.size === 0 && !this.isFinal(build.state)) {
      build.controller.abort(new DiskError('disk_preparation_cancelled'));
    }
  }

  private isFinal(state: DiskPreparationState): boolean {
    return state === 'ready' || state === 'failed' || state === 'cancelled';
  }

  private snapshot(preparation: Preparation): DiskPreparation {
    const build = preparation.build;
    const { locator } = preparation.resolved;
    const compressedTotal = locator.format === 'zip' ? locator.compressedSize : locator.sizeBytes;
    const sizeBytes = locator.format === 'zip' ? locator.uncompressedSize : locator.sizeBytes;
    const state = preparation.final?.state ?? build?.state ?? 'ready';
    const error = preparation.final ? preparation.final.error : (build?.error ?? null);
    const index =
      state === 'ready'
        ? (build?.index ?? (preparation.key ? this.cache.peek(preparation.key) : null))
        : null;
    return {
      id: preparation.id,
      entry: {
        view: preparation.resolved.view,
        path: preparation.resolved.entry.path,
        name: preparation.resolved.entry.name,
      },
      state,
      compressedDone:
        state === 'ready' ? compressedTotal : Math.min(build?.compressedDone ?? 0, compressedTotal),
      compressedTotal,
      sizeBytes,
      elapsedMs: Math.max(0, (preparation.final?.at ?? this.now()) - preparation.createdAt),
      error,
      index: index ? { checkpoints: index.count, bytes: index.bytes } : null,
    };
  }

  private buildFor(key: string, resolved: ResolvedEntry): Build {
    const existing = this.builds.get(key);
    if (existing && !this.isFinal(existing.state)) return existing;
    if (
      this.running >= this.policy.index.maxBuilds &&
      this.queue.length >= this.policy.index.maxQueuedBuilds
    ) {
      throw new DiskError('disk_preparation_busy', 'The build queue is full');
    }
    const size = resolved.locator.format === 'zip' ? resolved.locator.uncompressedSize : 0;
    const bound = Math.min(
      indexUpperBound(this.policy.index, size),
      this.policy.index.maxIndexBytes,
    );
    const admission = this.cache.admit(bound);
    if (!admission) throw new DiskError('disk_resource_limit', 'No room for another index');
    const build: Build = {
      key,
      archive: archiveIdentityOf(resolved),
      resolved,
      state: 'queued',
      compressedDone: 0,
      queuedAt: this.now(),
      error: null,
      consumers: new Set(),
      controller: new AbortController(),
      admission,
      timer: null,
      index: null,
    };
    build.timer = setTimeout(
      () => build.controller.abort(new DiskError('disk_preparation_timeout')),
      this.policy.index.buildTimeoutMs,
    );
    build.timer.unref();
    build.controller.signal.addEventListener(
      'abort',
      () => {
        const index = this.queue.indexOf(build);
        if (index >= 0) {
          this.queue.splice(index, 1);
          this.finish(build, build.controller.signal.reason);
        }
      },
      { once: true },
    );
    this.builds.set(key, build);
    this.queue.push(build);
    this.pump();
    return build;
  }

  private pump(): void {
    while (!this.closed && this.running < this.policy.index.maxBuilds && this.queue.length > 0) {
      const build = this.queue.shift() as Build;
      this.running += 1;
      void this.run(build).finally(() => {
        this.running -= 1;
        this.pump();
      });
    }
  }

  private async run(build: Build): Promise<void> {
    const signal = build.controller.signal;
    const { resolved } = build;
    const { locator } = resolved;
    if (locator.format !== 'zip') return this.finish(build, new DiskError('disk_worker_failed'));
    const started = this.now();
    try {
      build.state = 'detecting';
      const archive = await this.inspection.openArchive(resolved, signal);
      try {
        checkLocator(archive.source, locator);
        const dataOffset = await zipDataOffset(archive.source, locator, signal);
        await this.probe(archive.source, dataOffset, resolved, signal);
        build.state = 'reading';
        const index = await buildIndex({
          archive: archive.source,
          dataOffset,
          compressedSize: locator.compressedSize,
          uncompressedSize: locator.uncompressedSize,
          crc32: locator.crc32,
          policy: this.policy.index,
          workers: this.workers,
          signal,
          onProgress: (done) => {
            build.compressedDone = done;
            if (done >= locator.compressedSize) build.state = 'verifying';
          },
        });
        build.state = 'verifying';
        // The bytes indexed are the object that was opened: one STAT on the same connection.
        await archive.check();
        signal.throwIfAborted();
        this.cache.publish(build.key, build.archive, index, build.admission as Reservation);
        build.admission = null;
        build.index = index;
        build.state = 'ready';
        this.log.info(
          {
            versionId: resolved.identity.versionId,
            compressedBytes: locator.compressedSize,
            uncompressedBytes: locator.uncompressedSize,
            checkpoints: index.count,
            indexBytes: index.bytes,
            maxCheckpointGap: index.stats.maxCheckpointGap,
            ms: Math.round(this.now() - started),
          },
          'Deflate index prepared',
        );
      } finally {
        archive.close();
      }
      this.finish(build, null);
    } catch (error) {
      this.finish(build, signal.aborted ? signal.reason : error);
    }
  }

  /** Inflates the entry's first bytes and refuses what cannot be a disk before reading the rest. */
  private async probe(
    archive: ExtractSource,
    dataOffset: number,
    resolved: ResolvedEntry,
    signal: AbortSignal,
  ): Promise<void> {
    const { locator } = resolved;
    if (locator.format !== 'zip') return;
    const index = this.policy.index;
    const inputLength = Math.min(locator.compressedSize, index.headProbeCompressedBytes);
    const length = Math.min(locator.uncompressedSize, index.headProbeBytes);
    const input = await archive.read(dataOffset, inputLength, signal);
    if (input.length !== inputLength) throw new DiskError('disk_malformed', 'Truncated entry');
    let head: Buffer;
    try {
      head = await extract(
        this.workers,
        {
          bitOffset: 0,
          window: Buffer.alloc(0),
          windowLength: 0,
          windowDeflated: false,
          input,
          skip: 0,
          length,
        },
        index.extractTimeoutMs,
        signal,
      );
    } catch (error) {
      if (error instanceof EngineError) {
        throw new DiskError(
          error.code === 'memory' ? 'disk_resource_limit' : 'disk_deflate_invalid',
        );
      }
      throw error;
    }
    await probeDiskHead(head, locator.uncompressedSize, this.policy, signal);
  }

  private finish(build: Build, error: unknown): void {
    if (build.timer) clearTimeout(build.timer);
    build.timer = null;
    build.admission?.release();
    build.admission = null;
    if (error) {
      const code = problemCode(error);
      build.state = code === 'disk_preparation_cancelled' ? 'cancelled' : 'failed';
      build.error = build.state === 'failed' ? code : null;
      if (build.state === 'failed') {
        this.log.warn(
          { versionId: build.resolved.identity.versionId, code },
          'A disk image could not be prepared',
        );
      }
    } else if (build.state !== 'ready') {
      build.state = 'failed';
      build.error = 'disk_worker_failed';
    }
    if (this.builds.get(build.key) === build) this.builds.delete(build.key);
  }

  /** Drops idle indexes, consumers whose browser stopped asking, and preparations long finished. */
  sweep(): void {
    this.cache.sweep();
    const now = this.now();
    const { heartbeatMs, retentionMs } = this.policy.index.preparations;
    for (const preparation of [...this.preparations.values()]) {
      if (!preparation.final) {
        const build = preparation.build;
        if (build && this.isFinal(build.state)) {
          preparation.final = { state: build.state, error: build.error, at: now };
        } else if (now - preparation.lastSeenAt >= heartbeatMs) {
          this.leave(preparation, 'cancelled');
          this.preparations.delete(preparation.id);
          continue;
        }
      }
      if (
        preparation.final &&
        now - Math.max(preparation.final.at, preparation.lastSeenAt) >= retentionMs
      ) {
        this.preparations.delete(preparation.id);
      }
    }
  }

  close(): void {
    this.closed = true;
    clearInterval(this.sweeper);
    for (const build of [...this.builds.values()]) {
      build.controller.abort(new DiskError('disk_preparation_cancelled', 'Shutting down'));
    }
    this.preparations.clear();
    this.cache.clear();
    this.workers.close();
  }
}

export { MiB };
