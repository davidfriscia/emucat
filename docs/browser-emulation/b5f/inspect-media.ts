import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { detectSoftware } from '../../../apps/api/src/browser-library/software/detection.ts';

const dir = process.argv[2];
if (!dir) throw new Error('Usage: tsx inspect-media.ts ORIGINAL_MEDIA_DIRECTORY');
const names = readdirSync(dir).filter((name) => /^COMPAQ-DOS500-REVA-DISK[1-4]\.img$/i.test(name));
if (names.length !== 4) throw new Error('Expected the four original RAW file names');
for (const name of names.sort()) {
  const path = join(dir, name);
  if (!statSync(path).isFile() || statSync(path).size > 4 * 1024 * 1024)
    throw new Error(`Not a bounded regular image: ${name}`);
  const bytes = readFileSync(path);
  const u16 = (offset: number) => bytes.readUInt16LE(offset);
  const bpb = {
    sectorBytes: u16(11),
    sectorsPerCluster: bytes[13],
    reserved: u16(14),
    fats: bytes[16],
    rootEntries: u16(17),
    total16: u16(19),
    media: bytes[21]?.toString(16),
    sectorsPerFat: u16(22),
    sectorsPerTrack: u16(24),
    heads: u16(26),
    hidden: bytes.readUInt32LE(28),
    total32: bytes.readUInt32LE(32),
  };
  const detect = detectSoftware(name, bytes.subarray(0, 34 * 1024), bytes.length);
  const rootStart = (bpb.reserved + (bpb.fats ?? 0) * bpb.sectorsPerFat) * bpb.sectorBytes;
  const root = [];
  if (detect.diagnostic === 'bpb' && rootStart + bpb.rootEntries * 32 <= bytes.length) {
    for (let i = 0; i < bpb.rootEntries; i++) {
      const offset = rootStart + i * 32;
      const attr = bytes[offset + 11]!;
      if (bytes[offset] === 0) break;
      if (bytes[offset] === 0xe5 || attr === 15) continue;
      const base = bytes.toString('ascii', offset, offset + 8).trimEnd();
      const ext = bytes.toString('ascii', offset + 8, offset + 11).trimEnd();
      if ((attr & 8) === 0) root.push(ext ? `${base}.${ext}` : base);
    }
  }
  console.log(
    JSON.stringify({
      name,
      bytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      bootJump: bytes.subarray(0, 3).toString('hex'),
      bootSignature: bytes.subarray(510, 512).toString('hex'),
      bpb,
      detect,
      rootCount: root.length,
      hasDosSystem: root.includes('IBMBIO.COM') && root.includes('IBMDOS.COM'),
      hasFastart: root.includes('FASTART.EXE'),
    }),
  );
}
