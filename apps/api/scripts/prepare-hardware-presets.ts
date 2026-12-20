import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import {
  pcx86FontRoutes,
  type FirmwareStoredFormat,
  type Pcx86GeneratedComponent,
} from '@emucat/contracts';
import {
  compilePcx86Definition,
  PCX86_COMPILER_VERSION,
} from '../src/browser-construction/compiler.js';
import { gitPcx86Source } from '../src/browser-construction/source.js';
import { evaluatePcx86Capability } from '../src/browser-construction/capability-profile.js';
import { verifyConstructionRuntime } from '../src/browser-workbench/construction-runtime.js';
import { decodeFirmware } from '../src/firmware/decoders.js';
import { sha256 } from '../src/firmware/originals.js';
import type { z } from 'zod';
import {
  expansionSchema,
  seedsSchema,
  type HardwareSeed,
} from '../src/hardware-configuration/seeds.js';

const sources = [
  [
    'ibm-at-cga',
    'ibm-at',
    'historical',
    'IBM PC AT 5170 · CGA · 640 KiB',
    'ibm/5170/cga/640kb/rev3',
  ],
  [
    'ibm-at-ega-rev1',
    'ibm-at',
    'extended',
    'IBM PC AT 5170 · EGA · BIOS Rev 1',
    'ibm/5170/ega/1024kb/rev1',
  ],
  ['ibm-at-vga', 'ibm-at', 'extended', 'IBM PC AT 5170 · VGA', 'ibm/5170/vga/2048kb'],
  ['ibm-at-mda', 'ibm-at', 'historical', 'IBM PC AT 5170 · MDA', 'ibm/5170/mda/640kb/rev3'],
  [
    'ibm-at-cdrom',
    'ibm-at',
    'experimental',
    'IBM PC AT 5170 · VGA · ATAPI CD-ROM',
    'ibm/5170/vga/2048kb/cdrom',
  ],
  [
    'deskpro-cga',
    'deskpro-386',
    'historical',
    'COMPAQ DeskPro 386 · CGA',
    'compaq/deskpro386/cga/640kb',
  ],
  [
    'deskpro-ega',
    'deskpro-386',
    'extended',
    'COMPAQ DeskPro 386 · EGA',
    'compaq/deskpro386/ega/2048kb',
  ],
  [
    'deskpro-vga',
    'deskpro-386',
    'extended',
    'COMPAQ DeskPro 386 · VGA',
    'compaq/deskpro386/vga/2048kb',
  ],
  [
    'deskpro-sound',
    'deskpro-386',
    'extended',
    'COMPAQ DeskPro 386 · VGA · Sound Blaster 2.0',
    'compaq/deskpro386/vga/2048kb/soundblaster',
  ],
  ['ibm-pc-cga', 'ibm-pc', 'historical', 'IBM PC 5150 · CGA', 'ibm/5150/cga/64kb'],
  ['ibm-pc-mda', 'ibm-pc', 'historical', 'IBM PC 5150 · MDA', 'ibm/5150/mda/64kb'],
  ['ibm-xt-cga', 'ibm-xt', 'historical', 'IBM PC XT 5160 · CGA', 'ibm/5160/cga/640kb'],
  ['att-6300', 'att-6300', 'historical', 'AT&T 6300 · CGA', 'att/6300/cga/640kb'],
  [
    'columbia-mpc1600',
    'columbia-mpc1600',
    'historical',
    'Columbia MPC 1600 · CGA',
    'cdp/mpc1600/cga/640kb',
  ],
  ['zenith-z150', 'zenith-z150', 'historical', 'Zenith Z-150 · CGA', 'zenith/z150/cga/640kb'],
] as const;
const expansionSources = [
  [
    'olivetti-m24',
    'olivetti-m24',
    'historical',
    'Olivetti M24 · CGA compatibility',
    'att/6300/cga/640kb',
  ],
  [
    'compaq-portable',
    'compaq-portable',
    'historical',
    'COMPAQ Portable · Rev C · VDU · 128 KiB',
    'compaq/portable/vdu/128kb',
  ],
  [
    'compaq-lte286',
    'compaq-lte286',
    'historical',
    'COMPAQ LTE/286 · CGA · 640 KiB · F1 at POST',
    'compaq/lte286/cga',
  ],
] as const;
const [pcjs, archivePath, out, mode] = process.argv.slice(2);
assert(
  pcjs && archivePath && out,
  'Pass absolute PCjs checkout, pinned runtime archive and a new output file',
);
const pin = JSON.parse(
  await readFile(
    new URL('../../../deploy/browser-construction-runtime-pin.json', import.meta.url),
    'utf8',
  ),
);
const runtime = await verifyConstructionRuntime(
  await readFile(archivePath),
  pin,
  `https://runtime.example.test/${pin.archiveSha256}/runtime.html`,
  'https://app.example.test',
  'production',
);
const source = gitPcx86Source(pcjs, pin.sourceCommit);
const seeds: HardwareSeed[] = [];
const alternatives = [
  [
    'compaq-lte286',
    'COMPAQ LTE/286 B.3 · 1990-02-22',
    'compaq/lte286/rom/1990-02-22/1990-02-22.json5',
  ],
  [
    'deskpro-vga',
    'COMPAQ DeskPro 386 Rev K.2',
    'compaq/deskpro386/rom/1988-05-10/1988-05-10.json5',
  ],
  [
    'deskpro-vga',
    'COMPAQ DeskPro 386 Rev N.1',
    'compaq/deskpro386/rom/1989-04-14/1989-04-14.json5',
  ],
  [
    'deskpro-ega',
    'COMPAQ EGA Rev B · 256 KiB (standard EGA)',
    'compaq/video/ega/000412-001B/COMPAQ-EGA-001B.json5',
    256 * 1024,
  ],
  [
    'deskpro-ega',
    'COMPAQ EGA Rev G · 256 KiB (standard EGA)',
    'compaq/video/ega/000412-001G/COMPAQ-EGA-001G.json5',
    256 * 1024,
  ],
] as const;
const expansion = mode === '--b5g5b';
assert(mode === undefined || expansion, `Unknown recipe export mode: ${mode}`);
function readSourceFirmware(sourcePath: string, format: FirmwareStoredFormat) {
  const original = execFileSync('git', ['-C', pcjs!, 'show', `${source.revision}:${sourcePath}`], {
    maxBuffer: 512 * 1024,
    timeout: 15_000,
    env: {
      ...process.env,
      GIT_NO_LAZY_FETCH: '1',
      GIT_NO_REPLACE_OBJECTS: '1',
      GIT_OPTIONAL_LOCKS: '0',
      GIT_ALLOW_PROTOCOL: '',
    },
  });
  return { original, decoded: decodeFirmware(original, format) };
}
function readFirmware(sourcePath: string, format: FirmwareStoredFormat, expected: number) {
  const { original, decoded } = readSourceFirmware(sourcePath, format);
  assert(
    decoded?.length === expected,
    `${sourcePath}: expected ${expected}, got ${decoded?.length}`,
  );
  const hash = sha256(decoded);
  return {
    assetId: `fw-${sha256(`raw:${hash}`)}`,
    originalSha256: sha256(original),
    sha256: hash,
  };
}
for (const [recipeId, family, kind, name, path] of expansion
  ? [...sources, ...expansionSources]
  : sources) {
  const root = `machines/pcx86/${path}/machine.xml`;
  const { definition, issues } = compilePcx86Definition(source, root, PCX86_COMPILER_VERSION);
  assert(definition, `${root}: ${JSON.stringify(issues)}`);
  const admission = await evaluatePcx86Capability(definition, runtime.profile);
  assert(admission.admitted, JSON.stringify(admission));
  seeds.push({
    id: recipeId,
    family,
    kind,
    name,
    ...(expansion &&
      expansionSources.some(([candidate]) => candidate === recipeId) && { sourceHardware: true }),
    evidence: { revision: source.revision, root, definitionDigest: definition.digest },
    components: definition.components.map((source) => {
      const component: Pcx86GeneratedComponent & { sourcePath?: string } = { ...source };
      delete component.sourcePath;
      return component;
    }),
    firmware: definition.firmware.map(({ sourcePath, id, consumer, role, required, format }) => {
      const owner = definition.components.find((part) => part.id === consumer);
      assert(owner);
      const expected =
        owner.type === 'rom'
          ? owner.length
          : owner.type === 'video' && owner.font.kind === 'asset'
            ? pcx86FontRoutes[owner.font.layout].bytes
            : undefined;
      assert(expected);
      const codec: FirmwareStoredFormat =
        format === 'json' || format === 'json5' ? 'pcjs-json5' : format;
      let attributedPath = sourcePath;
      if (recipeId === 'compaq-portable' && role === 'bios')
        attributedPath = 'machines/pcx86/compaq/portable/rom/bios/100666-001-REVC.json';
      const {
        assetId,
        originalSha256,
        sha256: hash,
      } = readFirmware(attributedPath, codec, expected);
      if (recipeId === 'olivetti-m24' && role === 'bios') {
        attributedPath = 'machines/pcx86/olivetti/m24/rom/BIOS-143.json5';
        assert.deepEqual(readFirmware(attributedPath, codec, expected), {
          assetId,
          originalSha256,
          sha256: hash,
        });
      }
      return {
        assetId,
        originalSha256,
        format: codec,
        sourcePath: attributedPath,
        use: {
          id,
          consumer,
          role,
          required,
          encoding: 'raw',
          decoded: { bytes: expected, sha256: hash },
        },
      };
    }),
  });
}
const metadata = {
  revision: 1,
  sourceRevision: source.revision,
  profileSha256: pin.profile.sha256,
  seeds,
};
const firmwareAlternatives: z.infer<typeof expansionSchema>['firmwareAlternatives'] = {};
if (expansion) {
  for (const [id, label, file, videoMemoryBytes] of alternatives) {
    const seed = seeds.find((seed) => seed.id === id);
    const base = seed?.firmware.find(
      ({ use }) => use.role === (videoMemoryBytes ? 'video-option' : 'bios'),
    );
    assert(base);
    const sourcePath = `machines/pcx86/${file}`;
    const { bytes } = base.use.decoded;
    const { assetId, originalSha256, sha256: hash } = readFirmware(sourcePath, 'pcjs-json5', bytes);
    if (videoMemoryBytes) {
      const rom = seed!.components.find(({ id }) => id === base.use.consumer);
      assert(rom?.type === 'rom' && rom.notify?.offsets.length === 2);
      const { decoded: reference } = readSourceFirmware(base.sourcePath, base.format);
      const { decoded: candidate } = readSourceFirmware(sourcePath, 'pcjs-json5');
      assert(reference && candidate);
      // Check the printable characters in both pinned EGA font tables, not just the ROM size.
      for (const [index, start] of rom.notify.offsets.entries()) {
        const height = index === 0 ? 8 : 14;
        const end = start + 127 * height;
        assert(
          candidate
            .subarray(start + 32 * height, end)
            .equals(reference.subarray(start + 32 * height, end)),
          `Firmware lacks the pinned EGA font route: ${sourcePath}`,
        );
      }
    }
    (firmwareAlternatives[id] ??= []).push({
      assetId,
      originalSha256,
      format: 'pcjs-json5',
      sourcePath,
      label,
      ...(videoMemoryBytes && { videoMemoryBytes: 262144 }),
      use: { ...base.use, decoded: { bytes, sha256: hash } },
    });
  }
}
const result = expansion
  ? expansionSchema.parse({
      ...metadata,
      seeds: seeds.filter(({ id, sourceHardware }) => sourceHardware && id !== 'olivetti-m24'),
      aliases: seeds
        .filter(({ id }) => id === 'olivetti-m24')
        .map(({ components, firmware, ...alias }) => {
          const base = seeds.find(({ id }) => id === 'att-6300')!;
          assert.deepEqual(components, base.components);
          const bios = firmware.find(({ use }) => use.role === 'bios');
          assert(bios);
          return { ...alias, baseRecipe: base.id, biosSourcePath: bios.sourcePath };
        }),
      firmwareAlternatives,
    })
  : seedsSchema.parse(metadata);
await writeFile(out, JSON.stringify(result, null, 2) + '\n', { flag: 'wx' });
console.log(`Exported ${result.seeds.length} verified metadata-only recipes`);
