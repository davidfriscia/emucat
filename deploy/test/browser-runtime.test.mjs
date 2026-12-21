import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { test } from 'node:test';
import { acquire, verifyBundle, verifyPreviewBundle } from '../bin/browser-runtime.mjs';
import { abi3ProfileDigest } from '../bin/browser-runtime-abi3.mjs';
import abi3Manifest from './fixtures/pcx86-abi3/manifest.example.json' with { type: 'json' };
import previewPin from './fixtures/pcx86-abi3/preview-pin.example.json' with { type: 'json' };
import wire from './fixtures/pcx86-abi3/fixtures.json' with { type: 'json' };

const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const release = 'emucat-pcx86-test';
const sourceCommit = '1'.repeat(40);
const files = Object.fromEntries(
  ['LICENSE.txt', 'NOTICE.txt', 'pcx86.js', 'runtime.css', 'runtime.html', 'runtime.mjs'].map(
    (name) => [name, Buffer.from(`synthetic ${name}\n`)],
  ),
);
const pinBase = {
  engine: 'pcx86',
  sourceRepository: 'davidfriscia/pcjs',
  release,
  asset: `${release}.tar`,
  sourceCommit,
  bridgeProtocol: 1,
  adapterCompatibility: 1,
};
const manifest = {
  schemaVersion: 1,
  engine: pinBase.engine,
  release,
  sourceRepository: pinBase.sourceRepository,
  sourceCommit,
  engineVersion: '2.30',
  bridgeProtocol: 1,
  adapterCompatibility: 1,
  profile: 'ibm-at-5170-rev3-cga',
  toolchain: { node: '22.22.3' },
  recipe: { id: 'synthetic-v1', sha256: digest('recipe') },
  lockSha256: digest('lock'),
  inputsSha256: digest('input'),
  artifacts: Object.fromEntries(
    Object.entries(files).map(([name, content]) => [
      name,
      { size: content.length, sha256: digest(content) },
    ]),
  ),
  qualification: { inherited: 'none', synthetic: 'synthetic package', guest: 'not used' },
  license: 'LICENSE.txt',
  notice: 'NOTICE.txt',
};

function tar(entries) {
  return Buffer.concat([
    ...entries.flatMap(([name, contents, type = '0']) => {
      const header = Buffer.alloc(512);
      header.write(name);
      header.write('0000644', 100);
      header.write('0000000', 108);
      header.write('0000000', 116);
      header.write(contents.length.toString(8).padStart(11, '0'), 124);
      header.write('00000000000', 136);
      header.fill(32, 148, 156);
      header.write(type, 156);
      header.write('ustar\0' + '00', 257);
      header.write(
        header
          .reduce((a, b) => a + b)
          .toString(8)
          .padStart(6, '0') + '\0 ',
        148,
      );
      return [header, contents, Buffer.alloc((512 - (contents.length % 512)) % 512)];
    }),
    Buffer.alloc(1024),
  ]);
}

function bundle(metadata = manifest, entries = Object.entries(files), compatibility = pinBase) {
  const archive = tar([...entries, ['manifest.json', Buffer.from(JSON.stringify(metadata))]]);
  return {
    archive,
    pin: { ...compatibility, archiveSize: archive.length, archiveSha256: digest(archive) },
  };
}

test('validates the outer pin, manifest compatibility, and every artifact', () => {
  const { archive, pin } = bundle();
  assert.equal(verifyBundle(archive, pin).size, 7);
  assert.throws(() => verifyBundle(archive.subarray(1), pin), /size or SHA-256/);
  const wrongTuple = bundle({ ...manifest, bridgeProtocol: 2 });
  assert.throws(() => verifyBundle(wrongTuple.archive, wrongTuple.pin), /incompatible/);
  const wrongArtifact = bundle(
    manifest,
    Object.entries({ ...files, 'runtime.html': Buffer.from('changed') }),
  );
  assert.throws(() => verifyBundle(wrongArtifact.archive, wrongArtifact.pin), /artifact failed/);
});

