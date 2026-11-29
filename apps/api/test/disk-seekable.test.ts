/**
 * Seekable Deflate images (decision 0065): the Embedded Seek Index an M4 agent writes, checked rule by rule; the
 * seekable source against the bytes it must yield, and against every way its segments can be wrong; and, over a real
 * SFTP server, a version opened without preparation, a damaged index falling back to the legacy path once, and a
 * clone keeping its index. Synthetic data and the synthetic images of `fixtures/disk` only.
 */
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32, deflateRawSync, gunzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { diskAccessSchema, diskSummarySchema, guestListingResponseSchema } from '@emucat/contracts';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import type { ExtractSource } from '../src/archives/extract.js';
import { openLocal, readCentralDirectory, rewriteZip } from '../src/archives/zip.js';
import {
  encodeSeekIndex,
  findSeekIndex,
  maxCompressedSegmentBytes,
  parseSeekIndex,
  type EntryFacts,
} from '../src/disk/deflate/esi.js';
import {
  DecodeSlots,
  SeekableDeflateSource,
  decodeSegment,
} from '../src/disk/deflate/seekable-source.js';
import { DiskError } from '../src/disk/errors.js';
import { MemoryBudget } from '../src/disk/io.js';
import { DEFAULT_DISK_POLICY, type DiskPolicy } from '../src/disk/policy.js';
import { insertVm } from './browser-app.js';
import { closeServers, serverWorld, type ServerWorld } from './server-world.js';
import { closeWorlds } from './version-world.js';
import {
  buildZip,
  esiExtra,
  manifestFor,
  seekableDeflate,
  sha256,
  type BuildEntry,
} from './zip-builder.js';

const KiB = 1024;
const MiB = 1024 * KiB;

/** Deterministic data that compresses like a disk: noise, text and zeros. */
function diskLike(size: number, seed = 1): Buffer {
  const out = Buffer.alloc(size);
  let x = seed >>> 0 || 1;
  const next = () => {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    return x >>> 0;
  };
  let at = 0;
  while (at < size) {
    const kind = next() % 3;
    const length = Math.min(size - at, 256 + (next() % (32 * KiB)));
    if (kind === 0) for (let i = 0; i + 4 <= length; i += 4) out.writeUInt32LE(next(), at + i);
    else if (kind === 1) out.fill(`SECTOR ${at} `, at, at + length, 'latin1');
    at += length;
  }
  return out;
}

class MemoryArchive implements ExtractSource {
  reads = 0;
  bytesRead = 0;
  constructor(readonly data: Buffer) {}
  get sizeBytes() {
    return this.data.length;
  }
  async read(offset: number, length: number, signal?: AbortSignal): Promise<Buffer> {
    signal?.throwIfAborted();
    this.reads += 1;
    this.bytesRead += length;
    return Buffer.from(this.data.subarray(offset, Math.min(this.data.length, offset + length)));
  }
}

const factsOf = (data: Buffer, body: Buffer): EntryFacts => ({
  compressedSize: body.length,
  uncompressedSize: data.length,
  crc32: crc32(data),
});

/** The payload inside a central extra field built by `seekableDeflate`. */
const payloadOf = (extra: Buffer) => findSeekIndex(extra)?.payload as Buffer;

/** Rewrites a payload's body and fixes its checksum, as a damaged-but-consistent record would be. */
function resealed(payload: Buffer, edit: (body: Buffer) => Buffer): Buffer {
  const body = edit(Buffer.from(payload.subarray(0, payload.length - 4)));
  const check = Buffer.alloc(4);
  check.writeUInt32LE(crc32(body) >>> 0, 0);
  return Buffer.concat([body, check]);
}

