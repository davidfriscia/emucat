import {
  guestSegmentProblem,
  isWellFormedText,
  type DiskFact,
  type GuestEntry,
} from '@emucat/contracts';
import { DiskError } from '../errors.js';
import type { ByteSource, ReadContext } from '../io.js';
import type { DiskPolicy } from '../policy.js';
import { entry, localTime, type GuestFilesystem, type GuestNode } from './types.js';

/**
 * ISO 9660 (ECMA-119) and its predecessor High Sierra, with Joliet names and the Rock Ridge (SUSP/RRIP) name, type and
 * relocation entries. Rock Ridge is preferred when the primary volume has it, then Joliet, then plain ISO 9660 names
 * (without their `;1` version). A directory is read whole, within `isoDirectoryBytes`; a Rock Ridge continuation area
 * is followed a bounded number of times. Symbolic links are listed as links and never followed; interleaved files
 * are listed and not read.
 */

export interface IsoHandle {
  extents: Array<[lba: number, length: number]>;
  sizeBytes: number;
  directory: boolean;
  /** A relocated directory (Rock Ridge CL) whose length is read from its own `.` record. */
  lengthUnknown?: boolean;
}

type Names = 'rock-ridge' | 'joliet' | 'iso9660';

const MAX_DESCRIPTORS = 64;
const MAX_CONTINUATIONS = 16;
const SYSTEM_SECTOR = 2048;

interface Volume {
  highSierra: boolean;
  blockBytes: number;
  root: Buffer;
  volumeId: string;
  joliet: Buffer | null;
  jolietVolumeId: string | null;
  blocks: number;
}

function isoTime(bytes: Buffer, highSierra: boolean): string | null {
  const [year, month, day, hour, minute, second] = [...bytes.subarray(0, 6)];
  if (!year && !month && !day) return null;
  const local = localTime(1900 + year!, month!, day!, hour, minute, second);
  if (!local || highSierra) return local;
  const offset = bytes.readInt8(6) * 15;
  if (offset < -720 || offset > 780) return local;
  const sign = offset < 0 ? '-' : '+';
  const abs = Math.abs(offset);
  return `${local}${sign}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}`;
}

const text = (bytes: Buffer) =>
  bytes
    .toString('latin1')
    .replace(/[^\x20-\x7e]/gu, '')
    .trim();

export class IsoFilesystem implements GuestFilesystem<IsoHandle> {
  readonly type: 'iso9660' | 'high-sierra';
  readonly label: string | null;
  readonly facts: DiskFact[];
  readonly weightBytes = 4096;
  private readonly rootHandle: IsoHandle;
  private readonly joliet: boolean;
  private readonly susp: { skip: number } | null;

  private constructor(
    private readonly volume: ByteSource,
    private readonly info: Volume,
    names: Names,
    suspSkip: number | null,
    private readonly policy: DiskPolicy,
  ) {
    this.type = info.highSierra ? 'high-sierra' : 'iso9660';
    this.joliet = names === 'joliet';
    this.susp = names === 'rock-ridge' && suspSkip !== null ? { skip: suspSkip } : null;
    const root = names === 'joliet' ? info.joliet! : info.root;
    this.rootHandle = {
      extents: [[root.readUInt32LE(2), root.readUInt32LE(10)]],
      sizeBytes: 0,
      directory: true,
    };
    this.label = (names === 'joliet' ? info.jolietVolumeId : info.volumeId) || null;
    this.facts = [
      { label: 'Filesystem', value: info.highSierra ? 'High Sierra' : 'ISO 9660' },
      {
        label: 'Names',
        value: names === 'rock-ridge' ? 'Rock Ridge' : names === 'joliet' ? 'Joliet' : 'ISO 9660',
      },
      { label: 'Block size', value: `${info.blockBytes} bytes` },
      { label: 'Volume size', value: `${info.blocks} blocks` },
      ...(this.label ? [{ label: 'Volume identifier', value: this.label }] : []),
    ];
  }

