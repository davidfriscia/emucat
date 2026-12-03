import { once } from 'node:events';
import { PassThrough } from 'node:stream';
import {
  ARCHIVE_PREVIEW_HEADERS,
  DISK_EXPLORE_MIN_BYTES,
  detectContent,
  findPdfHeader,
  type ArchiveEntryQuery,
  type ArchivePreviewMode,
  type DiskAccess,
  type DiskPreparation,
  type DiskQuery,
  type DiskSummary,
  type GuestEntryDetails,
  type GuestEntryQuery,
  type GuestListingQuery,
  type GuestListingResponse,
  type GuestPreviewQuery,
  type VmIdentity,
} from '@emucat/contracts';
import type { FastifyBaseLogger } from 'fastify';
import {
  SNIFF_BYTES,
  extractProblem,
  formatBytes,
  operationSignal,
  Slots,
  type ArchiveExplorer,
  type Download,
  type Preview,
} from '../archives/explorer.js';
import { cancelledError, type ArchiveInspection } from '../archives/inspection.js';
import { DEFAULT_ARCHIVE_POLICY, type ArchivePolicy } from '../archives/policy.js';
import { prepareImage } from '../archives/preview-image.js';
import { ApiError } from '../errors.js';
import { DiskError, diskProblem } from './errors.js';
import type { GuestNode } from './fs/types.js';
import { ReadBudget, type ReadContext } from './io.js';
import { DEFAULT_DISK_POLICY, type DiskPolicy } from './policy.js';
import { DeflatePreparations } from './deflate/preparations.js';
import { DiskSessions, type DiskSession, type OpenFilesystem } from './session.js';

/**
 * Disk Image Explorer (decision 0062): the guest filesystems of a disk image inside a version's archive, browsed by
 * the server over its own repository connection, read-only and diskless. Administrators only, like Archive Explorer,
 * whose index authorizes every request: the version's row is read again and the image resolved through the index
 * before an open disk is used.
 *
 * Bounds. Listings and summaries take one of `maxConcurrent` disk slots (with a short queue); previews and downloads
 * of guest files take Archive Explorer's own preview and download slots, so that its memory bound holds. Each operation
 * has a deadline and a read budget, and stops at once when the browser goes away.
 *
 * Logs name the version, the disk's format and sizes; never a guest file's name, path or contents.
 */

interface Resolved {
  session: DiskSession;
  open: OpenFilesystem;
  node: GuestNode;
}

const sortNodes = (nodes: GuestNode[]) =>
  [...nodes].sort((a, b) => {
    const ad = a.entry.type === 'directory' ? 0 : 1;
    const bd = b.entry.type === 'directory' ? 0 : 1;
    if (ad !== bd) return ad - bd;
    const al = a.entry.name.toLowerCase();
    const bl = b.entry.name.toLowerCase();
    if (al !== bl) return al < bl ? -1 : 1;
    return a.entry.name < b.entry.name ? -1 : a.entry.name > b.entry.name ? 1 : 0;
  });

export class DiskExplorer {
  readonly sessions: DiskSessions;
  readonly preparations: DeflatePreparations;
  private readonly operations: Slots;
  private readonly previews: Slots;
  private readonly downloads: Slots;

  constructor(
    private readonly inspection: ArchiveInspection,
    archiveExplorer: ArchiveExplorer,
    private readonly log: FastifyBaseLogger,
    private readonly policy: DiskPolicy = DEFAULT_DISK_POLICY,
    private readonly archivePolicy: ArchivePolicy = DEFAULT_ARCHIVE_POLICY,
  ) {
    this.sessions = new DiskSessions(inspection, log, policy);
    this.preparations = new DeflatePreparations(inspection, log, policy);
    this.sessions.deflate = this.preparations;
    this.operations = new Slots(policy.maxConcurrent, 'disk_busy', policy.maxQueued);
    ({ previews: this.previews, downloads: this.downloads } = archiveExplorer.slots);
  }

  /** Closes every disk, and waits for every disk still opening to stop (M5-07). */
  async close(): Promise<void> {
    // Disks first, as before: closing them (and stopping their openings) starts now; preparations then stop too.
    const drained = this.sessions.closeAll();
    this.preparations.close();
    await drained;
  }

