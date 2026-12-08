import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { acquire, verifyBundle } from '../bin/browser-runtime.mjs';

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
