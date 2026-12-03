/**
 * Ownership of a VMDK grain decode when its consumers are given up on (M5.1, finding M5-02 of the independent M5
 * review). A consumer whose request ended while its grain table was looked up neither starts nor joins a decode; a
 * decode that every consumer has left still has an observer of its own, so its failure is never an unhandled rejection;
 * a consumer still waiting receives the decode's own result; and every reservation is back once the decode settles.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDisk } from '../src/disk/formats/index.js';
import type { VirtualDisk } from '../src/disk/formats/types.js';
import { MemoryBudget, ReadBudget, type ByteSource } from '../src/disk/io.js';
import { DEFAULT_DISK_POLICY } from '../src/disk/policy.js';
import { vmdkFixture } from './vmdk-fixture.js';

const grain = 65_536;
const name = 'disk.vmdk';
// No decoded grain is kept, so that every read of a grain is a decode (the cache is not what is tested here).
const policy = { ...DEFAULT_DISK_POLICY, vmdkGrainCacheBytes: 0 };

/** Two grains of distinct bytes, in one grain table. */
function raw(): Buffer {
  const bytes = Buffer.alloc(2 * grain);
  for (let i = 0; i < bytes.length; i += 1) bytes[i] = (i * 7 + (i >> 16)) & 0xff;
  return bytes;
}

/**
 * An image whose reads can be held, so that a test acts while a decode is known to wait on the archive. `hold(after)`
 * lets `after` more reads through first: a decode reads its grain's 12-byte marker, then reserves memory for the
 * compressed grain and reads it, so `hold(1)` holds a decode that has reserved its input.
 */
function holdable(bytes: Buffer) {
  let held: Array<() => void> | null = null;
  let pass = 0;
  let waiting = 0;
  const source: ByteSource = {
    sizeBytes: bytes.length,
    async read(at, n) {
      if (held && pass > 0) pass -= 1;
      else if (held) {
        waiting += 1;
        await new Promise<void>((resolve) => held!.push(resolve));
        waiting -= 1;
      }
      return Buffer.from(bytes.subarray(at, at + n));
    },
  };
  return {
    source,
    hold: (after = 0) => {
      held = [];
      pass = after;
    },
    waiting: () => waiting,
    release: () => {
      const resolve = held ?? [];
      held = null;
      for (const r of resolve) r();
    },
  };
}

const settle = (promise: Promise<unknown>) =>
  promise.then(
    () => null,
    (error: unknown) => error,
  );
const ticks = async (n = 20) => {
  for (let i = 0; i < n; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

describe.each(['footer', 'front'] as const)('VMDK grain decodes given up on (%s)', (profile) => {
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => unhandled.push(reason);
  beforeEach(() => {
    unhandled.length = 0;
    process.on('unhandledRejection', onUnhandled);
  });
  afterEach(() => {
    process.off('unhandledRejection', onUnhandled);
  });

  const data = raw();
  const metadata = new MemoryBudget(32 * 1024 * 1024);
  const ctx = (signal = new AbortController().signal) => ({
    signal,
    policy,
    budget: new ReadBudget(policy.listingReadBytes, policy.readsPerOperation, grain),
    metadata,
  });

  /** Opens the disk and reads its second grain once, so that the grain table is held and the next lookup is a hit. */
  async function opened(source: ByteSource): Promise<{ disk: VirtualDisk; baseline: number }> {
    const disk = await openDisk(source, ctx(), name);
    expect((await disk.read(grain, 16, ctx())).equals(data.subarray(grain, grain + 16))).toBe(true);
    return { disk, baseline: metadata.usedBytes };
  }

  it('starts no decode for a consumer given up on during its table lookup, and leaves nothing unobserved', async () => {
    const image = holdable(vmdkFixture(data, name, profile));
    const { disk, baseline } = await opened(image.source);
    try {
      const cancelled = new AbortController();
      // The table lookup is a hit, settled in a microtask: the request ends just after it, before the grain.
      const read = settle(disk.read(0, 16, ctx(cancelled.signal)));
      cancelled.abort(new Error('the person went away'));
      expect(await read).toMatchObject({ message: 'the person went away' });
      await ticks();
      expect(unhandled).toEqual([]);
      expect(metadata.usedBytes).toBe(baseline);
      // The grain decodes normally for the next request.
      expect((await disk.read(0, 16, ctx())).equals(data.subarray(0, 16))).toBe(true);
    } finally {
      disk.close();
    }
    await ticks();
    expect(unhandled).toEqual([]);
    expect(metadata.usedBytes).toBe(0);
  });

  it('gives a consumer still waiting the decode result when another consumer of it leaves', async () => {
    const image = holdable(vmdkFixture(data, name, profile));
    const { disk, baseline } = await opened(image.source);
    try {
      image.hold();
      const live = disk.read(0, 4096, ctx());
      const cancelled = new AbortController();
      const leaving = settle(disk.read(0, 4096, ctx(cancelled.signal)));
      for (let i = 0; i < 100 && image.waiting() === 0; i += 1) await ticks(1);
      expect(image.waiting()).toBeGreaterThan(0);
      cancelled.abort(new Error('the person went away'));
      expect(await leaving).toMatchObject({ message: 'the person went away' });
      image.release();
      expect((await live).equals(data.subarray(0, 4096))).toBe(true);
      await ticks();
      expect(metadata.usedBytes).toBe(baseline);
    } finally {
      image.release();
      disk.close();
    }
    await ticks();
    expect(unhandled).toEqual([]);
    expect(metadata.usedBytes).toBe(0);
  });

  it('ends a decode whose last consumer leaves, releases its memory once it settles, and decodes again', async () => {
    const image = holdable(vmdkFixture(data, name, profile));
    const { disk, baseline } = await opened(image.source);
    try {
      image.hold(1);
      const cancelled = new AbortController();
      const leaving = settle(disk.read(0, 4096, ctx(cancelled.signal)));
      for (let i = 0; i < 100 && image.waiting() === 0; i += 1) await ticks(1);
      expect(image.waiting()).toBeGreaterThan(0);
      cancelled.abort(new Error('the person went away'));
      expect(await leaving).toMatchObject({ message: 'the person went away' });
      // The decode still waits on its compressed grain: the memory reserved for it is still held.
      expect(metadata.usedBytes).toBeGreaterThan(baseline);
      image.release();
      await ticks();
      expect(metadata.usedBytes).toBe(baseline);
      expect(unhandled).toEqual([]);
      expect((await disk.read(0, 16, ctx())).equals(data.subarray(0, 16))).toBe(true);
    } finally {
      image.release();
      disk.close();
    }
    await ticks();
    expect(unhandled).toEqual([]);
    expect(metadata.usedBytes).toBe(0);
  });
});
