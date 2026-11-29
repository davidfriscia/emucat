import { z } from 'zod';
import { archiveEntryDetailsSchema, archiveEntryQuerySchema } from './archive-inspection.js';
import { versionPathParamsSchema } from './cleanup.js';

/**
 * Disk Image Explorer (decision 0062): the guest filesystems of a virtual disk image that is itself one file of a
 * version's archive, read by the server, read-only, over its own repository connection.
 *
 * A guest file is named by a **guest locator**: the archive view and the disk image's path exactly as an archive
 * listing returned them, a partition id exactly as the disk's summary returned it, and the guest path as a list of
 * names exactly as guest listings returned them. The server resolves every part again on every request; it never
 * takes an offset, a sector, a cluster, an MFT record or a repository path from a request, and there is no way to ask
 * it for an arbitrary byte range of a disk or of an archive.
 */

const encoder = new TextEncoder();
/** Bytes of a name in UTF-8. */
export function utf8Length(text: string): number {
  return encoder.encode(text).length;
}

/** Whether a string holds no lone surrogate, which UTF-8 cannot carry and would turn into another name. */
export function isWellFormedText(text: string): boolean {
  for (let index = 0; index < text.length; index += 1) {
    const unit = text.charCodeAt(index);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = text.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
      index += 1;
    } else if (unit >= 0xdc00 && unit <= 0xdfff) {
      return false;
    }
  }
  return true;
}

const sizeSchema = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);

/** Partition ids the server hands out: `whole` for an unpartitioned disk or an optical image, `p<n>` otherwise. */
export const DISK_PARTITION_ID = /^(whole|p[1-9][0-9]{0,4})$/u;
export const diskPartitionIdSchema = z.string().regex(DISK_PARTITION_ID, 'Invalid partition');

/** Bounds of a guest path; the server applies the same ones to what it lists. */
export const GUEST_PATH_LIMITS = {
  /** Directories deep. */
  maxDepth: 64,
  /** Bytes of UTF-8 in all names together. */
  maxBytes: 4096,
  /** Bytes of UTF-8 in one name. */
  maxSegmentBytes: 1024,
  /** Characters of the JSON text that carries the path in a query. */
  maxJsonLength: 16_384,
} as const;

/**
 * Why a guest name is unusable in a locator: it cannot be told apart from another name, or it would be read as a
 * path rather than a name. Such entries are listed but cannot be opened.
 */
export function guestSegmentProblem(segment: string): string | null {
  if (segment.length === 0) return 'empty';
  if (segment === '.' || segment === '..') return 'dot';
  if (segment.includes('/')) return 'separator';
  if (segment.includes('\0')) return 'nul';
  if (utf8Length(segment) > GUEST_PATH_LIMITS.maxSegmentBytes) return 'too_long';
  return null;
}

/**
 * The guest path from its query form, a JSON array of names. Names are compared exactly as listed: no case folding,
 * no Unicode normalization, no decoding beyond JSON's own, and no `.`, `..`, separators or NUL.
 */
export function parseGuestPath(text: string): string[] | null {
  if (text.length > GUEST_PATH_LIMITS.maxJsonLength) return null;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (!Array.isArray(value) || value.length > GUEST_PATH_LIMITS.maxDepth) return null;
  let bytes = 0;
  for (const segment of value) {
    if (typeof segment !== 'string' || guestSegmentProblem(segment) !== null) return null;
    if (!isWellFormedText(segment)) return null;
    bytes += utf8Length(segment);
  }
  if (bytes > GUEST_PATH_LIMITS.maxBytes) return null;
  return value as string[];
}

export const guestPathSchema = z
  .string()
  .max(GUEST_PATH_LIMITS.maxJsonLength)
  .transform((text, context) => {
    const parsed = parseGuestPath(text);
    if (!parsed) {
      context.addIssue({ code: 'custom', message: 'Invalid guest path' });
      return z.NEVER;
    }
    return parsed;
  });

/** A disk image of a listed archive: the same view and path as the Archive Explorer entry routes take. */
export const diskQuerySchema = archiveEntryQuerySchema;
export type DiskQuery = z.infer<typeof diskQuerySchema>;

export const GUEST_LISTING_MAX_LIMIT = 1000;

