import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { verifyPcx86Construction } from '@emucat/contracts';
import { expect, it } from 'vitest';
import {
  compilePcx86Definition,
  PCX86_COMPILER_VERSION,
} from '../src/browser-construction/compiler.js';
import {
  prepareConstructionPackage,
  verifyConstructionPackage,
} from '../src/browser-construction/import-package.js';
import {
  gitPcx86Source,
  MAX_XML_BYTES,
  sha256,
  snapshotPcx86Source,
} from '../src/browser-construction/source.js';

const revision = '1'.repeat(40);
const root = 'machines/pcx86/example/machine.xml';
const fragment = 'machines/pcx86/example/video.xml';
const firmware = 'machines/pcx86/example/bios.json5';
const font = 'machines/pcx86/ibm/video/cga/IBM-CGA.json5';
const video = `<video id="videoCGA" model="cga" screenWidth="640" screenHeight="400" fontROM="/${font}"/>`;
const machine = (overrides = '') => `<machine id="test" type="pcx86">
  <computer id="computer"/><cpu id="cpu" model="8088"/>
  <ram id="ramLow" addr="0" size="0xa0000" test="false"/>
  <rom id="romBIOS" addr="0xfe000" size="0x2000" file="/${firmware}"/>
  <video ref="/${fragment}" screenWidth="1280"/>
  <chipset id="chipset" model="5150" sw1="01001001" sw2="10011000"/>
  <keyboard id="kbd" model="us83"/>
  <fdc id="fdc" autoMount='{A:{name:"example"}}' server="/unused"/>
  ${overrides}
</machine>`;

const atMachine = (parts: string) =>
  machine(parts)
    .replace('<computer id="computer"/>', '<computer id="computer" buswidth="24"/>')
    .replace('model="8088"', 'model="80286"')
    .replace('addr="0xfe000" size=', 'addr="0xfe000" alias="0xffe000" size=')
    .replace('model="5150" sw1="01001001" sw2="10011000"', 'model="5170" monitor="color"');

function compile(
  xml = machine(),
  refs: Record<string, string> = { [fragment]: video },
  assets = [firmware, font],
) {
  const accessed: string[] = [];
  const report = compilePcx86Definition(
    {
      revision,
      readXml(path) {
        accessed.push(path);
        const text = path === root ? xml : refs[path];
        return text === undefined ? undefined : Buffer.from(text);
      },
      assetMetadata: (path) => (assets.includes(path) ? {} : undefined),
    },
    root,
    PCX86_COMPILER_VERSION,
  );
  return { report, accessed };
}

it('projects effective embedded overrides, exact closure hashes and exclusions reproducibly', async () => {
  const { report, accessed } = compile();
  expect(report).toEqual(compile().report);
  expect(report).toMatchObject({
    status: 'fully-projected',
    parsing: 'passed',
    referenceResolution: 'passed',
    structuralProjection: 'passed',
    semanticValidation: 'passed',
    runtimeCapabilities: 'not-evaluated',
    executionQualification: 'not-run',
  });
  expect(accessed).toEqual([root, fragment]);
  expect(report.definition?.source.closure).toEqual([
    { path: root, sha256: sha256(machine()) },
    { path: fragment, sha256: sha256(video) },
  ]);
  expect(report.definition?.components).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ type: 'video', screenWidth: 1280, screenHeight: 400 }),
      expect.objectContaining({ type: 'cpu', hz: 4_772_727 }),
      expect.objectContaining({
        type: 'fdc',
        slots: [
          { id: 'A', capacityKiB: 360, empty: 'no-medium' },
          { id: 'B', capacityKiB: 360, empty: 'no-medium' },
        ],
      }),
    ]),
  );
  expect(report.definition?.overrides).toEqual([
    { from: root, target: fragment, fields: ['screenWidth'], tag: 'video' },
  ]);
  expect(report.excluded?.map(({ directive }) => directive)).toEqual([
    'demo-mount',
    'external-library',
  ]);
  expect(JSON.stringify(report.definition)).not.toMatch(/example"}}|\/unused/);
  expect(await verifyPcx86Construction(report.definition)).toMatchObject({ ok: true });
  expect(compile(machine(), { [fragment]: `${video}\n` }).report.definition?.digest).not.toBe(
    report.definition?.digest,
  );
});

