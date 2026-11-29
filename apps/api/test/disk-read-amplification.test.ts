/**
 * Read amplification (M3): how many bytes cross the repository connection to read a guest file, against the file's
 * own size. A stored image is read in cache blocks (64 KiB) plus the FAT and directory sectors on the way; a Deflated
 * image through its index reads compressed data from the checkpoint before the file, in segments of up to 8 MiB of
 * output. Both are bounded here, and a second read of the same file is served from memory. Synthetic images only.
 */
import { appendFileSync, readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { diskPreparationSchema, guestListingResponseSchema } from '@emucat/contracts';
import { afterEach, describe, expect, it } from 'vitest';
import { insertVm } from './browser-app.js';
import { closeServers, serverWorld, type ServerWorld } from './server-world.js';
import { closeWorlds } from './version-world.js';
import { buildZip, manifestFor } from './zip-builder.js';

afterEach(async () => {
  await closeWorlds();
  await closeServers();
});

const MiB = 1024 * 1024;
/** `EMUCAT_AMPLIFICATION_OUT=<file>` appends what was measured, one JSON line per case. */
const record = (value: unknown) => {
  const out = process.env.EMUCAT_AMPLIFICATION_OUT;
  if (out) appendFileSync(out, `${JSON.stringify(value)}\n`);
};
const image = (name: string) =>
  gunzipSync(readFileSync(new URL(`./fixtures/disk/${name}.gz`, import.meta.url)));

/** The FAT16 disk, followed by low-entropy data: a disk whose index has many checkpoints and real gaps. */
function largeDisk(totalBytes: number): Buffer {
  const head = image('fat16-mbr.img');
  const data = Buffer.alloc(totalBytes);
  head.copy(data, 0);
  let x = 0x9e3779b9;
  for (let i = head.length; i < totalBytes; i += 1) {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    data[i] = x & 3;
  }
  return data;
}

async function setup(w: ServerWorld, files: Record<string, Buffer>, stored: string[]) {
  await insertVm(w.context.pool, { emulatorType: '86box', vmName: 'Amp' });
  const { entries } = manifestFor('86box', 'Amp', files);
  for (const entry of entries) if (stored.includes(entry.name)) entry.stored = true;
  const { id } = await w.insertVersion(buildZip(entries), {
    vm: { emulatorType: '86box', vmName: 'Amp' },
  });
  return `/admin/vms/86box/Amp/versions/${id}/archive/disk`;
}

const q = (path: string, extra: Record<string, string> = {}) =>
  new URLSearchParams({ view: 'logical', path, ...extra }).toString();

async function guestFile(w: ServerWorld, base: string, path: string, name: string) {
  const listing = guestListingResponseSchema.parse(
    (await w.admin.get(`${base}/entries?${q(path, { partition: 'p1', guestPath: '[]' })}`)).json(),
  );
  const entry = listing.entries.find((e) => e.name === name);
  expect(entry?.sizeBytes).toBeGreaterThan(0);
  const read = async () => {
    w.sftp.resetStats();
    const response = await w.admin.get(
      `${base}/entry/download?${q(path, { partition: 'p1', guestPath: JSON.stringify([name]) })}`,
    );
    expect(response.statusCode, response.body).toBe(200);
    expect(response.rawPayload.length).toBe(entry?.sizeBytes);
    return { bytesRead: w.sftp.stats.bytesRead, reads: w.sftp.stats.reads.length };
  };
  const first = await read();
  const second = await read();
  return { size: entry?.sizeBytes as number, first, second };
}

describe('read amplification', () => {
  it('reads a stored image’s guest file in cache blocks, and once', async () => {
    const w = await serverWorld();
    const base = await setup(w, { 'hdd.img': image('fat16-mbr.img') }, ['hdd.img']);
    await w.admin.get(`${base}?${q('hdd.img')}`);
    const big = await guestFile(w, base, 'hdd.img', 'BIG.TXT');
    const frag = await guestFile(w, base, 'hdd.img', 'FRAG.BIN');
    record({ stored: { big, frag } });
    // At most the file, rounded out to 64 KiB blocks at each fragment, and the FAT sectors it needs.
    expect(big.first.bytesRead).toBeLessThanOrEqual(big.size + 4 * 64 * 1024);
    expect(frag.first.bytesRead).toBeLessThanOrEqual(frag.size + 16 * 64 * 1024);
    // A large contiguous read goes past the block cache, so that one big file does not evict everything else: it is
    // read again, exactly, never more. A small one is kept: its second read is served from memory.
    expect(big.second.bytesRead).toBeLessThanOrEqual(big.size + 64 * 1024);
    expect(frag.second.bytesRead).toBe(0);
  });

  it(
    'reads a Deflated image’s guest file from the checkpoint before it, never the whole entry',
    { timeout: 180_000 },
    async () => {
      const w = await serverWorld();
      const base = await setup(w, { 'hdd-large': largeDisk(160 * MiB) }, []);
      const post = await w.admin.request({
        method: 'POST',
        url: `${base}/preparations`,
        payload: { view: 'logical', path: 'hdd-large' },
      });
      let p = diskPreparationSchema.parse(post.json());
      while (!['ready', 'failed', 'cancelled'].includes(p.state)) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        p = diskPreparationSchema.parse((await w.admin.get(`${base}/preparations/${p.id}`)).json());
      }
      expect(p.state).toBe('ready');
      // Cold: from the first summary through the index to the file's last byte, everything the repository sent.
      w.sftp.resetStats();
      const summary = await w.admin.get(`${base}?${q('hdd-large')}`);
      expect(summary.statusCode, summary.body).toBe(200);
      const summaryBytes = w.sftp.stats.bytesRead;
      const big = await guestFile(w, base, 'hdd-large', 'BIG.TXT');
      // `guestFile` lists the root, then resets the counters before the file's own reads.
      const cold = summaryBytes + big.first.bytesRead;
      record({ indexed: { summaryBytes, big, compressedTotal: p.compressedTotal } });
      // The summary, the listing and the file come from the first segments only (8 MiB of output each, about 2 MiB
      // of this data), never the 36 MB entry; the file's own read then finds its segment in memory.
      expect(cold).toBeLessThan(6 * MiB);
      expect(cold).toBeLessThan(p.compressedTotal / 6);
      expect(big.second.bytesRead).toBe(0);
    },
  );
});
