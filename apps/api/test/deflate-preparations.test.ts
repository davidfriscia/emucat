import { readFileSync } from 'node:fs';
import { crc32, deflateRawSync, gunzipSync } from 'node:zlib';
import type { FastifyBaseLogger } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import type { ExtractSource } from '../src/archives/extract.js';
import type { ArchiveInspection, ResolvedEntry } from '../src/archives/inspection.js';
import { DeflatePreparations } from '../src/disk/deflate/preparations.js';
import { ApiError } from '../src/errors.js';
import { DEFAULT_DISK_POLICY, type DiskPolicy } from '../src/disk/policy.js';

/**
 * The preparation coordinator of decision 0063 on its own: shared builds, consumers, heartbeats, the queue, the
 * deadline, the index cache's budget and pins, and invalidation. The archive is in memory; the engine is the real one.
 */

const KiB = 1024;
const MiB = 1024 * KiB;
const FLOPPY = gunzipSync(readFileSync(new URL('./fixtures/disk/floppy.img.gz', import.meta.url)));

const silent = {
  info() {},
  warn() {},
  error() {},
  debug() {},
  trace() {},
  fatal() {},
  child() {
    return silent;
  },
} as unknown as FastifyBaseLogger;

function policyOf(index: Partial<DiskPolicy['index']> = {}): DiskPolicy {
  return {
    ...DEFAULT_DISK_POLICY,
    // Anything over 64 KiB is read through an index here.
    deflate: { ...DEFAULT_DISK_POLICY.deflate, maxEntryBytes: 64 * KiB },
    index: {
      ...DEFAULT_DISK_POLICY.index,
      spacingBytes: 64 * KiB,
      readChunkBytes: 32 * KiB,
      ...index,
      preparations: { ...DEFAULT_DISK_POLICY.index.preparations, ...index.preparations },
    },
  };
}

class Archive implements ExtractSource {
  delayMs = 0;
  reads = 0;
  constructor(readonly data: Buffer) {}
  get sizeBytes() {
    return this.data.length;
  }
  async read(offset: number, length: number, signal?: AbortSignal) {
    signal?.throwIfAborted();
    this.reads += 1;
    if (this.delayMs) await new Promise((resolve) => setTimeout(resolve, this.delayMs));
    signal?.throwIfAborted();
    return Buffer.from(this.data.subarray(offset, offset + length));
  }
}

let serial = 0;

/** One deflated entry in a ZIP local header, and what the archive index would resolve for it. */
function entryOf(plain: Buffer, name = `disk${(serial += 1)}.img`) {
  const compressed = deflateRawSync(plain);
  const nameBytes = Buffer.from(name);
  const header = Buffer.alloc(30);
  header.writeUInt32LE(0x04034b50, 0);
  header.writeUInt16LE(20, 4);
  header.writeUInt16LE(8, 8);
  header.writeUInt32LE(crc32(plain) >>> 0, 14);
  header.writeUInt32LE(compressed.length, 18);
  header.writeUInt32LE(plain.length, 22);
  header.writeUInt16LE(nameBytes.length, 26);
  const data = Buffer.concat([header, nameBytes, compressed, Buffer.alloc(64)]);
  const resolved = {
    identity: {
      versionId: 'v1',
      repositoryId: 'r1',
      archiveKey: `k/${name}.zip`,
      sizeBytes: data.length,
      sha256: 'a'.repeat(64),
      emulatorType: '86box',
      vmName: 'DOS622',
    },
    remoteModifiedAt: 1,
    view: 'logical',
    entry: { name, path: name, type: 'file', sizeBytes: plain.length },
    locator: {
      format: 'zip',
      name,
      localHeaderOffset: 0,
      compressedSize: compressed.length,
      uncompressedSize: plain.length,
      method: 8,
      crc32: crc32(plain) >>> 0,
      flags: 0,
      limit: data.length,
    },
    verifySha256: null,
    manifestSha256: null,
  } as unknown as ResolvedEntry;
  return { archive: new Archive(data), resolved };
}

/** An inspection that opens these archives, counting what it opens and closes; one can be made to have changed. */
function inspectionOf(archives: Map<string, Archive>) {
  const counts = { opened: 0, closed: 0 };
  const changed = new Set<string>();
  const inspection = {
    async openArchive(resolved: ResolvedEntry) {
      const archive = archives.get(resolved.identity.archiveKey) as Archive;
      counts.opened += 1;
      let closed = false;
      return {
        source: archive,
        check: async () => {
          if (changed.has(resolved.identity.archiveKey)) {
            throw new ApiError(409, 'archive_changed', 'archive_changed');
          }
        },
        close: () => {
          if (!closed) counts.closed += 1;
          closed = true;
        },
      };
    },
  } as unknown as ArchiveInspection;
  return { inspection, counts, changed };
}

