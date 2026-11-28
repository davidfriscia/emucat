import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { parseGuestPath } from '@emucat/contracts';
import { describe, expect, it } from 'vitest';
import { openEntrySource } from '../src/disk/entry-source.js';
import { DiskError } from '../src/disk/errors.js';
import type { GuestFilesystem } from '../src/disk/fs/types.js';
import { CachedSource, MemoryBudget, ReadBudget } from '../src/disk/io.js';
import { DEFAULT_DISK_POLICY, type DiskPolicy } from '../src/disk/policy.js';
import { bufferEntry, context, openLocal } from './disk-helpers.js';

/**
 * Disk Image Explorer against damaged and hostile images (decision 0062): every failure is a typed refusal, never an
 * exception of another kind, a hang, an unbounded allocation or a read outside the image. Seeded mutations of the
 * synthetic images cover what the hand-made cases do not.
 */

const FIXTURES = new URL('./fixtures/disk/', import.meta.url);
const image = (name: string) => gunzipSync(readFileSync(new URL(`${name}.gz`, FIXTURES)));

/** A small, fast, seeded generator: the same mutations on every run. */
function random(seed: number) {
  let state = seed >>> 0 || 1;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 0x100000000;
  };
}

async function walkAll(fs: GuestFilesystem, policy: DiskPolicy) {
  const budget = new ReadBudget(
    policy.listingReadBytes,
    policy.readsPerOperation,
    policy.cache.blockBytes,
  );
  const ctx = { signal: new AbortController().signal, budget };
  const queue: unknown[] = [fs.root()];
  let listed = 0;
  while (queue.length > 0 && listed < 64) {
    const nodes = await fs.list(queue.shift(), ctx);
    listed += 1;
    for (const node of nodes) {
      if (node.entry.type === 'directory' && node.entry.readable) queue.push(node.handle);
      else if (node.entry.type === 'file' && node.entry.readable && node.entry.sizeBytes) {
        await fs.read(node, 0, Math.min(node.entry.sizeBytes, 4096), ctx);
      }
    }
  }
}

/** Opens, lists and reads; returns the refusal's code, or `ok`. Anything but a DiskError fails the test. */
async function attempt(data: Buffer, policy: DiskPolicy = DEFAULT_DISK_POLICY): Promise<string> {
  let local: Awaited<ReturnType<typeof openLocal>> | null = null;
  try {
    local = await openLocal(bufferEntry(data), policy);
    for (const partition of local.image.summary.partitions) {
      if (partition.filesystem.status !== 'supported') continue;
      await walkAll(await local.fs(partition.id), policy);
    }
    return 'ok';
  } catch (error) {
    if (error instanceof DiskError) return error.code;
    throw error;
  } finally {
    local?.close();
  }
}

const policyWith = (changes: Partial<DiskPolicy>): DiskPolicy => ({
  ...DEFAULT_DISK_POLICY,
  ...changes,
});

describe('Disk Image Explorer: seeded mutations', () => {
  const cases: Array<[string, number, number]> = [
    // [image, mutations, bytes of metadata at the start that are mutated]
    ['floppy.img', 150, 16 * 1024],
    ['fat16-mbr.img', 100, 1024 * 1024 + 256 * 1024],
    ['fat32-gpt.img', 100, 1024 * 1024 + 64 * 1024],
    ['ebr.img', 80, 24576 * 512 + 4096],
    ['fat16-v3-4k.qcow2', 120, 64 * 1024],
    ['fat16-compressed.qcow2', 80, 64 * 1024],
    ['fat16-dynamic.vhd', 100, 8 * 1024],
    ['fat16-dynamic.vdi', 100, 4 * 1024],
    ['cd-rr-joliet.iso', 120, 40 * 2048],
  ];
  for (const [name, count, span] of cases) {
    it(
      `refuses or reads ${count} mutations of ${name}, with typed errors only`,
      { timeout: 120_000 },
      async () => {
        const original = image(name);
        const next = random(name.length * 7919 + count);
        const codes = new Map<string, number>();
        for (let index = 0; index < count; index += 1) {
          const data = Buffer.from(original);
          const flips = 1 + Math.floor(next() * 8);
          for (let flip = 0; flip < flips; flip += 1) {
            const at = Math.floor(next() * Math.min(span, data.length));
            data[at] = Math.floor(next() * 256);
          }
          // A VHD keeps its metadata at the end too.
          if (name.endsWith('.vhd'))
            data[data.length - 1 - Math.floor(next() * 512)] = Math.floor(next() * 256);
          const code = await attempt(data);
          codes.set(code, (codes.get(code) ?? 0) + 1);
        }
        expect([...codes.values()].reduce((a, b) => a + b, 0)).toBe(count);
      },
    );
  }

  it(
    'refuses or reads mutations of an NTFS volume, with typed errors only, its worker bounded',
    { timeout: 300_000 },
    async () => {
      const original = image('ntfs-mbr.img');
      const next = random(4242);
      // The boot sector, then the MFT's first records (cluster 4 of a 4 KiB-cluster volume from sector 2048 onwards).
      const regions = [
        [1024 * 1024, 512],
        [1024 * 1024 + 4 * 4096, 64 * 1024],
      ] as const;
      for (let index = 0; index < 40; index += 1) {
        const data = Buffer.from(original);
        const [start, length] = regions[index % 2]!;
        for (let flip = 0; flip < 4; flip += 1)
          data[start + Math.floor(next() * length)] = Math.floor(next() * 256);
        await attempt(data);
      }
    },
  );
});

