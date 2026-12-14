import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import console from 'node:console';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

const [upstream, fork, original] = process.argv.slice(2);
if (!original) throw new Error('Usage: node probe-native.mjs STAGED_UPSTREAM STAGED_FORK DISK1');
const bytes = readFileSync(original);
assert.equal(
  createHash('sha256').update(bytes).digest('hex'),
  '54c370f50eec1bf16586f9e90472da5536dc2c1f3adee7242f01935531137e14',
);
for (const [label, stage] of [
  ['upstream', upstream],
  ['fork', fork],
]) {
  const load = (file) =>
    import(pathToFileURL(join(stage, 'machines', 'pcx86', 'modules', 'v2', file)).href);
  const [{ default: FDC }, { default: Disk }, { default: DiskMenu }] = await Promise.all(
    ['fdc.js', 'disk.js', 'diskmenu.js'].map(load),
  );
  for (const [bay, capacity] of [360, 1200, 1440].entries()) {
    const fdc = new FDC({ id: `b5f-${label}-${capacity}.fdc`, diskettes: [] });
    fdc.aDriveTypes = [capacity, capacity];
    fdc.chipset = { getDIPFloppyDriveSize: (index) => (index < 2 ? capacity : 0) };
    assert(fdc.initController());
    const limits = fdc.getDriveLimits();
    assert.deepEqual(limits, [2, capacity === 360 ? 40 : 80]);
    fdc.menu = new DiskMenu(fdc, null, '', limits);
    fdc.aDiskettes = fdc.menu.aDisks;
    const drive = fdc.aDrives[0];
    for (const size of [160, 180, 320, 360, 720, 1200, 1440, 1680, 1840, 2880]) {
      const originalProbe = size === 1440;
      const input = originalProbe
        ? bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
        : new ArrayBuffer(size * 1024);
      const disk = new Disk(fdc, drive, 'preload');
      disk.sDiskName = `B5f ${size}`;
      disk.sDiskPath = `/b5f-${bay}-${size}.img`;
      disk.fnNotify = fdc.doneLoadDrive;
      disk.buildDisk(input, false);
      const geometry = disk.info();
      const mounted = drive.disk === disk;
      assert.equal(mounted, size <= 360 || capacity !== 360);
      if (originalProbe && mounted) {
        assert.deepEqual(
          [drive.nCylinders, drive.nHeads, drive.nSectors],
          [80, 2, capacity === 1200 ? 15 : 18],
        );
        assert.deepEqual([drive.nDiskCylinders, drive.nDiskHeads, drive.nDiskSectors], [80, 2, 18]);
        const sector = disk.seek(0, 0, 18, null, false);
        assert(sector, 'Native Disk must expose sector 18');
        const sectorBytes = Buffer.from(
          Array.from({ length: 512 }, (_, index) => disk.read(sector, index)),
        );
        assert.deepEqual(sectorBytes, bytes.subarray(17 * 512, 18 * 512));
      }
      if (mounted) {
        fdc.unloadDrive(0, true, true);
        assert(!drive.disk && drive.fChanged);
      }
      console.log(JSON.stringify({ label, capacity, size, geometry, mounted, limits }));
    }
  }
}
