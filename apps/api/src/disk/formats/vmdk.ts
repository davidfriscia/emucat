import { inflate } from 'node:zlib';
import { DecodeSlots } from '../deflate/seekable-source.js';
import { DiskError } from '../errors.js';
import {
  checkRange,
  raceAbort,
  type ByteSource,
  type ReadContext,
  type Reservation,
} from '../io.js';
import { formatSize, Held, type OpenContext, type VirtualDisk } from './types.js';

const SECTOR = 512;
const AT_END = (1n << 64n) - 1n;
const CACHE_BYTES = 256 * 1024;
const CACHE_ENTRIES = 4;
const VMDK_JOBS = new DecodeSlots(2, 8);
const CLOSED = new DiskError('disk_session_expired', 'VMDK decoder closed');
type Profile = 'footer' | 'front' | 'sparse';

function valid(condition: unknown, detail: string): asserts condition {
  if (!condition) throw new DiskError('disk_malformed', detail);
}

function supported(condition: unknown, detail: string): asserts condition {
  if (!condition) throw new DiskError('disk_feature_unsupported', detail);
}

export function vmdkSignature(head: Buffer): 'sparse' | 'cowd' | 'descriptor' | null {
  const magic = head.toString('latin1', 0, 4);
  if (magic === 'KDMV') return 'sparse';
  if (magic === 'COWD') return 'cowd';
  const text = head.toString('utf8');
  if (/^\uFEFF?[ \t]*# Disk DescriptorFile[ \t]*(?:\r?\n|$)/.test(text)) return 'descriptor';
  return null;
}

function header(bytes: Buffer) {
  valid(bytes.length >= SECTOR && vmdkSignature(bytes) === 'sparse', 'Invalid VMDK sparse header');
  return {
    version: bytes.readUInt32LE(4),
    flags: bytes.readUInt32LE(8),
    capacity: bytes.readBigUInt64LE(12),
    grain: bytes.readBigUInt64LE(20),
    desc: bytes.readBigUInt64LE(28),
    descLength: bytes.readBigUInt64LE(36),
    entries: bytes.readUInt32LE(44),
    rgd: bytes.readBigUInt64LE(48),
    gd: bytes.readBigUInt64LE(56),
    overhead: bytes.readBigUInt64LE(64),
    algorithm: bytes.readUInt16LE(77),
  };
}

type Header = ReturnType<typeof header>;

function profileOf(h: Header): Profile {
  const stream = (h.flags & 0x30000) === 0x30000;
  supported(
    (h.flags & ~0x30007) === 0 && (stream || !(h.flags & 0x30000)),
    'Unsupported VMDK flags',
  );
  supported(
    stream ? h.version === 3 : h.version === 1 || h.version === 2 || h.version === 3,
    'Unsupported VMDK sparse version',
  );
  supported(h.algorithm === (stream ? 1 : 0), 'Unsupported VMDK compression');
  supported(h.desc > 0n && h.descLength > 0n, 'External VMDK descriptor');
  supported(
    !stream || h.gd !== AT_END || (h.flags & 2) === 0,
    'Redundant footer-indexed directory',
  );
  valid(
    (h.flags & 2) !== 0 ? h.rgd !== 0n : h.rgd === 0n,
    'Inconsistent VMDK redundant directory flag',
  );
  valid(stream || h.gd !== AT_END, 'Hosted sparse VMDK has no front index');
  return !stream ? 'sparse' : h.gd === AT_END ? 'footer' : 'front';
}

/** Recognition only. Full structure and extent identity are checked when the disk is opened. */
export function probeVmdk(head: Buffer, size: number): boolean {
  const signature = vmdkSignature(head);
  if (!signature) return false;
  if (signature !== 'sparse') {
    throw new DiskError(
      'disk_format_unsupported',
      signature === 'cowd' ? 'VMDK COWD' : 'External VMDK descriptor',
    );
  }
  valid(size >= SECTOR, 'Truncated VMDK sparse header');
  if (head.length >= SECTOR) profileOf(header(head));
  return true;
}

function sectorOffset(sectors: bigint, size: number): number {
  valid(
    Number.isSafeInteger(size) &&
      size >= 0 &&
      sectors >= 0n &&
      sectors <= BigInt(Math.floor(size / SECTOR)),
    'VMDK sector address outside its source',
  );
  return Number(sectors) * SECTOR;
}

/** A C0 control other than tab, line feed and carriage return, DEL, or U+FFFD (bytes that were not UTF-8). */
function controlOrInvalid(character: string): boolean {
  const code = character.codePointAt(0)!;
  return (
    (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) ||
    code === 0x7f ||
    code === 0xfffd
  );
}

function parseDescriptor(
  bytes: Buffer,
  h: Header,
  profile: Profile,
  memberName: string | undefined,
) {
  const nul = bytes.indexOf(0);
  valid(nul < 0 || bytes.subarray(nul).every((b) => b === 0), 'Nonzero VMDK descriptor padding');
  const text = bytes.subarray(0, nul < 0 ? bytes.length : nul).toString('utf8');
  supported(![...text].some(controlOrInvalid), 'Unsupported VMDK descriptor encoding');
  const fields = new Map<string, string>();
  const lines = text.split(/\r?\n/);
  valid(lines.length <= 256, 'Too many VMDK descriptor lines');
  let extent: string[] | null = null;
  for (const raw of lines) {
    valid(raw.length <= 4096, 'VMDK descriptor line too long');
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const field = /^([a-z0-9_.]+)\s*=\s*(.+)$/i.exec(line);
    if (field) {
      const key = field[1]!.toLowerCase();
      valid(!fields.has(key), 'Duplicate VMDK descriptor field');
      supported(
        !/crypt|key[s.]|parentfilenamehint/.test(key),
        'VMDK encryption or parent reference',
      );
      supported(
        ['version', 'cid', 'parentcid', 'createtype', 'encoding'].includes(key) ||
          key.startsWith('ddb.'),
        'Unknown VMDK descriptor field',
      );
      fields.set(key, field[2]!);
    } else {
      const match = /^(RW|RDONLY)\s+([0-9]{1,16})\s+SPARSE\s+"([^"]+)"$/i.exec(line);
      supported(match && !extent, 'Expected one readable VMDK sparse extent');
      extent = match;
    }
  }
  supported(fields.get('version') === '1', 'Unsupported VMDK descriptor version');
  supported(
    !fields.has('encoding') ||
      /^(?:"(?:UTF-8|US-ASCII|ASCII)"|UTF-8)$/i.test(fields.get('encoding')!),
    'Unsupported VMDK descriptor encoding',
  );
  valid(/^[a-f0-9]{8}$/i.test(fields.get('cid') ?? ''), 'Invalid VMDK CID');
  supported(/^ffffffff$/i.test(fields.get('parentcid') ?? ''), 'VMDK is not a base disk');
  for (const [key, value] of fields) {
    if (key.startsWith('ddb.') && key.includes('parent')) {
      supported(
        /^ddb\.uuid\.parent(?:modification)?$/.test(key) &&
          /^"0{8}-0{4}-0{4}-0{4}-0{12}"$/.test(value),
        'VMDK parent metadata',
      );
    }
  }
  const variant = profile === 'sparse' ? 'monolithicSparse' : 'streamOptimized';
  supported(
    fields.get('createtype') === `"${variant}"` && extent,
    'Unsupported VMDK extent or variant',
  );
  valid(BigInt(extent[2]!) === h.capacity, 'VMDK extent capacity disagrees with header');
  const name = extent[3]!;
  supported(
    memberName !== undefined &&
      name === memberName &&
      !/[\\/:]/.test(name) &&
      name !== '.' &&
      name !== '..',
    'VMDK extent is not the authorized archive member',
  );
}