  /** The version a preparation belongs to: its id is usable under that version only. */
  private static scopeOf(vm: VmIdentity, versionId: string): string {
    return [vm.emulatorType, vm.vmName.toLowerCase(), versionId].join('\0');
  }

  private async resolveEntry(
    vm: VmIdentity,
    versionId: string,
    query: ArchiveEntryQuery,
    request?: AbortSignal,
  ) {
    const { signal, dispose } = operationSignal(request, this.policy.timeoutMs);
    try {
      return await this.inspection.entry(vm, versionId, query.view, query.path, signal);
    } catch (error) {
      if (signal.aborted)
        throw signal.reason instanceof ApiError ? signal.reason : cancelledError();
      throw error;
    } finally {
      dispose();
    }
  }

  /** How a file of the archive would be read as a disk image (decision 0063). Reads nothing of the image. */
  async access(
    vm: VmIdentity,
    versionId: string,
    query: ArchiveEntryQuery,
    request?: AbortSignal,
  ): Promise<DiskAccess> {
    const resolved = await this.resolveEntry(vm, versionId, query, request);
    if (resolved.entry.sizeBytes !== null && resolved.entry.sizeBytes < DISK_EXPLORE_MIN_BYTES) {
      throw diskProblem(new DiskError('disk_not_recognized', 'Too small for a disk'));
    }
    return this.preparations.access(resolved);
  }

  /** Starts, or joins, preparing a large deflated image for this user. */
  async startPreparation(
    userId: string,
    vm: VmIdentity,
    versionId: string,
    query: ArchiveEntryQuery,
    request?: AbortSignal,
  ): Promise<DiskPreparation> {
    const resolved = await this.resolveEntry(vm, versionId, query, request);
    try {
      return this.preparations.start(userId, DiskExplorer.scopeOf(vm, versionId), resolved);
    } catch (error) {
      throw diskProblem(error);
    }
  }

  async preparationStatus(
    userId: string,
    vm: VmIdentity,
    versionId: string,
    id: string,
  ): Promise<DiskPreparation> {
    try {
      return this.preparations.status(userId, DiskExplorer.scopeOf(vm, versionId), id);
    } catch (error) {
      throw diskProblem(error);
    }
  }

  async cancelPreparation(
    userId: string,
    vm: VmIdentity,
    versionId: string,
    id: string,
  ): Promise<DiskPreparation> {
    try {
      return this.preparations.cancel(userId, DiskExplorer.scopeOf(vm, versionId), id);
    } catch (error) {
      throw diskProblem(error);
    }
  }

  private listingBudget(): ReadBudget {
    return new ReadBudget(
      this.policy.listingReadBytes,
      this.policy.readsPerOperation,
      this.policy.cache.blockBytes,
    );
  }

  /** A budget for a guest file's data of `bytes` bytes, beyond what finding it may read. */
  private contentBudget(bytes: number): ReadBudget {
    return new ReadBudget(
      this.policy.listingReadBytes + 2 * bytes,
      this.policy.readsPerOperation + Math.ceil(bytes / 512),
      this.policy.cache.blockBytes,
    );
  }

  private async bounded<T>(
    slots: Slots,
    timeoutMs: number,
    request: AbortSignal | undefined,
    work: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    const release = await slots.take(request);
    const { signal, dispose } = operationSignal(request, timeoutMs);
    try {
      return await work(signal);
    } catch (error) {
      if (signal.aborted)
        throw signal.reason instanceof ApiError ? signal.reason : cancelledError();
      throw diskProblem(extractProblem(error));
    } finally {
      dispose();
      release();
    }
  }

  private async withDisk<T>(
    userId: string,
    vm: VmIdentity,
    versionId: string,
    query: DiskQuery,
    signal: AbortSignal,
    work: (session: DiskSession) => Promise<T>,
  ): Promise<T> {
    const resolved = await this.inspection.entry(vm, versionId, query.view, query.path, signal);
    return this.sessions.use(userId, resolved, signal, work);
  }

