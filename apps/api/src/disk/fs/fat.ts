import {
  guestSegmentProblem,
  isWellFormedText,
  type DiskFact,
  type GuestEntry,
} from '@emucat/contracts';
import { DiskError } from '../errors.js';
import type { ByteSource, ReadContext } from '../io.js';
import type { DiskPolicy } from '../policy.js';
import { fatGeometry, type FatGeometry } from './probe.js';
import { entry, localTime, type GuestFilesystem, type GuestNode } from './types.js';

/**
 * FAT12, FAT16 and FAT32 (Microsoft's FAT specification), with VFAT long names. Read-only: the FAT is read in chunks
 * of 64 KiB, of which a few are kept; a chain is followed only as far as the file's size needs (a directory's, as far
 * as the directory limit allows), so a loop in the FAT ends it rather than the server. Short names are code page
 * 437; long names are kept only when their checksum matches the short entry that follows them.
 */

export interface FatHandle {
  /** 0 for the FAT12/16 root directory, which is not a chain. */
  cluster: number;
  sizeBytes: number;
  directory: boolean;
}

const CP437_HIGH =
  'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■ ';

function cp437(bytes: Buffer): string {
  let text = '';
  for (const byte of bytes)
    text += byte < 0x80 ? String.fromCharCode(byte) : CP437_HIGH[byte - 0x80]!;
  return text;
}

const CHUNK = 64 * 1024;
const KEPT_CHUNKS = 16;
const KEPT_CHAINS = 32;
const ATTR_READ_ONLY = 0x01;
const ATTR_HIDDEN = 0x02;
const ATTR_SYSTEM = 0x04;
const ATTR_VOLUME = 0x08;
const ATTR_DIRECTORY = 0x10;
const ATTR_ARCHIVE = 0x20;
const ATTR_LFN = 0x0f;

function fatDate(date: number, time: number, tenths = 0): string | null {
  if (date === 0) return null;
  const extra = Math.floor(tenths / 100);
  return localTime(
    1980 + (date >> 9),
    (date >> 5) & 0x0f,
    date & 0x1f,
    time >> 11,
    (time >> 5) & 0x3f,
    Math.min(59, (time & 0x1f) * 2 + extra),
  );
}

function shortNameChecksum(raw: Buffer): number {
  let sum = 0;
  for (let index = 0; index < 11; index += 1)
    sum = (((sum & 1) << 7) + (sum >> 1) + raw[index]!) & 0xff;
  return sum;
}

type Run = [start: number, count: number];

export class FatFilesystem implements GuestFilesystem<FatHandle> {
  readonly type: GuestFilesystem['type'];
  readonly label: string | null;
  readonly facts: DiskFact[];
  readonly weightBytes = KEPT_CHUNKS * CHUNK;
  private readonly clusterBytes: number;
  private readonly fatStart: number;
  private readonly fatBytes: number;
  private readonly chunks = new Map<number, Buffer>();
  private readonly chains = new Map<number, Run[]>();
  private readonly eoc: number;

  private constructor(
    private readonly volume: ByteSource,
    private readonly geometry: FatGeometry,
    boot: Buffer,
    private readonly policy: DiskPolicy,
  ) {
    const { bytesPerSector, sectorsPerCluster, reservedSectors, sectorsPerFat, type } = geometry;
    this.type = type;
    this.clusterBytes = bytesPerSector * sectorsPerCluster;
    this.fatBytes = sectorsPerFat * bytesPerSector;
    this.fatStart = (reservedSectors + geometry.activeFat * sectorsPerFat) * bytesPerSector;
    this.eoc = type === 'fat12' ? 0xff8 : type === 'fat16' ? 0xfff8 : 0x0ffffff8;
    const signatureAt = type === 'fat32' ? 66 : 38;
    let label: string | null = null;
    let serial: string | null = null;
    if (boot[signatureAt] === 0x29) {
      serial = boot
        .readUInt32LE(signatureAt + 1)
        .toString(16)
        .padStart(8, '0')
        .toUpperCase();
      label = cp437(boot.subarray(signatureAt + 5, signatureAt + 16)).trimEnd();
      if (!label || label === 'NO NAME') label = null;
    }
    this.label = label;
    const oem = cp437(boot.subarray(3, 11))
      .replace(/[^\x20-\x7e]/gu, '')
      .trim();
    this.facts = [
      { label: 'Filesystem', value: type.toUpperCase() },
      { label: 'Cluster size', value: `${this.clusterBytes} bytes` },
      { label: 'Clusters', value: String(geometry.clusters) },
      { label: 'Copies of the FAT', value: String(geometry.fats) },
      ...(label ? [{ label: 'Volume label', value: label }] : []),
      ...(serial
        ? [{ label: 'Serial number', value: `${serial.slice(0, 4)}-${serial.slice(4)}` }]
        : []),
      ...(oem ? [{ label: 'OEM name', value: oem }] : []),
    ];
  }

