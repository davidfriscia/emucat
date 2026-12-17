import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { detectSoftware } from '../src/browser-library/software/detection.js';
import {
  SOFTWARE_ROOT_MARKER,
  SoftwareFilesystem,
  softwarePathParts,
} from '../src/browser-library/software/filesystem.js';
import { nextSoftwareScan, scheduledDay } from '../src/browser-library/software/scans.js';
import { iso9660Fixture } from './iso9660-fixture.js';

let root: string;
let fs: SoftwareFilesystem;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'emucat-software-test-'));
  fs = new SoftwareFilesystem(root);
  await writeFile(join(root, SOFTWARE_ROOT_MARKER), 'emucat-software-library-v1\n');
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

it.each([
  [160, 40, 1, 8],
  [180, 40, 1, 9],
  [320, 40, 2, 8],
  [360, 40, 2, 9],
  [720, 80, 2, 9],
  [1200, 80, 2, 15],
  [1440, 80, 2, 18],
  [1680, 80, 2, 21],
  [2880, 80, 2, 36],
])(
  'recognizes conventional %i KiB without claiming FAT validity',
  (capacity, cylinders, heads, sectorsPerTrack) => {
    expect(detectSoftware('test.img', Buffer.alloc(512), capacity * 1024)).toEqual({
      format: 'raw',
      mediaKind: 'floppy',
      diagnostic: 'conventional',
      geometry: { cylinders, heads, sectorsPerTrack, bytesPerSector: 512 },
    });
  },
);

it('distinguishes coherent BPB, truncated BPB, proprietary header, optical and unknown bytes', () => {
  const bpb = Buffer.alloc(34 * 1024);
  bpb[0] = 0xeb;
  bpb[2] = 0x90;
  bpb.writeUInt16LE(512, 11);
  bpb.writeUInt16LE(1, 14);
  bpb.writeUInt16LE(1440, 19);
  bpb[21] = 0xf9;
  bpb.writeUInt16LE(9, 24);
  bpb.writeUInt16LE(2, 26);
  const original = Buffer.from(bpb);
  expect(detectSoftware('disk.img', bpb, 737_280)).toMatchObject({
    diagnostic: 'bpb',
    geometry: { cylinders: 80 },
  });
  expect(detectSoftware('disk.img', bpb, 737_279)).toMatchObject({
    diagnostic: 'inconsistent',
    geometry: null,
  });
  expect(bpb).toEqual(original);
  expect(detectSoftware('unknown.img', Buffer.alloc(512), 513)).toMatchObject({
    diagnostic: 'ambiguous',
    geometry: null,
  });
  expect(detectSoftware('foreign.img', Buffer.from('IMD TEST'), 368_640)).toMatchObject({
    format: 'imd',
    diagnostic: 'unsupported',
  });
  const iso = Buffer.alloc(34 * 1024);
  iso.write('CD001', 32_769);
  expect(detectSoftware('disk.iso', iso, 650 * 1024 ** 2)).toMatchObject({
    format: 'iso',
    mediaKind: 'optical',
    diagnostic: 'inconsistent',
  });
  expect(detectSoftware('readme.dat', Buffer.alloc(512), 512)).toMatchObject({
    diagnostic: 'unrecognized',
  });
});

it('validates a data ISO without a filename hint and rejects malformed volume geometry', () => {
  const iso = iso9660Fixture();
  expect(detectSoftware('Install.dat', iso, iso.length)).toEqual({
    mediaKind: 'optical',
    format: 'iso',
    geometry: null,
    diagnostic: 'iso9660',
  });
  expect(detectSoftware('Install.iso', Buffer.alloc(iso.length), iso.length)).toMatchObject({
    diagnostic: 'unrecognized',
  });
  expect(detectSoftware('Install.iso', iso, iso.length - 2048)).toMatchObject({
    diagnostic: 'inconsistent',
  });
  const missingTerminator = Buffer.from(iso.subarray(0, 18 * 2048));
  expect(detectSoftware('Install.iso', missingTerminator, iso.length)).toMatchObject({
    diagnostic: 'unsupported',
  });
  iso.writeUInt32BE(42, 17 * 2048 + 84);
  expect(detectSoftware('Install.iso', iso, iso.length)).toMatchObject({
    diagnostic: 'inconsistent',
  });
});
it('rejects path injection and links, stages without overwrites and refuses a stale file sample', async () => {
  expect((await fs.inventory()).files).toEqual([]);
  for (const path of ['../outside', '/outside', 'C:\\outside', 'x/../outside', 'a/CON', 'a/b:c'])
    expect(() => softwarePathParts(path)).toThrow();
  const relative = 'Collection/Release/Distribution/Set/Disk 1.img';
  const bytes = Buffer.alloc(368_640);
  await fs.place(relative, bytes);
  await expect(fs.place(relative, Buffer.alloc(368_640, 1))).rejects.toMatchObject({
    code: 'EEXIST',
  });
  const file = join(root, ...relative.split('/'));
  expect(await readFile(file)).toEqual(bytes);
  await mkdir(join(root, 'not a proper media entry'));
  await symlink(
    join(root, 'Collection'),
    join(root, 'linked collection'),
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  const scanned = await fs.inventory();
  expect(scanned.files.map(({ relative }) => relative)).toEqual([relative]);
  expect(scanned.warnings).toContain('Unexpected entry: linked collection');
  await expect(
    fs.fileFingerprint(relative.replace('Collection', 'linked collection')),
  ).rejects.toMatchObject({ code: 'unsafe_directory' });
  const observed = scanned.files[0]!;
  await writeFile(file, Buffer.alloc(368_639, 1));
  await expect(fs.inspect(observed, Infinity)).rejects.toMatchObject({ code: 'unstable_file' });
});

it('reads only bounded optical sectors against the cataloged fingerprint', async () => {
  const relative = 'Collection/Release/Distribution/Set/Disc.iso';
  const iso = iso9660Fixture();
  const entry = { relative, fingerprint: await fs.place(relative, iso) };
  await expect(fs.readOptical(entry, 17 * 2048, 4096)).resolves.toEqual(
    iso.subarray(17 * 2048, 19 * 2048),
  );
  await expect(fs.readOptical(entry, 1, 2048)).rejects.toMatchObject({
    code: 'invalid_optical_read',
  });
  await expect(fs.readOptical(entry, iso.length, 2048)).rejects.toMatchObject({
    code: 'invalid_optical_read',
  });
  await writeFile(join(root, ...relative.split('/')), Buffer.alloc(iso.length, 0x5a));
  await expect(fs.readOptical(entry, 0, 2048)).rejects.toMatchObject({
    code: 'unstable_file',
  });
});
it('uses a persistent civil day key, skipping repeated DST times and handling missing hours', () => {
  const settings = { enabled: true, localTime: '02:30', timeZone: 'Europe/Rome' };
  expect(nextSoftwareScan(settings, new Date('2026-03-29T00:00:00Z'), null)).toBe(
    '2026-03-29T01:00:00.000Z',
  );
  expect(scheduledDay(settings, new Date('2026-10-25T00:30:00Z'))).toBe('2026-10-25');
  expect(scheduledDay(settings, new Date('2026-10-25T01:30:00Z'))).toBe('2026-10-25');
  expect(nextSoftwareScan(settings, new Date('2026-10-25T00:30:00Z'), '2026-10-25')).toBe(
    '2026-10-26T01:30:00.000Z',
  );
  expect(nextSoftwareScan({ ...settings, enabled: false }, new Date(), null)).toBeNull();
});
