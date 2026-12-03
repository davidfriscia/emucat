import type { DiskSummary, FilesystemSummary } from '@emucat/contracts';
import type { FastifyBaseLogger } from 'fastify';
import type { ArchiveInspection, ResolvedEntry } from '../archives/inspection.js';
import { ApiError } from '../errors.js';
import { openEntrySource, type EntrySource } from './entry-source.js';
import { DiskError } from './errors.js';
import { openDisk, type VirtualDisk } from './formats/index.js';
import { FatFilesystem } from './fs/fat.js';
import { IsoFilesystem } from './fs/iso.js';
import { NtfsFilesystem, NtfsWorkers } from './fs/ntfs.js';
import { probeFilesystem } from './fs/probe.js';
import type { GuestFilesystem, GuestNode } from './fs/types.js';
import {
  CachedSource,
  MemoryBudget,
  ReadBudget,
  SliceSource,
  type ByteSource,
  type ReadContext,
  type Reservation,
} from './io.js';
import { readPartitions, type PartitionInfo } from './partitions.js';
import type { DiskPolicy } from './policy.js';
import { seekIndexSummary, type DeflatePreparations } from './deflate/preparations.js';
import { SeekableDeflateSource } from './deflate/seekable-source.js';

/**
 * Open disks (decision 0062). A person browsing a disk image makes many requests in a row; each would otherwise open
 * a repository connection, find the image in its archive, read the disk's header, tables and partitions, and open the
 * filesystem again. An open disk keeps that, and its block cache, for `idleMs` after its last request and never
 * longer than `maxAgeMs`; at most `max` are open, the least recently used idle one closing first.
 *
 * Identity. A disk is reused only by a request of the same user that resolved, through the archive index and the
 * version's row read again for that request, to the same archive (repository, key, size, SHA-256, modification time),
 * the same view and the same entry. Anything else opens its own.
 *
 * Nothing is written anywhere: the image is read through the repository connection, a bounded cache in memory and,
 * for a small deflated image only, a verified copy in memory.
 */

export interface OpenFilesystem {
  fs: GuestFilesystem;
  /** A directory's listing, cached on the open disk. */
  listing(handle: unknown, context: ReadContext): Promise<GuestNode[]>;
}

interface CachedListing {
  nodes: GuestNode[];
  reservation: Reservation;
}

/** One disk being opened, for every request waiting for it (`DiskSessions.open`). */
interface SharedOpen {
  promise: Promise<DiskSession>;
  controller: AbortController;
  waiters: number;
}

const LISTINGS_KEPT = 64;
const NODE_WEIGHT_BYTES = 256;

export class DiskSession {
  readonly createdAt: number;
  lastUsedAt: number;
  active = 0;
  closed = false;
  private idleTimer: NodeJS.Timeout | null = null;
  private readonly filesystems = new Map<string, Promise<GuestFilesystem>>();
  /** The filesystems once opened: closing the disk closes these at once, freeing their NTFS workers now. */
  private readonly opened = new Map<string, GuestFilesystem>();
  private readonly listings = new Map<string, CachedListing>();
  private checkedAt: number;

  constructor(
    readonly key: string,
    readonly resolved: ResolvedEntry,
    readonly summary: DiskSummary,
    readonly disk: VirtualDisk,
    readonly partitions: PartitionInfo[],
    private readonly entry: EntrySource,
    private readonly cache: CachedSource | null,
    private readonly closeArchive: () => void,
    private readonly checkArchive: () => Promise<void>,
    private readonly owner: DiskSessions,
    now: number,
  ) {
    this.createdAt = now;
    this.lastUsedAt = now;
    this.checkedAt = now;
  }

  /**
   * Checks that the archive is still the object this disk was opened from, at most once every `intervalMs`: a disk
   * kept open across requests reads through a connection opened before them.
   */
  async revalidate(now: number, intervalMs: number): Promise<void> {
    if (now - this.checkedAt < intervalMs) return;
    await this.checkArchive();
    this.checkedAt = now;
  }

  get cacheStats() {
    return this.cache?.stats() ?? null;
  }

  partition(id: string): PartitionInfo {
    const found = this.partitions.find((partition) => partition.id === id);
    if (!found) throw new DiskError('partition_not_found');
    return found;
  }

  filesystemSummary(id: string): FilesystemSummary {
    const found = this.summary.partitions.find((partition) => partition.id === id);
    if (!found) throw new DiskError('partition_not_found');
    return found.filesystem;
  }