  static async open(
    volume: ByteSource,
    context: ReadContext,
    policy: DiskPolicy,
  ): Promise<IsoFilesystem> {
    let primary: Volume | null = null;
    let joliet: Buffer | null = null;
    let jolietId: string | null = null;
    for (let index = 0; index < MAX_DESCRIPTORS; index += 1) {
      const at = (16 + index) * SYSTEM_SECTOR;
      if (at + SYSTEM_SECTOR > volume.sizeBytes) break;
      const descriptor = await volume.read(at, SYSTEM_SECTOR, context);
      const highSierra = descriptor.toString('latin1', 9, 14) === 'CDROM';
      if (!highSierra && descriptor.toString('latin1', 1, 6) !== 'CD001') break;
      const type = descriptor[highSierra ? 8 : 0]!;
      if (type === 255) break;
      if (type === 1 && !primary) {
        const blockBytes = descriptor.readUInt16LE(highSierra ? 136 : 128);
        if (![512, 1024, 2048].includes(blockBytes)) {
          throw new DiskError('filesystem_malformed', 'An invalid logical block size');
        }
        primary = {
          highSierra,
          blockBytes,
          root: Buffer.from(
            descriptor.subarray(highSierra ? 180 : 156, (highSierra ? 180 : 156) + 34),
          ),
          volumeId: text(descriptor.subarray(highSierra ? 48 : 40, (highSierra ? 48 : 40) + 32)),
          joliet: null,
          jolietVolumeId: null,
          blocks: descriptor.readUInt32LE(highSierra ? 88 : 80),
        };
      } else if (type === 2 && !highSierra && !joliet) {
        const escape = descriptor.subarray(88, 91);
        if (escape[0] === 0x25 && escape[1] === 0x2f && [0x40, 0x43, 0x45].includes(escape[2]!)) {
          joliet = Buffer.from(descriptor.subarray(156, 190));
          jolietId = Buffer.from(descriptor.subarray(40, 72))
            .swap16()
            .toString('utf16le')
            .replace(/\0/gu, '')
            .trim();
        }
      }
    }
    if (!primary) throw new DiskError('filesystem_malformed', 'No primary volume descriptor');
    primary.joliet = joliet;
    primary.jolietVolumeId = jolietId;
    const probe = new IsoFilesystem(volume, primary, 'iso9660', null, policy);
    const suspSkip = primary.highSierra ? null : await probe.rockRidgeSkip(context);
    const names: Names = suspSkip !== null ? 'rock-ridge' : joliet ? 'joliet' : 'iso9660';
    return names === 'iso9660'
      ? probe
      : new IsoFilesystem(volume, primary, names, suspSkip, policy);
  }

  /** The SUSP `SP` entry of the root's `.` record says Rock Ridge is there, and how many bytes to skip. */
  private async rockRidgeSkip(context: ReadContext): Promise<number | null> {
    const [lba] = this.rootHandle.extents[0]!;
    const at = lba * this.info.blockBytes;
    if (at + 256 > this.volume.sizeBytes) return null;
    const head = await this.volume.read(at, 256, context);
    const length = head[0]!;
    const nameLength = head[32]!;
    if (length < 34 || nameLength !== 1) return null;
    const su = 33 + nameLength + (nameLength % 2 === 0 ? 1 : 0);
    if (su + 7 > length) return null;
    if (
      head.toString('latin1', su, su + 2) === 'SP' &&
      head[su + 4] === 0xbe &&
      head[su + 5] === 0xef
    ) {
      return head[su + 6]!;
    }
    return null;
  }

  root(): IsoHandle {
    return this.rootHandle;
  }

  key(handle: IsoHandle): string {
    return `e${handle.extents[0]![0]}`;
  }

  private async extentBytes(lba: number, length: number, context: ReadContext): Promise<Buffer> {
    const at = lba * this.info.blockBytes;
    if (at + length > this.volume.sizeBytes) {
      throw new DiskError('filesystem_malformed', 'An extent outside the volume');
    }
    return this.volume.read(at, length, context);
  }