function marker(bytes: Buffer, type: number, sectors: number) {
  valid(
    bytes.readBigUInt64LE(0) === BigInt(sectors) &&
      bytes.readUInt32LE(8) === 0 &&
      bytes.readUInt32LE(12) === type,
    'Invalid VMDK metadata marker',
  );
}

/**
 * Memory held by one decoded grain: Node's buffer API writes the output into chunks of `chunkSize`. One chunk a byte
 * larger than the grain receives the whole grain, so there are neither several chunks nor a concatenated copy, and
 * the result is a view of that one chunk (an over-long stream fills it and is refused before another is allocated).
 */
const decodedBytes = (grain: number) => grain + 1;
/** zlib's native inflate state and its 32 KiB window, outside the output chunk; an upper bound for windowBits 15. */
const NATIVE_INFLATE_BYTES = 64 * 1024;

function inflateGrain(input: Buffer, grain: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const options = { info: true, maxOutputLength: grain, chunkSize: decodedBytes(grain) };
    inflate(input, options, (error, value) => {
      if (error) {
        reject(new DiskError('disk_malformed', 'Invalid or oversized VMDK zlib grain'));
        return;
      }
      // Node's info option returns the engine and buffer rather than just the buffer.
      const result = value as unknown as { buffer: Buffer; engine: { bytesWritten: number } };
      if (result.buffer.length !== grain || result.engine.bytesWritten !== input.length) {
        reject(
          new DiskError('disk_malformed', 'VMDK grain length or zlib input consumption mismatch'),
        );
      } else {
        resolve(result.buffer);
      }
    });
  });
}

