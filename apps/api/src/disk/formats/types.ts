import type { DiskFact, DiskFormat } from '@emucat/contracts';
import type { ByteSource, MemoryBudget, ReadContext, Reservation } from '../io.js';
import type { DiskPolicy } from '../policy.js';

/** The disk a format describes: what the guest sees, as random access. */
export interface VirtualDisk extends ByteSource {
  readonly format: DiskFormat;
  readonly label: string;
  readonly facts: DiskFact[];
  readonly warnings: string[];
  /** Releases the format's own tables. */
  close(): void;
}

export interface OpenContext extends ReadContext {
  readonly policy: DiskPolicy;
  /** Memory for the format's tables and caches; counted per open disk. */
  readonly metadata: MemoryBudget;
}

/** Holds a reservation for as long as the disk is open. */
export class Held {
  private readonly reservations: Reservation[] = [];

  add(reservation: Reservation): void {
    this.reservations.push(reservation);
  }

  release(): void {
    for (const reservation of this.reservations.splice(0)) reservation.release();
  }
}

export const isPowerOfTwo = (value: number) =>
  Number.isSafeInteger(value) && value > 0 && (value & (value - 1)) === 0;

export const formatSize = (bytes: number): string => {
  const units = ['bytes', 'KiB', 'MiB', 'GiB', 'TiB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return unit === 0 ? `${bytes} bytes` : `${Math.round(value * 10) / 10} ${units[unit]}`;
};

/** Reads a table of `count` 32-bit entries in pieces of at most `piece` bytes. */
export async function readTable32(
  file: ByteSource,
  offset: number,
  count: number,
  littleEndian: boolean,
  context: ReadContext,
  piece = 1024 * 1024,
): Promise<Uint32Array> {
  const table = new Uint32Array(count);
  const total = count * 4;
  for (let done = 0; done < total; done += piece) {
    const length = Math.min(piece, total - done);
    const bytes = await file.read(offset + done, length, context);
    for (let index = 0; index < length; index += 4) {
      table[(done + index) / 4] = littleEndian
        ? bytes.readUInt32LE(index)
        : bytes.readUInt32BE(index);
    }
  }
  return table;
}

/**
 * Splits a read of a disk made of equal blocks into one piece per block, and joins the pieces. `piece` returns
 * exactly the bytes asked for.
 */
export async function readByBlocks(
  offset: number,
  length: number,
  blockBytes: number,
  piece: (block: number, within: number, length: number) => Promise<Buffer>,
): Promise<Buffer> {
  if (length === 0) return Buffer.alloc(0);
  const parts: Buffer[] = [];
  let position = offset;
  const end = offset + length;
  while (position < end) {
    const block = Math.floor(position / blockBytes);
    const within = position - block * blockBytes;
    const take = Math.min(blockBytes - within, end - position);
    parts.push(await piece(block, within, take));
    position += take;
  }
  return parts.length === 1 ? parts[0]! : Buffer.concat(parts, length);
}