test('requires the complete bridge 2 profile set and matching adapter pin', () => {
  const { profile: at, ...legacy } = manifest;
  const pinV2 = { ...pinBase, bridgeProtocol: 2, adapterCompatibility: 2 };
  const profiles = ['ibm-pc-5150-cga', 'ibm-xt-5160-cga', at];
  const v2 = { ...legacy, schemaVersion: 2, bridgeProtocol: 2, adapterCompatibility: 2, profiles };
  const good = bundle(v2, undefined, pinV2);
  assert.equal(verifyBundle(good.archive, good.pin).size, 7);
  for (const metadata of [
    { ...v2, profiles: [at] },
    { ...v2, profiles: [at, at, profiles[0]] },
    { ...v2, profiles: [...profiles, 'unapproved'] },
    { ...v2, profile: at },
  ]) {
    const invalid = bundle(metadata, undefined, pinV2);
    assert.throws(() => verifyBundle(invalid.archive, invalid.pin), /incompatible|manifest/i);
  }
  assert.throws(
    () => verifyBundle(good.archive, { ...good.pin, bridgeProtocol: 1, adapterCompatibility: 1 }),
    /incompatible|manifest/i,
  );
});

const abi3Entries = Object.entries(files).filter(([name]) => name !== 'runtime.mjs');
const productionAbi3 = {
  ...abi3Manifest,
  release: 'pcx86-emucat-abi3-test',
  buildMode: 'production',
  toolchain: { ...abi3Manifest.toolchain, platform: 'win32-x64' },
  artifacts: Object.fromEntries(
    abi3Entries.map(([name, content]) => [name, { size: content.length, sha256: digest(content) }]),
  ),
};
function abi3Bundle(metadata = productionAbi3, entries = abi3Entries) {
  return bundle(metadata, entries, {
    ...pinBase,
    release: productionAbi3.release,
    asset: `${productionAbi3.release}.tar`,
    sourceCommit: abi3Manifest.sourceCommit,
    bridgeProtocol: 3,
    adapterCompatibility: 3,
    engineBaseline: previewPin.engineBaseline,
    constructionVersions: metadata.constructionVersions,
    profile: previewPin.profile,
    manifestSha256: digest(JSON.stringify(metadata)),
  });
}

test('verifies the ABI 3 schema, canonical profile, exact source and six-file allowlist', () => {
  const { archive, pin } = abi3Bundle();
  assert.equal(verifyBundle(archive, pin).size, 6);
  assert.equal(abi3ProfileDigest(abi3Manifest.constructionProfile), previewPin.profile.sha256);
  assert.equal(
    abi3ProfileDigest(wire.canonicalTestVector.profile),
    wire.canonicalTestVector.sha256,
  );
  assert.throws(() => verifyBundle(archive, { ...pin, sourceCommit }), /incompatible/);
  assert.throws(
    () => verifyBundle(archive, { ...pin, profile: { ...pin.profile, sha256: digest('other') } }),
    /construction profile/,
  );
  const unexpectedModule = abi3Bundle(productionAbi3, Object.entries(files));
  assert.throws(
    () => verifyBundle(unexpectedModule.archive, unexpectedModule.pin),
    /archive entry/,
  );
  for (const metadata of [
    { ...productionAbi3, engineBaseline: sourceCommit },
    { ...productionAbi3, buildMode: 'integration-preview' },
    {
      ...productionAbi3,
      constructionProfile: {
        ...productionAbi3.constructionProfile,
        operations: [...productionAbi3.constructionProfile.operations].reverse(),
      },
    },
  ]) {
    const invalid = abi3Bundle(metadata);
    assert.throws(() => verifyBundle(invalid.archive, invalid.pin), /incompatible/);
  }
});

test('verifies the advertised ABI 3 NVRAM codec without relaxing manifest validation', () => {
  const good = abi3Bundle({ ...productionAbi3, nvramCodec: 'pcx86-at-cmos-v1' });
  assert.equal(verifyBundle(good.archive, good.pin).size, 6);
  const unknown = abi3Bundle({ ...productionAbi3, nvramCodec: 'unknown' });
  assert.throws(() => verifyBundle(unknown.archive, unknown.pin), /incompatible/);
});

test('requires a generated CMOS codec and unambiguous video routes for expanded NVRAM', () => {
  const route = { model: 'ega', optionRomSha256: digest('option ROM') };
  const manifest = {
    ...productionAbi3,
    constructionVersions: [1, 2],
    nvramCodec: 'pcx86-at-cmos-v1',
    generatedNvram: true,
    generatedNvramVideo: [route],
  };
  const good = abi3Bundle(manifest);
  assert.equal(verifyBundle(good.archive, good.pin).size, 6);
  const { generatedNvram: omitted, ...withoutGeneratedCodec } = manifest;
  assert.equal(omitted, true);
  for (const metadata of [
    withoutGeneratedCodec,
    { ...manifest, constructionVersions: [1] },
    { ...manifest, generatedNvramVideo: [route, { ...route, optionRomSha256: digest('second') }] },
    { ...manifest, generatedNvramVideo: [{ ...route, model: 'cga' }] },
  ]) {
    const invalid = abi3Bundle(metadata);
    assert.throws(() => verifyBundle(invalid.archive, invalid.pin), /incompatible/);
  }
});