it('prepares an extension package only from the same exact pinned revision', async () => {
  const source = {
    revision,
    readXml: (path: string) =>
      path === root ? Buffer.from(machine()) : path === fragment ? Buffer.from(video) : undefined,
    assetMetadata: (path: string) => (path === firmware || path === font ? {} : undefined),
  };
  const projection = compilePcx86Definition(source, root, PCX86_COMPILER_VERSION);
  const evidence = {
    revision,
    compiler: PCX86_COMPILER_VERSION,
    results: [{ root, status: projection.status, digest: projection.definition?.digest }],
  };
  const data = await prepareConstructionPackage(source, evidence);
  expect(data).toMatchObject({
    version: 2,
    sourceRevision: revision,
    definitions: [projection.definition],
  });
  expect(await prepareConstructionPackage(source, evidence)).toEqual(data);
  await expect(
    prepareConstructionPackage(source, { ...evidence, revision: '2'.repeat(40) }),
  ).rejects.toMatchObject({ code: 'invalid_revision' });
  await expect(verifyConstructionPackage({ ...data, version: 1 })).rejects.toMatchObject({
    code: 'invalid_package',
  });
});

it('projects the reviewed Sound Blaster tuple without claiming runtime admission', async () => {
  const sound = '<soundblaster id="sb" model="sb2" port="0x220" irq="7" dma="1"/>';
  const { report } = compile(atMachine(sound));
  expect(report).toMatchObject({
    status: 'fully-projected',
    runtimeCapabilities: 'not-evaluated',
    executionQualification: 'not-run',
  });
  expect(report.definition?.components).toContainEqual({
    id: 'sb',
    sourcePath: root,
    type: 'soundblaster',
    model: 'sb2',
    port: 0x220,
    irq: 7,
    dma: 1,
  });
  expect(report.definition?.capabilities).toContain('audio.soundblaster.sb2');
  expect(await verifyPcx86Construction(report.definition)).toMatchObject({ ok: true });

  expect(
    compile(atMachine(`${sound}<parallel id="lpt" adapter="2"/>`)).report.issues,
  ).toContainEqual(expect.objectContaining({ code: 'audio_resources', component: 'sb' }));
  expect(compile(atMachine(sound.replace('dma="1"', 'dma="3"'))).report.issues).toContainEqual(
    expect.objectContaining({ code: 'unsupported_parameter' }),
  );
});

it('projects an empty secondary ATAPI drive alongside the primary HDD and FDC', async () => {
  const primary = `<hdc id="ata" type="AT" drives='[{type:2}]'/>`;
  const optical = `<hdc id="optical" type="ATAPI" drives='[{name:"CD",type:0,path:"https://example.invalid/disc"}]' discs="/site/discs.json"/>`;
  const { report } = compile(atMachine(primary + optical));
  expect(report).toMatchObject({
    status: 'fully-projected',
    runtimeCapabilities: 'not-evaluated',
    executionQualification: 'not-run',
  });
  expect(report.definition?.components).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ type: 'fdc' }),
      expect.objectContaining({
        type: 'hdc',
        interface: 'at-pio',
        slots: [
          expect.objectContaining({ constraint: { type: 2, chs: [615, 4, 17, 512] } }),
          expect.objectContaining({ constraint: null }),
        ],
      }),
      {
        id: 'optical',
        sourcePath: root,
        type: 'atapi',
        interface: 'secondary-pio',
        drive: { index: 0, model: 'pcx86-cdrom', empty: 'no-medium' },
      },
    ]),
  );
  expect(report.definition?.capabilities).toContain('optical.atapi.secondary-pio');
  expect(JSON.stringify(report.definition)).not.toMatch(/example\.invalid|site\/discs/);
  expect(await verifyPcx86Construction(report.definition)).toMatchObject({ ok: true });

  expect(compile(machine(optical)).report.issues).toContainEqual(
    expect.objectContaining({ code: 'optical_controller', component: 'optical' }),
  );
  expect(compile(atMachine(optical.replace('type:0', 'type:2'))).report.issues).toContainEqual(
    expect.objectContaining({ code: 'unsupported_optical_drive', component: 'optical' }),
  );
});

it('resolves bounded nested refs but stops cycles and missing references', () => {
  const extra = 'machines/pcx86/example/extra.xml';
  const xml = machine().replace(' screenWidth="1280"', '');
  expect(
    compile(xml, { [fragment]: `<video ref="/${extra}"/>`, [extra]: video }).report.definition
      ?.source.closure,
  ).toHaveLength(3);
  expect(compile(xml, { [fragment]: `<video ref="/${fragment}"/>` }).report).toMatchObject({
    parsing: 'passed',
    referenceResolution: 'failed',
    issues: [{ code: 'reference_cycle' }],
  });
  expect(compile(xml, {}).report).toMatchObject({
    status: 'unresolved-source',
    parsing: 'passed',
    referenceResolution: 'failed',
    issues: [{ code: 'missing_reference' }],
  });
});

