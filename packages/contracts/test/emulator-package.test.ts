import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  canonicalEmulatorPackageManifest,
  emulatorPackageManifestSchema,
  PACKAGE_LIMITS,
} from '../src/emulator-package.js';

const fixture = JSON.parse(
  readFileSync(new URL('../fixtures/emulator-package-v1.json', import.meta.url), 'utf8'),
);
const manifest = emulatorPackageManifestSchema.parse(fixture.manifest);

describe('86Box package manifest v1', () => {
  it('uses the same ordered UTF-8 bytes and identity as the Rust fixture', () => {
    const { files, ...fields } = manifest;
    const canonical = canonicalEmulatorPackageManifest({ files, ...fields });
    expect(canonical).toBe(fixture.canonical);
    expect(createHash('sha256').update(canonical).digest('hex')).toBe(fixture.packageId);
  });

  it.each([
    'roms/../outside.bin',
    'roms/COM1.bin',
    'roms/foo.bin:stream',
    'roms/disk.vhd',
    'roms/a. ',
  ])('rejects unsafe or non-runtime payload %s', (path) => {
    expect(
      emulatorPackageManifestSchema.safeParse({
        ...manifest,
        files: [manifest.files[0], { ...manifest.files[1], path }],
      }).success,
    ).toBe(false);
  });

  it('rejects case-folded directory aliases and total expanded size above the limit', () => {
    const [exe, rom] = manifest.files;
    expect(
      emulatorPackageManifestSchema.safeParse({
        ...manifest,
        files: [
          exe,
          { ...rom, path: 'roms/Video/one.bin' },
          { ...rom, path: 'roms/video/two.bin' },
        ],
      }).success,
    ).toBe(false);
    expect(
      emulatorPackageManifestSchema.safeParse({
        ...manifest,
        files: [exe, { ...rom, sizeBytes: PACKAGE_LIMITS.expandedBytes }],
      }).success,
    ).toBe(false);
  });
});
