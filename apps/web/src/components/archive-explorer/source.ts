import { DISK_EXPLORER_ERROR_TEXT } from '@emucat/contracts';
import type {
  ArchiveEntry,
  ArchiveEntryDetails,
  ArchivePreviewKind,
  ArchiveView,
  DiskFact,
  DiskPartition,
  DiskSummary,
  FilesystemType,
  GuestEntry,
  VmIdentity,
} from '@emucat/contracts';
import {
  downloadArchiveFile,
  downloadGuestFile,
  fetchArchiveEntry,
  fetchArchivePreview,
  fetchGuestEntry,
  fetchGuestPreview,
  type ArchivePreviewBytes,
} from '../../api';
import type { LocalArchiveClient } from '../../archive-local/client';
import type { LocalDetails, LocalImageRead } from '../../archive-local/engine';
import { LocalArchiveError } from '../../archive-local/errors';
import type { LocalArchiveFormat, LocalEntry } from '../../archive-local/model';

/**
 * Where a file's bytes come from (decision 0058). Archive Explorer shows two kinds of file with the same panel and
 * the same viewers:
 *
 * - `remote`: a file of the version's archive, read by the server over its repository connection (decision 0056).
 * - `nested`: a file inside an archive that is itself inside the version's archive, read in the browser's archive
 *   worker from bytes it already holds. Nothing about it is ever sent back to the server.
 * - `guest`: a file of a guest filesystem inside a disk image file of the version's archive, read by the server
 *   from the image where it lies (decision 0062).
 *
 * Both produce the server's own shapes (`ArchiveEntryDetails`, `ArchivePreviewBytes`), so the viewers need not know
 * which one they show; what differs, and must not be confused, is what an integrity result means. `integrityScope`
 * says it.
 */

/** One segment of a file's location, for the breadcrumb: a directory, an archive, a disk image or a partition. */
export interface Crumb {
  label: string;
  kind: 'archive' | 'disk' | 'partition' | 'directory' | 'file' | 'root';
  /** The tree row it stands for, or `null` for the root. */
  rowKey: string | null;
}

/** The archive a nested file is in, for its information panel. */
export interface NestedContainer {
  archiveId: string;
  name: string;
  format: LocalArchiveFormat;
  depth: number;
  payloadBytes: number;
  checksummed: boolean;
  /** Each archive from the outermost nested one to this one, as the breadcrumb names them. */
  chain: string[];
  /** Their ids, outermost first: what must stay in memory while this file is shown. */
  archiveIds: string[];
}

/** What is known of the disk a file is on, or a disk image file itself, for its information panel. */
export interface DiskContext {
  summary: DiskSummary;
  /** A guest file's partition and its path in it; `null` for the image file itself. */
  partition: DiskPartition | null;
  guestPath: string[] | null;
  volume: { type: FilesystemType; label: string | null; facts: DiskFact[] } | null;
}

export interface FileSource {
  /** Unique within the dialog: a file panel is mounted once per key. */
  key: string;
  name: string;
  /** The path to show, across archive boundaries: `utilities.zip › docs › a.txt`. */
  displayPath: string;
  location: Crumb[];
  origin: 'remote' | 'nested' | 'guest';
  /**
   * `server`: checked by the server against the archive's CRC-32 and, where known, the EmuCat manifest's SHA-256.
   * `nested-crc`: checked in the browser against the CRC-32 the nested archive records, which detects damage but
   * proves nothing about who made it. `nested-none`: the nested format records no checksum (TAR). `guest-none`: a
   * guest filesystem records no checksum of its files, and the disk image's own checksums cover the whole image only.
   */
  integrityScope: 'server' | 'nested-crc' | 'nested-none' | 'guest-none';
  /** What the listing said, shown while the details load or when the entry cannot be read. */
  listing: ArchiveEntry;
  /** Why the entry cannot be read at all (nested entries only), or `null`. */
  problem: string | null;
  container: NestedContainer | null;
  /** When the file is itself an archive or a disk image the tree can open: the row to expand. */
  archiveRowKey: string | null;
  /** What that row opens as. */
  browseAs?: 'archive' | 'disk';
  /** A disk image file whose disk is known, or a guest file: its disk, for the information panel. */
  disk?: DiskContext | null;
  details(signal: AbortSignal): Promise<ArchiveEntryDetails>;
  preview(
    kind: Exclude<ArchivePreviewKind, 'hex'>,
    signal: AbortSignal,
  ): Promise<ArchivePreviewBytes>;
  hex(offset: number, signal: AbortSignal): Promise<ArchivePreviewBytes>;
  download(options: {
    signal: AbortSignal;
    onProgress?: (received: number, total: number) => void;
  }): Promise<Blob>;
}