  private async resolve(
    session: DiskSession,
    partition: string,
    path: string[],
    context: ReadContext,
  ): Promise<{ open: OpenFilesystem; node: GuestNode | null }> {
    const open = await session.filesystem(partition, context);
    let handle: unknown = open.fs.root();
    let node: GuestNode | null = null;
    for (const [index, name] of path.entries()) {
      const nodes = await open.listing(handle, context);
      let found: GuestNode | null = null;
      for (const candidate of nodes) {
        if (candidate.entry.name !== name) continue;
        if (found) throw new DiskError('guest_entry_ambiguous');
        found = candidate;
      }
      if (!found) throw new DiskError('guest_entry_not_found');
      const last = index === path.length - 1;
      if (!found.entry.readable) throw new DiskError('guest_entry_unsupported');
      if (!last && found.entry.type !== 'directory') {
        throw new DiskError(
          found.entry.type === 'link' ? 'guest_entry_unsupported' : 'guest_entry_not_directory',
        );
      }
      node = found;
      handle = found.handle;
    }
    return { open, node };
  }

  private async resolveFile(
    session: DiskSession,
    query: GuestEntryQuery,
    context: ReadContext,
  ): Promise<Resolved> {
    const { open, node } = await this.resolve(session, query.partition, query.guestPath, context);
    if (!node) throw new DiskError('guest_entry_not_file');
    if (node.entry.type === 'directory') throw new DiskError('guest_entry_not_file');
    if (node.entry.type !== 'file') throw new DiskError('guest_entry_unsupported');
    return { session, open, node };
  }

  async summary(
    userId: string,
    vm: VmIdentity,
    versionId: string,
    query: DiskQuery,
    request?: AbortSignal,
  ): Promise<DiskSummary> {
    return this.bounded(this.operations, this.policy.timeoutMs, request, (signal) =>
      this.withDisk(userId, vm, versionId, query, signal, async (session) => session.summary),
    );
  }

  async list(
    userId: string,
    vm: VmIdentity,
    versionId: string,
    query: GuestListingQuery,
    request?: AbortSignal,
  ): Promise<GuestListingResponse> {
    return this.bounded(this.operations, this.policy.timeoutMs, request, (signal) =>
      this.withDisk(userId, vm, versionId, query, signal, async (session) => {
        const context = { signal, budget: this.listingBudget() };
        const { open, node } = await this.resolve(
          session,
          query.partition,
          query.guestPath,
          context,
        );
        if (node && node.entry.type !== 'directory')
          throw new DiskError('guest_entry_not_directory');
        const nodes = sortNodes(await open.listing(node ? node.handle : open.fs.root(), context));
        const page = nodes.slice(query.offset, query.offset + query.limit);
        const next = query.offset + page.length;
        return {
          partition: query.partition,
          path: query.guestPath,
          entries: page.map((item) => item.entry),
          total: nodes.length,
          nextOffset: next < nodes.length ? next : null,
          volume: { type: open.fs.type, label: open.fs.label, facts: open.fs.facts },
        };
      }),
    );
  }