  async list(directory: IsoHandle, context: ReadContext): Promise<GuestNode<IsoHandle>[]> {
    const lba = directory.extents[0]![0];
    let length = directory.extents[0]![1];
    if (directory.lengthUnknown) {
      const head = await this.extentBytes(lba, 34, context);
      length = head.readUInt32LE(10);
    }
    if (length > this.policy.isoDirectoryBytes) {
      throw new DiskError('guest_directory_too_large', 'A directory larger than the limit');
    }
    const bytes = await this.extentBytes(lba, length, context);
    const records: Array<{
      name: string;
      flags: number;
      lba: number;
      length: number;
      raw: Buffer;
      rr: RockRidge | null;
    }> = [];
    const block = this.info.blockBytes;
    let position = 0;
    let index = 0;
    while (position < bytes.length) {
      const recordLength = bytes[position]!;
      if (recordLength === 0) {
        position = (Math.floor(position / block) + 1) * block;
        continue;
      }
      if (recordLength < 33 || position + recordLength > bytes.length) {
        throw new DiskError('filesystem_malformed', 'A directory record outside its directory');
      }
      if (Math.floor(position / block) !== Math.floor((position + recordLength - 1) / block)) {
        throw new DiskError('filesystem_malformed', 'A directory record across a block');
      }
      const raw = bytes.subarray(position, position + recordLength);
      position += recordLength;
      const nameLength = raw[32]!;
      if (33 + nameLength > recordLength)
        throw new DiskError('filesystem_malformed', 'A name outside its record');
      index += 1;
      if (index <= 2) continue; // `.` and `..`
      const flags = raw[this.info.highSierra ? 24 : 25]!;
      const nameBytes = raw.subarray(33, 33 + nameLength);
      let name: string;
      if (this.joliet) {
        name = Buffer.from(nameBytes.subarray(0, nameBytes.length & ~1))
          .swap16()
          .toString('utf16le');
      } else {
        name = nameBytes.toString('latin1');
      }
      if ((flags & 0x02) === 0) name = name.replace(/;\d+$/u, '');
      if (!this.joliet) name = name.replace(/\.$/u, '');
      let rr: RockRidge | null = null;
      if (this.susp) {
        const su = 33 + nameLength + (nameLength % 2 === 0 ? 1 : 0) + this.susp.skip;
        rr = await this.rockRidge(raw.subarray(Math.min(su, raw.length)), context);
        if (rr.relocated) continue;
        if (rr.name !== null) name = rr.name;
      }
      records.push({
        name,
        flags,
        lba: raw.readUInt32LE(2),
        length: raw.readUInt32LE(10),
        raw,
        rr,
      });
      if (records.length > this.policy.maxDirectoryEntries) {
        throw new DiskError('guest_directory_too_large', 'More entries than the limit');
      }
    }

    const nodes: GuestNode<IsoHandle>[] = [];
    let pending: GuestNode<IsoHandle> | null = null;
    let pendingMore = false;
    for (const record of records) {
      if ((record.flags & 0x04) !== 0) continue; // associated files
      if (pending && pendingMore && pending.entry.name === record.name) {
        pending.handle.extents.push([record.lba, record.length]);
        pending.handle.sizeBytes += record.length;
        pending.entry.sizeBytes = pending.handle.sizeBytes;
        pendingMore = (record.flags & 0x80) !== 0;
        continue;
      }
      const directory = (record.flags & 0x02) !== 0 || record.rr?.childLink !== undefined;
      const link = record.rr?.symlink === true;
      const interleaved = record.raw[26] !== 0 || record.raw[27] !== 0;
      const usable = isWellFormedText(record.name) && guestSegmentProblem(record.name) === null;
      const handle: IsoHandle = {
        extents: [[record.rr?.childLink ?? record.lba, record.length]],
        sizeBytes: directory ? 0 : record.length,
        directory,
        ...(record.rr?.childLink !== undefined ? { lengthUnknown: true } : {}),
      };
      const attributes: string[] = [];
      if (record.flags & 0x01) attributes.push('hidden');
      const unsupported = !usable
        ? 'guest_name_unusable'
        : link
          ? 'guest_entry_unsupported'
          : interleaved && !directory
            ? 'guest_entry_unsupported'
            : null;
      pending = {
        entry: entry({
          name: record.name,
          type: link ? 'link' : directory ? 'directory' : 'file',
          sizeBytes: directory || link ? null : record.length,
          modifiedAt: isoTime(record.raw.subarray(18, 25), this.info.highSierra),
          attributes,
          readable: unsupported === null,
          unsupported,
        }),
        handle,
      };
      pendingMore = (record.flags & 0x80) !== 0 && !directory;
      nodes.push(pending);
    }
    return nodes;
  }

