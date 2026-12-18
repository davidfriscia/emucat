import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import process from 'node:process';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, URL } from 'node:url';
import { test } from 'node:test';
import {
  releaseDescriptor,
  verifyCatalog,
  verifyCatalogBundle,
  verifyIntegrationBundle,
  verifyPackage,
} from '../bin/deployment.mjs';

const digest = (char) => char.repeat(64);
const review = {
  profileId: `profile-${'c'.repeat(20)}`,
  revision: 1,
  tupleId: `config-${'d'.repeat(20)}`,
  definitionDigest: digest('e'),
  evidenceSha256: digest('f'),
  level: 'L3',
  result: 'passed',
  firmware: [],
};
const pin = { archiveSha256: digest('a'), profile: { sha256: digest('b') } };
const evidence = {
  format: 'emucat.pcx86.qualification-review',
  version: 1,
  archiveSha256: pin.archiveSha256,
  profileSha256: pin.profile.sha256,
  entries: [review],
};
const bytes = Buffer.from(JSON.stringify(evidence));
const descriptor = releaseDescriptor({
  version: 1,
  release: 'test-release',
  packageSha256: createHash('sha256').update(bytes).digest('hex'),
  revisionImpactSha256: digest('9'),
  experimental: 0,
  validated: 1,
  additions: [`${review.profileId}/${review.revision}/${review.tupleId}`],
});

test('rejects changed package bytes or a different pinned runtime', () => {
  assert.deepEqual(verifyPackage(bytes, descriptor, pin), evidence);
  assert.throws(
    () => verifyPackage(Buffer.concat([bytes, Buffer.from('\n')]), descriptor, pin),
    /checksum mismatch/,
  );
  assert.throws(
    () => verifyPackage(bytes, descriptor, { ...pin, archiveSha256: digest('0') }),
    /runtime pin/,
  );
});

test('stages the exact approved firmware bytes and refuses changed or reused staging', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'emucat-firmware-bundle-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const descriptor = join(directory, 'approval.json');
  const output = join(directory, 'private.json');
  const content = Buffer.from('synthetic firmware bundle fixture');
  const expected = createHash('sha256').update(content).digest('hex');
  writeFileSync(
    descriptor,
    JSON.stringify({ target: 'MARS', bytes: content.length, sha256: expected }),
  );
  const helper = fileURLToPath(new URL('../bin/deployment.mjs', import.meta.url));
  const stage = (input) =>
    spawnSync(process.execPath, [helper, 'firmware-bundle', descriptor, '-', output], {
      input,
      encoding: 'utf8',
    });
  assert.equal(stage(Buffer.from(content).fill(0)).status, 1);
  assert.equal(existsSync(output), false);
  const result = stage(content);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), expected);
  assert.deepEqual(readFileSync(output), content);
  assert.equal(stage(content).status, 1);
});

test('rejects a matching tuple with an unexpected attachment or retired revision', () => {
  const snapshot = {
    format: 'emucat.pcx86.catalog-snapshot',
    version: 1,
    memberships: [{ ...review, state: 'draft', attachedDigest: review.definitionDigest }],
  };
  verifyCatalog(snapshot, evidence, descriptor);
  snapshot.memberships[0].attachedDigest = digest('8');
  assert.throws(() => verifyCatalog(snapshot, evidence, descriptor), /membership does not match/);
  snapshot.memberships[0].attachedDigest = review.definitionDigest;
  snapshot.memberships[0].state = 'retired';
  assert.throws(() => verifyCatalog(snapshot, evidence, descriptor), /membership does not match/);
});

