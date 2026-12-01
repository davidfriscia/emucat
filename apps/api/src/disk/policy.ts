/**
 * The resource policy of Disk Image Explorer (decision 0062). Every structure a disk image or filesystem can make
 * large is bounded here, independently of the container's memory limit; a value beyond a bound is a typed refusal,
 * never a larger allocation or a longer loop.
 *
 * Memory. The worst case of the disk path, beside Archive Explorer's own (index cache 64 MiB, previews about
 * 200 MiB), is the global block cache (64 MiB), the global in-memory budget of small deflated images (64 MiB), the
 * metadata of open disks (32 MiB) and two NTFS workers (each a 64 MiB WebAssembly memory, a 48 MiB JavaScript heap
 * and its thread's own overhead, about 128 MiB): about 680 MiB of the API container's 1 GiB with everything at its
 * limit at once, which leaves room for the rest of the server. See the M1 report for the accounting.
 */
export interface DiskPolicy {
  /** The largest virtual disk (and partition) accepted. */
  maxCapacityBytes: number;
  /** Entries of one allocation table: a VHD BAT, a VDI block map, a QCOW2 L1 table, a GPT entry array. */
  maxTableEntries: number;
  /** Bytes of QCOW2 L2 tables cached per open disk. */
  qcow2L2CacheBytes: number;
  /** Decoded VMDK grain bytes retained by one disk (also charged to global metadata). */
  vmdkGrainCacheBytes: number;
  maxPartitions: number;
  /** Extended boot records followed in one MBR chain. */
  maxEbrSteps: number;
  maxDirectoryEntries: number;
  maxPathDepth: number;
  maxPathBytes: number;
  /** The largest single read of a guest file: a preview window or one download piece. */
  maxReadBytes: number;
  /** Image bytes one listing or lookup may read, through the cache or not. */
  listingReadBytes: number;
  /** Reads (cache blocks, or direct reads of up to one block each) one operation may make, beyond its file data. */
  readsPerOperation: number;
  maxConcurrent: number;
  maxQueued: number;
  ntfsWorkers: number;
  timeoutMs: number;
  /** One FAT directory's bytes. */
  fatDirectoryBytes: number;
  /** One ISO 9660 directory's bytes. */
  isoDirectoryBytes: number;
  cache: {
    blockBytes: number;
    perSessionBytes: number;
    globalBytes: number;
  };
  /** A deflated disk image is browsed only when it is small enough to inflate into memory and verify first. */
  deflate: {
    maxEntryBytes: number;
    globalBytes: number;
  };
  sessions: {
    idleMs: number;
    /** How often a reused disk checks that its archive is still the object it opened (one SFTP STAT). */
    revalidateMs: number;
    maxAgeMs: number;
    max: number;
    /** Estimated bytes of the metadata all open disks may hold: tables, parsed directories, caches of chains. */
    metadataBytes: number;
  };
  ntfs: {
    /** Pages of 64 KiB: 64 MiB at most. */
    maxMemoryPages: number;
    heapMb: number;
    /** What one worker is counted as against the global memory budget. */
    reservationBytes: number;
    callTimeoutMs: number;
  };
  /**
   * Large deflated images (decision 0063): a checkpoint index built in one verified pass over the compressed entry,
   * then random access from the nearest checkpoint. The index lives in memory only.
   */
  index: DeflateIndexPolicy;
  /**
   * Seekable deflated images (decision 0065): an entry an M4 agent wrote with restart points and an Embedded Seek
   * Index, read segment by segment with no preparation. Decoded segments are kept in the same budget as the indexed
   * path's (`index.segmentCacheBytes`).
   */
  seekable: SeekablePolicy;
}

export interface SeekablePolicy {
  /** The largest restart interval read: one segment is decoded whole, so this bounds one decode's output. */
  maxIntervalBytes: number;
  /** Segment decodes at once on zlib's thread pool, and decodes waiting for one of them (beyond, `disk_busy`). */
  decodes: number;
  maxQueuedDecodes: number;
  decodeTimeoutMs: number;
  /** Decoded segments kept per open disk. */
  segmentsPerSource: number;
  /** Entries whose seek index was found not to match their data, remembered so that it is not used again. */
  rejectedKept: number;
}

