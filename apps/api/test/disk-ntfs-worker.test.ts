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
