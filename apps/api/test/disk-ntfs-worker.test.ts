/**
 * The NTFS worker's calls when a request is given up on while its call waits behind another (found by the M5
 * container acceptance: a cancelled browse of an NTFS volume, then the worker stopping, ended the API process with an
 * unhandled rejection). A call cancelled before it runs is not sent, the next call gets its own result, and the
 * worker stopping afterwards fails nothing that no one waits for.
 *
 * The call before the cancelled one is a single worker call (`details`): a listing makes two, and the cancelled call
 * would then run between them.
 */
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { GuestFilesystem, GuestNode } from '../src/disk/fs/types.js';
import { NtfsWorkers, type NtfsWorkerSlot } from '../src/disk/fs/ntfs.js';
import { MemoryBudget } from '../src/disk/io.js';
import { DEFAULT_DISK_POLICY } from '../src/disk/policy.js';
import { insertVm } from './browser-app.js';
import { bufferEntry, context, openLocal, readWhole } from './disk-helpers.js';
import { closeServers, serverWorld } from './server-world.js';
import { closeWorlds } from './version-world.js';
import { buildZip, manifestFor } from './zip-builder.js';

const image = (name: string) =>
  gunzipSync(readFileSync(new URL(`./fixtures/disk/${name}.gz`, import.meta.url)));
const settle = (promise: Promise<unknown>) =>
  promise.then(
    () => null,
    (error: unknown) => error,
  );