/** A partition of a disk image file of the version's archive, selected in the tree (M3): its own overview. */
export interface PartitionTarget {
  /** The partition's tree row. */
  key: string;
  imagePath: string;
  imageName: string;
  partition: DiskPartition;
  location: Crumb[];
}

/**
 * What the tree selected (M3). A file (of the archive, of a nested archive or of a guest filesystem) is shown by the
 * File Viewer, unless it is a disk image the tree recognizes, which is shown by its Disk overview; a partition is
 * shown by its Partition overview. Directories are opened, never selected.
 */
export type TreeSelection =
  { kind: 'file'; source: FileSource } | { kind: 'partition'; target: PartitionTarget };

export function remoteSource(options: {
  vm: VmIdentity;
  versionId: string;
  view: ArchiveView;
  entry: ArchiveEntry;
  rowKey: string;
  location: Crumb[];
  archiveRowKey: string | null;
  browseAs?: 'archive' | 'disk';
  disk?: DiskContext | null;
}): FileSource {
  const { vm, versionId, view, entry } = options;
  const identity = { emulatorType: vm.emulatorType, vmName: vm.vmName };
  const file = { view, path: entry.path };
  return {
    key: options.rowKey,
    name: entry.name,
    displayPath: entry.path,
    location: options.location,
    origin: 'remote',
    integrityScope: 'server',
    listing: entry,
    problem: null,
    container: null,
    archiveRowKey: options.archiveRowKey,
    browseAs: options.browseAs ?? 'archive',
    disk: options.disk ?? null,
    details: (signal) => fetchArchiveEntry(identity, versionId, file, signal),
    preview: (kind, signal) => fetchArchivePreview(identity, versionId, file, kind, { signal }),
    hex: (offset, signal) =>
      fetchArchivePreview(identity, versionId, file, 'hex', { offset, signal }),
    download: ({ signal, onProgress }) =>
      downloadArchiveFile(identity, versionId, file, { signal, onProgress }),
  };
}

/** A listing entry in the server's shape, from a nested archive's entry. */
export function nestedListing(entry: LocalEntry): ArchiveEntry {
  return {
    name: entry.name,
    path: entry.path,
    type: entry.type === 'directory' ? 'directory' : 'file',
    sizeBytes: entry.sizeBytes,
    compressedSizeBytes: entry.compressedSizeBytes,
    method: entry.method,
    sha256: null,
    modifiedAt: entry.modifiedAt,
    childCount: null,
  };
}

function nestedDetails(view: ArchiveView, local: LocalDetails): ArchiveEntryDetails {
  return {
    view,
    entry: nestedListing(local.entry),
    compression: local.compression,
    crc32: local.crc32,
    // The EmuCat manifest describes the outer archive's files only: no inner file has a SHA-256 from it.
    manifestSha256: null,
    detected: local.detected,
    modes: local.modes,
    unavailable: local.unavailable,
    hex: local.hex,
    download: local.download,
    limits: local.limits,
  };
}

/** Draws decoded pixels into a PNG, in memory, for the image viewer. */
async function rgbaToPng(image: NonNullable<LocalImageRead['rgba']>): Promise<Uint8Array> {
  const canvas = document.createElement('canvas');
  canvas.width = image.width;
  canvas.height = image.height;
  const context = canvas.getContext('2d');
  if (!context) throw new LocalArchiveError('image_invalid', 'This browser cannot draw the image.');
  context.putImageData(
    new ImageData(image.data as Uint8ClampedArray<ArrayBuffer>, image.width, image.height),
    0,
    0,
  );
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  canvas.width = 0;
  canvas.height = 0;
  if (!blob) throw new LocalArchiveError('image_invalid', 'This browser cannot draw the image.');
  return new Uint8Array(await blob.arrayBuffer());
}