  /** The partition's filesystem, opened once per open disk (again if its NTFS worker stopped). */
  async filesystem(id: string, context: ReadContext): Promise<OpenFilesystem> {
    const partition = this.partition(id);
    const summary = this.filesystemSummary(id);
    if (summary.status !== 'supported') {
      throw new DiskError(
        summary.status === 'malformed' ? 'filesystem_malformed' : 'filesystem_unsupported',
      );
    }
    let pending = this.filesystems.get(id);
    if (pending) {
      const existing = await pending.catch(() => null);
      if (existing && existing instanceof NtfsFilesystem && !existing.alive) {
        this.dropFilesystem(id, existing);
        pending = undefined;
      } else if (!existing) {
        this.filesystems.delete(id);
        pending = undefined;
      }
    }
    if (!pending) {
      pending = this.owner.openFilesystem(this.disk, partition, summary, context);
      this.filesystems.set(id, pending);
      pending.catch(() => this.filesystems.delete(id));
    }
    const fs = await pending;
    if (this.closed) {
      throw new DiskError('disk_session_expired');
    }
    this.opened.set(id, fs);
    return {
      fs,
      listing: (handle, readContext) => this.listing(id, fs, handle, readContext),
    };
  }

  /** Whether closing this disk would free an NTFS worker (decision 0062's slots). */
  get holdsNtfsWorker(): boolean {
    for (const fs of this.opened.values()) {
      if (fs instanceof NtfsFilesystem && fs.alive) return true;
    }
    return false;
  }

  private dropFilesystem(id: string, fs: GuestFilesystem): void {
    this.filesystems.delete(id);
    this.opened.delete(id);
    fs.close();
    for (const [key, cached] of this.listings) {
      if (key.startsWith(`${id}\0`)) {
        cached.reservation.release();
        this.listings.delete(key);
      }
    }
  }

  private async listing(
    id: string,
    fs: GuestFilesystem,
    handle: unknown,
    context: ReadContext,
  ): Promise<GuestNode[]> {
    const key = `${id}\0${fs.key(handle)}`;
    const cached = this.listings.get(key);
    if (cached) {
      this.listings.delete(key);
      this.listings.set(key, cached);
      return cached.nodes;
    }
    const nodes = await fs.list(handle, context);
    if (!this.closed) {
      const weight =
        nodes.reduce((sum, node) => sum + node.entry.name.length * 2, 0) +
        nodes.length * NODE_WEIGHT_BYTES;
      const reservation = this.owner.metadata.tryReserve(weight);
      if (reservation) {
        this.listings.set(key, { nodes, reservation });
        while (this.listings.size > LISTINGS_KEPT) {
          const [oldest, value] = this.listings.entries().next().value!;
          this.listings.delete(oldest);
          value.reservation.release();
        }
      }
    }
    return nodes;
  }

  /** Marks the start of a request. */
  begin(now: number): void {
    this.active += 1;
    this.lastUsedAt = now;
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
  }

  /** Marks the end of a request; an idle disk closes after `idleMs`. */
  end(now: number, idleMs: number): void {
    this.active -= 1;
    this.lastUsedAt = now;
    if (this.active === 0 && !this.closed) {
      this.idleTimer = setTimeout(() => this.owner.close(this), idleMs);
      this.idleTimer.unref();
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.idleTimer) clearTimeout(this.idleTimer);
    // Synchronously, so that a worker stopped for another disk (closeIdleNtfs) is already retiring when this returns:
    // its slot is free once its thread has exited, which the disk waiting for it waits for (M5-03).
    for (const fs of this.opened.values()) fs.close();
    this.opened.clear();
    // And those still opening, once they are (closing twice is harmless).
    for (const pending of this.filesystems.values()) {
      void pending.then((fs) => fs.close()).catch(() => undefined);
    }
    this.filesystems.clear();
    for (const cached of this.listings.values()) cached.reservation.release();
    this.listings.clear();
    this.cache?.close();
    this.disk.close();
    this.entry.close();
    this.closeArchive();
  }
}

export interface SessionStats {
  open: number;
  active: number;
  opening: number;
  cacheBytes: number;
  metadataBytes: number;
  deflateBytes: number;
  ntfsWorkers: number;
}