test('binds managed catalog inputs to a single exact private bundle', () => {
  const hash = (data) => createHash('sha256').update(data).digest('hex');
  const hardware = Buffer.from('catalog fixture');
  const construction = Buffer.from(JSON.stringify({ packageSha256: digest('1') }));
  const packed = Buffer.from(
    JSON.stringify({
      version: 1,
      hardware: hardware.toString('base64'),
      construction: construction.toString('base64'),
      qualification: bytes.toString('base64'),
    }),
  );
  const release = releaseDescriptor({
    ...descriptor,
    catalogImports: {
      bundleSha256: hash(packed),
      hardwareSha256: hash(hardware),
      constructionFileSha256: hash(construction),
      constructionSha256: digest('1'),
    },
  });

  test('binds an integrated B5g delivery to both the exact review and private firmware', () => {
    const hash = (input) => createHash('sha256').update(input).digest('hex');
    const firmware = Buffer.from('synthetic firmware input');
    const packed = Buffer.from(
      JSON.stringify({
        version: 1,
        qualification: bytes.toString('base64'),
        firmware: firmware.toString('base64'),
      }),
    );
    const release = releaseDescriptor({
      ...descriptor,
      integrationBundle: { sha256: hash(packed), firmwareSha256: hash(firmware) },
    });
    const approval = { target: 'MARS', sha256: hash(firmware), bytes: firmware.length };
    assert.deepEqual(verifyIntegrationBundle(packed, release, pin, approval), {
      qualification: bytes,
      firmware,
    });
    assert.throws(
      () => verifyIntegrationBundle(packed, release, pin, { ...approval, target: 'MOON' }),
      /approved MARS/,
    );
    assert.throws(
      () => verifyIntegrationBundle(packed, release, pin, { ...approval, bytes: 42 }),
      /size mismatch/,
    );
    assert.throws(
      () =>
        verifyIntegrationBundle(Buffer.concat([packed, Buffer.from('\n')]), release, pin, approval),
      /approved MARS/,
    );
  });
  assert.deepEqual(verifyCatalogBundle(packed, release, pin), {
    hardware,
    construction,
    qualification: bytes,
  });
  assert.throws(() => verifyCatalogBundle(packed, descriptor, pin), /checksum mismatch/);
  assert.throws(
    () =>
      verifyCatalogBundle(
        packed,
        {
          ...release,
          catalogImports: { ...release.catalogImports, hardwareSha256: digest('2') },
        },
        pin,
      ),
    /input checksum mismatch/,
  );

  const empty = { format: 'emucat.pcx86.catalog-snapshot', version: 1, memberships: [] };
  verifyCatalog(empty, evidence, release, true);
  assert.throws(() => verifyCatalog(empty, evidence, release), /membership does not match/);
  assert.throws(
    () => verifyCatalog(empty, evidence, descriptor, true),
    /membership does not match/,
  );
  assert.throws(
    () =>
      verifyCatalog(
        { ...empty, memberships: [{ ...review, state: 'draft', attachedDigest: digest('0') }] },
        evidence,
        release,
        true,
      ),
    /membership does not match/,
  );
});

test('does not follow a private package symlink', { skip: process.platform === 'win32' }, (t) => {
  const root = mkdtempSync(join(tmpdir(), 'emucat-deployment-input-'));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const path = join(root, 'package.json');
  writeFileSync(path, bytes, { mode: 0o600 });
  const symlink = join(root, 'link.json');
  symlinkSync(path, symlink);
  const helper = fileURLToPath(new URL('../bin/deployment.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [helper, 'input', symlink]);
  assert.equal(result.status, 1);
  assert.equal(result.stdout.length, 0);
});

test('a refused managed import cannot continue to qualification publication', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'emucat-deployment-catalog-'));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  for (const name of ['hardware', 'construction']) writeFileSync(join(root, `${name}.json`), '{}');
  const shellPath = (path) => path.replaceAll('\\', '/');
  const helper = fileURLToPath(new URL('../bin/deployment.sh', import.meta.url));
  const script = `
    set -Eeuo pipefail
    source "$1"
    CATALOG_STAGED=$2
    CATALOG_IMPORT_DIGESTS=(first second)
    TARGET=fixture
    QUALIFICATION_REQUIRED=1
    compose_for() {
      local arg
      for arg in "$@"; do
        case "$arg" in
          dist/browser-library/hardware/cli.js) printf 'hardware\\n'; return 0 ;;
          dist/browser-construction/import-cli.js) printf 'construction\\n'; return 1 ;;
        esac
      done
      printf 'unexpected publication\\n'
    }
    fail() { printf '%s\\n' "$1" >&2; exit 9; }
    managed_qualification
  `;
  const result = spawnSync('bash', ['-c', script, 'test', shellPath(helper), shellPath(root)], {
    encoding: 'utf8',
  });
  if (result.error?.code === 'ENOENT') return t.skip('Bash is not installed');
  assert.equal(result.status, 9, result.stderr);
  assert.equal(result.stderr.trim(), 'catalog_import_failed');
  assert.equal(result.stdout, '');
});