export function nestedSource(options: {
  client: LocalArchiveClient;
  view: ArchiveView;
  container: NestedContainer;
  entry: LocalEntry;
  rowKey: string;
  location: Crumb[];
  archiveRowKey: string | null;
}): FileSource {
  const { client, view, container, entry } = options;
  const id = container.archiveId;
  const index = entry.index;
  return {
    key: options.rowKey,
    name: entry.name,
    displayPath: [
      ...container.chain,
      ...(entry.unsafePath ? [entry.path] : entry.path.split('/')),
    ].join(' › '),
    location: options.location,
    origin: 'nested',
    integrityScope: container.checksummed ? 'nested-crc' : 'nested-none',
    listing: nestedListing(entry),
    problem: entry.problem,
    container,
    archiveRowKey: options.archiveRowKey,
    details: async (signal) => nestedDetails(view, await client.details(id, index, signal)),
    preview: async (kind, signal) => {
      if (kind === 'image') {
        const read = await client.image(id, index, signal);
        const bytes = read.rgba ? await rgbaToPng(read.rgba) : read.bytes;
        return { ...read, bytes, contentType: read.rgba ? 'image/png' : read.contentType };
      }
      const read = await client.read(id, index, kind, 0, signal);
      return { ...read, contentType: 'application/octet-stream', image: null };
    },
    hex: async (offset, signal) => {
      const read = await client.read(id, index, 'hex', offset, signal);
      return { ...read, contentType: 'application/octet-stream', image: null };
    },
    download: async ({ signal, onProgress }) => {
      const { data } = await client.download(id, index, signal);
      onProgress?.(data.length, data.length);
      return new Blob([data as BlobPart], { type: 'application/octet-stream' });
    },
  };
}

/** A listing entry in the archive's shape, from a guest filesystem's entry, for what the file panel shows first. */
export function guestListing(entry: GuestEntry, guestPath: string[]): ArchiveEntry {
  return {
    name: entry.name,
    path: guestPath.join('/'),
    type: entry.type === 'directory' ? 'directory' : 'file',
    sizeBytes: entry.sizeBytes,
    compressedSizeBytes: null,
    method: null,
    sha256: null,
    modifiedAt: entry.modifiedAt,
    childCount: null,
  };
}

const PARTITION_WORD = (partition: DiskPartition) =>
  partition.id === 'whole' ? 'Whole disk' : `Partition ${partition.number}`;

export function partitionLabel(partition: DiskPartition): string {
  return PARTITION_WORD(partition);
}

export function guestSource(options: {
  vm: VmIdentity;
  versionId: string;
  view: ArchiveView;
  /** The disk image file, as the archive lists it. */
  image: ArchiveEntry;
  disk: DiskSummary;
  partition: DiskPartition;
  volume: DiskContext['volume'];
  guestPath: string[];
  entry: GuestEntry;
  rowKey: string;
  location: Crumb[];
}): FileSource {
  const { vm, versionId, view, image, partition, guestPath, entry } = options;
  const identity = { emulatorType: vm.emulatorType, vmName: vm.vmName };
  const file = { view, path: image.path, partition: partition.id, guestPath };
  return {
    key: options.rowKey,
    name: entry.name,
    displayPath: [image.path, PARTITION_WORD(partition), ...guestPath].join(' › '),
    location: options.location,
    origin: 'guest',
    integrityScope: 'guest-none',
    listing: guestListing(entry, guestPath),
    problem: entry.readable
      ? null
      : (DISK_EXPLORER_ERROR_TEXT[entry.unsupported ?? ''] ??
        'This file cannot be read from its filesystem.'),
    container: null,
    archiveRowKey: null,
    disk: {
      summary: options.disk,
      partition,
      guestPath,
      volume: options.volume,
    },
    details: (signal) => fetchGuestEntry(identity, versionId, file, signal),
    preview: (kind, signal) => fetchGuestPreview(identity, versionId, file, kind, { signal }),
    hex: (offset, signal) =>
      fetchGuestPreview(identity, versionId, file, 'hex', { offset, signal }),
    download: ({ signal, onProgress }) =>
      downloadGuestFile(identity, versionId, file, { signal, onProgress }),
  };
}