/** Codes of a repository connection that is gone, after which an open disk is opened again once. */
const CONNECTION_LOST = new Set([
  'server_repository_unavailable',
  'repository_error',
  'upload_interrupted',
  'repository_unreachable',
]);

export class DiskSessions {
  private readonly sessions = new Map<string, DiskSession>();
  /** The opening a new request for a disk joins: at most one per disk, and never one already stopped. */
  private readonly opening = new Map<string, SharedOpen>();
  /**
   * Every opening until it has settled, those replaced in `opening` or given up on included: they still hold a
   * repository connection and memory while they unwind, so they count against the open-disk limit and are waited for
   * on shutdown (M5.1, finding M5-07 of the independent M5 review).
   */
  private readonly inflight = new Set<SharedOpen>();
  private closing = false;
  readonly cacheMemory: MemoryBudget;
  readonly deflateMemory: MemoryBudget;
  readonly metadata: MemoryBudget;
  /** NTFS workers count against the same budget as everything else they share the process with. */
  readonly workerMemory: MemoryBudget;
  readonly ntfs: NtfsWorkers;
  /** Large deflated images read through a prepared index (decision 0063); none when not set. */
  deflate: DeflatePreparations | null = null;

  constructor(
    private readonly inspection: ArchiveInspection,
    private readonly log: FastifyBaseLogger,
    readonly policy: DiskPolicy,
    private readonly now: () => number = Date.now,
  ) {
    this.cacheMemory = new MemoryBudget(policy.cache.globalBytes);
    this.deflateMemory = new MemoryBudget(policy.deflate.globalBytes);
    this.metadata = new MemoryBudget(policy.sessions.metadataBytes);
    this.workerMemory = new MemoryBudget(policy.ntfsWorkers * policy.ntfs.reservationBytes);
    this.ntfs = new NtfsWorkers(policy, this.workerMemory, () => this.closeIdleNtfs());
  }

  stats(): SessionStats {
    let active = 0;
    for (const session of this.sessions.values()) active += session.active;
    return {
      open: this.sessions.size,
      active,
      opening: this.inflight.size,
      cacheBytes: this.cacheMemory.usedBytes,
      metadataBytes: this.metadata.usedBytes,
      deflateBytes: this.deflateMemory.usedBytes,
      ntfsWorkers: this.ntfs.count,
    };
  }

  static keyOf(userId: string, resolved: ResolvedEntry): string {
    const { identity } = resolved;
    return [
      userId,
      identity.versionId,
      identity.emulatorType,
      identity.vmName.toLowerCase(),
      identity.repositoryId,
      identity.archiveKey,
      identity.sizeBytes,
      identity.sha256,
      resolved.remoteModifiedAt ?? '',
      resolved.view,
      resolved.entry.path,
    ].join('\0');
  }

  /**
   * Runs `work` with the open disk of a resolved entry, opening it when there is none (or the one there is too old).
   * When a reused disk's repository connection turns out to be gone, it is opened again once.
   */
  async use<T>(
    userId: string,
    resolved: ResolvedEntry,
    signal: AbortSignal,
    work: (session: DiskSession) => Promise<T>,
  ): Promise<T> {
    const key = DiskSessions.keyOf(userId, resolved);
    for (let attempt = 0; ; attempt += 1) {
      const existing = this.sessions.get(key);
      const reused = existing !== undefined && !existing.closed;
      let session: DiskSession;
      if (
        existing &&
        !existing.closed &&
        this.now() - existing.createdAt < this.policy.sessions.maxAgeMs
      ) {
        session = existing;
      } else {
        if (existing) this.retire(existing);
        session = await this.open(key, resolved, signal);
      }
      session.begin(this.now());
      try {
        if (reused) await session.revalidate(this.now(), this.policy.sessions.revalidateMs);
        return await work(session);
      } catch (error) {
        if (error instanceof ApiError && error.code === 'archive_changed') {
          this.close(session);
          this.deflate?.invalidate(resolved);
          throw error;
        }
        if (error instanceof DiskError && error.code === 'disk_seek_index_rejected') {
          // Its seek index no longer serves this disk (decision 0065): what it decoded is dropped with it, and the
          // next request opens it again through the legacy path. Never back to the index: it is remembered as rejected.
          this.close(session);
          throw error;
        }
        // A read through a connection that ended (the NAS restarted, the network dropped) is reported by the SSH
        // layer as `upload_interrupted` or `repository_unreachable` (M3): without reopening, every later request of
        // this disk would fail the same way for as long as it is used.
        const connectionLost =
          reused &&
          attempt === 0 &&
          !signal.aborted &&
          error instanceof Error &&
          'code' in error &&
          CONNECTION_LOST.has((error as { code?: string }).code ?? '');
        if (connectionLost) {
          this.close(session);
          continue;
        }
        throw error;
      } finally {
        session.end(this.now(), this.policy.sessions.idleMs);
      }
    }
  }