  static async open(
    volume: ByteSource,
    context: ReadContext,
    policy: DiskPolicy,
  ): Promise<FatFilesystem> {
    const boot = await volume.read(0, Math.min(volume.sizeBytes, 512), context);
    const geometry = fatGeometry(boot);
    if (!geometry) throw new DiskError('filesystem_malformed', 'No FAT boot sector');
    const end = geometry.totalSectors * geometry.bytesPerSector;
    const fatEnd =
      (geometry.reservedSectors + geometry.fats * geometry.sectorsPerFat) * geometry.bytesPerSector;
    if (fatEnd > volume.sizeBytes)
      throw new DiskError('filesystem_malformed', 'The FAT is outside the volume');
    if (geometry.activeFat >= geometry.fats)
      throw new DiskError('filesystem_malformed', 'No such FAT');
    const entryBits = geometry.type === 'fat12' ? 12 : geometry.type === 'fat16' ? 16 : 32;
    if (
      Math.ceil(((geometry.clusters + 2) * entryBits) / 8) >
      geometry.sectorsPerFat * geometry.bytesPerSector
    ) {
      throw new DiskError('filesystem_malformed', 'A FAT too small for its clusters');
    }
    if (
      geometry.type === 'fat32' &&
      (geometry.rootCluster < 2 || geometry.rootCluster > geometry.clusters + 1)
    ) {
      throw new DiskError('filesystem_malformed', 'An invalid root cluster');
    }
    const fs = new FatFilesystem(volume, geometry, boot, policy);
    if (end > volume.sizeBytes) {
      fs.facts.push({
        label: 'Note',
        value: 'The filesystem is larger than its partition; what lies outside is not read.',
      });
    }
    return fs;
  }

  root(): FatHandle {
    return {
      cluster: this.geometry.type === 'fat32' ? this.geometry.rootCluster : 0,
      sizeBytes: 0,
      directory: true,
    };
  }

  key(handle: FatHandle): string {
    return `c${handle.cluster}`;
  }

  private async fatBytesAt(offset: number, length: number, context: ReadContext): Promise<Buffer> {
    const out = Buffer.alloc(length);
    for (let done = 0; done < length;) {
      const at = offset + done;
      const index = Math.floor(at / CHUNK);
      let chunk = this.chunks.get(index);
      if (chunk) {
        this.chunks.delete(index);
        this.chunks.set(index, chunk);
      } else {
        const start = index * CHUNK;
        chunk = await this.volume.read(
          this.fatStart + start,
          Math.min(CHUNK, this.fatBytes - start),
          context,
        );
        this.chunks.set(index, chunk);
        if (this.chunks.size > KEPT_CHUNKS) this.chunks.delete(this.chunks.keys().next().value!);
      }
      const within = at - index * CHUNK;
      const take = Math.min(length - done, chunk.length - within);
      if (take <= 0) throw new DiskError('filesystem_malformed', 'A FAT entry outside the FAT');
      chunk.copy(out, done, within, within + take);
      done += take;
    }
    return out;
  }

  private async next(cluster: number, context: ReadContext): Promise<number> {
    switch (this.geometry.type) {
      case 'fat12': {
        const pair = await this.fatBytesAt(cluster + (cluster >> 1), 2, context);
        const value = pair.readUInt16LE(0);
        return cluster & 1 ? value >> 4 : value & 0x0fff;
      }
      case 'fat16':
        return (await this.fatBytesAt(cluster * 2, 2, context)).readUInt16LE(0);
      default:
        return (await this.fatBytesAt(cluster * 4, 4, context)).readUInt32LE(0) & 0x0fffffff;
    }
  }

  private valid(cluster: number): boolean {
    return cluster >= 2 && cluster <= this.geometry.clusters + 1;
  }