  private async rockRidge(area: Buffer, context: ReadContext): Promise<RockRidge> {
    const result: RockRidge = { name: null, relocated: false, symlink: false };
    const nameParts: string[] = [];
    let nameDone = false;
    let current = area;
    for (let continuation = 0; ; continuation += 1) {
      let next: { lba: number; offset: number; length: number } | null = null;
      let at = 0;
      while (at + 4 <= current.length) {
        const signature = current.toString('latin1', at, at + 2);
        const length = current[at + 2]!;
        if (length < 4 || at + length > current.length) break;
        const data = current.subarray(at, at + length);
        switch (signature) {
          case 'NM': {
            const flags = data[4] ?? 0;
            if (!nameDone && (flags & 0x06) === 0) {
              nameParts.push(data.subarray(5).toString('utf8'));
              if ((flags & 0x01) === 0) nameDone = true;
            }
            break;
          }
          case 'SL':
            result.symlink = true;
            break;
          case 'PX':
            if (length >= 12 && (data.readUInt32LE(4) & 0xf000) === 0xa000) result.symlink = true;
            break;
          case 'RE':
            result.relocated = true;
            break;
          case 'CL':
            if (length >= 12) result.childLink = data.readUInt32LE(4);
            break;
          case 'CE':
            if (length >= 28) {
              next = {
                lba: data.readUInt32LE(4),
                offset: data.readUInt32LE(12),
                length: data.readUInt32LE(20),
              };
            }
            break;
          case 'ST':
            at = current.length;
            continue;
        }
        at += length;
      }
      if (!next || continuation >= MAX_CONTINUATIONS) break;
      if (next.length > this.info.blockBytes || next.offset + next.length > this.info.blockBytes) {
        throw new DiskError('filesystem_malformed', 'A Rock Ridge continuation outside its block');
      }
      current = await this.extentBytes(next.lba, this.info.blockBytes, context);
      current = current.subarray(next.offset, next.offset + next.length);
    }
    if (nameParts.length > 0) result.name = nameParts.join('');
    return result;
  }

  async read(
    file: GuestNode<IsoHandle>,
    offset: number,
    length: number,
    context: ReadContext,
  ): Promise<Buffer> {
    const out: Buffer[] = [];
    let skip = offset;
    let left = length;
    for (const [lba, extentLength] of file.handle.extents) {
      if (left === 0) break;
      if (skip >= extentLength) {
        skip -= extentLength;
        continue;
      }
      const take = Math.min(left, extentLength - skip);
      const at = lba * this.info.blockBytes + skip;
      if (at + take > this.volume.sizeBytes) {
        throw new DiskError('filesystem_malformed', 'An extent outside the volume');
      }
      out.push(await this.volume.read(at, take, context));
      left -= take;
      skip = 0;
    }
    if (left !== 0) throw new DiskError('filesystem_malformed', 'A file shorter than its extents');
    return out.length === 1 ? out[0]! : Buffer.concat(out, length);
  }

  async details(node: GuestNode<IsoHandle>): Promise<{ entry: GuestEntry; facts: DiskFact[] }> {
    const facts: DiskFact[] = [{ label: 'First block', value: String(node.handle.extents[0]![0]) }];
    if (node.handle.extents.length > 1)
      facts.push({ label: 'Extents', value: String(node.handle.extents.length) });
    return { entry: node.entry, facts };
  }

  close(): void {}
}

interface RockRidge {
  name: string | null;
  relocated: boolean;
  symlink: boolean;
  childLink?: number;
}