export const guestListingQuerySchema = archiveEntryQuerySchema.extend({
  partition: diskPartitionIdSchema,
  guestPath: guestPathSchema.default([]),
  offset: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(GUEST_LISTING_MAX_LIMIT).default(500),
});
export type GuestListingQuery = z.infer<typeof guestListingQuerySchema>;

export const guestEntryQuerySchema = archiveEntryQuerySchema.extend({
  partition: diskPartitionIdSchema,
  guestPath: guestPathSchema.refine((path) => path.length > 0, 'A file is named by its path'),
});
export type GuestEntryQuery = z.infer<typeof guestEntryQuerySchema>;

export const guestPreviewQuerySchema = guestEntryQuerySchema.extend({
  kind: z.enum(['text', 'hex', 'image', 'pdf']),
  offset: z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER).default(0),
});
export type GuestPreviewQuery = z.infer<typeof guestPreviewQuerySchema>;

/** A labelled value for an Info panel. Only what was read is listed: nothing is shown as known that is not. */
export const diskFactSchema = z.object({ label: z.string(), value: z.string() });
export type DiskFact = z.infer<typeof diskFactSchema>;

export const DISK_FORMATS = ['raw', 'vhd', 'qcow2', 'vdi', 'vhdx', 'vmdk', 'unknown'] as const;
export type DiskFormat = (typeof DISK_FORMATS)[number];

export const PARTITION_SCHEMES = ['mbr', 'gpt', 'superfloppy', 'optical', 'none'] as const;
export type PartitionScheme = (typeof PARTITION_SCHEMES)[number];

export const FILESYSTEM_TYPES = [
  'fat12',
  'fat16',
  'fat32',
  'ntfs',
  'iso9660',
  'high-sierra',
  'exfat',
  'udf',
  'ext',
  'unknown',
] as const;
export type FilesystemType = (typeof FILESYSTEM_TYPES)[number];

/** Filesystems the server can browse. Others are named when recognized, and refused. */
export const BROWSABLE_FILESYSTEMS: readonly FilesystemType[] = [
  'fat12',
  'fat16',
  'fat32',
  'ntfs',
  'iso9660',
  'high-sierra',
];

export const filesystemSummarySchema = z.object({
  type: z.enum(FILESYSTEM_TYPES),
  /** `supported`: browsable. `unsupported`: recognized, not read. `malformed`: claims to be one, is not. `unknown`. */
  status: z.enum(['supported', 'unsupported', 'malformed', 'unknown']),
  /** A stable code saying why it cannot be browsed, when it cannot. */
  reason: z.string().nullable(),
  label: z.string().nullable(),
  facts: z.array(diskFactSchema),
});
export type FilesystemSummary = z.infer<typeof filesystemSummarySchema>;

export const diskPartitionSchema = z.object({
  id: diskPartitionIdSchema,
  /** As the scheme numbers it (MBR 1–4 primary, 5+ logical; GPT entry number); 0 for a whole disk. */
  number: z.number().int().nonnegative(),
  kind: z.enum(['whole', 'primary', 'logical', 'gpt']),
  /** What the partition table says it is, such as `0x0C FAT32 (LBA)` or a GPT type name. */
  typeLabel: z.string(),
  /** A GPT partition name. */
  name: z.string().nullable(),
  bootable: z.boolean().nullable(),
  startSector: sizeSchema,
  sectorCount: sizeSchema,
  startBytes: sizeSchema,
  sizeBytes: sizeSchema,
  filesystem: filesystemSummarySchema,
  warnings: z.array(z.string()),
});
export type DiskPartition = z.infer<typeof diskPartitionSchema>;

/** How the disk image's bytes reach the server. */
export const DISK_SOURCE_KINDS = [
  'zip-stored',
  'tar-member',
  'zip-deflated-memory',
  'zip-deflated-index',
  'zip-deflated-seekable',
] as const;

/**
 * An entry's Embedded Seek Index (decision 0065), as checked against its central record: the restart points an M4
 * agent wrote into the Deflate stream, every `intervalBytes` of the image, and the size of the record that lists them.
 */
export const seekIndexSummarySchema = z.object({
  version: z.number().int().positive(),
  intervalBytes: sizeSchema,
  restartPoints: sizeSchema,
  bytes: sizeSchema,
});
export type SeekIndexSummary = z.infer<typeof seekIndexSummarySchema>;

