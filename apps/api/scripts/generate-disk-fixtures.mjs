#!/usr/bin/env node
/**
 * Regenerates Disk Image Explorer's synthetic test images and their references (decision 0062):
 *
 *   node scripts/generate-disk-fixtures.mjs [image]
 *
 * Runs `test/fixtures/disk/generate.sh` in a Debian container with qemu-utils, dosfstools, mtools, fdisk, gdisk,
 * genisoimage, ntfs-3g and libguestfs (the M1 assessment's `emucat-assess-diskref:local` by default), writing the
 * compressed images and `reference.txt` into `test/fixtures/disk`. Not needed to run the tests, only to change them.
 */
import { execFileSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const api = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const fixtures = join(api, 'test', 'fixtures', 'disk');
const image = process.argv[2] ?? 'emucat-assess-diskref:local';
execFileSync(
  'docker',
  [
    'run',
    '--rm',
    '-v',
    `${fixtures}:/out`,
    '-v',
    `${join(fixtures, 'generate.sh')}:/generate.sh:ro`,
    image,
    'bash',
    '/generate.sh',
  ],
  { stdio: 'inherit', env: { ...process.env, MSYS_NO_PATHCONV: '1' } },
);
