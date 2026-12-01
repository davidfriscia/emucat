import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { DiskError } from '../src/disk/errors.js';
import type { GuestFilesystem } from '../src/disk/fs/types.js';
import { bufferEntry, context, openLocal, readWhole, walk } from './disk-helpers.js';

/**
 * Disk Image Explorer against synthetic images made by independent tools (qemu-img, mtools, dosfstools, sfdisk,
 * sgdisk, genisoimage, libguestfs with ntfs-3g), comparing what EmuCat reads with what those tools read back:
 * `test/fixtures/disk/reference.txt`, written by `generate.sh` (see `scripts/generate-disk-fixtures.mjs`).
 */

const FIXTURES = new URL('./fixtures/disk/', import.meta.url);
const image = (name: string) => gunzipSync(readFileSync(new URL(`${name}.gz`, FIXTURES)));
const sha256 = (data: Buffer) => createHash('sha256').update(data).digest('hex');

const reference = (() => {
  const sections = new Map<string, string[]>();
  let current: string[] = [];
  for (const line of readFileSync(new URL('reference.txt', FIXTURES), 'utf8').split('\n')) {
    if (line.startsWith('== ')) {
      current = [];
      sections.set(line.slice(3), current);
    } else if (line) current.push(line);
  }
  return (name: string) => {
    const section = sections.get(name);
    if (!section) throw new Error(`No reference section ${name}`);
    return section;
  };
})();

/** `sha256 path` lines as a map. */
const hashes = (name: string) =>
  new Map(reference(name).map((line) => [line.slice(65), line.slice(0, 64)] as const));

/** Every path of a filesystem, directories with a trailing `/`, as mdir and isoinfo print them. */
async function tree(
  fs: GuestFilesystem,
  handle: unknown = fs.root(),
  prefix = '',
): Promise<string[]> {
  const out: string[] = [];
  for (const node of await fs.list(handle, context())) {
    const path = `${prefix}/${node.entry.name}`;
    if (node.entry.type === 'directory') {
      out.push(`${path}/`, ...(await tree(fs, node.handle, path)));
    } else out.push(path);
  }
  return out.sort();
}

async function fileHash(fs: GuestFilesystem, path: string): Promise<string> {
  const node = await walk(fs, path.split('/').filter(Boolean));
  return sha256(await readWhole(fs, node!, node!.entry.sizeBytes!));
}

async function expectFatTree(fs: GuestFilesystem, name: string) {
  expect(await tree(fs)).toEqual(
    reference(`${name} mdir`)
      .map((line) => line.replace(/^::/u, ''))
      .sort(),
  );
  for (const [path, hash] of hashes(`${name} sha256`))
    expect(await fileHash(fs, path), path).toBe(hash);
}

async function failure(work: () => Promise<unknown>): Promise<string> {
  try {
    await work();
  } catch (error) {
    if (error instanceof DiskError) return error.code;
    throw error;
  }
  throw new Error('It did not fail');
}