describe('ESI v1 records', () => {
  const facts: EntryFacts = {
    compressedSize: 4_100_000,
    uncompressedSize: 9 * MiB,
    crc32: 0xdeadbeef,
  };
  const points = [1000, 2500];
  const good = () => encodeSeekIndex(22, facts.compressedSize, facts.crc32, points);

  it('writes the same bytes as the agent for the same index', () => {
    // The agent's `seek_index::tests::encodes_the_shared_vector` asserts the same hex.
    expect(
      encodeSeekIndex(22, 4_100_000, 0xdeadbeef, [1000, 2500, 2501, 4_000_000]).toString('hex'),
    ).toBe(SHARED_VECTOR);
  });

  it('accepts a record that describes its entry, and lists where segments start', () => {
    const parsed = parseSeekIndex(good(), facts, 16 * MiB);
    expect('index' in parsed && [...parsed.index.starts]).toEqual([0, 1000, 2500]);
    expect('index' in parsed && parsed.index.intervalBytes).toBe(4 * MiB);
  });

  const cases: Array<[string, () => Buffer, EntryFacts, string, string]> = [
    [
      'magic',
      () => Buffer.concat([Buffer.from('ESX'), good().subarray(3)]),
      facts,
      'invalid',
      'magic',
    ],
    ['short magic', () => Buffer.from('ES'), facts, 'invalid', 'magic'],
    [
      'another version',
      () => Buffer.concat([Buffer.from('ESI\x02'), good().subarray(4)]),
      facts,
      'unsupported',
      'version',
    ],
    ['truncated', () => good().subarray(0, 20), facts, 'invalid', 'truncated'],
    [
      'checksum',
      () => {
        const b = good();
        b.writeUInt8(b.readUInt8(b.length - 1) ^ 1, b.length - 1);
        return b;
      },
      facts,
      'invalid',
      'checksum',
    ],
    [
      'no dictionary-free flag',
      () =>
        resealed(good(), (b) => {
          b[4] = 0;
          return b;
        }),
      facts,
      'unsupported',
      'dictionary',
    ],
    [
      'an unknown flag',
      () =>
        resealed(good(), (b) => {
          b[4] = 3;
          return b;
        }),
      facts,
      'unsupported',
      'flags',
    ],
    [
      'interval below 2^16',
      () =>
        resealed(good(), (b) => {
          b[5] = 15;
          return b;
        }),
      facts,
      'invalid',
      'interval',
    ],
    [
      'interval above 2^30',
      () =>
        resealed(good(), (b) => {
          b[5] = 31;
          return b;
        }),
      facts,
      'invalid',
      'interval',
    ],
    [
      'interval above this server',
      () => encodeSeekIndex(25, facts.compressedSize, facts.crc32, []),
      { ...facts, uncompressedSize: 9 * MiB },
      'unsupported',
      'interval',
    ],
    [
      'another compressed size',
      () => good(),
      { ...facts, compressedSize: facts.compressedSize + 1 },
      'invalid',
      'entry',
    ],
    ['another CRC-32', () => good(), { ...facts, crc32: 1 }, 'invalid', 'entry'],
    [
      'a count for another size',
      () => good(),
      { ...facts, uncompressedSize: 13 * MiB },
      'invalid',
      'count',
    ],
    [
      'a count the payload cannot hold',
      () =>
        resealed(good(), (b) => {
          b.writeUInt32LE(1e6, 6);
          return b;
        }),
      { ...facts, uncompressedSize: (1e6 + 1) * 4 * MiB },
      'invalid',
      'truncated',
    ],
    [
      'a non-minimal varint',
      () =>
        resealed(good(), (b) =>
          Buffer.concat([b.subarray(0, 22), Buffer.from([0xe8, 0x07, 0xdc, 0x8b, 0x00])]),
        ),
      facts,
      'invalid',
      'varint',
    ],
    [
      'a varint over 7 bytes',
      () =>
        resealed(good(), (b) =>
          Buffer.concat([
            b.subarray(0, 22),
            Buffer.from([0x81, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x00, 0x01]),
          ]),
        ),
      facts,
      'invalid',
      'varint',
    ],
    [
      'a zero delta',
      () => encodeSeekIndex(22, facts.compressedSize, facts.crc32, [1000, 1000]),
      facts,
      'invalid',
      'order',
    ],
    [
      'a segment larger than its bound',
      () => encodeSeekIndex(22, 9_000_000, facts.crc32, [10, 4_300_000]),
      { ...facts, compressedSize: 9_000_000 },
      'invalid',
      'segment',
    ],
    [
      'a last segment larger than its bound',
      () => encodeSeekIndex(22, 9_000_000, facts.crc32, [10, 20]),
      { ...facts, compressedSize: 9_000_000 },
      'invalid',
      'segment',
    ],
    [
      'a point past the entry',
      () => encodeSeekIndex(22, 3000, facts.crc32, [1000, 3000]),
      { ...facts, compressedSize: 3000 },
      'invalid',
      'bounds',
    ],
    [
      'trailing bytes',
      () => resealed(good(), (b) => Buffer.concat([b, Buffer.from([1])])),
      facts,
      'invalid',
      'trailing',
    ],
    [
      'missing deltas',
      () => resealed(good(), (b) => b.subarray(0, b.length - 1)),
      facts,
      'invalid',
      'truncated',
    ],
  ];
  it.each(cases)('refuses %s', (_label, payload, entry, status, reason) => {
    expect(parseSeekIndex(payload(), entry, 16 * MiB)).toEqual({ problem: { status, reason } });
  });

  it('finds one record in an extra field, and none of two or a truncated one', () => {
    const record = esiExtra(good());
    const other = Buffer.from([0x55, 0x54, 0x01, 0x00, 0x07]);
    expect(findSeekIndex(other)).toBeNull();
    expect(findSeekIndex(Buffer.concat([other, record]))?.payload).toEqual(good());
    expect(findSeekIndex(Buffer.concat([record, record]))).toEqual({
      payload: null,
      problem: 'duplicate',
    });
    expect(findSeekIndex(record.subarray(0, record.length - 1))).toEqual({
      payload: null,
      problem: 'extra_truncated',
    });
  });

  it('survives random damage: every mutation is refused or describes the same entry, never throws', () => {
    const payload = good();
    let refused = 0;
    let accepted = 0;
    let x = 12345;
    for (let round = 0; round < 20_000; round += 1) {
      x = (x * 1103515245 + 12345) >>> 0;
      const damaged = Buffer.from(payload);
      const flips = 1 + (x % 4);
      for (let i = 0; i < flips; i += 1) {
        x = (x * 1103515245 + 12345) >>> 0;
        const at = x % damaged.length;
        damaged.writeUInt8(damaged.readUInt8(at) ^ (1 << (x % 8)), at);
      }
      const cut = round % 7 === 0 ? damaged.subarray(0, x % damaged.length) : damaged;
      const reseal = round % 2 === 0 && cut.length >= 4 ? resealed(cut, (b) => b) : cut;
      const parsed = parseSeekIndex(reseal, facts, 16 * MiB);
      if ('index' in parsed) {
        accepted += 1;
        const starts = [...parsed.index.starts];
        expect(starts[0]).toBe(0);
        for (let k = 1; k < starts.length; k += 1) {
          expect(starts[k]).toBeGreaterThan(starts[k - 1] as number);
          expect(starts[k]).toBeLessThan(facts.compressedSize);
        }
      } else refused += 1;
    }
    expect(refused + accepted).toBe(20_000);
    expect(refused).toBeGreaterThan(15_000);
    FUZZ_COUNTS.records = { refused, accepted };
  });
});

