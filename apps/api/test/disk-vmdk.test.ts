import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { open, readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { expect, it } from 'vitest';
import { openDisk } from '../src/disk/formats/index.js';
import { MemoryBudget, ReadBudget, type ByteSource, type Reservation } from '../src/disk/io.js';
import { DEFAULT_DISK_POLICY as policy } from '../src/disk/policy.js';
import { readPartitions } from '../src/disk/partitions.js';
import { readTar } from '../src/archives/tar.js';
import { openEntrySource } from '../src/disk/entry-source.js';
import { CachedSource, type ReadContext } from '../src/disk/io.js';
import { FatFilesystem } from '../src/disk/fs/fat.js';
import { NtfsFilesystem, NtfsWorkers } from '../src/disk/fs/ntfs.js';
import { probeFilesystem } from '../src/disk/fs/probe.js';
import type { GuestFilesystem } from '../src/disk/fs/types.js';
import { SliceSource } from '../src/disk/io.js';
import { SshRepositoryAccess } from '../src/repository-access/ssh.js';
import { startSftpServer } from './sftp-server.js';

const sector = 512;
const grain = 65_536;
const name = 'disk.vmdk';
class PeakBudget extends MemoryBudget {
  peak = 0;
  override tryReserve(bytes: number): Reservation | null {
    const reservation = super.tryReserve(bytes);
    this.peak = Math.max(this.peak, this.usedBytes);
    return reservation;
  }
}
const context = (signal = new AbortController().signal) => ({
  signal,
  policy,
  budget: new ReadBudget(policy.listingReadBytes, policy.readsPerOperation, grain),
  metadata: new PeakBudget(32 * 1024 * 1024),
});

function fixture(profile: 'footer' | 'front' | 'sparse') {
  const sparse = profile === 'sparse';
  const tail = profile === 'footer';
  const image = Buffer.alloc((sparse ? 160 : 32) * sector);
  const h = image.subarray(0, sector);
  const raw = Buffer.alloc(grain, 0x5a);
  const compressed = deflateSync(raw);
  h.write('KDMV');
  h.writeUInt32LE(sparse ? 1 : 3, 4);
  h.writeUInt32LE(sparse ? 7 : tail ? 0x30005 : 0x30007, 8);
  h.writeBigUInt64LE(384n, 12);
  h.writeBigUInt64LE(128n, 20);
  h.writeBigUInt64LE(1n, 28);
  h.writeBigUInt64LE(1n, 36);
  h.writeUInt32LE(128, 44);
  h.writeBigUInt64LE(tail ? 0n : 4n, 48);
  h.writeBigUInt64LE(tail ? (1n << 64n) - 1n : 2n, 56);
  h.writeBigUInt64LE(8n, 64);
  h.writeUInt16LE(sparse ? 0 : 1, 77);
  image.write(
    `# Disk DescriptorFile\nversion=1\nCID=12345678\nparentCID=ffffffff\ncreateType="${sparse ? 'monolithicSparse' : 'streamOptimized'}"\nRW 384 SPARSE "${name}"\n`,
    sector,
  );
  const gd = tail ? 28 : 2;
  const gt = tail ? 12 : 3;
  image.writeUInt32LE(gt, gd * sector);
  image.writeUInt32LE(8, gt * sector);
  image.writeUInt32LE(1, gt * sector + 4);
  if (!tail) {
    image.writeUInt32LE(5, 4 * sector);
    image.copy(image, 5 * sector, 3 * sector, 4 * sector);
  }
  if (sparse) raw.copy(image, 8 * sector);
  else {
    image.writeUInt32LE(compressed.length, 8 * sector + 8);
    compressed.copy(image, 8 * sector + 12);
  }
  if (tail) {
    for (const [at, type, count] of [
      [11, 1, 1],
      [27, 2, 1],
      [29, 3, 1],
      [31, 0, 0],
    ] as const) {
      image.writeBigUInt64LE(BigInt(count), at * sector);
      image.writeUInt32LE(type, at * sector + 12);
    }
    h.copy(image, 30 * sector);
    image.writeBigUInt64LE(28n, 30 * sector + 56);
  }
  return image;
}

function source(bytes: Buffer): ByteSource {
  return {
    sizeBytes: bytes.length,
    async read(at, n) {
      expect(at + n).toBeLessThanOrEqual(bytes.length);
      return Buffer.from(bytes.subarray(at, at + n));
    },
  };
}

it.each(['footer', 'front', 'sparse'] as const)(
  'maps %s allocated, explicit-zero and sparse grains',
  async (profile) => {
    const ctx = context();
    const disk = await openDisk(source(fixture(profile)), ctx, name);
    try {
      expect(disk.format).toBe('vmdk');
      expect(disk.sizeBytes).toBe(3 * grain);
      expect(await disk.read(grain - 4, 8, ctx)).toEqual(
        Buffer.from([0x5a, 0x5a, 0x5a, 0x5a, 0, 0, 0, 0]),
      );
      expect(await disk.read(3 * grain - 8, 8, ctx)).toEqual(Buffer.alloc(8));
      await expect(disk.read(3 * grain - 8, 9, ctx)).rejects.toMatchObject({
        code: 'disk_malformed',
      });
    } finally {
      disk.close();
    }
    expect(ctx.metadata.usedBytes).toBe(0);
  },
);

it.each([
  ['wrong footer marker', 29 * sector + 12, 1],
  ['wrong footer capacity', 30 * sector + 12, 1],
  ['wrong EOS', 31 * sector + 12, 1],
  ['directory aliases its marker', 28 * sector, 28],
  ['descriptor too large', 36, 129],
  ['table points outside source', 28 * sector, 0xffffffff],
  ['zero grain size', 20, 0],
  ['capacity overflow', 16, 0xffffffff],
] as const)('refuses %s without fallback or retained metadata', async (_label, at, value) => {
  const bytes = fixture('footer');
  bytes.writeUInt32LE(value, at);
  const ctx = context();
  await expect(openDisk(source(bytes), ctx, name)).rejects.toMatchObject({
    code: 'disk_malformed',
  });
  expect(ctx.metadata.usedBytes).toBe(0);
});

it.each([
  ['incorrect LBA', 8 * sector, 1],
  ['oversized payload', 8 * sector + 8, 100_000],
  ['invalid zlib framing', 8 * sector + 12, 0],
  ['payload overlaps metadata', 12 * sector, 11],
] as const)('refuses %s on a touched compressed grain', async (_label, at, value) => {
  const bytes = fixture('footer');
  bytes.writeUInt32LE(value, at);
  const ctx = context();
  const disk = await openDisk(source(bytes), ctx, name);
  try {
    await expect(disk.read(0, 4, ctx)).rejects.toMatchObject({ code: 'disk_malformed' });
  } finally {
    disk.close();
  }
  expect(ctx.metadata.usedBytes).toBe(0);
});

it('does not open a renamed archive member or a separate descriptor', async () => {
  await expect(openDisk(source(fixture('front')), context(), 'renamed.vmdk')).rejects.toMatchObject(
    { code: 'disk_feature_unsupported' },
  );
  await expect(
    openDisk(source(Buffer.from('# Disk DescriptorFile\n')), context(), name),
  ).rejects.toMatchObject({ code: 'disk_format_unsupported' });
});

it('rejects mismatched advertised directories and touched redundant table mappings', async () => {
  const bytes = fixture('sparse');
  bytes.writeUInt32LE(0, 4 * sector);
  await expect(openDisk(source(bytes), context(), name)).rejects.toMatchObject({
    code: 'disk_malformed',
  });
  bytes.writeUInt32LE(5, 4 * sector);
  bytes.writeUInt32LE(9, 5 * sector);
  const disk = await openDisk(source(bytes), context(), name);
  try {
    await expect(disk.read(0, 4, context())).rejects.toMatchObject({ code: 'disk_malformed' });
  } finally {
    disk.close();
  }
});

it('shares a pending compressed grain without tying it to one consumer', async () => {
  const bytes = fixture('front');
  const raw = source(bytes);
  let release!: () => void;
  let pending!: () => void;
  const ready = new Promise<void>((resolve) => {
    pending = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let payloadReads = 0;
  const file: ByteSource = {
    sizeBytes: bytes.length,
    async read(at, n, ctx) {
      if (at === 8 * sector + 12) {
        payloadReads++;
        pending();
        await gate;
      }
      return raw.read(at, n, ctx);
    },
  };
  const ctx = context();
  const disk = await openDisk(file, ctx, name);
  const controller = new AbortController();
  try {
    const first = disk.read(0, 4, context(controller.signal));
    await ready;
    const second = disk.read(1, 4, context());
    await new Promise<void>((resolve) => setImmediate(resolve));
    controller.abort();
    await expect(first).rejects.toMatchObject({ name: 'AbortError' });
    release();
    expect(await second).toEqual(Buffer.alloc(4, 0x5a));
    expect(await disk.read(4, 4, ctx)).toEqual(Buffer.alloc(4, 0x5a));
    expect(payloadReads).toBe(1);
  } finally {
    release();
    disk.close();
  }
  expect(ctx.metadata.usedBytes).toBe(0);
});

const assessment = process.env.EMUCAT_VMDK_ASSESSMENT;
const evidence = async (name: string) =>
  JSON.parse((await readFile(join(assessment!, 'evidence', name), 'utf8')).replace(/^\uFEFF/, ''));

it.skipIf(!assessment)(
  'matches independent XP reference range hashes and partition metadata',
  async () => {
    const inputs = await evidence('xp-originals-before.json');
    const { disk: member } = await evidence('xp-characterization.json');
    const qemu = await evidence('xp-qemu.json');
    for (const [i, key] of ['xp.ova', 'xp.vmdk'].entries()) {
      const path = inputs[i].path as string;
      const handle = await open(path, 'r');
      const ctx = context();
      const base = i === 0 ? member.offset : 0;
      const file: ByteSource = {
        sizeBytes: i === 0 ? member.size : inputs[i].bytes,
        async read(at, n) {
          const out = Buffer.alloc(n);
          const { bytesRead } = await handle.read(out, 0, n, base + at);
          expect(bytesRead).toBe(n);
          return out;
        },
      };
      try {
        const disk = await openDisk(file, ctx, i === 0 ? member.name : basename(path));
        try {
          expect(disk.sizeBytes).toBe(qemu[key].info['virtual-size']);
          const layout = await readPartitions(disk, ctx, policy);
          expect(layout.scheme).toBe('mbr');
          expect(layout.partitions[0]).toMatchObject({
            startBytes: qemu[key].partitions[0].start,
            sizeBytes: qemu[key].partitions[0].bytes,
          });
          for (const { at, n, sha256 } of qemu[key].ranges) {
            expect(
              createHash('sha256')
                .update(await disk.read(at, n, ctx))
                .digest('hex'),
            ).toBe(sha256);
          }
        } finally {
          disk.close();
        }
        expect(ctx.metadata.usedBytes).toBe(0);
      } finally {
        await handle.close();
      }
    }
  },
);

const qemu = process.env.EMUCAT_QEMU_IO;
it.skipIf(!assessment || !qemu)(
  'rechecks all 116 assessment ranges against QEMU using the production mapper',
  async () => {
    const rows = (await evidence('correctness.json')) as Array<{
      path: string;
      label: string;
      bytes: number;
      imageBytes: number;
      ranges: number[];
    }>;
    expect(rows.reduce((n, row) => n + row.ranges.length, 0)).toBe(116);
    for (const row of rows) {
      const handle = await open(row.path, 'r');
      const ctx = context();
      try {
        const descNames: Record<string, string> = {
          xenix: 'Xenix 386-disk001.vmdk',
          fat: 'fat16-mbr.vmdk',
          ntfs: 'ntfs-mbr.vmdk',
          large: 'large.vmdk',
        };
        const disk = await openDisk(
          {
            sizeBytes: row.imageBytes,
            async read(at, n) {
              const out = Buffer.alloc(n);
              expect((await handle.read(out, 0, n, at)).bytesRead).toBe(n);
              return out;
            },
          },
          ctx,
          descNames[row.label] ?? basename(row.path),
        );
        try {
          expect(disk.sizeBytes).toBe(row.bytes);
          const reads = row.ranges.map((at) => ({ at, n: Math.min(128, disk.sizeBytes - at) }));
          const output = execFileSync(
            qemu!,
            [
              '-r',
              '-f',
              'vmdk',
              ...reads.flatMap(({ at, n }) => ['-c', `read -v ${at} ${n}`]),
              row.path,
            ],
            { encoding: 'utf8', timeout: 15_000 },
          ).replaceAll('\r', '');
          const groups = output.split(/read \d+\/\d+ bytes at offset \d+\n/);
          for (const [i, { at, n }] of reads.entries()) {
            const decoded = Buffer.from(
              [...groups[i]!.matchAll(/^[0-9a-f]+:\s+((?:[0-9a-f]{2} ){1,16})/gim)]
                .map((match) => match[1]!.replaceAll(' ', ''))
                .join(''),
              'hex',
            );
            expect(decoded.length).toBe(n);
            expect(await disk.read(at, n, ctx)).toEqual(decoded);
          }
        } finally {
          disk.close();
        }
        expect(ctx.metadata.usedBytes).toBe(0);
      } finally {
        await handle.close();
      }
    }
  },
  60_000,
);

it.skipIf(!assessment)(
  'browses each original OVA disk and hashes a guest file over production SFTP',
  async () => {
    const [xp] = await evidence('xp-originals-before.json');
    const xenix = await evidence('ova-before.json');
    const runs = Number(process.env.EMUCAT_VMDK_RUNS ?? 1);
    if (!Number.isInteger(runs) || runs < 1 || runs > 20) throw new Error('Invalid SFTP run count');
    const sftp = await startSftpServer();
    const access = new SshRepositoryAccess({
      privateKeyPath: sftp.clientKeyPath,
      knownHostsPath: sftp.knownHostsPath,
      passphraseFile: undefined,
      connectTimeoutMs: 2000,
      requestTimeoutMs: 10_000,
    });
    const endpoint = {
      repositoryId: 'vmdk-validation',
      host: '127.0.0.1',
      port: sftp.port,
      username: sftp.username,
      remoteRoot: sftp.remoteRoot,
      addressSource: 'server' as const,
    };
    try {
      for (const [
        key,
        input,
        guest,
        expectedHash,
        initBytes,
        initReads,
        maxBytes,
        maxReads,
        ntfs,
        maxDecoderBytes,
      ] of [
        [
          'xenix.ova',
          xenix,
          'IO.SYS',
          'fa47ee47a8dda2d61dbf25e0efa7031e0d97a9908d012e11e5db800681d03f96',
          128 * 1024,
          6,
          384 * 1024,
          22,
          false,
          512 * 1024,
        ],
        [
          'xp.ova',
          xp,
          'ntldr',
          'fe05d703c5e5eb37eb603ebb8ae9027d1826e475909e54d881fac955e77b903a',
          160 * 1024,
          9,
          1.5 * 1024 * 1024,
          76,
          true,
          // The assessment's fixture-specific guardrail for this walk, not a cap for every geometry.
          512 * 1024,
        ],
      ] as const) {
        const host = await open(input.path, 'r');
        try {
          sftp.serve(key, {
            sizeBytes: input.bytes,
            mtimeMs: Date.parse(input.mtime),
            async read(at, n) {
              const out = Buffer.alloc(n);
              return out.subarray(0, (await host.read(out, 0, n, at)).bytesRead);
            },
          });
          for (let run = 0; run < runs; run++) {
            const noCache = process.env.EMUCAT_VMDK_NO_GRAIN_CACHE === '1';
            const ctx = {
              ...context(),
              policy: noCache ? { ...policy, vmdkGrainCacheBytes: 0 } : policy,
            };
            sftp.resetStats();
            const connection = await access.open(endpoint);
            try {
              const archive = await connection.openReader(key);
              try {
                const member = (await readTar(archive)).find((entry) =>
                  entry.name.endsWith('.vmdk'),
                )!;
                const indexBytes = sftp.stats.bytesRead;
                const indexReads = sftp.stats.reads.length;
                const entry = await openEntrySource(
                  archive,
                  { ...member, format: 'tar' },
                  null,
                  new MemoryBudget(policy.deflate.globalBytes),
                  policy,
                  ctx.signal,
                );
                const cacheMemory = new MemoryBudget(policy.cache.globalBytes);
                const source = new CachedSource(
                  entry,
                  cacheMemory,
                  policy.cache.blockBytes,
                  policy.cache.perSessionBytes,
                );
                try {
                  let grainLoads = 0;
                  const disk = await openDisk(
                    {
                      sizeBytes: source.sizeBytes,
                      read(at, n, read) {
                        if (n === 12) grainLoads++;
                        return source.read(at, n, read);
                      },
                    },
                    ctx,
                    member.name,
                  );
                  try {
                    const initializedBytes = sftp.stats.bytesRead - indexBytes;
                    const initializedReads = sftp.stats.reads.length - indexReads;
                    expect(initializedBytes).toBeLessThanOrEqual(initBytes);
                    expect(initializedReads).toBeLessThanOrEqual(initReads);
                    const browse = async (read: ReadContext) => {
                      const partitions = (await readPartitions(disk, read, policy)).partitions;
                      const p = partitions[0]!;
                      const volume = new SliceSource(
                        disk,
                        p.startBytes,
                        p.sizeBytes,
                        'filesystem_malformed',
                      );
                      for (const partition of partitions) {
                        await probeFilesystem(
                          new SliceSource(
                            disk,
                            partition.startBytes,
                            partition.sizeBytes,
                            'filesystem_malformed',
                          ),
                          read,
                        );
                      }
                      const worker = new NtfsWorkers(
                        policy,
                        new MemoryBudget(policy.ntfs.reservationBytes),
                      );
                      const fs: GuestFilesystem = ntfs
                        ? await NtfsFilesystem.open(volume, read, policy, worker)
                        : await FatFilesystem.open(volume, read, policy);
                      try {
                        const root = await fs.list(fs.root(), read);
                        const directory = root.find(
                          (x) => x.entry.type === 'directory' && x.entry.readable,
                        );
                        if (directory) await fs.list(directory.handle, read);
                        const file = root.find((x) => x.entry.name === guest)!;
                        const details = await fs.details(file, read);
                        const length = ntfs ? 251600 : 23581;
                        expect(details.entry.sizeBytes).toBe(length);
                        expect((await fs.read(file, 0, 256, read)).length).toBe(256);
                        const digest = createHash('sha256');
                        for (let at = 0; at < length; at += grain) {
                          digest.update(
                            await fs.read(file, at, Math.min(grain, length - at), read),
                          );
                        }
                        expect(digest.digest('hex')).toBe(expectedHash);
                      } finally {
                        fs.close();
                      }
                    };
                    const browseContext = () =>
                      noCache
                        ? {
                            ...context(),
                            budget: new ReadBudget(256 * 1024 * 1024, 16_384, grain),
                          }
                        : context();
                    const beforeCold = performance.now();
                    await browse(browseContext());
                    const coldMs = performance.now() - beforeCold;
                    const coldBytes = sftp.stats.bytesRead;
                    const coldReads = sftp.stats.reads.length;
                    const beforeWarm = performance.now();
                    await browse(browseContext());
                    const warmMs = performance.now() - beforeWarm;
                    expect(sftp.stats.bytesRead).toBe(coldBytes);
                    expect(coldBytes).toBeLessThanOrEqual(maxBytes);
                    expect(coldReads).toBeLessThanOrEqual(maxReads);
                    expect(ctx.metadata.peak).toBeLessThanOrEqual(maxDecoderBytes);
                    console.log(
                      JSON.stringify({
                        key,
                        run,
                        noCache,
                        initializedBytes,
                        initializedReads,
                        coldBytes,
                        coldReads,
                        warmBytes: sftp.stats.bytesRead - coldBytes,
                        coldMs,
                        warmMs,
                        grainLoads,
                        peakDecoderBytes: ctx.metadata.peak,
                      }),
                    );
                  } finally {
                    disk.close();
                  }
                  expect(ctx.metadata.usedBytes).toBe(0);
                } finally {
                  source.close();
                  entry.close();
                }
                expect(cacheMemory.usedBytes).toBe(0);
              } finally {
                await archive.close();
              }
            } finally {
              connection.close();
            }
          }
        } finally {
          await host.close();
        }
      }
    } finally {
      await sftp.close();
    }
  },
  60_000,
);