describe('Disk Image Explorer: crafted structures', () => {
  it('refuses a QCOW2 header with impossible values', async () => {
    const original = image('fat16-v3-4k.qcow2');
    const set = (mutate: (data: Buffer) => void) => {
      const data = Buffer.from(original);
      mutate(data);
      return data;
    };
    expect(await attempt(set((d) => d.writeUInt32BE(31, 20)))).toBe('disk_malformed'); // cluster bits
    expect(await attempt(set((d) => d.writeUInt32BE(1, 32)))).toBe('disk_feature_unsupported'); // encryption
    expect(await attempt(set((d) => d.writeBigUInt64BE(2n, 72)))).toBe('disk_feature_unsupported'); // corrupt
    expect(await attempt(set((d) => d.writeBigUInt64BE(4n, 72)))).toBe('disk_feature_unsupported'); // data file
    expect(await attempt(set((d) => d.writeBigUInt64BE(1n << 40n, 72)))).toBe(
      'disk_feature_unsupported',
    );
    expect(await attempt(set((d) => d.writeBigUInt64BE(1n << 50n, 24)))).toBe(
      'disk_resource_limit',
    ); // 1 PiB
    expect(await attempt(set((d) => d.writeUInt32BE(1, 36)))).toBe('disk_malformed'); // L1 too short
    expect(await attempt(set((d) => d.writeBigUInt64BE(1n << 62n, 40)))).toBe('disk_malformed'); // L1 outside
    expect(await attempt(set((d) => d.writeUInt32BE(4, 4)))).toBe('disk_format_unsupported');
  });

  it('refuses a QCOW2 L2 table outside the image when it is read', async () => {
    const data = image('fat16-v3-4k.qcow2');
    const l1 = Number(data.readBigUInt64BE(40));
    data.writeBigUInt64BE((1n << 63n) | (1n << 50n), l1);
    expect(await attempt(data)).toBe('disk_malformed');
  });

  it('refuses a VDI image beyond the capacity limit and a block map outside the file', async () => {
    const large = image('fat16-dynamic.vdi');
    large.writeBigUInt64BE(0n, 0x170);
    large.writeBigUInt64LE(3n << 40n, 0x170);
    large.writeUInt32LE(Number((3n << 40n) / 1048576n), 0x180);
    expect(await attempt(large)).toBe('disk_resource_limit');
    const outside = image('fat16-dynamic.vdi');
    outside.writeUInt32LE(0x7fffffff, 0x154);
    expect(await attempt(outside)).toBe('disk_malformed');
    const parent = image('fat16-dynamic.vdi');
    parent[0x1a8] = 1;
    expect(await attempt(parent)).toBe('disk_feature_unsupported');
  });

  it('refuses a VHD block outside the file when it is read', async () => {
    const data = image('fat16-dynamic.vhd');
    const footer = data.subarray(data.length - 512);
    const header = Number(footer.readBigUInt64BE(16));
    const table = Number(data.readBigUInt64BE(header + 16));
    data.writeUInt32BE(0x7ffffff0, table);
    expect(await attempt(data)).toBe('disk_malformed');
  });

  it('leaves out a partition that starts outside the disk, with a warning', async () => {
    const data = image('fat16-mbr.img');
    data[446 + 16 + 4] = 0x06;
    data.writeUInt32LE(10_000_000, 446 + 16 + 8);
    data.writeUInt32LE(100, 446 + 16 + 12);
    const local = await openLocal(bufferEntry(data));
    try {
      const { summary } = local.image;
      expect(summary.partitions.map((p) => p.id)).toEqual(['p1']);
      expect(summary.warnings.join(' ')).toMatch(/past the end of the disk/u);
    } finally {
      local.close();
    }
  });

  it('follows a looping EBR chain only once', async () => {
    const data = image('ebr.img');
    const firstEbr = 22528 * 512;
    // The first EBR's next link names the first EBR itself (relative offset 0 from the extended start would end the
    // chain, so the chain is made to loop through the second EBR back to the first).
    const secondRelative = data.readUInt32LE(firstEbr + 462 + 8);
    const secondEbr = (22528 + secondRelative) * 512;
    data[secondEbr + 462 + 4] = 0x05;
    data.writeUInt32LE(1, secondEbr + 462 + 8);
    data.writeUInt32LE(data.readUInt32LE(firstEbr + 462 + 8), (22528 + 1) * 512 + 462 + 8);
    data[(22528 + 1) * 512 + 462 + 4] = 0x05;
    data[(22528 + 1) * 512 + 510] = 0x55;
    data[(22528 + 1) * 512 + 511] = 0xaa;
    const local = await openLocal(bufferEntry(data));
    try {
      expect(local.image.summary.warnings.join(' ')).toMatch(/loops/u);
    } finally {
      local.close();
    }
  });

  it('refuses a GPT whose headers are both damaged', async () => {
    const data = image('fat32-gpt.img');
    data.fill(0, 512 + 16, 512 + 20);
    data.fill(0, data.length - 512 + 16, data.length - 512 + 20);
    expect(await attempt(data)).toBe('partition_table_malformed');
  });

  it('ends a FAT directory chain that loops at the directory limit', async () => {
    const data = image('floppy.img');
    // DOCS is the first subdirectory; make its cluster point at itself in the first FAT.
    const local = await openLocal(bufferEntry(data));
    const fs = await local.fs('whole');
    const docs = (await fs.list(fs.root(), context())).find((node) => node.entry.name === 'DOCS')!;
    local.close();
    const cluster = (docs.handle as { cluster: number }).cluster;
    const fat = 512; // one reserved sector
    const at = fat + cluster + (cluster >> 1);
    const value = data.readUInt16LE(at);
    data.writeUInt16LE(
      cluster & 1 ? (value & 0x000f) | (cluster << 4) : (value & 0xf000) | cluster,
      at,
    );
    const again = await openLocal(bufferEntry(data), policyWith({ fatDirectoryBytes: 64 * 1024 }));
    try {
      const looped = await again.fs('whole');
      const node = (await looped.list(looped.root(), context())).find(
        (item) => item.entry.name === 'DOCS',
      )!;
      await expect(looped.list(node.handle, context())).rejects.toMatchObject({
        code: 'guest_directory_too_large',
      });
    } finally {
      again.close();
    }
  });

  it('refuses a directory with more entries than the limit, and a listing over its read budget', async () => {
    const data = image('cd-rr-joliet.iso');
    expect(await attempt(data, policyWith({ maxDirectoryEntries: 3 }))).toBe(
      'guest_directory_too_large',
    );
    expect(await attempt(image('fat16-mbr.img'), policyWith({ listingReadBytes: 8 * 1024 }))).toBe(
      'disk_read_budget_exceeded',
    );
    expect(await attempt(image('fat16-mbr.img'), policyWith({ readsPerOperation: 3 }))).toBe(
      'disk_read_budget_exceeded',
    );
  });

  it('refuses an ISO directory record whose name runs outside it', async () => {
    const data = image('cd-plain.iso');
    const root = data.readUInt32LE(16 * 2048 + 156 + 2) * 2048;
    // The third record (the first entry) claims a name longer than itself.
    const first = data[root]! + data[root + data[root]!]!;
    data[root + first + 32] = 250;
    expect(await attempt(data)).toBe('filesystem_malformed');
  });
});

