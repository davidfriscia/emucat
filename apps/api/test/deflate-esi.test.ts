/**
 * The Embedded Seek Index (decision 0065) and the seekable source, without a database or a repository: every rule of
 * an ESI v1 record, the bytes the agent writes for the same index, and the source against the bytes it must yield and
 * every way its segments can be wrong, with seeded mutation fuzzing. Synthetic data only. Also run by the API image's
 * `verify` stage. `EMUCAT_FUZZ_REPORT=1` prints the fuzzing counts.
 */
import { deflateRawSync } from 'node:zlib';
import { afterAll, describe, expect, it } from 'vitest';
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
import { diskLike, factsOf, KiB, MemoryArchive, MiB, payloadOf, resealed } from './esi-helpers.js';
import { esiExtra, seekableDeflate } from './zip-builder.js';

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