describe('Disk Image Explorer: FAT', () => {
  it('reads a FAT12 floppy with long names and a fragmented file as mtools does', async () => {
    const local = await openLocal(bufferEntry(image('floppy.img')));
    try {
      expect(local.image.summary.scheme).toBe('superfloppy');
      const fs = await local.fs('whole');
      expect(fs.type).toBe('fat12');
      expect(fs.label).toBe('EMUCATFLOP');
      await expectFatTree(fs, 'floppy');
    } finally {
      local.close();
    }
  });

  it('reads an MBR disk with a FAT16 partition', async () => {
    const local = await openLocal(bufferEntry(image('fat16-mbr.img')));
    try {
      const { summary } = local.image;
      expect(summary.scheme).toBe('mbr');
      expect(summary.partitions).toMatchObject([
        {
          id: 'p1',
          startSector: 2048,
          bootable: true,
          typeLabel: '0x06 FAT16',
          filesystem: { type: 'fat16', label: 'EMUCAT16' },
        },
      ]);
      await expectFatTree(await local.fs('p1'), 'fat16-mbr');
    } finally {
      local.close();
    }
  });

  it('reads a GPT disk with a FAT32 partition, its name and type', async () => {
    const local = await openLocal(bufferEntry(image('fat32-gpt.img')));
    try {
      const { summary } = local.image;
      expect(summary.scheme).toBe('gpt');
      expect(summary.schemeFacts).toContainEqual({
        label: 'Disk GUID',
        value: '11111111-2222-3333-4444-555555555555',
      });
      // sgdisk: "1  2048  145407  70.0 MiB  0700  EmuCat data"
      const [line] = reference('fat32-gpt sgdisk');
      const [, start, end] = line!.trim().split(/\s+/u);
      expect(summary.partitions).toMatchObject([
        {
          id: 'p1',
          startSector: Number(start),
          sectorCount: Number(end) - Number(start) + 1,
          typeLabel: 'Microsoft basic data',
          name: 'EmuCat data',
          filesystem: { type: 'fat32', label: 'EMUCAT32' },
        },
      ]);
      await expectFatTree(await local.fs('p1'), 'fat32-gpt');
    } finally {
      local.close();
    }
  });

  it('reads the GPT backup when the primary header is damaged', async () => {
    const data = image('fat32-gpt.img');
    data.fill(0, 512 + 16, 512 + 20); // the primary header's CRC
    const local = await openLocal(bufferEntry(data));
    try {
      expect(local.image.summary.warnings.join(' ')).toMatch(/backup/u);
      expect(local.image.summary.partitions.map((p) => p.name)).toEqual(['EmuCat data']);
    } finally {
      local.close();
    }
  });

  it('follows an EBR chain to its logical partitions', async () => {
    const local = await openLocal(bufferEntry(image('ebr.img')));
    try {
      const starts = new Map<string, { start: number; size: number }>(
        reference('ebr sfdisk').map((line) => {
          const match = /img(\d+) : start= *(\d+), size= *(\d+), type=(\w+)/u.exec(line)!;
          return [`p${match[1]}`, { start: Number(match[2]), size: Number(match[3]) }] as const;
        }),
      );
      const { partitions } = local.image.summary;
      expect(partitions.map((p) => [p.id, p.kind])).toEqual([
        ['p1', 'primary'],
        ['p5', 'logical'],
        ['p6', 'logical'],
      ]);
      for (const partition of partitions) {
        expect(partition.startSector).toBe(starts.get(partition.id)!.start);
        expect(partition.sectorCount).toBe(starts.get(partition.id)!.size);
      }
      expect(partitions.map((p) => p.filesystem.label)).toEqual([
        'PRIMARY',
        'LOGICAL1',
        'LOGICAL2',
      ]);
      for (const line of reference('ebr sha256')) {
        const [hash, partition, path] = line.split(' ');
        expect(await fileHash(await local.fs(partition!), path!)).toBe(hash);
      }
    } finally {
      local.close();
    }
  });
});

describe('Disk Image Explorer: virtual disk formats', () => {
  const raw = image('fat16-mbr.img');
  const rawSha = sha256(raw);
  const converted = reference('qemu-img compare').filter((line) => line.startsWith('fat16-'));

  it('has an independent proof that every conversion is the raw disk', () => {
    expect(converted).toHaveLength(7);
    for (const line of converted) expect(line).toMatch(/ identical$/u);
  });

  for (const line of converted) {
    const name = line.split(' ')[0]!;
    it(`reads ${name} as the raw disk it was converted from`, { timeout: 60_000 }, async () => {
      const local = await openLocal(bufferEntry(image(name)));
      try {
        const { disk } = local.image;
        // qemu sizes a dynamic VHD by its CHS geometry, so it may be larger; qemu-img compare proved the rest zeros.
        expect(disk.sizeBytes).toBeGreaterThanOrEqual(raw.length);
        const pieces: Buffer[] = [];
        for (let offset = 0; offset < raw.length; offset += 1024 * 1024) {
          pieces.push(
            await disk.read(offset, Math.min(1024 * 1024, raw.length - offset), context()),
          );
        }
        expect(sha256(Buffer.concat(pieces))).toBe(rawSha);
        if (disk.sizeBytes > raw.length) {
          const tail = await disk.read(raw.length, disk.sizeBytes - raw.length, context());
          expect(tail.every((byte) => byte === 0)).toBe(true);
        }
        await expectFatTree(await local.fs('p1'), 'fat16-mbr');
      } finally {
        local.close();
      }
    });
  }

  it('refuses a QCOW2 image with a backing file', async () => {
    expect(await failure(() => openLocal(bufferEntry(image('backing.qcow2'))))).toBe(
      'disk_feature_unsupported',
    );
  });

  it('refuses VHDX and the unsupported VMDK sparse version', async () => {
    expect(await failure(() => openLocal(bufferEntry(image('unsupported.vhdx'))))).toBe(
      'disk_format_unsupported',
    );
    expect(await failure(() => openLocal(bufferEntry(image('unsupported.vmdk'))))).toBe(
      'disk_feature_unsupported',
    );
  });

  it('opens an empty dynamic VHD as a disk without partitions', async () => {
    const local = await openLocal(bufferEntry(image('empty.vhd')));
    try {
      expect(local.image.summary.scheme).toBe('none');
      expect(local.image.summary.partitions).toEqual([]);
    } finally {
      local.close();
    }
  });

  it('refuses a raw file with no disk structure', async () => {
    expect(await failure(() => openLocal(bufferEntry(Buffer.alloc(1024 * 1024, 0x41))))).toBe(
      'disk_not_recognized',
    );
  });
});

