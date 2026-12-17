import { MAX_FIRMWARE_FILE_BYTES, type FirmwareStoredFormat } from '@emucat/contracts';
import JSON5 from 'json5';
import { z } from 'zod';

export class FirmwareFormatError extends Error {}

const invalid = (message: string): never => {
  throw new FirmwareFormatError(message);
};
const text = (bytes: Buffer) => {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return invalid('Expected a UTF-8 firmware representation');
  }
};
const numeric = z.object({
  values: z.array(z.number()).optional(),
  width: z.union([z.literal(8), z.literal(16), z.literal(32)]).optional(),
  bytes: z.array(z.number()).optional(),
  words: z.array(z.number()).optional(),
  longs: z.array(z.number()).optional(),
});

function decodeNumeric(input: string, strict: boolean) {
  let value: unknown;
  try {
    value = strict ? JSON.parse(input) : JSON5.parse(input);
  } catch {
    return invalid('Invalid PCjs numeric firmware document');
  }
  const parsed = numeric.safeParse(value);
  if (!parsed.success) return invalid('Unsupported PCjs numeric data shape');
  const { bytes, words, longs, values, width } = parsed.data;
  const encodings = [
    { list: bytes, bits: 8 },
    { list: words, bits: 16 },
    { list: longs, bits: 32 },
    { list: values, bits: width },
  ].filter(({ list }) => list !== undefined);
  const entry = encodings[0];
  if (encodings.length !== 1 || !entry?.list || !entry.bits)
    return invalid('Expected one numeric firmware array with an unambiguous element width');
  const stride = entry.bits / 8;
  const size = entry.list.length * stride;
  if (size < 1 || size > MAX_FIRMWARE_FILE_BYTES)
    return invalid('Decoded firmware exceeds the size limit or is empty');
  const decoded = Buffer.alloc(size);
  const range = 2 ** entry.bits;
  for (const [index, value] of entry.list.entries()) {
    if (!Number.isInteger(value) || value < -range / 2 || value >= range)
      return invalid('A firmware value is outside the declared integer width');
    decoded.writeUIntLE(value < 0 ? value + range : value, index * stride, stride);
  }
  return decoded;
}

function decodeIntelHex(input: string) {
  let upper = 0;
  let ended = false;
  let entryPoint = false;
  const records = new Map<number, number>();
  for (const line of input.trim().split(/\r?\n/)) {
    if (ended || !/^:(?:[a-fA-F0-9]{2}){5,260}$/.test(line))
      return invalid('Invalid Intel HEX record or data after EOF');
    const bytes = Buffer.from(line.slice(1), 'hex');
    const count = bytes[0]!;
    const offset = bytes.readUInt16BE(1);
    const type = bytes[3]!;
    if (count + 5 !== bytes.length || bytes.reduce((sum, byte) => sum + byte, 0) % 256)
      return invalid('Intel HEX record has the wrong length or checksum');
    if (type === 0 && count > 0) {
      if (offset + count > 0x10000 || upper + offset + count > 0x1_0000_0000)
        return invalid('Intel HEX data crosses its address range');
      for (let i = 0; i < count; i++) {
        const address = upper + offset + i;
        if (records.has(address)) return invalid('Intel HEX addresses overlap');
        records.set(address, bytes[4 + i]!);
      }
    } else if (type === 1 && count === 0 && offset === 0) {
      ended = true;
    } else if ((type === 2 || type === 4) && count === 2 && offset === 0) {
      upper = bytes.readUInt16BE(4) * (type === 2 ? 16 : 65536);
    } else if ((type === 3 || type === 5) && count === 4 && offset === 0 && !entryPoint) {
      entryPoint = true;
    } else {
      return invalid('Unsupported or ambiguous Intel HEX record');
    }
  }
  if (!ended || !records.size) return invalid('Intel HEX requires data and EOF');
  const sorted = [...records].sort(([a], [b]) => a - b);
  const start = sorted[0]![0];
  if (
    sorted.length > MAX_FIRMWARE_FILE_BYTES ||
    sorted.some(([address], i) => address !== start + i)
  )
    return invalid('Intel HEX does not describe one contiguous binary image');
  return Buffer.from(sorted.map(([, byte]) => byte));
}

function decodeHexDump(input: string) {
  const lines = input.trim().split(/\r?\n/);
  const last = lines.pop();
  if (!last || !/^[a-fA-F0-9]{8}$/.test(last)) return invalid('Missing hexdump end offset');
  const size = Number.parseInt(last, 16);
  if (size < 1 || size > MAX_FIRMWARE_FILE_BYTES) return invalid('Invalid hexdump size');
  const result = Buffer.alloc(size);
  let position = 0;
  let repeat = false;
  const seek = (next: number) => {
    if (
      next > size ||
      (repeat ? next < position + 16 || (next - position) % 16 : next !== position)
    )
      return invalid('Invalid hexdump offset');
    if (repeat) result.fill(result.subarray(position - 16, position), position, next);
    position = next;
    repeat = false;
  };
  for (const line of lines) {
    if (line === '*' && position >= 16 && !repeat) {
      repeat = true;
      continue;
    }
    const match = /^([a-fA-F0-9]{8})\s+((?:[a-fA-F0-9]{2}\s+){1,16})\|.{1,16}\|$/.exec(line);
    if (!match) return invalid('Invalid canonical hexdump line');
    seek(Number.parseInt(match[1]!, 16));
    const data = Buffer.from(match[2]!.replace(/\s/g, ''), 'hex');
    if (position + data.length > size) return invalid('Hexdump exceeds its declared size');
    data.copy(result, position);
    position += data.length;
  }
  seek(size);
  return result;
}

export function decodeFirmware(original: Buffer, format: FirmwareStoredFormat): Buffer | null {
  if (!original.length || original.length > MAX_FIRMWARE_FILE_BYTES)
    return invalid('Original firmware is empty or exceeds the size limit');
  switch (format) {
    case 'bin':
    case 'rom':
      return original;
    case 'archival':
      return null;
    case 'intel-hex':
      return decodeIntelHex(text(original));
    case 'pcjs-json':
    case 'pcjs-json5':
      return decodeNumeric(text(original), format === 'pcjs-json');
    case 'pcjs-text': {
      const input = text(original).trim();
      return decodeNumeric(input.startsWith('{') ? input : `{${input}}`, false);
    }
    case 'hex-dump':
      return decodeHexDump(text(original));
    case 'hex-bytes': {
      const input = text(original).trim();
      if (!/^(?:[a-fA-F0-9]{2}\s+)*[a-fA-F0-9]{2}$/.test(input))
        return invalid('Invalid flat HEX byte stream');
      return Buffer.from(input.replace(/\s/g, ''), 'hex');
    }
  }
}