export interface DeflateIndexPolicy {
  /** The smallest distance between two checkpoints, in output bytes. It grows for very large entries (adaptive). */
  spacingBytes: number;
  /** One index's bytes at most: windows (deflated when smaller) and 64 bytes a checkpoint. */
  maxIndexBytes: number;
  /** All indexes in memory together, in use or idle. */
  cacheBytes: number;
  /** An index nothing has used for this long is dropped. */
  idleMs: number;
  /** The largest distance between two checkpoints; an entry with a larger one is refused, not read slowly. */
  maxGapBytes: number;
  /** An entry whose compressed size is at most this is prepared as soon as its disk is opened; larger ones on request. */
  autoPrepareMaxCompressedBytes: number;
  /** Builds at once, and builds waiting for one of them. */
  maxBuilds: number;
  maxQueuedBuilds: number;
  /** One preparation, queued time included. */
  buildTimeoutMs: number;
  /** Sequential reads of the compressed entry: their size, and how many are in flight. */
  readChunkBytes: number;
  readAhead: number;
  /** Worker threads of the engine (builds and random reads), each counted against the memory budget while it lives. */
  workers: number;
  workerReservationBytes: number;
  /** Pages of 64 KiB of one worker's WebAssembly memory. */
  workerMaxMemoryPages: number;
  workerHeapMb: number;
  /** A worker unused for this long ends. */
  workerIdleMs: number;
  /** One random read in a worker. */
  extractTimeoutMs: number;
  /** Decoded data is kept in segments of at most this size, the whole distance between two checkpoints when it fits. */
  segmentBytes: number;
  /** Decoded segments of all open disks together, and of one open disk. */
  segmentCacheBytes: number;
  segmentsPerSource: number;
  /** The start of an entry inflated to check that it looks like a disk before a build is started. */
  headProbeBytes: number;
  headProbeCompressedBytes: number;
  preparations: {
    /** Preparations held at once, and by one user. */
    max: number;
    perUser: number;
    /** A preparation not asked about for this long has lost its browser, and stops waiting for its build. */
    heartbeatMs: number;
    /** How long a finished preparation can still be asked about. */
    retentionMs: number;
  };
}

const MiB = 1024 * 1024;

export const DEFAULT_DISK_POLICY: DiskPolicy = {
  maxCapacityBytes: 2 * 1024 * 1024 * MiB,
  maxTableEntries: 4 * 1024 * 1024,
  qcow2L2CacheBytes: 8 * MiB,
  vmdkGrainCacheBytes: 256 * 1024,
  maxPartitions: 128,
  maxEbrSteps: 128,
  maxDirectoryEntries: 20_000,
  maxPathDepth: 64,
  maxPathBytes: 4096,
  maxReadBytes: 1 * MiB,
  listingReadBytes: 32 * MiB,
  readsPerOperation: 4096,
  maxConcurrent: 2,
  maxQueued: 8,
  ntfsWorkers: 2,
  timeoutMs: 60_000,
  fatDirectoryBytes: 2 * MiB,
  isoDirectoryBytes: 4 * MiB,
  cache: { blockBytes: 64 * 1024, perSessionBytes: 8 * MiB, globalBytes: 64 * MiB },
  deflate: { maxEntryBytes: 16 * MiB, globalBytes: 64 * MiB },
  sessions: {
    idleMs: 60_000,
    revalidateMs: 1_000,
    maxAgeMs: 600_000,
    max: 4,
    metadataBytes: 32 * MiB,
  },
  ntfs: { maxMemoryPages: 1024, heapMb: 48, reservationBytes: 128 * MiB, callTimeoutMs: 30_000 },
  index: {
    spacingBytes: 4 * MiB,
    maxIndexBytes: 32 * MiB,
    cacheBytes: 64 * MiB,
    idleMs: 900_000,
    maxGapBytes: 64 * MiB,
    autoPrepareMaxCompressedBytes: 64 * MiB,
    maxBuilds: 2,
    maxQueuedBuilds: 4,
    buildTimeoutMs: 900_000,
    readChunkBytes: 1 * MiB,
    readAhead: 4,
    workers: 3,
    workerReservationBytes: 48 * MiB,
    workerMaxMemoryPages: 256,
    workerHeapMb: 32,
    workerIdleMs: 30_000,
    extractTimeoutMs: 20_000,
    segmentBytes: 8 * MiB,
    segmentCacheBytes: 32 * MiB,
    segmentsPerSource: 2,
    headProbeBytes: 2 * MiB,
    headProbeCompressedBytes: 4 * MiB,
    preparations: { max: 32, perUser: 4, heartbeatMs: 30_000, retentionMs: 120_000 },
  },
  seekable: {
    maxIntervalBytes: 16 * MiB,
    decodes: 2,
    maxQueuedDecodes: 32,
    decodeTimeoutMs: 20_000,
    segmentsPerSource: 4,
    rejectedKept: 256,
  },
};

/**
 * The checkpoint spacing for an entry of `uncompressedBytes`: the configured spacing, or more for very large entries,
 * so that an entry has about 1,024 checkpoints at most (a window is 32 KiB at most, so their windows take 32 MiB at
 * most), and never more than half the largest gap allowed.
 */
export function adaptiveSpacing(policy: DeflateIndexPolicy, uncompressedBytes: number): number {
  let spacing = policy.spacingBytes;
  while (spacing * 1024 < uncompressedBytes && spacing * 2 <= policy.maxGapBytes / 2) spacing *= 2;
  return spacing;
}

/** An upper bound of an index's bytes, known before it is built: at most one checkpoint per spacing, each 32 KiB. */
export function indexUpperBound(policy: DeflateIndexPolicy, uncompressedBytes: number): number {
  const spacing = adaptiveSpacing(policy, uncompressedBytes);
  return (Math.floor(uncompressedBytes / spacing) + 1) * (32 * 1024 + 64);
}