describe('Disk Image Explorer: ISO 9660', () => {
  it('prefers Rock Ridge names, and lists a symbolic link as a link', async () => {
    const local = await openLocal(bufferEntry(image('cd-rr-joliet.iso')));
    try {
      expect(local.image.summary.scheme).toBe('optical');
      const fs = await local.fs('whole');
      expect(fs.facts).toContainEqual({ label: 'Names', value: 'Rock Ridge' });
      expect(fs.label).toBe('EMUCAT_CD');
      const listed = await tree(fs);
      const isoinfo = reference('cd-rr-joliet isoinfo');
      const directories = new Set(
        isoinfo.filter((path) => isoinfo.some((other) => other.startsWith(`${path}/`))),
      );
      expect(listed).toEqual(
        isoinfo.map((path) => (directories.has(path) ? `${path}/` : path)).sort(),
      );
      const link = (await fs.list(fs.root(), context())).find(
        (node) => node.entry.name === 'LINK.TXT',
      )!;
      expect(link.entry).toMatchObject({
        type: 'link',
        readable: false,
        unsupported: 'guest_entry_unsupported',
      });
      for (const [path, hash] of hashes('cd-rr-joliet sha256'))
        expect(await fileHash(fs, path), path).toBe(hash);
    } finally {
      local.close();
    }
  });

  it('reads Joliet names when there is no Rock Ridge', async () => {
    const local = await openLocal(bufferEntry(image('cd-joliet.iso')));
    try {
      const fs = await local.fs('whole');
      expect(fs.facts).toContainEqual({ label: 'Names', value: 'Joliet' });
      // isoinfo prints Joliet names in Latin-1; the source tree's names are the reference.
      const source = reference('source files (sha256 path)').map((line) => `/${line.slice(65)}`);
      const files = (await tree(fs)).filter((path) => !path.endsWith('/'));
      expect(files).toEqual(source.sort());
      expect(await fileHash(fs, '/Program Files/Caffè.txt')).toBe(
        hashes('cd-rr-joliet sha256').get('/Program Files/Caffè.txt'),
      );
    } finally {
      local.close();
    }
  });

  it('reads plain ISO 9660 names without their version', async () => {
    const local = await openLocal(bufferEntry(image('cd-plain.iso')));
    try {
      const fs = await local.fs('whole');
      const isoinfo = reference('cd-plain isoinfo').map((path) => path.replace(/;1$/u, ''));
      const files = (await tree(fs)).filter((path) => !path.endsWith('/'));
      expect(files).toEqual(isoinfo.filter((path) => /\.[A-Z]+$/u.test(path)).sort());
    } finally {
      local.close();
    }
  });
});

describe('Disk Image Explorer: NTFS', () => {
  for (const name of ['ntfs-mbr.img', 'ntfs.qcow2']) {
    it(`reads ${name} as libguestfs does`, { timeout: 60_000 }, async () => {
      const local = await openLocal(bufferEntry(image(name)));
      try {
        const fs = await local.fs('p1');
        expect(fs.type).toBe('ntfs');
        expect(fs.label).toBe('EMUCATNTFS');
        const find = reference('ntfs-mbr find');
        const directories = new Set(
          find.filter((path) => find.some((other) => other.startsWith(`${path}/`))),
        );
        expect(await tree(fs)).toEqual(
          find.map((path) => (directories.has(path) ? `/${path}/` : `/${path}`)).sort(),
        );
        for (const [path, hash] of hashes('ntfs-mbr sha256'))
          expect(await fileHash(fs, path), path).toBe(hash);
        const root = await fs.list(fs.root(), context());
        // ntfs-3g writes a symbolic link as an Interix one: to NTFS (and Windows) a system file, not a reparse point.
        const link = root.find((node) => node.entry.name === 'SYMLINK.TXT')!;
        expect(link.entry).toMatchObject({ type: 'file', readable: true });
        expect(link.entry.attributes).toContain('system');
        const interix = await fs.read(link, 0, link.entry.sizeBytes!, context());
        expect(interix.subarray(0, 8).toString('latin1')).toBe('IntxLNK');
        expect(root.some((node) => node.entry.name.startsWith('$'))).toBe(false);
        const big = root.find((node) => node.entry.name === 'BIG.TXT')!;
        expect(big.entry).toMatchObject({ sizeBytes: 360_000, sizeExact: true });
      } finally {
        local.close();
      }
    });
  }
});