describe('Disk Image Explorer: guest paths', () => {
  it('takes names exactly, and refuses what could be read as a path', () => {
    expect(parseGuestPath('[]')).toEqual([]);
    expect(parseGuestPath('["Program Files","Caffè.txt"]')).toEqual(['Program Files', 'Caffè.txt']);
    expect(parseGuestPath('["..", "x"]')).toBeNull();
    expect(parseGuestPath('["."]')).toBeNull();
    expect(parseGuestPath('[""]')).toBeNull();
    expect(parseGuestPath('["a/b"]')).toBeNull();
    expect(parseGuestPath('["a\\u0000b"]')).toBeNull();
    expect(parseGuestPath('["\\ud800"]')).toBeNull();
    expect(parseGuestPath('[1]')).toBeNull();
    expect(parseGuestPath('{"0":"a"}')).toBeNull();
    expect(parseGuestPath('not json')).toBeNull();
    expect(parseGuestPath(JSON.stringify(Array.from({ length: 65 }, () => 'a')))).toBeNull();
    expect(parseGuestPath(JSON.stringify(Array.from({ length: 64 }, () => 'a')))).toHaveLength(64);
    expect(parseGuestPath(JSON.stringify(['a'.repeat(1025)]))).toBeNull();
    expect(
      parseGuestPath(JSON.stringify(Array.from({ length: 5 }, () => 'é'.repeat(500)))),
    ).toBeNull();
  });
});