  async details(
    userId: string,
    vm: VmIdentity,
    versionId: string,
    query: GuestEntryQuery,
    request?: AbortSignal,
  ): Promise<GuestEntryDetails> {
    return this.bounded(this.previews, this.archivePolicy.preview.timeoutMs, request, (signal) =>
      this.withDisk(userId, vm, versionId, query, signal, async (session) => {
        const context = { signal, budget: this.contentBudget(SNIFF_BYTES) };
        const { open, node } = await this.resolveFile(session, query, context);
        const { entry, facts } = await open.fs.details(node, context);
        const size = entry.sizeBytes ?? 0;
        const head =
          size === 0
            ? Buffer.alloc(0)
            : await open.fs.read(node, 0, Math.min(size, SNIFF_BYTES), context);
        const detected = detectContent(entry.name, head);
        const { preview, download } = this.archivePolicy;
        const modes: ArchivePreviewMode[] = [];
        const unavailable: Record<string, string> = {};
        if (detected.kind === 'image') {
          if (size <= preview.imageBytes) modes.push('image');
          else unavailable.image = `Images are previewed up to ${formatBytes(preview.imageBytes)}.`;
        } else if (detected.kind === 'pdf') {
          if (size <= preview.pdfBytes) modes.push('pdf');
          else unavailable.pdf = `PDF files are previewed up to ${formatBytes(preview.pdfBytes)}.`;
        } else if (detected.kind === 'markdown') {
          modes.push('rendered', 'text');
        } else if (detected.kind === 'text') {
          modes.push('text');
        }
        modes.push('hex');
        return {
          view: session.resolved.view,
          entry: {
            name: entry.name,
            path: query.guestPath.join('/'),
            type: 'file',
            sizeBytes: size,
            compressedSizeBytes: null,
            method: null,
            sha256: null,
            modifiedAt: entry.modifiedAt,
            childCount: null,
          },
          compression: 'stored',
          crc32: null,
          manifestSha256: null,
          detected: {
            kind: detected.kind,
            format: detected.format,
            language: detected.language,
            encoding: detected.encoding,
          },
          modes,
          unavailable,
          hex: { seekable: true, maxOffset: Math.max(0, size - 1), windowBytes: preview.hexBytes },
          download: {
            allowed: download.maxBytes > 0 && size <= download.maxBytes,
            maxBytes: download.maxBytes,
          },
          limits: {
            textBytes: preview.textBytes,
            imageBytes: preview.imageBytes,
            pdfBytes: preview.pdfBytes,
            imagePixels: preview.imagePixels,
          },
          guest: {
            partition: query.partition,
            path: query.guestPath,
            filesystem: open.fs.type,
            entry,
            facts,
          },
        };
      }),
    );
  }

  /** The file's exact size: an NTFS listing may show its index's copy, which can be stale. */
  private async exactSize(resolved: Resolved, context: ReadContext): Promise<number> {
    if (resolved.node.entry.sizeExact && resolved.node.entry.sizeBytes !== null)
      return resolved.node.entry.sizeBytes;
    const { entry } = await resolved.open.fs.details(resolved.node, context);
    if (entry.sizeBytes === null) throw new DiskError('guest_entry_unsupported');
    resolved.node = { ...resolved.node, entry };
    return entry.sizeBytes;
  }

  async preview(
    userId: string,
    vm: VmIdentity,
    versionId: string,
    query: GuestPreviewQuery,
    request?: AbortSignal,
  ): Promise<Preview> {
    const { preview } = this.archivePolicy;
    const window =
      query.kind === 'text'
        ? preview.textBytes
        : query.kind === 'hex'
          ? preview.hexBytes
          : query.kind === 'image'
            ? preview.imageBytes
            : preview.pdfBytes;
    return this.bounded(this.previews, preview.timeoutMs, request, (signal) =>
      this.withDisk(userId, vm, versionId, query, signal, async (session) => {
        const context = { signal, budget: this.contentBudget(window) };
        const resolved = await this.resolveFile(session, query, context);
        const size = await this.exactSize(resolved, context);
        const read = async (start: number, maxBytes: number) => {
          const length = Math.max(0, Math.min(maxBytes, size - start));
          const pieces: Buffer[] = [];
          for (let done = 0; done < length;) {
            const take = Math.min(this.policy.maxReadBytes, length - done);
            pieces.push(await resolved.open.fs.read(resolved.node, start + done, take, context));
            done += take;
          }
          return Buffer.concat(pieces, length);
        };
        const headers = (start: number, data: Buffer): Record<string, string> => ({
          [ARCHIVE_PREVIEW_HEADERS.offset]: String(start),
          [ARCHIVE_PREVIEW_HEADERS.length]: String(data.length),
          [ARCHIVE_PREVIEW_HEADERS.total]: String(size),
          [ARCHIVE_PREVIEW_HEADERS.truncated]: String(start + data.length < size),
          // A guest filesystem keeps no checksum of a file: a whole read is complete, never verified.
          [ARCHIVE_PREVIEW_HEADERS.integrity]:
            start === 0 && data.length === size ? 'complete' : 'partial',
        });

        if (query.kind === 'text' || query.kind === 'hex') {
          const start = query.kind === 'hex' ? query.offset : 0;
          if (start > 0 && start >= size)
            throw new ApiError(
              422,
              'preview_offset_unsupported',
              'The offset is outside the file.',
            );
          const data = await read(start, window);
          return {
            body: data,
            contentType: 'application/octet-stream',
            headers: headers(start, data),
          };
        }
        if (size > window)
          throw new ApiError(413, 'preview_too_large', 'This file is too large to preview.');
        const data = await read(0, window);
        if (query.kind === 'pdf') {
          if (findPdfHeader(data.subarray(0, 1024)) < 0) {
            throw new ApiError(
              415,
              'preview_unavailable',
              'This file cannot be previewed this way.',
            );
          }
          return { body: data, contentType: 'application/octet-stream', headers: headers(0, data) };
        }
        const image = await prepareImage(
          data,
          resolved.node.entry.name,
          { maxPixels: preview.imagePixels, timeoutMs: preview.timeoutMs },
          signal,
        );
        return {
          body: image.body,
          contentType: image.contentType,
          headers: {
            ...headers(0, data),
            [ARCHIVE_PREVIEW_HEADERS.length]: String(image.body.length),
            [ARCHIVE_PREVIEW_HEADERS.format]: image.format,
            [ARCHIVE_PREVIEW_HEADERS.width]: String(image.width),
            [ARCHIVE_PREVIEW_HEADERS.height]: String(image.height),
            [ARCHIVE_PREVIEW_HEADERS.converted]: String(image.converted),
          },
        };
      }),
    );
  }

