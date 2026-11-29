import {
  ExtractError,
  checkLocator,
  entrySize,
  readEntry,
  zipDataOffset,
  type EntryLocator,
  type ExtractSource,
} from '../archives/extract.js';
import { DiskError } from './errors.js';
import type { MemoryBudget, RawReader, Reservation } from './io.js';
import type { DiskPolicy } from './policy.js';

/**
 * The disk image file inside its archive, as random access (decision 0062).
 *
 * A stored ZIP entry and a TAR (OVA) member are slices of the archive object: their data offset is found from the
 * local header (checked against the central directory, as for any extraction) or the TAR header, and every read is
 * a read of the archive at that offset. A deflated ZIP entry cannot be read at an offset without inflating everything
 * before it; one small enough is inflated once into memory, against a process-wide budget, and checked against its
 * CRC-32 (and the manifest's SHA-256) before any of it is used. A larger one is refused.
 *
 * A larger deflated entry is read through a checkpoint index (decision 0063, `deflate/source.ts`), once one has been
 * prepared: `indexed` hands out a source for it, or none, and then the image needs preparing first. A larger one an M4
 * agent wrote seekable is read through its Embedded Seek Index (decision 0065, `deflate/seekable-source.ts`) when
 * `seekable` hands out a source for it, with no preparation; it is tried first. Nothing above this changes: every
 * kind has the same exact-read semantics.
 */

export type EntrySourceKind =
  | 'zip-stored'
  | 'tar-member'
  | 'zip-deflated-memory'
  | 'zip-deflated-index'
  | 'zip-deflated-seekable';

/** A source for a large deflated entry from its prepared index, or `null` when it has none (yet). */
export type IndexedOpener = (archive: ExtractSource, dataOffset: number) => EntrySource | null;

export interface EntrySource extends RawReader {
  readonly kind: EntrySourceKind;
  /** Whether the whole file was read and matched its checksum. */
  readonly verified: boolean;
  /** Whether reads cost nothing (the file is in memory), so that caching would only double it. */
  readonly inMemory: boolean;
  close(): void;
}

function sliceReader(
  archive: ExtractSource,
  kind: EntrySourceKind,
  start: number,
  size: number,
): EntrySource {
  return {
    kind,
    verified: false,
    inMemory: false,
    sizeBytes: size,
    async read(offset, length, signal) {
      if (
        !Number.isSafeInteger(offset) ||
        !Number.isSafeInteger(length) ||
        offset < 0 ||
        length < 0
      ) {
        throw new DiskError('disk_malformed', 'A read outside the image');
      }
      const end = Math.min(size, offset + length);
      if (offset > end) throw new DiskError('disk_malformed', 'A read outside the image');
      if (end === offset) return Buffer.alloc(0);
      const data = await archive.read(start + offset, end - offset, signal);
      if (data.length !== end - offset) {
        throw new DiskError('disk_malformed', 'The archive ended inside the image');
      }
      return data;
    },
    close: () => undefined,
  };
}

function memoryReader(data: Buffer, reservation: Reservation): EntrySource {
  let bytes: Buffer | null = data;
  return {
    kind: 'zip-deflated-memory',
    verified: true,
    inMemory: true,
    sizeBytes: data.length,
    async read(offset, length) {
      if (!bytes) throw new DiskError('disk_session_expired', 'The image was closed');
      if (offset < 0 || length < 0 || offset > bytes.length) {
        throw new DiskError('disk_malformed', 'A read outside the image');
      }
      return Buffer.from(bytes.subarray(offset, Math.min(bytes.length, offset + length)));
    },
    close() {
      bytes = null;
      reservation.release();
    },
  };
}

export async function openEntrySource(
  archive: ExtractSource,
  locator: EntryLocator,
  verifySha256: string | null,
  deflateBudget: MemoryBudget,
  policy: DiskPolicy,
  signal: AbortSignal,
  indexed?: IndexedOpener,
  seekable?: IndexedOpener,
): Promise<EntrySource> {
  try {
    checkLocator(archive, locator);
    if (locator.format === 'tar') {
      return sliceReader(archive, 'tar-member', locator.dataOffset, locator.sizeBytes);
    }
    const dataOffset = await zipDataOffset(archive, locator, signal);
    if (locator.method === 0) {
      return sliceReader(archive, 'zip-stored', dataOffset, locator.uncompressedSize);
    }
    if (locator.method !== 8) {
      throw new DiskError('disk_format_unsupported', 'An entry compressed with another method');
    }
    const size = entrySize(locator);
    if (size > policy.deflate.maxEntryBytes) {
      const source = seekable?.(archive, dataOffset) ?? indexed?.(archive, dataOffset) ?? null;
      if (source) return source;
      throw new DiskError(
        indexed ? 'disk_preparation_required' : 'disk_deflated_too_large',
        'A deflated image larger than the in-memory limit',
      );
    }
    const reservation = deflateBudget.reserve(size);
    try {
      const extracted = await readEntry(archive, locator, size, { signal, sha256: verifySha256 });
      if (extracted.truncated || extracted.data.length !== size) {
        throw new DiskError('disk_malformed', 'The image is shorter than its entry says');
      }
      return memoryReader(extracted.data, reservation);
    } catch (error) {
      reservation.release();
      throw error;
    }
  } catch (error) {
    if (error instanceof ExtractError) {
      if (error.kind === 'integrity')
        throw new DiskError('disk_malformed', 'The image fails its CRC-32');
      if (error.kind === 'encrypted' || error.kind === 'unsupported_compression') {
        throw new DiskError(
          'disk_format_unsupported',
          'The image is stored in a way that cannot be read',
        );
      }
      throw new DiskError('disk_malformed', 'The image entry is damaged');
    }
    throw error;
  }
}