  /** Closes a disk that is too old once nothing uses it; it is no longer found by new requests. */
  private retire(session: DiskSession): void {
    if (this.sessions.get(session.key) === session) this.sessions.delete(session.key);
    if (session.active === 0) session.close();
    else {
      const wait = setInterval(() => {
        if (session.active === 0) {
          clearInterval(wait);
          session.close();
        }
      }, 1000);
      wait.unref();
    }
  }

  close(session: DiskSession): void {
    if (this.sessions.get(session.key) === session) this.sessions.delete(session.key);
    if (session.active > 0) {
      this.retire(session);
      return;
    }
    session.close();
  }

  /**
   * Closes every open disk and stops every opening, then waits until each opening has settled: none registers a disk
   * afterwards, and whatever one had opened is closed by it. Requests after this are refused.
   */
  async closeAll(): Promise<void> {
    this.closing = true;
    for (const shared of this.inflight)
      shared.controller.abort(new DiskError('disk_busy', 'Disk Explorer is closing'));
    for (const session of [...this.sessions.values()]) {
      this.sessions.delete(session.key);
      session.close();
    }
    await Promise.allSettled([...this.inflight].map((shared) => shared.promise));
  }

  /**
   * Stops an NTFS worker by closing the least recently used idle disk that holds a live one. A disk without one is left
   * open: closing it would free nothing (and was what happened before M5, so that a refusal followed anyway). The
   * worker's slot is free once its thread has exited.
   */
  private closeIdleNtfs(): boolean {
    const idle = [...this.sessions.values()]
      .filter((session) => session.active === 0 && session.holdsNtfsWorker)
      .sort((a, b) => a.lastUsedAt - b.lastUsedAt);
    const first = idle[0];
    if (!first) return false;
    this.close(first);
    return true;
  }

  private makeRoom(): void {
    while (this.sessions.size + this.inflight.size >= this.policy.sessions.max) {
      const idle = [...this.sessions.values()]
        .filter((session) => session.active === 0)
        .sort((a, b) => a.lastUsedAt - b.lastUsedAt)[0];
      if (!idle) throw new DiskError('disk_busy', 'Every open disk is in use');
      this.close(idle);
    }
  }

  /**
   * Opens a disk once for every request that asks for it at the same time. The opening is not any one request's: it
   * stops only when every request waiting for it has gone (M5: it used to run under the first request's signal, so
   * that request's cancellation failed every other one waiting, as `request_cancelled` or, during the SSH
   * connection, as `repository_unreachable`). An opening already stopped is never joined.
   */
  private open(key: string, resolved: ResolvedEntry, signal: AbortSignal): Promise<DiskSession> {
    if (signal.aborted) return Promise.reject(signal.reason ?? new Error('Cancelled'));
    if (this.closing) return Promise.reject(new DiskError('disk_busy', 'Disk Explorer is closing'));
    let shared = this.opening.get(key);
    if (!shared || shared.controller.signal.aborted) {
      // A stopped opening is no longer joined, but it is still counted until it has settled (in `inflight`).
      this.makeRoom();
      const controller = new AbortController();
      const opened: SharedOpen = {
        controller,
        waiters: 0,
        promise: this.openNew(key, resolved, controller.signal).finally(() => {
          if (this.opening.get(key) === opened) this.opening.delete(key);
          this.inflight.delete(opened);
        }),
      };
      // Everyone may have gone when it fails: that is not an unhandled rejection.
      opened.promise.catch(() => undefined);
      this.opening.set(key, opened);
      this.inflight.add(opened);
      shared = opened;
    }
    const joined = shared;
    joined.waiters += 1;
    return new Promise<DiskSession>((resolve, reject) => {
      let settled = false;
      const settle = () => {
        if (settled) return false;
        settled = true;
        joined.waiters -= 1;
        signal.removeEventListener('abort', onAbort);
        return true;
      };
      const onAbort = () => {
        if (!settle()) return;
        if (joined.waiters === 0) joined.controller.abort(signal.reason);
        reject(signal.reason ?? new Error('Cancelled'));
      };
      signal.addEventListener('abort', onAbort, { once: true });
      joined.promise.then(
        (session) => settle() && resolve(session),
        (error: unknown) => settle() && reject(error),
      );
    });
  }