  /**
   * The runs of a chain: exactly `needed` clusters, or, with `needed` null, up to its end within `max`. A chain that
   * ends early, points outside the volume or at a free or bad cluster is malformed; one longer than `max` is too large.
   */
  private async runs(
    first: number,
    needed: number | null,
    max: number,
    context: ReadContext,
  ): Promise<Run[]> {
    const cached = this.chains.get(first);
    const wanted = needed ?? max;
    if (cached) {
      const have = cached.reduce((sum, [, count]) => sum + count, 0);
      if (needed === null ? true : have >= needed) {
        this.chains.delete(first);
        this.chains.set(first, cached);
        return cached;
      }
    }
    const runs: Run[] = [];
    let cluster = first;
    let count = 0;
    while (true) {
      if (!this.valid(cluster))
        throw new DiskError('filesystem_malformed', 'A chain points outside the volume');
      const last = runs[runs.length - 1];
      if (last && last[0] + last[1] === cluster) last[1] += 1;
      else runs.push([cluster, 1]);
      count += 1;
      if (needed !== null && count === needed) break;
      const next = await this.next(cluster, context);
      if (next >= this.eoc) {
        if (needed !== null)
          throw new DiskError('filesystem_malformed', 'A chain shorter than its file');
        break;
      }
      if (count >= wanted) {
        throw new DiskError('guest_directory_too_large', 'A directory chain beyond the limit');
      }
      cluster = next;
    }
    this.chains.set(first, runs);
    if (this.chains.size > KEPT_CHAINS) this.chains.delete(this.chains.keys().next().value!);
    return runs;
  }

  private clusterOffset(cluster: number): number {
    const { firstDataSector, sectorsPerCluster, bytesPerSector } = this.geometry;
    return (firstDataSector + (cluster - 2) * sectorsPerCluster) * bytesPerSector;
  }

  private async readRuns(
    runs: Run[],
    offset: number,
    length: number,
    context: ReadContext,
  ): Promise<Buffer> {
    const out: Buffer[] = [];
    let skip = offset;
    let left = length;
    for (const [start, count] of runs) {
      if (left === 0) break;
      const runBytes = count * this.clusterBytes;
      if (skip >= runBytes) {
        skip -= runBytes;
        continue;
      }
      const take = Math.min(left, runBytes - skip);
      const at = this.clusterOffset(start) + skip;
      if (at + take > this.volume.sizeBytes) {
        throw new DiskError('filesystem_malformed', 'A cluster outside the volume');
      }
      out.push(await this.volume.read(at, take, context));
      left -= take;
      skip = 0;
    }
    if (left !== 0) throw new DiskError('filesystem_malformed', 'A chain shorter than its file');
    return out.length === 1 ? out[0]! : Buffer.concat(out, length);
  }

  async list(directory: FatHandle, context: ReadContext): Promise<GuestNode<FatHandle>[]> {
    let bytes: Buffer;
    if (directory.cluster === 0) {
      const { reservedSectors, fats, sectorsPerFat, bytesPerSector, rootEntries } = this.geometry;
      const start = (reservedSectors + fats * sectorsPerFat) * bytesPerSector;
      const length = rootEntries * 32;
      if (start + length > this.volume.sizeBytes) {
        throw new DiskError('filesystem_malformed', 'The root directory is outside the volume');
      }
      bytes = await this.volume.read(start, length, context);
    } else {
      const max = Math.max(1, Math.floor(this.policy.fatDirectoryBytes / this.clusterBytes));
      const runs = await this.runs(directory.cluster, null, max, context);
      const total = runs.reduce((sum, [, count]) => sum + count, 0) * this.clusterBytes;
      bytes = await this.readRuns(runs, 0, total, context);
    }
    return this.parseDirectory(bytes);
  }