const open: DeflatePreparations[] = [];
afterEach(() => {
  for (const preparations of open.splice(0)) preparations.close();
});

function world(policy = policyOf(), entries = 1, now?: () => number) {
  const made = Array.from({ length: entries }, () => entryOf(FLOPPY));
  const archives = new Map(
    made.map((entry) => [entry.resolved.identity.archiveKey, entry.archive]),
  );
  const { inspection, counts, changed } = inspectionOf(archives);
  const preparations = new DeflatePreparations(inspection, silent, policy, now);
  open.push(preparations);
  return { preparations, counts, changed, entries: made };
}

async function until(check: () => boolean, ms = 10_000) {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > ms) throw new Error('Timed out');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

const SCOPE = '86box\0dos622\0v1';

describe('Deflate preparations', () => {
  it('shares one build between everyone who asks, each with an id of their own', async () => {
    const { preparations, counts, entries } = world();
    const [{ resolved, archive }] = entries as [(typeof entries)[0]];
    archive.delayMs = 2;
    expect(preparations.access(resolved)).toMatchObject({
      access: 'index',
      ready: false,
      autoPrepare: true,
    });
    const a = preparations.start('alice', SCOPE, resolved);
    const b = preparations.start('bob', SCOPE, resolved);
    // Asking again joins one's own preparation.
    expect(preparations.start('alice', SCOPE, resolved).id).toBe(a.id);
    expect(a.id).not.toBe(b.id);
    expect(preparations.stats()).toMatchObject({ builds: 1, preparations: 2 });
    await until(() => preparations.status('alice', SCOPE, a.id).state === 'ready');
    expect(preparations.status('bob', SCOPE, b.id).state).toBe('ready');
    expect(counts).toEqual({ opened: 1, closed: 1 });
    expect(preparations.access(resolved)).toMatchObject({ ready: true, preparing: false });
    expect(preparations.stats()).toMatchObject({ builds: 0, indexes: 1 });
    // A preparation is the asker's own, under the version it was made for.
    expect(() => preparations.status('bob', SCOPE, a.id)).toThrow(
      expect.objectContaining({ code: 'disk_preparation_not_found' }),
    );
    expect(() => preparations.status('alice', '86box\0dos622\0v2', a.id)).toThrow(
      expect.objectContaining({ code: 'disk_preparation_not_found' }),
    );
    // Once ready, a new request is ready at once, with nothing read.
    const reads = archive.reads;
    expect(preparations.start('carol', SCOPE, resolved).state).toBe('ready');
    expect(archive.reads).toBe(reads);
  });

  it('stops the build when its last consumer leaves, and releases everything', async () => {
    const { preparations, counts, entries } = world();
    const [{ resolved, archive }] = entries as [(typeof entries)[0]];
    archive.delayMs = 20;
    const a = preparations.start('alice', SCOPE, resolved);
    const b = preparations.start('bob', SCOPE, resolved);
    await until(() => counts.opened === 1);
    expect(preparations.cancel('alice', SCOPE, a.id).state).toBe('cancelled');
    // Bob still waits: the build goes on.
    expect(preparations.stats().builds).toBe(1);
    preparations.cancel('bob', SCOPE, b.id);
    await until(() => preparations.stats().builds === 0);
    await until(() => counts.closed === 1);
    expect(preparations.stats()).toMatchObject({ indexes: 0, indexBytes: 0, preparations: 0 });
    await until(
      () => preparations.workers.memory.usedBytes === 0 || preparations.workers.count <= 1,
    );
  });

  it('forgets a preparation whose browser stopped asking, and stops its build', async () => {
    let clock = 1_000_000;
    const { preparations, entries } = world(policyOf(), 1, () => clock);
    const [{ resolved, archive }] = entries as [(typeof entries)[0]];
    archive.delayMs = 20;
    const a = preparations.start('alice', SCOPE, resolved);
    clock += DEFAULT_DISK_POLICY.index.preparations.heartbeatMs + 1;
    preparations.sweep();
    expect(() => preparations.status('alice', SCOPE, a.id)).toThrow(
      expect.objectContaining({ code: 'disk_preparation_not_found' }),
    );
    await until(() => preparations.stats().builds === 0);
    expect(preparations.access(resolved).ready).toBe(false);
  });

  it('bounds builds: a queue, a limit per person, and a deadline', async () => {
    const policy = policyOf({
      maxBuilds: 1,
      maxQueuedBuilds: 1,
      preparations: { ...DEFAULT_DISK_POLICY.index.preparations, perUser: 2 },
    });
    const { preparations, entries } = world(policy, 4);
    for (const entry of entries) entry.archive.delayMs = 20;
    const [e1, e2, e3, e4] = entries as [
      (typeof entries)[0],
      (typeof entries)[0],
      (typeof entries)[0],
      (typeof entries)[0],
    ];
    preparations.start('alice', SCOPE, e1.resolved);
    const queued = preparations.start('bob', SCOPE, e2.resolved);
    expect(queued.state).toBe('queued');
    expect(() => preparations.start('carol', SCOPE, e3.resolved)).toThrow(
      expect.objectContaining({ code: 'disk_preparation_busy' }),
    );
    // Joining a build already running takes no room in the queue.
    expect(preparations.start('dave', SCOPE, e1.resolved).state).not.toBe('failed');
    expect(() => {
      preparations.start('alice', SCOPE, e2.resolved);
      preparations.start('alice', SCOPE, e4.resolved);
    }).toThrow(expect.objectContaining({ code: 'disk_preparation_busy' }));

    const late = world(policyOf({ buildTimeoutMs: 50 }));
    const [slow] = late.entries as [(typeof entries)[0]];
    slow.archive.delayMs = 30;
    const timed = late.preparations.start('alice', SCOPE, slow.resolved);
    await until(() => late.preparations.status('alice', SCOPE, timed.id).state === 'failed');
    expect(late.preparations.status('alice', SCOPE, timed.id).error).toBe(
      'disk_preparation_timeout',
    );
    await until(() => late.counts.closed === late.counts.opened);
  });

  it('keeps indexes within the cache, never dropping one in use', async () => {
    // A build reserves its index's upper bound (23 checkpoints of 32 KiB, nearly all the cache) until it knows the real size.
    const { preparations, entries } = world(
      policyOf({ cacheBytes: 760 * KiB, maxIndexBytes: 760 * KiB }),
      2,
    );
    const [first, second] = entries as [(typeof entries)[0], (typeof entries)[0]];
    const a = preparations.start('alice', SCOPE, first.resolved);
    await until(() => preparations.status('alice', SCOPE, a.id).state === 'ready');
    // An open disk pins its index.
    const source = preparations.opener(first.resolved)(
      first.archive,
      30 + first.resolved.entry.name.length,
    );
    expect(source).not.toBeNull();
    expect((await source!.read(0, 512)).equals(FLOPPY.subarray(0, 512))).toBe(true);
    expect(() => preparations.start('alice', SCOPE, second.resolved)).toThrow(
      expect.objectContaining({ code: 'disk_resource_limit' }),
    );
    source!.close();
    // Unpinned, the idle index makes room.
    const b = preparations.start('alice', SCOPE, second.resolved);
    await until(() => preparations.status('alice', SCOPE, b.id).state === 'ready');
    expect(preparations.access(first.resolved).ready).toBe(false);
    expect(preparations.access(second.resolved).ready).toBe(true);
    expect(preparations.cache.memory.usedBytes).toBeLessThanOrEqual(760 * KiB);
  });

  it('drops the indexes of an archive found replaced, and fails a build of it', async () => {
    const { preparations, changed, entries } = world();
    const [{ resolved, archive }] = entries as [(typeof entries)[0]];
    const a = preparations.start('alice', SCOPE, resolved);
    await until(() => preparations.status('alice', SCOPE, a.id).state === 'ready');
    const source = preparations.opener(resolved)(archive, 30 + resolved.entry.name.length);
    preparations.invalidate(resolved);
    expect(preparations.access(resolved).ready).toBe(false);
    // A reader already using it keeps it until it closes.
    expect((await source!.read(MiB, 16)).equals(FLOPPY.subarray(MiB, MiB + 16))).toBe(true);
    source!.close();
    expect(preparations.cache.memory.usedBytes).toBe(0);
    changed.add(resolved.identity.archiveKey);
    const b = preparations.start('alice', SCOPE, resolved);
    expect(b.id).not.toBe(a.id);
    await until(() => preparations.status('alice', SCOPE, b.id).state === 'failed');
    expect(preparations.status('alice', SCOPE, b.id).error).toBe('archive_changed');
    expect(preparations.access(resolved).ready).toBe(false);
  });

  it('refuses a file that is not a disk from its head, without a full pass', async () => {
    const noise = Buffer.alloc(8 * MiB);
    for (let i = 0; i < noise.length; i += 4) noise.writeUInt32LE((i * 2654435761) >>> 0, i);
    const made = entryOf(noise, 'random.bin');
    const { inspection } = inspectionOf(
      new Map([[made.resolved.identity.archiveKey, made.archive]]),
    );
    const preparations = new DeflatePreparations(
      inspection,
      silent,
      policyOf({ readChunkBytes: 64 * KiB }),
    );
    open.push(preparations);
    const a = preparations.start('alice', SCOPE, made.resolved);
    await until(() => preparations.status('alice', SCOPE, a.id).state === 'failed');
    expect(preparations.status('alice', SCOPE, a.id).error).toBe('disk_not_recognized');
    // The head probe and the local header only: far less than the entry.
    expect(made.archive.reads).toBeLessThan(4);
  });
});