interface Kept {
  data: Buffer;
  reservation: Reservation;
}

interface Job {
  controller: AbortController;
  users: number;
  settled: boolean;
  reservation?: Reservation;
  result: Promise<Buffer>;
}

export async function openVmdk(
  file: ByteSource,
  context: OpenContext,
  head: Buffer,
  memberName: string | undefined,
): Promise<VirtualDisk> {
  const h = header(head);
  const profile = profileOf(h);
  const size = file.sizeBytes;
  const cacheLimit = Math.min(CACHE_BYTES, context.policy.vmdkGrainCacheBytes);
  const capacity = sectorOffset(h.capacity, context.policy.maxCapacityBytes);
  valid(capacity > 0, 'Empty VMDK');
  valid(
    h.grain >= 8n && h.grain <= 2048n && (h.grain & (h.grain - 1n)) === 0n,
    'Invalid VMDK grain geometry',
  );
  valid(
    h.entries >= 128 && h.entries <= 1024 && (h.entries & (h.entries - 1)) === 0,
    'Invalid VMDK table geometry',
  );
  const grain = Number(h.grain) * SECTOR;
  const overhead = sectorOffset(h.overhead, size);
  const desc = sectorOffset(h.desc, size);
  valid(desc >= SECTOR && h.descLength <= 128n, 'Invalid VMDK descriptor geometry');
  const descBytes = Number(h.descLength) * SECTOR;
  checkRange(overhead, desc, descBytes, 'disk_malformed');
  const count = Math.ceil(capacity / (grain * h.entries));
  const dirBytes = Math.ceil((count * 4) / SECTOR) * SECTOR;
  if (dirBytes > 2 * 1024 * 1024 || count > context.policy.maxTableEntries) {
    throw new DiskError('disk_resource_limit', 'VMDK directory exceeds metadata limits');
  }

  const lifetime = new AbortController();
  const held = new Held();
  const tables = new Map<number, Kept>();
  const grains = new Map<number, Kept>();
  const jobs = new Map<number, Job>();
  let cachedBytes = 0;
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    lifetime.abort(CLOSED);
    for (const entry of [...tables.values(), ...grains.values()]) entry.reservation.release();
    tables.clear();
    grains.clear();
    held.release();
  };
  const read = async (at: number, n: number, ctx: ReadContext) => {
    checkRange(size, at, n, 'disk_malformed');
    ctx.signal.throwIfAborted();
    const b = await file.read(at, n, ctx);
    ctx.signal.throwIfAborted();
    valid(b.length === n, 'Short VMDK source read');
    return b;
  };

  try {
    const descriptorMemory = context.metadata.reserve(descBytes * 4);
    try {
      parseDescriptor(await read(desc, descBytes, context), h, profile, memberName);
    } finally {
      descriptorMemory.release();
    }
    let gd: number;
    let end = size;
    if (profile === 'footer') {
      valid(size >= 4 * SECTOR && size % SECTOR === 0, 'Truncated VMDK tail');
      const tailAt = size - 3 * SECTOR;
      const tail = await read(tailAt, 3 * SECTOR, context);
      marker(tail, 3, 1);
      marker(tail.subarray(2 * SECTOR), 0, 0);
      const repeated = header(tail.subarray(SECTOR, 2 * SECTOR));
      for (const key of Object.keys(h) as (keyof Header)[]) {
        valid(key === 'gd' || repeated[key] === h[key], 'VMDK footer disagrees with sparse header');
      }
      gd = sectorOffset(repeated.gd, size);
      valid(
        gd >= overhead + SECTOR && gd === tailAt - dirBytes,
        'Invalid VMDK tail directory placement',
      );
      end = gd - SECTOR;
      marker(await read(end, SECTOR, context), 2, dirBytes / SECTOR);
    } else {
      gd = sectorOffset(h.gd, size);
      valid(gd >= desc + descBytes, 'VMDK front directory overlaps descriptor');
      checkRange(overhead, gd, dirBytes, 'disk_malformed');
    }
    const rgd = h.rgd ? sectorOffset(h.rgd, size) : null;
    if (rgd !== null) {
      valid(rgd >= desc + descBytes, 'VMDK redundant directory overlaps descriptor');
      checkRange(overhead, rgd, dirBytes, 'disk_malformed');
    }
    const copies = rgd === null ? 1 : 2;
    const slots = count * copies;
    // Account for persisted arrays, both input directories and the temporary array used for overlap checks.
    held.add(context.metadata.reserve(dirBytes * copies + slots * 16));
    const primary = await read(gd, dirBytes, context);
    const redundant = rgd === null ? null : await read(rgd, dirBytes, context);
    const starts = new Float64Array(slots);
    const ordered = new Float64Array(slots);
    let used = 0;
    const markerBytes = profile === 'footer' ? SECTOR : 0;
    const tableBytes = h.entries * 4 + markerBytes;
    for (let i = 0; i < count; i++) {
      const a = primary.readUInt32LE(i * 4);
      const b = redundant?.readUInt32LE(i * 4) ?? 0;
      valid(!redundant || Boolean(a) === Boolean(b), 'VMDK parallel directory presence mismatch');
      for (let copy = 0; copy < copies; copy++) {
        const pointer = copy === 0 ? a : b;
        if (!pointer) continue;
        const at = pointer * SECTOR - markerBytes; // A uint32 sector address fits exactly in a JS number.
        checkRange(profile === 'footer' ? end : overhead, at, tableBytes, 'disk_malformed');
        const disjoint = (other: number) => at + tableBytes <= other || at >= other + dirBytes;
        valid(
          profile === 'footer'
            ? at >= overhead
            : at >= desc + descBytes && disjoint(gd) && (rgd === null || disjoint(rgd)),
          'VMDK grain table overlaps reserved metadata',
        );
        starts[i * copies + copy] = at;
        ordered[used++] = at;
      }
    }
    valid(
      rgd === null || rgd + dirBytes <= gd || gd + dirBytes <= rgd,
      'Overlapping VMDK directories',
    );
    const regions = ordered.subarray(0, used);
    regions.sort();
    for (let i = 1; i < used; i++) {
      valid(regions[i - 1]! + tableBytes <= regions[i]!, 'Overlapping VMDK grain tables');
    }

    function checkPayload(at: number, n: number) {
      checkRange(end, at, n, 'disk_malformed');
      valid(at >= overhead, 'VMDK payload overlaps metadata prefix');
      if (profile !== 'footer') return;
      let a = 0;
      let b = used;
      while (a < b) {
        const mid = Math.floor((a + b) / 2);
        if (regions[mid]! + tableBytes <= at) a = mid + 1;
        else b = mid;
      }
      valid(a === used || regions[a]! >= at + n, 'VMDK payload overlaps a grain table');
    }

    async function mapping(index: number, ctx: ReadContext): Promise<number> {
      const dir = Math.floor(index / h.entries);
      const entry = index % h.entries;
      const at = starts[dir * copies]!;
      if (!at) return 0;
      const hit = tables.get(dir);
      if (hit) return hit.data.readUInt32LE(entry * 4);
      const temporary = context.metadata.reserve(tableBytes * copies);
      try {
        const table = await read(at, tableBytes, ctx);
        if (markerBytes) marker(table, 1, (tableBytes - markerBytes) / SECTOR);
        const data = table.subarray(markerBytes);
        if (copies === 2) {
          const mirror = await read(starts[dir * copies + 1]!, tableBytes, ctx);
          valid(data.equals(mirror), 'VMDK redundant grain table disagrees with primary');
        }
        ctx.signal.throwIfAborted();
        if (!closed && !tables.has(dir)) {
          if (tables.size === 8) {
            const oldest = tables.keys().next().value!;
            tables.get(oldest)!.reservation.release();
            tables.delete(oldest);
          }
          const reservation = context.metadata.tryReserve(tableBytes);
          if (reservation) tables.set(dir, { data, reservation });
        }
        return data.readUInt32LE(entry * 4);
      } finally {
        temporary.release();
      }
    }

    function evict(): boolean {
      const oldest = grains.entries().next();
      if (oldest.done) return false;
      const [index, kept] = oldest.value;
      grains.delete(index);
      cachedBytes -= kept.data.length;
      kept.reservation.release();
      return true;
    }

    async function decode(index: number, at: number, ctx: ReadContext, job: Job): Promise<Buffer> {
      checkPayload(at, 12);
      const prefix = await read(at, 12, ctx);
      valid(prefix.readBigUInt64LE(0) === BigInt(index) * h.grain, 'VMDK marker LBA mismatch');
      const n = prefix.readUInt32LE(8);
      valid(
        n > 0 && n <= grain + Math.ceil(grain / 100) + 64,
        'Invalid compressed VMDK grain length',
      );
      checkPayload(at, Math.ceil((12 + n) / SECTOR) * SECTOR);
      ctx.budget.charge(grain);
      // Reserve input before outer archive reads. Never hold a native slot waiting on outer Deflate or SFTP.
      const inputMemory = context.metadata.reserve(n);
      try {
        const input = await read(at + 12, n, ctx);
        const release = await VMDK_JOBS.acquire(ctx.signal);
        try {
          ctx.signal.throwIfAborted();
          // The output chunk stays charged to the job until its last consumer is done with it.
          job.reservation = context.metadata.reserve(decodedBytes(grain));
          const scratch = context.metadata.reserve(NATIVE_INFLATE_BYTES);
          try {
            return await inflateGrain(input, grain);
          } finally {
            scratch.release();
          }
        } finally {
          release();
        }
      } finally {
        inputMemory.release();
      }
    }

    function settle(index: number, job: Job) {
      if (job.users !== 0) return;
      if (!job.settled) job.controller.abort();
      else job.reservation?.release();
      if (jobs.get(index) === job) jobs.delete(index);
    }

    async function copyGrain(
      index: number,
      at: number,
      within: number,
      take: number,
      output: Buffer,
      offset: number,
      ctx: ReadContext,
    ) {
      const kept = grains.get(index);
      if (kept) {
        grains.delete(index);
        grains.set(index, kept);
        kept.data.copy(output, offset, within, within + take);
        return;
      }
      // A consumer given up on (for example while its grain table was read) neither starts a decode nor joins one:
      // it would be the decode's only user and leave at once (M5.1, M5-02).
      ctx.signal.throwIfAborted();
      let job = jobs.get(index);
      if (!job) {
        const controller = new AbortController();
        const signal = AbortSignal.any([controller.signal, lifetime.signal]);
        const pending: Job = {
          controller,
          users: 0,
          settled: false,
          result: Promise.resolve()
            .then(() => decode(index, at, { signal, budget: ctx.budget }, pending))
            .finally(() => {
              pending.settled = true;
              settle(index, pending);
            }),
        };
        // The decode's own observer, independent of its consumers: each consumer only races it against its own signal,
        // so a decode whose consumers have all gone (or never attached) still fails to someone, and its reservations
        // follow it until it really settles. Live consumers still receive its result or error through their race.
        pending.result.catch(() => undefined);
        jobs.set(index, pending);
        job = pending;
      }
      job.users++;
      try {
        const data = await raceAbort(job.result, ctx.signal);
        ctx.signal.throwIfAborted();
        data.copy(output, offset, within, within + take);
        // The cache limit counts decoded grain bytes (the policy's unit); memory is charged for the whole chunk.
        if (data.length <= cacheLimit && !grains.has(index)) {
          while (grains.size >= CACHE_ENTRIES || cachedBytes + data.length > cacheLimit) evict();
          const retained = decodedBytes(grain);
          let reservation = context.metadata.tryReserve(retained);
          while (!reservation && evict()) reservation = context.metadata.tryReserve(retained);
          if (reservation) {
            grains.set(index, { data, reservation });
            cachedBytes += data.length;
          }
        }
      } finally {
        job.users--;
        settle(index, job);
      }
    }

    return {
      format: 'vmdk',
      label: 'VMDK',
      sizeBytes: capacity,
      facts: [
        {
          label: 'Variant',
          value: profile === 'sparse' ? 'Monolithic Sparse' : 'Stream Optimized',
        },
        { label: 'Index layout', value: profile === 'footer' ? 'Footer' : 'Front' },
        { label: 'Virtual capacity', value: formatSize(capacity) },
        { label: 'Grain size', value: formatSize(grain) },
        { label: 'Internal compression', value: profile === 'sparse' ? 'None' : 'zlib' },
        { label: 'Extents', value: 'One embedded base extent' },
      ],
      warnings: [
        'Only visited VMDK structures and grains were checked; this is not whole-image verification.',
      ],
      close,
      async read(at, length, ctx) {
        checkRange(capacity, at, length, 'disk_malformed');
        if (length > context.policy.maxReadBytes) {
          throw new DiskError('disk_resource_limit', 'VMDK guest read exceeds its operation limit');
        }
        const signal = AbortSignal.any([ctx.signal, lifetime.signal]);
        signal.throwIfAborted();
        const readContext = { signal, budget: ctx.budget };
        const output = Buffer.alloc(length);
        for (let offset = 0; offset < length;) {
          const pos = at + offset;
          const index = Math.floor(pos / grain);
          const within = pos % grain;
          const take = Math.min(grain - within, length - offset);
          signal.throwIfAborted();
          ctx.budget.charge(take); // Includes cache hits and holes, independently of physical I/O.
          const physical = await mapping(index, readContext);
          if (physical === 1) valid((h.flags & 4) !== 0, 'Unadvertised VMDK zero grain');
          if (physical > 1) {
            const address = physical * SECTOR;
            if (profile === 'sparse') {
              checkPayload(address, grain);
              (await read(address + within, take, readContext)).copy(output, offset);
            } else {
              await copyGrain(index, address, within, take, output, offset, readContext);
            }
          }
          offset += take;
        }
        signal.throwIfAborted();
        return output;
      },
    };
  } catch (error) {
    close();
    throw error;
  }
}