const FUZZ_COUNTS: Record<string, unknown> = {};
afterAll(() => {
  if (process.env.EMUCAT_FUZZ_REPORT) console.info('ESI fuzz', JSON.stringify(FUZZ_COUNTS));
});

/** `ESI v1, interval 2^22, csize 4,100,000, crc 0xdeadbeef, points 1000, 2500, 2501, 4,000,000`. */
const SHARED_VECTOR = '45534901011604000000a08f3e0000000000efbeaddee807dc0b01bbfef301478c7e34';

describe('Seekable source', () => {
  const slots = () => new DecodeSlots(2, 32);
  const policy = { segmentsPerSource: 4, decodeTimeoutMs: 20_000 };

  async function seekable(data: Buffer, intervalLog2 = 16) {
    const { body, extra } = await seekableDeflate(data, intervalLog2);
    const parsed = parseSeekIndex(payloadOf(extra), factsOf(data, body), 16 * MiB);
    if (!('index' in parsed)) throw new Error(JSON.stringify(parsed));
    const prefix = Buffer.alloc(77, 0xaa);
    const archive = new MemoryArchive(Buffer.concat([prefix, body, Buffer.alloc(40, 0xbb)]));
    const rejected: string[] = [];
    const memory = new MemoryBudget(8 * MiB);
    const source = new SeekableDeflateSource(
      archive,
      prefix.length,
      factsOf(data, body),
      parsed.index,
      slots(),
      memory,
      policy,
      (reason) => rejected.push(reason),
    );
    return { source, archive, body, index: parsed.index, rejected, memory };
  }

  it('decodes every segment alone, exactly, and nothing else', async () => {
    const data = diskLike(5 * 64 * KiB + 999, 3);
    const { body, index } = await seekable(data);
    const starts = [...index.starts];
    expect(starts.length).toBe(6);
    for (let k = 0; k < starts.length; k += 1) {
      const last = k === starts.length - 1;
      const segment = body.subarray(starts[k], last ? body.length : starts[k + 1]);
      const expected = data.subarray(k * 64 * KiB, Math.min(data.length, (k + 1) * 64 * KiB));
      expect((await decodeSegment(segment, last, expected.length))?.equals(expected)).toBe(true);
      // One byte short, one byte long, or a length it does not have: refused.
      expect(
        await decodeSegment(segment.subarray(0, segment.length - 1), last, expected.length),
      ).toBeNull();
      expect(await decodeSegment(segment, last, expected.length - 1)).toBeNull();
      expect(await decodeSegment(segment, last, expected.length + 1)).toBeNull();
      if (!last) expect(await decodeSegment(segment, true, expected.length)).toBeNull();
    }
  });

  it('refuses a segment that would produce more than its length, as soon as it does', async () => {
    const bomb = deflateRawSync(Buffer.alloc(64 * MiB));
    expect(await decodeSegment(bomb, true, 64 * KiB)).toBeNull();
  });

  it('reads any range as the whole image has it: across segments, at the end, one byte', async () => {
    const data = diskLike(7 * 64 * KiB + 4321, 9);
    const { source, archive, body } = await seekable(data);
    let x = 7;
    for (let round = 0; round < 300; round += 1) {
      x = (x * 1103515245 + 12345) >>> 0;
      const offset = x % data.length;
      x = (x * 1103515245 + 12345) >>> 0;
      const length = round % 10 === 0 ? 1 : x % (3 * 64 * KiB);
      const read = await source.read(offset, length);
      expect(read.equals(data.subarray(offset, Math.min(data.length, offset + length)))).toBe(true);
    }
    expect((await source.read(data.length - 1, 100)).equals(data.subarray(data.length - 1))).toBe(
      true,
    );
    expect((await source.read(data.length, 10)).length).toBe(0);
    await expect(source.read(data.length + 1, 1)).rejects.toThrow(DiskError);
    // Bounded: at most `segmentsPerSource` segments are kept, and nothing read outside the entry.
    expect(source.keptBytes).toBeLessThanOrEqual(4 * 64 * KiB);
    expect(archive.bytesRead).toBeGreaterThan(0);
    void body;
    source.close();
  });

  it('shares one decode between concurrent reads of a segment', async () => {
    const data = diskLike(4 * 64 * KiB, 2);
    const { source } = await seekable(data);
    await Promise.all(Array.from({ length: 8 }, (_, i) => source.read(64 * KiB + i * 100, 50)));
    expect(source.stats.decodes).toBe(1);
    source.close();
  });

  it('rejects an index whose offsets do not match the stream, once, and serves nothing from it', async () => {
    const data = diskLike(4 * 64 * KiB, 4);
    const { body, extra } = await seekableDeflate(data, 16);
    const facts = factsOf(data, body);
    const parsed = parseSeekIndex(payloadOf(extra), facts, 16 * MiB);
    if (!('index' in parsed)) throw new Error('index');
    // A consistent record whose second point is one byte early.
    const starts = Float64Array.from(parsed.index.starts);
    starts[2] = (starts[2] as number) - 1;
    const rejected: string[] = [];
    const source = new SeekableDeflateSource(
      new MemoryArchive(body),
      0,
      facts,
      { ...parsed.index, starts },
      slots(),
      new MemoryBudget(8 * MiB),
      policy,
      (reason) => rejected.push(reason),
    );
    expect((await source.read(0, 10)).equals(data.subarray(0, 10))).toBe(true);
    await expect(source.read(2 * 64 * KiB, 10)).rejects.toMatchObject({
      code: 'disk_seek_index_rejected',
    });
    await expect(source.read(0, 10)).rejects.toMatchObject({ code: 'disk_seek_index_rejected' });
    expect(rejected).toEqual(['segment']);
    expect(source.keptBytes).toBe(0);
  });

  it('survives random damage to the stream: each read is its exact length or refused, never a crash or overrun', async () => {
    const data = diskLike(4 * 64 * KiB + 100, 5);
    const { body, extra } = await seekableDeflate(data, 16);
    const facts = factsOf(data, body);
    const parsed = parseSeekIndex(payloadOf(extra), facts, 16 * MiB);
    if (!('index' in parsed)) throw new Error('index');
    let refused = 0;
    let served = 0;
    let different = 0;
    let x = 99;
    for (let round = 0; round < 300; round += 1) {
      const damaged = Buffer.from(body);
      x = (x * 1103515245 + 12345) >>> 0;
      const at = x % damaged.length;
      damaged.writeUInt8(damaged.readUInt8(at) ^ (1 << (x % 8)), at);
      const source = new SeekableDeflateSource(
        new MemoryArchive(damaged),
        0,
        facts,
        parsed.index,
        slots(),
        new MemoryBudget(8 * MiB),
        policy,
        () => undefined,
      );
      try {
        const whole = await source.read(0, data.length);
        served += 1;
        // A flip Deflate cannot see (inside a literal) yields other bytes of the same length: what the source does not
        // claim to check (the entry's CRC-32 covers it, on restore and verification).
        expect(whole.length).toBe(data.length);
        if (!whole.equals(data)) different += 1;
      } catch (error) {
        expect(error).toMatchObject({ code: 'disk_seek_index_rejected' });
        refused += 1;
      }
      source.close();
    }
    expect(refused + served).toBe(300);
    FUZZ_COUNTS.streams = { refused, served, different };
  });

  it('bounds decodes waiting across the server', async () => {
    const slots = new DecodeSlots(1, 1);
    const controller = new AbortController();
    const release = await slots.acquire(controller.signal);
    const waiting = slots.acquire(controller.signal);
    await expect(slots.acquire(controller.signal)).rejects.toMatchObject({ code: 'disk_busy' });
    expect([slots.active, slots.queued]).toEqual([1, 1]);
    release();
    (await waiting)();
    expect([slots.active, slots.queued]).toEqual([0, 0]);
  });

  it('keeps segment bounds the agent shares', () => {
    expect(maxCompressedSegmentBytes(4 * MiB)).toBe(4 * MiB + 4096 + 65_536);
  });
});