  /**
   * One guest file, streamed in pieces of at most `maxReadBytes`. Returned once its first piece is ready, so that a
   * failure found before then is an ordinary error response; with `Content-Length` set, a download that fails later
   * can never complete in the browser.
   */
  async download(
    userId: string,
    vm: VmIdentity,
    versionId: string,
    query: GuestEntryQuery,
    request?: AbortSignal,
  ): Promise<Download> {
    const { download } = this.archivePolicy;
    const release = await this.downloads.take(request);
    const { signal, abort, dispose } = operationSignal(request, download.timeoutMs);
    const finish = () => {
      dispose();
      release();
    };
    const out = new PassThrough({ highWaterMark: this.policy.maxReadBytes });
    let markReady: (value: { name: string; size: number }) => void = () => undefined;
    let failEarly: (error: unknown) => void = () => undefined;
    const ready = new Promise<{ name: string; size: number }>((resolve, reject) => {
      markReady = resolve;
      failEarly = reject;
    });
    let started = false;
    out.once('close', () => {
      if (!out.writableFinished) abort(cancelledError());
    });
    const job = this.withDisk(userId, vm, versionId, query, signal, async (session) => {
      const finding = { signal, budget: this.listingBudget() };
      const resolved = await this.resolveFile(session, query, finding);
      const size = await this.exactSize(resolved, finding);
      if (download.maxBytes === 0 || size > download.maxBytes) {
        throw new ApiError(
          413,
          'download_too_large',
          'This file is larger than a single download may be.',
        );
      }
      const context = { signal, budget: this.contentBudget(size) };
      const begin = () => {
        if (started) return;
        started = true;
        markReady({ name: resolved.node.entry.name, size });
      };
      for (let done = 0; done < size;) {
        const take = Math.min(this.policy.maxReadBytes, size - done);
        const piece = await resolved.open.fs.read(resolved.node, done, take, context);
        done += take;
        const more = out.write(piece);
        begin();
        if (!more) await once(out, 'drain', { signal });
      }
      begin();
      out.end();
      return { size, partition: query.partition };
    });
    job
      .then(({ size, partition }) => {
        this.log.info({ versionId, partition, bytes: size }, 'Guest file downloaded');
      })
      .catch((error: unknown) => {
        const mapped = signal.aborted
          ? signal.reason instanceof ApiError
            ? signal.reason
            : cancelledError()
          : diskProblem(extractProblem(error));
        if (!started) failEarly(mapped);
        else {
          const code = mapped instanceof ApiError ? mapped.code : 'internal_error';
          this.log[code === 'request_cancelled' ? 'info' : 'error'](
            { versionId, partition: query.partition, code },
            'A guest file download stopped before it was complete; the browser does not have the whole file',
          );
          out.destroy(mapped instanceof Error ? mapped : new Error('Download failed'));
        }
      })
      .finally(finish);
    const { name, size } = await ready;
    return { stream: out, fileName: name, sizeBytes: size };
  }
}
