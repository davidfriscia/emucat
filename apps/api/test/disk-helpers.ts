import { open, type FileHandle } from 'node:fs/promises';
import type { EntrySource } from '../src/disk/entry-source.js';
import { DiskSessions, openFilesystem, openImage, type OpenedImage } from '../src/disk/session.js';
import { ReadBudget, type ReadContext } from '../src/disk/io.js';
import { DEFAULT_DISK_POLICY, type DiskPolicy } from '../src/disk/policy.js';
import type { GuestFilesystem, GuestNode } from '../src/disk/fs/types.js';
import { MemoryBudget } from '../src/disk/io.js';
import { NtfsWorkers } from '../src/disk/fs/ntfs.js';

/**
 * Disk Image Explorer tests: a disk image read from a local file or a buffer, without an archive or a repository,
 * through the same decoders the server uses. Files are opened read-only (`r`), and never written.
 */

export interface LocalImage extends EntrySource {
  reads: number;
}

export async function fileEntry(path: string): Promise<LocalImage & { handle: FileHandle }> {
  const handle = await open(path, 'r');
  const { size } = await handle.stat();
  const source = {
    kind: 'zip-stored' as const,
    verified: false,
    inMemory: false,
    sizeBytes: size,
    reads: 0,
    handle,
    async read(offset: number, length: number) {
      source.reads += 1;
      const end = Math.min(size, offset + length);
      const buffer = Buffer.alloc(Math.max(0, end - offset));
      if (buffer.length > 0) await handle.read(buffer, 0, buffer.length, offset);
      return buffer;
    },
    close: () => void handle.close(),
  };
  return source;
}

export function bufferEntry(data: Buffer): LocalImage {
  const source = {
    kind: 'zip-stored' as const,
    verified: false,
    inMemory: false,
    sizeBytes: data.length,
    reads: 0,
    async read(offset: number, length: number) {
      source.reads += 1;
      return Buffer.from(data.subarray(offset, Math.min(data.length, offset + length)));
    },
    close: () => undefined,
  };
  return source;
}

export function owner(policy: DiskPolicy = DEFAULT_DISK_POLICY) {
  const cacheMemory = new MemoryBudget(policy.cache.globalBytes);
  const metadata = new MemoryBudget(policy.sessions.metadataBytes);
  const workerMemory = new MemoryBudget(policy.ntfsWorkers * policy.ntfs.reservationBytes);
  const ntfs = new NtfsWorkers(policy, workerMemory);
  return { policy, cacheMemory, metadata, ntfs, workerMemory };
}

export function context(
  policy: DiskPolicy = DEFAULT_DISK_POLICY,
  signal = new AbortController().signal,
): ReadContext {
  return {
    signal,
    budget: new ReadBudget(
      policy.listingReadBytes * 64,
      policy.readsPerOperation * 64,
      policy.cache.blockBytes,
    ),
  };
}

/** An image opened for a test, with its filesystems opened on request and everything closed at the end. */
export async function openLocal(entry: EntrySource, policy: DiskPolicy = DEFAULT_DISK_POLICY) {
  const own = owner(policy);
  const image: OpenedImage = await openImage(entry, own, new AbortController().signal);
  const opened: GuestFilesystem[] = [];
  return {
    image,
    own,
    async fs(id: string): Promise<GuestFilesystem> {
      const partition = image.partitions.find((item) => item.id === id);
      const summary = image.summary.partitions.find((item) => item.id === id);
      if (!partition || !summary) throw new Error(`No partition ${id}`);
      const fs = await openFilesystem(
        image.disk,
        partition,
        summary.filesystem,
        context(policy),
        policy,
        own.ntfs,
      );
      opened.push(fs);
      return fs;
    },
    close() {
      for (const fs of opened) fs.close();
      image.cache?.close();
      image.disk.close();
      entry.close();
    },
  };
}

/** The node at a path of names, listing each directory on the way. */
export async function walk(fs: GuestFilesystem, path: string[]): Promise<GuestNode | null> {
  let handle: unknown = fs.root();
  let node: GuestNode | null = null;
  for (const name of path) {
    const nodes = await fs.list(handle, context());
    const found = nodes.filter((item) => item.entry.name === name);
    if (found.length !== 1) throw new Error(`${found.length} entries named ${name}`);
    node = found[0]!;
    handle = node.handle;
  }
  return node;
}

export async function listNames(fs: GuestFilesystem, path: string[]): Promise<string[]> {
  const node = await walk(fs, path);
  const nodes = await fs.list(node ? node.handle : fs.root(), context());
  return nodes.map((item) => item.entry.name);
}

export async function readWhole(
  fs: GuestFilesystem,
  node: GuestNode,
  size: number,
): Promise<Buffer> {
  const pieces: Buffer[] = [];
  for (let done = 0; done < size;) {
    const take = Math.min(1024 * 1024, size - done);
    pieces.push(await fs.read(node, done, take, context()));
    done += take;
  }
  return Buffer.concat(pieces, size);
}

export { DiskSessions };