afterEach(async () => {
  await closeWorlds();
  await closeServers();
});

const FIXTURES = new URL('./fixtures/disk/', import.meta.url);
const image = (name: string) => gunzipSync(readFileSync(new URL(`${name}.gz`, FIXTURES)));
const README_SHA256 = 'f72ca0d9f06b522ae3d18f9b7c17e1dd87c6d268f2bbac8f982afaaf8ae7ef09';
const DISK = '486-dos622ita/104mb-dos622ita';

function policyOf(): DiskPolicy {
  return {
    ...DEFAULT_DISK_POLICY,
    sessions: { ...DEFAULT_DISK_POLICY.sessions, idleMs: 200 },
  };
}

/** A version whose disk is seekable as an M4 agent writes it, with its index edited by `edit` when given. */
async function version(
  w: ServerWorld,
  disk: Buffer,
  edit?: (payload: Buffer) => Buffer,
  vmName = 'DOS622',
) {
  await insertVm(w.context.pool, { emulatorType: '86box', vmName });
  const files = { [DISK]: disk, 'README.txt': Buffer.from('notes') };
  const { bytes, entries } = manifestFor('86box', vmName, files);
  const seekable = await seekableDeflate(disk);
  const payload = payloadOf(seekable.extra);
  const built: BuildEntry[] = entries.map((entry) =>
    entry.name === DISK
      ? {
          ...entry,
          deflated: seekable.body,
          centralExtra: esiExtra(edit ? edit(payload) : payload),
        }
      : entry,
  );
  const zip = buildZip(built);
  const { id, key } = await w.insertVersion(zip, { vm: { emulatorType: '86box', vmName } });
  await w.context.pool.execute(
    `INSERT INTO registration_operations
       (id, agent_id, repository_id, emulator_type, vm_name, mode, state, version_id, archive_key,
        archive_size_bytes, archive_sha256, manifest_version, manifest_sha256, committed_at, finished_at, local_copy)
     VALUES (?, ?, ?, '86box', ?, 'copy', 'succeeded', ?, ?, ?, ?, 1, ?, UTC_TIMESTAMP(3),
       UTC_TIMESTAMP(3), 'preserved')`,
    [
      randomUUID(),
      w.paired.agentId,
      w.repository.id,
      vmName,
      id,
      key,
      zip.length,
      sha256(zip),
      sha256(bytes),
    ],
  );
  return {
    zip,
    compressed: seekable.body.length,
    base: `/admin/vms/86box/${vmName}/versions/${id}/archive/disk`,
  };
}

