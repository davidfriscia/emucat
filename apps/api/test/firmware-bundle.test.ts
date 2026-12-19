import { expect, it } from 'vitest';
import { sha256 } from '../src/firmware/originals.js';
import { verifyFirmwareBundle } from '../src/firmware/bundle.js';

it('accepts empty, target-bound cumulative firmware reconciliation and rejects another target', () => {
  const target = {
    environment: 'production',
    hostname: 'moon',
    baselineCommit: '1'.repeat(40),
    baselineSchema: '0032_browser_server_media',
    release: 'B5g4',
  } as const;
  const contents = Buffer.from(
    JSON.stringify({
      format: 'emucat.firmware-library',
      version: 2,
      target,
      entries: [],
    }),
  );
  const expected = sha256(contents);
  expect(verifyFirmwareBundle(contents, expected, target)).toEqual([]);
  expect(() => verifyFirmwareBundle(contents, expected)).toThrow(/target/);
  expect(() => verifyFirmwareBundle(contents, expected, { ...target, hostname: 'mars' })).toThrow(
    /target/,
  );
});
