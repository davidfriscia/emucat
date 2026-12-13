import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { releaseDescriptor, verifyCatalog, verifyPackage } from '../bin/deployment.mjs';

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