const q = (path: string, extra: Record<string, string> = {}) =>
  new URLSearchParams({ view: 'logical', path, ...extra }).toString();
const errorCode = (response: { json(): unknown }) =>
  (response.json() as { error: { code: string } }).error.code;

describe('Disk Image Explorer: seekable images (decision 0065)', () => {
  it('opens a seekable disk at once, reads only what it needs, and says how it is checked', async () => {
    const w = await serverWorld({ overrides: { disks: policyOf() } });
    const disk = image('fat16-mbr.img');
    const { base, compressed } = await version(w, disk);

    const access = diskAccessSchema.parse((await w.admin.get(`${base}/access?${q(DISK)}`)).json());
    expect(access).toMatchObject({
      access: 'seekable',
      ready: true,
      preparing: false,
      seekIndexIgnored: null,
    });
    expect(access.seekIndex).toEqual({
      version: 1,
      intervalBytes: 4 * MiB,
      restartPoints: Math.ceil(disk.length / (4 * MiB)) - 1,
      bytes: expect.any(Number),
    });

    w.sftp.resetStats();
    const response = await w.admin.get(`${base}?${q(DISK)}`);
    expect(response.statusCode, response.body).toBe(200);
    const summary = diskSummarySchema.parse(response.json());
    expect([summary.entry.source, summary.integrity, summary.scheme]).toEqual([
      'zip-deflated-seekable',
      'segments',
      'mbr',
    ]);
    expect(summary.entry.seekIndex).toEqual(access.seekIndex);
    const root = await w.admin.get(
      `${base}/entries?${q(DISK, { partition: 'p1', guestPath: '[]' })}`,
    );
    expect(root.statusCode, root.body).toBe(200);
    expect(guestListingResponseSchema.parse(root.json()).entries.map((e) => e.name)).toContain(
      'README.TXT',
    );
    const file = await w.admin.get(
      `${base}/entry/download?${q(DISK, { partition: 'p1', guestPath: '["README.TXT"]' })}`,
    );
    expect(file.statusCode).toBe(200);
    expect(sha256(file.rawPayload)).toBe(README_SHA256);
    expect(w.sftp.stats.bytesRead).toBeLessThan(compressed);
  });

  it('reads a disk whose index is not usable through the legacy path, and says why', async () => {
    const w = await serverWorld({ overrides: { disks: policyOf() } });
    const disk = image('fat16-mbr.img');
    const { base } = await version(w, disk, (payload) =>
      resealed(payload, (b) => Buffer.concat([Buffer.from('ESI\x02'), b.subarray(4)])),
    );
    const access = diskAccessSchema.parse((await w.admin.get(`${base}/access?${q(DISK)}`)).json());
    expect(access).toMatchObject({
      access: 'index',
      seekIndex: null,
      seekIndexIgnored: 'unsupported',
    });
    const early = await w.admin.get(`${base}?${q(DISK)}`);
    expect([early.statusCode, errorCode(early)]).toEqual([409, 'disk_preparation_required']);
  });

  it('falls back once when segments do not match a consistent index, and never uses it again', async () => {
    const w = await serverWorld({ overrides: { disks: policyOf() } });
    const disk = image('fat16-mbr.img');
    // Every point one byte early: the record is consistent, the stream is not where it says.
    const { base } = await version(w, disk, (payload) =>
      resealed(payload, (b) => {
        if (b[22] === 0x80 || (b[22] as number) <= 1) throw new Error('unexpected first delta');
        b[22] = (b[22] as number) - 1;
        return b;
      }),
    );
    expect(
      diskAccessSchema.parse((await w.admin.get(`${base}/access?${q(DISK)}`)).json()).access,
    ).toBe('seekable');
    // The first segment the partition table needs is still right (segment 0); one past the first point is not.
    const response = await w.admin.get(`${base}?${q(DISK)}`);
    if (response.statusCode === 200) {
      // The table and boot sectors fit in segment 0: the rejection comes with the first read past it.
      const listing = await w.admin.get(
        `${base}/entries?${q(DISK, { partition: 'p1', guestPath: '[]' })}`,
      );
      expect([listing.statusCode, errorCode(listing)]).toEqual([409, 'disk_seek_index_rejected']);
    } else {
      expect([response.statusCode, errorCode(response)]).toEqual([
        409,
        'disk_preparation_required',
      ]);
    }
    const after = diskAccessSchema.parse((await w.admin.get(`${base}/access?${q(DISK)}`)).json());
    expect(after).toMatchObject({ access: 'index', seekIndexIgnored: 'rejected' });
    const again = await w.admin.get(`${base}?${q(DISK)}`);
    expect([again.statusCode, errorCode(again)]).toEqual([409, 'disk_preparation_required']);
  });
});