  private parseDirectory(bytes: Buffer): GuestNode<FatHandle>[] {
    const nodes: GuestNode<FatHandle>[] = [];
    let lfn: { checksum: number; parts: string[]; expect: number } | null = null;
    for (let at = 0; at + 32 <= bytes.length; at += 32) {
      const first = bytes[at]!;
      if (first === 0x00) break;
      if (first === 0xe5) {
        lfn = null;
        continue;
      }
      const attr = bytes[at + 11]!;
      if ((attr & 0x3f) === ATTR_LFN) {
        const order = first & 0x3f;
        const chars = Buffer.concat([
          bytes.subarray(at + 1, at + 11),
          bytes.subarray(at + 14, at + 26),
          bytes.subarray(at + 28, at + 32),
        ]);
        let text = '';
        for (let index = 0; index < 26; index += 2) {
          const unit = chars.readUInt16LE(index);
          if (unit === 0x0000 || unit === 0xffff) break;
          text += String.fromCharCode(unit);
        }
        if (first & 0x40) {
          lfn =
            order >= 1 && order <= 20
              ? { checksum: bytes[at + 13]!, parts: [], expect: order }
              : null;
        } else if (!lfn || lfn.expect !== order + 1 || lfn.checksum !== bytes[at + 13]) {
          lfn = null;
          continue;
        }
        if (lfn) {
          lfn.parts[order - 1] = text;
          lfn.expect = order;
        }
        continue;
      }
      const raw = bytes.subarray(at, at + 11);
      const long =
        lfn && lfn.expect === 1 && lfn.checksum === shortNameChecksum(raw)
          ? lfn.parts.join('')
          : null;
      lfn = null;
      if (attr & ATTR_VOLUME) continue;
      const nameBytes = Buffer.from(raw);
      if (nameBytes[0] === 0x05) nameBytes[0] = 0xe5;
      const caseFlags = bytes[at + 12]!;
      let base = cp437(nameBytes.subarray(0, 8)).trimEnd();
      let ext = cp437(nameBytes.subarray(8, 11)).trimEnd();
      if (caseFlags & 0x08) base = base.toLowerCase();
      if (caseFlags & 0x10) ext = ext.toLowerCase();
      const short = ext ? `${base}.${ext}` : base;
      if (short === '.' || short === '..') continue;
      const name = long ?? short;
      const directory = (attr & ATTR_DIRECTORY) !== 0;
      const cluster =
        (this.geometry.type === 'fat32' ? bytes.readUInt16LE(at + 20) << 16 : 0) |
        bytes.readUInt16LE(at + 26);
      const size = bytes.readUInt32LE(at + 28);
      const attributes: string[] = [];
      if (attr & ATTR_READ_ONLY) attributes.push('read-only');
      if (attr & ATTR_HIDDEN) attributes.push('hidden');
      if (attr & ATTR_SYSTEM) attributes.push('system');
      if (attr & ATTR_ARCHIVE) attributes.push('archive');
      const usable = isWellFormedText(name) && guestSegmentProblem(name) === null;
      const empty = directory ? cluster === 0 : size === 0;
      const pointsInside = empty || this.valid(cluster);
      nodes.push({
        entry: entry({
          name,
          type: directory ? 'directory' : 'file',
          sizeBytes: directory ? null : size,
          modifiedAt: fatDate(bytes.readUInt16LE(at + 24), bytes.readUInt16LE(at + 22)),
          createdAt: fatDate(
            bytes.readUInt16LE(at + 16),
            bytes.readUInt16LE(at + 14),
            bytes[at + 13],
          ),
          accessedAt: fatDate(bytes.readUInt16LE(at + 18), 0),
          attributes,
          shortName: long !== null && long !== short ? short : null,
          readable: usable && pointsInside,
          unsupported: !usable
            ? 'guest_name_unusable'
            : !pointsInside
              ? 'filesystem_malformed'
              : null,
        }),
        handle: { cluster, sizeBytes: directory ? 0 : size, directory },
      });
      if (nodes.length > this.policy.maxDirectoryEntries) {
        throw new DiskError('guest_directory_too_large', 'More entries than the limit');
      }
    }
    return nodes;
  }

  async read(
    file: GuestNode<FatHandle>,
    offset: number,
    length: number,
    context: ReadContext,
  ): Promise<Buffer> {
    if (length === 0) return Buffer.alloc(0);
    const needed = Math.ceil(file.handle.sizeBytes / this.clusterBytes);
    const runs = await this.runs(file.handle.cluster, needed, needed, context);
    return this.readRuns(runs, offset, length, context);
  }

  async details(node: GuestNode<FatHandle>): Promise<{ entry: GuestEntry; facts: DiskFact[] }> {
    const facts: DiskFact[] = [];
    if (node.entry.shortName)
      facts.push({ label: 'Short name (8.3)', value: node.entry.shortName });
    facts.push({ label: 'First cluster', value: String(node.handle.cluster) });
    return { entry: node.entry, facts };
  }

  close(): void {
    this.chunks.clear();
    this.chains.clear();
  }
}
