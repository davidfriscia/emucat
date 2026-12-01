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
import { bufferEntry, context, openLocal, readWhole } from './disk-helpers.js';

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