it.each([
  ['<machine><broken></machine>', 'malformed_xml'],
  [`<!DOCTYPE machine SYSTEM "https://example.invalid/source.dtd">${machine()}`, 'unsafe_xml'],
  [`<?unreviewed instruction?>${machine()}`, 'unsafe_xml'],
  [machine().replace(`/${fragment}`, 'https://example.invalid/fragment.xml'), 'invalid_reference'],
  [machine().replace(`/${fragment}`, '../video.xml'), 'invalid_reference'],
  [machine().replace('model="8088"', 'model="7*1155"'), 'unsupported_expression'],
  [machine().replace('{A:{name:"example"}}', '{A:computeMount()}'), 'unsupported_expression'],
  [machine('<fpu id="fpu" model="8087"/>'), 'unsupported_component'],
  [
    machine('<control><script src="https://example.invalid/callback"/></control>'),
    'unsafe_directive',
  ],
  [machine('<cpu id="second" model="8088" load="remote"/>'), 'unsupported_attribute'],
  [machine().replace('type="pcx86"', 'type="pcx86" state="/demo.state"'), 'ambiguous_topology'],
  [machine().replace(`ref="/${fragment}"`, `ref='/${fragment}'`), 'ambiguous_reference'],
  [' '.repeat(MAX_XML_BYTES + 1), 'source_size'],
])('rejects unsafe, incomplete or unsupported input with %s', (xml, code) => {
  const { accessed, report } = compile(xml);
  expect(report.definition).toBeUndefined();
  expect(report.issues).toEqual(expect.arrayContaining([expect.objectContaining({ code })]));
  expect(accessed.every((path) => path === root || path === fragment)).toBe(true);
});

it('reports missing source firmware without substituting a similarly named asset', () => {
  const { report } = compile(machine(), { [fragment]: video }, [
    font,
    firmware.replace('bios', 'bios-copy'),
  ]);
  expect(report).toMatchObject({
    status: 'unresolved-source',
    semanticValidation: 'passed',
    issues: [{ code: 'missing_firmware', sourcePath: firmware }],
  });
  expect(report.definition).toBeUndefined();
});

it('reads immutable Git blobs, ignores edited working files, and verifies reviewed snapshot metadata', () => {
  const directory = mkdtempSync(join(tmpdir(), 'emucat-pcx86-'));
  const put = (path: string, text: string) => {
    const output = join(directory, path);
    mkdirSync(dirname(output), { recursive: true });
    writeFileSync(output, text);
  };
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', directory, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  try {
    git('init');
    put(root, machine());
    put(fragment, video);
    put(firmware, 'synthetic');
    put(font, 'synthetic');
    git('add', 'machines');
    git(
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.invalid',
      'commit',
      '--no-gpg-sign',
      '-m',
      'synthetic PCx86 source',
    );
    const commit = git('rev-parse', 'HEAD');
    const pinned = gitPcx86Source(directory, commit);
    const expected = compilePcx86Definition(pinned, root, PCX86_COMPILER_VERSION);
    expect(expected.status).toBe('fully-projected');
    put(fragment, '<edited/>');
    expect(
      compilePcx86Definition(gitPcx86Source(directory, commit), root, PCX86_COMPILER_VERSION),
    ).toEqual(expected);
    put(
      'pcx86-source.json',
      JSON.stringify({
        repository: 'davidfriscia/pcjs',
        revision: commit,
        xml: [
          { path: root, sha256: sha256(machine()) },
          { path: fragment, sha256: sha256(video) },
        ],
        assets: [{ path: firmware, originalSha256: '1'.repeat(64) }, { path: font }],
      }),
    );
    const snapshot = snapshotPcx86Source(directory, commit);
    expect(compilePcx86Definition(snapshot, root, PCX86_COMPILER_VERSION).issues[0]?.code).toBe(
      'source_digest_mismatch',
    );
    put(fragment, video);
    const projected = compilePcx86Definition(snapshot, root, PCX86_COMPILER_VERSION);
    expect(projected.definition?.firmware[0]?.originalSha256).toBe('1'.repeat(64));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
