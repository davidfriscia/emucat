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
}

const MiB = 1024 * 1024;

export const DEFAULT_DISK_POLICY: DiskPolicy = {
  maxCapacityBytes: 2 * 1024 * 1024 * MiB,
  maxTableEntries: 4 * 1024 * 1024,
  qcow2L2CacheBytes: 8 * MiB,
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
};
