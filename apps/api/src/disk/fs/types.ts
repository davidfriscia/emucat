import type { DiskFact, FilesystemType, GuestEntry } from '@emucat/contracts';
import type { ReadContext } from '../io.js';

/**
 * A guest filesystem as Disk Image Explorer reads it: directories listed whole (within the policy's bounds) and files
 * read at an offset. A handle is the filesystem's own reference to an entry (a FAT first cluster, an ISO extent, an
 * NTFS file record with its sequence number); it never leaves the server and is never taken from a request: a request
 * names entries by their path, which is resolved again, name by name, every time.
 */
export interface GuestNode<H = unknown> {
  entry: GuestEntry;
  handle: H;
}

export interface GuestFilesystem<H = unknown> {
  readonly type: FilesystemType;
  readonly label: string | null;
  readonly facts: DiskFact[];
  /** What the filesystem holds in memory beyond its parsed directories, estimated. */
  readonly weightBytes: number;
  root(): H;
  /** A stable key of a directory's handle, for caching its listing. */
  key(handle: H): string;
  list(directory: H, context: ReadContext): Promise<GuestNode<H>[]>;
  /** Exactly `length` bytes of a file from `offset`; the caller keeps the range inside the file's size. */
  read(file: GuestNode<H>, offset: number, length: number, context: ReadContext): Promise<Buffer>;
  /** What only this filesystem knows of an entry, for its Info panel; may read its metadata. */
  details(
    node: GuestNode<H>,
    context: ReadContext,
  ): Promise<{ entry: GuestEntry; facts: DiskFact[] }>;
  close(): void;
}

/** A directory entry's timestamp without a zone (FAT, High Sierra), as ISO 8601 local time. */
export function localTime(
  year: number,
  month: number,
  day: number,
  hour = 0,
  minute = 0,
  second = 0,
): string | null {
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 61) {
    return null;
  }
  const pad = (value: number, width = 2) => String(value).padStart(width, '0');
  return `${pad(year, 4)}-${pad(month)}-${pad(day)}T${pad(hour)}:${pad(minute)}:${pad(second)}`;
}

export function entry(
  partial: Partial<GuestEntry> & Pick<GuestEntry, 'name' | 'type'>,
): GuestEntry {
  return {
    sizeBytes: null,
    sizeExact: true,
    modifiedAt: null,
    createdAt: null,
    accessedAt: null,
    attributes: [],
    shortName: null,
    readable: true,
    unsupported: null,
    ...partial,
  };
}