export const diskSummarySchema = z.object({
  entry: z.object({
    view: z.enum(['logical', 'physical']),
    path: z.string(),
    name: z.string(),
    /** The image file's own size: its bytes in the archive, uncompressed. */
    sizeBytes: sizeSchema,
    source: z.enum(DISK_SOURCE_KINDS),
    /** `zip-deflated-seekable` only: the embedded seek index it is read through. */
    seekIndex: seekIndexSummarySchema.nullable().optional(),
  }),
  disk: z.object({
    format: z.enum(DISK_FORMATS),
    /** For example `VHD 1.0, dynamic`. */
    label: z.string(),
    /** The disk's size as the guest sees it, which may be far larger than the file (sparse formats). */
    virtualSizeBytes: sizeSchema,
    sectorSize: z.number().int().positive(),
    facts: z.array(diskFactSchema),
  }),
  scheme: z.enum(PARTITION_SCHEMES),
  schemeFacts: z.array(diskFactSchema),
  partitions: z.array(diskPartitionSchema),
  warnings: z.array(z.string()),
  /**
   * What was proven about the image file's bytes. `selective`: only the ranges read were read, and no checksum
   * covers part of a file (the archive's CRC-32 and SHA-256 cover the whole file only). `entry-crc`: the whole image
   * was read, as a small deflated entry is, or a large one was when its index was prepared (decision 0063), and
   * matched its CRC-32 and sizes. `segments`: a seekable deflated image (decision 0065), of which every segment read
   * was checked to decode on its own to exactly its length, and the whole image was not read: its CRC-32 is not
   * checked. It says nothing of any guest file: those have no checksum of their own.
   */
  integrity: z.enum(['selective', 'entry-crc', 'segments']),
});
export type DiskSummary = z.infer<typeof diskSummarySchema>;

export const GUEST_ENTRY_TYPES = ['file', 'directory', 'link', 'other'] as const;

export const guestEntrySchema = z.object({
  name: z.string(),
  type: z.enum(GUEST_ENTRY_TYPES),
  /** Files only. `null` for directories, links and what has no size. */
  sizeBytes: sizeSchema.nullable(),
  /**
   * Whether the size is the filesystem's authoritative one (FAT directory entry, ISO extent, NTFS $DATA). When
   * false it is a copy that may be stale (an NTFS index entry) and the details give the exact one.
   */
  sizeExact: z.boolean(),
  /** As the filesystem records them; FAT and High Sierra record local time without a zone. */
  modifiedAt: z.string().nullable(),
  createdAt: z.string().nullable(),
  accessedAt: z.string().nullable(),
  attributes: z.array(z.string()),
  /** A FAT 8.3 name kept alongside a long name. */
  shortName: z.string().nullable(),
  /** Whether the entry can be opened: a directory listed, a file read. */
  readable: z.boolean(),
  /** A stable code saying why it cannot, when it cannot. */
  unsupported: z.string().nullable(),
});
export type GuestEntry = z.infer<typeof guestEntrySchema>;

export const guestListingResponseSchema = z.object({
  partition: diskPartitionIdSchema,
  path: z.array(z.string()),
  entries: z.array(guestEntrySchema),
  total: sizeSchema,
  nextOffset: sizeSchema.nullable(),
  /** The filesystem as opened: what its own structures say (an NTFS volume is opened only once browsed). */
  volume: z.object({
    type: z.enum(FILESYSTEM_TYPES),
    label: z.string().nullable(),
    facts: z.array(diskFactSchema),
  }),
});
export type GuestListingResponse = z.infer<typeof guestListingResponseSchema>;

/**
 * A guest file's details: the Archive Explorer shape, so that the same File Viewer shows it, plus what only a guest
 * file has. A guest filesystem keeps no checksum of a file's contents, so nothing about a guest file is ever
 * `verified`: a whole read is `complete`, a part `partial`.
 */
export const guestEntryDetailsSchema = archiveEntryDetailsSchema.extend({
  guest: z.object({
    partition: diskPartitionIdSchema,
    path: z.array(z.string()),
    filesystem: z.enum(FILESYSTEM_TYPES),
    entry: guestEntrySchema,
    facts: z.array(diskFactSchema),
  }),
});
export type GuestEntryDetails = z.infer<typeof guestEntryDetailsSchema>;

/**
 * Disk image names the tree offers to open. The server decides from the bytes, never from the name; any other file
 * can still be inspected on request.
 */