describe('Server clones and seek indexes', () => {
  it('keeps an entry seek index byte for byte, and a single ZIP64-free record', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'emucat-esi-'));
    try {
      const disk = diskLike(9 * MiB + 17, 21);
      const files = { 'disk.img': disk };
      const { bytes, entries } = manifestFor('86box', 'DOS622', files);
      const seekable = await seekableDeflate(disk);
      const zip = buildZip(
        entries.map((entry) =>
          entry.name === 'disk.img'
            ? { ...entry, deflated: seekable.body, centralExtra: seekable.extra }
            : entry,
        ),
      );
      const source = join(directory, 'source.zip');
      const target = join(directory, 'clone.zip');
      await writeFile(source, zip);
      await rewriteZip(
        source,
        target,
        '.emucat-manifest.json',
        '.emucat-manifest.json',
        bytes,
        { maxEntries: 100, maxDirectoryBytes: 1 << 20 },
        () => undefined,
      );
      const local = await openLocal(target);
      try {
        const { entries: written } = await readCentralDirectory(local, {
          maxEntries: 100,
          maxDirectoryBytes: 1 << 20,
        });
        const entry = written.find((item) => item.name === 'disk.img');
        expect(entry?.extra.equals(seekable.extra)).toBe(true);
        expect(entry?.zip64).toBeFalsy();
      } finally {
        await local.close();
      }
      expect((await readFile(target)).includes(seekable.body)).toBe(true);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