  private async openNew(
    key: string,
    resolved: ResolvedEntry,
    signal: AbortSignal,
  ): Promise<DiskSession> {
    const archive = await this.inspection.openArchive(resolved, signal);
    let entry: EntrySource | null = null;
    try {
      const open = () =>
        openEntrySource(
          archive.source,
          resolved.locator,
          resolved.verifySha256,
          this.deflateMemory,
          this.policy,
          signal,
          this.deflate ? this.deflate.opener(resolved) : undefined,
          this.deflate ? this.deflate.seekableOpener(resolved) : undefined,
        );
      entry = await open();
      const memberName =
        resolved.locator.format === 'zip'
          ? resolved.locator.name.split('/').at(-1)
          : resolved.entry.name;
      let image: OpenedImage;
      try {
        image = await openImage(entry, this, signal, memberName);
      } catch (error) {
        if (!(error instanceof DiskError) || error.code !== 'disk_seek_index_rejected') throw error;
        // The seek index was rejected while the image was being opened (decision 0065). It is now remembered as such,
        // so the entry opens once more through the legacy path, which may need preparing; never twice.
        entry.close();
        entry = null;
        entry = await open();
        image = await openImage(entry, this, signal, memberName);
      }
      const summary: DiskSummary = {
        entry: {
          view: resolved.view,
          path: resolved.entry.path,
          name: resolved.entry.name,
          sizeBytes: entry.sizeBytes,
          source: entry.kind,
          seekIndex: entry instanceof SeekableDeflateSource ? seekIndexSummary(entry.index) : null,
        },
        ...image.summary,
      };
      if (signal.aborted || this.closing) {
        // Everyone gave up just as it opened, or Disk Explorer is closing: nothing is kept (a newer opening may already
        // be under way). The entry and the archive are closed below.
        image.cache?.close();
        image.disk.close();
        throw signal.aborted
          ? (signal.reason ?? new Error('Cancelled'))
          : new DiskError('disk_busy', 'Disk Explorer is closing');
      }
      const session = new DiskSession(
        key,
        resolved,
        summary,
        image.disk,
        image.partitions,
        entry,
        image.cache,
        archive.close,
        archive.check,
        this,
        this.now(),
      );
      this.sessions.set(key, session);
      this.log.info(
        {
          versionId: resolved.identity.versionId,
          format: image.disk.format,
          scheme: summary.scheme,
          partitions: summary.partitions.length,
          source: entry.kind,
          readBytes: image.readBytes,
          reads: image.reads,
          ...(entry instanceof SeekableDeflateSource
            ? {
                restartPoints: entry.index.starts.length - 1,
                segmentsDecoded: entry.stats.decodes,
                compressedRead: entry.stats.compressedRead,
              }
            : {}),
        },
        'Disk image opened',
      );
      return session;
    } catch (error) {
      entry?.close();
      archive.close();
      throw error;
    }
  }

  /** Opens a partition's filesystem. The caller closes it, or keeps it on its open disk. */
  openFilesystem(
    disk: VirtualDisk,
    partition: PartitionInfo,
    summary: FilesystemSummary,
    context: ReadContext,
  ): Promise<GuestFilesystem> {
    return openFilesystem(disk, partition, summary, context, this.policy, this.ntfs);
  }
}

/** What opening an image found, before it is tied to an archive entry. */
export interface OpenedImage {
  cache: CachedSource | null;
  disk: VirtualDisk;
  partitions: PartitionInfo[];
  summary: Omit<DiskSummary, 'entry'>;
  readBytes: number;
  reads: number;
}

/**
 * Opens a disk image file: its format, its partition table, and a first look at each partition's filesystem (FAT and
 * ISO 9660 are opened for their label and facts, NTFS only once browsed, since it takes a worker). On failure,
 * everything it opened is closed again; the entry itself is the caller's.
 */