export const DISK_IMAGE_NAME =
  /\.(img|ima|vfd|flp|dsk|raw|hdd|vhd|qcow|qcow2|vdi|iso|vhdx|vmdk)$/iu;
/** Of those, the formats a person should expect to be refused. */
export const UNSUPPORTED_DISK_IMAGE_NAME = /\.(vhdx|vmdk)$/iu;

export function isDiskImageCandidate(name: string): boolean {
  return DISK_IMAGE_NAME.test(name);
}

/**
 * Files the tree offers "Explore as disk image" for (decision 0063): a regular file of at least this size whose name
 * is not already a disk image's or an archive's. The server decides from its bytes; this only decides what is offered.
 */
export const DISK_EXPLORE_MIN_BYTES = 64 * 1024;

// --- Preparing a large deflated disk image (decision 0063) -----------------------------------------------------------

/**
 * How a disk image file's bytes can be read where it lies in the archive:
 * - `direct`: a stored ZIP entry or a TAR member, read at any offset;
 * - `memory`: a small deflated entry, inflated whole into memory and checked first;
 * - `index`: a large deflated entry, read through a checkpoint index that must be prepared once (one verified pass);
 * - `seekable`: a large deflated entry written seekable by an M4 agent (decision 0065), read at random through the
 *   seek index embedded in the archive, with no preparation;
 * - `unsupported`: an encrypted entry, or a compression method the server does not read.
 */
export const DISK_ACCESS_KINDS = ['direct', 'memory', 'index', 'seekable', 'unsupported'] as const;
export type DiskAccessKind = (typeof DISK_ACCESS_KINDS)[number];

/** `GET …/archive/disk/access?view&path`: read-only; it never starts anything. */
export const diskAccessSchema = z.object({
  entry: z.object({
    view: z.enum(['logical', 'physical']),
    path: z.string(),
    name: z.string(),
    /** The disk image file's size in the archive, compressed. */
    compressedSizeBytes: sizeSchema,
    /** The disk image file's own size, uncompressed. Not the disk's capacity, which only its metadata says. */
    sizeBytes: sizeSchema,
  }),
  access: z.enum(DISK_ACCESS_KINDS),
  /** Whether the disk can be opened now: true unless an index must be prepared first. */
  ready: z.boolean(),
  /** An index of this file being prepared for anyone, right now. */
  preparing: z.boolean(),
  /** Whether opening the disk may start its preparation by itself (the compressed size is small enough). */
  autoPrepare: z.boolean(),
  autoPrepareMaxCompressedBytes: sizeSchema,
  /** `seekable` only: the embedded seek index. */
  seekIndex: seekIndexSummarySchema.nullable().optional(),
  /**
   * A large deflated entry that carries a seek index this server does not use, and why: `unsupported` (another
   * version or a larger interval), `invalid` (it does not describe the entry) or `rejected` (it did not match the
   * compressed data when read). Such an entry is read as any other deflated entry (`index`).
   */
  seekIndexIgnored: z.enum(['unsupported', 'invalid', 'rejected']).nullable().optional(),
});
export type DiskAccess = z.infer<typeof diskAccessSchema>;

export const DISK_PREPARATION_STATES = [
  'queued',
  'detecting',
  'reading',
  'verifying',
  'ready',
  'failed',
  'cancelled',
] as const;
export type DiskPreparationState = (typeof DISK_PREPARATION_STATES)[number];
/** States after which a preparation changes no more. */
export const DISK_PREPARATION_FINAL: ReadonlySet<DiskPreparationState> = new Set([
  'ready',
  'failed',
  'cancelled',
]);

/** Preparation ids are made by the server: 128 random bits, base64url. */
export const DISK_PREPARATION_ID = /^[A-Za-z0-9_-]{22}$/u;
export const diskPreparationParamsSchema = versionPathParamsSchema.extend({
  preparationId: z.string().regex(DISK_PREPARATION_ID, 'Invalid preparation'),
});

/** `POST …/archive/disk/preparations`: the disk image file, as a listing named it. */
export const diskPreparationRequestSchema = archiveEntryQuerySchema;
export type DiskPreparationRequest = z.infer<typeof diskPreparationRequestSchema>;

