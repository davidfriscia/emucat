/**
 * The lifecycle of disk openings (M5.1, finding M5-07 of the independent M5 review). An opening is tracked until it
 * has settled, not only while new requests can join it: one stopped and replaced still counts against the open-disk
 * limit while it unwinds, and closing Disk Explorer stops every opening and waits for it, so that none registers a
 * disk afterwards and whatever it had opened is closed exactly once.
 */
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import type { FastifyBaseLogger } from 'fastify';
import { describe, expect, it } from 'vitest';
import type { ArchiveInspection, ResolvedEntry } from '../src/archives/inspection.js';
import { DEFAULT_DISK_POLICY, type DiskPolicy } from '../src/disk/policy.js';
import { DiskSessions } from '../src/disk/session.js';

const disk = gunzipSync(readFileSync(new URL('./fixtures/disk/fat16-mbr.img.gz', import.meta.url)));
const quiet = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  debug: () => undefined,
  child() {
    return this;
  },
} as unknown as FastifyBaseLogger;

/** Archives that each hold the FAT disk as their only (TAR) member, opened only when a test lets them. */
function repository() {
  const gates: Array<() => void> = [];
  const archives = { opened: 0, closed: 0, started: 0 };
  const inspection = {
    async openArchive() {
      archives.started += 1;
      // Like a repository connection that is being made: it goes on until it is done, whoever stopped waiting.
      await new Promise<void>((resolve) => gates.push(resolve));
      archives.opened += 1;
      let closed = false;
      return {
        source: {
          sizeBytes: disk.length,
          async read(offset: number, length: number) {
            return Buffer.from(disk.subarray(offset, offset + length));
          },
        },
        check: async () => undefined,
        close: () => {
          if (closed) throw new Error('An archive closed twice');
          closed = true;
          archives.closed += 1;
        },
      };
    },
  } as unknown as ArchiveInspection;
  return {
    inspection,
    archives,
    waiting: () => gates.length,
    release: () => {
      for (const open of gates.splice(0)) open();
    },
  };
}

function entry(path: string): ResolvedEntry {
  return {
    identity: {
      versionId: '00000000-0000-4000-8000-000000000001',
      emulatorType: 'virtualbox',
      vmName: 'Lifecycle',
      repositoryId: 'repository',
      archiveKey: 'lifecycle.ova',
      sizeBytes: disk.length,
      sha256: '0'.repeat(64),
    },
    remoteModifiedAt: null,
    view: 'physical',
    entry: { path, name: path, type: 'file', sizeBytes: disk.length },
    locator: { format: 'tar', dataOffset: 0, sizeBytes: disk.length },
    verifySha256: null,
    manifestSha256: null,
  } as unknown as ResolvedEntry;
}

const settle = (promise: Promise<unknown>) =>
  promise.then(
    (value) => ({ value }),
    (error: unknown) => ({ error }),
  );
const until = async (condition: () => boolean) => {
  for (let i = 0; i < 200 && !condition(); i += 1) await new Promise((r) => setTimeout(r, 5));
  expect(condition()).toBe(true);
};
const policy = (max: number): DiskPolicy => ({
  ...DEFAULT_DISK_POLICY,
  sessions: { ...DEFAULT_DISK_POLICY.sessions, max },
});
const summary = (sessions: DiskSessions, path: string, signal = new AbortController().signal) =>
  sessions.use('user', entry(path), signal, async (session) => session.summary.scheme);

describe('disk openings until they settle', () => {
  it('closes Disk Explorer only once every opening has stopped, and keeps nothing it opened', async () => {
    const repo = repository();
    const sessions = new DiskSessions(repo.inspection, quiet, policy(4));
    const request = settle(summary(sessions, 'disk.img'));
    await until(() => repo.waiting() === 1);

    let closed = false;
    const closing = Promise.resolve(sessions.closeAll()).then(() => (closed = true));
    await new Promise((r) => setTimeout(r, 20));
    // The opening is still under way: closing waits for it.
    expect(closed).toBe(false);
    repo.release();
    await closing;

    expect(await request).toHaveProperty('error');
    // What the opening had opened is closed, once; no disk was registered after the close.
    expect(repo.archives).toEqual({ started: 1, opened: 1, closed: 1 });
    expect(sessions.stats()).toMatchObject({ open: 0, opening: 0, ntfsWorkers: 0 });
    // And nothing opens afterwards.
    expect(await settle(summary(sessions, 'disk.img'))).toMatchObject({
      error: { code: 'disk_busy' },
    });
    expect(repo.archives.started).toBe(1);
  });

  it('counts an opening everyone gave up on against the open-disk limit until it has unwound', async () => {
    const repo = repository();
    const sessions = new DiskSessions(repo.inspection, quiet, policy(2));
    // A request opens disk A and is given up on: the opening stops, but its connection is still being made.
    const gone = new AbortController();
    const first = settle(summary(sessions, 'a.img', gone.signal));
    await until(() => repo.waiting() === 1);
    gone.abort(new Error('the person went away'));
    expect(await first).toMatchObject({ error: { message: 'the person went away' } });

    // Disk A is asked for again: a new opening (the stopped one is never joined).
    const second = settle(summary(sessions, 'a.img'));
    await until(() => repo.waiting() === 2);
    expect(sessions.stats().opening).toBe(2);
    // Two openings hold the two places: disk B is refused, not opened as a third.
    expect(await settle(summary(sessions, 'b.img'))).toMatchObject({
      error: { code: 'disk_busy' },
    });
    expect(repo.archives.started).toBe(2);

    repo.release();
    expect(await second).toEqual({ value: 'mbr' });
    await until(() => sessions.stats().opening === 0);
    // The stopped opening kept nothing; the new one is the open disk.
    expect(sessions.stats()).toMatchObject({ open: 1, opening: 0 });
    expect(repo.archives).toEqual({ started: 2, opened: 2, closed: 1 });
    await sessions.closeAll();
    expect(repo.archives).toEqual({ started: 2, opened: 2, closed: 2 });
    expect(sessions.stats()).toMatchObject({ open: 0, opening: 0 });
  });

  it('goes on opening for the requests still waiting when one of them leaves', async () => {
    const repo = repository();
    const sessions = new DiskSessions(repo.inspection, quiet, policy(4));
    const gone = new AbortController();
    const leaving = settle(summary(sessions, 'disk.img', gone.signal));
    const staying = settle(summary(sessions, 'disk.img'));
    await until(() => repo.waiting() === 1);
    gone.abort(new Error('the person went away'));
    expect(await leaving).toMatchObject({ error: { message: 'the person went away' } });
    repo.release();
    expect(await staying).toEqual({ value: 'mbr' });
    expect(repo.archives).toEqual({ started: 1, opened: 1, closed: 0 });
    await sessions.closeAll();
    expect(repo.archives).toEqual({ started: 1, opened: 1, closed: 1 });
  });
});
