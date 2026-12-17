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
import { seedsSchema, type HardwareSeed } from '../src/hardware-configuration/seeds.js';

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
const [pcjs, archivePath, out] = process.argv.slice(2);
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
for (const [id, family, kind, name, path] of sources) {
  const root = `machines/pcx86/${path}/machine.xml`;
  const { definition, issues } = compilePcx86Definition(source, root, PCX86_COMPILER_VERSION);
  assert(definition, `${root}: ${JSON.stringify(issues)}`);
  const admission = await evaluatePcx86Capability(definition, runtime.profile);
  assert(admission.admitted, JSON.stringify(admission));
  seeds.push({
    id,
    family,
    kind,
    name,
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
      const original = execFileSync(
        'git',
        ['-C', pcjs, 'show', `${source.revision}:${sourcePath}`],
        {
          maxBuffer: 512 * 1024,
          timeout: 15_000,
          env: {
            ...process.env,
            GIT_NO_LAZY_FETCH: '1',
            GIT_NO_REPLACE_OBJECTS: '1',
            GIT_ALLOW_PROTOCOL: '',
          },
        },
      );
      const codec: FirmwareStoredFormat =
        format === 'json' || format === 'json5' ? 'pcjs-json5' : format;
      const decoded = decodeFirmware(original, codec);
      assert(decoded?.length === expected, sourcePath);
      const hash = sha256(decoded);
      return {
        assetId: `fw-${sha256(`raw:${hash}`)}`,
        originalSha256: sha256(original),
        format: codec,
        sourcePath,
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
const result = seedsSchema.parse({
  revision: 1,
  sourceRevision: source.revision,
  profileSha256: pin.profile.sha256,
  seeds,
});
await writeFile(out, JSON.stringify(result, null, 2) + '\n', { flag: 'wx' });
console.log(`Exported ${result.seeds.length} verified metadata-only recipes`);
