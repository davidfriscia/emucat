import { expect, it } from 'vitest';
import { classifyFirmwarePrompt } from '../e2e/firmware-observation.js';

it('requires a machine-compatible firmware milestone and separate input evidence', () => {
  expect(classifyFirmwarePrompt('IBM Personal Computer Basic', '5150', true)).toEqual({
    kind: 'rom-basic',
    scan: 0x1e,
  });
  expect(classifyFirmwarePrompt('IBM Personal Computer Basic', '5150', false)).toBeNull();
  expect(
    classifyFirmwarePrompt('162-System Options Not Set\nRESUME = F1 KEY', '5170', false),
  ).toEqual({
    kind: 'setup',
    scan: 0x3b,
  });
  expect(
    classifyFirmwarePrompt('162-System Options Not Set\nRESUME = F1 KEY', '5150', false),
  ).toBeNull();
  expect(classifyFirmwarePrompt('Booting...\nPress any key', '5170', false)).toBeNull();
  expect(
    classifyFirmwarePrompt('Insert a bootable diskette\nPress any key', '5170', false),
  ).toEqual({
    kind: 'missing-boot-medium',
    scan: 0x1c,
  });
  expect(classifyFirmwarePrompt('System diagnostics', 'deskpro386', false)).toEqual({
    kind: 'diagnostic',
  });
  expect(classifyFirmwarePrompt('1701\nERROR. (RESUME = "F1" KEY)', '5160', false)).toEqual({
    kind: 'diagnostic',
    scan: 0x3b,
  });
  expect(
    classifyFirmwarePrompt('162-System Options Not Set\n(RESUME = "F1" KEY)', 'deskpro386', false),
  ).toEqual({ kind: 'setup', scan: 0x3b });
});