export async function openImage(
  entry: EntrySource,
  owner: Pick<DiskSessions, 'policy' | 'cacheMemory' | 'metadata' | 'ntfs'>,
  signal: AbortSignal,
  memberName?: string,
): Promise<OpenedImage> {
  const { policy } = owner;
  const cache = entry.inMemory
    ? null
    : new CachedSource(
        entry,
        owner.cacheMemory,
        policy.cache.blockBytes,
        policy.cache.perSessionBytes,
      );
  const file: ByteSource =
    cache ?? new CachedSource(entry, owner.cacheMemory, policy.cache.blockBytes, 0);
  const context = {
    signal,
    budget: new ReadBudget(
      policy.listingReadBytes,
      policy.readsPerOperation,
      policy.cache.blockBytes,
    ),
    policy,
    metadata: owner.metadata,
  };
  let disk: VirtualDisk | null = null;
  try {
    disk = await openDisk(file, context, memberName);
    const layout = await readPartitions(disk, context, policy);
    if (disk.format === 'raw' && layout.scheme === 'none') {
      throw new DiskError('disk_not_recognized');
    }
    if (disk.format === 'raw' && layout.scheme === 'mbr' && layout.partitions.length === 0) {
      // A boot record's signature over an empty table is not a disk: any file may end a sector with 55 AA.
      throw new DiskError('disk_not_recognized', 'An MBR without partitions');
    }
    const partitions = [];
    for (const partition of layout.partitions) {
      const volume = new SliceSource(
        disk,
        partition.startBytes,
        partition.sizeBytes,
        'partition_table_malformed',
      );
      let filesystem: FilesystemSummary;
      try {
        filesystem = await probeFilesystem(volume, context);
      } catch (error) {
        if (!(error instanceof DiskError) || error.code === 'disk_read_budget_exceeded')
          throw error;
        filesystem = {
          type: 'unknown',
          status: 'malformed',
          reason: error.code,
          label: null,
          facts: [],
        };
      }
      if (filesystem.status === 'supported' && filesystem.type !== 'ntfs') {
        // FAT and ISO 9660 open from a few sectors; their label and facts belong in the summary.
        try {
          const fs = await openFilesystem(disk, partition, filesystem, context, policy, owner.ntfs);
          filesystem = { ...filesystem, label: fs.label, facts: fs.facts };
          fs.close();
        } catch (error) {
          if (!(error instanceof DiskError) || error.code === 'disk_read_budget_exceeded')
            throw error;
          filesystem = { ...filesystem, status: 'malformed', reason: error.code };
        }
      }
      partitions.push({ ...partition, filesystem });
    }
    if (
      disk.format === 'raw' &&
      layout.scheme === 'mbr' &&
      partitions.every(
        (partition) =>
          partition.filesystem.type === 'unknown' && partition.typeLabel.endsWith(' Unknown'),
      )
    ) {
      // Structure, not a signature: a raw disk's MBR names a known partition type or holds a known filesystem.
      throw new DiskError('disk_not_recognized', 'An MBR of unknown partitions only');
    }
    return {
      cache,
      disk,
      partitions: layout.partitions,
      summary: {
        disk: {
          format: disk.format,
          label: disk.label,
          virtualSizeBytes: disk.sizeBytes,
          sectorSize: 512,
          facts: disk.facts,
        },
        scheme: layout.scheme,
        schemeFacts: layout.facts,
        partitions,
        warnings: [...disk.warnings, ...layout.warnings],
        integrity: entry.verified
          ? 'entry-crc'
          : entry.kind === 'zip-deflated-seekable'
            ? 'segments'
            : 'selective',
      },
      readBytes: context.budget.usedBytes,
      reads: context.budget.usedReads,
    };
  } catch (error) {
    disk?.close();
    cache?.close();
    throw error;
  }
}

export function openFilesystem(
  disk: VirtualDisk,
  partition: PartitionInfo,
  summary: FilesystemSummary,
  context: ReadContext,
  policy: DiskPolicy,
  ntfs: NtfsWorkers,
): Promise<GuestFilesystem> {
  const volume = new SliceSource(
    disk,
    partition.startBytes,
    partition.sizeBytes,
    'filesystem_malformed',
  );
  switch (summary.type) {
    case 'fat12':
    case 'fat16':
    case 'fat32':
      return FatFilesystem.open(volume, context, policy);
    case 'iso9660':
    case 'high-sierra':
      return IsoFilesystem.open(volume, context, policy);
    case 'ntfs':
      return NtfsFilesystem.open(volume, context, policy, ntfs);
    default:
      return Promise.reject(new DiskError('filesystem_unsupported'));
  }
}