test('validates bounded exact v2 raw CMOS advertisements independently of the legacy codec', () => {
  const binding = {
    definitionDigest: digest('definition'),
    deviceModel: 'deskpro386',
    biosSha256: digest('normalized BIOS'),
  };
  const manifest = {
    ...productionAbi3,
    constructionVersions: [1, 2],
    generatedRawNvram: { codec: 'pcx86-at-cmos-ram-v1', bindings: [binding] },
  };
  const good = abi3Bundle(manifest);
  assert.equal(verifyBundle(good.archive, good.pin).size, 6);
  for (const metadata of [
    { ...manifest, constructionVersions: [1] },
    { ...manifest, generatedRawNvram: { ...manifest.generatedRawNvram, bindings: [] } },
    {
      ...manifest,
      generatedRawNvram: { ...manifest.generatedRawNvram, bindings: [binding, binding] },
    },
    {
      ...manifest,
      generatedRawNvram: {
        ...manifest.generatedRawNvram,
        bindings: [{ ...binding, model: 'extra' }],
      },
    },
    {
      ...manifest,
      generatedRawNvram: {
        ...manifest.generatedRawNvram,
        bindings: Array.from({ length: 33 }, (_, i) => ({
          ...binding,
          definitionDigest: digest(String(i)),
        })),
      },
    },
  ]) {
    const invalid = abi3Bundle(metadata);
    assert.throws(() => verifyBundle(invalid.archive, invalid.pin), /incompatible/);
  }
});

test(
  'the actual pinned ABI 3 preview verifies only through the explicit test path',
  {
    skip: !process.env.EMUCAT_ABI3_PREVIEW_ARCHIVE,
  },
  async () => {
    const { archive: asset, runtimeOrigin, manifest: manifestPath, ...identity } = previewPin;
    assert.ok(runtimeOrigin.endsWith('.invalid') && manifestPath === './manifest.example.json');
    const pin = { ...identity, asset, engine: 'pcx86' };
    const bytes = await readFile(process.env.EMUCAT_ABI3_PREVIEW_ARCHIVE);
    assert.equal(verifyPreviewBundle(bytes, pin).size, 6);
    assert.throws(() => verifyBundle(bytes, pin), /unsupported browser runtime pin/);
  },
);

test('rejects unsafe entries and trailing payloads even with a matching outer pin', () => {
  for (const entry of [
    ['runtime.html', Buffer.from('duplicate')],
    ['../runtime.html', Buffer.from('escape')],
    ['runtime.html', Buffer.from('target'), '2'],
    ['firmware.bin', Buffer.from('unapproved')],
  ]) {
    const entries = Object.entries(files).filter(
      ([name]) => entry[2] === undefined || name !== entry[0],
    );
    const { archive, pin } = bundle(manifest, [...entries, entry]);
    assert.throws(() => verifyBundle(archive, pin), /archive entry/);
  }
  const { archive, pin } = bundle();
  archive[archive.length - 1] = 1;
  assert.throws(() => verifyBundle(archive, { ...pin, archiveSha256: digest(archive) }), /trailer/);
});

test('publishes only verified downloads, reuses validated cache, and verifies rollback offline', async () => {
  const cache = await mkdtemp(join(tmpdir(), 'emucat-runtime-'));
  const { archive, pin } = bundle();
  const offline = () => assert.fail('cache must not download');
  try {
    await assert.rejects(acquire(pin, cache, true, offline), /missing/);
    await assert.rejects(
      acquire(pin, cache, false, async () => archive.subarray(1)),
      /mismatch/,
    );
    assert.deepEqual(await readdir(cache), []);
    await acquire(pin, cache, false, async () => archive);
    await acquire(pin, cache, false, offline);
    await acquire(pin, cache, true, offline);
    await writeFile(join(cache, pin.archiveSha256, 'static', 'runtime.html'), 'tampered');
    await assert.rejects(acquire(pin, cache, true, offline), /cache mismatch/);
  } finally {
    await rm(cache, { recursive: true, force: true });
  }
});