describe('Disk Image Explorer: byte sources', () => {
  const raw = (size: number) => {
    const data = Buffer.alloc(size);
    for (let index = 0; index < size; index += 1) data[index] = index & 0xff;
    let reads = 0;
    let concurrent = 0;
    let peak = 0;
    return {
      get reads() {
        return reads;
      },
      get peak() {
        return peak;
      },
      sizeBytes: size,
      async read(offset: number, length: number) {
        reads += 1;
        concurrent += 1;
        peak = Math.max(peak, concurrent);
        await new Promise((resolve) => setTimeout(resolve, 5));
        concurrent -= 1;
        return Buffer.from(data.subarray(offset, Math.min(size, offset + length)));
      },
    };
  };
  const ctx = () => ({
    signal: new AbortController().signal,
    budget: new ReadBudget(1 << 30, 1 << 20, 65536),
  });

  it('reads one block once for requests that want it at the same time', async () => {
    const source = raw(1 << 20);
    const cache = new CachedSource(source, new MemoryBudget(1 << 20), 65536, 1 << 20);
    const results = await Promise.all(Array.from({ length: 8 }, () => cache.read(100, 200, ctx())));
    expect(source.reads).toBe(1);
    for (const result of results) expect(result[0]).toBe(100);
    expect(cache.stats()).toMatchObject({ blocks: 1, misses: 1 });
  });

  it('keeps within its own limit and the global budget, oldest blocks first', async () => {
    const source = raw(1 << 20);
    const global = new MemoryBudget(3 * 65536);
    const cache = new CachedSource(source, global, 65536, 4 * 65536);
    for (let block = 0; block < 6; block += 1) await cache.read(block * 65536, 10, ctx());
    expect(cache.stats().blocks).toBe(3);
    expect(global.usedBytes).toBe(3 * 65536);
    const reads = source.reads;
    await cache.read(5 * 65536, 10, ctx());
    expect(source.reads).toBe(reads);
    cache.close();
    expect(global.usedBytes).toBe(0);
  });

  it('refuses a read outside the image, and stops waiting when its request is cancelled', async () => {
    const source = raw(1 << 20);
    const cache = new CachedSource(source, new MemoryBudget(1 << 20), 65536, 1 << 20);
    await expect(cache.read((1 << 20) - 10, 20, ctx())).rejects.toMatchObject({
      code: 'disk_malformed',
    });
    await expect(cache.read(-1, 20, ctx())).rejects.toMatchObject({ code: 'disk_malformed' });
    const controller = new AbortController();
    const pending = cache.read(500_000, 10, { signal: controller.signal, budget: ctx().budget });
    controller.abort(new Error('gone'));
    await expect(pending).rejects.toThrow('gone');
  });

  it('refuses a deflated image larger than the in-memory limit, and one beyond the global budget', async () => {
    const archive = { sizeBytes: 1 << 20, read: async () => Buffer.alloc(0) };
    const locator = (size: number) => ({
      format: 'zip' as const,
      name: 'disk.img',
      localHeaderOffset: 0,
      compressedSize: 1000,
      uncompressedSize: size,
      method: 8,
      crc32: 0,
      flags: 0,
      limit: 1 << 20,
    });
    const signal = new AbortController().signal;
    await expect(
      openEntrySource(
        archive,
        locator(20 * 1024 * 1024),
        null,
        new MemoryBudget(1 << 30),
        DEFAULT_DISK_POLICY,
        signal,
      ),
    ).rejects.toMatchObject({ code: 'disk_malformed' });
    // A plausible claim that is simply too big for memory.
    const big = { ...locator(17 * 1024 * 1024), compressedSize: 1024 * 1024 };
    const header = Buffer.alloc(30 + 8);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(8, 8);
    header.writeUInt16LE(8, 26);
    header.writeUInt16LE(0x0008, 6);
    header.write('disk.img', 30, 'latin1');
    const archiveWithHeader = { sizeBytes: 4 << 20, read: async () => header };
    await expect(
      openEntrySource(
        archiveWithHeader,
        { ...big, limit: 4 << 20 },
        null,
        new MemoryBudget(1 << 30),
        DEFAULT_DISK_POLICY,
        signal,
      ),
    ).rejects.toMatchObject({ code: 'disk_deflated_too_large' });
    await expect(
      openEntrySource(
        archiveWithHeader,
        { ...locator(4096), compressedSize: 1024 * 1024, limit: 4 << 20 },
        null,
        new MemoryBudget(1024),
        DEFAULT_DISK_POLICY,
        signal,
      ),
    ).rejects.toMatchObject({ code: 'disk_resource_limit' });
  });
});