describe('NTFS worker calls given up on', () => {
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => unhandled.push(reason);
  beforeEach(() => {
    unhandled.length = 0;
    process.on('unhandledRejection', onUnhandled);
  });
  afterEach(() => {
    process.off('unhandledRejection', onUnhandled);
  });

  /** A details call, then a listing whose request is given up on while it waits behind it. */
  async function cancelBehindDetails(fs: GuestFilesystem, file: GuestNode) {
    const first = fs.details(file, context());
    const cancelled = new AbortController();
    const second = settle(fs.list(fs.root(), context(undefined, cancelled.signal)));
    cancelled.abort(new Error('the person went away'));
    await first;
    expect(await second).toMatchObject({ message: 'the person went away' });
  }

  async function aFile(fs: GuestFilesystem) {
    const root = await fs.list(fs.root(), context());
    const file = root.find((node) => node.entry.type === 'file' && (node.entry.sizeBytes ?? 0) > 0);
    expect(file, 'a non-empty file in the fixture root').toBeDefined();
    return file!;
  }

  it('does not send a call cancelled while queued, and the next call gets its own result', async () => {
    const local = await openLocal(bufferEntry(image('ntfs-mbr.img')));
    try {
      const fs = await local.fs('p1');
      const file = await aFile(fs);
      const size = file.entry.sizeBytes!;
      const expected = await readWhole(fs, file, size);

      await cancelBehindDetails(fs, file);
      // The next call is answered with the file's bytes, not with the cancelled call's listing.
      expect((await readWhole(fs, file, size)).equals(expected)).toBe(true);
      // The worker was not stopped for it: the volume goes on answering.
      expect((await fs.list(fs.root(), context())).length).toBeGreaterThan(0);
    } finally {
      local.close();
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(unhandled).toEqual([]);
  });

  it('fails nothing unobserved when the worker stops after a cancelled call', async () => {
    const local = await openLocal(bufferEntry(image('ntfs-mbr.img')));
    const fs = await local.fs('p1');
    await cancelBehindDetails(fs, await aFile(fs));
    // The volume is closed (its worker terminated) with the cancelled call the last one asked for.
    local.close();
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(unhandled).toEqual([]);
  });
});

/**
 * A worker's slot and memory belong to its thread until the thread has exited (M5.1, finding M5-03 of the independent
 * M5 review): a worker told to stop is retiring, still counted and still reserved; the next volume waits for its exit,
 * never for longer than its own request; both are freed exactly once.
 */
describe('NTFS worker retirement', () => {
  const policy = { ...DEFAULT_DISK_POLICY, ntfsWorkers: 1 };
  const reservation = policy.ntfs.reservationBytes;

  it('admits the next worker only once a retiring one has exited, and frees its slot and memory once', async () => {
    const memory = new MemoryBudget(reservation);
    let first: NtfsWorkerSlot | null = null;
    const workers = new NtfsWorkers(policy, memory, () => {
      // Closing an idle volume stops its worker: it retires, its thread still running.
      first!.retire();
      return true;
    });
    first = await workers.acquire(new AbortController().signal);
    expect([workers.count, workers.retiring, memory.usedBytes]).toEqual([1, 0, reservation]);

    let admitted: NtfsWorkerSlot | null = null;
    const next = workers.acquire(new AbortController().signal).then((slot) => (admitted = slot));
    await new Promise((resolve) => setImmediate(resolve));
    // The retiring worker still holds its slot and its memory: the next one has not started.
    expect(admitted).toBeNull();
    expect([workers.count, workers.retiring, memory.usedBytes]).toEqual([1, 1, reservation]);

    // Its thread exits; release is idempotent, and retiring after the exit changes nothing.
    first.release();
    first.release();
    first.retire();
    await next;
    expect(admitted).not.toBeNull();
    expect([workers.count, workers.retiring, memory.usedBytes]).toEqual([1, 0, reservation]);
    admitted!.release();
    expect([workers.count, workers.retiring, memory.usedBytes]).toEqual([0, 0, 0]);
  });

  it('refuses at once when no worker is retiring and no idle volume holds one', async () => {
    const workers = new NtfsWorkers(policy, new MemoryBudget(reservation), () => false);
    const held = await workers.acquire(new AbortController().signal);
    await expect(workers.acquire(new AbortController().signal)).rejects.toMatchObject({
      code: 'disk_busy',
    });
    held.release();
    expect(workers.count).toBe(0);
  });

  it('stops waiting for a retiring worker when its own request ends, without taking or leaking a slot', async () => {
    const memory = new MemoryBudget(reservation);
    const workers = new NtfsWorkers(policy, memory, () => false);
    const held = await workers.acquire(new AbortController().signal);
    held.retire();
    const request = new AbortController();
    const waiting = workers.acquire(request.signal);
    request.abort(new Error('the person went away'));
    await expect(waiting).rejects.toMatchObject({ message: 'the person went away' });
    held.release();
    expect([workers.count, workers.retiring, memory.usedBytes]).toEqual([0, 0, 0]);
  });

  it('keeps a closed volume’s worker counted and reserved until its thread exits', async () => {
    const local = await openLocal(bufferEntry(image('ntfs-mbr.img')));
    const { ntfs, workerMemory } = local.own;
    try {
      const fs = await local.fs('p1');
      expect(ntfs.count).toBe(1);
      fs.close();
      // Told to stop, not yet exited: still the process's worker, still reserved.
      expect([ntfs.count, ntfs.retiring, workerMemory.usedBytes]).toEqual([
        1,
        1,
        DEFAULT_DISK_POLICY.ntfs.reservationBytes,
      ]);
      for (let i = 0; i < 500 && ntfs.count > 0; i += 1)
        await new Promise((r) => setTimeout(r, 10));
      expect([ntfs.count, ntfs.retiring, workerMemory.usedBytes]).toEqual([0, 0, 0]);
    } finally {
      local.close();
    }
  });
});

/**
 * When every NTFS worker is in use, opening another NTFS volume closes the least recently used idle disk that holds
 * one, and its worker is free at once (found by the M5 container acceptance: the least recently used idle disk was
 * often a FAT or VMDK one, which freed nothing, and an NTFS disk closed its worker only after the refusal).
 */
describe('NTFS workers freed for another volume', () => {
  afterEach(async () => {
    await closeWorlds();
    await closeServers();
  });

  it('closes an idle NTFS disk, never an idle disk without a worker, and the new volume opens', async () => {
    const w = await serverWorld({
      overrides: {
        disks: {
          ...DEFAULT_DISK_POLICY,
          ntfsWorkers: 1,
          sessions: { ...DEFAULT_DISK_POLICY.sessions, idleMs: 60_000 },
        },
      },
    });
    await insertVm(w.context.pool, { emulatorType: '86box', vmName: 'Workers' });
    const files = {
      'vm.cfg': Buffer.from('[General]\nmachine = ibm_at\n'),
      'ntfs-a.img': image('ntfs-mbr.img'),
      'ntfs-b.qcow2': image('ntfs.qcow2'),
      'fat.img': image('fat16-mbr.img'),
    };
    const { entries } = manifestFor('86box', 'Workers', files);
    for (const entry of entries) if (entry.name !== 'vm.cfg') entry.stored = true;
    const { id } = await w.insertVersion(buildZip(entries), {
      vm: { emulatorType: '86box', vmName: 'Workers' },
    });
    const root = async (path: string) => {
      const query = new URLSearchParams({
        view: 'logical',
        path,
        partition: 'p1',
        guestPath: '[]',
      }).toString();
      const response = await w.admin.get(
        `/admin/vms/86box/Workers/versions/${id}/archive/disk/entries?${query}`,
      );
      return `${response.statusCode} ${response.statusCode === 200 ? '' : response.body}`.trim();
    };

    // The only worker goes to ntfs-a; then a FAT disk is used, more recently.
    expect(await root('ntfs-a.img')).toBe('200');
    expect(await root('fat.img')).toBe('200');
    // ntfs-b needs the worker: ntfs-a (idle, older) is closed for it.
    expect(await root('ntfs-b.qcow2')).toBe('200');
    // The FAT disk is now the least recently used idle disk, but it holds no worker: ntfs-b is closed instead.
    expect(await root('ntfs-a.img')).toBe('200');
    // And the FAT disk stayed open all along (its listing is still served from its open session).
    w.sftp.resetStats();
    expect(await root('fat.img')).toBe('200');
    expect(w.sftp.stats.bytesRead).toBe(0);
  }, 60_000);
});
