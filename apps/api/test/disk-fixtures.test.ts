import { createHash } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';
import { afterAll, describe, expect, it } from 'vitest';
import { context, fileEntry, listNames, openLocal, readWhole, walk } from './disk-helpers.js';
import { fixturePath, PATHS, REFERENCE } from './disk-references.js';

/**
 * Disk Image Explorer against the seven real disk images of the M1 acceptance set (decision 0062), read-only, through
 * the server's own decoders. Every expected value comes from an independent reference, never from this code: 7-Zip
 * 26.00 (`verify-7z.json` of the feasibility assessment, which also covers the XP NTFS volume) and libguestfs 1.48
 * with ntfs-3g (`guestfs-reference.txt`, Windows 7; `guestfs-hsf.txt`, High Sierra).
 *
 * The images are private and large, so they are never committed: the suite runs only with `EMUCAT_DISK_FIXTURES=1`,
 * on a machine that has them at the paths below (or at `EMUCAT_DISK_FIXTURE_<n>`). Each image's size and modification
 * time are checked before and after; their SHA-256 is recorded around the run by the M1 validation, outside the suite.
 */

const enabled = process.env.EMUCAT_DISK_FIXTURES === '1';
const sha256 = (data: Buffer) => createHash('sha256').update(data).digest('hex');

const before = new Map<number, { size: number; mtime: number }>();
if (enabled) {
  for (const n of Object.keys(PATHS).map(Number)) {
    if (existsSync(fixturePath(n))) {
      const stat = statSync(fixturePath(n));
      before.set(n, { size: stat.size, mtime: stat.mtimeMs });
    }
  }
}

afterAll(() => {
  for (const [n, seen] of before) {
    const stat = statSync(fixturePath(n));
    expect({ size: stat.size, mtime: stat.mtimeMs }).toEqual(seen);
  }
});

describe.skipIf(!enabled)('Disk Image Explorer real fixtures', () => {
  it(
    'reads each image’s format and partition table as the references do',
    { timeout: 120_000 },
    async () => {
      const layouts: Record<number, unknown> = {};
      for (const n of [1, 2, 3, 4, 5, 6, 7]) {
        const local = await openLocal(await fileEntry(fixturePath(n)));
        try {
          const { summary } = local.image;
          layouts[n] = [
            summary.disk.format,
            summary.scheme,
            summary.partitions.map((p) => [p.id, p.startBytes, p.sizeBytes, p.filesystem.type]),
          ];
        } finally {
          local.close();
        }
      }
      expect(layouts).toEqual({
        1: ['raw', 'mbr', [['p1', 32256, 262144512, 'fat16']]],
        2: ['raw', 'superfloppy', [['whole', 0, 1474560, 'fat12']]],
        3: ['raw', 'optical', [['whole', 0, 600610816, 'high-sierra']]],
        4: ['raw', 'mbr', [['p1', 32256, 107315712, 'fat16']]],
        5: ['vhd', 'mbr', [['p1', 32256, 4606124544, 'fat32']]],
        6: ['qcow2', 'mbr', [['p1', 32256, 16096840704, 'ntfs']]],
        7: [
          'vdi',
          'mbr',
          [
            ['p1', 1048576, 104857600, 'ntfs'],
            ['p2', 105906176, 53580136448, 'ntfs'],
          ],
        ],
      });
    },
  );

  for (const [n, partition, segments, expected] of REFERENCE) {
    const what = typeof expected === 'number' ? `lists ${expected} entries in` : 'reads';
    it(`${n}: ${what} /${segments.join('/')}`, { timeout: 120_000 }, async () => {
      const local = await openLocal(await fileEntry(fixturePath(n)));
      try {
        const fs = await local.fs(partition);
        if (typeof expected === 'number') {
          expect((await listNames(fs, segments)).length).toBe(expected);
        } else {
          const node = await walk(fs, segments);
          const { entry } = await fs.details(node!, context());
          if (expected.size !== null) expect(entry.sizeBytes).toBe(expected.size);
          const data = await readWhole(fs, node!, entry.sizeBytes!);
          expect(sha256(data)).toBe(expected.sha256);
        }
      } finally {
        local.close();
      }
    });
  }

  it('7: lists the Windows 7 boot partition’s root as libguestfs does, without NTFS’s own files', async () => {
    const local = await openLocal(await fileEntry(fixturePath(7)));
    try {
      const fs = await local.fs('p1');
      expect(fs.label).toBe('System Reserved');
      expect((await listNames(fs, [])).sort()).toEqual(
        ['BOOTSECT.BAK', 'Boot', 'RXYHG', 'System Volume Information', 'bootmgr'].sort(),
      );
    } finally {
      local.close();
    }
  });
});
