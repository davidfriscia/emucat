import { deflateSync } from 'node:zlib';

const sector = 512;
const grain = 65_536;
const entries = 512;
const align = (n: number) => Math.ceil(n / sector) * sector;

/** Builds three equivalent images from a public test disk. Unallocated grains are omitted in every profile. */
export function vmdkFixture(raw: Buffer, name: string, profile: 'footer' | 'front' | 'sparse') {
  if (raw.length % sector !== 0 || !raw.length) throw new Error('Invalid test disk size');
  const capacity = raw.length / sector;
  const tableCount = Math.ceil(raw.length / (grain * entries));
  const directoryBytes = align(tableCount * 4);
  const tableBytes = entries * 4;
  const footer = profile === 'footer';
  const stream = profile !== 'sparse';
  const primary = 2 * sector;
  const secondary = primary + directoryBytes + tableCount * tableBytes;
  const overhead = footer ? 2 * sector : secondary + directoryBytes + tableCount * tableBytes;
  const header = Buffer.alloc(sector);
  header.write('KDMV');
  header.writeUInt32LE(stream ? 3 : 1, 4);
  header.writeUInt32LE(footer ? 0x30001 : stream ? 0x30003 : 3, 8);
  header.writeBigUInt64LE(BigInt(capacity), 12);
  header.writeBigUInt64LE(BigInt(grain / sector), 20);
  header.writeBigUInt64LE(1n, 28);
  header.writeBigUInt64LE(1n, 36);
  header.writeUInt32LE(entries, 44);
  header.writeBigUInt64LE(footer ? 0n : BigInt(secondary / sector), 48);
  header.writeBigUInt64LE(footer ? (1n << 64n) - 1n : BigInt(primary / sector), 56);
  header.writeBigUInt64LE(BigInt(overhead / sector), 64);
  header.writeUInt16LE(stream ? 1 : 0, 77);
  const prefix = Buffer.alloc(overhead);
  header.copy(prefix);
  prefix.write(
    `# Disk DescriptorFile\nversion=1\nCID=12345678\nparentCID=ffffffff\ncreateType="${stream ? 'streamOptimized' : 'monolithicSparse'}"\nRW ${capacity} SPARSE "${name}"\n`,
    sector,
  );
  const parts: Buffer[] = [prefix];
  const tables = Array.from({ length: tableCount }, () => Buffer.alloc(tableBytes));
  let end = overhead;
  const append = (data: Buffer) => {
    parts.push(data);
    end += data.length;
  };
  for (let at = 0; at < raw.length; at += grain) {
    const data = raw.subarray(at, at + grain);
    if (data.every((b) => b === 0)) continue;
    const index = at / grain;
    tables[Math.floor(index / entries)]!.writeUInt32LE(end / sector, (index % entries) * 4);
    const padded = Buffer.alloc(grain);
    data.copy(padded);
    if (!stream) append(padded);
    else {
      const deflated = deflateSync(padded);
      const encoded = Buffer.alloc(align(12 + deflated.length));
      encoded.writeBigUInt64LE(BigInt(at / sector));
      encoded.writeUInt32LE(deflated.length, 8);
      deflated.copy(encoded, 12);
      append(encoded);
    }
  }
  const marker = (type: number, sectors: number) => {
    const bytes = Buffer.alloc(sector);
    bytes.writeBigUInt64LE(BigInt(sectors));
    bytes.writeUInt32LE(type, 12);
    return bytes;
  };
  const directory = Buffer.alloc(directoryBytes);
  for (const [i, table] of tables.entries()) {
    if (footer) {
      append(marker(1, tableBytes / sector));
      directory.writeUInt32LE(end / sector, i * 4);
      append(table);
    } else {
      for (const dir of [primary, secondary]) {
        const tableAt = dir + directoryBytes + i * tableBytes;
        prefix.writeUInt32LE(tableAt / sector, dir + i * 4);
        table.copy(prefix, tableAt);
      }
    }
  }
  if (footer) {
    append(marker(2, directoryBytes / sector));
    header.writeBigUInt64LE(BigInt(end / sector), 56);
    append(directory);
    append(marker(3, 1));
    append(header);
    append(marker(0, 0));
  }
  return Buffer.concat(parts, end);
}
