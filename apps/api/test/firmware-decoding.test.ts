import { describe, expect, it } from 'vitest';
import { decodeFirmware } from '../src/firmware/decoders.js';

describe('firmware normalization', () => {
  const rom = Buffer.from([1, 2, 255, 255]);
  it('normalizes binary, PCjs little-endian arrays and contiguous Intel HEX identically', () => {
    expect(decodeFirmware(rom, 'bin')).toEqual(rom);
    expect(decodeFirmware(Buffer.from('{"words":[513,65535]}'), 'pcjs-json')).toEqual(rom);
    expect(
      decodeFirmware(Buffer.from('{/* PCjs */ width:16, values:[0x201,-1,],}'), 'pcjs-json5'),
    ).toEqual(rom);
    expect(decodeFirmware(Buffer.from(':040100000102FFFFFA\n:00000001FF\n'), 'intel-hex')).toEqual(
      rom,
    );
  });

  it('rejects gaps, overlap, corrupted checksums and data after Intel HEX EOF', () => {
    for (const text of [
      ':0101000001FD\n:0101020002FA\n:00000001FF',
      ':0101000001FD\n:0101000001FD\n:00000001FF',
      ':040100000102FFFFFB\n:00000001FF',
      ':00000001FF\n:0101000001FD',
    ])
      expect(() => decodeFirmware(Buffer.from(text), 'intel-hex')).toThrow();
  });

  it('refuses executable syntax, ambiguous or nonintegral numeric arrays and out-of-range values', () => {
    for (const text of [
      '({bytes:[1]})',
      '{"bytes":[1],"values":[1],"width":8}',
      '{bytes:[1.5]}',
      '{bytes:[256]}',
    ])
      expect(() => decodeFirmware(Buffer.from(text), 'pcjs-json5')).toThrow();
  });
});
