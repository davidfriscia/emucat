import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { diskHeadHint, probeDiskHead } from '../src/disk/deflate/head-probe.js';
import { DEFAULT_DISK_POLICY } from '../src/disk/policy.js';
import { DISK_HINT_BYTES } from '../src/archives/explorer.js';

/**
 * Archive Explorer's disk hint (M3): the head probe's rules, applied to the first bytes Archive Explorer reads of a
 * binary file to tell its type, with the structure that decided. A hint only: it never refuses and never throws for
 * what the bytes hold.
 */

const fixture = (name: string) =>
  gunzipSync(readFileSync(join(import.meta.dirname, 'fixtures', 'disk', name)));
const signal = new AbortController().signal;
const hint = (head: Buffer, size = 104_857_600) =>
  diskHeadHint(head.subarray(0, DISK_HINT_BYTES), size, DEFAULT_DISK_POLICY, signal);

function mbr(type: number, start = 63, count = 204_000) {
  const sector = Buffer.alloc(DISK_HINT_BYTES);
  sector[446] = 0x80;
  sector[446 + 4] = type;
  sector.writeUInt32LE(start, 446 + 8);
  sector.writeUInt32LE(count, 446 + 12);
  sector.writeUInt32LE(0x0e1ca700, 440);
  sector[510] = 0x55;
  sector[511] = 0xaa;
  return sector;
}

describe('disk hint from the head', () => {
  it('names an MBR with a known partition type', async () => {
    expect(await hint(mbr(0x06))).toEqual({ verdict: 'disk', structure: 'an MBR partition table' });
  });

  it('names a QCOW2 header', async () => {
    const head = Buffer.alloc(DISK_HINT_BYTES);
    head.writeUInt32BE(0x514649fb, 0);
    expect(await hint(head)).toEqual({ verdict: 'disk', structure: 'a QCOW2 header' });
  });

  it('names an optical volume, whose descriptor lies at 32 KiB', async () => {
    const iso = fixture('cd-plain.iso.gz');
    expect(await hint(iso, iso.length)).toEqual({
      verdict: 'disk',
      structure: 'an optical volume descriptor',
    });
  });

  it('leaves undecided an extended partition chain that lies beyond the head, and never refuses it', async () => {
    // Its logical partitions' EBRs lie past the bytes read: not judged here, so the explicit action is offered.
    const image = fixture('ebr.img.gz');
    expect(await hint(image, image.length)).toEqual({ verdict: 'undecided', structure: null });
  });

  it('says an unsupported format is one, by name', async () => {
    const head = Buffer.alloc(DISK_HINT_BYTES);
    head.write('vhdxfile', 0, 'latin1');
    expect(await hint(head)).toEqual({ verdict: 'unsupported', structure: 'VHDX' });
    head.fill(0);
    head.write('COWD', 0, 'latin1');
    expect(await hint(head)).toEqual({ verdict: 'unsupported', structure: 'VMDK COWD' });
  });

  it('identifies a hosted sparse VMDK candidate without reading its index', async () => {
    const head = Buffer.alloc(DISK_HINT_BYTES);
    head.write('KDMV');
    head.writeUInt32LE(3, 4);
    head.writeUInt32LE(0x30001, 8);
    head.writeBigUInt64LE(1n, 28);
    head.writeBigUInt64LE(1n, 36);
    head.writeBigUInt64LE((1n << 64n) - 1n, 56);
    head.writeUInt16LE(1, 77);
    expect(await hint(head)).toEqual({ verdict: 'disk', structure: 'a VMDK sparse header' });
  });

  it('says not a disk for bytes without structure: zeros, noise, a lone boot signature', async () => {
    expect(await hint(Buffer.alloc(DISK_HINT_BYTES))).toEqual({
      verdict: 'not-disk',
      structure: null,
    });
    const noise = Buffer.alloc(DISK_HINT_BYTES);
    let x = 0x2545f491;
    for (let i = 0; i < noise.length; i += 1) {
      x ^= x << 13;
      x ^= x >>> 17;
      x ^= x << 5;
      noise[i] = x & 0xff;
    }
    noise[446] = 0x33; // not a partition status byte
    expect((await hint(noise)).verdict).toBe('not-disk');
    const signature = Buffer.alloc(DISK_HINT_BYTES);
    signature[510] = 0x55;
    signature[511] = 0xaa;
    expect((await hint(signature)).verdict).toBe('not-disk');
  });

  it('leaves undecided an MBR of unknown types whose filesystems lie beyond the head', async () => {
    expect(await hint(mbr(0x7f, 2048))).toEqual({ verdict: 'undecided', structure: null });
  });

  it('keeps the head probe itself unchanged: it still refuses what is not a disk', async () => {
    const policy = DEFAULT_DISK_POLICY;
    expect(await probeDiskHead(mbr(0x06), 104_857_600, policy, signal)).toBe('disk');
    await expect(
      probeDiskHead(Buffer.alloc(DISK_HINT_BYTES), 104_857_600, policy, signal),
    ).rejects.toMatchObject({ code: 'disk_not_recognized' });
    const head = Buffer.alloc(DISK_HINT_BYTES);
    head.write('vhdxfile', 0, 'latin1');
    await expect(probeDiskHead(head, 104_857_600, policy, signal)).rejects.toMatchObject({
      code: 'disk_format_unsupported',
    });
  });

  it('answers concurrent hints each with its own structure', async () => {
    const qcow = Buffer.alloc(DISK_HINT_BYTES);
    qcow.writeUInt32BE(0x514649fb, 0);
    const results = await Promise.all([
      hint(mbr(0x06)),
      hint(qcow),
      hint(Buffer.alloc(DISK_HINT_BYTES)),
    ]);
    expect(results.map((r) => r.structure)).toEqual([
      'an MBR partition table',
      'a QCOW2 header',
      null,
    ]);
  });
});