export const diskPreparationSchema = z.object({
  id: z.string().regex(DISK_PREPARATION_ID),
  entry: z.object({
    view: z.enum(['logical', 'physical']),
    path: z.string(),
    name: z.string(),
  }),
  state: z.enum(DISK_PREPARATION_STATES),
  /** Compressed bytes the server has read and checked so far, of `compressedTotal`. The only measure of progress. */
  compressedDone: sizeSchema,
  compressedTotal: sizeSchema,
  sizeBytes: sizeSchema,
  /** Since the preparation was asked for, queued time included. */
  elapsedMs: sizeSchema,
  /** `failed` only: a code of `DISK_EXPLORER_ERROR_TEXT` (or of the archive texts). */
  error: z.string().nullable(),
  /** `ready` only: what was built. */
  index: z.object({ checkpoints: sizeSchema, bytes: sizeSchema }).nullable(),
});
export type DiskPreparation = z.infer<typeof diskPreparationSchema>;

/** Error texts of Disk Image Explorer, by stable code. Merged into the archive texts the web shows. */
export const DISK_EXPLORER_ERROR_TEXT: Record<string, string> = {
  disk_not_recognized:
    'No disk structure was found in this file: no partition table, filesystem or optical volume. It is shown as a file.',
  disk_format_unsupported:
    'This disk image format is not supported yet. It can still be viewed as a file.',
  disk_feature_unsupported:
    'This disk image uses a feature that is not supported (for example a parent image, encryption or an external data file).',
  disk_malformed: 'The disk image is damaged or is not what its header says.',
  partition_table_malformed: 'The partition table is damaged.',
  partition_not_found: 'The disk has no such partition.',
  filesystem_unsupported: 'This filesystem is not supported yet.',
  filesystem_feature_unsupported: 'This filesystem uses a feature that is not supported.',
  filesystem_malformed:
    'The filesystem is damaged: its structures point outside themselves or loop.',
  disk_deflated_too_large:
    'This disk image is compressed (deflated) inside the archive, and larger than the server can browse. The file can still be viewed in hex from its beginning.',
  disk_preparation_required:
    'This disk image is compressed inside the archive. It must be prepared once (read through to build an index) before it can be explored.',
  disk_preparation_not_found:
    'This preparation is no longer known to the server (it ended, or the server restarted). Start it again.',
  disk_preparation_cancelled: 'The preparation was cancelled. Nothing was kept.',
  disk_preparation_timeout:
    'Preparing this disk image took too long, so the server stopped. Try again.',
  disk_preparation_busy:
    'The server is already preparing as many disk images as it allows. Try again when one has finished.',
  disk_deflate_invalid:
    'The compressed data of this disk image in the archive is damaged: it is not a valid Deflate stream.',
  disk_entry_integrity:
    'This disk image does not match its archive entry (its CRC-32 or its sizes differ), so it is not browsed.',
  disk_index_too_large:
    'An index of this disk image would take more memory than the server allows for one image.',
  disk_index_gap_exceeded:
    'This disk image is compressed in a way that cannot be read efficiently at random (its compressed blocks are too long), so it is not browsed.',
  disk_resource_limit:
    'The server stopped: browsing this would take more memory than it allows. Try again shortly.',
  disk_read_budget_exceeded:
    'The server stopped: this would read more of the disk image than one request may.',
  guest_directory_too_large: 'This directory holds more entries than the server lists.',
  guest_path_too_deep: 'This path is deeper or longer than the server follows.',
  guest_entry_not_found:
    'The disk has no such file or directory. It may have been listed differently.',
  guest_entry_ambiguous:
    'Two entries of this directory have exactly this name, so it cannot be told which one is meant.',
  guest_entry_not_file: 'This is a directory: open it to see what it holds.',
  guest_entry_not_directory: 'This is not a directory.',
  guest_entry_unsupported:
    'This entry cannot be read: it is a link, a reparse point, compressed or encrypted by its filesystem.',
  guest_name_unusable:
    'This entry’s name cannot be shown or used safely (it holds a separator, a control character or invalid text), so it cannot be opened.',
  disk_busy: 'The server is already reading as many disk images as it allows. Try again shortly.',
  disk_session_expired: 'The disk image was closed after a while without use. It was opened again.',
  disk_worker_failed: 'The filesystem reader stopped unexpectedly. Try again.',
  disk_timeout: 'Reading the disk image took too long, so the server stopped. Try again.',
  disk_seek_index_rejected:
    'The seek index embedded in this disk image’s archive entry does not match its compressed data, so the server no longer uses it: the image is read as any other compressed image, and must be prepared once.',
};
